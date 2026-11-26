using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using OpenQA.Selenium;
using OpenQA.Selenium.Chrome;
using OpenQA.Selenium.Edge;
using OpenQA.Selenium.Support.UI;
using AutoRokScheduler.Models;

namespace AutoRokScheduler.Services;

/// <summary>
/// Drives a single, isolated browser session through a botting service to press
/// Start or Stop on its control page. Which service — and with it every URL,
/// selector and label used here — comes from the <see cref="SiteConfig"/> handed
/// in, picked from the account's <see cref="Profile.Service"/>; nothing below is
/// tied to one site. Robust to the site's "sometimes it asks for a device name /
/// login / shows maintenance" behaviour via a state loop that reacts to whatever
/// is actually on screen.
///
/// One instance == one browser session. Not thread-safe; the caller
/// (<see cref="BotRunner"/>) serialises actions.
/// </summary>
public sealed class SeleniumBot : IDisposable
{
    private readonly SiteConfig _site;
    private readonly AppSettings _settings;
    private readonly Action<string> _log;
    private IWebDriver? _driver;
    private DriverService? _service;
    private string? _userDataDir;
    private readonly Func<Profile, string> _passwordFor;

    /// <param name="passwordFor">
    /// Turns a profile into its plain password. Defaults to DPAPI (<see cref="CredentialProtector"/>),
    /// which is what the desktop app stores; the web portal's worker passes its own decryptor.
    /// </param>
    public SeleniumBot(SiteConfig site, AppSettings settings, Action<string> log,
                       Func<Profile, string>? passwordFor = null)
    {
        _site = site;
        _settings = settings;
        _log = log;
        _passwordFor = passwordFor ?? (p => CredentialProtector.Decrypt(p.EncryptedPassword));
    }

    // ---------------------------------------------------------------- public

    /// <summary>Runs the full flow and returns the final observed state.</summary>
    public RunState RunAction(Profile profile, BotAction action, CancellationToken ct)
    {
        var password = _passwordFor(profile);
        if (string.IsNullOrEmpty(profile.Login) || string.IsNullOrEmpty(password))
            throw new InvalidOperationException("This profile has no login/password set.");

        _driver = BuildDriver(profile);
        _log($"Browser launched for {profile.Service.DisplayName()} ({profile.Browser}, profile '{profile.EffectiveProfileKey}').");

        _log($"Opening {_site.ControlPageLabel}...");
        Navigate(_site.AppControlUrl);
        WaitForAppReady();

        // React to login / device-name / maintenance / info popups until the
        // Start & Stop controls are on screen.
        ReachControls(profile, ct);

        _log($"{_site.ControlPageLabel} ready.");
        var result = PerformAction(action, ct);
        return result;
    }

    /// <summary>
    /// Logs in and opens the service's control page, then reads the current status
    /// WITHOUT pressing Start or Stop. Used on app startup to show the live state.
    /// </summary>
    public RunState ReadStatusOnly(Profile profile, CancellationToken ct)
    {
        var password = _passwordFor(profile);
        if (string.IsNullOrEmpty(profile.Login) || string.IsNullOrEmpty(password))
            throw new InvalidOperationException("This profile has no login/password set.");

        _driver = BuildDriver(profile);
        _log($"Browser launched for {profile.Service.DisplayName()} ({profile.Browser}, profile '{profile.EffectiveProfileKey}').");

        _log($"Opening {_site.ControlPageLabel}...");
        Navigate(_site.AppControlUrl);
        WaitForAppReady();

        // Log in / enter device name / clear popups until the Start & Stop controls show.
        ReachControls(profile, ct);

        var status = ReadStatus();
        _log($"Current status: {status}.");
        return status;
    }

    // ---------------------------------------------------------------- driver

    private IWebDriver BuildDriver(Profile profile)
    {
        var userDataDir = AppPaths.BrowserProfileDir(profile.EffectiveProfileKey);
        _userDataDir = userDataDir;   // remembered so Dispose can verify the teardown

        try
        {
            return StartDriver(profile, userDataDir);
        }
        catch (Exception ex) when (LooksLikeProfileInUse(ex))
        {
            // A browser this app orphaned (see BrowserProcessCleanup) is still holding the
            // profile, so Edge exits the instant it starts and every run fails from here on.
            // Clearing the stray session and retrying once makes that self-healing instead of
            // something the user has to notice and fix in Task Manager.
            _log("Browser would not start — the profile is still held by a leftover session.");
            var killed = BrowserProcessCleanup.KillOrphansFor(userDataDir, _log);
            _log(killed > 0
                ? $"Stopped {killed} leftover browser process(es); retrying."
                : "No leftover processes found; retrying anyway.");
            return StartDriver(profile, userDataDir);
        }
    }

    /// <summary>
    /// True when the failure looks like the profile being locked rather than a real fault.
    /// Matched on the message, not the type: Selenium surfaces this as a plain
    /// <see cref="InvalidOperationException"/>, so filtering on
    /// <see cref="WebDriverException"/> silently never fires.
    /// </summary>
    private static bool LooksLikeProfileInUse(Exception ex)
    {
        var m = ex.Message ?? "";
        return m.Contains("DevToolsActivePort", StringComparison.OrdinalIgnoreCase)
            || m.Contains("user data directory is already in use", StringComparison.OrdinalIgnoreCase)
            || m.Contains("failed to start: crashed", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Ties the browser to this app's lifetime so it cannot be orphaned if we die abruptly.
    /// The driver is enrolled first; the browser it already spawned has to be enrolled
    /// explicitly, since job membership is only inherited by processes started afterwards.
    /// </summary>
    private void TieToAppLifetime(DriverService service, string userDataDir)
    {
        if (!ProcessJob.Enroll(service.ProcessId, _log)) return;

        // Chromium's sandboxed helpers refuse to join another job (access denied). Only the
        // browser process itself matters — its children go with it — so failures are ignored.
        foreach (var pid in BrowserProcessCleanup.BrowsersUsing(userDataDir))
            ProcessJob.Enroll(pid);
    }

    /// <summary>
    /// Builds the driver, or disposes the service on failure — a session that fails to start
    /// leaves its msedgedriver running, which would leak one process per failed attempt.
    /// </summary>
    private IWebDriver Launch(DriverService service, Func<IWebDriver> create, string userDataDir)
    {
        try
        {
            var driver = create();
            _service = service;
            TieToAppLifetime(service, userDataDir);
            driver.Manage().Timeouts().PageLoad = TimeSpan.FromSeconds(60);
            return driver;
        }
        catch
        {
            try { service.Dispose(); } catch { /* nothing more we can do */ }
            throw;
        }
    }

    private IWebDriver StartDriver(Profile profile, string userDataDir)
    {
        var args = new[]
        {
            $"--user-data-dir={userDataDir}",   // dedicated, isolated from the real browser
            "--profile-directory=Default",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-features=Translate,ChromeWhatsNewUI",
            "--disable-blink-features=AutomationControlled",
            $"--window-size={_settings.WindowWidth},{_settings.WindowHeight}",
            $"--window-position={_settings.WindowLeft},{_settings.WindowTop}",
        };

        if (profile.Browser == BrowserKind.Chrome)
        {
            var o = new ChromeOptions();
            foreach (var a in args) o.AddArgument(a);
            if (_settings.Headless) { o.AddArgument("--headless=new"); o.AddArgument("--disable-gpu"); }
            o.AddExcludedArgument("enable-automation");

            // Hide the driver's console window so nothing flashes on screen.
            var service = ChromeDriverService.CreateDefaultService();
            service.HideCommandPromptWindow = true;
            service.SuppressInitialDiagnosticInformation = true;
            return Launch(service, () => new ChromeDriver(service, o), userDataDir);
        }
        else
        {
            var o = new EdgeOptions();
            foreach (var a in args) o.AddArgument(a);
            if (_settings.Headless) { o.AddArgument("--headless=new"); o.AddArgument("--disable-gpu"); }
            o.AddExcludedArgument("enable-automation");

            // Hide the driver's console window so nothing flashes on screen.
            var service = EdgeDriverService.CreateDefaultService();
            service.HideCommandPromptWindow = true;
            service.SuppressInitialDiagnosticInformation = true;
            return Launch(service, () => new EdgeDriver(service, o), userDataDir);
        }
    }

    private void Navigate(string url) => _driver!.Navigate().GoToUrl(url);

    // ------------------------------------------------------------ state loop

    private void ReachControls(Profile profile, CancellationToken ct)
    {
        var deadline = DateTime.UtcNow.AddSeconds(_settings.ActionTimeoutSeconds);
        int loginAttempts = 0, deviceAttempts = 0;
        bool triggerClicked = false, languageTried = false;

        while (true)
        {
            ct.ThrowIfCancellationRequested();

            if (MaintenanceShowing())
            {
                ClearMaintenance(ct);
                deadline = DateTime.UtcNow.AddSeconds(_settings.ActionTimeoutSeconds); // fresh budget
                triggerClicked = false;
                languageTried = false;
                continue;
            }

            if (StartOrStopPresent())
                return;

            // Language before anything is read or typed: everything this loop recognises is
            // English (Start/Stop, the device-name prompt, maintenance), so a site left in
            // another language looks like a page the bot has never seen. Tried once per page
            // load — a reload or a sign-in brings the header back and may reset the choice.
            if (!languageTried)
            {
                languageTried = true;
                if (ApplyLanguage(profile)) continue;   // the switch re-renders; look again
            }

            // Device-name prompt (SweetAlert2 input).
            if (DisplayedCss(_site.SwalInputCss) != null)
            {
                if (++deviceAttempts > 2)
                    throw new InvalidOperationException(
                        $"Device name '{profile.DeviceName}' was not accepted after {deviceAttempts - 1} attempts.");
                HandleDeviceNamePrompt(profile);
                continue;
            }

            // Sign-in form visible → fill it.
            if (FirstDisplayed(By.CssSelector(_site.EmailCss)) != null)
            {
                if (++loginAttempts > 2)
                    throw new InvalidOperationException("Sign-in did not succeed (check the login and password).");
                DoLogin(profile);
                Navigate(_site.AppControlUrl);
                WaitForAppReady();
                triggerClicked = false;
                languageTried = false;
                continue;
            }

            // Logged out but modal not open yet → click the login trigger once.
            if (!triggerClicked)
            {
                var trigger = ClickableXPath(_site.LoginTriggerXPath);
                if (trigger != null)
                {
                    triggerClicked = true;
                    ClickSafely(trigger);
                    Sleep(600);
                    continue;
                }
            }

            // A non-input informational popup is blocking → dismiss it.
            if (DisplayedCss(_site.SwalPopupCss) != null)
            {
                DismissInfoSwal();
                continue;
            }

            if (DateTime.UtcNow > deadline)
                throw new TimeoutException($"Timed out waiting for the {_site.ControlPageLabel} Start/Stop controls.");

            Sleep(600);
        }
    }

    // ------------------------------------------------------- account scoping

    /// <summary>
    /// The parts of the page that carry their own Start/Stop and their own status: one per
    /// listed game account, or the document itself for a service that controls a single
    /// target (auto-rok).
    ///
    /// Which account a row belongs to is deliberately not inspected — that is managed on the
    /// site, and this app only does the timing. The split still matters for reading state:
    /// a page listing accounts also carries All/Running/Stopped/Error filters, so its text
    /// contains every status word at once and only a row tells the truth.
    ///
    /// Never cached: a row is re-rendered as its state changes and a kept handle goes stale.
    /// An empty list means the page has not rendered them yet.
    /// </summary>
    private List<ISearchContext> Scopes()
    {
        if (_site.AccountRowsXPath.Length == 0)
            return new List<ISearchContext> { _driver! };

        return _driver!.FindElements(By.XPath(_site.AccountRowsXPath))
                       .Where(SafeDisplayed)
                       .Cast<ISearchContext>()
                       .ToList();
    }

    // ------------------------------------------------------------ language

    /// <summary>
    /// Puts the site into this account's language, if the service has a language switch and
    /// the control is on screen. Returns true only when something was actually clicked, so
    /// the caller knows the page is about to change under it.
    /// </summary>
    private bool ApplyLanguage(Profile profile)
    {
        var code = profile.Language?.Trim();
        if (string.IsNullOrEmpty(code) || string.IsNullOrWhiteSpace(_site.LanguageButtonXPathFormat))
            return false;

        var button = FirstClickable(By.XPath(string.Format(_site.LanguageButtonXPathFormat, code)));
        if (button == null) return false;

        // Already in that language — clicking would cost a re-render on every single run.
        if (_site.LanguageActiveClass.Length > 0 &&
            SafeAttribute(button, "class").Contains(_site.LanguageActiveClass, StringComparison.OrdinalIgnoreCase))
            return false;

        _log($"Setting the site language to {code}...");
        ClickSafely(button);
        Sleep(800);
        return true;
    }

    // --------------------------------------------------------------- login

    private void DoLogin(Profile profile)
    {
        var password = _passwordFor(profile);
        var email = WaitDisplayed(By.CssSelector(_site.EmailCss), _site.ShortWaitSeconds);
        if (email == null)
        {
            // Try to open the modal, then look again.
            var trigger = ClickableXPath(_site.LoginTriggerXPath);
            if (trigger != null) { ClickSafely(trigger); email = WaitDisplayed(By.CssSelector(_site.EmailCss), _site.ShortWaitSeconds); }
        }
        if (email == null) return; // nothing to fill; caller will re-evaluate

        var pass = _driver!.FindElement(By.CssSelector(_site.PasswordCss));
        _log($"Signing in as {profile.Login}...");
        email.Clear(); email.SendKeys(profile.Login);
        pass.Clear(); pass.SendKeys(password);
        pass.SendKeys(Keys.Enter);   // both services submit on Enter

        // Give the sign-in a moment; surface obvious credential errors.
        Sleep(2500);
        ThrowIfSignInRefused();

        // Some sign-in forms only submit on the button (ROKBOT's is a disabled-until-filled
        // submit in a React form). If the form is still sitting there, press it properly.
        if (FirstDisplayed(By.CssSelector(_site.EmailCss)) != null)
        {
            var submit = ClickableXPath(_site.SignInSubmitXPath);
            if (submit != null)
            {
                _log("Form still open — pressing the sign-in button.");
                ClickSafely(submit);
                Sleep(2500);
                ThrowIfSignInRefused();
            }
        }
        var popup = DisplayedCss(_site.SwalPopupCss);
        if (popup != null)
        {
            var t = SafeText(popup).ToLowerInvariant();
            if (t.Contains("wrong") || t.Contains("invalid") || t.Contains("not found") ||
                t.Contains("no user") || t.Contains("disabled") || t.Contains("credential"))
            {
                throw new InvalidOperationException("Sign-in failed: " + SafeText(popup).Trim());
            }
            // Otherwise it may be the device-name prompt or an info popup — dismiss non-inputs.
            if (DisplayedCss(_site.SwalInputCss) == null)
                DismissInfoSwal();
        }
    }

    /// <summary>
    /// Fails the run with the site's own words when it says the sign-in was refused, instead
    /// of retrying the same credentials and reporting a vague "did not succeed" later.
    /// </summary>
    private void ThrowIfSignInRefused()
    {
        var error = OneLine(SafeText(DisplayedCss(_site.SignInErrorCss)));
        if (error.Length > 0)
            throw new InvalidOperationException("Sign-in failed: " + error);
    }

    // ---------------------------------------------------------- device name

    private void HandleDeviceNamePrompt(Profile profile)
    {
        var input = DisplayedCss(_site.SwalInputCss);
        if (input == null) return;

        if (string.IsNullOrWhiteSpace(profile.DeviceName))
            throw new InvalidOperationException("The site asked for a device name but this profile has none set.");

        _log($"Entering device name '{profile.DeviceName}'...");
        input.Clear();
        input.SendKeys(profile.DeviceName);

        var confirm = ClickableCss(_site.SwalConfirmCss);
        if (confirm != null) ClickSafely(confirm); else input.SendKeys(Keys.Enter);

        // Wait for the prompt to close (success) or reveal an "incorrect" message.
        var end = DateTime.UtcNow.AddSeconds(_site.ShortWaitSeconds + 2);
        while (DateTime.UtcNow < end)
        {
            var stillInput = DisplayedCss(_site.SwalInputCss);
            var validation = DisplayedCss(_site.SwalValidationCss);
            var popup = DisplayedCss(_site.SwalPopupCss);
            var combined = (SafeText(validation) + " " + SafeText(popup)).ToLowerInvariant();

            if (stillInput == null && (popup == null || !combined.Contains(_site.DeviceNameKeyword)))
                return; // prompt closed → accepted

            if (combined.Contains(_site.DeviceNameIncorrectKeyword))
                throw new InvalidOperationException(
                    $"Device name '{profile.DeviceName}' was rejected by the site (incorrect).");

            Sleep(400);
        }
        // Still showing without an explicit error — let the outer loop retry once more.
    }

    // --------------------------------------------------------- maintenance

    private bool MaintenanceShowing()
    {
        // Blank = the service has no maintenance screen. Must short-circuit: every page
        // "contains" the empty string, which would read as maintenance on every pass.
        var key = (_site.MaintenanceKeyword ?? "").Trim().ToLowerInvariant();
        if (key.Length == 0) return false;

        var popup = DisplayedCss(_site.SwalPopupCss);
        if (popup != null && SafeText(popup).ToLowerInvariant().Contains(key)) return true;
        return BodyTextLower().Contains(key);
    }

    private void ClearMaintenance(CancellationToken ct)
    {
        var deadline = DateTime.UtcNow.AddMinutes(_site.MaintenanceMaxMinutes);
        while (MaintenanceShowing())
        {
            ct.ThrowIfCancellationRequested();
            if (DateTime.UtcNow > deadline)
                throw new TimeoutException($"Still under maintenance after {_site.MaintenanceMaxMinutes} min.");
            _log("Under maintenance — refreshing in 15s...");
            DismissInfoSwal();
            Sleep(15000, ct);
            _driver!.Navigate().Refresh();
            WaitForAppReady();
        }
    }

    // ------------------------------------------------------------- actions

    /// <summary>
    /// How many controls one action may press. A listed login normally holds one or a few
    /// accounts; the cap only stops a button that never changes from being pressed forever.
    /// </summary>
    private const int MaxPresses = 10;

    private RunState PerformAction(BotAction action, CancellationToken ct)
    {
        var current = ReadStatus();
        _log($"Current status: {current}.");

        if (action == BotAction.Start && current == RunState.Running)
        {
            _log("Already RUNNING — nothing to do.");
            return RunState.Running;
        }
        if (action == BotAction.Stop && current == RunState.Stopped)
        {
            _log("Already STOPPED — nothing to do.");
            return RunState.Stopped;
        }

        var xpath = action == BotAction.Start ? _site.StartButtonXPath : _site.StopButtonXPath;
        var otherXpath = action == BotAction.Start ? _site.StopButtonXPath : _site.StartButtonXPath;

        // What the site says along the way (a toast such as "wait 40 seconds before turning
        // it back on"). Logged as it appears — toasts vanish in seconds — and kept so a
        // refused action can be reported in the site's own words.
        var notices = new List<string>();
        void CollectNotices()
        {
            foreach (var notice in Notices())
            {
                if (notices.Contains(notice)) continue;
                notices.Add(notice);
                _log($"Site says: {notice}");
            }
        }

        // Press the action's control wherever it is still offered. With a single target that
        // is one press. Where the login lists accounts, each press flips that row to the
        // other action, so its button stops matching and the next pass finds the next row —
        // which covers everything under the login without having to know which row is which.
        var pressed = 0;
        int? budget = null;
        while (pressed < (budget ?? MaxPresses))
        {
            ct.ThrowIfCancellationRequested();

            // Generous first wait (the page may still be settling), brief after that.
            var btn = WaitForControl(xpath, pressed == 0 ? _site.ShortWaitSeconds + 4 : 2);
            if (btn == null) break;

            // Counted once, when the action is first on offer: never press more controls than
            // there were to begin with. A press the site refuses leaves its control on offer —
            // auto-rok.pro's switch just raises a toast — and re-scanning would press that same
            // control again and again.
            budget ??= Math.Clamp(Scopes().Count(s => FirstClickable(By.XPath(xpath), s) != null), 1, MaxPresses);

            _log($"Clicking {action.ToString().ToUpperInvariant()}{(pressed > 0 ? $" (account {pressed + 1})" : "")}...");
            ClickSafely(btn);
            ConfirmIfAsked(action);
            pressed++;
            Sleep(800);
            CollectNotices();
        }

        if (pressed == 0)
        {
            // Nothing to press — are we already in the desired state?
            if (Scopes().Any(s => FirstDisplayed(By.XPath(otherXpath), s) != null))
            {
                var assumed = action == BotAction.Start ? RunState.Running : RunState.Stopped;
                _log($"Target button not actionable; appears already {assumed}.");
                return assumed;
            }
            var hint = ControlHint(xpath);
            throw new InvalidOperationException($"Could not find a clickable {action} control."
                                                + (hint.Length > 0 ? $" The site says: {hint}" : ""));
        }

        if (pressed > 1) _log($"{action} pressed for {pressed} accounts under this login.");

        // Wait for the status to flip, still answering a confirmation at any point in that
        // window rather than only straight after a press. The dialog is not always raised —
        // ROKBOT asks before a Stop but not before a Start — and when it is, the site may
        // take a moment to decide (it warns about marches still out). Watching only once
        // would miss a late one, which reads as "action sent" while the bot carries on.
        var target = action == BotAction.Start ? RunState.Running : RunState.Stopped;
        var end = DateTime.UtcNow.AddSeconds(30);
        var confirmations = 0;
        while (DateTime.UtcNow < end)
        {
            ct.ThrowIfCancellationRequested();

            // Capped: a dialog that will not close must not become a hot loop pressing the
            // same button for thirty seconds and filling the log with it.
            if (confirmations < 3 && ConfirmIfAsked(action))
            {
                confirmations++;
                Sleep(500);
                continue;   // re-read straight after agreeing
            }

            CollectNotices();
            if (ReadStatus() == target) { _log($"Confirmed {target}."); return target; }
            Sleep(700);
        }

        var final = ReadStatus();

        // Still plainly the state we set out to change: the site refused, or the press never
        // registered. Reporting that as a result would log "Start → Stopped" as a success and
        // leave the bot in the wrong state with nothing in red.
        var opposite = target == RunState.Running ? RunState.Stopped : RunState.Running;
        if (final == opposite)
        {
            var why = notices.Count > 0 ? notices[^1] : ControlHint(xpath);
            throw new InvalidOperationException($"{action} did not take effect — the site still shows {final}."
                                                + (why.Length > 0 ? $" The site says: {why}" : ""));
        }

        _log($"Action sent; final status: {final}.");
        return final == RunState.Unknown ? target : final;
    }

    /// <summary>
    /// The text of every site message currently showing (see <see cref="SiteConfig.NoticeCss"/>),
    /// one line each.
    /// </summary>
    private List<string> Notices()
    {
        if (string.IsNullOrWhiteSpace(_site.NoticeCss)) return new List<string>();
        return _driver!.FindElements(By.CssSelector(_site.NoticeCss))
                       .Where(SafeDisplayed)
                       .Select(e => OneLine(SafeText(e)))
                       .Where(t => t.Length > 0)
                       .ToList();
    }

    /// <summary>
    /// The tooltip on a control offering <paramref name="xpath"/>, which is where auto-rok.pro
    /// explains a switch that will not move ("the tab has expired", "wait N seconds").
    /// Empty when no such control shows one.
    /// </summary>
    private string ControlHint(string xpath)
    {
        foreach (var scope in Scopes())
        {
            var control = FirstDisplayed(By.XPath(xpath), scope);
            var title = control == null ? "" : OneLine(SafeAttribute(control, "title"));
            if (title.Length > 0) return title;
        }
        return "";
    }

    /// <summary>Collapses a message onto one line for the log, capped in length.</summary>
    private static string OneLine(string text)
    {
        var line = string.Join(" · ", text.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries));
        return line.Length > 200 ? line[..200] + "…" : line;
    }

    /// <summary>
    /// Answers the "Stop the bot for X? — the bot will log out of the game" confirmation
    /// some services put up after a control is pressed. Without this the click is inert and
    /// the dialog is simply thrown away when the browser closes — a scheduled Stop that
    /// reports "action sent" and leaves the bot running.
    ///
    /// Only a button that agrees with the action is pressed. The dialog also offers Cancel
    /// and Close, and pressing one of those by accident would be indistinguishable from
    /// success; if no agreeing button is found the dialog is left alone, and the status
    /// wait that follows reports what really happened.
    /// </summary>
    private bool ConfirmIfAsked(BotAction action)
    {
        if (_site.ConfirmDialogCss.Length == 0) return false;   // service acts immediately

        var by = By.XPath(string.Format(_site.ConfirmButtonXPathFormat, action));

        // Every displayed dialog, not just the first: a page may also have a banner or a
        // cookie notice carrying role="dialog".
        foreach (var dialog in _driver!.FindElements(By.CssSelector(_site.ConfirmDialogCss)).Where(SafeDisplayed))
        {
            var confirm = FirstClickable(by, dialog);
            if (confirm == null) continue;
            _log($"Confirming {action.ToString().ToUpperInvariant()}: {FirstLine(SafeText(dialog))}");
            ClickSafely(confirm);
            return true;
        }
        return false;
    }

    /// <summary>The dialog's question, for the log — the rest is explanatory prose.</summary>
    private static string FirstLine(string text)
    {
        var line = text.Split('\n').FirstOrDefault(l => l.Trim().Length > 0)?.Trim() ?? "";
        return line.Length > 80 ? line[..80] + "…" : line;
    }

    /// <summary>
    /// Waits for one control still offering <paramref name="xpath"/>, re-finding the rows on
    /// every poll: a press re-renders its row, which invalidates any handle held across the
    /// wait.
    /// </summary>
    private IWebElement? WaitForControl(string xpath, int seconds)
    {
        var end = DateTime.UtcNow.AddSeconds(Math.Max(1, seconds));
        while (true)
        {
            foreach (var scope in Scopes())
            {
                var found = FirstClickable(By.XPath(xpath), scope);
                if (found != null) return found;
            }
            if (DateTime.UtcNow > end) return null;
            Sleep(300);
        }
    }

    /// <summary>
    /// The state of everything this login controls: what they agree on, or Unknown while
    /// they disagree — which is also what a half-finished action looks like, so the caller's
    /// wait simply keeps watching until they line up.
    /// </summary>
    private RunState ReadStatus()
    {
        RunState? agreed = null;
        foreach (var scope in Scopes())
        {
            var state = ReadStatus(scope);
            if (agreed is null) agreed = state;
            else if (agreed != state) return RunState.Unknown;
        }
        return agreed ?? RunState.Unknown;
    }

    private RunState ReadStatus(ISearchContext scope)
    {
        // Scope text, not page text: a row carries its own state, while the page also holds
        // the All/Running/Stopped/Error filter pills, which name every state at once.
        // Blank words skip this entirely — a switch's state is only in which control it offers.
        if (!string.IsNullOrEmpty(_site.RunningText) || !string.IsNullOrEmpty(_site.StoppedText))
        {
            var text = ScopeText(scope);
            bool run = Mentions(text, _site.RunningText);
            bool stop = Mentions(text, _site.StoppedText);
            if (run && !stop) return RunState.Running;
            if (stop && !run) return RunState.Stopped;
        }

        // Ambiguous → infer from which button is actionable.
        bool startEnabled = FirstClickable(By.XPath(_site.StartButtonXPath), scope) != null;
        bool stopEnabled = FirstClickable(By.XPath(_site.StopButtonXPath), scope) != null;
        if (stopEnabled && !startEnabled) return RunState.Running;
        if (startEnabled && !stopEnabled) return RunState.Stopped;
        return RunState.Unknown;
    }

    private bool StartOrStopPresent() =>
        Scopes().Any(scope => FirstDisplayed(By.XPath(_site.StartButtonXPath), scope) != null ||
                              FirstDisplayed(By.XPath(_site.StopButtonXPath), scope) != null);

    // ------------------------------------------------------------- helpers

    private void WaitForAppReady()
    {
        var w = NewWait(_site.RenderWaitSeconds);
        try
        {
            w.Until(d =>
            {
                try
                {
                    if (d.FindElements(By.CssSelector("#app *")).Count > 0) return true;
                    return d.FindElement(By.TagName("body")).Text.Trim().Length > 0;
                }
                catch { return false; }
            });
        }
        catch (WebDriverTimeoutException) { /* proceed; later waits will surface real problems */ }
    }

    private void DismissInfoSwal()
    {
        var confirm = ClickableCss(_site.SwalConfirmCss);
        if (confirm != null) { ClickSafely(confirm); Sleep(400); }
    }

    private static bool Mentions(string text, string? word) =>
        !string.IsNullOrEmpty(word) && text.Contains(word, StringComparison.OrdinalIgnoreCase);

    // Lookups for an optional selector: a blank one means the service has no such element,
    // so the answer is simply "not here" (an empty selector would make Selenium throw).
    private IWebElement? DisplayedCss(string? css) =>
        string.IsNullOrWhiteSpace(css) ? null : FirstDisplayed(By.CssSelector(css));
    private IWebElement? ClickableCss(string? css) =>
        string.IsNullOrWhiteSpace(css) ? null : FirstClickable(By.CssSelector(css));
    private IWebElement? ClickableXPath(string? xpath) =>
        string.IsNullOrWhiteSpace(xpath) ? null : FirstClickable(By.XPath(xpath));

    private void ClickSafely(IWebElement e)
    {
        try { e.Click(); }
        catch (Exception)
        {
            try { ((IJavaScriptExecutor)_driver!).ExecuteScript("arguments[0].click();", e); }
            catch { throw; }
        }
    }

    /// <summary>Scope defaults to the whole document; pass a row to look inside it only.</summary>
    private IWebElement? FirstDisplayed(By by, ISearchContext? scope = null) =>
        (scope ?? _driver!).FindElements(by).FirstOrDefault(SafeDisplayed);

    private IWebElement? FirstClickable(By by, ISearchContext? scope = null) =>
        (scope ?? _driver!).FindElements(by).FirstOrDefault(e => SafeDisplayed(e) && SafeEnabled(e));

    private IWebElement? WaitDisplayed(By by, int seconds)
    {
        try { return NewWait(seconds).Until(_ => FirstDisplayed(by)); }
        catch (WebDriverTimeoutException) { return null; }
    }

    private WebDriverWait NewWait(int seconds)
    {
        var w = new WebDriverWait(_driver!, TimeSpan.FromSeconds(Math.Max(1, seconds)))
        {
            PollingInterval = TimeSpan.FromMilliseconds(300)
        };
        w.IgnoreExceptionTypes(typeof(NoSuchElementException), typeof(StaleElementReferenceException));
        return w;
    }

    private static bool SafeDisplayed(IWebElement e) { try { return e.Displayed; } catch { return false; } }
    private static bool SafeEnabled(IWebElement e) { try { return e.Enabled; } catch { return false; } }
    private static string SafeText(IWebElement? e) { try { return e?.Text ?? ""; } catch { return ""; } }
    private static string SafeAttribute(IWebElement e, string name) { try { return e.GetDomAttribute(name) ?? ""; } catch { return ""; } }

    /// <summary>Visible text of the scope — one account's row, or the whole page.</summary>
    private string ScopeText(ISearchContext scope) => scope is IWebElement row ? SafeText(row) : BodyText();

    private string BodyTextLower() => BodyText().ToLowerInvariant();
    private string BodyText()
    {
        try { return _driver!.FindElement(By.TagName("body")).Text; }
        catch { return ""; }
    }

    private void Sleep(int ms) => Thread.Sleep(ms);
    private void Sleep(int ms, CancellationToken ct)
    {
        if (ct.WaitHandle.WaitOne(ms)) ct.ThrowIfCancellationRequested();
    }

    // ------------------------------------------------------------- cleanup

    public void Dispose()
    {
        var driver = _driver;
        _driver = null;
        if (driver != null)
        {
            try { driver.Quit(); } catch { /* already dead */ }
            try { driver.Dispose(); } catch { }
        }

        EnsureTornDown();
    }

    /// <summary>
    /// Makes the teardown actually true rather than merely requested.
    ///
    /// <c>Quit()</c> is a polite request over the driver's HTTP channel: if the page blocks
    /// unload, a renderer hangs, or the driver has already died, it returns (or throws) with
    /// the browser still running. That browser keeps holding the user-data-dir, so the *next*
    /// run finds the profile locked and has to recover — which is how a single silent leak
    /// turned into a recurring "leftover session" on every later run.
    ///
    /// Runs are serialised and only one instance of the app may run (<see cref="SingleInstance"/>),
    /// so anything still using this profile at this point is ours and safe to remove.
    /// </summary>
    private void EnsureTornDown()
    {
        var service = _service;
        _service = null;
        try { service?.Dispose(); } catch { /* Quit usually disposed it already */ }

        var dir = _userDataDir;
        _userDataDir = null;
        if (dir == null) return;

        var killed = BrowserProcessCleanup.KillOrphansFor(dir, _log);
        if (killed > 0)
            _log($"Browser ignored the request to close; cleaned up {killed} process(es).");
    }
}
