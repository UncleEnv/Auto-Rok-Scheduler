# Overview and history

> Moved verbatim from the root CLAUDE.md (2026-11-26) so sessions only load it when the
> task needs it. What the project is, and how it got here. Run `node tools/check-docs.mjs` after editing.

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
