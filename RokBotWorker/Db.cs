using MySqlConnector;

namespace RokBotWorker;

/// <summary>
/// All SQL the worker runs. Every connection is put on UTC ('+00:00') before use, and
/// times are written with UTC_TIMESTAMP() or explicit UTC values — the server's own
/// zone never matters.
/// </summary>
public sealed class Db(string connectionString)
{
    public async Task<MySqlConnection> OpenAsync(CancellationToken ct = default)
    {
        var c = new MySqlConnection(connectionString);
        await c.OpenAsync(ct);
        await using var cmd = new MySqlCommand("SET time_zone='+00:00'", c);
        await cmd.ExecuteNonQueryAsync(ct);
        return c;
    }

    private async Task<int> ExecAsync(string sql, Action<MySqlParameterCollection>? bind = null, CancellationToken ct = default)
    {
        await using var c = await OpenAsync(ct);
        await using var cmd = new MySqlCommand(sql, c);
        bind?.Invoke(cmd.Parameters);
        return await cmd.ExecuteNonQueryAsync(ct);
    }

    // ------------------------------------------------------------------ meta

    public Task HeartbeatAsync(string version, CancellationToken ct) => ExecAsync(
        "INSERT INTO meta(k,v) VALUES('worker_heartbeat', DATE_FORMAT(UTC_TIMESTAMP(),'%Y-%m-%d %H:%i:%s')),('worker_version', @v) " +
        "ON DUPLICATE KEY UPDATE v=VALUES(v)", p => p.AddWithValue("@v", version), ct);

    // -------------------------------------------------------------- recovery

    /// <summary>Jobs a dead worker left 'running' can never finish; bots left 'working' are no longer.</summary>
    public async Task<(int jobs, int bots)> RecoverAsync(CancellationToken ct)
    {
        var jobs = await ExecAsync(
            "UPDATE jobs SET status='failed', message='worker restarted', finished_at=UTC_TIMESTAMP() WHERE status='running'", null, ct);
        var bots = await ExecAsync(
            "UPDATE bots SET state='unknown', state_message='worker restarted', state_at=UTC_TIMESTAMP() WHERE state='working'", null, ct);
        return (jobs, bots);
    }

    // ------------------------------------------------------------- schedule

    /// <summary>
    /// Every enabled entry, per bot that has the entry's schedule attached and schedules
    /// switched on (and belongs to an active user). 'once' entries are pre-filtered to the
    /// window, widened by the jitter span.
    /// </summary>
    public async Task<List<EntryForBot>> EntriesAsync(DateTime from, DateTime to, CancellationToken ct)
    {
        // Events are fetched a day wider than the window: a bot's Stop/Start can sit up to
        // 720 min before / 1440 min after the event itself (limits enforced by the site).
        const string sql = """
            SELECT e.id, bs.bot_id, e.action, e.kind, e.time_utc, e.days, e.run_at_utc,
                   GREATEST(e.created_at, e.updated_at, bs.attached_at) AS guard,
                   COALESCE(bs.stop_before, s.event_stop_before) AS ev_before,
                   COALESCE(bs.start_after, s.event_start_after) AS ev_after
            FROM bot_schedules bs
            JOIN bots b  ON b.id = bs.bot_id AND b.schedules_enabled = 1
            JOIN users u ON u.id = b.user_id AND u.active = 1
            JOIN schedules s ON s.id = bs.schedule_id
            JOIN schedule_entries e ON e.schedule_id = bs.schedule_id AND e.enabled = 1
            WHERE e.kind = 'weekly'
               OR (e.kind = 'once' AND e.action <> 'event' AND e.run_at_utc BETWEEN @from AND @to)
               OR (e.kind = 'once' AND e.action = 'event'
                   AND e.run_at_utc BETWEEN @from - INTERVAL 1 DAY AND @to + INTERVAL 1 DAY)
            """;
        await using var c = await OpenAsync(ct);
        await using var cmd = new MySqlCommand(sql, c);
        cmd.Parameters.AddWithValue("@from", from);
        cmd.Parameters.AddWithValue("@to", to);
        var list = new List<EntryForBot>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            var e = new EntryForBot(
                EntryId: r.GetUInt32(0),
                BotId: r.GetUInt32(1),
                Action: r.GetString(2),
                Kind: r.GetString(3),
                TimeUtc: r.IsDBNull(4) ? null : r.GetTimeSpan(4),
                Days: r.GetByte(5),
                RunAtUtc: r.IsDBNull(6) ? null : r.GetDateTime(6),
                Guard: r.GetDateTime(7));
            if (e.Action == "event") list.AddRange(Expand(e, r.GetInt32(8), r.GetInt32(9)));
            else list.Add(e);
        }
        return list;
    }

    /// <summary>
    /// A preset event as one bot follows it: a Stop <paramref name="before"/> minutes before
    /// and a Start <paramref name="after"/> minutes after the event. Both keep the event's
    /// entry id — the two moments differ, so the `fired` table still tells them apart.
    /// Same rule as event_pair() in RokBotWeb/src/schedule.php.
    /// </summary>
    public static IEnumerable<EntryForBot> Expand(EntryForBot ev, int before, int after)
    {
        if (ev.RunAtUtc is not { } at) yield break;
        yield return ev with { Action = "stop", RunAtUtc = at.AddMinutes(-before) };
        yield return ev with { Action = "start", RunAtUtc = at.AddMinutes(after) };
    }

    /// <summary>Records a slot as fired. False when it already was (another tick, a restart).</summary>
    public async Task<bool> MarkFiredAsync(MySqlConnection c, Occurrence o, CancellationToken ct)
    {
        await using var cmd = new MySqlCommand(
            "INSERT IGNORE INTO fired(entry_id, bot_id, occurrence_utc) VALUES(@e, @b, @o)", c);
        cmd.Parameters.AddWithValue("@e", o.Entry.EntryId);
        cmd.Parameters.AddWithValue("@b", o.Entry.BotId);
        cmd.Parameters.AddWithValue("@o", TruncateToSecond(o.Nominal));
        return await cmd.ExecuteNonQueryAsync(ct) == 1;
    }

    /// <summary>
    /// Queues a schedule job, superseding the bot's older queued start/stop jobs — the newest
    /// intention wins, exactly like the desktop queue collapsing stacked slots.
    /// </summary>
    public async Task<long> QueueScheduleJobAsync(MySqlConnection c, Occurrence o, CancellationToken ct)
    {
        await using var tx = await c.BeginTransactionAsync(ct);
        await using (var sup = new MySqlCommand(
            "UPDATE jobs SET status='superseded', message='superseded by newer job', finished_at=UTC_TIMESTAMP() " +
            "WHERE bot_id=@b AND status='queued' AND action IN ('start','stop')", c, tx))
        {
            sup.Parameters.AddWithValue("@b", o.Entry.BotId);
            await sup.ExecuteNonQueryAsync(ct);
        }
        long id;
        await using (var ins = new MySqlCommand(
            "INSERT INTO jobs(bot_id, action, source, entry_id, due_at, status, created_at) " +
            "VALUES(@b, @a, 'schedule', @e, @d, 'queued', UTC_TIMESTAMP())", c, tx))
        {
            ins.Parameters.AddWithValue("@b", o.Entry.BotId);
            ins.Parameters.AddWithValue("@a", o.Entry.Action);
            ins.Parameters.AddWithValue("@e", o.Entry.EntryId);
            ins.Parameters.AddWithValue("@d", TruncateToSecond(o.Effective));
            await ins.ExecuteNonQueryAsync(ct);
            id = ins.LastInsertedId;
        }
        await tx.CommitAsync(ct);
        return id;
    }

    // ------------------------------------------------------------- dispatch

    public sealed record QueuedJob(long Id, uint BotId, string Action, string Source,
                                   string BotName, string Service, string Login, string PasswordEnc, string Language);

    public async Task<List<QueuedJob>> QueuedDueAsync(CancellationToken ct)
    {
        const string sql = """
            SELECT j.id, j.bot_id, j.action, j.source, b.name, b.service, b.login, b.password_enc, b.language
            FROM jobs j JOIN bots b ON b.id = j.bot_id
            WHERE j.status = 'queued' AND j.due_at <= UTC_TIMESTAMP()
            ORDER BY j.id
            LIMIT 100
            """;
        await using var c = await OpenAsync(ct);
        await using var cmd = new MySqlCommand(sql, c);
        var list = new List<QueuedJob>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
            list.Add(new QueuedJob(r.GetInt64(0), r.GetUInt32(1), r.GetString(2), r.GetString(3),
                                   r.GetString(4), r.GetString(5), r.GetString(6), r.GetString(7), r.GetString(8)));
        return list;
    }

    /// <summary>Atomic claim: only one worker pass can move a job from queued to running.</summary>
    public async Task<bool> ClaimAsync(QueuedJob j, CancellationToken ct)
    {
        var claimed = await ExecAsync(
            "UPDATE jobs SET status='running', started_at=UTC_TIMESTAMP() WHERE id=@id AND status='queued'",
            p => p.AddWithValue("@id", j.Id), ct) == 1;
        if (claimed)
            await ExecAsync(
                "UPDATE bots SET state='working', state_message=@m, state_at=UTC_TIMESTAMP() WHERE id=@b",
                p => { p.AddWithValue("@b", j.BotId); p.AddWithValue("@m", Title(j.Action) + "…"); }, ct);
        return claimed;
    }

    public async Task FinishAsync(QueuedJob j, string resultState, string message)
    {
        await ExecAsync(
            "UPDATE jobs SET status='done', result_state=@s, message=@m, finished_at=UTC_TIMESTAMP() WHERE id=@id",
            p => { p.AddWithValue("@id", j.Id); p.AddWithValue("@s", resultState); p.AddWithValue("@m", Trunc(message, 500)); });
        await ExecAsync(
            "UPDATE bots SET state=@s, state_message=@m, state_at=UTC_TIMESTAMP() WHERE id=@b",
            p => { p.AddWithValue("@b", j.BotId); p.AddWithValue("@s", resultState); p.AddWithValue("@m", Trunc(message, 255)); });
    }

    public async Task FailAsync(QueuedJob j, string message)
    {
        await ExecAsync(
            "UPDATE jobs SET status='failed', message=@m, finished_at=UTC_TIMESTAMP() WHERE id=@id",
            p => { p.AddWithValue("@id", j.Id); p.AddWithValue("@m", Trunc(message, 500)); });
        await ExecAsync(
            "UPDATE bots SET state='error', state_message=@m, state_at=UTC_TIMESTAMP() WHERE id=@b",
            p => { p.AddWithValue("@b", j.BotId); p.AddWithValue("@m", Trunc(message, 255)); });
    }

    // ---------------------------------------------------------------- stats

    public Task SaveStatsAsync(uint botId, string json) => ExecAsync(
        "UPDATE bots SET stats_json=@j, stats_at=UTC_TIMESTAMP() WHERE id=@b",
        p => { p.AddWithValue("@b", botId); p.AddWithValue("@j", json); });

    /// <summary>
    /// Queues a read-only status check (source 'auto') for each auto-rok bot whose stats are
    /// older than <paramref name="minutes"/>, so cards stay current between schedule slots.
    /// Never for a bot in error (no hourly failed sign-ins on a wrong password), with
    /// schedules paused, of a disabled member, or with any job queued, running or recent.
    /// </summary>
    public Task<int> QueueStatsRefreshAsync(int minutes, CancellationToken ct) => ExecAsync("""
        INSERT INTO jobs (bot_id, action, source, due_at, status, created_at)
        SELECT b.id, 'status', 'auto', UTC_TIMESTAMP(), 'queued', UTC_TIMESTAMP()
        FROM bots b JOIN users u ON u.id = b.user_id AND u.active = 1
        WHERE b.service = 'autorok' AND b.state <> 'error' AND b.schedules_enabled = 1
          AND (b.stats_at IS NULL OR b.stats_at < UTC_TIMESTAMP() - INTERVAL @m MINUTE)
          AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.bot_id = b.id
                          AND (j.status IN ('queued','running') OR j.created_at > UTC_TIMESTAMP() - INTERVAL @m MINUTE))
        """, p => p.AddWithValue("@m", minutes), ct);

    // ----------------------------------------------------------------- live

    public Task SaveLiveAsync(uint botId, string json) => ExecAsync(
        "UPDATE bots SET live_json=@j, live_at=UTC_TIMESTAMP() WHERE id=@b",
        p => { p.AddWithValue("@b", botId); p.AddWithValue("@j", json); });

    /// <summary>auto-rok bots the portal showed someone in the last <paramref name="minutes"/>.</summary>
    public async Task<List<uint>> WatchedAutoRokBotsAsync(int minutes, CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        await using var cmd = new MySqlCommand("""
            SELECT b.id FROM bots b JOIN users u ON u.id = b.user_id AND u.active = 1
            WHERE b.service = 'autorok' AND b.viewed_at > UTC_TIMESTAMP() - INTERVAL @m MINUTE
            """, c);
        cmd.Parameters.AddWithValue("@m", minutes);
        var ids = new List<uint>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct)) ids.Add(r.GetUInt32(0));
        return ids;
    }

    /// <summary>
    /// Someone is watching a bot the poller has no session for: queue one read-only check to
    /// sign in — unless the bot is in error, or has any job queued, running or in the last
    /// 10 minutes. True when a job was queued.
    /// </summary>
    public async Task<bool> QueueLiveBootstrapAsync(uint botId, CancellationToken ct) => await ExecAsync("""
        INSERT INTO jobs (bot_id, action, source, due_at, status, created_at)
        SELECT b.id, 'status', 'auto', UTC_TIMESTAMP(), 'queued', UTC_TIMESTAMP()
        FROM bots b WHERE b.id = @b AND b.state <> 'error'
          AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.bot_id = b.id
                          AND (j.status IN ('queued','running') OR j.created_at > UTC_TIMESTAMP() - INTERVAL 10 MINUTE))
        """, p => p.AddWithValue("@b", botId), ct) == 1;

    // ------------------------------------------------------------------ log

    /// <summary>Never throws: a log row is not worth failing a job over.</summary>
    public async Task BotLogAsync(uint? botId, long? jobId, string level, string message)
    {
        try
        {
            await ExecAsync(
                "INSERT INTO bot_log(bot_id, job_id, ts, level, message) VALUES(@b, @j, UTC_TIMESTAMP(3), @l, @m)",
                p =>
                {
                    p.AddWithValue("@b", botId);
                    p.AddWithValue("@j", jobId);
                    p.AddWithValue("@l", level);
                    p.AddWithValue("@m", Trunc(message, 1000));
                });
        }
        catch (Exception ex) { Log.Warn($"bot_log write failed: {ex.Message}"); }
    }

    // ---------------------------------------------------------- housekeeping

    public async Task<int> HousekeepAsync(CancellationToken ct)
    {
        var n = 0;
        n += await ExecAsync("DELETE FROM bot_log WHERE ts < UTC_TIMESTAMP() - INTERVAL 60 DAY", null, ct);
        n += await ExecAsync("DELETE FROM fired WHERE occurrence_utc < UTC_TIMESTAMP() - INTERVAL 30 DAY", null, ct);
        n += await ExecAsync(
            "DELETE FROM jobs WHERE status NOT IN ('queued','running') AND COALESCE(finished_at, created_at) < UTC_TIMESTAMP() - INTERVAL 60 DAY",
            null, ct);
        n += await ExecAsync("DELETE FROM login_attempts WHERE ts < UTC_TIMESTAMP() - INTERVAL 7 DAY", null, ct);
        return n;
    }

    // ------------------------------------------------------------- helpers

    public static string Title(string action) => action.Length == 0 ? action : char.ToUpperInvariant(action[0]) + action[1..];
    private static string Trunc(string s, int max) => s.Length <= max ? s : s[..(max - 1)] + "…";
    private static DateTime TruncateToSecond(DateTime d) =>
        DateTime.SpecifyKind(new DateTime(d.Ticks - d.Ticks % TimeSpan.TicksPerSecond), DateTimeKind.Utc);
}
