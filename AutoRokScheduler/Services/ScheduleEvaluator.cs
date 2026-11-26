using System;
using System.Linq;
using AutoRokScheduler.Models;

namespace AutoRokScheduler.Services;

/// <summary>Pure logic deciding whether a schedule entry should fire now.</summary>
public static class ScheduleEvaluator
{
    /// <summary>How far either side of the stated time a Start may wander.</summary>
    public const int JitterWindowMinutes = 5;

    private const long WindowMs = JitterWindowMinutes * 60L * 1000L;

    /// <summary>
    /// The moment this entry actually runs on <paramref name="day"/>: the stated time plus the
    /// random offset drawn for that day. Stop entries, and any day the draw does not cover,
    /// return the stated time unchanged.
    /// </summary>
    public static DateTime EffectiveMoment(ScheduleEntry e, DateTime day)
    {
        var nominal = day.Date + e.TimeOfDay.ToTimeSpan();
        return e.Action == BotAction.Start && e.JitterDate.Date == day.Date
            ? nominal.AddMilliseconds(e.JitterMs)
            : nominal;
    }

    /// <summary>
    /// Draw today's random offset for a Start entry, once per day. Returns true if a new draw
    /// was made (the caller persists it). The offset has millisecond resolution across the full
    /// ±<see cref="JitterWindowMinutes"/> minutes, so the slot never lands on a round number.
    ///
    /// Two clamps keep the randomness from changing any scheduling semantics:
    /// the moment stays inside its own calendar day, or the once-per-day guard
    /// (<see cref="ScheduleEntry.LastFired"/>.Date) would let a slot fire twice or not at all;
    /// and it stays on the same side of <paramref name="now"/> as the stated time, so a
    /// negative offset can never fire an upcoming slot the instant it is armed, and a positive
    /// one can never revive a slot that was already missed while the app was closed.
    /// </summary>
    public static bool EnsureJitter(ScheduleEntry e, DateTime now, Random? rng = null)
    {
        if (e.Action != BotAction.Start) return false;
        if (e.JitterDate.Date == now.Date) return false;   // already drawn for today

        var nominal = now.Date + e.TimeOfDay.ToTimeSpan();
        var sinceNominal = (long)(now - nominal).TotalMilliseconds;

        var min = -WindowMs;
        var max = WindowMs;

        // Same side of "now" as the stated time.
        if (sinceNominal < 0) min = Math.Max(min, sinceNominal);
        else max = Math.Min(max, sinceNominal);

        // Inside the calendar day.
        min = Math.Max(min, (long)(now.Date - nominal).TotalMilliseconds);
        max = Math.Min(max, (long)(now.Date.AddDays(1).AddTicks(-1) - nominal).TotalMilliseconds);
        if (min > max) min = max;

        e.JitterMs = (int)(rng ?? Random.Shared).NextInt64(min, max + 1);
        e.JitterDate = now.Date;
        return true;
    }

    /// <summary>The drawn offset as text, e.g. "+2m 13.417s" or "-47.002s".</summary>
    public static string DescribeJitter(ScheduleEntry e)
    {
        var span = TimeSpan.FromMilliseconds(Math.Abs((double)e.JitterMs));
        var sign = e.JitterMs < 0 ? "-" : "+";
        return span.TotalMinutes >= 1
            ? $"{sign}{(int)span.TotalMinutes}m {span.Seconds}.{span.Milliseconds:000}s"
            : $"{sign}{span.Seconds}.{span.Milliseconds:000}s";
    }

    /// <param name="awakeSince">
    /// When the app last became (or resumed being) genuinely awake. A slot that came round
    /// while we were awake must run even if the runner was busy at the time; only a slot
    /// that passed while the app was closed depends on <paramref name="catchUp"/>.
    /// </param>
    public static bool IsDue(ScheduleEntry e, DateTime now, bool catchUp, DateTime awakeSince)
    {
        if (!e.Enabled) return false;

        // Weekday filter (empty = daily).
        if (e.Days is { Length: > 0 } && !e.Days.Contains(now.DayOfWeek))
            return false;

        // Only once per calendar day.
        if (e.LastFired.Date == now.Date)
            return false;

        // The randomised moment for today, not the stated minute (Start only; see EnsureJitter).
        var scheduled = EffectiveMoment(e, now);
        if (now < scheduled)
            return false;

        // The scheduled time is a hard trigger: if the app was awake when it came round the
        // entry is due however late the runner is (it gets queued and drained ASAP). There is
        // deliberately no expiry window here — that is what used to silently drop entries the
        // app was merely too busy to notice. catchUp only rescues slots missed while closed.
        return catchUp || scheduled >= awakeSince;
    }

    /// <summary>
    /// Arm an entry the user just added, edited or re-enabled so it fires on its NEXT
    /// occurrence and never on save. Editing a schedule is not a request to run now — only the
    /// Start/Stop buttons and a genuine slot are — so a time that has already passed today is
    /// stamped as accounted for, which is exactly what the once-per-day guard in
    /// <see cref="IsDue"/> tests. A time still ahead today is left open so it fires today.
    /// </summary>
    public static void ArmForNextOccurrence(ScheduleEntry e, DateTime now)
    {
        // The stated time, not the randomised one, decides this: the user edits the time they
        // can see, so whether the edit lands before or after it must not depend on a hidden
        // offset. Clearing the draw makes the next tick re-roll against the new settings.
        var scheduled = now.Date + e.TimeOfDay.ToTimeSpan();
        e.LastFired = now < scheduled ? default : now;
        e.JitterDate = default;
        e.JitterMs = 0;
    }

    /// <summary>
    /// When this entry will next run, or null if it is disabled. Mirrors <see cref="IsDue"/>'s
    /// rules (day filter, once per day, time of day) so the app can tell the user what an edit
    /// actually did. Looks a week ahead, which always covers a weekday filter.
    /// </summary>
    public static DateTime? NextOccurrence(ScheduleEntry e, DateTime now)
    {
        if (!e.Enabled) return null;

        for (var i = 0; i < 8; i++)
        {
            var day = now.Date.AddDays(i);
            if (e.Days is { Length: > 0 } && !e.Days.Contains(day.DayOfWeek)) continue;
            if (e.LastFired.Date == day.Date) continue;   // that day's slot is already accounted for

            // Today reports the randomised moment, since it has been drawn; later days have
            // not been drawn yet and report the stated time.
            var at = EffectiveMoment(e, day);
            if (at > now) return at;
        }
        return null;
    }
}
