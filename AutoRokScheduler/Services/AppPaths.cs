using System;
using System.IO;

namespace AutoRokScheduler.Services;

/// <summary>
/// Central place for on-disk locations. Everything lives under
/// %LocalAppData%\AutoRokScheduler (Local, not Roaming — DPAPI blobs are
/// machine-bound so roaming them would break decryption).
/// </summary>
public static class AppPaths
{
    /// <summary>
    /// Replaces <see cref="Root"/> when set. Unused by the desktop app; the web portal's
    /// worker runs as LocalSystem and keeps its browser profiles under ProgramData instead.
    /// </summary>
    public static string? RootOverride { get; set; }

    public static string Root
    {
        get
        {
            var dir = RootOverride ?? Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "AutoRokScheduler");
            Directory.CreateDirectory(dir);
            return dir;
        }
    }

    public static string ConfigFile => Path.Combine(Root, "config.json");

    /// <summary>Parent folder holding all browser user-data-dirs.</summary>
    public static string ProfilesRoot
    {
        get
        {
            var dir = Path.Combine(Root, "BrowserProfiles");
            Directory.CreateDirectory(dir);
            return dir;
        }
    }

    /// <summary>The user-data-dir for a given browser-profile key.</summary>
    public static string BrowserProfileDir(string key)
    {
        var dir = Path.Combine(ProfilesRoot, key);
        Directory.CreateDirectory(dir);
        return dir;
    }
}
