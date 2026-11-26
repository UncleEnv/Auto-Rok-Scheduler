using System.Collections.Concurrent;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace RokBotWorker;

/// <summary>
/// Live troop counts ("7/7 troops out · 5 gather · 2 on the way") for auto-rok.pro bots, kept
/// fresh about once a minute — without a browser and without signing in again.
///
/// How it stays light on auto-rok.pro:
/// • It reuses the session a browser run already signed in (cookies + that browser's user
///   agent, held in memory only) and makes one small JSON call per game tab: the same
///   `TabOverview` the site's own Overview page polls every 15 seconds while it is open.
/// • It only polls bots someone is looking at in the portal (bots.viewed_at, set by the
///   page's status poll). Nobody watching = zero requests.
/// • A session the site rejects is dropped, never retried; the next browser run (hourly
///   stats check, a schedule slot, a manual Check) brings a fresh one. If someone is watching
///   a bot with no session, one read-only check is queued — at most every 10 minutes.
/// </summary>
public sealed class LivePoller(WorkerConfig cfg, Db db)
{
    private sealed class Session
    {
        public required string Cookie;
        public required string UserAgent;
        public required string Origin;
        public string[] TabIds = [];
        public DateTime LastPoll = DateTime.MinValue;
        /// <summary>When the 24 h / 7 d stats were last read (by the browser run, or by us).</summary>
        public DateTime LastStats = DateTime.UtcNow;
        public int Failures;
    }

    // The order and wording auto-rok.pro's own Troops bar uses.
    private static readonly (string Kind, string Label)[] Kinds =
    [
        ("work", "gather"), ("rally", "rally"), ("attack", "attack"), ("out", "on the way"), ("home", "returning"),
        ("stand", "stationed"), ("reinforce", "reinforce"), ("recover", "recovering"), ("dead", "defeated"),
    ];

    private readonly ConcurrentDictionary<uint, Session> _sessions = new();
    private readonly HttpClient _http = new(new SocketsHttpHandler { UseCookies = false, AutomaticDecompression = DecompressionMethods.All })
    {
        Timeout = TimeSpan.FromSeconds(20),
    };

    /// <summary>Called after every successful browser run of an auto-rok bot.</summary>
    public void Remember(uint botId, string? cookie, string? userAgent, string baseUrl, string? statsJson)
    {
        if (string.IsNullOrWhiteSpace(cookie)) return;
        var s = new Session
        {
            Cookie = cookie,
            UserAgent = string.IsNullOrWhiteSpace(userAgent) ? "Mozilla/5.0" : userAgent,
            Origin = baseUrl.TrimEnd('/'),
        };
        try
        {
            // The stats already list the login's game tabs; saves a Devices call.
            if (statsJson != null && JsonNode.Parse(statsJson)?["tabs"] is JsonArray tabs)
                s.TabIds = tabs.Select(t => (string?)t?["id"]).Where(id => !string.IsNullOrEmpty(id)).Select(id => id!).ToArray();
        }
        catch { /* falls back to Devices on the first poll */ }
        _sessions[botId] = s;
    }

    public async Task TickAsync(CancellationToken ct)
    {
        if (cfg.Worker.LiveSeconds <= 0) return;
        var watched = await db.WatchedAutoRokBotsAsync(cfg.Worker.LiveViewMinutes, ct);
        var now = DateTime.UtcNow;
        var polls = new List<Task>();
        foreach (var botId in watched)
        {
            if (!_sessions.TryGetValue(botId, out var s))
            {
                if (await db.QueueLiveBootstrapAsync(botId, ct))
                    Log.Info($"bot {botId}: being watched without a live session; queued a read-only check.");
                continue;
            }
            if (now - s.LastPoll < TimeSpan.FromSeconds(cfg.Worker.LiveSeconds)) continue;
            s.LastPoll = now;
            polls.Add(PollAsync(botId, s, ct));
        }
        await Task.WhenAll(polls);
    }

    private async Task PollAsync(uint botId, Session s, CancellationToken ct)
    {
        try
        {
            if (s.TabIds.Length == 0)
            {
                var devices = await CallAsync(s, "Devices", [], ct);
                s.TabIds = devices?.AsArray().Select(d => (string?)d?["id"]).Where(id => !string.IsNullOrEmpty(id)).Select(id => id!).ToArray() ?? [];
            }

            var tabs = new JsonArray();
            foreach (var tab in s.TabIds)
            {
                var o = await CallAsync(s, "TabOverview", [tab], ct);
                tabs.Add(Summarise(tab, o));
            }
            var live = new JsonObject { ["at"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds(), ["tabs"] = tabs };
            await db.SaveLiveAsync(botId, live.ToJsonString());

            // The farming stats change all day (gems land in batches as marches report back),
            // so a watched bot's are re-read too — less often than troops, same session.
            if (cfg.Worker.LiveStatsSeconds > 0 && DateTime.UtcNow - s.LastStats >= TimeSpan.FromSeconds(cfg.Worker.LiveStatsSeconds))
            {
                s.LastStats = DateTime.UtcNow;
                await db.SaveStatsAsync(botId, await ReadStatsAsync(s, ct));
            }
            s.Failures = 0;
        }
        catch (HttpRequestException ex) when (ex.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
        {
            _sessions.TryRemove(botId, out _);
            Log.Info($"bot {botId}: live session no longer accepted ({(int)ex.StatusCode!}); waiting for the next browser run.");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            if (++s.Failures >= 3)
            {
                _sessions.TryRemove(botId, out _);
                Log.Warn($"bot {botId}: live polling failed 3 times ({ex.Message}); dropped the session.");
            }
        }
    }

    /// <summary>
    /// The farming stats over plain HTTPS — the same calls and the same JSON shape as
    /// SiteConfig.StatsScript does inside the browser (keep the two in step): per game tab,
    /// TabStats over 24 h (active time, gems with bonus/nodes, barbarians, forts) and over
    /// 7 days (gem buckets summed per hour).
    /// </summary>
    private async Task<string> ReadStatsAsync(Session s, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var devices = await CallAsync(s, "Devices", [], ct) as JsonArray ?? [];
        var tabs = new JsonArray();
        foreach (var d in devices)
        {
            var id = (string?)d?["id"];
            if (string.IsNullOrEmpty(id)) continue;
            var day = await CallAsync(s, "TabStats", [id, "", now - 86400, now], ct);
            var week = await CallAsync(s, "TabStats", [id, "", now - 7 * 86400, now], ct);
            var mail = day?["mail"];
            var gem = (mail?["gathered"] as JsonArray)?.FirstOrDefault(x => (int?)x?["res_type"] == 5);

            var hourly = new SortedDictionary<long, long>();
            foreach (var b in week?["mail"]?["gems"] as JsonArray ?? [])
            {
                if (b is not JsonArray { Count: >= 2 } pair) continue;
                var ts = (long?)pair[0] ?? 0;
                var h = ts - ts % 3600;
                hourly[h] = hourly.GetValueOrDefault(h) + ((long?)pair[1] ?? 0);
            }

            tabs.Add(new JsonObject
            {
                ["id"] = id,
                ["name"] = (string?)d?["char"]?["name"] ?? (string?)d?["gov"]?["name"] ?? "",
                ["tag"] = (string?)d?["char"]?["tag"] ?? "",
                ["state"] = (string?)d?["state"] ?? "",
                ["auto"] = (bool?)d?["auto"] ?? false,
                ["day"] = new JsonObject
                {
                    ["active"] = (long?)mail?["active"]?["seconds"] ?? 0,
                    ["of"] = (long?)mail?["active"]?["of_seconds"] ?? 0,
                    ["gems"] = (long?)gem?["amount"] ?? 0,
                    ["bonus"] = (long?)gem?["bonus"] ?? 0,
                    ["nodes"] = (long?)gem?["nodes"] ?? 0,
                    ["barbs"] = (long?)mail?["barb"]?["kills"] ?? 0,
                    ["crystal"] = (long?)mail?["barb"]?["summary"]?["crystal"] ?? 0,
                    ["forts"] = (long?)mail?["rally"]?["kills"] ?? 0,
                    ["rallies"] = (long?)mail?["rally"]?["rallies"] ?? 0,
                },
                ["gems"] = new JsonArray(hourly.Select(kv => (JsonNode)new JsonArray(kv.Key, kv.Value)).ToArray()),
            });
        }
        return new JsonObject { ["at"] = now, ["tabs"] = tabs }.ToJsonString();
    }

    /// <summary>Counts per march kind, exactly as the site's bar computes them.</summary>
    private static JsonObject Summarise(string tab, JsonNode? o)
    {
        var result = new JsonObject { ["id"] = tab };
        // Action points come in the same TabOverview reply — no extra call.
        if (o?["ap"] is JsonObject ap && ap["max"] is not null)
            result["ap"] = new JsonObject
            {
                ["cur"] = (int?)ap["cur"] ?? 0,
                ["max"] = (int?)ap["max"] ?? 0,
                ["perHour"] = (int?)ap["perHour"] ?? 0,
                ["at"] = (long?)ap["at"] ?? DateTimeOffset.UtcNow.ToUnixTimeSeconds(),   // when `cur` was read
            };
        if (o?["marches"] is not JsonArray marches)
        {
            result["off"] = true;   // game not running: the site shows no troop data either
            return result;
        }
        var counts = new Dictionary<string, int>();
        foreach (var m in marches)
        {
            var kind = (string?)m?["show"];
            if (string.IsNullOrEmpty(kind)) kind = (string?)m?["phase"] ?? "";
            counts[kind] = counts.GetValueOrDefault(kind) + 1;
        }
        // Your own rally counts as one more rally — unless its troop is already listed as a
        // leading march. Same rule as the site's bar (Overview → Troops).
        if (o["rally"] is JsonObject rally
            && !(IsTruthy(rally["troop"]) && marches.Any(m => (bool?)m?["leader"] == true)))
            counts["rally"] = counts.GetValueOrDefault("rally") + 1;

        var parts = new JsonArray();
        foreach (var (kind, label) in Kinds)
            if (counts.GetValueOrDefault(kind) is var n and > 0)
                parts.Add(new JsonObject { ["kind"] = kind, ["n"] = n, ["label"] = label });

        result["out"] = marches.Count;
        if (o["slots"] is JsonObject slots)
        {
            result["used"] = (int?)slots["used"] ?? marches.Count;
            result["limit"] = (int?)slots["limit"] ?? 0;
        }
        result["parts"] = parts;
        result["age"] = (int)Math.Round(((double?)o["marchesAgeMs"] ?? 0) / 1000);
        return result;
    }

    private static bool IsTruthy(JsonNode? n) => n switch
    {
        null => false,
        JsonValue v when v.TryGetValue<bool>(out var b) => b,
        JsonValue v when v.TryGetValue<double>(out var d) => d != 0,
        JsonValue v when v.TryGetValue<string>(out var s) => s.Length > 0,
        _ => true,
    };

    private async Task<JsonNode?> CallAsync(Session s, string method, object[] args, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, s.Origin + "/api/call")
        {
            Content = new StringContent(JsonSerializer.Serialize(new { m = method, a = args }), Encoding.UTF8, "application/json"),
        };
        req.Headers.TryAddWithoutValidation("Cookie", s.Cookie);
        req.Headers.TryAddWithoutValidation("User-Agent", s.UserAgent);
        req.Headers.TryAddWithoutValidation("X-Rok", "1");
        req.Headers.TryAddWithoutValidation("X-Rok-Lang", "en");
        req.Headers.TryAddWithoutValidation("Origin", s.Origin);
        req.Headers.TryAddWithoutValidation("Referer", s.Origin + "/tabs");
        using var res = await _http.SendAsync(req, ct);
        if (res.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            throw new HttpRequestException($"{method}: {(int)res.StatusCode}", null, res.StatusCode);
        res.EnsureSuccessStatusCode();
        var body = JsonNode.Parse(await res.Content.ReadAsStringAsync(ct));
        if (body?["e"] is JsonValue e && (string?)e is { Length: > 0 } err) throw new InvalidOperationException($"{method}: {err}");
        return body?["r"];
    }
}
