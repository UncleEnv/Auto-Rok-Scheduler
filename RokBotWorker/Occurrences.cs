using System.Text;

namespace RokBotWorker;

/// <summary>One enabled entry as seen by one bot that has its schedule attached.</summary>
public sealed record EntryForBot(
    uint EntryId,
    uint BotId,
    string Action,        // "start" | "stop"
    string Kind,          // "weekly" | "once"
    TimeSpan? TimeUtc,    // weekly
    int Days,             // weekly bitmask Mon=1 .. Sun=64; 0 = every day
    DateTime? RunAtUtc,   // once
    DateTime Guard);      // max(entry created/updated, attached_at): nothing at or before this fires

/// <summary>A slot: its stated (nominal) moment, and when it actually runs (jitter applied).</summary>
public sealed record Occurrence(EntryForBot Entry, DateTime Nominal, DateTime Effective);

/// <summary>
/// Which schedule slots fall due in a polling window. Pure — no clock, no DB — so it can be
/// tested exactly. Semantics carried over from the desktop scheduler:
/// • A slot fires when its effective moment lies in (lastTick, now]. lastTick starts at
///   worker start, so slots missed while the worker was down are not caught up.
/// • Only Starts are jittered (±jitterMinutes, deterministic per entry/bot/date so every
///   poll agrees on the same moment); Stops run on the stated minute.
/// • Nothing at or before the guard fires: adding, editing or attaching a schedule never
///   triggers a slot that has already gone by. If jitter would pull a slot that is still
///   ahead back behind the guard, the slot runs at its stated time instead of being lost.
/// </summary>
public static class Occurrences
{
    public static IEnumerable<Occurrence> Due(EntryForBot e, DateTime lastTick, DateTime now, int jitterMinutes)
    {
        foreach (var nominal in Candidates(e, lastTick, now, jitterMinutes))
        {
            if (nominal <= e.Guard) continue;

            var effective = nominal + Jitter(e, nominal, jitterMinutes);
            if (effective <= e.Guard) effective = nominal;

            if (effective > lastTick && effective <= now)
                yield return new Occurrence(e, nominal, effective);
        }
    }

    /// <summary>Nominal moments that could be due in the window, given the jitter span.</summary>
    private static IEnumerable<DateTime> Candidates(EntryForBot e, DateTime lastTick, DateTime now, int jitterMinutes)
    {
        if (e.Kind == "once")
        {
            if (e.RunAtUtc is { } at) yield return Utc(at);
            yield break;
        }

        if (e.TimeUtc is not { } time) yield break;
        var span = TimeSpan.FromMinutes(Math.Max(0, jitterMinutes));
        // Every calendar day the window (widened by the jitter span) touches.
        for (var day = (lastTick - span).Date.AddDays(-1); day <= (now + span).Date; day = day.AddDays(1))
        {
            if (!RunsOn(e.Days, day.DayOfWeek)) continue;
            yield return Utc(day + time);
        }
    }

    public static bool RunsOn(int days, DayOfWeek dow)
    {
        if ((days & 0x7F) == 0) return true;                    // 0 = every day
        var bit = 1 << (((int)dow + 6) % 7);                     // Mon=bit0 .. Sun=bit6
        return (days & bit) != 0;
    }

    /// <summary>Start-only offset in ±jitterMinutes, millisecond resolution, stable across restarts.</summary>
    public static TimeSpan Jitter(EntryForBot e, DateTime nominal, int jitterMinutes)
    {
        if (e.Action != "start" || jitterMinutes <= 0) return TimeSpan.Zero;
        long spanMs = jitterMinutes * 60_000L;
        var h = Fnv1a64($"{e.EntryId}:{e.BotId}:{nominal:yyyy-MM-dd}");
        var ms = (long)(h % (ulong)(2 * spanMs + 1)) - spanMs;
        return TimeSpan.FromMilliseconds(ms);
    }

    public static ulong Fnv1a64(string s)
    {
        ulong h = 14695981039346656037UL;
        foreach (var b in Encoding.UTF8.GetBytes(s)) { h ^= b; h *= 1099511628211UL; }
        return h;
    }

    private static DateTime Utc(DateTime d) => DateTime.SpecifyKind(d, DateTimeKind.Utc);
}
