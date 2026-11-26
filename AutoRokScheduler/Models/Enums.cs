using System;

namespace AutoRokScheduler.Models;

/// <summary>The two things we do to a bot: a Start/Stop button press, or a switch turned on/off.</summary>
public enum BotAction
{
    Start,
    Stop
}

/// <summary>
/// Which botting service an account drives. Chosen per account, because one person
/// can hold accounts on more than one service. Each value maps to its own
/// <see cref="SiteConfig"/> (see <see cref="AppState.SiteFor(BotServiceKind)"/>).
/// </summary>
public enum BotServiceKind
{
    /// <summary>
    /// Auto-RoK — the service this app was built for. Now at auto-rok.pro; it was
    /// auto-rok.com until Nov 2026, and the stored value kept its name across the move.
    /// </summary>
    AutoRok,

    /// <summary>rokbots.org.</summary>
    RokBots
}

/// <summary>Display names for <see cref="BotServiceKind"/>, used in the UI and the log.</summary>
public static class BotServices
{
    /// <summary>Every service, in the order the pickers list them.</summary>
    public static readonly BotServiceKind[] All = { BotServiceKind.AutoRok, BotServiceKind.RokBots };

    public static string DisplayName(this BotServiceKind service) => service switch
    {
        BotServiceKind.RokBots => "ROKBOT",
        _ => "Auto-RoK"
    };

    /// <summary>The reverse of <see cref="DisplayName"/>, for combo boxes that carry the label.</summary>
    public static BotServiceKind FromDisplayName(string? label)
    {
        foreach (var service in All)
            if (string.Equals(label, service.DisplayName(), StringComparison.OrdinalIgnoreCase))
                return service;
        return BotServiceKind.AutoRok;
    }
}

/// <summary>Which Chromium browser Selenium should drive.</summary>
public enum BrowserKind
{
    Edge,
    Chrome
}

/// <summary>Live state of a profile's automation, shown in the sidebar/status card.</summary>
public enum RunState
{
    Unknown,
    Running,
    Stopped,
    Working,
    Error
}
