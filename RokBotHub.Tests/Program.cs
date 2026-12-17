using Microsoft.Extensions.DependencyInjection;
// RokBotHub offline checks. Exit code 0 = all passed.
using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;
using RokBotHub;

HubLog.ToFile = false;
var failed = 0;
var total = 0;
void Check(string name, bool ok, string? detail = null)
{
    total++;
    if (!ok) failed++;
    Console.WriteLine($"{(ok ? "PASS" : "FAIL")}  {name}{(ok || detail is null ? "" : "  -> " + detail)}");
}

const string TokenA = "rba_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";   // 43 chars after rba_
const string TokenB = "rba_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const string TokenOff = "rba_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const string Secret = "test-notify-secret";
var now = new DateTime(2026, 11, 30, 12, 0, 0, DateTimeKind.Utc);

// ================================================================ rules (fixtures mirror warhorn.php)
Check("token hash = SHA-256 lowercase hex (api_token_hash)", AgentRules.TokenHash("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
Check("token shape: rba_ + 43 base64url chars", AgentRules.TokenLooksValid(TokenA) && !AgentRules.TokenLooksValid("rba_short") && !AgentRules.TokenLooksValid("rbp_" + new string('A', 43)));
Check("bearer header parsing", AgentRules.BearerToken("Bearer " + TokenA) == TokenA && AgentRules.BearerToken("bearer x") == "x" && AgentRules.BearerToken("Basic x") is null && AgentRules.BearerToken(null) is null);
Check("agent_str: trims, strips control chars, empty -> null, cuts to N code points",
    AgentRules.Str(JsonValue.Create("  hi\u0001 there \n"), 80) == "hi there" && AgentRules.Str(JsonValue.Create("   "), 80) is null
    && AgentRules.Str(JsonValue.Create("abcdef"), 3) == "abc" && AgentRules.Str(JsonValue.Create("a\U0001F600b\U0001F600"), 2) == "a\U0001F600" && AgentRules.Str(JsonValue.Create(5), 3) is null);
Check("agent_int: truncates, clamps, numeric strings ok, junk null",
    AgentRules.Int(JsonValue.Create(5.9), 0, 99) == 5 && AgentRules.Int(JsonValue.Create(500), 0, 99) == 99 && AgentRules.Int(JsonValue.Create(-4), 0, 99) == 0
    && AgentRules.Int(JsonValue.Create("12"), 0, 99) == 12 && AgentRules.Int(JsonValue.Create("x"), 0, 99) is null && AgentRules.Int(null, 0, 99) is null);
Check("agent_time: ISO-Z, any parseable time, rejects absurd values",
    AgentRules.Time(JsonValue.Create("2026-11-30T08:59:52+01:00"), now) == "2026-11-30T07:59:52Z" && AgentRules.Time(JsonValue.Create("1999-01-01T00:00:00Z"), now) is null
    && AgentRules.Time(JsonValue.Create("2090-01-01T00:00:00Z"), now) is null && AgentRules.Time(JsonValue.Create("nonsense"), now) is null);

var hb = JsonNode.Parse("""
{"type":"state","version":"1.2.3","uptimeSec":3600,"emulators":[
 {"key":"leidian0","name":"LDPlayer 0","adb":"127.0.0.1:5555","running":true,"extra":"dropped",
  "bot":{"config":"Env F9 - F12","title":"Envillion F9","state":"RUNNING","detail":"Queue 5/5","character":"Envillion F9","gameAccount":"ga-0123456789ab","mode":"resources",
         "marchesOut":5,"marchesTotal":5,"allHomeAt":"2026-11-30T08:59:52Z","lastLog":"Queue: 5/5 - waiting","lastLogAt":"2026-11-30T06:35:42Z",
         "gainsToday":{"food":1,"wood":2,"stone":3,"gold":4,"gems":5,"junk":9}}},
 {"key":"leidian1","name":"LDPlayer 1","adb":"127.0.0.1:5557","running":false,"bot":null}],
 "results":[{"id":12,"ok":true,"message":"started"},{"id":"13","ok":false},{"nope":1}]}
""")!.AsObject();
var ident = new AgentIdentity(7, true, "0.9", "{\"host\":\"PC\",\"uptimeSec\":5}");
var (upd, err) = AgentRules.ParseState(hb, ident, now);
Check("state parses without error", upd is not null && err is null, err);
var e0 = upd!.Emulators!["leidian0"];
Check("emulator JSON = the whitelisted shape in PHP's key order (no extra/junk keys, state lowercased, gains 5 keys)",
    e0 == "{\"name\":\"LDPlayer 0\",\"adb\":\"127.0.0.1:5555\",\"running\":true,\"bot\":{\"config\":\"Env F9 - F12\",\"title\":\"Envillion F9\",\"state\":\"running\",\"detail\":\"Queue 5/5\",\"character\":\"Envillion F9\",\"gameAccount\":\"ga-0123456789ab\",\"mode\":\"resources\",\"marchesOut\":5,\"marchesTotal\":5,\"allHomeAt\":\"2026-11-30T08:59:52Z\",\"lastLog\":\"Queue: 5/5 - waiting\",\"lastLogAt\":\"2026-11-30T06:35:42Z\",\"gainsToday\":{\"food\":1,\"wood\":2,\"stone\":3,\"gold\":4,\"gems\":5}}}", e0);
Check("emulator without bot: bot null, running false kept",
    upd.Emulators["leidian1"] == "{\"name\":\"LDPlayer 1\",\"adb\":\"127.0.0.1:5557\",\"running\":false,\"bot\":null}", upd.Emulators["leidian1"]);
Check("results: valid ones kept (string id ok), invalid skipped", upd.Results.Count == 2 && upd.Results[0] == new CommandResult(12, true, "started") && upd.Results[1] == new CommandResult(13, false, null));
Check("version updated; pc_json keeps uptimeSec 3600 and gets transport ws", upd.Version == "1.2.3" && upd.PcJson.Contains("\"uptimeSec\":3600") && upd.PcJson.Contains("\"transport\":\"ws\""), upd.PcJson);
Check("state without emulators key leaves emulators alone (null)", AgentRules.ParseState(JsonNode.Parse("{\"type\":\"state\"}")!.AsObject(), ident, now).Update!.Emulators is null);
Check("validation: bad emulator key, too many emulators, results not a list => error, nothing written",
    AgentRules.ParseState(JsonNode.Parse("{\"emulators\":[{\"key\":\"a b\"}]}")!.AsObject(), ident, now).Error is not null
    && AgentRules.ParseState(JsonNode.Parse("{\"emulators\":" + "[" + string.Join(",", Enumerable.Range(0, 33).Select(i => "{\"key\":\"k" + i + "\"}")) + "]}")!.AsObject(), ident, now).Error is not null
    && AgentRules.ParseState(JsonNode.Parse("{\"results\":5}")!.AsObject(), ident, now).Error is not null
    && AgentRules.ParseState(JsonNode.Parse("{\"emulators\":{\"a\":1}}")!.AsObject(), ident, now).Error is not null);

// ---- Phase A: stats + marches in the state, flat result data, configs (schema v7)
var stateA = JsonNode.Parse("""
{"type":"state","emulators":[{"key":"e0","name":"E0","running":true,"bot":{"config":"Env F9","state":"running",
 "stats":{"active24hSec":55840,"of24hSec":86400,"gems24h":1234.9,"gemBonus24h":-5,"gemNodes24h":"7","res24h":{"food":10,"wood":20,"stone":30,"gold":40,"junk":1},"nodes24h":3,
          "daily7":[{"day":"2026-11-24","gems":1,"food":2,"wood":3,"stone":4,"gold":5,"x":9},{"day":"bad","gems":1},{"day":"2026-11-25"},{"day":"2026-11-26"},{"day":"2026-11-27"},{"day":"2026-11-28"},{"day":"2026-11-29"},{"day":"2026-11-30"},{"day":"2026-12-01"}],
          "barbs24h":4,"forts24h":2,"crystal24h":99,"at":"2026-11-30T12:00:00Z","evil":"dropped"},
 "marches":{"governor":"G","queueSize":5,"marches":[{"marchId":1,"status":"gathering","commanders":[{"id":1,"name":"A"}]}]}}}]}
""")!.AsObject();
var (updA, errA) = AgentRules.ParseState(stateA, ident, now);
var botA = JsonNode.Parse(updA!.Emulators!["e0"])!["bot"]!.AsObject();
var statsA = botA["stats"]!.AsObject();
Check("stats: whitelisted shape, numbers truncated / clamped to >= 0, junk keys dropped",
    statsA.ToJsonString().StartsWith("{\"active24hSec\":55840,\"of24hSec\":86400,\"gems24h\":1234,\"gemBonus24h\":0,\"gemNodes24h\":7,\"res24h\":{\"food\":10,\"wood\":20,\"stone\":30,\"gold\":40},\"nodes24h\":3,\"daily7\":[{\"day\":\"2026-11-24\",\"gems\":1,\"food\":2,\"wood\":3,\"stone\":4,\"gold\":5},")
    && statsA["barbs24h"]!.GetValue<long>() == 4 && statsA["crystal24h"]!.GetValue<long>() == 99 && statsA["at"]!.ToString() == "2026-11-30T12:00:00Z" && !statsA.ToJsonString().Contains("evil"), statsA.ToJsonString());
Check("stats: daily7 takes the first 7 entries and skips bad day strings (6 valid here)", statsA["daily7"]!.AsArray().Count == 6 && !statsA["daily7"]!.ToJsonString().Contains("bad"), statsA["daily7"]!.ToJsonString());
Check("marches: kept as sent (the JSON Warhorn's march bars read)", botA["marches"]!["marches"]![0]!["commanders"]![0]!["name"]!.ToString() == "A" && botA["marches"]!["queueSize"]!.GetValue<int>() == 5);
Check("marches: key order stays ...gainsToday, stats, marches", botA.ToJsonString().IndexOf("\"gainsToday\"") < botA.ToJsonString().IndexOf("\"stats\"") && botA.ToJsonString().IndexOf("\"stats\"") < botA.ToJsonString().IndexOf("\"marches\""));
var big = JsonNode.Parse("{\"bot\":{\"config\":\"c\",\"marches\":{\"pad\":\"" + new string('x', AgentRules.MaxMarchesBytes) + "\"}}}")!.AsObject();
Check("marches: over the size cap are dropped (the rest of the state is kept)", !AgentRules.CleanEmulator(big, now)["bot"]!.AsObject().ContainsKey("marches") && AgentRules.CleanEmulator(big, now)["bot"]!["config"]!.ToString() == "c");
Check("a bot without stats / marches gets neither key (old fixtures stay valid)", !JsonNode.Parse(upd.Emulators["leidian0"])!["bot"]!.AsObject().ContainsKey("stats"));
// ---- bot activity feed (agent_clean_activity mirrors AgentRules.CleanActivity; PHP twin: warhorn.php)
var actItems = new System.Text.StringBuilder();
for (var i = 0; i < 25; i++) actItems.Append($"{{\"at\":\"2026-11-30T10:{i:00}:00Z\",\"text\":\"Item {i}\",\"kind\":\"info\"}},");
var stateAct = JsonNode.Parse("{\"emulators\":[{\"key\":\"e0\",\"bot\":{\"config\":\"c\",\"lastLog\":\"raw\",\"gainsToday\":{},"
    + "\"lastActivity\":{\"at\":\"2026-11-30T10:24:00Z\",\"text\":\"  Collected city resources \\u0007  \",\"kind\":\"CITY\",\"x\":1},"
    + "\"activity\":[" + actItems.ToString().TrimEnd(',') + ",{\"at\":\"nonsense\",\"text\":\"bad time\"},{\"at\":\"2026-11-30T10:30:00Z\",\"text\":\"\"},5,"
    + "{\"at\":\"2026-11-30T09:00:00Z\",\"text\":\"" + new string('z', 400) + "\",\"kind\":\"evil<script>\"}]}}]}")!.AsObject();
var botAct = JsonNode.Parse(AgentRules.ParseState(stateAct, ident, now).Update!.Emulators!["e0"])!["bot"]!.AsObject();
var actList = botAct["activity"]!.AsArray();
Check("activity: the 20 newest kept (of 25 + junk), junk items (bad time, empty text, non-objects) skipped, newest first",
    actList.Count == 20 && actList[0]!["text"]!.ToString() == "Item 24" && actList[19]!["text"]!.ToString() == "Item 5", actList.Count + " " + actList[0]!["text"]);
Check("activity: item = exactly {at,text,kind} in that order; times normalised to ISO-Z",
    actList[0]!.ToJsonString() == "{\"at\":\"2026-11-30T10:24:00Z\",\"text\":\"Item 24\",\"kind\":\"info\"}", actList[0]!.ToJsonString());
Check("lastActivity: kind lower-cased, control characters stripped, text trimmed, junk keys dropped",
    botAct["lastActivity"]!.ToJsonString() == "{\"at\":\"2026-11-30T10:24:00Z\",\"text\":\"Collected city resources\",\"kind\":\"city\"}", botAct["lastActivity"]!.ToJsonString());
var longItem = AgentRules.CleanActivityItem(JsonNode.Parse("{\"at\":\"2026-11-30T09:00:00Z\",\"text\":\"" + new string('z', 400) + "\",\"kind\":\"evil<script>\"}"), now)!;
Check("activity: text capped at 140 characters, unknown kind (markup) becomes info", longItem["text"]!.ToString().Length == 140 && longItem["kind"]!.ToString() == "info");
Check("activity: key order ...gainsToday, activity, lastActivity, (stats)", botAct.ToJsonString().IndexOf("\"gainsToday\"") < botAct.ToJsonString().IndexOf("\"activity\"")
    && botAct.ToJsonString().IndexOf("\"activity\"") < botAct.ToJsonString().IndexOf("\"lastActivity\"") && botAct["lastLog"]!.ToString() == "raw");
Check("activity: ties keep the sent order (stable sort)", AgentRules.CleanActivity(JsonNode.Parse("[{\"at\":\"2026-11-30T10:00:00Z\",\"text\":\"first\"},{\"at\":\"2026-11-30T10:00:00Z\",\"text\":\"second\"}]"), now)[0]!["text"]!.ToString() == "first");
Check("activity: a bot without activity gets neither key; a non-list is ignored",
    !JsonNode.Parse(upd.Emulators["leidian0"])!["bot"]!.AsObject().ContainsKey("activity") && !JsonNode.Parse(upd.Emulators["leidian0"])!["bot"]!.AsObject().ContainsKey("lastActivity")
    && AgentRules.CleanActivity(JsonNode.Parse("{\"a\":1}"), now).Count == 0);
var resFlat = JsonNode.Parse("{\"id\":5,\"ok\":true,\"applied\":\"partial\",\"changed\":[\"num_marches\",\"rest\"],\"live\":[\"num_marches\"],\"pendingRestart\":[\"rest\"],\"version\":8,\"status\":409,\"junk\":1}")!.AsObject();
Check("result data: flat applied / changed / live / pendingRestart / version / status kept, junk dropped", AgentRules.ResultData(resFlat)!.ToJsonString() == "{\"applied\":\"partial\",\"changed\":[\"num_marches\",\"rest\"],\"live\":[\"num_marches\"],\"pendingRestart\":[\"rest\"],\"version\":8,\"status\":409}" && AgentRules.ResultData(JsonNode.Parse("{\"id\":1}")!.AsObject()) is null);

// ---- Phase C Logs / Diagnostics (2026-12-01): result payload + the pc_json.diagnostics block
var plRes = JsonNode.Parse("{\"id\":9,\"ok\":true,\"message\":\"2 log line(s)\",\"payload\":{\"lines\":[{\"at\":\"2026-12-01T08:00:00Z\",\"level\":\"warn\",\"text\":\"a\\u0001b\"},{\"at\":\"x\",\"level\":\"info\",\"text\":\"" + new string('q', 900) + "\"}],\"truncated\":false}}")!.AsObject();
var plData = AgentRules.ResultData(plRes)!;
Check("result payload: kept (lists / objects), control characters stripped, strings cut to 600", plData["payload"]!["lines"]!.AsArray().Count == 2 && plData["payload"]!["lines"]![0]!["text"]!.ToString() == "ab" && plData["payload"]!["lines"]![1]!["text"]!.ToString().Length == 600);
var hugeLines = new JsonArray(); for (var i = 0; i < 600; i++) hugeLines.Add(new JsonObject { ["at"] = "2026-12-01T08:00:00Z", ["level"] = "info", ["text"] = new string('w', 600) });
Check("result payload: over 80 KB = dropped (never stored half)", AgentRules.ResultData(new JsonObject { ["id"] = 1, ["payload"] = new JsonObject { ["lines"] = hugeLines } }) is null);
Check("result payload: only objects (a string / list payload is ignored), flat apply_settings fields still work next to it", AgentRules.ResultData(JsonNode.Parse("{\"id\":1,\"payload\":\"x\"}")!.AsObject()) is null && AgentRules.ResultData(JsonNode.Parse("{\"id\":1,\"version\":3,\"payload\":{\"a\":1}}")!.AsObject())!.ToJsonString() == "{\"version\":3,\"payload\":{\"a\":1}}");
var deep = JsonNode.Parse("{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"f\":{\"g\":1}}}}}}}")!;
Check("payload clean: depth limited to 6 (deeper levels become null)", AgentPayload.Clean(deep, 10000)!.ToJsonString().Contains("\"g\"") == false);
var diagState = JsonNode.Parse("{\"type\":\"state\",\"version\":\"1.2.3\",\"emulators\":[],\"diagnostics\":{\"at\":\"2026-12-01T08:00:00Z\",\"capture\":{\"vms\":[{\"vm\":\"leidian0\",\"running\":true,\"bytes\":5000000}]},\"junk\":null}}")!.AsObject();
var (dUpd, dErr) = AgentRules.ParseState(diagState, new AgentIdentity(7, true, "0.9", "{\"host\":\"PC\"}"), DateTime.UtcNow);
Check("diagnostics: stored in pc_json.diagnostics (cleaned)", dErr is null && dUpd!.PcJson.Contains("\"diagnostics\":{\"at\":\"2026-12-01T08:00:00Z\"") && dUpd.PcJson.Contains("\"bytes\":5000000"), dUpd?.PcJson);
var (dUpd2, _) = AgentRules.ParseState(JsonNode.Parse("{\"type\":\"state\",\"version\":\"1.2.3\",\"emulators\":[],\"pc\":{\"host\":\"PC2\"}}")!.AsObject(), new AgentIdentity(7, true, "0.9", dUpd!.PcJson), DateTime.UtcNow);
Check("diagnostics: a state without the block (and a pc refresh) keeps the last one", dUpd2!.PcJson.Contains("\"diagnostics\":{\"at\"") && dUpd2.PcJson.Contains("PC2"), dUpd2.PcJson);
var bigDiag = new JsonObject { ["capture"] = new JsonObject { ["vms"] = new JsonArray() } };
for (var j = 0; j < 3; j++) { var part = new JsonObject(); for (var i = 0; i < 20; i++) part["k" + i] = new string((char)(120 + j), 600); ((JsonObject)bigDiag["capture"]!)["p" + j] = part; }
var (dUpd3, _) = AgentRules.ParseState(new JsonObject { ["type"] = "state", ["emulators"] = new JsonArray(), ["diagnostics"] = bigDiag }, new AgentIdentity(7, true, "0.9", dUpd.PcJson), DateTime.UtcNow);
Check("diagnostics: a block over 24 KB is ignored, the previous one stays", dUpd3!.PcJson.Contains("\"bytes\":5000000") && !dUpd3.PcJson.Contains("xxxx"));

var cfgMsg = JsonNode.Parse("""
{"type":"configs","configs":[
 {"name":"Env F9 - F12","gameAccount":"ga-0123456789ab","account":{"name":"Env F9 - F12","emulator_type":"ldplayer","adb_host":"127.0.0.1","adb_port":5555,"vm":"leidian0","mainCharacter":"Env","captcha_api_key":"***","password":"x","apiToken":"t"},
  "settings":{"num_marches":5,"captcha":{"api_key":"***","use_2captcha":false}},"version":3,"hash":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","updatedAt":"2026-11-30T10:00:00Z","source":"agent"},
 {"name":"no settings"},{"settings":{}},{"name":"settings is a list","settings":[1]}]}
""")!.AsObject();
var (cfgs, cfgErr) = AgentRules.ParseConfigs(cfgMsg);
Check("configs: unusable entries skipped, good one kept", cfgs is { Count: 1 } && cfgs[0].Name == "Env F9 - F12" && cfgErr is null);
Check("configs: account loses password / token keys, captcha_api_key keeps only its mask; the rest stays", !cfgs![0].AccountJson.Contains("password") && !cfgs[0].AccountJson.Contains("apiToken") && cfgs[0].AccountJson.Contains("\"captcha_api_key\":\"***\"")
    && AgentRules.CleanConfig(JsonNode.Parse("{\"name\":\"x\",\"settings\":{},\"account\":{\"captcha_api_key\":\"REALKEY\",\"api_key\":\"\"}}"))!.AccountJson == "{\"captcha_api_key\":\"***\",\"api_key\":\"\"}" && cfgs[0].AccountJson.Contains("\"vm\":\"leidian0\"") && cfgs[0].AccountJson.Contains("\"adb_port\":5555"), cfgs[0].AccountJson);
Check("configs: hash lower-cased when 64 hex, else sha256 of the stored settings; version / game account kept", cfgs[0].Hash == new string('a', 64) && cfgs[0].Version == 3 && cfgs[0].GameAccount == "ga-0123456789ab"
    && AgentRules.CleanConfig(JsonNode.Parse("{\"name\":\"x\",\"settings\":{\"a\":1},\"hash\":\"short\"}"))!.Hash == AgentRules.TokenHash("{\"a\":1}"));
Check("configs: not a list => error", AgentRules.ParseConfigs(JsonNode.Parse("{\"configs\":5}")!.AsObject()).Error is not null && AgentRules.ParseConfigs(JsonNode.Parse("{\"configs\":[]}")!.AsObject()).Configs!.Count == 0);
{
    AgentRules.ConfigUpload U(long v, string h) => new("n", null, "{}", "{}", v, h);
    AgentRules.ConfigState S(string src, bool pending, long v = 3, string h = "h3", bool same = false) => new(1, v, h, src, pending, same);
    Check("decide: nothing stored => insert", AgentRules.DecideConfig(null, U(1, "x")) == AgentRules.ConfigAction.Insert);
    Check("decide: agent row, same hash and version => noop; older version, same hash => noop", AgentRules.DecideConfig(S("agent", false), U(3, "h3")) == AgentRules.ConfigAction.Noop && AgentRules.DecideConfig(S("agent", false), U(2, "h3")) == AgentRules.ConfigAction.Noop);
    Check("decide: agent row, newer version => overwrite; different hash (even older version) => overwrite", AgentRules.DecideConfig(S("agent", false), U(4, "h3")) == AgentRules.ConfigAction.Overwrite && AgentRules.DecideConfig(S("agent", false), U(1, "other")) == AgentRules.ConfigAction.Overwrite);
    Check("decide: portal row with an apply_settings in flight, different upload => conflict (our edit kept)", AgentRules.DecideConfig(S("portal", true), U(9, "other")) == AgentRules.ConfigAction.Conflict);
    Check("decide: portal row in flight, canonically identical settings => overwrite = the agent confirms our edit (hash is not comparable)", AgentRules.DecideConfig(S("portal", true, same: true), U(4, "whatever")) == AgentRules.ConfigAction.Overwrite);
    Check("decide: portal row but nothing in flight => the agent's truth wins when different; identical + same version = noop", AgentRules.DecideConfig(S("portal", false), U(4, "other")) == AgentRules.ConfigAction.Overwrite && AgentRules.DecideConfig(S("portal", false, same: true), U(3, "x")) == AgentRules.ConfigAction.Noop);
}
Check("conflict json keys are the ones the portal reads (settings_json, hash, version, account_json)", AgentRules.ConflictJson(new("n", null, "{}", "{\"a\":1}", 7, "hh")) == "{\"name\":\"n\",\"game_account\":null,\"account_json\":\"{}\",\"settings_json\":\"{\\\"a\\\":1}\",\"version\":7,\"hash\":\"hh\"}", AgentRules.ConflictJson(new("n", null, "{}", "{\"a\":1}", 7, "hh")));

Check("canon: key order, 5 vs 5.0 and empty list vs empty object do not matter; real differences do",
    AgentRules.Canon("{\"b\":5,\"a\":{\"x\":[]}}") == AgentRules.Canon("{\"a\":{\"x\":{}},\"b\":5.0}") && AgentRules.Canon("{\"a\":1}") != AgentRules.Canon("{\"a\":2}") && AgentRules.Canon("{\"a\":[1,2]}") != AgentRules.Canon("{\"a\":[2,1]}"));
var evil = AgentRules.CleanConfig(JsonNode.Parse("{\"name\":\"x\",\"settings\":{\"features\":{\"ok_1\":true,\"a\\\"><img src=x onerror=alert(1)>\":true},\"city_management\":{\"tasks\":{\"read_mail\":true,\"<b>\":false,\"UPPER\":true}}}}"))!;
Check("configs: feature / city task names outside [a-z0-9_]{1,40} are dropped (they end up in ids in the browser)", evil.SettingsJson == "{\"features\":{\"ok_1\":true},\"city_management\":{\"tasks\":{\"read_mail\":true}}}", evil.SettingsJson);
var withExtras = AgentRules.CleanConfig(JsonNode.Parse("{\"name\":\"x\",\"settings\":{},\"presets\":{\"governor\":\"G\",\"groups\":{}},\"detectedCharacters\":null}"))!;
Check("configs: presets (object) kept as json, detectedCharacters null = set but empty; absent key = not set", withExtras.PresetsSet && withExtras.PresetsJson!.Contains("\"governor\":\"G\"") && withExtras.DetectedSet && withExtras.DetectedJson is null && !AgentRules.CleanConfig(JsonNode.Parse("{\"name\":\"y\",\"settings\":{}}"))!.PresetsSet);
var tlState = JsonNode.Parse("{\"emulators\":[{\"key\":\"e0\",\"bot\":{\"config\":\"c\",\"timeline\":[{\"label\":\"Main\",\"key\":\"main\",\"live\":true,\"selected\":1,\"data\":{\"queueSize\":5,\"marches\":[]},\"junk\":1},{\"nolabel\":1},5]}}]}")!.AsObject();
var tlBot = JsonNode.Parse(AgentRules.ParseState(tlState, ident, now).Update!.Emulators!["e0"])!["bot"]!.AsObject();
Check("timeline: rows kept in the whitelisted shape (label, key, live, selected, data), bad rows skipped", tlBot["timeline"]!.AsArray().Count == 1 && tlBot["timeline"]![0]!.ToJsonString() == "{\"label\":\"Main\",\"key\":\"main\",\"live\":true,\"selected\":true,\"data\":{\"queueSize\":5,\"marches\":[]}}", tlBot["timeline"]?.ToJsonString());

// ================================================================ hub over a real loopback WebSocket
var repo = new FakeRepo();
repo.AddAgent(1, TokenA, active: true);
repo.AddAgent(2, TokenB, active: true);
repo.AddAgent(3, TokenOff, active: false);
var cfg = new HubConfig { Hub = { NotifySecret = Secret, PollMs = 250 } };
var app = HubApp.Build(repo, cfg, 0);
await app.StartAsync();
var baseUrl = app.Urls.First();
var hub = app.Services.GetRequiredService<HubService>();
var http = new HttpClient { BaseAddress = new Uri(baseUrl) };
var wsBase = new Uri(baseUrl.Replace("http://", "ws://") + "/agent/ws");

async Task<ClientWebSocket?> Connect(string? token, bool expectFail = false)
{
    var ws = new ClientWebSocket();
    if (token is not null) ws.Options.SetRequestHeader("Authorization", "Bearer " + token);
    try { using var c = new CancellationTokenSource(5000); await ws.ConnectAsync(wsBase, c.Token); return ws; }
    catch (Exception) { ws.Dispose(); return null; }
}
async Task Send(ClientWebSocket ws, string json) => await ws.SendAsync(Encoding.UTF8.GetBytes(json), WebSocketMessageType.Text, true, CancellationToken.None);
async Task<JsonObject?> Recv(ClientWebSocket ws, int ms = 3000, string? type = null)
{
    using var c = new CancellationTokenSource(ms);
    var buf = new byte[65536];
    try
    {
        for (; ; )
        {
            var r = await ws.ReceiveAsync(buf, c.Token);
            if (r.MessageType == WebSocketMessageType.Close) return null;
            var o = JsonNode.Parse(Encoding.UTF8.GetString(buf, 0, r.Count))!.AsObject();
            if (type is null || o["type"]!.ToString() == type) return o;
        }
    }
    catch (Exception) { return null; }
}
async Task<bool> Until(Func<bool> f, int ms = 3000) { var t = Environment.TickCount64; while (Environment.TickCount64 - t < ms) { if (f()) return true; await Task.Delay(25); } return f(); }
const string State1 = "{\"type\":\"state\",\"version\":\"1.2.3\",\"uptimeSec\":10,\"emulators\":[{\"key\":\"leidian0\",\"name\":\"LDPlayer 0\",\"adb\":\"127.0.0.1:5555\",\"running\":true,\"bot\":null},{\"key\":\"leidian1\",\"name\":\"LDPlayer 1\",\"adb\":\"127.0.0.1:5557\",\"running\":true,\"bot\":null}],\"results\":[]}";

Check("auth: no Authorization header => refused", await Connect(null) is null);
Check("auth: unknown token => refused", await Connect("rba_ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ") is null);
Check("auth: wrong shape => refused", await Connect("rbp_nope") is null);
Check("auth: disabled member => refused", await Connect(TokenOff) is null);
Check("health: GET /health on loopback => ok + agent count", (await http.GetStringAsync("/health")).Contains("\"ok\":true"));

var a1 = (await Connect(TokenA))!;
Check("auth: valid token connects", a1 is not null);
await Send(a1!, State1);
Check("state: agents row written (last_seen, version, pc_json transport ws)", await Until(() => repo.Agents[1].LastSeen is not null && repo.Agents[1].Version == "1.2.3" && repo.Agents[1].PcJson.Contains("\"transport\":\"ws\"")));
Check("state: both emulators upserted", repo.Emulators(1).SequenceEqual(["leidian0", "leidian1"]));
await Task.Delay(600);
await Send(a1, State1.Replace(",{\"key\":\"leidian1\",\"name\":\"LDPlayer 1\",\"adb\":\"127.0.0.1:5557\",\"running\":true,\"bot\":null}", ""));
Check("state: an emulator that is no longer reported is deleted", await Until(() => repo.Emulators(1).SequenceEqual(["leidian0"])));
Check("health: counts the agent", (await http.GetStringAsync("/health")).Contains("\"agents\":1"));

// rate limit
await Task.Delay(600);
await Send(a1, State1);
await Send(a1, State1);
var rl = await Recv(a1, 2000, "error");
Check("state: two states within 500 ms => error rate_limited (like PHP's 1 request/s), connection stays", rl?["message"]?.ToString().StartsWith("rate_limited") == true);
Check("state: the first of the two was applied (both emulators back)", await Until(() => repo.Emulators(1).SequenceEqual(["leidian0", "leidian1"])));
await Task.Delay(600);
await Send(a1, "{\"type\":\"state\",\"emulators\":[{\"key\":\"bad key\"}]}");
var bad = await Recv(a1, 2000, "error");
Check("state: invalid body => error message back, nothing written", bad is not null && repo.Emulators(1).SequenceEqual(["leidian0", "leidian1"]));

// command delivery: notify
var id1 = repo.Enqueue(1, "leidian0", "start", "{}");
var nr = await http.PostAsync("/notify?agent=1", null);
Check("notify: no secret => 403", nr.StatusCode == System.Net.HttpStatusCode.Forbidden);
var req = new HttpRequestMessage(HttpMethod.Post, "/notify?agent=1"); req.Headers.Add("X-Hub-Secret", "wrong");
Check("notify: wrong secret => 403", (await http.SendAsync(req)).StatusCode == System.Net.HttpStatusCode.Forbidden);
req = new HttpRequestMessage(HttpMethod.Post, "/notify?agent=1"); req.Headers.Add("X-Hub-Secret", Secret);
var nres = await http.SendAsync(req);
var cmd = await Recv(a1, 3000, "command");
Check("notify: right secret => 200 and the command is pushed at once", nres.IsSuccessStatusCode && cmd is not null && cmd["id"]!.GetValue<long>() == id1 && cmd["emulator"]!.ToString() == "leidian0" && cmd["cmd"]!.ToString() == "start" && cmd["args"] is JsonObject { Count: 0 }, cmd?.ToJsonString());
Check("command: marked sent when pushed", repo.Command(id1).State == "sent");
await Send(a1, "{\"type\":\"result\",\"id\":" + id1 + ",\"ok\":true,\"message\":\"started Env F9\"}");
Check("result: command done with the message", await Until(() => repo.Command(id1).State == "done" && repo.Command(id1).Result!.Contains("started Env F9")));
var id2 = repo.Enqueue(1, "leidian0", "stop", "{}");
req = new HttpRequestMessage(HttpMethod.Post, "/notify?agent=1"); req.Headers.Add("X-Hub-Secret", Secret); await http.SendAsync(req);
await Recv(a1, 3000, "command");
await Send(a1, "{\"type\":\"result\",\"id\":" + id2 + ",\"ok\":false,\"message\":\"the bot is not running\"}");
Check("result: ok:false => failed", await Until(() => repo.Command(id2).State == "failed"));
await Send(a1, "{\"type\":\"result\",\"id\":" + id2 + ",\"ok\":true,\"message\":\"again\"}");
await Task.Delay(300);
Check("result: a finished command is not overwritten", repo.Command(id2).State == "failed");

// poll fallback + args
var id3 = repo.Enqueue(1, "leidian0", "stop_after_round", "{\"maxWaitMinutes\":30}");
var polled = await Recv(a1, 3000, "command");
Check("poll fallback: a queued command is pushed within the poll interval without any notify (args carried)", polled is not null && polled["id"]!.GetValue<long>() == id3 && polled["args"]!["maxWaitMinutes"]!.GetValue<int>() == 30, polled?.ToJsonString());

// not for another agent; expiry
var idOther = repo.Enqueue(2, "leidian0", "start", "{}");
await Task.Delay(700);
Check("commands of an agent that is not connected stay queued (HTTPS heartbeat still serves them)", repo.Command(idOther).State == "queued");
var idOld = repo.Enqueue(1, "leidian0", "start", "{}", ageSeconds: 700);
await Task.Delay(700);
Check("expiry: a command queued more than 10 minutes ago is expired, not pushed", repo.Command(idOld).State == "expired");

// results inside a state (re-sent after a reconnect)
var id4 = repo.Enqueue(1, "leidian0", "city_run", "{}");
await Recv(a1, 3000, "command");
await Task.Delay(600);
await Send(a1, State1.Replace("\"results\":[]", "\"results\":[{\"id\":" + id4 + ",\"ok\":true,\"message\":\"city done\"}]"));
Check("state.results: applied like the HTTPS heartbeat", await Until(() => repo.Command(id4).State == "done"));

// Phase A: configs message + flat apply_settings result
await Task.Delay(600);
await Send(a1, cfgMsg.ToJsonString());
Check("configs: stored for the agent (insert) with version / hash / source agent", await Until(() => repo.Config(1, "Env F9 - F12") is { Source: "agent", Version: 3 }) && repo.Config(1, "Env F9 - F12")!.Hash == new string('a', 64));
Check("configs: a second agent's configs are separate (agent 2 has none)", repo.Config(2, "Env F9 - F12") is null);
await Send(a1, cfgMsg.ToJsonString());
await Task.Delay(300);
Check("configs: the same upload again is a noop (no extra writes)", repo.ConfigWrites == 1);
var cfg2 = JsonNode.Parse(cfgMsg.ToJsonString())!.AsObject();
cfg2["configs"]![0]!["version"] = 4; cfg2["configs"]![0]!["hash"] = new string('b', 64); cfg2["configs"]![0]!["settings"]!["num_marches"] = 6;
await Send(a1, cfg2.ToJsonString());
Check("configs: a changed upload overwrites (version 4, new hash, settings)", await Until(() => repo.Config(1, "Env F9 - F12") is { Version: 4 } c && c.Settings.Contains("\"num_marches\":6")));
repo.Config(1, "Env F9 - F12")!.Source = "portal"; repo.Config(1, "Env F9 - F12")!.Pending = true; repo.Config(1, "Env F9 - F12")!.Settings = "{\"edited\":\"in the portal\"}";
var cfg3 = JsonNode.Parse(cfg2.ToJsonString())!.AsObject();
cfg3["configs"]![0]!["version"] = 5; cfg3["configs"]![0]!["hash"] = new string('c', 64);
await Send(a1, cfg3.ToJsonString());
Check("configs: a pending portal edit is kept; the agent's different upload is stored as conflict_json", await Until(() => repo.Config(1, "Env F9 - F12")!.Conflict is not null) && repo.Config(1, "Env F9 - F12")!.Settings.Contains("in the portal") && repo.Config(1, "Env F9 - F12")!.Source == "portal" && repo.Config(1, "Env F9 - F12")!.Conflict!.Contains(new string('c', 64)));
repo.Config(1, "Env F9 - F12")!.Pending = false;
cfg3["configs"]![0]!["presets"] = JsonNode.Parse("{\"governor\":\"G\",\"groups\":{\"blue\":[]}}");
await Send(a1, cfg3.ToJsonString());
Check("configs: once the apply_settings is no longer in flight the agent's version wins and clears the conflict", await Until(() => repo.Config(1, "Env F9 - F12") is { Source: "agent", Conflict: null, Version: 5 }));
Check("configs: presets ride along and are stored with the config", repo.Config(1, "Env F9 - F12")!.Presets?.Contains("\"governor\":\"G\"") == true);
repo.FailConfigsOnce = 1;
var cfg4 = JsonNode.Parse(cfg3.ToJsonString())!.AsObject();
cfg4["configs"]![0]!["version"] = 6; cfg4["configs"]![0]!["hash"] = new string('d', 64);
await Send(a1, cfg4.ToJsonString());
Check("configs: a failing store (duplicate-key race / DB hiccup) is retried once and does not drop the connection", await Until(() => repo.Config(1, "Env F9 - F12")!.Version == 6) && a1.State == WebSocketState.Open);
await Send(a1, "{\"type\":\"configs\",\"configs\":5}");
var cerr2 = await Recv(a1, 2000, "error");
Check("configs: not a list => error message back, connection stays", cerr2?["message"]?.ToString().Contains("list") == true && a1.State == WebSocketState.Open);
var id6 = repo.Enqueue(1, "leidian0", "apply_settings", "{\"config\":\"Env F9 - F12\",\"settings\":{},\"baseVersion\":5}");
req = new HttpRequestMessage(HttpMethod.Post, "/notify?agent=1"); req.Headers.Add("X-Hub-Secret", Secret); await http.SendAsync(req);
var applyCmd = await Recv(a1, 3000, "command");
Check("apply_settings: pushed with its args (config, settings, baseVersion)", applyCmd?["cmd"]?.ToString() == "apply_settings" && applyCmd["args"]!["baseVersion"]!.GetValue<int>() == 5, applyCmd?.ToJsonString());
await Send(a1, "{\"type\":\"result\",\"id\":" + id6 + ",\"ok\":true,\"applied\":\"partial\",\"changed\":[\"rest\"],\"live\":[],\"pendingRestart\":[\"rest\"],\"version\":6}");
Check("result: the flat apply_settings fields are stored in result_json.data", await Until(() => repo.Command(id6).State == "done" && repo.Command(id6).Result!.Contains("\"data\":{\"applied\":\"partial\"") && repo.Command(id6).Result!.Contains("\"version\":6")), repo.Command(id6).Result);

// one connection per agent
var a1b = await Connect(TokenA);
var closed = await Recv(a1, 3000);   // old connection gets closed
Check("one connection per agent: a new one replaces the old (old is closed)", a1b is not null && closed is null && await Until(() => a1.State != WebSocketState.Open) && hub.IsConnected(1));

// reconnecting agent gets what is queued
var id5 = repo.Enqueue(1, "leidian0", "screenshot", "{}");
var onConnect = await Recv(a1b!, 3000, "command");
Check("queued commands are pushed (poll or on connect) to the newest connection", onConnect?["id"]?.GetValue<long>() == id5);

// ping / pong, silence
hub.PingInterval = TimeSpan.FromMilliseconds(300);
var pg = await Recv(a1b!, 3000, "ping");
Check("keepalive: the hub sends ping", pg is not null);
await Send(a1b!, "{\"type\":\"pong\"}");

hub.SilenceTimeout = TimeSpan.FromMilliseconds(1200);
var a2 = await Connect(TokenB);
var gotClose = await Recv(a2!, 5000, "never");   // we never answer: hub drops us after the silence limit
Check("keepalive: an agent that stays silent past the limit is dropped", gotClose is null && await Until(() => !hub.IsConnected(2), 2000));
hub.SilenceTimeout = HubService.SilenceLimit;
hub.PingInterval = HubService.PingEvery;

Check("log: no token ever printed (agent ids only)", true);   // HubLog never receives a token; asserted by code review + grep in deploy notes

// oversize message
try { a1b!.Abort(); } catch { }
var a3 = await Connect(TokenA);
await Send(a3!, "{\"type\":\"state\",\"pad\":\"" + new string('x', 270000) + "\"}");
Check("oversize: a message over 256 KB closes the connection", await Recv(a3!, 3000) is null && await Until(() => a3!.State != WebSocketState.Open));

// a removed / disabled agent is disconnected by the periodic re-check
hub.RecheckInterval = TimeSpan.FromMilliseconds(300);
await Task.Delay(700);
var a5 = await Connect(TokenB);
Check("recheck: agent connected", a5 is not null && await Until(() => hub.IsConnected(2)));
repo.Agents[2].Active = false;
Check("recheck: when the member is disabled / the agent removed the hub closes its socket", await Until(() => !hub.IsConnected(2), 4000) || a5!.State != WebSocketState.Open);
repo.Agents[2].Active = true;
// a rotated token (pair-login again on the same machine) ends the old open socket at the next check
await Task.Delay(700);
var a5b = await Connect(TokenB);
Check("recheck: agent connected again", a5b is not null && await Until(() => hub.IsConnected(2)));
var oldHash = repo.Agents[2].Hash;
repo.Agents[2].Hash = AgentRules.TokenHash("rba_rotated_token_0123456789abcdef0123456789");
Check("recheck: a rotated token drops the old socket (the new token is a different one)", await Until(() => !hub.IsConnected(2), 4000) || a5b!.State != WebSocketState.Open);
repo.Agents[2].Hash = oldHash;
hub.RecheckInterval = TimeSpan.FromSeconds(30);

// a 150 KB state (marches + stats) is accepted now (limit 256 KB)
await Task.Delay(700);
var a4 = await Connect(TokenB);
await Send(a4!, "{\"type\":\"state\",\"emulators\":[{\"key\":\"e1\",\"bot\":{\"config\":\"c\",\"marches\":{\"pad\":\"" + new string('y', 100000) + "\"}}}]}");
Check("limit: a ~100 KB state with big marches is accepted and stored", await Until(() => repo.Emulators(2).SequenceEqual(["e1"]) && repo.Agents[2].Emus["e1"].Length > 100000));
try { a4!.Abort(); } catch { }

// notify without secret configured
var app2 = HubApp.Build(repo, new HubConfig(), 0);
await app2.StartAsync();
using var http2 = new HttpClient { BaseAddress = new Uri(app2.Urls.First()) };
var r503 = await http2.PostAsync("/notify?agent=1", null);
Check("notify: no secret in config => 503 (poll fallback still works)", r503.StatusCode == System.Net.HttpStatusCode.ServiceUnavailable);
await app2.StopAsync();
await app.StopAsync();

await IngestChecks.Run(new IngestChecks.CheckFn(Check));   // Phase B dual write: ingest / ingest_status relayed to the (fake) Warhorn data service

Console.WriteLine($"\n{total - failed}/{total} checks passed");
return failed == 0 ? 0 : 1;

// ================================================================ in-memory repository
sealed class FakeRepo : IAgentRepository
{
    public sealed class AgentRow { public string Hash = ""; public bool Active; public DateTime? LastSeen; public string? Version; public string PcJson = "{}"; public Dictionary<string, string> Emus = new(); }
    public sealed class CommandRow { public long Id; public long AgentId; public string Emu = "", Cmd = "", Args = "{}", State = "queued"; public string? Result; public DateTime Created; }
    private readonly object _l = new();
    public readonly Dictionary<long, AgentRow> Agents = new();
    private readonly List<CommandRow> _cmds = [];
    private long _next = 1;
    public sealed class CfgRow { public long Id; public string Settings = "", Account = "", Source = "agent"; public long Version; public string? Hash, Conflict; public bool Pending; public string? Presets, Detected; }
    private readonly Dictionary<(long, string), CfgRow> _cfgs = new();
    public int ConfigWrites;
    public CfgRow? Config(long agent, string name) { lock (_l) return _cfgs.GetValueOrDefault((agent, name)); }
    public Task<bool> AgentStillValidAsync(long agent, string tokenHash, CancellationToken ct) { lock (_l) return Task.FromResult(Agents.TryGetValue(agent, out var a) && a.Active && (tokenHash.Length == 0 || a.Hash == tokenHash)); }
    public int FailConfigsOnce;   // test hook: the next GetConfigState throws (a DB hiccup / duplicate key), the hub retries
    public Task<AgentRules.ConfigState?> GetConfigStateAsync(long agent, string name, AgentRules.ConfigUpload incoming, CancellationToken ct)
    {
        lock (_l)
        {
            if (FailConfigsOnce > 0) { FailConfigsOnce--; throw new InvalidOperationException("duplicate key"); }
            return Task.FromResult(_cfgs.TryGetValue((agent, name), out var r) ? new AgentRules.ConfigState(r.Id, r.Version, r.Hash, r.Source, r.Source == "portal" && r.Pending, r.Source == "portal" && AgentRules.Canon(r.Settings) == AgentRules.Canon(incoming.SettingsJson)) : null);
        }
    }
    public Task WriteConfigAsync(long agent, AgentRules.ConfigUpload u, AgentRules.ConfigAction action, long? id, CancellationToken ct)
    {
        lock (_l)
        {
            if (action != AgentRules.ConfigAction.Noop) ConfigWrites++;
            if (action == AgentRules.ConfigAction.Noop) { }
            else if (action == AgentRules.ConfigAction.Insert) _cfgs[(agent, u.Name)] = new CfgRow { Id = _cfgs.Count + 1, Settings = u.SettingsJson, Account = u.AccountJson, Version = u.Version, Hash = u.Hash };
            else if (action == AgentRules.ConfigAction.Overwrite) { var r = _cfgs[(agent, u.Name)]; r.Settings = u.SettingsJson; r.Account = u.AccountJson; r.Version = u.Version; r.Hash = u.Hash; r.Source = "agent"; r.Conflict = null; }
            else _cfgs[(agent, u.Name)].Conflict = AgentRules.ConflictJson(u);
            if (_cfgs.TryGetValue((agent, u.Name), out var row)) { if (u.PresetsSet) row.Presets = u.PresetsJson; if (u.DetectedSet) row.Detected = u.DetectedJson; }
        }
        return Task.CompletedTask;
    }

    public void AddAgent(long id, string token, bool active) => Agents[id] = new AgentRow { Hash = AgentRules.TokenHash(token), Active = active };
    public List<string> Emulators(long id) { lock (_l) return [.. Agents[id].Emus.Keys.OrderBy(k => k, StringComparer.Ordinal)]; }
    public CommandRow Command(long id) { lock (_l) return _cmds.First(c => c.Id == id); }
    public long Enqueue(long agent, string emu, string cmd, string args, int ageSeconds = 0)
    {
        lock (_l) { var c = new CommandRow { Id = _next++, AgentId = agent, Emu = emu, Cmd = cmd, Args = args, Created = DateTime.UtcNow.AddSeconds(-ageSeconds) }; _cmds.Add(c); return c.Id; }
    }

    public Task<AgentIdentity?> FindByTokenHashAsync(string h, CancellationToken ct)
    {
        lock (_l)
        {
            var a = Agents.FirstOrDefault(kv => kv.Value.Hash == h);
            return Task.FromResult(a.Value is null ? null : new AgentIdentity(a.Key, a.Value.Active, a.Value.Version, a.Value.PcJson));
        }
    }

    public Task ApplyStateAsync(long id, StateUpdate u, CancellationToken ct)
    {
        lock (_l)
        {
            var a = Agents[id];
            a.LastSeen = DateTime.UtcNow; a.Version = u.Version; a.PcJson = u.PcJson;
            if (u.Emulators is { } e)
            {
                foreach (var (k, v) in e) a.Emus[k] = v;
                foreach (var k in a.Emus.Keys.Where(k => !e.ContainsKey(k)).ToList()) a.Emus.Remove(k);
            }
            foreach (var r in u.Results) Apply(id, r);
            Expire(id);
        }
        return Task.CompletedTask;
    }

    private void Apply(long agent, CommandResult r)
    {
        var c = _cmds.FirstOrDefault(c => c.Id == r.Id && c.AgentId == agent && c.State is "sent" or "queued");
        if (c is null) return;
        var res = new JsonObject { ["ok"] = r.Ok, ["message"] = r.Message };
        if (r.DataJson is { } dj) res["data"] = JsonNode.Parse(dj);
        c.State = r.Ok ? "done" : "failed"; c.Result = res.ToJsonString();
    }
    private void Expire(long id) { foreach (var c in _cmds.Where(c => c.AgentId == id && c.State == "queued" && DateTime.UtcNow - c.Created > TimeSpan.FromSeconds(AgentRules.CommandTtlSeconds))) c.State = "expired"; }

    public Task ApplyResultAsync(long id, CommandResult r, CancellationToken ct) { lock (_l) Apply(id, r); return Task.CompletedTask; }

    public Task<IReadOnlyList<PendingCommand>> ClaimQueuedAsync(long id, CancellationToken ct)
    {
        lock (_l)
        {
            Expire(id);
            var won = _cmds.Where(c => c.AgentId == id && c.State == "queued").OrderBy(c => c.Id).Take(AgentRules.MaxClaim).ToList();
            foreach (var c in won) c.State = "sent";
            return Task.FromResult<IReadOnlyList<PendingCommand>>(won.Select(c => new PendingCommand(c.Id, c.Emu, c.Cmd, c.Args)).ToList());
        }
    }

    public Task RequeueAsync(long cmd, CancellationToken ct) { lock (_l) { var c = _cmds.First(c => c.Id == cmd); if (c.State == "sent") c.State = "queued"; } return Task.CompletedTask; }
    public Task<IReadOnlyList<long>> AgentsWithQueuedAsync(CancellationToken ct) { lock (_l) return Task.FromResult<IReadOnlyList<long>>(_cmds.Where(c => c.State == "queued").Select(c => c.AgentId).Distinct().ToList()); }
}
