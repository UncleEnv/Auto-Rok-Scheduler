using System;
using System.IO;
using System.Reflection;

namespace AutoRokScheduler.Services;

/// <summary>
/// Which build is actually running. Worth surfacing: the launcher and any shortcut can point
/// at an exe from an older build, and an older build silently drops config.json fields it
/// does not know about — which looks like settings "not saving" rather than a stale exe.
/// </summary>
public static class AppVersion
{
    /// <summary>e.g. "v1.1.0 (built 15 Oct 14:20)".</summary>
    public static string Describe()
    {
        var asm = Assembly.GetExecutingAssembly();

        var version = asm.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
                      ?? asm.GetName().Version?.ToString()
                      ?? "unknown";
        // Strip the source-revision suffix the SDK appends (e.g. "1.1.0+9a3f2c1").
        var plus = version.IndexOf('+');
        if (plus > 0) version = version[..plus];

        return $"v{version} (built {BuildTime():dd MMM HH:mm})";
    }

    /// <summary>
    /// Last write time of the running file. Reliable for both a normal build and a
    /// single-file publish (which extracts to a temp folder but keeps the exe's stamp).
    /// </summary>
    private static DateTime BuildTime()
    {
        try
        {
            var path = Environment.ProcessPath;
            if (!string.IsNullOrEmpty(path) && File.Exists(path))
                return File.GetLastWriteTime(path);
        }
        catch { /* fall through */ }
        return DateTime.MinValue;
    }
}
