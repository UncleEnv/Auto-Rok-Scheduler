using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace AutoRokScheduler.Models;

/// <summary>Root object persisted to config.json.</summary>
public sealed class AppState
{
    public int SchemaVersion { get; set; } = 1;
    public AppSettings Settings { get; set; } = new();

    /// <summary>
    /// Auto-RoK's URLs/selectors (auto-rok.pro). Still persisted under the name "Site" — what
    /// it was called when auto-rok was the only service — so renaming the key can't make an
    /// existing config.json silently lose its copy.
    /// </summary>
    [JsonPropertyName("Site")]
    public SiteConfig AutoRokSite { get; set; } = SiteConfig.ForAutoRok();

    /// <summary>
    /// Which revision of the Auto-RoK defaults <see cref="AutoRokSite"/> was written from.
    /// Older than <see cref="SiteConfig.AutoRokRevision"/> and <see cref="Services.Storage"/>
    /// refreshes it on load.
    ///
    /// Deliberately 0, not the current revision: a config.json written before this property
    /// existed deserialises to whatever the initialiser says, so defaulting it to "current"
    /// would declare every old file up to date and the refresh would never run.
    /// </summary>
    public int AutoRokSiteRevision { get; set; }

    /// <summary>rokbots.org's URLs/selectors.</summary>
    public SiteConfig RokBotsSite { get; set; } = SiteConfig.ForRokBots();

    /// <summary>
    /// Which revision of the ROKBOT defaults <see cref="RokBotsSite"/> was written from.
    /// Works exactly like <see cref="AutoRokSiteRevision"/>, and is 0 by default for the same reason.
    /// </summary>
    public int RokBotsSiteRevision { get; set; }

    public List<Profile> Profiles { get; set; } = new();

    /// <summary>The markup a given service is driven by. One site config per service.</summary>
    public SiteConfig SiteFor(BotServiceKind service) => service switch
    {
        BotServiceKind.RokBots => RokBotsSite ??= SiteConfig.ForRokBots(),
        _ => AutoRokSite ??= SiteConfig.ForAutoRok()
    };

    /// <summary>The markup this account's service is driven by.</summary>
    public SiteConfig SiteFor(Profile profile) => SiteFor(profile.Service);
}
