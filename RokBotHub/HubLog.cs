namespace RokBotHub;

/// <summary>Hub log: stdout (nssm captures it) and a daily file under ProgramData. Agent ids only - never a token.</summary>
public static class HubLog
{
    private static readonly object Gate = new();
    public static string Dir { get; set; } = @"C:\ProgramData\RokBot\logs";
    public static bool ToFile { get; set; } = true;

    public static void Info(string m) => Write("INFO", m);
    public static void Warn(string m) => Write("WARN", m);
    public static void Error(string m) => Write("ERROR", m);

    public static void Write(string level, string message)
    {
        var now = DateTime.UtcNow;
        var line = $"{now:yyyy-MM-dd HH:mm:ss}Z  [{level}]  {message}";
        lock (Gate)
        {
            Console.WriteLine(line);
            if (!ToFile) return;
            try
            {
                Directory.CreateDirectory(Dir);
                File.AppendAllText(Path.Combine(Dir, $"hub-{now:yyyyMMdd}.log"), line + Environment.NewLine);
            }
            catch { /* the console line is enough */ }
        }
    }
}
