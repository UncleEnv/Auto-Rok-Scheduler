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

/** Upcoming actions for a bot across everything it follows, soonest first. */
function bot_upcoming(int $botId, int $hours = 72, int $limit = 6): array
{
    $from = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    $until = $from->modify("+{$hours} hours");
    $entries = rows("SELECT e.*, s.name AS schedule_name, s.is_preset
                     FROM bot_schedules bs JOIN schedules s ON s.id = bs.schedule_id
                     JOIN schedule_entries e ON e.schedule_id = s.id
                     WHERE bs.bot_id = ? AND e.enabled = 1
                       AND (e.kind = 'weekly' OR e.run_at_utc > UTC_TIMESTAMP())", [$botId]);
    $all = [];
    foreach ($entries as $e) {
        foreach (entry_occurrences($e, $from, $until, $limit) as $at) {
            $all[] = ['at' => $at->format('Y-m-d H:i:s'), 'action' => $e['action'], 'schedule' => $e['schedule_name'], 'note' => $e['note']];
        }
    }
    usort($all, fn($a, $b) => strcmp($a['at'], $b['at']));
    return array_slice($all, 0, $limit);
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
 * Builds stop/start pairs from event anchor times, as published in kingdom schedules:
 * one line per date, "DD/MM HH:MM HH:MM [HH:MM]" (UTC; "-" or blanks for no time).
 * Each anchor T becomes a Stop at T − $stopBefore and a Start $restartAfter after that Stop.
 * Dates have no year: the first line's month is taken from $startYear, and the year rolls
 * over when the month goes backwards (Dec → Jan).
 *
 * Returns [entries[], errors[]]; entries are ['action','run_at_utc','note'].
 */
function build_event_entries(string $text, int $startYear, int $stopBefore, int $restartAfter): array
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
            $stop = $anchor->modify("-{$stopBefore} minutes");
            $start = $stop->modify("+{$restartAfter} minutes");
            $label = 'Event ' . $anchor->format('d/m H:i') . ' UTC';
            $entries[] = ['action' => 'stop', 'run_at_utc' => $stop->format('Y-m-d H:i:s'), 'note' => $label];
            $entries[] = ['action' => 'start', 'run_at_utc' => $start->format('Y-m-d H:i:s'), 'note' => $label];
        }
    }
    usort($entries, fn($a, $b) => strcmp($a['run_at_utc'], $b['run_at_utc']) ?: strcmp($a['action'], $b['action']));
    return [$entries, $errors];
}

function insert_entries(int $scheduleId, array $entries): void
{
    $st = db()->prepare("INSERT INTO schedule_entries (schedule_id, action, kind, run_at_utc, note, enabled, created_at, updated_at)
                         VALUES (?, ?, 'once', ?, ?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())");
    foreach ($entries as $e) $st->execute([$scheduleId, $e['action'], $e['run_at_utc'], $e['note']]);
}
