# Auto-RoK Scheduler

> **Retired in favour of the RoK Bot Portal (November 2026).** All accounts now run from the
> web portal at **https://botportal.digitalarch.nl** (see [`RokBotWeb/README.md`](RokBotWeb/README.md)).
> The desktop app's own accounts and data were removed. Its code stays in this repo because
> the portal's runner (`RokBotWorker`) is built from the same sign-in and Start/Stop code —
> don't delete `AutoRokScheduler/`. Running the desktop app and the portal for the same
> account would schedule it twice.

A Windows desktop app that logs into **auto-rok.pro** in an isolated browser and
switches your game tab's **Auto** on (Start) or off (Stop) automatically, on a schedule
you set. Multiple accounts are supported, each with its own credentials and
(optionally shared) browser session. A dark "control-room" dashboard shows each
account's live status at a glance.

> Auto-RoK moved from auto-rok.com to **auto-rok.pro** in November 2026. The app moves
> its site settings over by itself; accounts set up for the old site need the
> **username and password of the new site** (the old email + device name no longer apply).

The automation runs **silently in the background** — no browser window pops up.

Built with **C# / .NET 10 / WPF** and **Selenium** driving **Microsoft Edge**.

---

## What it does

- **Scheduled Start/Stop** — set times (and days) per account; the app fires them
  automatically, once per day per entry.
- **Never skips a slot it was awake for** — the scheduled time is a hard trigger. If
  another action is still running when a slot comes round, that slot is *queued* and
  runs the moment the runner is free (seconds later), rather than being dropped. This
  is always on; there is no setting for it.
- **Optionally catches up on slots missed while closed** — if a scheduled time passed
  while the app was **shut down**, it can still run when the app next opens. **Off by
  default**, so opening the app hours later never triggers a surprise Start/Stop;
  enable it in Settings if you'd rather a missed Stop wasn't lost for the day.
- **Manual Start/Stop** — big buttons to run an action right now.
- **Live status on startup** — when the app opens it logs in, opens each account's
  machine and reads the real state, so the dashboard shows the truth immediately.
- **Per-account status dot** — STARTED (green), STOPPED (red), working/checking
  (grey), or UNKNOWN (a "?").
- **Handles the site's quirks automatically** — it reacts to whatever is on screen:
  - signs in if logged out (and skips it when the session is cached),
  - reports the site's own reason when a sign-in or an action is refused.
- **Runs hidden** — the browser and its driver run headless by default; nothing
  appears on screen. (You can turn headless off in Settings to watch it, e.g. for
  debugging.)
- **Isolated browser session** — runs in a dedicated Edge profile folder, completely
  separate from your normal browser. Two accounts can **share** a profile or stay
  **fully separate**.
- **Secure at rest** — passwords are encrypted with Windows DPAPI (per-user); they are
  never stored in plaintext.

---

## Download & run (no build required)

1. Go to the [**Releases**](../../releases) page and download **`AutoRokScheduler.exe`**.
2. Double-click it. That's it — a single self-contained file, nothing to extract or install.

You do **not** need .NET installed. You do need **Microsoft Edge** (preinstalled on
Windows 10/11). The first run downloads the matching Edge driver automatically, so it
needs internet access once. Everything is bundled inside the one ~66 MB exe, so the
very first launch takes a couple of seconds to unpack itself.

> Windows SmartScreen may warn about an unsigned app the first time — choose
> *More info → Run anyway*.

---

## Requirements

- **Windows 10 / 11**
- **Microsoft Edge** — Selenium Manager downloads the matching `msedgedriver`
  automatically the first time it runs (needs internet access once).
- **.NET 10 SDK** — only needed to **build from source** (not to run a release download).

---

## Build & run from source

From the repository root:

```powershell
# build
dotnet build AutoRokScheduler\AutoRokScheduler.csproj

# run
dotnet run --project AutoRokScheduler\AutoRokScheduler.csproj
```

Or open **`AutoRokScheduler.sln`** in Visual Studio 2022+ (with the .NET desktop
workload) and press F5. Or just double-click **`Launch Auto-RoK Scheduler.cmd`** in
the repo root — it finds the built (or published) exe and launches it, and falls back
to `dotnet run` if nothing is built yet.

> If `dotnet` isn't on your PATH, use the full path, e.g.
> `"C:\Program Files\dotnet\dotnet.exe" build AutoRokScheduler\AutoRokScheduler.csproj`.

To produce the same single-file self-contained exe that ships on Releases:

```powershell
dotnet publish AutoRokScheduler\AutoRokScheduler.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true
```

---

## First run

1. Click **➕ Add account** in the sidebar.
2. Fill in the account:
   - **Account name** — any friendly label (shown in the sidebar).
   - **Login (username)** — your auto-rok.pro username.
   - **Password** — your auto-rok.pro password (stored DPAPI-encrypted; never plaintext).
   - **Browser** — Edge (or Chrome).
   - **Browser profile folder** — *leave blank* for its own isolated session.
3. Click **Save**. The account appears in the sidebar with a status dot, and the app
   reads its current status.
4. Press **▶ START** or **■ STOP** to run an action now, or add a schedule (below).
   The first successful sign-in caches the session in that profile folder, so later
   runs usually skip the login. If the login holds several game tabs, Start/Stop
   switches all of them.

### Sharing a browser session between accounts

Each account uses a browser **profile folder** (Edge `--user-data-dir`):

- **Blank** → the account gets its own isolated folder (named after the account).
- **Same value on two accounts** → those accounts **share** one folder (cookies,
  saved session, etc.). Type the same text in the *Browser profile folder* box for both.

Profiles live under
`%LocalAppData%\AutoRokScheduler\BrowserProfiles\<key>`.

---

## Scheduling

On a selected account, use the **Schedule** card:

- **➕ Add schedule** → pick a **time**, an **action** (Start/Stop), and **days**.
  - Pick **Daily** (or select no specific days) for **every day**.
- Toggle an entry on/off with its switch.
- Entries fire **once per day**. The app checks every *poll* seconds (default 30).
- **A busy runner never loses a slot.** Only one browser action runs at a time, so if a
  slot comes round mid-action it is queued and executed as soon as that action finishes
  — you'll see `… is due — queued` in the LOG, then `Schedule fired`. Multiple accounts
  queue independently and run one after another; none are dropped.
  - If several slots for the *same* account stack up during a long run, only the latest
    one runs (it defines the correct end state); the superseded ones are logged as
    skipped rather than toggling through each in turn.
- **Editing** an entry re-arms it (its "already fired today" marker is cleared), so it
  can run again today if its time is still ahead — or, with catch-up on, if its new
  time has already passed.
- **Catch-up** (Settings, **off by default**) applies *only* to slots that passed while
  the app was **closed** — it has no bearing on slots missed because the app was busy,
  which always run. Turn it on if a time that passed while the app was shut down should
  still fire once when the app next opens, catching up to the correct state.
- Waking from sleep is treated like a restart: slots that passed while the machine was
  asleep are not fired on resume (unless catch-up is on).

The app must be **running** for schedules to fire (it's a foreground app, not a
Windows service). Leave it open, or add a shortcut to `shell:startup` to launch it at
login.

---

## Settings

- **Default browser** — Edge or Chrome (used for new accounts).
- **Run browser hidden (headless)** — **on by default**; the browser runs invisibly.
  Turn it off to watch the automation in a real window (handy for debugging).
- **Quit browser after each action** — on by default; the session still persists on disk.
- **Catch up a missed schedule** — **off by default**; see above.
- **Schedule poll (seconds)** — how often the scheduler checks (min 5).
- **Action timeout (seconds)** — overall budget for one run before it gives up.
- **Browser window** — size and screen position (only visible when headless is off).

---

## Where your data lives

Everything is under `%LocalAppData%\AutoRokScheduler\`:

- `config.json` — accounts, schedules, and settings. Passwords are DPAPI-encrypted
  (Base64) and only decryptable by **your** Windows user on **this** machine. The login
  username is stored in plain text (it isn't a secret).
- `BrowserProfiles\<key>\` — the isolated Edge/Chrome user-data-dirs (cached sessions).

Because DPAPI blobs are machine/user-bound, copying `config.json` to another PC or user
will invalidate the stored passwords (you'd just re-enter them). `config.json` is never
committed to source control.

---

## If the site changes (adjusting selectors)

All URLs and element selectors are centralized in
**`AutoRokScheduler/Models/SiteConfig.cs`** — no automation logic is hard-coded to the
markup. If auto-rok.pro changes its page, edit the relevant field there, bump
`SiteConfig.AutoRokRevision` (so existing installs pick the change up) and rebuild.
Key fields (a blank value means "this site has no such thing" and skips that step):

| Field | Purpose |
|-------|---------|
| `AppControlUrl` | The page the controls live on (`/tabs`) |
| `EmailCss` / `PasswordCss` | Sign-in inputs (username / password) |
| `LoginTriggerXPath` / `SignInSubmitXPath` | Open/submit the sign-in form |
| `SignInErrorCss` | Where the site says why a sign-in was refused |
| `AccountRowsXPath` | One entry per game tab (the tab header, or each tab card) |
| `StartButtonXPath` / `StopButtonXPath` | The control that starts / stops — on auto-rok.pro, the Auto switch when off / on |
| `RunningText` / `StoppedText` | Status words (blank: read the state from the control) |
| `NoticeCss` | Toast messages, logged and quoted when an action is refused |

`SiteConfig` is also persisted into `config.json`, so once the app has run you can tweak
selectors there too. The stored copy is replaced whenever the app ships a newer revision.

---

## Troubleshooting

- **"Sign-in failed: Wrong username or password."** — check the username/password on
  the account. Accounts made for the old auto-rok.com need the new site's login.
- **"Start did not take effect … The site says: …"** — the site refused to turn the tab
  on (e.g. the tab has expired, or the game account needs logging in again); the
  message after "The site says" is the site's own reason.
- **First run is slow / driver error** — Selenium Manager is downloading `msedgedriver`;
  ensure the machine has internet the first time.
- **Nothing happens on schedule** — the app must be open; check the poll interval and
  that the entry is enabled and its day matches.
- **Want to see what it's doing?** — turn off headless in Settings to watch the browser,
  and read the **LOG** panel: every step (launch, sign-in, click, what the site said,
  status) is logged there.

---

## Project layout

```
AutoRokScheduler/
  Models/        ScheduleEntry, Profile, AppSettings, SiteConfig, AppState, Enums
  Services/      SeleniumBot (automation), BotRunner, ScheduleEvaluator,
                 Storage, AppPaths, CredentialProtector (DPAPI)
  ViewModels/    MainViewModel + Profile/Schedule/Log VMs (MVVM-lite)
  Views/         MainWindow + Profile/Schedule/Settings dialogs
  Converters/    value converters for the theme
  Themes/        DarkTheme.xaml (the control-room look)
  Assets/        app.ico (application icon)
Launch Auto-RoK Scheduler.cmd   ← double-click to run
```

## Notes on use

This tool automates **your own** auto-rok.pro account for convenience. Keep your
credentials to yourself and use it within auto-rok.pro's terms of service.
