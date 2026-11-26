using System.Collections.Concurrent;
using AutoRokScheduler.Models;
using AutoRokScheduler.Services;

namespace RokBotWorker;

/// <summary>
/// The service loop: heartbeat → turn due schedule slots into jobs → start queued jobs →
/// hourly housekeeping. Jobs run in parallel across bots (each has its own user-data-dir)
/// but never two at once for the same bot.
/// </summary>
public sealed class Worker(WorkerConfig cfg, Db db, SecretBox secrets, string version)
{
    /// <summary>A browser session can hang beyond Selenium's own timeouts; this frees the slot.</summary>
    private static readonly TimeSpan JobHardLimit = TimeSpan.FromMinutes(20);
    /// <summary>After a DB outage, catch up at most this far back rather than replaying a whole day.</summary>
    private static readonly TimeSpan MaxCatchUp = TimeSpan.FromHours(1);

    private readonly ConcurrentDictionary<uint, Task> _running = new();
    private readonly LivePoller _live = new(cfg, db);
    private DateTime _lastHousekeep = DateTime.MinValue;

    public async Task RunAsync(CancellationToken stop)
    {
        Log.Info($"RokBot worker {version} starting (poll {cfg.Worker.PollSeconds}s, max {cfg.Worker.MaxParallel} parallel, headless {cfg.Worker.Headless}).");

        // Recover from a crash before anything else; retry until the DB is reachable.
        while (!stop.IsCancellationRequested)
        {
            try
            {
                var (jobs, bots) = await db.RecoverAsync(stop);
                if (jobs + bots > 0) Log.Warn($"Recovered after restart: {jobs} interrupted job(s) failed, {bots} bot(s) reset.");
                break;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                Log.Error($"Database not reachable yet: {ex.Message}");
                await Delay(stop);
            }
        }

        // No catch-up of slots missed while the worker was down: the window starts now.
        var lastTick = DateTime.UtcNow;

        while (!stop.IsCancellationRequested)
        {
            var now = DateTime.UtcNow;
            try
            {
                await db.HeartbeatAsync(version, stop);

                var from = lastTick < now - MaxCatchUp ? now - MaxCatchUp : lastTick;
                await ScheduleAsync(from, now, stop);
                lastTick = now;   // only after a successful pass, so an outage doesn't drop slots

                if (cfg.Worker.StatsRefreshMinutes > 0)
                {
                    var n = await db.QueueStatsRefreshAsync(cfg.Worker.StatsRefreshMinutes, stop);
                    if (n > 0) Log.Info($"Queued {n} stats refresh(es).");
                }

                await DispatchAsync(stop);

                try { await _live.TickAsync(stop); }
                catch (Exception ex) when (ex is not OperationCanceledException) { Log.Warn($"Live poll skipped: {ex.Message}"); }

                if (now - _lastHousekeep > TimeSpan.FromHours(1))
                {
                    _lastHousekeep = now;
                    var n = await db.HousekeepAsync(stop);
                    if (n > 0) Log.Info($"Housekeeping removed {n} old row(s).");
                }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { break; }
            catch (Exception ex)
            {
                Log.Error($"Tick failed (will retry): {ex.GetType().Name}: {ex.Message}");
            }
            await Delay(stop);
        }

        Log.Info($"Stopping; waiting for {_running.Count} running job(s) to wind down...");
        try { await Task.WhenAll(_running.Values).WaitAsync(TimeSpan.FromSeconds(25)); }
        catch { /* jobs record their own outcome */ }
        Log.Info("Worker stopped.");
    }

    private Task Delay(CancellationToken stop) =>
        Task.Delay(TimeSpan.FromSeconds(cfg.Worker.PollSeconds), stop).ContinueWith(_ => { });

    // ------------------------------------------------------------- schedule

    private async Task ScheduleAsync(DateTime from, DateTime now, CancellationToken ct)
    {
        var span = TimeSpan.FromMinutes(cfg.Worker.JitterMinutes + 1);
        var entries = await db.EntriesAsync(from - span, now + span, ct);
        if (entries.Count == 0) return;

        var due = entries
            .SelectMany(e => Occurrences.Due(e, from, now, cfg.Worker.JitterMinutes))
            .GroupBy(o => o.Entry.BotId);

        await using var c = await db.OpenAsync(ct);
        foreach (var perBot in due)
        {
            // Record every slot, but queue only the newest: several slots due together for
            // one bot collapse to the latest intention.
            var fresh = new List<Occurrence>();
            foreach (var o in perBot.OrderBy(o => o.Effective))
                if (await db.MarkFiredAsync(c, o, ct)) fresh.Add(o);
            if (fresh.Count == 0) continue;

            var o2 = fresh[^1];
            var jobId = await db.QueueScheduleJobAsync(c, o2, ct);
            var jitter = o2.Effective - o2.Nominal;
            var note = jitter == TimeSpan.Zero ? "" : $" (stated {o2.Nominal:HH:mm} UTC, jitter {jitter.TotalSeconds:+0;-0}s)";
            Log.Info($"Bot {o2.Entry.BotId}: schedule fired {o2.Entry.Action} (entry {o2.Entry.EntryId}) → job {jobId}{note}.");
            await db.BotLogAsync(o2.Entry.BotId, jobId, "info", $"Schedule fired: {Db.Title(o2.Entry.Action)} at {o2.Effective:HH:mm:ss} UTC{note}.");
            if (fresh.Count > 1)
                await db.BotLogAsync(o2.Entry.BotId, jobId, "info", $"{fresh.Count - 1} earlier slot(s) due at the same time were folded into this one.");
        }
    }

    // ------------------------------------------------------------- dispatch

    private async Task DispatchAsync(CancellationToken stop)
    {
        foreach (var t in _running.Where(kv => kv.Value.IsCompleted).ToList())
            _running.TryRemove(t.Key, out _);

        if (_running.Count >= cfg.Worker.MaxParallel) return;

        var queued = await db.QueuedDueAsync(stop);
        foreach (var job in queued)
        {
            if (_running.Count >= cfg.Worker.MaxParallel) break;
            if (_running.ContainsKey(job.BotId)) continue;          // same bot: wait its turn
            if (!await db.ClaimAsync(job, stop)) continue;

            _running[job.BotId] = Task.Run(() => RunJobAsync(job, stop));
        }
    }

    private async Task RunJobAsync(Db.QueuedJob job, CancellationToken stop)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(stop);
        cts.CancelAfter(JobHardLimit);
        var label = $"bot {job.BotId} '{job.BotName}' job {job.Id}";
        Log.Info($"{label}: {job.Action} ({job.Source}) starting.");
        await db.BotLogAsync(job.BotId, job.Id, "info", $"{Db.Title(job.Action)} started ({job.Source}).");

        try
        {
            var password = DecryptOrThrow(job);
            var profile = new Profile
            {
                Name = $"bot-{job.BotId}",
                Service = job.Service == "rokbots" ? BotServiceKind.RokBots : BotServiceKind.AutoRok,
                Login = job.Login,
                Language = job.Language,
                Browser = BrowserKind.Edge,
                BrowserProfileKey = $"bot-{job.BotId}",
            };
            var site = profile.Service == BotServiceKind.RokBots ? SiteConfig.ForRokBots() : SiteConfig.ForAutoRok();
            if (profile.Service == BotServiceKind.RokBots && string.IsNullOrWhiteSpace(profile.Language))
                profile.Language = site.Languages.FirstOrDefault() ?? "";
            var settings = new AppSettings
            {
                Headless = cfg.Worker.Headless,
                ActionTimeoutSeconds = cfg.Worker.ActionTimeoutSeconds,
            };

            // SeleniumBot is synchronous and logs as it goes; each line goes to the bot's log.
            void BotLine(string line)
            {
                Log.Info($"[{label}] {line}");
                db.BotLogAsync(job.BotId, job.Id, "info", line).GetAwaiter().GetResult();
            }

            var (state, stats, cookie, agent) = await Task.Run(() =>
            {
                using var bot = new SeleniumBot(site, settings, BotLine, _ => password);
                var s = job.Action switch
                {
                    "start" => bot.RunAction(profile, BotAction.Start, cts.Token),
                    "stop" => bot.RunAction(profile, BotAction.Stop, cts.Token),
                    _ => bot.ReadStatusOnly(profile, cts.Token),
                };
                return (s, bot.Stats, bot.SessionCookieHeader, bot.SessionUserAgent);
            }, CancellationToken.None);

            if (profile.Service == BotServiceKind.AutoRok)
                _live.Remember(job.BotId, cookie, agent, site.BaseUrl, stats);

            if (stats != null)
            {
                try { await db.SaveStatsAsync(job.BotId, stats); }
                catch (Exception ex) { Log.Warn($"{label}: could not save stats: {ex.Message}"); }
            }

            var result = state switch
            {
                RunState.Running => "running",
                RunState.Stopped => "stopped",
                _ => "unknown",
            };
            var message = job.Action == "status"
                ? $"Status: {state}"
                : $"{Db.Title(job.Action)} → {state}";
            await db.FinishAsync(job, result, message);
            await db.BotLogAsync(job.BotId, job.Id, "success", message + ".");
            Log.Info($"{label}: {message}.");
        }
        catch (Exception ex)
        {
            var message = ex is OperationCanceledException
                ? (stop.IsCancellationRequested ? "Cancelled: the worker was stopped." : $"Cancelled: still running after {JobHardLimit.TotalMinutes:0} minutes.")
                : Unwrap(ex);
            try
            {
                await db.FailAsync(job, message);
                await db.BotLogAsync(job.BotId, job.Id, "error", $"{Db.Title(job.Action)} FAILED — {message}");
            }
            catch (Exception dbEx) { Log.Error($"{label}: could not record failure: {dbEx.Message}"); }
            Log.Error($"{label}: FAILED — {message}");
        }
    }

    private string DecryptOrThrow(Db.QueuedJob job)
    {
        try
        {
            var p = secrets.Decrypt(job.PasswordEnc);
            if (p.Length == 0) throw new InvalidOperationException("empty");
            return p;
        }
        catch (Exception)
        {
            throw new InvalidOperationException(
                "Could not decrypt this bot's stored password (was secret_key changed?). Re-enter the password on the bot.");
        }
    }

    private static string Unwrap(Exception ex)
    {
        while (ex is AggregateException { InnerException: not null } || ex.InnerException != null && ex.Message.Contains("target of an invocation"))
            ex = ex.InnerException!;
        return ex.Message;
    }
}
