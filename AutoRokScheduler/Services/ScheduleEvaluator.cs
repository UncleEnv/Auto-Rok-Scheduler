using System;
using System.Linq;
using AutoRokScheduler.Models;

namespace AutoRokScheduler.Services;

/// <summary>Pure logic deciding whether a schedule entry should fire now.</summary>
public static class ScheduleEvaluator
{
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

        var scheduled = now.Date + e.TimeOfDay.ToTimeSpan();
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
        var scheduled = now.Date + e.TimeOfDay.ToTimeSpan();
        e.LastFired = now < scheduled ? default : now;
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

            var at = day + e.TimeOfDay.ToTimeSpan();
            if (at > now) return at;
        }
        return null;
    }
}
