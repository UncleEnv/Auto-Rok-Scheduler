using System.IO.Compression;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using RokBotHub;

// Warhorn v2 Phase B dual write, hub side: the `ingest` / `ingest_status` messages relayed to the Warhorn data service (a fake one on loopback).
internal static class IngestChecks
{
    private const string Token1 = "rba_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", Token2 = "rba_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    private const string ServiceKey = "svc-key-0123";

    /// <summary>A stand-in for Warhorn.DataService: records every request, answers like the contract (or as told).</summary>
    private sealed class FakeService : IDisposable
    {
        private readonly HttpListener _l = new();
        public readonly int Port;
        public readonly List<(string Method, string Path, string? Key, string Body, string? Agent)> Requests = [];
        public Func<string, string, (int Status, string Body)> Respond = (path, body) => DefaultAnswer(path, body);
        public int DelayMs;
        public FakeService()
        {
            var tcp = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0); tcp.Start(); Port = ((IPEndPoint)tcp.LocalEndpoint).Port; tcp.Stop();
            _l.Prefixes.Add($"http://127.0.0.1:{Port}/");
            _l.Start();
            _ = Task.Run(Loop);
        }
        public string Url => $"http://127.0.0.1:{Port}";
        private async Task Loop()
        {
            for (; ; )
            {
                HttpListenerContext ctx;
                try { ctx = await _l.GetContextAsync(); } catch { return; }
                _ = Task.Run(async () =>
                {
                    try
                    {
                        using var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8);
                        var body = await rd.ReadToEndAsync();
                        lock (Requests) Requests.Add((ctx.Request.HttpMethod, ctx.Request.Url!.PathAndQuery, ctx.Request.Headers["X-Warhorn-Key"], body, ctx.Request.Headers["X-Warhorn-Agent"]));
                        if (DelayMs > 0) await Task.Delay(DelayMs);
                        var (st, text) = Respond(ctx.Request.Url!.PathAndQuery, body);
                        ctx.Response.StatusCode = st;
                        ctx.Response.ContentType = "application/json";
                        var bytes = Encoding.UTF8.GetBytes(text);
                        await ctx.Response.OutputStream.WriteAsync(bytes);
                        ctx.Response.Close();
                    }
                    catch { /* peer gone */ }
                });
            }
        }
        public List<(string Method, string Path, string? Key, string Body, string? Agent)> Snapshot() { lock (Requests) return [.. Requests]; }
        public void Dispose() { try { _l.Close(); } catch { /* closed */ } }

        private static (int, string) DefaultAnswer(string path, string body)
        {
            if (path.StartsWith("/ingest/rebase")) return (200, "{\"agentId\":1,\"nextSeq\":41,\"ackedSeq\":41,\"maxSeq\":41,\"lost\":2,\"note\":\"2 seq(s) declared lost; the stream continues at 41\"}");
            if (path.StartsWith("/ingest/status")) return (200, "{\"agentId\":1,\"ackedSeq\":4,\"maxSeq\":6,\"appliedSeq\":4,\"batches\":6,\"pending\":2,\"lastReceived\":\"2026-11-30T12:00:00Z\"}");
            var b = JsonNode.Parse(body)!.AsObject();
            var seq = b["seq"]!.GetValue<long>();
            return (200, $"{{\"ok\":true,\"agentId\":{b["agentId"]},\"seq\":{seq},\"duplicate\":false,\"ackedSeq\":{seq},\"maxSeq\":{seq},\"stored\":{b["records"]!.AsArray().Count},\"appliedSeq\":{seq - 1},\"applied\":0,\"resendFrom\":null,\"error\":null,\"note\":\"stored\"}}");
        }
    }

    private sealed class Client(ClientWebSocket ws)
    {
        public ClientWebSocket Ws { get; } = ws;
        public readonly List<JsonObject> Got = [];
        private readonly object _l = new();
        public void StartReading() => _ = Task.Run(async () =>
        {
            var buf = new byte[65536];
            try
            {
                while (Ws.State == WebSocketState.Open)
                {
                    var r = await Ws.ReceiveAsync(buf, CancellationToken.None);
                    if (r.MessageType == WebSocketMessageType.Close) return;
                    var o = JsonNode.Parse(Encoding.UTF8.GetString(buf, 0, r.Count))!.AsObject();
                    lock (_l) Got.Add(o);
                }
            }
            catch { /* closed */ }
        });
        public List<JsonObject> Of(string type) { lock (_l) return Got.Where(o => o["type"]?.ToString() == type).ToList(); }
        public Task Text(string json) => Ws.SendAsync(Encoding.UTF8.GetBytes(json), WebSocketMessageType.Text, true, CancellationToken.None);
        public Task Binary(byte[] b) => Ws.SendAsync(b, WebSocketMessageType.Binary, true, CancellationToken.None);
    }

    private static byte[] Gz(string text)
    {
        using var ms = new MemoryStream();
        using (var gz = new GZipStream(ms, CompressionLevel.Fastest, true)) { var b = Encoding.UTF8.GetBytes(text); gz.Write(b, 0, b.Length); }
        return ms.ToArray();
    }

    private static string Batch(long seq, int records = 2, long agentId = 999, int schema = 1)
    {
        var recs = string.Join(",", Enumerable.Range(0, records).Select(i => $"{{\"type\":\"Commit\",\"at\":\"2026-11-30T12:00:00.0000000Z\",\"data\":{{\"all\":false}}}}"));
        return $"{{\"type\":\"ingest\",\"batch\":{{\"agentId\":{agentId},\"seq\":{seq},\"sentAt\":\"2026-11-30T12:00:00Z\",\"schema\":{schema},\"records\":[{recs}]}}}}";
    }

    private static FakeRepo NewRepo()
    {
        var r = new FakeRepo();
        r.AddAgent(1, Token1, active: true);
        r.AddAgent(2, Token2, active: true);
        return r;
    }

    private static async Task<bool> Until(Func<bool> f, int ms = 4000) { var t = Environment.TickCount64; while (Environment.TickCount64 - t < ms) { if (f()) return true; await Task.Delay(20); } return f(); }

    public delegate void CheckFn(string name, bool ok, string? detail = null);

    public static async Task Run(CheckFn check)
    {
        Console.WriteLine("\nIngest relay (Phase B dual write)");
        // ---------------------------------------------------------------- pure rules
        var okMsg = JsonNode.Parse(Batch(5))!.AsObject();
        var (bj, bseq, berr) = IngestRules.PrepareBatch(okMsg, 1);
        var fwd = JsonNode.Parse(bj!)!.AsObject();
        check("rules: the batch's own agentId (999) is replaced by the authenticated agent (1); seq / records / sentAt kept",
            berr is null && bseq == 5 && fwd["agentId"]!.GetValue<long>() == 1 && fwd["seq"]!.GetValue<long>() == 5 && fwd["records"]!.AsArray().Count == 2 && fwd["sentAt"]!.ToString() == "2026-11-30T12:00:00Z" && fwd["schema"]!.GetValue<int>() == 1, bj);
        check("rules: a batch without an agentId gets the authenticated one too",
            JsonNode.Parse(IngestRules.PrepareBatch(JsonNode.Parse("{\"type\":\"ingest\",\"batch\":{\"seq\":1,\"schema\":1,\"records\":[]}}")!.AsObject(), 42).BatchJson!)!["agentId"]!.GetValue<long>() == 42);
        check("rules: no batch / no seq / seq 0 / schema 2 / records not an array are refused",
            IngestRules.PrepareBatch(JsonNode.Parse("{\"type\":\"ingest\"}")!.AsObject(), 1).Error is not null
            && IngestRules.PrepareBatch(JsonNode.Parse("{\"batch\":{\"schema\":1,\"records\":[]}}")!.AsObject(), 1).Error is not null
            && IngestRules.PrepareBatch(JsonNode.Parse("{\"batch\":{\"seq\":0,\"schema\":1,\"records\":[]}}")!.AsObject(), 1).Error is not null
            && IngestRules.PrepareBatch(JsonNode.Parse(Batch(1, schema: 2))!.AsObject(), 1).Error is not null
            && IngestRules.PrepareBatch(JsonNode.Parse("{\"batch\":{\"seq\":1,\"schema\":1,\"records\":{}}}")!.AsObject(), 1).Error is not null);
        check("rules: 5000 records pass, 5001 are refused (the contract's limit)",
            IngestRules.PrepareBatch(JsonNode.Parse(Batch(1, 5000))!.AsObject(), 1).Error is null && IngestRules.PrepareBatch(JsonNode.Parse(Batch(1, 5001))!.AsObject(), 1).Error is not null);
        check("rules: gunzip returns the text; not-gzip -> null; output over the cap -> tooBig (zip bomb guard)",
            IngestRules.Gunzip(Gz("héllo"), 1000, out var tb0) == "héllo" && !tb0
            && IngestRules.Gunzip(Encoding.UTF8.GetBytes("plain text"), 1000, out var tb1) is null && !tb1
            && IngestRules.Gunzip(Gz(new string('x', 5000)), 1000, out var tb2) is null && tb2);
        var ack200 = JsonNode.Parse(IngestRules.Ack(7, new RelayReply(200, "{\"ok\":true,\"agentId\":1,\"seq\":7,\"duplicate\":true,\"ackedSeq\":9,\"maxSeq\":9,\"stored\":0,\"appliedSeq\":6,\"applied\":0,\"resendFrom\":null,\"error\":\"apply stopped\",\"note\":\"x\"}")))!.AsObject();
        check("ack: a 200 becomes {type:ingest_ack, ok:true, seq, ackedSeq, maxSeq, appliedSeq, duplicate, error (apply error), note}, flat, without agentId",
            ack200["type"]!.ToString() == "ingest_ack" && ack200["ok"]!.GetValue<bool>() && ack200["seq"]!.GetValue<long>() == 7 && ack200["ackedSeq"]!.GetValue<long>() == 9
            && ack200["duplicate"]!.GetValue<bool>() && ack200["appliedSeq"]!.GetValue<long>() == 6 && ack200["error"]!.ToString() == "apply stopped" && !ack200.ContainsKey("agentId"), ack200.ToJsonString());
        JsonObject A(int st, string body = "") => JsonNode.Parse(IngestRules.Ack(3, new RelayReply(st, body)))!.AsObject();
        check("ack: 409 / 400 / 413 pass through with the service's error; 0 -> 503 unreachable; -1 -> 504 timeout; key refused (401/403) -> 502; 500 stays 5xx; junk 200 -> 502",
            A(409, "{\"error\":\"seq reuse\"}") is { } a9 && !a9["ok"]!.GetValue<bool>() && a9["status"]!.GetValue<int>() == 409 && a9["error"]!.ToString() == "seq reuse" && a9["seq"]!.GetValue<long>() == 3
            && A(400, "{\"error\":\"bad\"}")["status"]!.GetValue<int>() == 400 && A(413)["status"]!.GetValue<int>() == 413
            && A(0)["status"]!.GetValue<int>() == 503 && A(-1)["status"]!.GetValue<int>() == 504
            && A(401)["status"]!.GetValue<int>() == 502 && A(403)["status"]!.GetValue<int>() == 502 && A(500, "{\"error\":\"db\"}")["status"]!.GetValue<int>() == 500
            && A(200, "not json")["status"]!.GetValue<int>() == 502 && A(404)["status"]!.GetValue<int>() == 502);
        var sr = JsonNode.Parse(IngestRules.StatusResult(11, new RelayReply(200, "{\"ackedSeq\":4}")))!.AsObject();
        check("status result: {type:ingest_status_result, id, ok:true, status:{...}}; failures ok:false + error",
            sr["id"]!.GetValue<long>() == 11 && sr["ok"]!.GetValue<bool>() && sr["status"]!["ackedSeq"]!.GetValue<long>() == 4
            && !JsonNode.Parse(IngestRules.StatusResult(11, new RelayReply(0, "")))!["ok"]!.GetValue<bool>());
        var rr = JsonNode.Parse(IngestRules.RebaseResult(5, new RelayReply(200, "{\"lost\":2,\"ackedSeq\":41}")))!.AsObject();
        check("rebase result: {type:ingest_rebase_result, id, ok:true, result:{...}}; a 400 / unreachable service -> ok:false + the error",
            rr["type"]!.ToString() == "ingest_rebase_result" && rr["id"]!.GetValue<long>() == 5 && rr["ok"]!.GetValue<bool>() && rr["result"]!["lost"]!.GetValue<int>() == 2
            && JsonNode.Parse(IngestRules.RebaseResult(5, new RelayReply(400, "{\"error\":\"nextSeq must be > 0\"}")))!["error"]!.ToString() == "nextSeq must be > 0"
            && !JsonNode.Parse(IngestRules.RebaseResult(5, new RelayReply(0, "")))!["ok"]!.GetValue<bool>());

        // ---------------------------------------------------------------- over a real WebSocket
        var repo = NewRepo();
        using var svc = new FakeService();
        var cfg = new HubConfig { Hub = { PollMs = 250 }, WarhornData = { Url = svc.Url, Key = ServiceKey, TimeoutSeconds = 5 } };
        var app = HubApp.Build(repo, cfg, 0);
        await app.StartAsync();
        var ws0 = new Uri(app.Urls.First().Replace("http://", "ws://") + "/agent/ws");
        async Task<Client?> Connect(string token)
        {
            var ws = new ClientWebSocket();
            ws.Options.SetRequestHeader("Authorization", "Bearer " + token);
            try { using var c = new CancellationTokenSource(5000); await ws.ConnectAsync(ws0, c.Token); var cl = new Client(ws); cl.StartReading(); return cl; }
            catch { ws.Dispose(); return null; }
        }
        var a1 = (await Connect(Token1))!;
        var a2 = (await Connect(Token2))!;

        await a1.Binary(Gz(Batch(1, 3)));
        check("relay: a gzip binary frame is POSTed to /ingest with X-Warhorn-Key AND X-Warhorn-Agent (the authenticated agent, the service's only source of the id); the body's agentId is that agent (1), not the claimed 999",
            await Until(() => svc.Snapshot().Any(r => r.Path == "/ingest")) && svc.Snapshot().First(r => r.Path == "/ingest") is { Method: "POST", Key: ServiceKey, Agent: "1" } r0
            && JsonNode.Parse(r0.Body)!["agentId"]!.GetValue<long>() == 1 && JsonNode.Parse(r0.Body)!["records"]!.AsArray().Count == 3);
        check("relay: the service's ack goes back as ingest_ack (seq, ok, ackedSeq, maxSeq, stored, appliedSeq, note)",
            await Until(() => a1.Of("ingest_ack").Count == 1) && a1.Of("ingest_ack")[0] is { } k && k["ok"]!.GetValue<bool>() && k["seq"]!.GetValue<long>() == 1 && k["ackedSeq"]!.GetValue<long>() == 1 && k["stored"]!.GetValue<int>() == 3 && k["note"]!.ToString() == "stored");
        await a2.Binary(Gz(Batch(1, 1, agentId: 1)));   // agent 2 claims to be agent 1
        check("isolation: agent 2 claiming agentId 1 writes to ITS OWN stream (the relayed body says 2)",
            await Until(() => svc.Snapshot().Count(r => r.Path == "/ingest") == 2) && JsonNode.Parse(svc.Snapshot().Where(r => r.Path == "/ingest").Last().Body)!["agentId"]!.GetValue<long>() == 2);
        await a1.Text(Batch(2, 1));
        check("relay: a plain text `ingest` message works too", await Until(() => a1.Of("ingest_ack").Count == 2) && a1.Of("ingest_ack")[1]["seq"]!.GetValue<long>() == 2 && a1.Of("ingest_ack")[1]["ok"]!.GetValue<bool>());
        await a1.Text("{\"type\":\"ingest_status\",\"id\":77}");
        check("status: ingest_status {id} -> GET /ingest/status with the key + X-Warhorn-Agent (the authenticated id; the message's own fields are never used) -> ingest_status_result {id, ok, status}",
            await Until(() => a1.Of("ingest_status_result").Count == 1) && a1.Of("ingest_status_result")[0] is { } st && st["id"]!.GetValue<long>() == 77 && st["ok"]!.GetValue<bool>()
            && st["status"]!["maxSeq"]!.GetValue<long>() == 6 && svc.Snapshot().Any(r => r.Method == "GET" && r.Path == "/ingest/status" && r.Key == ServiceKey && r.Agent == "1"));
        await a1.Text("{\"type\":\"ingest_rebase\",\"id\":5,\"nextSeq\":41,\"agent\":2}");
        check("rebase: ingest_rebase {id, nextSeq} -> POST /ingest/rebase {nextSeq} with the key + X-Warhorn-Agent 1 (a claimed agent 2 in the message is ignored) -> ingest_rebase_result {id, ok, result}",
            await Until(() => a1.Of("ingest_rebase_result").Count == 1) && a1.Of("ingest_rebase_result")[0] is { } rb && rb["ok"]!.GetValue<bool>() && rb["result"]!["lost"]!.GetValue<int>() == 2
            && svc.Snapshot().Any(r => r.Method == "POST" && r.Path == "/ingest/rebase" && r.Agent == "1" && r.Key == ServiceKey && r.Body == "{\"nextSeq\":41}"));
        await a1.Text("{\"type\":\"ingest_rebase\",\"id\":6,\"nextSeq\":0}");
        check("rebase: a missing / non-positive nextSeq is refused by the hub (result ok:false, nothing relayed)",
            await Until(() => a1.Of("ingest_rebase_result").Count == 2) && !a1.Of("ingest_rebase_result")[1]["ok"]!.GetValue<bool>() && svc.Snapshot().Count(r => r.Path == "/ingest/rebase") == 1);
        var wire = string.Concat(a1.Got.Concat(a2.Got).Select(o => o.ToJsonString()));
        check("secrets: the service key never appears in anything sent to an agent", !wire.Contains(ServiceKey));

        // ---------------------------------------------------------------- failures
        svc.Respond = (_, _) => (409, "{\"error\":\"seq 3 was already stored with 9 records\"}");
        await a1.Binary(Gz(Batch(3)));
        check("failure: the service's 409 comes back as ack {ok:false, status:409, error}",
            await Until(() => a1.Of("ingest_ack").Count == 3) && a1.Of("ingest_ack")[2] is { } c9 && !c9["ok"]!.GetValue<bool>() && c9["status"]!.GetValue<int>() == 409 && c9["error"]!.ToString().Contains("already stored") && c9["seq"]!.GetValue<long>() == 3);
        svc.Respond = (_, _) => (400, "{\"error\":\"records[0].type 'X' is unknown\"}");
        await a1.Binary(Gz(Batch(4)));
        check("failure: a 400 passes through (the agent quarantines the batch)", await Until(() => a1.Of("ingest_ack").Count == 4) && a1.Of("ingest_ack")[3]["status"]!.GetValue<int>() == 400);
        svc.Respond = (_, _) => (401, "{\"error\":\"missing or wrong X-Warhorn-Key\"}");
        await a1.Binary(Gz(Batch(5)));
        check("failure: a wrong hub key is a retryable 502 for the agent (not a 401 it might read as its own token)", await Until(() => a1.Of("ingest_ack").Count == 5) && a1.Of("ingest_ack")[4]["status"]!.GetValue<int>() == 502);
        svc.Respond = (p, b) => (500, "{\"error\":\"db down\"}");
        await a1.Binary(Gz(Batch(6)));
        check("failure: a 500 stays a 5xx ack", await Until(() => a1.Of("ingest_ack").Count == 6) && a1.Of("ingest_ack")[5]["status"]!.GetValue<int>() == 500 && !a1.Of("ingest_ack")[5]["ok"]!.GetValue<bool>());
        svc.Dispose();
        await a1.Binary(Gz(Batch(7)));
        check("failure: service not running -> ack 503 (retryable), the socket stays open", await Until(() => a1.Of("ingest_ack").Count == 7) && a1.Of("ingest_ack")[6]["status"]!.GetValue<int>() == 503 && a1.Ws.State == WebSocketState.Open);
        await a1.Text("{\"type\":\"ingest_status\",\"id\":78}");
        check("failure: status while the service is down -> ingest_status_result ok:false", await Until(() => a1.Of("ingest_status_result").Count == 2) && !a1.Of("ingest_status_result")[1]["ok"]!.GetValue<bool>());

        // ---------------------------------------------------------------- bad input
        await a1.Text("{\"type\":\"ingest\",\"batch\":{\"seq\":9,\"schema\":3,\"records\":[]}}");
        check("input: a bad batch is answered with ack 400 (seq included) and NOT relayed", await Until(() => a1.Of("ingest_ack").Count == 8) && a1.Of("ingest_ack")[7]["status"]!.GetValue<int>() == 400 && a1.Of("ingest_ack")[7]["seq"]!.GetValue<long>() == 9);
        await a1.Binary(Encoding.UTF8.GetBytes("this is not gzip"));
        check("input: a binary frame that is not gzip -> ack 400", await Until(() => a1.Of("ingest_ack").Count == 9) && a1.Of("ingest_ack")[8]["status"]!.GetValue<int>() == 400);
        await a1.Binary(Gz("{\"type\":\"state\",\"emulators\":[]}"));
        check("input: a binary frame holding another message type -> ack 400 (binary is for ingest only)", await Until(() => a1.Of("ingest_ack").Count == 10) && a1.Of("ingest_ack")[9]["status"]!.GetValue<int>() == 400);
        await a1.Binary(Gz("{\"type\":\"ingest\",\"batch\":{\"seq\":10,\"schema\":1,\"records\":[],\"pad\":\"" + new string('z', IngestRules.MaxRawBytes + 10) + "\"}}"));
        check("input: a frame that inflates past 32 MB -> ack 413, the connection stays open", await Until(() => a1.Of("ingest_ack").Count == 11) && a1.Of("ingest_ack")[10]["status"]!.GetValue<int>() == 413 && a1.Ws.State == WebSocketState.Open);
        var rnd = new byte[IngestRules.MaxFrameBytes + 1024];
        new Random(1).NextBytes(rnd);
        try { await a2.Binary(rnd); } catch { /* the hub closes while we send */ }
        check("input: a binary frame over 4 MB closes the connection (message too large)", await Until(() => a2.Ws.State != WebSocketState.Open, 5000));
        try { a1.Ws.Abort(); } catch { }
        await app.StopAsync();

        // ---------------------------------------------------------------- slow service / flood / timeout / unconfigured
        using var slow = new FakeService { DelayMs = 800 };
        var repo2 = NewRepo();
        var app2 = HubApp.Build(repo2, new HubConfig { Hub = { PollMs = 250 }, WarhornData = { Url = slow.Url, Key = ServiceKey, TimeoutSeconds = 5 } }, 0);
        await app2.StartAsync();
        var ws2 = new Uri(app2.Urls.First().Replace("http://", "ws://") + "/agent/ws");
        var s1 = new ClientWebSocket(); s1.Options.SetRequestHeader("Authorization", "Bearer " + Token1);
        await s1.ConnectAsync(ws2, CancellationToken.None);
        var c1 = new Client(s1); c1.StartReading();
        var sw = System.Diagnostics.Stopwatch.StartNew();
        await c1.Binary(Gz(Batch(1)));
        await c1.Text("{\"type\":\"state\",\"version\":\"7.7.7\",\"uptimeSec\":1,\"emulators\":[],\"results\":[]}");
        var stateApplied = await Until(() => repo2.Agents[1].Version == "7.7.7", 600);
        check("never blocks the socket: while the service takes 800 ms, a state message sent right behind the batch is applied within 600 ms", stateApplied && sw.ElapsedMilliseconds < 790, sw.ElapsedMilliseconds + " ms");
        check("...and the slow batch's ack still arrives afterwards", await Until(() => c1.Of("ingest_ack").Count == 1, 3000) && c1.Of("ingest_ack")[0]["ok"]!.GetValue<bool>());
        for (var i = 2; i <= 9; i++) await c1.Binary(Gz(Batch(i)));
        await Until(() => c1.Of("ingest_ack").Count >= 6, 8000);
        var acks = c1.Of("ingest_ack");
        check("flood: more batches in flight than the queue holds (1 + 4) are answered with 429 at once, never buffered without bound", acks.Any(a => !a["ok"]!.GetValue<bool>() && a["status"]!.GetValue<int>() == 429), string.Join(",", acks.Select(a => a["seq"] + ":" + a["status"])));
        await Until(() => c1.Of("ingest_ack").Count == 9, 10000);
        var okSeqs = c1.Of("ingest_ack").Where(a => a["ok"]!.GetValue<bool>()).Select(a => a["seq"]!.GetValue<long>()).ToList();
        check("order: the accepted batches are relayed and acknowledged in the order they were sent", okSeqs.SequenceEqual(okSeqs.OrderBy(x => x)) && okSeqs.Count >= 5, string.Join(",", okSeqs));
        try { s1.Abort(); } catch { }
        await app2.StopAsync();

        var app3 = HubApp.Build(NewRepo(), new HubConfig { Hub = { PollMs = 250 }, WarhornData = { Url = slow.Url, Key = ServiceKey, TimeoutSeconds = 1 } }, 0);
        await app3.StartAsync();
        var s3 = new ClientWebSocket(); s3.Options.SetRequestHeader("Authorization", "Bearer " + Token1);
        await s3.ConnectAsync(new Uri(app3.Urls.First().Replace("http://", "ws://") + "/agent/ws"), CancellationToken.None);
        var c3 = new Client(s3); c3.StartReading();
        slow.DelayMs = 2500;
        await c3.Binary(Gz(Batch(1)));
        check("timeout: a service slower than the hub's limit -> ack 504", await Until(() => c3.Of("ingest_ack").Count == 1, 6000) && c3.Of("ingest_ack")[0]["status"]!.GetValue<int>() == 504);
        try { s3.Abort(); } catch { }
        await app3.StopAsync();

        var app4 = HubApp.Build(NewRepo(), new HubConfig { Hub = { PollMs = 250 } }, 0);
        await app4.StartAsync();
        var s4 = new ClientWebSocket(); s4.Options.SetRequestHeader("Authorization", "Bearer " + Token1);
        await s4.ConnectAsync(new Uri(app4.Urls.First().Replace("http://", "ws://") + "/agent/ws"), CancellationToken.None);
        var c4 = new Client(s4); c4.StartReading();
        await c4.Binary(Gz(Batch(1)));
        await c4.Text("{\"type\":\"ingest_status\",\"id\":1}");
        await c4.Text("{\"type\":\"ingest_rebase\",\"id\":2,\"nextSeq\":5}");
        check("unconfigured: no warhorn_data url -> ack 503 and failed status / rebase results (nothing is attempted, the socket stays open)",
            await Until(() => c4.Of("ingest_ack").Count == 1 && c4.Of("ingest_status_result").Count == 1 && c4.Of("ingest_rebase_result").Count == 1) && !c4.Of("ingest_rebase_result")[0]["ok"]!.GetValue<bool>() && c4.Of("ingest_ack")[0]["status"]!.GetValue<int>() == 503 && !c4.Of("ingest_status_result")[0]["ok"]!.GetValue<bool>() && s4.State == WebSocketState.Open);
        try { s4.Abort(); } catch { }
        await app4.StopAsync();
    }
}
