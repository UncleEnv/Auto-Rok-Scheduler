# The botting sites: auto-rok.pro and rokbots.org

> Moved verbatim from the root CLAUDE.md (2026-11-26) so sessions only load it when the
> task needs it. Read before changing selectors, StatsScript, LivePoller calls, or anything that talks to a site. Run `node tools/check-docs.mjs` after editing.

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

### auto-rok.pro's JSON API (used by the portal, Nov 2026)

Everything is `POST /api/call` with `{"m": "<Method>", "a": [args]}` and the header **`X-Rok: 1`**
(without it the site answers 403 "forbidden"); `X-Rok-Lang: en` gives English messages.
Reply `{"r": result}` or `{"e": "error"}`. `GET /api/me` lists the methods a login may call;
tab ids look like `"t141"`. What the portal reads (read-only, never `SwitchAuto` etc.):

- `Devices []` - the login's tabs: id, state, auto, char{name,tag}, gov, res.
- `TabStats [tab, charId|"", fromUnix, toUnix]` - resource points, plus `mail`:
  `active{seconds, of_seconds}`, `gathered[{res_type (5 = gems), amount, bonus, nodes}]`,
  `barb{kills, summary{crystal,...}}`, `rally{rallies, kills (= forts)}`, `gems[[unix, n]]`.
  The Stats tab's "24 hours" view is exactly `[now-86400, now]`.
- `TabOverview [tab]` - `marches[{show|phase, leader, ...}]`, `slots{used, limit}`, `rally`,
  `ap{cur, max, perHour, at}`, `marchesAgeMs`. The site's Overview polls this every 15 s.

Counting rules for the Troops bar (copied from the site): kind = `show || phase`; order
work(gather), rally, attack, out(on the way), home(returning), stand, reinforce, recover,
dead; +1 rally for your own rally unless its troop is a listed leading march. Gems arrive in
batches when marches report back, so 24 h numbers jump rather than climb.
How to discover more: the **site-recon** skill (DevTools capture + bundle search).
