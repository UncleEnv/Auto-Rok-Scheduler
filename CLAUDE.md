# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**Status (Nov 2026): the desktop app is retired; production is the web portal** (RokBotWeb +
RokBotWorker, https://botportal.digitalarch.nl — see "The web portal" below). Every account
was moved there and the desktop app's `%LocalAppData%\AutoRokScheduler` data was deleted at
the user's request. `AutoRokScheduler/` is still the source of truth for the shared bot code
(`SeleniumBot`, `Models/`), which RokBotWorker compiles in by link — so changes there ship to
the portal, and the project must keep building. Don't re-create desktop accounts for someone
the portal already schedules: the two schedulers would fight over the same tab.

A Windows desktop app (C# / .NET 10 / WPF) that drives **Microsoft Edge via Selenium** to press
Start / Stop on a botting service's control page, on a schedule. Multiple accounts, each with
its own isolated browser session, and each on the **botting service** it belongs to
(`Profile.Service`: auto-rok.pro or rokbots.org). Single-project solution; no test project.
Auto-RoK moved from auto-rok.com to **auto-rok.pro** in Nov 2026 and was rebuilt from scratch;
the old domain is only a landing page now (see "What auto-rok.pro actually looks like").

## Commands

`dotnet` is **not on PATH** in this environment — always invoke it by full path:

```bash
# build
"/c/Program Files/dotnet/dotnet.exe" build AutoRokScheduler/AutoRokScheduler.csproj -v q --nologo

# run
"/c/Program Files/dotnet/dotnet.exe" run --project AutoRokScheduler/AutoRokScheduler.csproj

# single-file self-contained release exe (~66 MB, what ships on Releases)
"/c/Program Files/dotnet/dotnet.exe" publish AutoRokScheduler/AutoRokScheduler.csproj \
  -c Release -r win-x64 --self-contained true \
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true \
  -p:EnableCompressionInSingleFile=true
```

`Launch Auto-RoK Scheduler.cmd` in the repo root finds the built or published exe and runs it.
It picks the **newest** candidate, not the first one: it used to prefer the publish folder,
so a months-old `bin\Release\...\publish\` exe silently beat a fresh build. That is worse
than it sounds — **an older build drops any `config.json` field it doesn't know about when
it saves**, so new per-account settings vanish and look like a bug in the app. The running
build is logged on startup (`Ready. v1.1.0 (built 15 Oct 13:55)`, see `AppVersion`) so a
stale exe is visible in the activity log. After changing the model, publish before handing
the app back.

### Testing

There is **no test project**. Two approaches that work here:

- **Pure logic** (e.g. `ScheduleEvaluator`) — create a throwaway console project in `%TEMP%` whose
  `.csproj` `<Compile Include="...">`s the real source files by absolute path, assert against them,
  then delete it. Keeps the repo clean while exercising shipping code.
- **The app itself** — launch the exe from PowerShell with `Start-Process -PassThru`, sleep, check
  `HasExited`, screenshot the desktop, then `CloseMainWindow()` (graceful — triggers `Save()`) or
  `Stop-Process`. Force-killing mid-run orphans `msedge`/`msedgedriver` processes that keep the
  browser profile dir locked, which makes the *next* run fail; clean them up by filtering
  `Win32_Process` command lines for `AutoRokScheduler` so the user's real Edge is untouched.

## Architecture

```
Views (XAML + code-behind)  ->  MainViewModel  ->  BotRunner  ->  SeleniumBot  ->  Edge/Chrome
                                     |                                  ^
                                  Storage  <->  config.json          SiteConfig
```

- **`ViewModels/MainViewModel.cs`** is the hub: owns profiles, the scheduler tick, the pending
  queue, logging, and persistence. MVVM-lite (`ObservableObject`, no framework).
- **`Services/BotRunner.cs`** is a thin async wrapper that moves work to a background thread.
- **`Services/SeleniumBot.cs`** (the largest file) does all browser work and is *reactive*, not a
  fixed script: `ReachControls` inspects whatever is on screen each pass and signs in, opens a
  sign-in form or sets the language only when the page needs it. This matters because a cached
  session skips the login entirely. (The old auto-rok.com's device-name prompt, SweetAlert2
  pop-ups and maintenance page were removed with that site, Nov 2026.)

### Invariants that are easy to break

**Runs are serialized in two independent places.** `MainViewModel.IsBusy` gates the UI/scheduler,
and `BotRunner._gate` (`SemaphoreSlim(1,1)`) gates the actual browser work. Any work on concurrency
must change *both*.

**Why serialization exists:** each account runs in its own `--user-data-dir`
(`AppPaths.BrowserProfileDir(profile.EffectiveProfileKey)`). A Chromium user-data-dir may only be
open in **one** browser process at a time, or the launch fails with "user data directory is already
in use". Accounts sharing a profile key deliberately share cookies and must never overlap.

**Scheduling is arm-then-drain, not evaluate-when-idle.** `OnTick` arms due entries into `_pending`
on *every* tick even while busy, and `DrainPending` runs them when free (also kicked from
`RunAsync`'s `finally` via the dispatcher, so a deferred slot starts in seconds). `ScheduleEvaluator.IsDue`
takes `awakeSince` and has **no expiry window** — an earlier 3-minute window silently dropped slots
the app was merely too busy to notice. Semantics:

| Situation | Behaviour |
|---|---|
| App awake, runner busy | Always runs, queued then drained. Not configurable. |
| App was closed during the slot | Governed by `AppSettings.CatchUpMissed` (**default off**) |
| Machine slept through the slot | Treated as closed — a large tick gap resets `awakeSince` |
| User just added/edited/enabled the entry | Never runs on save — armed for the **next** occurrence |

`LastFired` is stamped at **drain**, not arm, so a slot still queued when the app closes isn't
falsely recorded as fired. Several slots stacked on one account collapse to the latest.

**A Start never runs on the stated minute; a Stop always does.** `ScheduleEvaluator.EnsureJitter`
draws a random offset within ±`JitterWindowMinutes` (5) for each enabled **Start** entry, once per
calendar day, at millisecond resolution, and `IsDue`/`NextOccurrence` compare against
`EffectiveMoment` rather than `TimeOfDay`. The draw is persisted (`ScheduleEntry.JitterDate` /
`JitterMs`) so a restart between the draw and the slot keeps the same planned moment instead of
re-rolling — re-rolling every tick would bias the slot earlier, since the effective time becomes
the minimum of many draws. Two clamps keep the randomness from changing any other semantics: the
moment stays **inside its own calendar day** (or the `LastFired.Date` guard would let a slot fire
twice or not at all), and it stays on the **same side of `now` as the stated time** (so a negative
offset can't fire an upcoming slot the instant it is armed, and a positive one can't revive a slot
already missed while the app was closed). Note the effective resolution is the poll interval:
`PollSeconds` (default 30) quantises the actual launch to the next tick.

**Editing a schedule must never trigger a run.** Only the Start/Stop buttons and a genuine slot
may drive the browser. Because `IsDue` has no expiry window, any entry whose time has already
passed today looks due the moment its once-per-day guard is clear — so
`CommitScheduleEdit`/`AddSchedule`/the Enabled switch call
`ScheduleEvaluator.ArmForNextOccurrence`, which stamps `LastFired` with *today* when the time has
gone by (closing today's slot without running it) and leaves it clear when the time is still
ahead. Clearing `LastFired` on edit — what the code used to do — fires the entry on the very next
poll, seconds after the dialog closes. The same handlers also `Unqueue` the entry, since a slot
armed under the old settings is a stale intention; `RemoveSchedule` does too, or a deleted entry
still fires from `_pending`.

**The browser must never outlive the app.** The browser is a *grandchild* (app → msedgedriver
→ msedge), so nothing ties its lifetime to ours. If the app dies without `SeleniumBot.Dispose`
running — crash, End Task, sign-out mid-run — the browser keeps holding its `--user-data-dir`
and **every later run fails** with "DevToolsActivePort file doesn't exist", silently, until the
strays are killed by hand. `ProcessJob` prevents this: a job object with
`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` that the kernel empties when our process ends, however
abruptly. Its handle is deliberately **never closed** — closing it is the kill trigger.
`BrowserProcessCleanup` is the recovery half, for a profile still held by an orphan from an
older build. It matches the *parsed value* of `--user-data-dir`, never a substring of the
command line, because one profile key can be a prefix of another (`Uncle` / `Uncle Env`).

**`driver.Quit()` is a request, not a guarantee.** It is an HTTP call to the driver: if the
page blocks unload, a renderer hangs, or the driver already died, it returns (or throws) with
the browser still running — which then holds the user-data-dir and makes the *next* run report
a leftover session. `SeleniumBot.Dispose` therefore **verifies** the teardown via
`BrowserProcessCleanup` instead of trusting `Quit`. Don't reduce `Dispose` back to a bare
`Quit()`.

**Only one instance may run (`SingleInstance`, a named mutex checked in `App.OnStartup`).**
Two copies tick two schedulers against the same accounts, fight over the same user-data-dir,
and both own `config.json` — so the last to save silently discards the other's schedule edits
and `LastFired` stamps. Worse, the second instance's orphan recovery kills the first's *live*
browser mid-run. This is easy to hit by accident from a stale exe in a `bin\` folder. The
window is created in `OnStartup`, not via `StartupUri`, so the check runs before a second
scheduler can exist. Note the guard must survive a force-kill: an abandoned mutex is
reclaimed, or a crash would lock the user out permanently.

**Selenium throws `InvalidOperationException`, not `WebDriverException`,** when a session
fails to start. Filtering a driver-launch `catch` on `WebDriverException` compiles, reads
correctly, and never fires. Match on the message.

**`SiteConfig` is persisted into config.json, and the stored copy wins** — unless its
revision is behind. Changing a selector default in `Models/SiteConfig.cs` reaches an existing
install **only** if you bump `SiteConfig.AutoRokRevision` / `RokBotsRevision`;
`Storage.Migrate` then replaces the stored copy on load (the per-file stamps are
`AppState.AutoRokSiteRevision` / `RokBotsSiteRevision`, deliberately 0 by default so a file
that predates them counts as stale). Forget the bump and the fix silently never ships. All
URLs/selectors live there; no markup is hard-coded in `SeleniumBot`.

**A blank selector means "this site has no such thing".** auto-rok.pro has no sign-in modal to
open and no status words; ROKBOT has no sign-in error element or toasts we read. Those
`SiteConfig` fields are empty and `SeleniumBot` skips the step (`DisplayedCss` /
`ClickableXPath`). Never pass one to `By.CssSelector` / `By.XPath` directly — an empty selector
throws — and never `Contains("")` a blank status word, because every page "contains" `""`.

**One `SiteConfig` per botting service, chosen per account.** `Profile.Service`
(`BotServiceKind`) picks which one a run uses, via `AppState.SiteFor(profile)` → `BotRunner` →
`SeleniumBot`. `SeleniumBot` itself stays service-agnostic: it reacts to whatever the handed-in
config describes, including the page's name (`ControlPageLabel`, log text only). Three traps:

- Auto-RoK's config is still persisted under the JSON name **`Site`** (via `[JsonPropertyName]`
  on `AppState.AutoRokSite`) — the name it had when it was the only service. Renaming that key
  would make every existing install silently fall back to code defaults.
- The property initialisers in `SiteConfig` *are* the auto-rok.pro defaults, and `ForRokBots()`
  overrides what differs. A property added later needs a line in `ForRokBots()` too, or ROKBOT
  silently inherits auto-rok's markup — and **changing an initialiser changes ROKBOT too**
  unless it overrides it (that is why `ForRokBots` pins `NoticeCss` and `SignInErrorCss`). Bump both revisions when an initialiser changes. A stored ROKBOT copy
  that lacks a new property also deserialises it from the initialiser, so without the bump
  it picks up auto-rok's value.
- The ROKBOT selectors are **unverified placeholders** — only the domain is known. They are
  deliberately generic (any email/password input, any button reading Start/Stop) and are meant
  to be narrowed against the real page.

**A blank browser-profile key derives differently per service.** `Profile.EffectiveProfileKey`
returns the bare name for Auto-RoK (so sessions saved before services existed stay signed in)
but folds the service in otherwise (`Uncle (ROKBOT)`). Two accounts of the same name on
different services are unrelated logins and must not share a `--user-data-dir`. An **explicit**
key is still honoured verbatim on both — that remains the way to share a session deliberately.
Changing an account's service therefore changes its user-data-dir, which means a fresh sign-in;
the account dialog says so.

**`RenderOptions.ProcessRenderMode = SoftwareOnly`** in `App`'s constructor is load-bearing, not a
performance tweak: some machines have a broken system `d3d9.dll` and the hardware path crashes WPF
at startup. Don't remove it.

**Use `Dispatcher.InvokeAsync`, never `BeginInvoke`.** `BeginInvoke` dispatches through
`DynamicInvoke`, which rewraps every failure as an opaque `TargetInvocationException`
("Exception has been thrown by the target of an invocation") and destroys diagnosability.

**`Storage.Save` never throws.** It retries (antivirus/indexer locks on `config.json` are real),
falls back to a direct write, and reports through the `SaveFailed` event — because it's called from
timer ticks where an exception becomes a modal crash dialog.

### Data and secrets

Everything user-specific lives in `%LocalAppData%\AutoRokScheduler\` — never in the repo or the exe:
`config.json` (accounts, schedules, settings, SiteConfig), `BrowserProfiles\<key>\`, `crash.log`.

Passwords are DPAPI-encrypted (`CredentialProtector`, `DataProtectionScope.CurrentUser`). This is
exactly why the folder is **Local, not Roaming** — the ciphertext is bound to this user on this
machine, so roaming it would make passwords undecryptable. `config.json` is gitignored.

Errors surface through `CrashLog`, which unwraps the inner-exception chain to the real cause and
appends full stack traces to `crash.log`.

## Releasing

1. Bump `<Version>` in `AutoRokScheduler/AutoRokScheduler.csproj`.
2. Commit, then `git tag -a vX.Y.Z -m "..."` and push both branch and tag.
3. `dotnet publish` as above; the artifact is
   `AutoRokScheduler/bin/Release/net10.0-windows/win-x64/publish/AutoRokScheduler.exe`.
4. Create the GitHub release and upload that exe as an asset named `AutoRokScheduler.exe`.

**`gh` is not installed on this machine.** Use the GitHub REST API with the credential Git already
pushes with (`git credential fill`, never echo the token). In Windows PowerShell, send the JSON body
as `[System.Text.Encoding]::UTF8.GetBytes($body)` — a string body is sent as ISO-8859-1 and GitHub
rejects it with "Problems parsing JSON".

### What auto-rok.pro actually looks like

Confirmed against the live site and its JS bundle (signed in as a guest login, Nov 2026).
It replaced auto-rok.com, whose shared admin login + per-machine "device name" model is gone:

- React SPA (Radix UI, Sonner toasts). **No** SweetAlert2, no sign-in modal, no device-name
  prompt, no maintenance screen (the bundle never mentions one).
- Signed out, every URL redirects to `/login`: a **username** + password form. The input ids
  are generated per render (`_r_0_user`), so they are matched by `autocomplete="username"` /
  `"current-password"`. A refused sign-in shows `<p role="alert">Wrong username or password.</p>`
  in the form (`SignInErrorCss`), and the run fails at once with that text.
- A guest login holds one or more **game tabs**. `/tabs` lists them as cards; with exactly one
  it redirects to `/tabs/<id>` (the tab page), which is what a single-tab login always sees.
- The control is **one switch per tab**, not Start/Stop buttons:
  `<button role="switch" aria-checked="false|true" aria-label="Auto of <name>">` — in the tab
  page header (`data-testid="tab-header"`) or on each tab card (`li[data-tab]`). It is found by
  **role**, and its state read from `aria-checked`, because the label is translated (8+
  languages) — which is also why no language step is needed. Off offers Start, on offers Stop.
- Clicking calls the API with the *desired* state and needs **no confirmation**; the switch
  flips within about a second. Live-verified Start and Stop, headless, Nov 2026.
- The page text is the game's own activity log (any language), so `RunningText`/`StoppedText`
  are blank and nothing page-wide is ever matched against text. (This is also why the old
  page-wide "maintenance" check had to go: a game log line mentioning maintenance would have
  stalled every run for 15 minutes.)
- **Turning on can be refused** without the switch moving: an expired or locked tab, a game
  account that needs logging in again, or (in one API mode) a cooldown right after turning off.
  The reason only appears as a toast (`[data-sonner-toast]`, `NoticeCss`) or the switch's
  `title`. `PerformAction` logs toasts as "Site says: …" and fails the run with that reason
  when the state never moves. Not reproducible on the test login (no cooldown there).
- `/tabs` for a **reseller/admin** login is a table of *every customer's* tab, also marked
  `data-tab`. The row XPath only accepts a tab card with `a[data-part='card-link']` (the guest
  card) or the tab header, so such a login can't mass-toggle its customers. The app is meant
  for guest logins; a multi-tab guest login is supported by the code but was not available
  to verify.

### What rokbots.org actually looks like

Confirmed against the live site (signed in, Oct 2026), because it is structurally unlike
auto-rok and the difference drives the remaining work:

- React + Tailwind SPA. **No** SweetAlert2, no Bootstrap modal, no device-name prompt.
- Signed out, any page redirects to `/login?next=…`. The form is `#username` + `#password`
  — a **username**, not an email — with a submit button disabled until both are filled.
  Enter submits; `SignInSubmitXPath` is the fallback for when it doesn't.
- Signed in, `/accounts` lists one row **per game account** (avatar, name, Status,
  resources, days left) and each row has its **own** Start/Stop button. A row reads
  `<name> | <region> | <in-game name> · #<kingdom> · <login provider>` — note `#2217` is the
  kingdom, shared by every account playing there, not an account id.
- **A row's Stop button does not stop anything.** It opens "Stop the bot for <name>? — The
  bot will log out of the game" with `Cancel | Stop | Close`, and nothing happens until the
  dialog's own Stop is pressed (`SeleniumBot.ConfirmIfAsked`, `SiteConfig.ConfirmDialogCss`).
  Found the hard way: the click "succeeded", the status never changed, and the dialog was
  thrown away when the browser closed — a scheduled Stop that silently leaves a bot running.
  Start goes through without a confirmation, so the step has to be optional, and only a
  button agreeing with the action may ever be pressed — Cancel and Close sit right next to
  it and pressing one would look exactly like success.
- `All / Running / Stopped / Error` **filter pills** sit above that list, so the words
  RUNNING and STOPPED are *always* in the body text. `ReadStatus` therefore always falls
  through to its "which button is actionable" branch here. That is correct for one game
  account and **ambiguous for several** — see the TO-DO below.
- Language is four header buttons (EN/VI/TR/PT); the active one carries `.bg-primary`.
  `SeleniumBot.ApplyLanguage` sets it **before** anything is read or typed, because every
  cue the state loop looks for is English.

### A profile is a login, not a game account

**The app deliberately does not know or check which game account it is driving.** It signs
in with the profile's credentials and presses Start/Stop on whatever that login holds; which
account is attached is managed by the user on the site. This app only does the timing.
Multiple accounts means multiple **profiles**, each with its own login — your own, or a
friend's — each with its own browser session.

An earlier build matched a row by a name the user typed. That is gone: it put an identity
check in the way of the one job (timed start/stop), and the obvious thing to type — the
`#2217` tag in a row — is the **kingdom**, shared by every account playing there, so it
silently matched the wrong row as soon as a second account appeared.

What remains of the row concept, and why:

- `SeleniumBot.Scopes()` returns one search context **per listed row** (or the document for
  a service with no list). Rows still matter for **reading state**: the page carries
  `All / Running / Stopped / Error` filter pills, so its text contains every status word at
  once and only a row tells the truth. `ReadStatus` reports what the rows agree on, and
  `Unknown` while they disagree — which is also what a half-finished action looks like, so
  the caller's wait simply keeps watching.
- `PerformAction` presses the action's control **wherever it is still offered**, capped at
  `MaxPresses` and at **how many rows offered it when it first appeared**. Each press flips
  that row to the other action, so its button stops matching and the next pass finds the next
  row. One target takes one press; a login holding several accounts has them all started or
  stopped, without anything having to know which is which. The second cap matters for a
  press the site *refuses* (auto-rok.pro): its control stays on offer, and re-scanning
  alone would press it again and again.
- If the status still reads the **opposite** of the target after the wait, the run **fails**
  ("Start did not take effect — the site still shows Stopped. The site says: …"). It used to
  return that state, which the UI logged in green as "Start → Stopped".
- The row is found as the *nearest ancestor of an account link that contains a control*, not
  by class name — the page is Tailwind, so class names are styling noise. It resolves to the
  `<tr>`.
- Rows are re-resolved on every poll, never cached: a row re-renders when its state changes
  and a held handle goes stale.
- The list is rendered twice (table and card) for responsiveness, so only the **displayed**
  match may be used — `SafeDisplayed` filtering is load-bearing, at any window size.

## The web portal (RokBotWeb + RokBotWorker)

A multi-user web version runs at **https://botportal.digitalarch.nl** on the server
192.168.1.200 (Windows Server 2016, Apache 2.4 + PHP 8.4, MariaDB 10.11 on **3307**; MySQL 8
owns 3306). `RokBotWeb/README.md` is the reference: architecture, permission rules,
server layout and deploy steps. The invariants that tie it to this desktop code:

- `RokBotWorker` **links** (does not copy) `Models/*.cs`, `SeleniumBot.cs` and friends.
  A change to `SeleniumBot` changes the portal too, so publish and redeploy the worker.
  The two hooks it needs are optional and default to the desktop's behaviour:
  `SeleniumBot`'s `passwordFor` argument (default DPAPI) and `AppPaths.RootOverride`
  (default null).
- Its scheduler keeps this app's semantics: no catch-up, editing never fires a slot
  (guard = last change / attach time), Starts jittered and Stops exact.
- The worker service runs as the local account `svc-rokbot`. **Not LocalSystem**: Edge
  dies on launch there.
- **Stats and live troops must stay light on auto-rok.pro** (see `RokBotWeb/README.md`).
  Stats are read inside the browser run that happens anyway (`SiteConfig.StatsScript`), and
  a failure there never fails a Start/Stop. Live troops reuse the last run's session over
  plain HTTPS, about once a minute, **only for bots someone has open in the portal**. Don't
  add anything that signs in or opens a browser on a timer per viewer. Don't make
  `QueueStatsRefreshAsync` / `QueueLiveBootstrapAsync` include bots in `error`, or a wrong
  password turns into repeated failed sign-ins.
- **A preset event expands into Stop/Start in two places that must agree**:
  `event_pair()` in `RokBotWeb/src/schedule.php` (what the portal shows) and `Db.Expand` in
  `RokBotWorker` (what actually runs). Stop = event − stop_before, Start = event +
  start_after (after the *event*, not after the stop). Per-bot values beat the preset's.
  On the PHP side every expansion goes through **`entry_actions()`** in `schedule.php`,
  used by both the pages (`bot_upcoming`) and the read-only API (`schedule_actions` →
  `/api/v1/schedules/{id}/actions`, which Warhorn reads). Don't expand entries anywhere else,
  or what the portal shows and what Warhorn imports can drift apart.
- **The `/api/v1` JSON API (`src/api.php`) is read-only and session-less.** It authenticates
  with a member's API token (only its SHA-256 is stored), sets no cookie and sends no CORS
  headers. A token sees exactly what its member sees on the pages (presets + own schedules
  + own bots, admins included). Keep it `GET`-only: it has no CSRF protection because nothing
  in it may change data. `public/index.php` routes it **before** `start_session()`.
- Schema changes go in `sql/schema.sql` as idempotent `ALTER … IF NOT EXISTS` lines
  (`bin/setup.php` re-runs the whole file); bump the `schema_version` it writes.
- The server hosts other production sites. Apache changes go through `deploy/apache.ps1`,
  which validates with `httpd -t` and rolls back. An `*:443` vhost pointing at a
  certificate that doesn't exist stops Apache for **every** site.

## TO-DO

### Run multiple accounts simultaneously

Today every action is strictly sequential, so N accounts scheduled at the same minute run one after
another (~20–60s each, capped by `ActionTimeoutSeconds`). The queue guarantees none are *dropped*,
but the last one starts minutes late. Per-account browser isolation already exists, so the
groundwork is done.

Required changes:

- Replace the single global `MainViewModel.IsBusy` with per-account busy state. The UI already
  models this (per-account status dots), so the view layer mostly fits already.
- Replace `BotRunner`'s single `SemaphoreSlim(1,1)` with a semaphore **keyed on
  `Profile.EffectiveProfileKey`**. This is the critical constraint: accounts with *different* keys
  may run in parallel, but accounts *sharing* a key must still take turns or the browser refuses to
  launch (see the user-data-dir invariant above).
- Give each run its own `CancellationTokenSource` (currently one shared `_cts`), and make `Cancel`
  target a specific run.
- `DrainPending` must be able to start a run for account B while A is still going, instead of
  returning early on a global busy flag.
- Guard concurrent `Storage.Save()` calls from runs completing simultaneously.

Trade-off worth surfacing to the user before building: each headless Edge is roughly 200–400 MB of
RAM, so N concurrent accounts cost N × that.
