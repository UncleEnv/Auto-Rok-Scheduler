namespace RokBotWorker;

/// <summary>Worker log: stdout (captured by nssm if configured) and a daily file under ProgramData.</summary>
public static class Log
{
    private static readonly object Gate = new();
    public static string Dir { get; set; } = @"C:\ProgramData\RokBot\logs";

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
            try
            {
                Directory.CreateDirectory(Dir);
                File.AppendAllText(Path.Combine(Dir, $"worker-{now:yyyyMMdd}.log"), line + Environment.NewLine);
            }
            catch { /* the console line is enough */ }
        }
    }
}
