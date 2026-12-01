using System.Text.Json;
using System.Text.Json.Serialization;

namespace RokBotHub;

/// <summary>
/// The portal's config.json (same file PHP and RokBotWorker read): <c>db</c> as for the worker, plus an optional
/// <c>hub</c> section {"port":5090, "notify_secret":"..."}. The notify secret is shared with PHP (agent_hub_notify) and
/// is never hard-coded; without it /notify answers 503 and the 2 s DB poll still delivers every command.
/// </summary>
public sealed class HubConfig
{
    public const string DefaultPath = @"C:\www\auto-rok\config\config.json";

    [JsonPropertyName("db")] public DbSection Db { get; set; } = new();
    [JsonPropertyName("hub")] public HubSection Hub { get; set; } = new();
    /// <summary>Same section the PHP proxy reads (src/warhorn_data.php): {"url":"http://127.0.0.1:5091","key":"<X-Warhorn-Key>"}. Without a url the hub answers every ingest message with a 503 ack.</summary>
    [JsonPropertyName("warhorn_data")] public WarhornDataSection WarhornData { get; set; } = new();

    public sealed class WarhornDataSection
    {
        [JsonPropertyName("url")] public string Url { get; set; } = "";
        [JsonPropertyName("key")] public string Key { get; set; } = "";
        /// <summary>Time the hub waits for the service per batch (the service stores AND applies inside the call, up to ~20 s).</summary>
        [JsonPropertyName("timeout_s")] public int TimeoutSeconds { get; set; } = 45;
    }

    public sealed class DbSection
    {
        [JsonPropertyName("host")] public string Host { get; set; } = "127.0.0.1";
        [JsonPropertyName("port")] public int Port { get; set; } = 3307;
        [JsonPropertyName("name")] public string Name { get; set; } = "rokbot";
        [JsonPropertyName("user")] public string User { get; set; } = "rokbot";
        [JsonPropertyName("pass")] public string Pass { get; set; } = "";
    }

    public sealed class HubSection
    {
        [JsonPropertyName("port")] public int Port { get; set; } = 5090;
        [JsonPropertyName("notify_secret")] public string NotifySecret { get; set; } = "";
        /// <summary>DB poll for queued commands of connected agents (the fallback when a notify is lost).</summary>
        [JsonPropertyName("poll_ms")] public int PollMs { get; set; } = 2000;
    }

    public static HubConfig Load(string path)
    {
        var cfg = JsonSerializer.Deserialize<HubConfig>(File.ReadAllText(path)) ?? throw new InvalidDataException($"{path} is empty.");
        cfg.Hub.Port = Math.Clamp(cfg.Hub.Port, 1024, 65535);
        cfg.Hub.PollMs = Math.Clamp(cfg.Hub.PollMs, 250, 60000);
        cfg.WarhornData ??= new();
        cfg.WarhornData.Url ??= ""; cfg.WarhornData.Key ??= "";
        cfg.WarhornData.TimeoutSeconds = Math.Clamp(cfg.WarhornData.TimeoutSeconds, 5, 300);
        return cfg;
    }

    public string ConnectionString =>
        $"Server={Db.Host};Port={Db.Port};Database={Db.Name};User ID={Db.User};Password={Db.Pass};" +
        "SslMode=None;AllowPublicKeyRetrieval=true;ConnectionTimeout=10;DefaultCommandTimeout=30;DateTimeKind=Utc";
}
