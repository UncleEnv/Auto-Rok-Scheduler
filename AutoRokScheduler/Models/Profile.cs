using System;
using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace AutoRokScheduler.Models;

/// <summary>
/// One stored account: credentials + device name + which browser profile
/// (user-data-dir) it uses, plus its own schedule entries.
/// </summary>
public sealed class Profile
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");

    /// <summary>Friendly display name shown in the sidebar (e.g. "Uncle").</summary>
    public string Name { get; set; } = "";

    /// <summary>
    /// Which botting service this account is on. Per account, not global: the same person
    /// may run some accounts on auto-rok.pro and others on rokbots.org. Defaults to
    /// <see cref="BotServiceKind.AutoRok"/>, so accounts saved before services existed
    /// stay on Auto-RoK.
    /// </summary>
    public BotServiceKind Service { get; set; } = BotServiceKind.AutoRok;

    /// <summary>The username used to sign in (an email on the old auto-rok.com).</summary>
    public string Login { get; set; } = "";

    /// <summary>DPAPI-encrypted password (Base64). Never plaintext on disk.</summary>
    public string EncryptedPassword { get; set; } = "";

    /// <summary>
    /// The "device name" the old auto-rok.com asked for after sign-in. Neither current
    /// service asks (<see cref="SiteConfig.PromptsForDeviceName"/>); kept for one that might.
    /// </summary>
    public string DeviceName { get; set; } = "";

    /// <summary>
    /// Which language to put the site into for this account, as the code the site shows
    /// ("EN", "VI", ...). Blank leaves whatever the site chooses. Only services whose
    /// <see cref="SiteConfig.Languages"/> is non-empty offer a choice — auto-rok.pro needs no
    /// language switch, rokbots.org does. It matters because the automation recognises
    /// English labels (Start/Stop, the device-name prompt, maintenance).
    /// </summary>
    public string Language { get; set; } = "";

    public BrowserKind Browser { get; set; } = BrowserKind.Edge;

    /// <summary>
    /// Key of the browser profile (user-data-dir folder) this account uses.
    /// Two accounts sharing the same key share cookies/session; a unique key
    /// keeps them fully isolated. Defaults to the account name.
    /// </summary>
    public string BrowserProfileKey { get; set; } = "";

    public List<ScheduleEntry> Schedules { get; set; } = new();

    /// <summary>The last known RUNNING/STOPPED state we observed, for display after restart.</summary>
    public RunState LastKnownState { get; set; } = RunState.Unknown;

    /// <summary>
    /// Effective browser-profile key (falls back to a sanitized name).
    ///
    /// An explicit key is always honoured as typed — that is how two accounts deliberately
    /// share one session. A blank key is derived, and for anything other than Auto-RoK the
    /// service is folded in: two accounts of the same name on different services are
    /// unrelated logins and must not land in the same user-data-dir. Auto-RoK keeps the
    /// bare name so every session saved before services existed stays signed in.
    /// </summary>
    [JsonIgnore]
    public string EffectiveProfileKey =>
        !string.IsNullOrWhiteSpace(BrowserProfileKey) ? Sanitize(BrowserProfileKey)
        : Service == BotServiceKind.AutoRok ? Sanitize(Name)
        : Sanitize($"{Name} ({Service.DisplayName()})");

    public static string Sanitize(string s)
    {
        if (string.IsNullOrWhiteSpace(s)) return "default";
        var chars = s.Trim().ToCharArray();
        for (int i = 0; i < chars.Length; i++)
            if (Array.IndexOf(System.IO.Path.GetInvalidFileNameChars(), chars[i]) >= 0)
                chars[i] = '_';
        return new string(chars);
    }
}
