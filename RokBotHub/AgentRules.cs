using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace RokBotHub;

/// <summary>
/// The agent-state rules, a line-for-line mirror of RokBotWeb/src/warhorn.php (agent_str, agent_int, agent_time,
/// agent_clean_pc, agent_clean_emulator, the validation and the writes of agent_v1_heartbeat). PHP and the hub MUST agree:
/// change one, change the other (and the fixture in RokBotHub.Tests). Documented in docs/agents/portal.md "Agent hub".
/// </summary>
public static partial class AgentRules
{
    public const int MaxPayloadBytes = 80000, MaxDiagnosticsBytes = 24000;
    public const int MaxEmulators = 32, MaxResults = 100, MaxMessageBytes = 262144, CommandTtlSeconds = 600, MaxClaim = 20;
    public const string TokenPrefix = "rba_";
    /// <summary>Phase A (warhorn-v2-architecture 7): state.bot.marches kept up to this many bytes; configs per message; settings / account size caps; pending-edit window.</summary>
    public const int MaxMarchesBytes = 120000, MaxConfigs = 32, MaxSettingsBytes = 200000, MaxAccountBytes = 8192, PendingWindowSeconds = 900;

    [GeneratedRegex("^[A-Za-z0-9_-]{1,40}$")] public static partial Regex EmuKey();
    [GeneratedRegex("^rba_[A-Za-z0-9_-]{43}$")] private static partial Regex TokenShape();
    [GeneratedRegex(@"[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]")] private static partial Regex Control();
    [GeneratedRegex(@"^\d{4}-\d{2}-\d{2}$")] private static partial Regex DayShape();
    [GeneratedRegex("^[0-9a-f]{64}$")] private static partial Regex Sha256Hex();
    [GeneratedRegex("^[a-z0-9_]{1,40}$")] private static partial Regex NameKey();
    [GeneratedRegex("pass|secret|token", RegexOptions.IgnoreCase)] private static partial Regex HardSecretKey();
    [GeneratedRegex("api_?key|captcha", RegexOptions.IgnoreCase)] private static partial Regex MaskedKey();

    /// <summary>json_encode(..., JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE).</summary>
    public static readonly JsonSerializerOptions JsonOut = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    public static bool TokenLooksValid(string token) => TokenShape().IsMatch(token);

    /// <summary>api_token_hash(): SHA-256, lowercase hex.</summary>
    public static string TokenHash(string token) => Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(token)));

    /// <summary>Value of "Authorization: Bearer x" (like api_presented_token for the header form), else null.</summary>
    public static string? BearerToken(string? header)
    {
        if (header is null) return null;
        const string p = "Bearer ";
        return header.StartsWith(p, StringComparison.OrdinalIgnoreCase) && header.Length > p.Length ? header[p.Length..].Trim() : null;
    }

    // ------------------------------------------------------------ scalar cleaners

    private static readonly char[] PhpTrim = [' ', '\t', '\n', '\r', '\0', '\u000B'];

    /// <summary>agent_str: a string, valid text, no control characters, trimmed, cut to <paramref name="max"/> characters (code points); empty = null.</summary>
    public static string? Str(JsonNode? n, int max)
    {
        if (n is not JsonValue v || !v.TryGetValue<string>(out var s)) return null;
        s = Control().Replace(ScrubSurrogates(s), "").Trim(PhpTrim);
        if (s.Length == 0) return null;
        var runes = 0;
        for (var i = 0; i < s.Length; i += char.IsHighSurrogate(s[i]) && i + 1 < s.Length ? 2 : 1)
            if (++runes > max) return s[..i];
        return s;
    }

    private static string ScrubSurrogates(string s)
    {
        StringBuilder? b = null;
        for (var i = 0; i < s.Length; i++)
        {
            var bad = char.IsHighSurrogate(s[i]) ? !(i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]))
                : char.IsLowSurrogate(s[i]) && !(i > 0 && char.IsHighSurrogate(s[i - 1]));
            if (bad) { b ??= new StringBuilder(s, 0, i, s.Length); b.Append('�'); }
            else b?.Append(s[i]);
        }
        return b?.ToString() ?? s;
    }

    /// <summary>agent_int: int / float / numeric string, truncated to an integer and clamped to [min, max]; anything else null.</summary>
    public static long? Int(JsonNode? n, long min, long max)
    {
        if (n is not JsonValue v) return null;
        double d;
        if (v.GetValueKind() == JsonValueKind.Number) d = double.Parse(v.ToJsonString(), NumberStyles.Float, CultureInfo.InvariantCulture);
        else if (v.TryGetValue<string>(out var s) && double.TryParse(s.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var ds)) d = ds;
        else return null;
        if (double.IsNaN(d)) return null;
        var t = Math.Truncate(d);
        return t < min ? min : t > max ? max : (long)t;
    }

    /// <summary>agent_time: parseable time between 2000 and now + 10 years -> "2026-11-30T08:59:52Z", else null.</summary>
    public static string? Time(JsonNode? n, DateTime now)
    {
        if (n is not JsonValue v || !v.TryGetValue<string>(out var s) || s.Length > 40) return null;
        if (!DateTimeOffset.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var t)) return null;
        var u = t.UtcDateTime;
        return u < new DateTime(2000, 1, 1, 0, 0, 0, DateTimeKind.Utc) || u > now.AddDays(3650) ? null : u.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
    }

    private static bool Truthy(JsonNode? n) => n is JsonValue v && (v.TryGetValue<bool>(out var b) ? b
        : v.GetValueKind() == JsonValueKind.Number ? double.Parse(v.ToJsonString(), NumberStyles.Float, CultureInfo.InvariantCulture) != 0 : v.TryGetValue<string>(out var s) && s != "" && s != "0");

    // ------------------------------------------------------------ cleaners

    /// <summary>agent_clean_pc: host 80, os 120, version 40.</summary>
    public static JsonObject CleanPc(JsonObject pc)
    {
        var o = new JsonObject();
        foreach (var (k, max) in new[] { ("host", 80), ("os", 120), ("version", 40) })
            if (Str(pc[k], max) is { } s) o[k] = s;
        return o;
    }

    /// <summary>agent_clean_emulator: the whitelisted shape that is stored (key order as in PHP).</summary>
    public static JsonObject CleanEmulator(JsonObject e, DateTime now)
    {
        var o = new JsonObject
        {
            ["name"] = Str(e["name"], 80),
            ["adb"] = Str(e["adb"], 60),
            ["running"] = e["running"] is null ? null : Truthy(e["running"]),
            ["bot"] = null,
        };
        if (e["bot"] is JsonObject b)
        {
            var gains = new JsonObject();
            foreach (var k in new[] { "food", "wood", "stone", "gold", "gems" })
                gains[k] = Int((b["gainsToday"] as JsonObject)?[k], 0, 9007199254740991) ?? 0;
            o["bot"] = new JsonObject
            {
                ["config"] = Str(b["config"], 80),
                ["title"] = Str(b["title"], 80),
                ["state"] = Str(b["state"], 20)?.ToLowerInvariant(),
                ["detail"] = Str(b["detail"], 200),
                ["character"] = Str(b["character"], 80),
                ["gameAccount"] = Str(b["gameAccount"], 40),
                ["mode"] = Str(b["mode"], 20),
                ["marchesOut"] = Int(b["marchesOut"], 0, 99),
                ["marchesTotal"] = Int(b["marchesTotal"], 0, 99),
                ["allHomeAt"] = Time(b["allHomeAt"], now),
                ["lastLog"] = Str(b["lastLog"], 300),
                ["lastLogAt"] = Time(b["lastLogAt"], now),
                ["gainsToday"] = gains,
            };
            // Bot activity feed (agent_clean_activity / agent_clean_activity_item mirror these). Only kept when sent.
            var ob0 = (JsonObject)o["bot"]!;
            if (CleanActivity(b["activity"], now) is { Count: > 0 } act) ob0["activity"] = act;
            if (CleanActivityItem(b["lastActivity"], now) is { } la) ob0["lastActivity"] = la;
            // Phase A: the Scheduler-tile stats + the input of Warhorn's march bars. Only kept when sent (agent_clean_stats mirrors CleanStats).
            var ob = (JsonObject)o["bot"]!;
            if (b["stats"] is JsonObject st) ob["stats"] = CleanStats(st, now);
            if (b["timeline"] is JsonArray tl && CleanTimeline(tl) is { } tlc) ob["timeline"] = tlc;
            if (b["marches"] is JsonObject or JsonArray && Encoding.UTF8.GetByteCount(b["marches"]!.ToJsonString(JsonOut)) <= MaxMarchesBytes) ob["marches"] = b["marches"]!.DeepClone();
        }
        return o;
    }

    public static readonly string[] ActivityKinds = ["march", "chain", "city", "switch", "wait", "start", "stop", "warn", "info"];
    public const int ActivityMax = 20, ActivityScan = 40, ActivityText = 140;

    /// <summary>agent_clean_activity_item: {at, text, kind}; null without a text or a valid time; unknown kind = info.</summary>
    public static JsonObject? CleanActivityItem(JsonNode? n, DateTime now)
    {
        if (n is not JsonObject r) return null;
        var text = Str(r["text"], ActivityText);
        var at = Time(r["at"], now);
        if (text is null || at is null) return null;
        var kind = Str(r["kind"], 10)?.ToLowerInvariant() ?? "info";
        return new JsonObject { ["at"] = at, ["text"] = text, ["kind"] = Array.IndexOf(ActivityKinds, kind) >= 0 ? kind : "info" };
    }

    /// <summary>agent_clean_activity: the 20 newest clean items, newest first (junk skipped first; looks at the first 40 sent; stable sort by time).</summary>
    public static JsonArray CleanActivity(JsonNode? n, DateTime now)
    {
        var o = new JsonArray();
        if (n is not JsonArray arr) return o;
        foreach (var it in arr.Take(ActivityScan).Select(x => CleanActivityItem(x, now)).Where(x => x is not null).OrderByDescending(x => (string)x!["at"]!, StringComparer.Ordinal).Take(ActivityMax))
            o.Add(it);
        return o;
    }

    /// <summary>agent_clean_timeline: rows of Warhorn's multi-character Return timeline [{label, key, live, selected, data}], at most 12, kept up to 120 KB.</summary>
    public static JsonArray? CleanTimeline(JsonArray rows)
    {
        var o = new JsonArray();
        foreach (var r in rows.Take(12))
        {
            if (r is not JsonObject ro || Str(ro["label"], 80) is not { } label) continue;
            o.Add(new JsonObject { ["label"] = label, ["key"] = Str(ro["key"], 80) ?? Str(ro["governor"], 80) ?? label, ["live"] = Truthy(ro["live"]), ["selected"] = Truthy(ro["selected"]), ["data"] = ro["data"] is JsonObject or JsonArray ? ro["data"]!.DeepClone() : null });
        }
        return Encoding.UTF8.GetByteCount(o.ToJsonString(JsonOut)) <= MaxMarchesBytes ? o : null;
    }

    private static long N(JsonNode? n) => Int(n, 0, 9007199254740991) ?? 0;

    /// <summary>agent_clean_stats: the whitelisted state.bot.stats shape.</summary>
    public static JsonObject CleanStats(JsonObject st, DateTime now)
    {
        var res = new JsonObject();
        foreach (var k in new[] { "food", "wood", "stone", "gold" }) res[k] = N((st["res24h"] as JsonObject)?[k]);
        var daily = new JsonArray();
        if (st["daily7"] is JsonArray arr)
            foreach (var d in arr.Take(7))
            {
                var day = d is JsonObject dobj ? Str(dobj["day"], 10) : null;
                if (day is null || !DayShape().IsMatch(day)) continue;
                var dd = (JsonObject)d!;
                daily.Add(new JsonObject { ["day"] = day, ["gems"] = N(dd["gems"]), ["food"] = N(dd["food"]), ["wood"] = N(dd["wood"]), ["stone"] = N(dd["stone"]), ["gold"] = N(dd["gold"]) });
            }
        return new JsonObject
        {
            ["active24hSec"] = N(st["active24hSec"]), ["of24hSec"] = N(st["of24hSec"]),
            ["gems24h"] = N(st["gems24h"]), ["gemBonus24h"] = N(st["gemBonus24h"]), ["gemNodes24h"] = N(st["gemNodes24h"]),
            ["res24h"] = res, ["nodes24h"] = N(st["nodes24h"]), ["daily7"] = daily,
            ["barbs24h"] = N(st["barbs24h"]), ["forts24h"] = N(st["forts24h"]), ["crystal24h"] = N(st["crystal24h"]),
            ["at"] = Time(st["at"], now),
        };
    }

    /// <summary>agent_result_data: the optional flat result fields of apply_settings (applied, changed[], live[], pendingRestart[], version, status) -> a small clean object or null.</summary>
    public static JsonObject? ResultData(JsonObject r)
    {
        var d = new JsonObject();
        if (Str(r["applied"], 20) is { } a) d["applied"] = a;
        foreach (var k in new[] { "changed", "live", "pendingRestart" })
        {
            if (r[k] is not JsonArray list) continue;
            var o = new JsonArray();
            foreach (var x in list.Take(60)) if (Str(x, 80) is { } s) o.Add(s);
            d[k] = o;
        }
        if (Int(r["version"], 0, 4294967295) is { } v) d["version"] = v;
        if (Int(r["status"], 100, 599) is { } c) d["status"] = c;
        // ADDED 2026-12-01 (Phase C Logs / Diagnostics): the data of a read command (logs {lines}), bounded copy, <= 80 KB
        if (r["payload"] is JsonObject pl && AgentPayload.Clean(pl, MaxPayloadBytes) is { } cp) d["payload"] = cp;
        return d.Count > 0 ? d : null;
    }

    // ------------------------------------------------------------ configs (schema v7, warhorn_configs)

    /// <summary>One cleaned uploaded config (wh_config_clean).</summary>
    public sealed record ConfigUpload(string Name, string? GameAccount, string AccountJson, string SettingsJson, long Version, string Hash, string? PresetsJson = null, bool PresetsSet = false, string? DetectedJson = null, bool DetectedSet = false);

    /// <summary>What is stored for a config: Pending = source 'portal' AND an apply_settings for it is queued / sent (not older than the pending window).</summary>
    public sealed record ConfigState(long Id, long Version, string? Hash, string Source, bool Pending, bool Same = false);

    public enum ConfigAction { Insert, Overwrite, Conflict, Noop }

    /// <summary>wh_config_clean: null when unusable. The account entry loses secret-looking keys; hash = the agent's when it is 64 hex chars, else sha256 of the stored settings text.</summary>
    public static ConfigUpload? CleanConfig(JsonNode? c)
    {
        if (c is not JsonObject o) return null;
        var name = Str(o["name"], 80);
        if (name is null || o["settings"] is not JsonObject settings) return null;
        CleanNames(settings);
        var sj = settings.ToJsonString(JsonOut);
        if (Encoding.UTF8.GetByteCount(sj) > MaxSettingsBytes) return null;
        var account = new JsonObject();
        if (o["account"] is JsonObject acc)
            foreach (var (k, v) in acc)
            {
                if (HardSecretKey().IsMatch(k)) continue;   // never stored
                if (MaskedKey().IsMatch(k)) { account[k] = ((v as JsonValue)?.TryGetValue<string>(out var sv) == true ? sv : v is null ? "" : "x") == "" ? "" : "***"; continue; }   // only the mask
                account[k] = v?.DeepClone();
            }
        var aj = account.ToJsonString(JsonOut);
        if (Encoding.UTF8.GetByteCount(aj) > MaxAccountBytes) aj = "{}";
        var hash = (o["hash"] as JsonValue)?.TryGetValue<string>(out var hs) == true ? hs.Trim().ToLowerInvariant() : "";
        if (!Sha256Hex().IsMatch(hash)) hash = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(sj)));
        string? Extra(string key, out bool set)
        {
            set = o.ContainsKey(key);
            if (o[key] is not (JsonObject or JsonArray)) return null;
            var j = o[key]!.ToJsonString(JsonOut);
            return Encoding.UTF8.GetByteCount(j) <= MaxSettingsBytes ? j : null;
        }
        var presets = Extra("presets", out var ps);
        var detected = Extra("detectedCharacters", out var ds);
        return new ConfigUpload(name, Str(o["gameAccount"], 40), aj, sj, Int(o["version"], 0, 4294967295) ?? 1, hash, presets, ps, detected, ds);
    }

    /// <summary>wh_clean_keys: city task / feature names become ids and keys in the browser - only [a-z0-9_]{1,40} survive.</summary>
    private static void CleanNames(JsonObject settings)
    {
        static void Filter(JsonObject? o) { if (o is null) return; foreach (var k in o.Select(p => p.Key).ToList()) if (!NameKey().IsMatch(k)) o.Remove(k); }
        Filter(settings["features"] as JsonObject);
        Filter((settings["city_management"] as JsonObject)?["tasks"] as JsonObject);
    }

    /// <summary>wh_canon: sorted keys, integral numbers as integers, an empty list equals an empty object - for comparing two settings documents.</summary>
    public static string Canon(string json)
    {
        JsonNode? n;
        try { n = JsonNode.Parse(json); } catch (JsonException) { return json; }
        return CanonNode(n)?.ToJsonString(JsonOut) ?? "null";
    }
    private static JsonNode? CanonNode(JsonNode? n)
    {
        switch (n)
        {
            case JsonObject o:
                var r = new JsonObject();
                foreach (var k in o.Select(p => p.Key).OrderBy(k => k, StringComparer.Ordinal)) r[k] = CanonNode(o[k]);
                return r;
            case JsonArray a:
                if (a.Count == 0) return new JsonObject();
                var ra = new JsonArray();
                foreach (var x in a) ra.Add(CanonNode(x));
                return ra;
            case JsonValue v when v.GetValueKind() == JsonValueKind.Number:
                var d = double.Parse(v.ToJsonString(), NumberStyles.Float, CultureInfo.InvariantCulture);
                return Math.Floor(d) == d && Math.Abs(d) < 1e15 ? JsonValue.Create((long)d) : JsonValue.Create(d);
            default: return n?.DeepClone();
        }
    }

    /// <summary>wh_config_decide: insert when nothing is stored; a pending portal edit keeps its settings (a different upload becomes the conflict, an identical one confirms);
    /// otherwise a different hash or a newer version overwrites, else nothing.</summary>
    public static ConfigAction DecideConfig(ConfigState? existing, ConfigUpload incoming)
    {
        if (existing is null) return ConfigAction.Insert;
        // a portal edit is compared by canonical settings (the agent's hash cannot be recomputed here); an agent row by hash
        var same = existing.Source == "portal" ? existing.Same : string.Equals(existing.Hash, incoming.Hash, StringComparison.Ordinal);
        if (existing.Source == "portal" && existing.Pending) return same ? ConfigAction.Overwrite : ConfigAction.Conflict;
        return !same || incoming.Version > existing.Version ? ConfigAction.Overwrite : ConfigAction.Noop;
    }

    /// <summary>The conflict_json the portal shows (keys as PHP's wh_config_clean row).</summary>
    public static string ConflictJson(ConfigUpload c) => new JsonObject
    {
        ["name"] = c.Name, ["game_account"] = c.GameAccount, ["account_json"] = c.AccountJson, ["settings_json"] = c.SettingsJson, ["version"] = c.Version, ["hash"] = c.Hash,
    }.ToJsonString(JsonOut);

    /// <summary>Validate a <c>configs</c> message: a list (&lt;= 32 used) of uploads. Error text = what the agent is told.</summary>
    public static (List<ConfigUpload>? Configs, string? Error) ParseConfigs(JsonObject data)
    {
        if (data["configs"] is not JsonArray arr) return (null, "\"configs\" must be a list.");
        var list = new List<ConfigUpload>();
        foreach (var c in arr.Take(MaxConfigs)) if (CleanConfig(c) is { } u) list.Add(u);
        return (list, null);
    }

    // ------------------------------------------------------------ the state message

    /// <summary>Validate a <c>state</c> message like agent_v1_heartbeat does and build what is written. Error text = the 400 message.</summary>
    public static (StateUpdate? Update, string? Error) ParseState(JsonObject data, AgentIdentity current, DateTime now)
    {
        Dictionary<string, string>? emus = null;
        if (data.ContainsKey("emulators"))
        {
            if (data["emulators"] is not JsonArray arr || arr.Count > MaxEmulators)
                return (null, $"\"emulators\" must be a list of at most {MaxEmulators}.");
            emus = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var item in arr)
            {
                var key = item is JsonObject eo && eo["key"] is JsonValue kv && kv.TryGetValue<string>(out var k) ? k : null;
                if (key is null || !EmuKey().IsMatch(key))
                    return (null, "Every emulator needs a \"key\" of 1-40 characters A-Z a-z 0-9 _ -.");
                emus[key] = CleanEmulator((JsonObject)item!, now).ToJsonString(JsonOut);
            }
        }
        var results = new List<CommandResult>();
        if (data["results"] is { } rs)
        {
            if (rs is not JsonArray ra) return (null, "\"results\" must be a list.");
            foreach (var r in ra.Take(MaxResults))
            {
                if (r is not JsonObject ro || Int(ro["id"], 1, 4294967295) is not { } id) continue;
                results.Add(new CommandResult(id, Truthy(ro["ok"]), Str(ro["message"], 300), ResultData(ro)?.ToJsonString(JsonOut)));
            }
        }

        JsonObject pc;
        try { pc = JsonNode.Parse(current.PcJson) as JsonObject ?? new JsonObject(); } catch (JsonException) { pc = new JsonObject(); }
        if (data["pc"] is JsonObject newPc)
        {
            var cleaned = CleanPc(newPc);
            if (pc["uptimeSec"] is { } old) cleaned["uptimeSec"] = old.DeepClone();
            if (pc["diagnostics"] is { } oldDiag) cleaned["diagnostics"] = oldDiag.DeepClone();
            pc = cleaned;
        }
        // ADDED 2026-12-01: the server-level diagnostics block (sent every ~45 s; absent = keep the last one) lives in pc_json.diagnostics
        if (data["diagnostics"] is JsonObject dg && AgentPayload.Clean(dg, MaxDiagnosticsBytes) is { } cd) pc["diagnostics"] = cd;
        if (Int(data["uptimeSec"], 0, 315360000) is { } up) pc["uptimeSec"] = up;
        pc["transport"] = "ws";
        return (new StateUpdate(Str(data["version"], 40) ?? current.Version, pc.ToJsonString(JsonOut), emus, results), null);
    }
}
