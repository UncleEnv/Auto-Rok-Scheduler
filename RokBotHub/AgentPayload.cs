using System.Text;
using System.Text.Json.Nodes;

namespace RokBotHub;

/// <summary>
/// Warhorn v2 Phase C (2026-12-01): generic, bounded copy of agent-supplied JSON for the two places that carry free-form data -
/// a command result's <c>payload</c> (logs: {lines:[...]}) and the state's <c>diagnostics</c> block (stored in pc_json). Mirrors
/// <c>wh_clean_json()</c> in RokBotWeb/src/warhorn_diag.php: depth, string length, list / object size and total size are limited, strings lose control
/// characters, anything that is not null / bool / number / string / list / object is dropped. Over the byte limit = null (the caller keeps the old value / drops it).
/// </summary>
public static class AgentPayload
{
    public const int MaxDepth = 6, MaxString = 600, MaxList = 600, MaxKeys = 40, MaxKey = 40;

    public static JsonNode? Clean(JsonNode? n, int maxBytes)
    {
        var c = Copy(n, 0);
        if (c is null) return null;
        return Encoding.UTF8.GetByteCount(c.ToJsonString(AgentRules.JsonOut)) <= maxBytes ? c : null;
    }

    private static JsonNode? Copy(JsonNode? n, int depth)
    {
        switch (n)
        {
            case null: return null;
            case JsonValue v:
                if (v.TryGetValue<string>(out var s)) return JsonValue.Create(AgentRules.Str(JsonValue.Create(s), MaxString) ?? "");
                if (v.TryGetValue<bool>(out var b)) return JsonValue.Create(b);
                if (v.TryGetValue<long>(out var l)) return JsonValue.Create(l);
                if (v.TryGetValue<double>(out var d) && double.IsFinite(d)) return JsonValue.Create(d);
                return null;
            case JsonArray a:
                if (depth >= MaxDepth) return null;
                var arr = new JsonArray();
                foreach (var x in a.Take(MaxList)) arr.Add(Copy(x, depth + 1));
                return arr;
            case JsonObject o:
                if (depth >= MaxDepth) return null;
                var obj = new JsonObject();
                foreach (var (k, x) in o.Take(MaxKeys))
                    if (AgentRules.Str(JsonValue.Create(k), MaxKey) is { } key) obj[key] = Copy(x, depth + 1);
                return obj;
            default: return null;
        }
    }
}
