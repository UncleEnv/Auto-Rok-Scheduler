<?php
declare(strict_types=1);

/*
 * Schedule maths. UTC is the stored truth; a member types times in whatever their view
 * shows (their browser's zone, or UTC after pressing the switch), and they are converted
 * here once, at save time.
 *
 * Weekly entries: time_utc + `days` bitmask over UTC weekdays (Mon=1 … Sun=64, 0 = daily).
 * Once entries:   run_at_utc.
 * The worker (RokBotWorker) fires them; this file only previews them, so it ignores the
 * worker's ±jitter on starts (the UI says so).
 */

const DAY_BITS = [1 => 1, 2 => 2, 3 => 4, 4 => 8, 5 => 16, 6 => 32, 7 => 64];   // ISO weekday → bit
const DAY_NAMES = [1 => 'Mon', 2 => 'Tue', 3 => 'Wed', 4 => 'Thu', 5 => 'Fri', 6 => 'Sat', 7 => 'Sun'];

function valid_tz(string $tz): DateTimeZone
{
    try { return new DateTimeZone($tz ?: 'UTC'); } catch (Throwable) { return new DateTimeZone('UTC'); }
}

/**
 * A weekly entry typed as local "HH:MM" on local weekdays → [time_utc, days_utc].
 * The weekday set shifts when the conversion crosses midnight (e.g. Mon 00:30 in
 * Amsterdam is Sun 23:30 UTC). Uses today's offset: UTC is leading, so after a DST
 * change the local clock time moves by an hour, never the UTC slot.
 */
function weekly_to_utc(string $hhmm, int $localDays, string $tz): array
{
    $zone = valid_tz($tz);
    $local = new DateTimeImmutable('today ' . $hhmm, $zone);
    $utc = $local->setTimezone(new DateTimeZone('UTC'));
    $shift = (int)$utc->format('N') - (int)$local->format('N');
    if ($shift > 1) $shift -= 7;
    if ($shift < -1) $shift += 7;
    $days = 0;
    if ($localDays === 0 || $localDays === 127) $days = 0;
    else foreach (DAY_BITS as $iso => $bit) {
        if ($localDays & $bit) {
            $n = (($iso - 1 + $shift) % 7 + 7) % 7 + 1;
            $days |= DAY_BITS[$n];
        }
    }
    return [$utc->format('H:i:00'), $days];
}

function once_to_utc(string $localDateTime, string $tz): ?string
{
    try {
        $d = new DateTimeImmutable($localDateTime, valid_tz($tz));
        return $d->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s');
    } catch (Throwable) { return null; }
}

/** Next occurrences of one entry after $from (UTC), nominal times, at most $limit. */
function entry_occurrences(array $e, DateTimeImmutable $from, DateTimeImmutable $until, int $limit = 20): array
{
    $out = [];
    if (!$e['enabled']) return $out;
    $utc = new DateTimeZone('UTC');
    if ($e['kind'] === 'once') {
        $at = new DateTimeImmutable($e['run_at_utc'], $utc);
        if ($at > $from && $at <= $until) $out[] = $at;
        return $out;
    }
    $day = $from->setTime(0, 0);
    while ($day <= $until && count($out) < $limit) {
        $bit = DAY_BITS[(int)$day->format('N')];
        if ((int)$e['days'] === 0 || ((int)$e['days'] & $bit)) {
            [$h, $m, $s] = array_map('intval', explode(':', $e['time_utc']));
            $at = $day->setTime($h, $m, $s);
            if ($at > $from && $at <= $until) $out[] = $at;
        }
        $day = $day->modify('+1 day');
    }
    return $out;
}

/**
 * An event entry, as one bot follows it: the Stop and the Start it turns into, given that
 * bot's minutes before / after the event. Same rule as RokBotWorker.Db.Expand.
 */
function event_pair(string $eventUtc, int $before, int $after): array
{
    $t = new DateTimeImmutable($eventUtc, new DateTimeZone('UTC'));
    return [
        ['action' => 'stop', 'at' => $t->modify("-{$before} minutes")],
        ['action' => 'start', 'at' => $t->modify("+{$after} minutes")],
    ];
}

/**
 * THE expansion of one schedule entry into the moments it switches a bot, in ($from, $until]:
 *  - an event  → its Stop and Start (event_pair, with that bot's minutes before / after);
 *  - weekly / once start|stop → its own action (entry_occurrences, at most $limit).
 * Disabled entries yield nothing. Nominal times: the worker's ±jitter on Starts is not
 * applied. Both the pages (bot_upcoming) and the API (schedule_actions → /api/v1) go through
 * here, so what the portal shows and what Warhorn reads can't drift apart; it must keep
 * agreeing with RokBotWorker (Db.Expand + Occurrences), which is what actually runs.
 *
 * Returns [['at' => DateTimeImmutable, 'action' => 'stop'|'start', 'event' => ?DateTimeImmutable], …]
 * in time order per entry.
 */
function entry_actions(array $e, int $before, int $after, DateTimeImmutable $from, DateTimeImmutable $until, int $limit = 20): array
{
    if (!$e['enabled']) return [];
    if ($e['action'] === 'event') {
        $event = new DateTimeImmutable($e['run_at_utc'], new DateTimeZone('UTC'));
        $out = [];
        foreach (event_pair($e['run_at_utc'], $before, $after) as $p) {
            if ($p['at'] > $from && $p['at'] <= $until) $out[] = ['at' => $p['at'], 'action' => $p['action'], 'event' => $event];
        }
        return $out;
    }
    return array_map(fn(DateTimeImmutable $at) => ['at' => $at, 'action' => $e['action'], 'event' => null],
                     entry_occurrences($e, $from, $until, $limit));
}

/**
 * Every Stop/Start one schedule's entries produce in ($from, $until], for one pair of
 * minutes around its events, plus the event windows [stop, start] that overlap the range
 * (a window already open at $from is included). Used by the API; the expansion itself is
 * entry_actions(). Actions are sorted by time; at the same moment a Start is listed before
 * a Stop, so applying them in order leaves the bot stopped when one event's window ends
 * exactly where the next one begins.
 *
 * Returns ['actions' => [['at', 'action', 'event', 'entry'], …], 'windows' => [['event', 'stop', 'start', 'entry'], …]]
 * with DateTimeImmutable times and the entry row under 'entry'.
 */
function schedule_actions(array $entries, int $before, int $after, DateTimeImmutable $from, DateTimeImmutable $until): array
{
    $actions = [];
    $windows = [];
    // A weekly entry fires at most once a day: one per day of the range, plus slack.
    $limit = (int)ceil(($until->getTimestamp() - $from->getTimestamp()) / 86400) + 3;
    foreach ($entries as $e) {
        foreach (entry_actions($e, $before, $after, $from, $until, $limit) as $a) $actions[] = $a + ['entry' => $e];
        if ($e['action'] === 'event' && $e['enabled']) {
            [$stop, $start] = event_pair($e['run_at_utc'], $before, $after);
            if ($start['at'] > $from && $stop['at'] <= $until) {
                $windows[] = ['event' => new DateTimeImmutable($e['run_at_utc'], new DateTimeZone('UTC')),
                              'stop' => $stop['at'], 'start' => $start['at'], 'entry' => $e];
            }
        }
    }
    usort($actions, fn($a, $b) => [$a['at'], $a['action'] === 'stop', (int)$a['entry']['id']]
                                  <=> [$b['at'], $b['action'] === 'stop', (int)$b['entry']['id']]);
    usort($windows, fn($a, $b) => [$a['event'], (int)$a['entry']['id']] <=> [$b['event'], (int)$b['entry']['id']]);
    return ['actions' => $actions, 'windows' => $windows];
}

/** Upcoming actions for a bot across everything it follows, soonest first. */
function bot_upcoming(int $botId, int $hours = 72, int $limit = 6): array
{
    $from = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    $until = $from->modify("+{$hours} hours");
    $entries = rows("SELECT e.*, s.name AS schedule_name, s.is_preset,
                            COALESCE(bs.stop_before, s.event_stop_before) AS ev_before,
                            COALESCE(bs.start_after, s.event_start_after) AS ev_after
                     FROM bot_schedules bs JOIN schedules s ON s.id = bs.schedule_id
                     JOIN schedule_entries e ON e.schedule_id = s.id
                     WHERE bs.bot_id = ? AND e.enabled = 1
                       AND (e.kind = 'weekly' OR e.run_at_utc > UTC_TIMESTAMP() - INTERVAL 1 DAY)", [$botId]);
    $all = [];
    foreach ($entries as $e) {
        $note = $e['action'] === 'event'
            ? 'Event ' . gmdate('d/m H:i', strtotime($e['run_at_utc'] . ' UTC')) . ' UTC'
            : $e['note'];
        foreach (entry_actions($e, (int)$e['ev_before'], (int)$e['ev_after'], $from, $until, $limit) as $a) {
            $all[] = ['at' => $a['at']->format('Y-m-d H:i:s'), 'action' => $a['action'], 'schedule' => $e['schedule_name'], 'note' => $note];
        }
    }
    usort($all, fn($a, $b) => strcmp($a['at'], $b['at']));
    return array_slice($all, 0, $limit);
}

/** 140 → "2 h 20 min", 45 → "45 min". */
function minutes_label(int $m): string
{
    $h = intdiv($m, 60);
    $r = $m % 60;
    return $h ? ($r ? "{$h} h {$r} min" : "{$h} h") : "{$r} min";
}

function days_label(int $days): string
{
    if ($days === 0 || $days === 127) return 'Every day';
    if ($days === 31) return 'Mon–Fri';
    if ($days === 96) return 'Sat–Sun';
    $names = [];
    foreach (DAY_BITS as $iso => $bit) if ($days & $bit) $names[] = DAY_NAMES[$iso];
    return implode(', ', $names);
}

// ---------------------------------------------------------------- kingdom presets

/**
 * Reads event times as published in kingdom schedules: one line per date,
 * "DD/MM HH:MM HH:MM [HH:MM]" (UTC; "-" or blanks for no time). Each time becomes an event
 * entry; every bot following the preset stops some minutes before it and starts some
 * minutes after it (the preset's defaults, or the bot's own numbers).
 * Dates have no year: the first line's month is taken from $startYear, and the year rolls
 * over when the month goes backwards (Dec → Jan).
 *
 * Returns [entries[], errors[]]; entries are ['action' => 'event', 'run_at_utc', 'note'].
 */
function build_event_entries(string $text, int $startYear): array
{
    $entries = [];
    $errors = [];
    $year = $startYear;
    $prevMonth = null;
    $utc = new DateTimeZone('UTC');
    foreach (preg_split('/\R/', $text) as $n => $line) {
        $line = trim(preg_replace('/[|,;\t]+/', ' ', $line));
        if ($line === '' || str_starts_with($line, '#')) continue;
        if (!preg_match('#^(\d{1,2})[/.-](\d{1,2})\s*(.*)$#', $line, $m)) {
            $errors[] = 'Line ' . ($n + 1) . ": can't read a DD/MM date in \"$line\"";
            continue;
        }
        [$d, $mo] = [(int)$m[1], (int)$m[2]];
        if ($prevMonth !== null && $mo < $prevMonth) $year++;
        $prevMonth = $mo;
        if (!checkdate($mo, $d, $year)) { $errors[] = 'Line ' . ($n + 1) . ": $d/$mo/$year is not a date"; continue; }
        preg_match_all('/\b(\d{1,2}):(\d{2})\b/', $m[3], $times, PREG_SET_ORDER);
        if (!$times) { $errors[] = 'Line ' . ($n + 1) . ': no HH:MM times'; continue; }
        foreach ($times as $tm) {
            $anchor = (new DateTimeImmutable(sprintf('%04d-%02d-%02d %02d:%02d:00', $year, $mo, $d, (int)$tm[1], (int)$tm[2]), $utc));
            $entries[] = ['action' => 'event', 'run_at_utc' => $anchor->format('Y-m-d H:i:s'), 'note' => null];
        }
    }
    usort($entries, fn($a, $b) => strcmp($a['run_at_utc'], $b['run_at_utc']));
    return [$entries, $errors];
}

/**
 * One-time conversion of a preset built before events existed: its "Event dd/mm HH:MM UTC"
 * stop/start pairs become event entries (the event = the stop + the minutes it was built
 * with, checked against the time in the note). Idempotent; returns how many events it made.
 */
function convert_pairs_to_events(int $scheduleId, int $builtStopBefore = 45): int
{
    $stops = rows("SELECT * FROM schedule_entries WHERE schedule_id = ? AND kind = 'once' AND action = 'stop' AND note LIKE 'Event %'", [$scheduleId]);
    if (!$stops) return 0;
    db()->beginTransaction();
    $made = 0;
    foreach ($stops as $s) {
        $event = gmdate('Y-m-d H:i:s', strtotime($s['run_at_utc'] . ' UTC') + $builtStopBefore * 60);
        if (!preg_match('/(\d{2}):(\d{2}) UTC$/', (string)$s['note'], $m) || substr($event, 11, 5) !== "{$m[1]}:{$m[2]}") {
            db()->rollBack();
            throw new RuntimeException("Preset $scheduleId: stop {$s['run_at_utc']} doesn't match its note '{$s['note']}' — not converted.");
        }
        q("INSERT INTO schedule_entries (schedule_id, action, kind, run_at_utc, enabled, created_at, updated_at)
           VALUES (?, 'event', 'once', ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())", [$scheduleId, $event, $s['enabled']]);
        $made++;
    }
    q("DELETE FROM schedule_entries WHERE schedule_id = ? AND kind = 'once' AND action IN ('stop','start') AND note LIKE 'Event %'", [$scheduleId]);
    db()->commit();
    return $made;
}

function insert_entries(int $scheduleId, array $entries): void
{
    $st = db()->prepare("INSERT INTO schedule_entries (schedule_id, action, kind, run_at_utc, note, enabled, created_at, updated_at)
                         VALUES (?, ?, 'once', ?, ?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())");
    foreach ($entries as $e) $st->execute([$scheduleId, $e['action'], $e['run_at_utc'], $e['note']]);
}
