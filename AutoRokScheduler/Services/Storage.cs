using System;
using System.IO;
using System.Threading;
using System.Text.Json;
using System.Text.Json.Serialization;
using AutoRokScheduler.Models;

namespace AutoRokScheduler.Services;

/// <summary>Loads/saves the whole <see cref="AppState"/> to config.json.</summary>
public static class Storage
{
    private static readonly JsonSerializerOptions Options = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true,
        Converters = { new JsonStringEnumConverter() }
    };

    public static AppState Load()
    {
        try
        {
            if (!File.Exists(AppPaths.ConfigFile))
                return Migrate(new AppState());
            var json = File.ReadAllText(AppPaths.ConfigFile);
            var state = JsonSerializer.Deserialize<AppState>(json, Options);
            return Migrate(state ?? new AppState());
        }
        catch
        {
            // Corrupt config: keep a backup and start fresh rather than crashing.
            TryBackupCorrupt();
            return Migrate(new AppState());
        }
    }

    /// <summary>
    /// Brings a loaded config up to date. Nothing the user has chosen — accounts, schedules,
    /// settings — is overwritten here; only these gaps are filled:
    ///
    /// • A site config that predates its service's current revision
    ///   (<see cref="SiteConfig.AutoRokRevision"/>, <see cref="SiteConfig.RokBotsRevision"/>).
    ///   Sites change under an install that already stored a copy — auto-rok moved to a new
    ///   domain outright — and the stored copy would otherwise win forever.
    /// • A blank language on an account whose service has a language switch. The automation
    ///   reads English labels, so "unset" is the wrong default; the first offered language
    ///   (EN) is the right one, and it then shows in the editor like any other choice.
    /// </summary>
    private static AppState Migrate(AppState state)
    {
        if (state.AutoRokSiteRevision < SiteConfig.AutoRokRevision)
        {
            state.AutoRokSite = SiteConfig.ForAutoRok();
            state.AutoRokSiteRevision = SiteConfig.AutoRokRevision;
        }

        if (state.RokBotsSiteRevision < SiteConfig.RokBotsRevision)
        {
            state.RokBotsSite = SiteConfig.ForRokBots();
            state.RokBotsSiteRevision = SiteConfig.RokBotsRevision;
        }

        foreach (var profile in state.Profiles)
        {
            if (!string.IsNullOrWhiteSpace(profile.Language)) continue;
            var languages = state.SiteFor(profile).Languages;
            if (languages is { Length: > 0 }) profile.Language = languages[0];
        }

        return state;
    }

    /// <summary>
    /// Raised when a save could not be completed, so the UI can surface it in the
    /// activity log. A failed save must never crash the app: it is called from timer
    /// ticks and UI handlers where an exception would become a modal error dialog.
    /// </summary>
    public static event Action<Exception>? SaveFailed;

    public static void Save(AppState state)
    {
        try
        {
            SaveCore(state);
        }
        catch (Exception ex)
        {
            CrashLog.Write("Storage.Save", ex);
            SaveFailed?.Invoke(ex);
        }
    }

    private static void SaveCore(AppState state)
    {
        var json = JsonSerializer.Serialize(state, Options);
        var target = AppPaths.ConfigFile;
        var tmp = target + ".tmp";

        // Write atomically: temp file + replace, so a crash mid-write can't corrupt config.
        Exception? last = null;
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                File.WriteAllText(tmp, json);
                if (File.Exists(target)) File.Replace(tmp, target, null);
                else File.Move(tmp, target);
                return;
            }
            catch (IOException ex)
            {
                // Antivirus, search indexer and backup tools take brief exclusive locks;
                // File.Replace is especially prone to losing that race. Back off and retry.
                last = ex;
                Thread.Sleep(150);
            }
            catch (UnauthorizedAccessException ex)
            {
                last = ex;
                Thread.Sleep(150);
            }
        }

        // Last resort: plain overwrite. Marginally less crash-safe than the swap, but
        // far better than dropping the user's accounts and schedules on the floor.
        try
        {
            File.WriteAllText(target, json);
        }
        catch (Exception ex)
        {
            throw new IOException(
                $"Could not write {target} after 3 attempts: {ex.Message}", last ?? ex);
        }
    }

    private static void TryBackupCorrupt()
    {
        try
        {
            if (File.Exists(AppPaths.ConfigFile))
                File.Copy(AppPaths.ConfigFile, AppPaths.ConfigFile + ".corrupt", overwrite: true);
        }
        catch { /* best effort */ }
    }
}
