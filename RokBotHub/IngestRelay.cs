using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace RokBotHub;

// Warhorn v2 Phase B (dual write): the hub relays the agents' ingest batches to the Warhorn data service on this machine
// (POST http://127.0.0.1:5091/ingest, header X-Warhorn-Key from config.json warhorn_data.key - the section the PHP proxy
// src/warhorn_data.php uses) and hands the service's answer back to the agent as an `ingest_ack`. Contract: docs/warhorn-portal-integration.md 6c.

/// <summary>A data service answer. <c>Status</c> 0 = never got one (unreachable) / -1 = timed out.</summary>
public sealed record RelayReply(int Status, string Body);

/// <summary>The hub's only connection to the Warhorn data service (production: <see cref="HttpIngestRelay"/>; tests may swap it).</summary>
public interface IIngestRelay
{
    bool Configured { get; }
    /// <summary>POST /ingest with the batch JSON (agentId already set to the authenticated agent). The service takes the agent id from the
    /// header <c>X-Warhorn-Agent</c> this call sets (the hub is its only trusted caller) and refuses a body that disagrees.</summary>
    Task<RelayReply> PostBatchAsync(long agentId, string batchJson, CancellationToken ct);
    /// <summary>GET /ingest/status (agent id in the header)</summary>
    Task<RelayReply> StatusAsync(long agentId, CancellationToken ct);
    /// <summary>POST /ingest/rebase {nextSeq}: the agent declares every seq below nextSeq that the service lacks as lost.</summary>
    Task<RelayReply> RebaseAsync(long agentId, long nextSeq, CancellationToken ct);
}

public sealed class HttpIngestRelay : IIngestRelay, IDisposable
{
    private readonly HttpClient _http;
    private readonly string _base, _key;
    public bool Configured { get; }

    public HttpIngestRelay(HubConfig.WarhornDataSection cfg, HttpMessageHandler? handler = null)
    {
        _base = cfg.Url.Trim().TrimEnd('/');
        _key = cfg.Key;
        Configured = _base.Length > 0;
        _http = handler is null ? new HttpClient() : new HttpClient(handler, disposeHandler: false);
        _http.Timeout = System.Threading.Timeout.InfiniteTimeSpan;   // per-call token below (a long apply on the service must not look like a hung socket)
        Timeout = TimeSpan.FromSeconds(cfg.TimeoutSeconds);
    }

    public TimeSpan Timeout { get; set; }

    private async Task<RelayReply> SendAsync(HttpRequestMessage req, long agentId, CancellationToken ct)
    {
        if (_key.Length > 0) req.Headers.TryAddWithoutValidation("X-Warhorn-Key", _key);
        req.Headers.TryAddWithoutValidation("X-Warhorn-Agent", agentId.ToString(System.Globalization.CultureInfo.InvariantCulture));
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(Timeout);
        try
        {
            using var res = await _http.SendAsync(req, cts.Token);
            var text = await res.Content.ReadAsStringAsync(cts.Token);
            return new RelayReply((int)res.StatusCode, text);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return new RelayReply(-1, ""); }
        catch (HttpRequestException) { return new RelayReply(0, ""); }
    }

    public Task<RelayReply> PostBatchAsync(long agentId, string batchJson, CancellationToken ct) =>
        SendAsync(new HttpRequestMessage(HttpMethod.Post, _base + "/ingest") { Content = new StringContent(batchJson, Encoding.UTF8, "application/json") }, agentId, ct);

    public Task<RelayReply> StatusAsync(long agentId, CancellationToken ct) =>
        SendAsync(new HttpRequestMessage(HttpMethod.Get, _base + "/ingest/status"), agentId, ct);

    public Task<RelayReply> RebaseAsync(long agentId, long nextSeq, CancellationToken ct) =>
        SendAsync(new HttpRequestMessage(HttpMethod.Post, _base + "/ingest/rebase")
        { Content = new StringContent("{\"nextSeq\":" + nextSeq.ToString(System.Globalization.CultureInfo.InvariantCulture) + "}", Encoding.UTF8, "application/json") }, agentId, ct);

    public void Dispose() => _http.Dispose();
}

/// <summary>One unit of ingest work of a connection: a batch to forward, or a status query. Processed one at a time, in order, off the receive loop.</summary>
public sealed record IngestJob(bool IsStatus, long? Seq, long? StatusId, string? BatchJson, long? RebaseSeq = null);

/// <summary>Rules of the ingest messages (pure; unit-tested).</summary>
public static class IngestRules
{
    public const int MaxRecords = 5000, SchemaVersion = 1;
    /// <summary>Binary frame (gzip) limit and the limit of its decompressed JSON (a zip-bomb guard). The agent seals batches at ~6 MB raw / ~1 MB gzip.</summary>
    public const int MaxFrameBytes = 4 * 1024 * 1024, MaxRawBytes = 32 * 1024 * 1024;

    /// <summary>gunzip with a hard cap on the output; null when it is not gzip or exceeds <paramref name="maxBytes"/>.</summary>
    public static string? Gunzip(byte[] data, int maxBytes, out bool tooBig)
    {
        tooBig = false;
        try
        {
            using var gz = new GZipStream(new MemoryStream(data), CompressionMode.Decompress);
            using var o = new MemoryStream();
            var buf = new byte[64 * 1024];
            int n;
            while ((n = gz.Read(buf, 0, buf.Length)) > 0)
            {
                if (o.Length + n > maxBytes) { tooBig = true; return null; }
                o.Write(buf, 0, n);
            }
            return Encoding.UTF8.GetString(o.GetBuffer(), 0, (int)o.Length);
        }
        catch (InvalidDataException) { return null; }
    }

    /// <summary>
    /// Check the agent's <c>ingest</c> message and build the batch JSON to forward: the batch's own <c>agentId</c> is NEVER trusted - it is
    /// replaced by <paramref name="authenticatedAgentId"/> (an agent can only write its own stream). Returns (batchJson, seq, null) or (null, seq?, error).
    /// </summary>
    public static (string? BatchJson, long? Seq, string? Error) PrepareBatch(JsonObject msg, long authenticatedAgentId)
    {
        if (msg["batch"] is not JsonObject batch) return (null, null, "ingest needs a batch object");
        long? seq = batch["seq"] is JsonValue sv && sv.TryGetValue<long>(out var s) ? s : null;
        if (seq is null or <= 0) return (null, null, "batch.seq must be a positive integer");
        if (batch["schema"] is not JsonValue sc || !sc.TryGetValue<int>(out var schema) || schema != SchemaVersion) return (null, seq, $"batch.schema must be {SchemaVersion}");
        if (batch["records"] is not JsonArray recs) return (null, seq, "batch.records must be an array");
        if (recs.Count > MaxRecords) return (null, seq, $"too many records ({recs.Count} > {MaxRecords})");
        batch["agentId"] = authenticatedAgentId;
        return (batch.ToJsonString(AgentRules.JsonOut), seq, null);
    }

    /// <summary>The <c>ingest_ack</c> for a data service answer. 200 = the service's IngestAck fields, flat (ok, seq, duplicate, ackedSeq, maxSeq, stored,
    /// appliedSeq, applied, resendFrom?, error?, note). Anything else = {ok:false, status, error}: the service's 400 / 409 are passed on (the agent
    /// quarantines / re-bases), every other failure is a retryable 5xx.</summary>
    public static string Ack(long? seq, RelayReply r)
    {
        var o = new JsonObject { ["type"] = "ingest_ack" };
        if (seq is not null) o["seq"] = seq;
        if (r.Status == 200)
        {
            try
            {
                if (JsonNode.Parse(r.Body) is JsonObject ack)
                {
                    foreach (var (k, v) in ack) if (k is not "agentId" and not "seq") o[k] = v?.DeepClone();
                    o["ok"] = true;
                    return o.ToJsonString(AgentRules.JsonOut);
                }
            }
            catch (JsonException) { /* fall through */ }
            return Fail(o, 502, "unreadable answer from the data service");
        }
        return r.Status switch
        {
            0 => Fail(o, 503, "the data service is unreachable"),
            -1 => Fail(o, 504, "the data service did not answer in time"),
            400 or 409 or 413 => Fail(o, r.Status, ErrorText(r.Body) ?? "refused"),
            401 or 403 => Fail(o, 502, "the data service refused the hub's key"),
            _ => Fail(o, r.Status is >= 500 and <= 599 ? r.Status : 502, ErrorText(r.Body) ?? "the data service failed"),
        };
    }

    public static string Failure(long? seq, int status, string error) => Fail(new JsonObject { ["type"] = "ingest_ack", ["seq"] = seq }, status, error);

    private static string Fail(JsonObject o, int status, string error)
    {
        o["ok"] = false; o["status"] = status; o["error"] = error;
        return o.ToJsonString(AgentRules.JsonOut);
    }

    /// <summary>The <c>ingest_status_result</c> for the service's /ingest/status answer.</summary>
    public static string StatusResult(long? id, RelayReply r)
    {
        var o = new JsonObject { ["type"] = "ingest_status_result" };
        if (id is not null) o["id"] = id;
        if (r.Status == 200)
        {
            try
            {
                if (JsonNode.Parse(r.Body) is JsonObject st) { o["ok"] = true; o["status"] = st; return o.ToJsonString(AgentRules.JsonOut); }
            }
            catch (JsonException) { /* fall through */ }
            o["ok"] = false; o["error"] = "unreadable answer from the data service";
        }
        else
        {
            o["ok"] = false;
            o["error"] = r.Status switch { 0 => "the data service is unreachable", -1 => "the data service did not answer in time", _ => ErrorText(r.Body) ?? $"the data service answered {r.Status}" };
        }
        return o.ToJsonString(AgentRules.JsonOut);
    }

    /// <summary>The <c>ingest_rebase_result</c> for the service's /ingest/rebase answer: {type, id, ok, result:{ackedSeq, maxSeq, lost, note}} or ok:false + error.</summary>
    public static string RebaseResult(long? id, RelayReply r)
    {
        var o = new JsonObject { ["type"] = "ingest_rebase_result" };
        if (id is not null) o["id"] = id;
        if (r.Status == 200)
        {
            try
            {
                if (JsonNode.Parse(r.Body) is JsonObject res) { o["ok"] = true; o["result"] = res; return o.ToJsonString(AgentRules.JsonOut); }
            }
            catch (JsonException) { /* fall through */ }
            o["ok"] = false; o["error"] = "unreadable answer from the data service";
        }
        else
        {
            o["ok"] = false;
            o["error"] = r.Status switch { 0 => "the data service is unreachable", -1 => "the data service did not answer in time", _ => ErrorText(r.Body) ?? $"the data service answered {r.Status}" };
        }
        return o.ToJsonString(AgentRules.JsonOut);
    }

    private static string? ErrorText(string body)
    {
        try { return JsonNode.Parse(body)?["error"]?.ToString() is { Length: > 0 } e ? (e.Length > 200 ? e[..200] : e) : null; }
        catch (JsonException) { return null; }
    }
}
