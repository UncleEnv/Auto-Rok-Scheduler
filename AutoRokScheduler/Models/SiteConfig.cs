using System;

namespace AutoRokScheduler.Models;

/// <summary>
/// Every URL / selector the automation touches, in one place so the site can
/// change without touching code. One instance per botting service; the property
/// defaults below are the auto-rok.pro ones (React SPA, a /login page, one "Auto"
/// switch per game tab), and <see cref="ForRokBots"/> overrides what differs for
/// rokbots.org.
///
/// A blank selector means "this service has no such thing" and the step that uses it
/// is skipped — auto-rok.pro has no SweetAlert2, no device-name prompt, no sign-in
/// modal to open and no maintenance screen.
/// </summary>
public sealed class SiteConfig
{
    public string BaseUrl { get; set; } = "https://auto-rok.pro/";

    /// <summary>
    /// The page the controls live on. For auto-rok.pro that is the login's list of game
    /// tabs, which redirects straight to the tab's own page when the login holds only one.
    /// </summary>
    public string AppControlUrl { get; set; } = "https://auto-rok.pro/tabs";

    /// <summary>What the service calls the page the Start/Stop controls live on. Log text only.</summary>
    public string ControlPageLabel { get; set; } = "Tabs page";

    // ---- Language switch ----
    /// <summary>
    /// Language codes the site offers, in the order it lists them. Empty means the service
    /// has no language switch, and the account editor then shows no language picker.
    /// </summary>
    public string[] Languages { get; set; } = Array.Empty<string>();

    /// <summary>
    /// XPath for one language control, with <c>{0}</c> standing in for the code ("EN").
    /// Blank disables the step.
    /// </summary>
    public string LanguageButtonXPathFormat { get; set; } = "";

    /// <summary>
    /// Substring of the class attribute that marks the language already in use, so the
    /// automation can skip a pointless click on every run. Blank = always click.
    /// </summary>
    public string LanguageActiveClass { get; set; } = "";

    // ---- Sign-in ----
    // auto-rok.pro: every signed-out URL redirects to /login. The input ids are generated
    // per render (_r_0_user), so the fields are matched on their autocomplete hints instead.
    /// <summary>The login field. Named for the email auto-rok.com once used; both services now take a username.</summary>
    public string EmailCss { get; set; } = "input[autocomplete='username']";
    public string PasswordCss { get; set; } = "input[autocomplete='current-password'], input[type='password']";
    /// <summary>
    /// Something to click that opens the sign-in form when it isn't already showing. Blank =
    /// the site goes to its sign-in page by itself, so there is nothing to open.
    /// </summary>
    public string LoginTriggerXPath { get; set; } = "";
    /// <summary>The sign-in submit button (fallback; Enter in the password field normally submits).</summary>
    public string SignInSubmitXPath { get; set; } = "//form//button[@type='submit']";
    /// <summary>
    /// Where the site states why a sign-in was refused ("wrong username or password"), so a
    /// bad login fails at once with the site's own reason. Blank = the service shows none.
    /// </summary>
    public string SignInErrorCss { get; set; } = "form [role='alert']";

    // ---- SweetAlert2 (device-name prompt, maintenance & other alerts) ----
    // Used by the old auto-rok.com. Blank on both current services, which skips those branches.
    public string SwalPopupCss { get; set; } = "";
    public string SwalInputCss { get; set; } = "";
    public string SwalConfirmCss { get; set; } = "";
    public string SwalTitleCss { get; set; } = "";
    public string SwalValidationCss { get; set; } = "";
    /// <summary>Keyword in the swal title/text that identifies the device-name prompt.</summary>
    public string DeviceNameKeyword { get; set; } = "device name";
    /// <summary>Keyword that identifies the "device name is incorrect" validation.</summary>
    public string DeviceNameIncorrectKeyword { get; set; } = "incorrect";

    // ---- Game-account list ----
    /// <summary>
    /// XPath for every game-account row on the control page, for a service that lists what
    /// one login holds with a Start/Stop button per row. Blank = the page itself is the
    /// single target (auto-rok).
    ///
    /// The automation does not care *which* account a row is — the user decides that on the
    /// site — but it still has to read status per row, because a page listing accounts also
    /// carries All/Running/Stopped/Error filters and so contains every status word at once.
    ///
    /// auto-rok.pro: a single tab's page has its switch in the header (data-testid=tab-header);
    /// a login holding several tabs gets one card per tab, each with its own switch. The card
    /// is matched by its card-link so that a reseller login — whose /tabs is a table of every
    /// customer's tab, also marked data-tab — never counts as "this login's accounts".
    /// </summary>
    public string AccountRowsXPath { get; set; } =
        "//*[@data-testid='tab-header'][.//*[@role='switch']]" +
        " | //li[@data-tab][a[@data-part='card-link']][.//*[@role='switch']]";

    /// <summary>
    /// Whether the service ever asks for a device name. False hides the field in the account
    /// editor, so it isn't offered for a site that has no such prompt.
    /// </summary>
    public bool PromptsForDeviceName { get; set; } = false;

    // ---- Start/Stop ----
    // Written relative (".//") for a service with rows, so the same selector works both
    // page-wide and inside one row.
    //
    // "Button" is historical: the control may equally be a switch. auto-rok.pro has one
    // <button role="switch" aria-checked> per tab — off offers Start, on offers Stop — and
    // it is found by role rather than by its label, which the site translates.
    public string StartButtonXPath { get; set; } = ".//*[@role='switch'][@aria-checked='false']";
    public string StopButtonXPath { get; set; } = ".//*[@role='switch'][@aria-checked='true']";

    /// <summary>
    /// Text that marks a row (or the page) as running / stopped. Blank = the state is read
    /// only from which control is on offer — right for a switch, whose aria-checked is the
    /// truth, and on auto-rok.pro the page text is a game log in any language.
    /// </summary>
    public string RunningText { get; set; } = "";
    public string StoppedText { get; set; } = "";

    // ---- "Are you sure?" ----
    /// <summary>
    /// A confirmation the service puts up after a control is pressed. Blank = it acts
    /// straight away (auto-rok.pro's switch does).
    /// </summary>
    public string ConfirmDialogCss { get; set; } = "";

    /// <summary>
    /// The button inside that dialog which goes ahead, where <c>{0}</c> is the action name
    /// ("Start" / "Stop") — these sites label the confirm button with the action itself,
    /// alongside a Cancel the automation must never press. Relative to the dialog.
    /// </summary>
    public string ConfirmButtonXPathFormat { get; set; } = ".//button[normalize-space()='{0}']";

    // ---- Site messages ----
    /// <summary>
    /// Transient messages (toasts) the site raises after a control is pressed. They are
    /// logged, and quoted when an action does not take — auto-rok.pro refuses to turn a tab
    /// on for a reason it only states this way ("wait N seconds after turning it off").
    /// Blank = the service raises none worth reading.
    /// </summary>
    public string NoticeCss { get; set; } = "[data-sonner-toast]";

    // ---- Maintenance ----
    /// <summary>
    /// Text that identifies a maintenance screen, matched against the whole page. Blank =
    /// the service has none — auto-rok.pro doesn't, and its pages show the game's own log,
    /// which could mention maintenance at any time and must not stall a run for 15 minutes.
    /// </summary>
    public string MaintenanceKeyword { get; set; } = "";
    /// <summary>How long to keep refreshing through a maintenance screen before giving up.</summary>
    public int MaintenanceMaxMinutes { get; set; } = 15;

    // ---- Waits ----
    public int RenderWaitSeconds { get; set; } = 25;   // SPA render / element appearance
    public int ShortWaitSeconds { get; set; } = 6;     // "is the prompt here?" style checks

    // ------------------------------------------------------------ per-service

    /// <summary>
    /// Bump this whenever <see cref="ForAutoRok"/> (the initialisers above) changes.
    /// <see cref="Services.Storage"/> replaces a stored Auto-RoK config older than this on
    /// load. The stored copy otherwise wins forever, and the only cure would be deleting
    /// config.json, which also deletes the user's accounts and schedules.
    ///
    /// 1 = the move from auto-rok.com to auto-rok.pro (Nov 2026), which made every stored
    /// selector wrong at once.
    /// </summary>
    public const int AutoRokRevision = 1;

    /// <summary>
    /// Bump this whenever <see cref="ForRokBots"/> changes — or an initialiser it inherits
    /// does. <see cref="Services.Storage"/> replaces a stored ROKBOT config older than this
    /// on load, for the same reason as <see cref="AutoRokRevision"/>.
    /// </summary>
    public const int RokBotsRevision = 7;

    /// <summary>auto-rok.pro — the property initialisers above, verified against the live site.</summary>
    public static SiteConfig ForAutoRok() => new();

    /// <summary>
    /// rokbots.org — a React/Tailwind SPA, quite unlike auto-rok's Vue + Bootstrap + SweetAlert2.
    /// What is confirmed against the live site: the app redirects to <c>/login?next=…</c> when
    /// signed out, the form is <c>#username</c> + <c>#password</c> (a username, not an email)
    /// with a submit button that stays disabled until both are filled, and the language switch
    /// is four plain buttons reading EN / VI / TR / PT.
    ///
    /// Two things to remember when editing this:
    /// • The initialisers above are auto-rok's, so anything that differs for ROKBOT must be
    ///   overridden here — a property added later needs a line here too, or ROKBOT silently
    ///   inherits auto-rok's markup.
    /// • Bump <see cref="RokBotsRevision"/> after any change, or installs that already have a
    ///   config.json keep the old copy.
    /// </summary>
    public static SiteConfig ForRokBots() => new()
    {
        BaseUrl = "https://rokbots.org/",
        // Where the per-game-account Start/Stop buttons live. Signed out this redirects to
        // /login?next=%2Faccounts and comes back here once the form is submitted.
        AppControlUrl = "https://rokbots.org/accounts",
        ControlPageLabel = "Accounts",

        // Four header buttons. Everything the state loop recognises is English, so an account
        // normally wants EN; the active one carries .bg-primary, the rest .text-muted-foreground.
        Languages = new[] { "EN", "VI", "TR", "PT" },
        LanguageButtonXPathFormat = "//button[normalize-space()='{0}']",
        LanguageActiveClass = "bg-primary",

        EmailCss = "#username, input[name='username'], input[type='email']",
        PasswordCss = "#password, input[name='password'], input[type='password']",
        // Signed out, the app redirects straight to the form, so there is nothing to open.
        // Left matching a genuine link to it in case a page ever renders without redirecting.
        LoginTriggerXPath = Clickable("log in", "sign in", "login"),
        SignInSubmitXPath = "//button[@type='submit']",
        // Not yet seen how ROKBOT reports a refused sign-in; the two-attempt limit covers it.
        SignInErrorCss = "",

        // One row per game account under the login, each with its own Start/Stop button and
        // its own status. Verified against the live page: the row is the nearest ancestor of
        // the account's link that holds a control, which lands exactly on its <tr>. The page
        // renders the list twice (table and card) for responsiveness, so only the displayed
        // one may ever be used.
        AccountRowsXPath = RokBotsRowLink + "]" + RokBotsRowFromLink,

        // Start/Stop live in the row, so these must stay relative.
        StartButtonXPath = ".//button[normalize-space()='Start']",
        StopButtonXPath = ".//button[normalize-space()='Stop']",
        // The row shows its own state; the All/Running/Stopped/Error filter pills above the
        // list are outside it, which is why status is read from the row and not the page.
        RunningText = "Running",
        StoppedText = "Stopped",

        // Pressing a row's Stop only opens "Stop the bot for <name>? ... Cancel | Stop |
        // Close" — the control itself does nothing until that is answered. Start was not
        // asked about, so the step has to stay optional rather than expected.
        ConfirmDialogCss = "[role='dialog'], [role='alertdialog']",

        // Not yet looked at on this site.
        NoticeCss = "",

        // Kept from the days these were the shared defaults: the page-wide check is
        // unverified here, but it is what every ROKBOT run so far has used.
        MaintenanceKeyword = "maintenance",

        // No SweetAlert2 here, and no device-name prompt. The swal selectors are inherited
        // blank, so the state loop skips those branches.
        PromptsForDeviceName = false,
    };

    // Pieces of the ROKBOT row XPaths, kept apart so the two only differ by the text test.
    private const string RokBotsRowLink = "//a[starts-with(@href,'/accounts/')";
    private const string RokBotsRowFromLink =
        "/ancestor::*[.//button[normalize-space()='Start' or normalize-space()='Stop']][1]";
    private const string Upper = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    private const string Lower = "abcdefghijklmnopqrstuvwxyz";

    /// <summary>
    /// XPath for a button/link/role=button whose visible text contains any of
    /// <paramref name="lowercaseWords"/>, case-insensitively (XPath 1.0 has no lower-case()).
    /// </summary>
    private static string Clickable(params string[] lowercaseWords)
    {
        var tests = string.Join(" or ", Array.ConvertAll(lowercaseWords,
            w => $"contains(translate(normalize-space(.),'{Upper}','{Lower}'),'{w}')"));
        return $"//*[self::button or self::a or @role='button'][{tests}]";
    }
}
