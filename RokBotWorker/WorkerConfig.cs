using System.Text.Json;
using System.Text.Json.Serialization;

namespace RokBotWorker;

/// <summary>
/// config.json, written by the site's installer and shared with PHP:
/// {"db":{"host","port","name","user","pass"},"secret_key":"base64(32 bytes)",
///  "worker":{"poll_seconds","max_parallel","headless","action_timeout_seconds","jitter_minutes",
///            "stats_refresh_minutes" (optional, default 60)}}
/// </summary>
public sealed class WorkerConfig
{
    public const string DefaultPath = @"C:\www\auto-rok\config\config.json";

    [JsonPropertyName("db")] public DbSection Db { get; set; } = new();
    [JsonPropertyName("secret_key")] public string SecretKey { get; set; } = "";
    [JsonPropertyName("worker")] public WorkerSection Worker { get; set; } = new();

    public sealed class DbSection
    {
        [JsonPropertyName("host")] public string Host { get; set; } = "127.0.0.1";
        [JsonPropertyName("port")] public int Port { get; set; } = 3307;
        [JsonPropertyName("name")] public string Name { get; set; } = "rokbot";
        [JsonPropertyName("user")] public string User { get; set; } = "rokbot";
        [JsonPropertyName("pass")] public string Pass { get; set; } = "";
    }

    public sealed class WorkerSection
    {
        [JsonPropertyName("poll_seconds")] public int PollSeconds { get; set; } = 15;
        [JsonPropertyName("max_parallel")] public int MaxParallel { get; set; } = 3;
        [JsonPropertyName("headless")] public bool Headless { get; set; } = true;
        [JsonPropertyName("action_timeout_seconds")] public int ActionTimeoutSeconds { get; set; } = 120;
        [JsonPropertyName("jitter_minutes")] public int JitterMinutes { get; set; } = 5;

        /// <summary>
        /// Stats older than this get a read-only status check queued (source 'auto'), so the
        /// portal's cards stay current between schedule slots. 0 = only refresh on real runs.
        /// </summary>
        [JsonPropertyName("stats_refresh_minutes")] public int StatsRefreshMinutes { get; set; } = 60;

        /// <summary>
        /// How often live troop counts are re-read for a bot someone is viewing (one small
        /// API call per game tab, no browser). 0 = off. Never below 30.
        /// </summary>
        [JsonPropertyName("live_seconds")] public int LiveSeconds { get; set; } = 60;

        /// <summary>
        /// How often a viewed bot's 24 h / 7 d farming stats are re-read over the same light
        /// session (3 small calls per tab). 0 = only on browser runs. Never below 120.
        /// </summary>
        [JsonPropertyName("live_stats_seconds")] public int LiveStatsSeconds { get; set; } = 300;

        /// <summary>A bot counts as "being viewed" for this long after the portal last showed it.</summary>
        [JsonPropertyName("live_view_minutes")] public int LiveViewMinutes { get; set; } = 3;
    }

    public static WorkerConfig Load(string path)
    {
        var cfg = JsonSerializer.Deserialize<WorkerConfig>(File.ReadAllText(path))
                  ?? throw new InvalidDataException($"{path} is empty.");
        if (string.IsNullOrWhiteSpace(cfg.SecretKey)) throw new InvalidDataException("config.json has no secret_key.");
        if (Convert.FromBase64String(cfg.SecretKey).Length != 32) throw new InvalidDataException("secret_key must be 32 bytes (base64).");
        cfg.Worker.PollSeconds = Math.Clamp(cfg.Worker.PollSeconds, 5, 300);
        cfg.Worker.MaxParallel = Math.Clamp(cfg.Worker.MaxParallel, 1, 10);
        cfg.Worker.JitterMinutes = Math.Clamp(cfg.Worker.JitterMinutes, 0, 30);
        if (cfg.Worker.StatsRefreshMinutes != 0) cfg.Worker.StatsRefreshMinutes = Math.Clamp(cfg.Worker.StatsRefreshMinutes, 15, 24 * 60);
        if (cfg.Worker.LiveSeconds != 0) cfg.Worker.LiveSeconds = Math.Clamp(cfg.Worker.LiveSeconds, 30, 3600);
        cfg.Worker.LiveViewMinutes = Math.Clamp(cfg.Worker.LiveViewMinutes, 1, 60);
        if (cfg.Worker.LiveStatsSeconds != 0) cfg.Worker.LiveStatsSeconds = Math.Clamp(cfg.Worker.LiveStatsSeconds, 120, 3600);
        return cfg;
    }

    public string ConnectionString =>
        $"Server={Db.Host};Port={Db.Port};Database={Db.Name};User ID={Db.User};Password={Db.Pass};" +
        "SslMode=None;AllowPublicKeyRetrieval=true;ConnectionTimeout=10;DefaultCommandTimeout=30;" +
        // DATETIME columns are UTC by convention; read them as Kind=Utc.
        "DateTimeKind=Utc";
}
