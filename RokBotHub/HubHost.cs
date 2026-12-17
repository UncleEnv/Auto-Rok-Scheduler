using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Channels;

namespace RokBotHub;

/// <summary>One open agent connection. Sends are serialised (one writer at a time).</summary>
public sealed class AgentConnection(AgentIdentity identity, WebSocket ws, string tokenHash = "")
{
    /// <summary>SHA-256 of the token this connection authenticated with (compared at every validity re-check, so a rotated token ends the old socket).</summary>
    public string TokenHash { get; } = tokenHash;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private long _lastRx = Environment.TickCount64;
    public WebSocket Socket { get; } = ws;
    public AgentIdentity Identity { get; set; } = identity;
    public long AgentId => Identity.Id;
    public CancellationTokenSource Cts { get; } = new();
    /// <summary>Ingest relay work of this connection (batches / status queries), processed in order by ONE worker off the receive loop.
    /// Bounded: a flood is answered with 429 instead of piling up in memory.</summary>
    public Channel<IngestJob> IngestJobs { get; } = Channel.CreateBounded<IngestJob>(new BoundedChannelOptions(4) { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
    public Stopwatch LastState { get; } = new();
    public void Heard() => Interlocked.Exchange(ref _lastRx, Environment.TickCount64);
    public TimeSpan Silence => TimeSpan.FromMilliseconds(Environment.TickCount64 - Interlocked.Read(ref _lastRx));

    public async Task SendAsync(string json, CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            if (Socket.State != WebSocketState.Open) throw new InvalidOperationException("socket not open");
            using var cc = CancellationTokenSource.CreateLinkedTokenSource(ct, Cts.Token);
            cc.CancelAfter(TimeSpan.FromSeconds(10));   // a stuck peer must not hold the writer forever
            await Socket.SendAsync(Encoding.UTF8.GetBytes(json), WebSocketMessageType.Text, true, cc.Token);
        }
        finally { _gate.Release(); }
    }

    public async Task CloseAsync(WebSocketCloseStatus status, string reason)
    {
        try { Cts.Cancel(); } catch (ObjectDisposedException) { }
        try
        {
            if (Socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
            {
                using var t = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                await Socket.CloseOutputAsync(status, reason, t.Token);
            }
        }
        catch { try { Socket.Abort(); } catch { /* gone */ } }
    }
}

/// <summary>Who is connected (one connection per agent: a new one replaces the old) and command delivery to them.</summary>
public sealed class HubService(IAgentRepository repo, HubConfig cfg, IIngestRelay? relay = null)
{
    public static readonly TimeSpan PingEvery = TimeSpan.FromSeconds(20), SilenceLimit = TimeSpan.FromSeconds(60);
    public static readonly TimeSpan MinStateGap = TimeSpan.FromMilliseconds(500);   // like the PHP heartbeat's ~1 request/s limit
    private readonly ConcurrentDictionary<long, AgentConnection> _conns = new();
    public readonly DateTime Started = DateTime.UtcNow;
    public IAgentRepository Repo { get; } = repo;
    public HubConfig Config { get; } = cfg;
    /// <summary>The Warhorn data service behind the agents' ingest messages (Phase B dual write).</summary>
    public IIngestRelay Relay { get; } = relay ?? new HttpIngestRelay(cfg.WarhornData);
    /// <summary>Test hooks (production values above).</summary>
    public TimeSpan PingInterval { get; set; } = PingEvery;
    public TimeSpan SilenceTimeout { get; set; } = SilenceLimit;
    /// <summary>How often a connected agent is re-checked (row still there, member still active); a removed / disabled agent is disconnected.</summary>
    public TimeSpan RecheckInterval { get; set; } = TimeSpan.FromSeconds(30);

    public int Count => _conns.Count;
    public bool IsConnected(long agentId) => _conns.ContainsKey(agentId);

    /// <summary>Register <paramref name="c"/>; a previous connection of the same agent is closed ("replaced").</summary>
    public async Task<bool> RegisterAsync(AgentConnection c)
    {
        AgentConnection? old = null;
        _conns.AddOrUpdate(c.AgentId, c, (_, o) => { old = o; return c; });
        if (old is not null) await old.CloseAsync(WebSocketCloseStatus.PolicyViolation, "replaced by a newer connection");
        return old is not null;
    }

    public void Unregister(AgentConnection c) => _conns.TryRemove(new KeyValuePair<long, AgentConnection>(c.AgentId, c));

    /// <summary>Claim the agent's queued commands and push them over its open socket (nothing happens when it is not connected).
    /// A command that cannot be sent goes back to 'queued' (the agent's HTTPS heartbeat or the next push delivers it).</summary>
    public async Task<int> PushAsync(long agentId, CancellationToken ct)
    {
        if (!_conns.TryGetValue(agentId, out var conn)) return 0;
        var cmds = await Repo.ClaimQueuedAsync(agentId, ct);
        var sent = 0;
        for (var i = 0; i < cmds.Count; i++)
        {
            var c = cmds[i];
            try
            {
                await conn.SendAsync(CommandJson(c), ct);
                sent++;
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                HubLog.Warn($"agent {agentId}: push of command {c.Id} failed ({ex.GetType().Name}); back to queued");
                for (var j = i; j < cmds.Count; j++) await Repo.RequeueAsync(cmds[j].Id, CancellationToken.None);
                break;
            }
        }
        return sent;
    }

    public static string CommandJson(PendingCommand c)
    {
        JsonNode? args = null;
        try { args = JsonNode.Parse(c.ArgsJson); } catch (JsonException) { /* bad row: send {} */ }
        if (args is not JsonObject { Count: > 0 }) args = new JsonObject();
        return new JsonObject { ["type"] = "command", ["id"] = c.Id, ["emulator"] = c.Emulator, ["cmd"] = c.Cmd, ["args"] = args }.ToJsonString(AgentRules.JsonOut);
    }

    /// <summary>Run one connection until it ends. Messages in: state, result, pong. Out: command, ping, error.</summary>
    public async Task RunAsync(AgentConnection c, CancellationToken requestAborted)
    {
        using var link = CancellationTokenSource.CreateLinkedTokenSource(requestAborted, c.Cts.Token);
        var ct = link.Token;
        var ping = Task.Run(async () =>
        {
            var lastPing = Stopwatch.StartNew();
            var lastCheck = Stopwatch.StartNew();
            while (!ct.IsCancellationRequested)
            {
                await Task.Delay(TimeSpan.FromMilliseconds(Math.Min(1000, PingInterval.TotalMilliseconds)), ct);
                if (c.Silence > SilenceTimeout)
                {
                    HubLog.Warn($"agent {c.AgentId}: silent for {(int)c.Silence.TotalSeconds}s, dropping");
                    await c.CloseAsync(WebSocketCloseStatus.EndpointUnavailable, "silent");
                    return;
                }
                if (lastCheck.Elapsed >= RecheckInterval)
                {
                    lastCheck.Restart();
                    bool valid;
                    try { valid = await Repo.AgentStillValidAsync(c.AgentId, c.TokenHash, ct); } catch (Exception ex) when (ex is not OperationCanceledException) { valid = true; }   // a DB hiccup never drops a good agent
                    if (!valid)
                    {
                        HubLog.Warn($"agent {c.AgentId}: removed or member disabled, dropping");
                        await c.CloseAsync(WebSocketCloseStatus.PolicyViolation, "agent removed");
                        return;
                    }
                }
                if (lastPing.Elapsed >= PingInterval)
                {
                    lastPing.Restart();
                    await c.SendAsync("{\"type\":\"ping\"}", ct);
                }
            }
        }, CancellationToken.None);

        var ingest = Task.Run(() => IngestWorkerAsync(c, ct), CancellationToken.None);
        try
        {
            var buf = new byte[16 * 1024];
            using var msg = new MemoryStream();
            while (!ct.IsCancellationRequested && c.Socket.State == WebSocketState.Open)
            {
                var r = await c.Socket.ReceiveAsync(buf, ct);
                c.Heard();
                if (r.MessageType == WebSocketMessageType.Close) break;
                // binary frames carry ONE kind of message: an ingest batch (gzip of the JSON text), see HandleBinaryAsync
                var binary = r.MessageType == WebSocketMessageType.Binary;
                msg.Write(buf, 0, r.Count);
                if (msg.Length > (binary ? IngestRules.MaxFrameBytes : AgentRules.MaxMessageBytes))
                {
                    await c.CloseAsync(WebSocketCloseStatus.MessageTooBig, "message too large");
                    break;
                }
                if (!r.EndOfMessage) continue;
                if (binary)
                {
                    var bytes = msg.ToArray();
                    msg.SetLength(0);
                    await HandleBinaryAsync(c, bytes, ct);
                    continue;
                }
                var text = Encoding.UTF8.GetString(msg.GetBuffer(), 0, (int)msg.Length);
                msg.SetLength(0);
                await HandleAsync(c, text, ct);
            }
        }
        catch (OperationCanceledException) { }
        catch (WebSocketException) { }
        finally
        {
            try { link.Cancel(); } catch (ObjectDisposedException) { }
            c.IngestJobs.Writer.TryComplete();
            try { await ping; } catch { /* cancelled */ }
            try { await ingest; } catch { /* cancelled */ }
        }
    }

    private async Task HandleAsync(AgentConnection c, string text, CancellationToken ct)
    {
        JsonObject? o;
        try { o = JsonNode.Parse(text) as JsonObject; } catch (JsonException) { o = null; }
        if (o is null) { await ErrorAsync(c, "send a JSON object", ct); return; }
        try
        {
            switch ((o["type"] as JsonValue)?.TryGetValue<string>(out var t) == true ? t : null)
            {
                case "state":
                    if (c.LastState.IsRunning && c.LastState.Elapsed < MinStateGap) { await ErrorAsync(c, "rate_limited: at most about two states per second", ct); return; }
                    c.LastState.Restart();
                    var (update, error) = AgentRules.ParseState(o, c.Identity, DateTime.UtcNow);
                    if (update is null) { await ErrorAsync(c, error ?? "bad state", ct); return; }
                    await Repo.ApplyStateAsync(c.AgentId, update, ct);
                    c.Identity = c.Identity with { Version = update.Version, PcJson = update.PcJson };
                    await PushAsync(c.AgentId, ct);   // anything queued while the agent was busy
                    break;
                case "result":
                    if (AgentRules.Int(o["id"], 1, 4294967295) is { } id)
                        await Repo.ApplyResultAsync(c.AgentId, new CommandResult(id, ((o["ok"] as JsonValue)?.TryGetValue<bool>(out var ok) ?? false) && ok, AgentRules.Str(o["message"], 300), AgentRules.ResultData(o)?.ToJsonString(AgentRules.JsonOut)), ct);
                    break;
                case "configs":   // Phase A: the agent's bot configs (on connect and after a local change); upsert rules in AgentRules.DecideConfig
                    var (configs, cerr) = AgentRules.ParseConfigs(o);
                    if (configs is null) { await ErrorAsync(c, cerr ?? "bad configs", ct); return; }
                    foreach (var cfg in configs)
                    {
                        // one bad config never blocks the others; two attempts because the HTTPS fallback may insert the same config at the same moment (duplicate key)
                        for (var attempt = 0; attempt < 2; attempt++)
                        {
                            try
                            {
                                var existing = await Repo.GetConfigStateAsync(c.AgentId, cfg.Name, cfg, ct);
                                await Repo.WriteConfigAsync(c.AgentId, cfg, AgentRules.DecideConfig(existing, cfg), existing?.Id, ct);
                                break;
                            }
                            catch (Exception ex) when (ex is not OperationCanceledException && ex is not WebSocketException)
                            {
                                if (attempt == 1) HubLog.Warn($"agent {c.AgentId}: config '{cfg.Name}' not stored ({ex.GetType().Name})");
                            }
                        }
                    }
                    break;
                case "ingest":   // Phase B dual write: a batch as a plain text message (small ones); normally a gzip binary frame
                    QueueBatch(c, o);
                    break;
                case "ingest_status":   // the agent asks what the data service holds of ITS stream (at every session start / after a lost outbox)
                    var sid = AgentRules.Int(o["id"], 0, long.MaxValue);
                    if (!c.IngestJobs.Writer.TryWrite(new IngestJob(true, null, sid, null)))
                        await c.SendAsync(IngestRules.StatusResult(sid, new RelayReply(429, "{\"error\":\"too many ingest messages in flight\"}")), ct);
                    break;
                case "ingest_rebase":   // the agent lost batches and will continue at nextSeq: the service declares the holes below it lost
                    var rid = AgentRules.Int(o["id"], 0, long.MaxValue);
                    long? rseq = o["nextSeq"] is JsonValue nv && nv.TryGetValue<long>(out var nsv) && nsv > 0 ? nsv : null;
                    if (rseq is null) { await c.SendAsync(IngestRules.RebaseResult(rid, new RelayReply(400, "{\"error\":\"nextSeq must be a positive integer\"}")), ct); break; }
                    if (!c.IngestJobs.Writer.TryWrite(new IngestJob(false, null, rid, null, rseq)))
                        await c.SendAsync(IngestRules.RebaseResult(rid, new RelayReply(429, "{\"error\":\"too many ingest messages in flight\"}")), ct);
                    break;
                case "pong": break;
                default: break;   // unknown types are ignored (forward compatible)
            }
        }
        catch (OperationCanceledException) { throw; }
        catch (WebSocketException) { throw; }
        catch (Exception ex)
        {
            HubLog.Error($"agent {c.AgentId}: handling a message failed: {ex.GetType().Name}: {ex.Message}");
            try { await ErrorAsync(c, "server_error", ct); } catch { /* socket gone */ }
        }
    }

    // ---------------------------------------------------------------- ingest (Phase B dual write)

    /// <summary>A binary frame = gzip of the UTF-8 JSON text of an <c>ingest</c> message. Answered with an <c>ingest_ack</c> (never an <c>error</c>):
    /// 413 over the size limits, 400 for anything unreadable.</summary>
    private async Task HandleBinaryAsync(AgentConnection c, byte[] frame, CancellationToken ct)
    {
        var text = IngestRules.Gunzip(frame, IngestRules.MaxRawBytes, out var tooBig);
        if (text is null)
        {
            await c.SendAsync(IngestRules.Failure(null, tooBig ? 413 : 400, tooBig ? $"batch larger than {IngestRules.MaxRawBytes / 1048576} MB after gunzip" : "binary frames must be gzip"), ct);
            return;
        }
        JsonObject? o;
        try { o = JsonNode.Parse(text) as JsonObject; } catch (JsonException) { o = null; }
        if (o is null || (o["type"] as JsonValue)?.TryGetValue<string>(out var t) != true || t != "ingest")
        {
            await c.SendAsync(IngestRules.Failure(null, 400, "a binary frame must hold an ingest message"), ct);
            return;
        }
        QueueBatch(c, o);
    }

    private void QueueBatch(AgentConnection c, JsonObject msg)
    {
        // c.AgentId = the authenticated agent: the batch's own agentId is replaced (PrepareBatch)
        var (json, seq, error) = IngestRules.PrepareBatch(msg, c.AgentId);
        if (json is null) { _ = SafeSendAsync(c, IngestRules.Failure(seq, 400, error ?? "bad batch")); return; }
        if (!c.IngestJobs.Writer.TryWrite(new IngestJob(false, seq, null, json)))
            _ = SafeSendAsync(c, IngestRules.Failure(seq, 429, "too many ingest batches in flight; wait for the acks"));
    }

    private static async Task SafeSendAsync(AgentConnection c, string json)
    {
        try { await c.SendAsync(json, c.Cts.Token); } catch { /* socket gone */ }
    }

    /// <summary>The per-connection relay worker: one job at a time, so acks leave in the order the agent sent the batches, and the receive loop
    /// (pings, states, results, configs) is never held up by a slow data service.</summary>
    private async Task IngestWorkerAsync(AgentConnection c, CancellationToken ct)
    {
        try
        {
            await foreach (var job in c.IngestJobs.Reader.ReadAllAsync(ct))
            {
                string reply;
                var notConfigured = new RelayReply(503, "{\"error\":\"the data service is not configured on this hub\"}");
                if (job.RebaseSeq is { } rb)
                    reply = IngestRules.RebaseResult(job.StatusId, Relay.Configured ? await Relay.RebaseAsync(c.AgentId, rb, ct) : notConfigured);
                else if (!Relay.Configured)
                    reply = job.IsStatus ? IngestRules.StatusResult(job.StatusId, notConfigured)
                                         : IngestRules.Failure(job.Seq, 503, "the data service is not configured on this hub");
                else if (job.IsStatus)
                    reply = IngestRules.StatusResult(job.StatusId, await Relay.StatusAsync(c.AgentId, ct));
                else
                    reply = IngestRules.Ack(job.Seq, await Relay.PostBatchAsync(c.AgentId, job.BatchJson!, ct));
                await c.SendAsync(reply, ct);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) when (ex is WebSocketException or InvalidOperationException) { /* socket gone */ }
        catch (Exception ex) { HubLog.Error($"agent {c.AgentId}: ingest relay failed: {ex.GetType().Name}: {ex.Message}"); }
    }

    private static Task ErrorAsync(AgentConnection c, string message, CancellationToken ct) =>
        c.SendAsync(new JsonObject { ["type"] = "error", ["message"] = message }.ToJsonString(AgentRules.JsonOut), ct);
}

/// <summary>Polls the DB for queued commands of connected agents: the fallback when a notify never arrived.</summary>
public sealed class CommandPoller(HubService hub) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        var lastWarn = DateTime.MinValue;
        while (!ct.IsCancellationRequested)
        {
            try { await Task.Delay(hub.Config.Hub.PollMs, ct); } catch (OperationCanceledException) { return; }
            if (hub.Count == 0) continue;
            try
            {
                foreach (var id in await hub.Repo.AgentsWithQueuedAsync(ct))
                    if (hub.IsConnected(id)) await hub.PushAsync(id, ct);
            }
            catch (OperationCanceledException) { return; }
            catch (Exception ex)
            {
                if (DateTime.UtcNow - lastWarn > TimeSpan.FromMinutes(1)) { lastWarn = DateTime.UtcNow; HubLog.Warn($"command poll failed: {ex.GetType().Name}: {ex.Message}"); }
            }
        }
    }
}

public static class HubApp
{
    /// <summary>Build the hub web app on 127.0.0.1:<paramref name="port"/> (0 = any free port; tests). Kestrel never listens on anything else.</summary>
    public static WebApplication Build(IAgentRepository repo, HubConfig cfg, int port, string[]? args = null, IIngestRelay? relay = null)
    {
        var builder = WebApplication.CreateSlimBuilder(args ?? []);
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls($"http://127.0.0.1:{port}");
        var hub = new HubService(repo, cfg, relay);
        builder.Services.AddSingleton(hub);
        builder.Services.AddHostedService(sp => new CommandPoller(sp.GetRequiredService<HubService>()));
        var app = builder.Build();
        app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.Zero });   // application-level ping/pong

        app.Map("/agent/ws", async ctx =>
        {
            if (!ctx.WebSockets.IsWebSocketRequest) { ctx.Response.StatusCode = 400; return; }
            var token = AgentRules.BearerToken(ctx.Request.Headers.Authorization.ToString());
            if (token is null || !AgentRules.TokenLooksValid(token)) { ctx.Response.StatusCode = 401; return; }
            AgentIdentity? who;
            var tokenHash = AgentRules.TokenHash(token);
            try { who = await repo.FindByTokenHashAsync(tokenHash, ctx.RequestAborted); }
            catch (Exception ex) { HubLog.Error($"auth lookup failed: {ex.GetType().Name}: {ex.Message}"); ctx.Response.StatusCode = 503; return; }
            if (who is null || !who.UserActive) { ctx.Response.StatusCode = 401; return; }

            using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
            var conn = new AgentConnection(who, ws, tokenHash);
            var replaced = await hub.RegisterAsync(conn);
            HubLog.Info($"agent {who.Id} connected{(replaced ? " (replaced its previous connection)" : "")}; {hub.Count} online");
            try
            {
                await hub.PushAsync(who.Id, ctx.RequestAborted);
                await hub.RunAsync(conn, ctx.RequestAborted);
            }
            catch (Exception ex) when (ex is not OperationCanceledException) { HubLog.Warn($"agent {who.Id}: {ex.GetType().Name}: {ex.Message}"); }
            finally
            {
                hub.Unregister(conn);
                await conn.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye");
                HubLog.Info($"agent {who.Id} disconnected; {hub.Count} online");
            }
        });

        // PHP -> hub: "this agent has a queued command". Loopback + shared secret (config.json hub.notify_secret).
        app.MapPost("/notify", async (HttpContext ctx) =>
        {
            if (!IPAddress.IsLoopback(ctx.Connection.RemoteIpAddress ?? IPAddress.None)) return Results.NotFound();
            var secret = cfg.Hub.NotifySecret;
            if (secret.Length == 0) return Results.StatusCode(503);
            var given = ctx.Request.Headers["X-Hub-Secret"].ToString();
            if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(given), Encoding.UTF8.GetBytes(secret))) return Results.StatusCode(403);
            if (!long.TryParse(ctx.Request.Query["agent"], out var id) || id <= 0) return Results.BadRequest();
            var connected = hub.IsConnected(id);
            if (connected)
            {
                try { await hub.PushAsync(id, ctx.RequestAborted); }
                catch (Exception ex) { HubLog.Warn($"notify push for agent {id} failed: {ex.GetType().Name}"); }
            }
            return Results.Json(new { connected });
        });

        app.MapGet("/health", (HttpContext ctx) =>
            IPAddress.IsLoopback(ctx.Connection.RemoteIpAddress ?? IPAddress.None)
                ? Results.Json(new { ok = true, agents = hub.Count, uptimeSec = (long)(DateTime.UtcNow - hub.Started).TotalSeconds })
                : Results.NotFound());
        return app;
    }
}
