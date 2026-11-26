using System.Text.Json;
using System.Text.Json.Serialization;

namespace RokBotWorker;

/// <summary>
/// config.json, written by the site's installer and shared with PHP:
/// {"db":{"host","port","name","user","pass"},"secret_key":"base64(32 bytes)",
///  "worker":{"poll_seconds","max_parallel","headless","action_timeout_seconds","jitter_minutes"}}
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
        return cfg;
    }

    public string ConnectionString =>
        $"Server={Db.Host};Port={Db.Port};Database={Db.Name};User ID={Db.User};Password={Db.Pass};" +
        "SslMode=None;AllowPublicKeyRetrieval=true;ConnectionTimeout=10;DefaultCommandTimeout=30;" +
        // DATETIME columns are UTC by convention; read them as Kind=Utc.
        "DateTimeKind=Utc";
}
