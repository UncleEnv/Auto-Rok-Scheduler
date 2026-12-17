<?php
declare(strict_types=1);

/*
 * Warhorn bot configs (schema v7, Phase A). Contract: ROK-BOT-dev docs/warhorn-v2-architecture.md section 7.
 *
 *  - warhorn_configs: the agent uploads its configs (`configs` message over the WebSocket, or `configs` in the HTTPS
 *    heartbeat); the portal edits them and pushes `apply_settings` { config, settings (FULL json), baseVersion }.
 *  - The upsert rules live twice and MUST agree: wh_config_decide() here and AgentRules.DecideConfig in RokBotHub.
 *  - Secrets: the agent masks them ("***" = set, "" = not set) before it uploads, so the portal only ever holds the mask.
 *    On apply_settings "***" keeps the stored secret, a new value replaces it, "" clears it. The page never gets the
 *    key field at all (wh_settings_public() strips it, only "a key is stored" is shown); a NEW key typed by the member
 *    travels in the command args only and is scrubbed from agent_commands once the command is finished
 *    (wh_scrub_apply_args). Account entries are stored without secret-looking keys (captcha_api_key etc.).
 *  - wh_settings_check() mirrors Warhorn's settingsform.js validate() + the bot's own validation (a first line of
 *    defence; the agent still answers 400 / 409 through its one validated write path).
 */

const WH_CFG_MAX = 32;                 // configs per message
const WH_CFG_SETTINGS_MAX = 200000;    // bytes of one settings json
const WH_CFG_ACCOUNT_MAX = 8192;
const WH_CFG_PENDING_SECONDS = 900;    // a queued/sent apply_settings protects the portal's pending edit this long
const WH_RESOURCES = ['food', 'wood', 'stone', 'gold', 'gold_ml'];
const WH_PRESET_COLORS = ['blue', 'red', 'yellow'];
const WH_MAX_MARCHES = 7;
const WH_MAX_CHARACTERS = 20;
/** rok_bot/city_manager.py TASK_NAMES / TASK_LABELS (the portal shows these even before a config lists them). */
const WH_CITY_TASKS = [
    'read_mail' => 'Read Mail', 'claim_daily_objectives' => 'Claim Daily Objectives', 'claim_gifts' => 'Claim Gifts',
    'claim_territory' => 'Claim Territory', 'donate_tech' => 'Donate Alliance Tech', 'alliance_help' => 'Alliance Help',
    'visit_shop' => 'Visit Alliance Shop', 'use_boosts' => 'Use Enhanced Gathering Boost',
    'collect_city_resources' => 'Collect City Resources', 'grant_title_duke' => 'Grant Title: Duke',
    'grant_title_architect' => 'Grant Title: Architect', 'grant_title_scientist' => 'Grant Title: Scientist',
    'grant_title_justice' => 'Grant Title: Justice', 'read_events' => 'Read Events',
    'open_legendary_chest' => 'Open Legendary Chest', 'material_production' => 'Material Production (Blacksmith)',
    'claim_vip' => 'Claim VIP Daily Rewards',
];
/** rok_bot/config.py MARCH_OVERRIDE_KEYS: what a character's own march setup may carry. */
const WH_OVERRIDE_KEYS = ['num_marches', 'resend_delay_min', 'resend_delay_max', 'march_select_mode', 'march_slots',
                          'gem_take_disputed', 'gem_max_distance_km', 'gem_stay_in_zone', 'gem_known_first'];

// ================================================================ uploads (agent -> portal)

/** Task / feature names are used as ids and keys in the browser: lowercase letters, digits, underscore only. */
const WH_KEY_RE = '/^[a-z0-9_]{1,40}$/';
/** Settings objects that must stay objects when empty ({} must not become []). */
const WH_OBJ_PATHS = ['features', 'city_management.tasks'];

/** Drops city task / feature keys that are not plain names (they would end up in ids and attributes). */
function wh_clean_keys(array $s): array
{
    $ok = fn($k) => preg_match(WH_KEY_RE, (string)$k) === 1;
    if (is_array($s['features'] ?? null)) $s['features'] = array_filter($s['features'], $ok, ARRAY_FILTER_USE_KEY);
    if (is_array($s['city_management']['tasks'] ?? null)) $s['city_management']['tasks'] = array_filter($s['city_management']['tasks'], $ok, ARRAY_FILTER_USE_KEY);
    return $s;
}

/**
 * json_decode that remembers WHERE empty objects were ({} would become [] in an assoc array and break the agent's deep merge).
 * Returns [array, paths]; paths are dotted keys (list items as [i]). wh_settings_encode() puts them back.
 */
function wh_json_decode_keep(string $json, int $depth = 32): array
{
    $paths = [];
    $conv = function (mixed $v, string $p) use (&$conv, &$paths) {
        if ($v instanceof stdClass) {
            $a = (array)$v;
            if (!$a) { $paths[$p] = true; return []; }
            $out = [];
            foreach ($a as $k => $x) $out[$k] = $conv($x, $p === '' ? (string)$k : $p . '.' . $k);
            return $out;
        }
        if (is_array($v)) { $out = []; foreach ($v as $i => $x) $out[$i] = $conv($x, $p . '[' . $i . ']'); return $out; }
        return $v;
    };
    $o = json_decode($json, false, $depth);
    if ($o === null && trim($json) !== 'null') return [null, []];
    $a = $conv($o, '');
    return [$a, $paths];
}

/** Puts empty objects back (recorded paths + the schema's known object keys) and encodes. */
function wh_settings_encode(array $a, array $paths = []): string|false
{
    $fix = function (array $v, string $p) use (&$fix, $paths) {
        foreach ($v as $k => $x) {
            $q = array_is_list($v) ? $p . '[' . $k . ']' : ($p === '' ? (string)$k : $p . '.' . $k);
            if (!is_array($x)) continue;
            if (!$x && (isset($paths[$q]) || in_array($q, WH_OBJ_PATHS, true))) $v[$k] = new stdClass();
            elseif ($x) $v[$k] = $fix($x, $q);
        }
        return $v;
    };
    return json_encode($fix($a, ''), AGENT_JSON_FLAGS);
}

/** Canonical form for comparing two settings documents (sorted keys, integral floats as ints, {} = []). */
function wh_canon_val(mixed $v): mixed
{
    if ($v instanceof stdClass) $v = (array)$v;
    if (is_array($v)) {
        if (!$v) return new stdClass();
        $v = array_map('wh_canon_val', $v);
        if (!array_is_list($v)) ksort($v, SORT_STRING);
        return $v;
    }
    if (is_float($v) && floor($v) == $v && abs($v) < 1e15) return (int)$v;
    return $v;
}
function wh_canon(string $json): string
{
    [$a] = wh_json_decode_keep($json);
    return (string)json_encode(wh_canon_val($a), AGENT_JSON_FLAGS);
}

/** The account entry as it is stored: no password / token / secret keys; a captcha / api key keeps only its mask ("***" set, "" not set). */
function wh_clean_account(array $acc): array
{
    $out = [];
    foreach ($acc as $k => $v) {
        if (!is_string($k) || preg_match('/pass|secret|token/i', $k)) continue;
        if (preg_match('/api_?key|captcha/i', $k)) { $out[$k] = ((string)(is_scalar($v) ? $v : '')) === '' ? '' : '***'; continue; }
        $out[$k] = $v;
    }
    return $out;
}

/** One uploaded config -> the cleaned row, or null when it is unusable. */
function wh_config_clean(mixed $c): ?array
{
    if (!is_array($c) || array_is_list($c) && $c) return null;
    $name = agent_str($c['name'] ?? null, 80);
    if ($name === null || !is_array($c['settings'] ?? null) || ($c['settings'] && array_is_list($c['settings']))) return null;
    $settings = wh_settings_encode(wh_clean_keys($c['settings']));
    if ($settings === false || strlen($settings) > WH_CFG_SETTINGS_MAX) return null;
    $account = is_array($c['account'] ?? null) && !array_is_list($c['account']) ? wh_clean_account($c['account']) : [];
    $accountJson = json_encode($account ?: new stdClass(), AGENT_JSON_FLAGS);
    if ($accountJson === false || strlen($accountJson) > WH_CFG_ACCOUNT_MAX) $accountJson = '{}';
    $hash = is_string($c['hash'] ?? null) ? strtolower(trim($c['hash'])) : '';
    if (!preg_match('/^[0-9a-f]{64}$/', $hash)) $hash = hash('sha256', $settings);
    $row = [
        'name' => $name,
        'game_account' => agent_str($c['gameAccount'] ?? null, 40),
        'account_json' => $accountJson,
        'settings_json' => $settings,
        'version' => agent_int($c['version'] ?? null, 0, 4294967295) ?? 1,
        'hash' => $hash,
    ];
    // Warhorn's loadout scan and character detection ride along (exact JSON of its GET .../presets and .../characters/detected; null = none).
    foreach (['presets' => 'presets_json', 'detectedCharacters' => 'detected_json'] as $k => $col) {
        if (!array_key_exists($k, $c)) continue;
        $j = is_array($c[$k]) ? json_encode($c[$k], AGENT_JSON_FLAGS) : null;
        $row[$col] = ($j !== false && $j !== null && strlen($j) <= WH_CFG_SETTINGS_MAX) ? $j : null;
    }
    return $row;
}

/**
 * What an uploaded config does to the stored one (AgentRules.DecideConfig mirrors this):
 *  insert    nothing stored yet
 *  overwrite the agent's version replaces ours (newer version or different settings)
 *  conflict  the portal has an edit the agent has not applied yet (apply_settings queued/sent): keep ours, show theirs
 *  noop      same version / settings, nothing to do
 * $existing = null | {version, hash, source, pending, same}; `same` = the canonical settings are equal (the agent's hash cannot be
 * recomputed here because the serialisations differ, so a portal edit is confirmed by canonical equality instead).
 */
function wh_config_decide(?array $existing, array $in): string
{
    if ($existing === null) return 'insert';
    $same = $existing['source'] === 'portal' ? !empty($existing['same']) : (string)$existing['hash'] === (string)$in['hash'];
    $newer = (int)$in['version'] > (int)$existing['version'];
    if ($existing['source'] === 'portal' && !empty($existing['pending'])) return $same ? 'overwrite' : 'conflict';
    return (!$same || $newer) ? 'overwrite' : 'noop';
}

/** Is an apply_settings for this config on its way (queued / sent, not older than the pending window)? */
function wh_config_pending(int $agentId, string $name): bool
{
    return (int)val("SELECT COUNT(*) FROM agent_commands WHERE agent_id = ? AND cmd = 'apply_settings' AND state IN ('queued','sent')
                     AND created_at > UTC_TIMESTAMP() - INTERVAL " . WH_CFG_PENDING_SECONDS . " SECOND
                     AND JSON_UNQUOTE(JSON_EXTRACT(args_json, '$.config')) = ?", [$agentId, $name]) > 0;
}

/** Stores the configs of an agent message (heartbeat fallback; the hub does the same over the WebSocket). */
function wh_configs_apply(int $agentId, array $configs): void
{
    foreach (array_slice($configs, 0, WH_CFG_MAX) as $raw) {
        try {
            $c = wh_config_clean($raw);
            if ($c === null) continue;
            for ($attempt = 0; $attempt < 2; $attempt++) {   // the WebSocket and the HTTPS fallback can insert the same config at once
                try { wh_config_write($agentId, $c); break; }
                catch (PDOException $e) { if ($attempt === 1 || ($e->errorInfo[1] ?? 0) !== 1062) throw $e; }
            }
        } catch (Throwable $e) {
            error_log('[rokbot configs] ' . $e->getMessage());   // one bad config never blocks the others
        }
    }
}

function wh_config_write(int $agentId, array $c): void
{
    $ex = row('SELECT id, version, hash, source, settings_json FROM warhorn_configs WHERE agent_id = ? AND name = ?', [$agentId, $c['name']]);
    if ($ex) {
        $ex['pending'] = $ex['source'] === 'portal' && wh_config_pending($agentId, $c['name']);
        $ex['same'] = $ex['source'] === 'portal' && wh_canon((string)$ex['settings_json']) === wh_canon($c['settings_json']);
    }
    $action = wh_config_decide($ex, $c);
    switch ($action) {
        case 'insert':
            q("INSERT INTO warhorn_configs (agent_id, name, game_account, account_json, settings_json, version, hash, updated_at, updated_by, source)
               VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), NULL, 'agent')",
              [$agentId, $c['name'], $c['game_account'], $c['account_json'], $c['settings_json'], $c['version'], $c['hash']]);
            $id = (int)db()->lastInsertId();
            break;
        case 'overwrite':
            q("UPDATE warhorn_configs SET game_account = ?, account_json = ?, settings_json = ?, version = ?, hash = ?, updated_at = UTC_TIMESTAMP(),
                      updated_by = NULL, source = 'agent', conflict_json = NULL, base_json = NULL WHERE id = ?",
              [$c['game_account'], $c['account_json'], $c['settings_json'], $c['version'], $c['hash'], $ex['id']]);
            $id = (int)$ex['id'];
            break;
        case 'conflict':
            q('UPDATE warhorn_configs SET conflict_json = ? WHERE id = ?', [json_encode($c, AGENT_JSON_FLAGS), $ex['id']]);
            $id = (int)$ex['id'];
            break;
        default:
            $id = (int)$ex['id'];
    }
    // loadouts / detected characters are not edits: they update whatever the decision was
    foreach (['presets_json', 'detected_json'] as $col) if (array_key_exists($col, $c)) q("UPDATE warhorn_configs SET $col = ? WHERE id = ?", [$c[$col], $id]);
}

// ================================================================ reading

function wh_config_row(int $agentId, string $name): ?array
{
    return row('SELECT * FROM warhorn_configs WHERE agent_id = ? AND name = ?', [$agentId, $name]);
}

/** The settings as a browser may see them: no 2Captcha key field (+ whether one is stored: "***" / any non-empty value). */
function wh_settings_public(array $s): array
{
    $has = is_array($s['captcha'] ?? null) && (string)($s['captcha']['api_key'] ?? '') !== '';
    if (is_array($s['captcha'] ?? null)) unset($s['captcha']['api_key']);
    return [$s, $has];
}

/** A finished apply_settings must not keep its settings / a typed 2Captcha key: args shrink to {config, baseVersion}. Every path that ends a command calls this. */
function wh_scrub_apply_args(int $agentId = 0): void
{
    q("UPDATE agent_commands SET args_json = JSON_OBJECT('config', JSON_UNQUOTE(JSON_EXTRACT(args_json, '$.config')), 'baseVersion', JSON_EXTRACT(args_json, '$.baseVersion'))
       WHERE cmd = 'apply_settings' AND state IN ('done','failed','expired') AND JSON_EXTRACT(args_json, '$.settings') IS NOT NULL" . ($agentId ? ' AND agent_id = ' . (int)$agentId : ''));
}
/** Latest apply_settings of a config (its command row), or null. */
function wh_last_apply(int $agentId, string $emu, string $name): ?array
{
    $r = row("SELECT id, state, result_json, created_at, done_at FROM agent_commands WHERE agent_id = ? AND emu_key = ? AND cmd = 'apply_settings'
              AND JSON_UNQUOTE(JSON_EXTRACT(args_json, '$.config')) = ? ORDER BY id DESC LIMIT 1", [$agentId, $emu, $name]);
    if ($r) wh_scrub_apply_args($agentId);
    return $r;
}

/** result_json -> {ok, message, applied, changed, live, pendingRestart, version, status} (message may itself carry the JSON). */
function wh_apply_result(?string $resultJson): array
{
    $r = json_decode((string)$resultJson, true);
    $r = is_array($r) ? $r : [];
    $out = ['ok' => !empty($r['ok']), 'message' => is_string($r['message'] ?? null) ? $r['message'] : null];
    $data = is_array($r['data'] ?? null) ? $r['data'] : [];
    if ($out['message'] !== null && str_starts_with(ltrim($out['message']), '{')) {   // an agent that packs the result json into the message
        $m = json_decode($out['message'], true);
        if (is_array($m)) { $data += $m; if (is_string($m['message'] ?? null)) $out['message'] = $m['message']; elseif (isset($m['applied'])) $out['message'] = null; }
    }
    foreach (['applied', 'changed', 'live', 'pendingRestart', 'version', 'status'] as $k) if (isset($data[$k])) $out[$k] = $data[$k];
    return $out;
}

/**
 * Settles a portal edit once the agent answered: done -> the edit is the agent's now (source 'agent', version from the
 * result when it carries one); failed / expired stays pending ("Not applied", with Retry / Discard on the page).
 * Called by the page and the status poll, so no extra timer is needed.
 */
function wh_config_reconcile(array $cfg, ?array $apply): array
{
    if ($cfg['source'] !== 'portal' || !$apply) return $cfg;
    if ($apply['state'] === 'done') {
        $res = wh_apply_result($apply['result_json']);
        if (!empty($res['ok'])) {
            $ver = isset($res['version']) ? agent_int($res['version'], 0, 4294967295) : null;
            q("UPDATE warhorn_configs SET source = 'agent', base_json = NULL, conflict_json = NULL, version = COALESCE(?, version) WHERE id = ? AND source = 'portal'", [$ver, $cfg['id']]);
            $cfg = row('SELECT * FROM warhorn_configs WHERE id = ?', [$cfg['id']]) ?: $cfg;
        }
    }
    return $cfg;
}

// ================================================================ validation (settingsform.js validate() + the bot's rules)

function wh_num(mixed $v): ?float { return is_int($v) || is_float($v) || (is_string($v) && is_numeric($v)) ? (float)$v : null; }

/** One march setup (the account's or a character's own): marches, resend delay, mode, slots, gem options. */
function wh_check_march_setup(array &$s, string $who, array &$errs, bool $own): void
{
    $p = $who === '' ? '' : $who . ': ';
    if (array_key_exists('num_marches', $s) || !$own) {
        $n = wh_num($s['num_marches'] ?? null);
        if ($n === null || $n < 1 || $n > WH_MAX_MARCHES) { $errs[] = $p . 'Number of marches must be 1-' . WH_MAX_MARCHES; $n = null; }
        else $s['num_marches'] = (int)$n;
    }
    foreach (['resend_delay_min', 'resend_delay_max'] as $k) {
        if (!array_key_exists($k, $s) && $own) continue;
        $v = wh_num($s[$k] ?? null);
        if ($v === null || $v < 0) $errs[] = $p . ($own ? 'own resend delay' : 'Resend delay') . ' cannot be negative or empty';
    }
    if (wh_num($s['resend_delay_min'] ?? null) !== null && wh_num($s['resend_delay_max'] ?? null) !== null && (float)$s['resend_delay_min'] > (float)$s['resend_delay_max']) {
        $errs[] = $p . ($own ? 'own resend min is above max' : 'Resend min is above max');
    }
    if (isset($s['march_select_mode']) && !in_array($s['march_select_mode'], ['preset', 'auto'], true)) $errs[] = $p . 'March selection must be preset or auto';
    if (isset($s['march_slots'])) {
        if (!is_array($s['march_slots']) || ($s['march_slots'] && !array_is_list($s['march_slots']))) { $errs[] = $p . 'march_slots must be a list'; }
        else {
            $auto = ($s['march_select_mode'] ?? 'preset') === 'auto';
            $n = (int)($s['num_marches'] ?? count($s['march_slots']));
            foreach ($s['march_slots'] as $i => &$m) {
                if (!is_array($m)) { $errs[] = $p . 'march ' . ($i + 1) . ' is not an object'; continue; }
                if (isset($m['resource_type']) && !in_array($m['resource_type'], [...WH_RESOURCES, 'gems'], true)) $errs[] = $p . 'march ' . ($i + 1) . ': unknown resource';
                if (isset($m['preset_color']) && !in_array($m['preset_color'], WH_PRESET_COLORS, true)) $errs[] = $p . 'march ' . ($i + 1) . ': loadout colour must be blue, red or yellow';
                if (isset($m['preset_number'])) {
                    $pn = wh_num($m['preset_number']);
                    if ($pn === null || $pn < 1 || $pn > 99) { if (!$auto && $i < $n) $errs[] = $p . 'preset numbers start at 1'; } else $m['preset_number'] = (int)$pn;
                }
                if (isset($m['enabled'])) $m['enabled'] = (bool)$m['enabled'];
            }
            unset($m);
            if ($own && !array_filter(array_slice($s['march_slots'], 0, $n), fn($m) => is_array($m) && ($m['enabled'] ?? true))) $errs[] = $p . 'own setup needs an enabled march';
        }
    }
    if (isset($s['gem_max_distance_km'])) {
        $d = wh_num($s['gem_max_distance_km']);
        if ($d === null || $d < 0) $errs[] = $p . 'Gem max distance cannot be negative';
    }
    foreach (['gem_take_disputed', 'gem_stay_in_zone', 'gem_known_first'] as $k) if (isset($s[$k])) $s[$k] = (bool)$s[$k];
}

/** Validates (and tidies the types of) a whole settings json. Returns [settings, errors]. */
function wh_settings_check(array $s): array
{
    $errs = [];
    if (isset($s['farming_mode']) && !in_array($s['farming_mode'], ['resources', 'gems'], true)) $errs[] = 'Farming mode must be resources or gems';
    foreach (['farming_enabled', 'debug_screenshots', 'combined_mode', 'wait_all_home'] as $k) if (isset($s[$k])) $s[$k] = (bool)$s[$k];
    wh_check_march_setup($s, '', $errs, false);
    if (isset($s['rest'])) {
        if (!is_array($s['rest'])) $errs[] = 'rest must be an object';
        else {
            if (isset($s['rest']['enabled'])) $s['rest']['enabled'] = (bool)$s['rest']['enabled'];
            $a = wh_num($s['rest']['min_minutes'] ?? 0); $b = wh_num($s['rest']['max_minutes'] ?? 0);
            if ($a === null || $b === null || $a < 0 || $b < 0) $errs[] = 'Rest minutes cannot be negative';
            elseif (!empty($s['rest']['enabled']) && $a > $b) $errs[] = 'Rest min is above max';
        }
    }
    if (isset($s['captcha'])) {
        if (!is_array($s['captcha'])) $errs[] = 'captcha must be an object';
        else {
            foreach (['enabled', 'use_2captcha'] as $k) if (isset($s['captcha'][$k])) $s['captcha'][$k] = (bool)$s['captcha'][$k];
            foreach (['poll_interval_s' => 1, 'poll_timeout_s' => 1] as $k => $min) {
                if (isset($s['captcha'][$k]) && ((wh_num($s['captcha'][$k]) ?? 0) < $min)) $errs[] = 'Captcha ' . str_replace('_', ' ', $k) . ' must be positive';
            }
            if (isset($s['captcha']['max_retries']) && ((wh_num($s['captcha']['max_retries']) ?? -1) < 0)) $errs[] = 'Captcha retries cannot be negative';
        }
    }
    if (isset($s['city_management'])) {
        if (!is_array($s['city_management'])) $errs[] = 'city_management must be an object';
        else {
            if (isset($s['city_management']['enabled'])) $s['city_management']['enabled'] = (bool)$s['city_management']['enabled'];
            if ((wh_num($s['city_management']['interval_minutes'] ?? 1) ?? 0) <= 0) $errs[] = 'City interval must be positive';
            if (isset($s['city_management']['tasks'])) {
                if (!is_array($s['city_management']['tasks'])) $errs[] = 'city_management.tasks must be an object';
                else foreach ($s['city_management']['tasks'] as $k => $v) { if (!preg_match(WH_KEY_RE, (string)$k)) $errs[] = 'Bad city task name'; $s['city_management']['tasks'][$k] = (bool)$v; }
            }
        }
    }
    if (isset($s['fort_build'])) {
        $fb = &$s['fort_build'];
        if (!is_array($fb)) $errs[] = 'fort_build must be an object';
        else {
            foreach (['enabled', 'recall_fallback'] as $k) if (isset($fb[$k])) $fb[$k] = (bool)$fb[$k];
            if (isset($fb['commander_mode']) && !in_array($fb['commander_mode'], ['preset', 'auto'], true)) $errs[] = 'Fort building: commanders must be preset or auto';
            if (isset($fb['characters'])) {
                if (!is_array($fb['characters']) || !array_is_list($fb['characters'])) $errs[] = 'Fort building: characters must be a list';
                else $fb['characters'] = array_map(fn($c) => (string)$c, $fb['characters']);
            }
            if (!empty($fb['enabled'])) {
                $sid = wh_num($fb['slot_id'] ?? 4);
                $n = (int)(wh_num($s['num_marches'] ?? 1) ?? 1);
                $slots = is_array($s['march_slots'] ?? null) && array_is_list($s['march_slots']) ? $s['march_slots'] : [];
                if ($sid === null || $sid != (int)$sid || $sid < 0 || $sid >= min($n, WH_MAX_MARCHES)) $errs[] = 'Fort building: pick an enabled march that is not Gold ML';
                else {
                    $slot = $slots[(int)$sid] ?? null;   // a slot not stored yet is the default (enabled food) one
                    if ($slot !== null && (!is_array($slot) || ($slot['enabled'] ?? true) === false || ($slot['resource_type'] ?? '') === 'gold_ml')) $errs[] = 'Fort building: pick an enabled march that is not Gold ML';
                }
                $h = wh_num($fb['earliest_send_utc'] ?? 18);
                if ($h === null || $h != (int)$h || $h < 0 || $h > 23) $errs[] = 'Fort building: earliest send hour must be 0-23';
                foreach (['send_margin_min' => 30, 'recall_margin_min' => 15] as $k => $d) {
                    $v = wh_num($fb[$k] ?? $d);
                    if ($v === null || $v < 0 || $v > 180) $errs[] = 'Fort building: ' . str_replace('_', ' ', $k) . ' must be 0-180';
                }
            }
        }
        unset($fb);
    }
    if (isset($s['features']) && is_array($s['features'])) foreach ($s['features'] as $k => $v) { if (!preg_match(WH_KEY_RE, (string)$k)) $errs[] = 'Bad feature name'; $s['features'][$k] = (bool)$v; }
    if (isset($s['multi_character'])) {
        $mc = &$s['multi_character'];
        if (!is_array($mc)) $errs[] = 'multi_character must be an object';
        else {
            if (isset($mc['enabled'])) $mc['enabled'] = (bool)$mc['enabled'];
            if (isset($mc['settle_after_switch_s']) && ((wh_num($mc['settle_after_switch_s']) ?? -1) < 0)) $errs[] = 'Settle delay cannot be negative';
            $chars = $mc['characters'] ?? [];
            if (!is_array($chars) || ($chars && !array_is_list($chars))) $errs[] = 'characters must be a list';
            else {
                if (count($chars) > WH_MAX_CHARACTERS) $errs[] = 'Too many characters (max ' . WH_MAX_CHARACTERS . ')';
                foreach ($chars as $i => &$c) {
                    if (!is_array($c)) { $errs[] = 'character ' . ($i + 1) . ' is not an object'; continue; }
                    if (isset($c['enabled'])) $c['enabled'] = (bool)$c['enabled'];
                    if (isset($c['role']) && !in_array($c['role'], ['main', 'farm'], true)) $errs[] = 'Character role must be main or farm';
                    $si = wh_num($c['slot_index'] ?? null);
                    if ($si === null || $si < 0 || $si >= WH_MAX_CHARACTERS || $si != (int)$si) $errs[] = 'Character slot must be a whole number 0-' . (WH_MAX_CHARACTERS - 1);
                    else $c['slot_index'] = (int)$si;
                    if (isset($c['march_override'])) {
                        if (!is_array($c['march_override'])) $errs[] = 'march_override must be an object';
                        else wh_check_march_setup($c['march_override'], (string)($c['label'] ?? 'character ' . ($i + 1)), $errs, true);
                    }
                }
                unset($c);
                $mc['characters'] = $chars;
                if (!empty($mc['enabled'])) {
                    $on = array_values(array_filter($chars, fn($c) => is_array($c) && ($c['enabled'] ?? true)));
                    $mains = count(array_filter($on, fn($c) => ($c['role'] ?? 'farm') === 'main'));
                    if ($mains !== 1) $errs[] = "Exactly one MAIN character required (found $mains)";
                    $slots = array_map(fn($c) => $c['slot_index'] ?? null, $on);
                    if (count(array_unique($slots, SORT_REGULAR)) !== count($slots)) $errs[] = 'Duplicate character slots';
                }
            }
        }
        unset($mc);
    }
    return [$s, array_values(array_unique($errs))];
}

// ================================================================ saving (browser -> portal -> agent)

function wh_json_fail(int $code, string $msg, array $extra = []): never
{
    json_out(['ok' => false, 'message' => $msg] + $extra, $code);
}

/**
 * POST /warhorn/<agent>/<emu>/settings  (JSON, X-CSRF-Token): { config, settings, baseVersion, captchaKey?, clearCaptchaKey? }.
 * Validates, keeps the stored 2Captcha key unless a new one is sent, marks the stored config as a pending portal edit and queues
 * `apply_settings` with the FULL settings + baseVersion. The agent's answer (applied live / next start / 400 / 409) is read by
 * warhorn_apply_status() (polled by the page).
 */
function do_warhorn_settings(int $agentId, string $emu): void
{
    $u = require_login();
    $agent = warhorn_agent_or_404($agentId);
    $raw = file_get_contents('php://input', false, null, 0, AGENT_MAX_BODY + 1);
    [$in, $inPaths] = is_string($raw) && strlen($raw) <= AGENT_MAX_BODY ? wh_json_decode_keep($raw) : [null, []];
    if (!is_array($in) || !is_array($in['settings'] ?? null)) wh_json_fail(400, 'Send {config, settings, baseVersion} as JSON (at most ' . AGENT_MAX_BODY . ' bytes).');
    // saves are rare: per member and per server at most 30 an hour (every one stores up to 200 KB until it finishes)
    if ((int)val("SELECT COUNT(*) FROM agent_commands WHERE cmd = 'apply_settings' AND created_by = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR", [$u['id']]) >= 30
        || (int)val("SELECT COUNT(*) FROM agent_commands WHERE cmd = 'apply_settings' AND agent_id = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR", [$agentId]) >= 30) {
        wh_json_fail(429, 'Too many saves in the last hour (30 at most) - wait a while.');
    }
    $tiles = warhorn_tiles(null, $agentId, $emu);
    if (!$tiles) wh_json_fail(404, 'That emulator is not reported by this server (any more).');
    $w = $tiles[0];
    $name = (string)($w['bot']['config'] ?? '');
    if ($name === '' || ($in['config'] ?? null) !== $name) wh_json_fail(400, 'This emulator runs the config "' . $name . '"; reload the page.');
    $cfg = wh_config_row($agentId, $name);
    if (!$cfg) wh_json_fail(404, 'The server has not uploaded this config yet.');
    $cfg = wh_config_reconcile($cfg, wh_last_apply($agentId, $emu, $name));
    if ($cfg['source'] === 'portal' && wh_config_pending($agentId, $name)) wh_json_fail(409, 'The previous save is still waiting for the server - wait for its answer first.');
    if ((int)($in['baseVersion'] ?? -1) !== (int)$cfg['version']) wh_json_fail(409, 'This config was changed elsewhere (version ' . (int)$cfg['version'] . ' now) - reload the page and redo your edit.', ['version' => (int)$cfg['version']]);

    [$stored, $storedPaths] = wh_json_decode_keep((string)$cfg['settings_json']);
    $stored = is_array($stored) ? $stored : [];
    $clientPaths = [];
    foreach ($inPaths as $p => $_) if (str_starts_with($p, 'settings.')) $clientPaths[substr($p, 9)] = true;
    [$clean, $errs] = wh_settings_check($in['settings']);
    // character rows are read-only while the bot runs (the agent answers 409 too); compared as values, not as text (5 vs 5.0)
    if (warhorn_busy($w['bot']) && wh_canon((string)json_encode($clean['multi_character'] ?? null)) !== wh_canon((string)json_encode(wh_settings_check($stored)[0]['multi_character'] ?? null))) {
        wh_json_fail(409, 'The characters (rotation rows and their own march setups) cannot change while the bot runs - stop it first, or undo those edits.');
    }
    if ($errs) wh_json_fail(400, implode(' · ', $errs), ['errors' => $errs]);

    $final = array_replace($stored, $clean);   // keys the browser never saw (unknown / future) survive; nothing is added here
    // 2Captcha: the worker reads the key from the ACCOUNT entry (accounts.json captcha_api_key) and derives "solve" from it, so the key is an
    // accountPatch ("***" keeps = omitted, a new value replaces, "" clears). It lives in the command args only until the command finishes.
    $patch = null;
    $newKey = is_string($in['captchaKey'] ?? null) ? trim($in['captchaKey']) : '';
    if ($newKey !== '') {
        if (strlen($newKey) > 200 || preg_match('/[\x00-\x1F\x7F]/', $newKey)) wh_json_fail(400, 'That 2Captcha key does not look right.');
        $patch = ['captcha_api_key' => $newKey];
    } elseif (!empty($in['clearCaptchaKey'])) {
        $patch = ['captcha_api_key' => ''];
    }
    if (is_array($final['captcha'] ?? null)) unset($final['captcha']['api_key']);   // the browser never had it; the masked stored value stays on the agent side

    $paths = $storedPaths + $clientPaths;
    $json = wh_settings_encode($final, $paths);
    if ($json === false || strlen($json) > WH_CFG_SETTINGS_MAX) wh_json_fail(400, 'These settings are too large or cannot be stored.');
    $args = ['config' => $name, 'settings' => json_decode($json), 'baseVersion' => (int)$cfg['version']];
    if ($patch !== null) $args['accountPatch'] = $patch;
    [$id, $err] = warhorn_queue($agent, $emu, 'apply_settings', (int)$u['id'], $args, false);
    if ($err !== null) wh_json_fail(409, $err);
    q("UPDATE warhorn_configs SET base_json = IF(source = 'portal', base_json, settings_json), settings_json = ?, hash = ?, updated_at = UTC_TIMESTAMP(),
              updated_by = ?, source = 'portal', conflict_json = NULL WHERE id = ?", [$json, hash('sha256', $json), $u['id'], $cfg['id']]);
    warhorn_watch([$agentId]);
    json_out(['ok' => true, 'id' => $id, 'version' => (int)$cfg['version']]);
}

/** GET /warhorn/<agent>/<emu>/apply/<cmd>: the agent's answer to one apply_settings (and settles the stored config when it is done). */
function warhorn_apply_status(int $agentId, string $emu, int $cmdId): void
{
    warhorn_agent_or_404($agentId);
    $c = row("SELECT id, state, result_json, args_json FROM agent_commands WHERE id = ? AND agent_id = ? AND emu_key = ? AND cmd = 'apply_settings'", [$cmdId, $agentId, $emu]);
    if (!$c) json_out(['ok' => false, 'message' => 'Unknown command.'], 404);
    $args = json_decode((string)$c['args_json'], true);
    $name = is_array($args) ? (string)($args['config'] ?? '') : '';
    wh_scrub_apply_args($agentId);
    $res = wh_apply_result($c['result_json']);
    $cfg = $name !== '' ? wh_config_row($agentId, $name) : null;
    if ($cfg) $cfg = wh_config_reconcile($cfg, ['id' => $c['id'], 'state' => $c['state'], 'result_json' => $c['result_json']]);
    header('Cache-Control: no-store');
    json_out(['state' => $c['state'], 'ok' => $res['ok'], 'message' => $res['message'], 'applied' => $res['applied'] ?? null, 'changed' => $res['changed'] ?? [],
              'live' => $res['live'] ?? [], 'pendingRestart' => $res['pendingRestart'] ?? [], 'status' => $res['status'] ?? null,
              'version' => $cfg ? (int)$cfg['version'] : null, 'source' => $cfg['source'] ?? null]);
}

/** POST .../settings/discard: drop the portal's unapplied edit (back to what the server had / has uploaded since). */
function do_warhorn_settings_discard(int $agentId, string $emu): void
{
    warhorn_agent_or_404($agentId);
    $back = "/warhorn/$agentId/$emu?tab=setup";
    $tiles = warhorn_tiles(null, $agentId, $emu);
    $name = (string)($tiles[0]['bot']['config'] ?? '');
    $cfg = $name !== '' ? wh_config_row($agentId, $name) : null;
    if (!$cfg || $cfg['source'] !== 'portal') { flash('error', 'There is no pending edit to discard.'); redirect($back); }
    if (wh_config_pending($agentId, $name)) { flash('error', 'The edit is still on its way to the server - wait for its answer first.'); redirect($back); }
    $conf = $cfg['conflict_json'] ? json_decode((string)$cfg['conflict_json'], true) : null;
    if (is_array($conf) && isset($conf['settings_json'])) {
        q("UPDATE warhorn_configs SET settings_json = ?, hash = ?, version = ?, account_json = ?, source = 'agent', updated_by = NULL, updated_at = UTC_TIMESTAMP(),
                  conflict_json = NULL, base_json = NULL WHERE id = ?", [$conf['settings_json'], $conf['hash'], $conf['version'], $conf['account_json'], $cfg['id']]);
    } elseif ($cfg['base_json'] !== null) {
        q("UPDATE warhorn_configs SET settings_json = base_json, hash = ?, source = 'agent', updated_by = NULL, updated_at = UTC_TIMESTAMP(), conflict_json = NULL, base_json = NULL WHERE id = ?",
          [hash('sha256', (string)$cfg['base_json']), $cfg['id']]);
    } else {
        flash('error', 'Nothing to go back to - the server will upload its settings again on its next connect.');
        redirect($back);
    }
    flash('success', 'Your unapplied edit was discarded.');
    redirect($back);
}

/** POST /account/servers/<id>/rename */
function do_agent_rename(int $id): void
{
    $u = require_login();
    $a = row('SELECT id FROM agents WHERE id = ? AND user_id = ?', [$id, $u['id']]);
    if (!$a) not_found();
    $name = agent_str($_POST['name'] ?? null, 100);
    if ($name === null) { flash('error', 'Give the server a name.'); redirect('/account#servers'); }
    q('UPDATE agents SET name = ? WHERE id = ?', [$name, $id]);
    flash('success', 'Server renamed.');
    redirect('/account#servers');
}
