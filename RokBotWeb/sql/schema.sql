-- RokBot web portal schema (MariaDB 10.11, utf8mb4).
-- Every DATETIME is UTC. Both the PHP site and the worker set the session time_zone
-- to '+00:00' and write times explicitly (UTC_TIMESTAMP()), so nothing depends on the
-- server's local zone.

CREATE TABLE IF NOT EXISTS users (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username        VARCHAR(64)  NOT NULL UNIQUE,
  display_name    VARCHAR(100) NOT NULL,
  password_hash   VARCHAR(255) NOT NULL,
  role            ENUM('admin','member') NOT NULL DEFAULT 'member',
  timezone        VARCHAR(64)  NOT NULL DEFAULT 'UTC',   -- last zone the browser reported
  active          TINYINT(1)   NOT NULL DEFAULT 1,
  created_at      DATETIME     NOT NULL,
  last_login_at   DATETIME     NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One bot = one login on a botting service (a desktop-app "profile").
CREATE TABLE IF NOT EXISTS bots (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id           INT UNSIGNED NOT NULL,
  name              VARCHAR(100) NOT NULL,
  service           ENUM('autorok','rokbots') NOT NULL DEFAULT 'autorok',
  login             VARCHAR(190) NOT NULL,
  password_enc      TEXT         NOT NULL,                -- AES-256-GCM, see Crypto
  language          VARCHAR(8)   NOT NULL DEFAULT '',     -- ROKBOT only
  schedules_enabled TINYINT(1)   NOT NULL DEFAULT 1,      -- pause switch for all its schedules
  state             ENUM('unknown','running','stopped','working','error') NOT NULL DEFAULT 'unknown',
  state_message     VARCHAR(255) NULL,
  state_at          DATETIME     NULL,
  created_at        DATETIME     NOT NULL,
  updated_at        DATETIME     NOT NULL,
  CONSTRAINT fk_bots_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A schedule is either a member's own (owner_id set, is_preset 0) or an admin-made
-- preset (owner_id NULL, is_preset 1) that any member can attach their bots to.
CREATE TABLE IF NOT EXISTS schedules (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_id     INT UNSIGNED NULL,
  is_preset    TINYINT(1)   NOT NULL DEFAULT 0,
  name         VARCHAR(120) NOT NULL,
  kingdom      VARCHAR(32)  NULL,
  description  TEXT         NULL,
  created_by   INT UNSIGNED NULL,
  created_at   DATETIME     NOT NULL,
  updated_at   DATETIME     NOT NULL,
  CONSTRAINT fk_sched_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- kind 'weekly': fires at time_utc on the UTC weekdays in `days`
--   (bitmask Mon=1, Tue=2, Wed=4, Thu=8, Fri=16, Sat=32, Sun=64; 0 = every day).
-- kind 'once':   fires once at run_at_utc.
CREATE TABLE IF NOT EXISTS schedule_entries (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  schedule_id  INT UNSIGNED NOT NULL,
  action       ENUM('start','stop') NOT NULL,
  kind         ENUM('weekly','once') NOT NULL,
  time_utc     TIME         NULL,
  days         TINYINT UNSIGNED NOT NULL DEFAULT 0,
  run_at_utc   DATETIME     NULL,
  note         VARCHAR(120) NULL,
  enabled      TINYINT(1)   NOT NULL DEFAULT 1,
  created_at   DATETIME     NOT NULL,
  updated_at   DATETIME     NOT NULL,
  CONSTRAINT fk_entry_sched FOREIGN KEY (schedule_id) REFERENCES schedules(id) ON DELETE CASCADE,
  INDEX ix_entry_once (kind, run_at_utc)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_schedules (
  bot_id       INT UNSIGNED NOT NULL,
  schedule_id  INT UNSIGNED NOT NULL,
  attached_at  DATETIME     NOT NULL,
  PRIMARY KEY (bot_id, schedule_id),
  CONSTRAINT fk_bs_bot   FOREIGN KEY (bot_id)      REFERENCES bots(id)      ON DELETE CASCADE,
  CONSTRAINT fk_bs_sched FOREIGN KEY (schedule_id) REFERENCES schedules(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Work for the worker. The site inserts manual jobs; the worker inserts schedule jobs.
CREATE TABLE IF NOT EXISTS jobs (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  bot_id        INT UNSIGNED NOT NULL,
  action        ENUM('start','stop','status') NOT NULL,
  source        ENUM('manual','schedule') NOT NULL,
  entry_id      INT UNSIGNED NULL,
  requested_by  INT UNSIGNED NULL,
  due_at        DATETIME     NOT NULL,
  status        ENUM('queued','running','done','failed','superseded','cancelled') NOT NULL DEFAULT 'queued',
  result_state  VARCHAR(16)  NULL,
  message       VARCHAR(500) NULL,
  created_at    DATETIME     NOT NULL,
  started_at    DATETIME     NULL,
  finished_at   DATETIME     NULL,
  CONSTRAINT fk_jobs_bot FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE,
  INDEX ix_jobs_queue (status, due_at),
  INDEX ix_jobs_bot (bot_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per schedule occurrence already turned into a job, so a slot can never fire
-- twice (overlapping ticks, a worker restart inside the window).
CREATE TABLE IF NOT EXISTS fired (
  entry_id        INT UNSIGNED NOT NULL,
  bot_id          INT UNSIGNED NOT NULL,
  occurrence_utc  DATETIME     NOT NULL,
  PRIMARY KEY (entry_id, bot_id, occurrence_utc)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bot_log (
  id       BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  bot_id   INT UNSIGNED NULL,
  job_id   BIGINT UNSIGNED NULL,
  ts       DATETIME(3)  NOT NULL,
  level    ENUM('info','success','warn','error') NOT NULL DEFAULT 'info',
  message  VARCHAR(1000) NOT NULL,
  INDEX ix_log_bot (bot_id, id),
  INDEX ix_log_ts (ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_attempts (
  id        BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ip        VARCHAR(64)  NOT NULL,
  username  VARCHAR(64)  NOT NULL,
  ts        DATETIME     NOT NULL,
  INDEX ix_la (ip, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---- Migrations (idempotent; bin/setup.php runs this whole file every time) ----

-- v2: farming stats per bot (JSON from SiteConfig.StatsScript, written by the worker),
-- and 'auto' jobs = the worker's own periodic read-only refresh of those stats.
ALTER TABLE bots ADD COLUMN IF NOT EXISTS stats_json MEDIUMTEXT NULL;
ALTER TABLE bots ADD COLUMN IF NOT EXISTS stats_at DATETIME NULL;
ALTER TABLE jobs MODIFY COLUMN source ENUM('manual','schedule','auto') NOT NULL;

-- v3: live troop counts (worker, ~1/min, only while someone views the bot) and the
-- "someone is viewing" signal the portal's status poll sets.
ALTER TABLE bots ADD COLUMN IF NOT EXISTS live_json TEXT NULL;
ALTER TABLE bots ADD COLUMN IF NOT EXISTS live_at DATETIME NULL;
ALTER TABLE bots ADD COLUMN IF NOT EXISTS viewed_at DATETIME NULL;

-- v4: preset *events*. A kingdom preset stores the event moments themselves
-- (action 'event', kind 'once', run_at_utc = the event), and every bot following it turns
-- each one into a Stop `stop_before` minutes before and a Start `start_after` minutes
-- after the event. The preset holds the defaults; a bot may override either
-- (bot_schedules, NULL = preset default). Changing a bot's numbers also moves attached_at,
-- which is the worker's "nothing before this fires" guard — so an edit never fires a slot.
ALTER TABLE schedule_entries MODIFY COLUMN action ENUM('start','stop','event') NOT NULL;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS event_stop_before SMALLINT NOT NULL DEFAULT 45;
ALTER TABLE schedules ADD COLUMN IF NOT EXISTS event_start_after SMALLINT NOT NULL DEFAULT 140;
ALTER TABLE bot_schedules ADD COLUMN IF NOT EXISTS stop_before SMALLINT NULL;
ALTER TABLE bot_schedules ADD COLUMN IF NOT EXISTS start_after SMALLINT NULL;

-- v5: API tokens for the read-only JSON API under /api/v1 (Warhorn reads the Stop/Start
-- moments from it). A member creates them on the Account page and sees each token once:
-- only its SHA-256 (hex) is stored, plus the first characters for recognising it in the
-- list. Revoking deletes the row. rate_window_at / rate_count are a fixed 10-minute
-- request window per token (src/api.php). A disabled member's tokens are refused; deleting
-- the member deletes them.
CREATE TABLE IF NOT EXISTS api_tokens (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id         INT UNSIGNED NOT NULL,
  name            VARCHAR(100) NOT NULL,
  token_hash      CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,   -- hex SHA-256 of the whole token
  token_prefix    VARCHAR(16)  NOT NULL,                  -- 'rbp_' + first 6 characters
  created_at      DATETIME     NOT NULL,
  last_used_at    DATETIME     NULL,                      -- refreshed at most once a minute
  rate_window_at  DATETIME     NULL,
  rate_count      INT UNSIGNED NOT NULL DEFAULT 0,
  UNIQUE KEY ux_tok_hash (token_hash),
  INDEX ix_tok_user (user_id),
  CONSTRAINT fk_tok_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- v6: Warhorn PC agents (docs: ROK-BOT docs/warhorn-portal-integration.md, section 6a).
-- agents: one row per paired PC. Only the SHA-256 of the agent token is kept ('rba_' + 43
-- base64url characters). last_seen has millisecond precision on purpose: the heartbeat's
-- rate limit (about 1 request per second) is an atomic UPDATE on it. watched_until is set by
-- the portal pages that show the agent (heartbeat then answers pollSeconds 5 instead of 30).
CREATE TABLE IF NOT EXISTS agents (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id        INT UNSIGNED NOT NULL,
  name           VARCHAR(100) NOT NULL,
  token_hash     CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  last_seen      DATETIME(3)  NULL,
  version        VARCHAR(40)  NULL,
  pc_json        TEXT         NULL,
  watched_until  DATETIME     NULL,
  created_at     DATETIME     NOT NULL,
  UNIQUE KEY ux_agent_hash (token_hash),
  INDEX ix_agent_user (user_id),
  CONSTRAINT fk_agent_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One-time pairing codes (8 characters, 10 minutes), stored hashed. Consumed by POST /api/agent/v1/pair.
CREATE TABLE IF NOT EXISTS agent_pairing (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NOT NULL,
  code_hash   CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_at  DATETIME NOT NULL,
  used_at     DATETIME NULL,
  INDEX ix_pair_hash (code_hash),
  INDEX ix_pair_user (user_id),
  CONSTRAINT fk_pair_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The emulators an agent reported in its last heartbeat (one tile each). shot_at = when the
-- latest screenshot (var/shots/<agent>/<emu>.jpg) was stored, millisecond precision.
CREATE TABLE IF NOT EXISTS agent_emulators (
  agent_id    INT UNSIGNED NOT NULL,
  emu_key     VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state_json  TEXT     NULL,
  updated_at  DATETIME NOT NULL,
  shot_at     DATETIME(3) NULL,
  PRIMARY KEY (agent_id, emu_key),
  CONSTRAINT fk_emu_agent FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Commands from the portal to an agent. queued -> sent (handed out by a heartbeat) -> done or
-- failed (the agent's result). A command not fetched within 10 minutes becomes expired.
CREATE TABLE IF NOT EXISTS agent_commands (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  agent_id     INT UNSIGNED NOT NULL,
  emu_key      VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  cmd          VARCHAR(30)  NOT NULL,
  args_json    TEXT         NULL,
  created_by   INT UNSIGNED NULL,
  created_at   DATETIME     NOT NULL,
  state        ENUM('queued','sent','done','failed','expired') NOT NULL DEFAULT 'queued',
  result_json  TEXT         NULL,
  done_at      DATETIME     NULL,
  INDEX ix_cmd_agent (agent_id, state),
  CONSTRAINT fk_cmd_agent FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Key/value: schema_version, worker_heartbeat (UTC 'Y-m-d H:i:s'), worker_version.
CREATE TABLE IF NOT EXISTS meta (
  k  VARCHAR(64) PRIMARY KEY,
  v  TEXT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- schema v7: Warhorn configs (Phase A)
-- Bot configs of a bot server (Warhorn agent): the agent uploads them (WebSocket `configs` message / heartbeat),
-- the portal edits them and pushes `apply_settings`. source 'agent' = last write came from the server,
-- 'portal' = an edit made here that the server has not confirmed yet (a pending edit is protected from the agent's
-- uploads while its apply_settings command is queued/sent: the agent's version is then kept in conflict_json).
-- base_json = the agent's settings before the pending portal edit (for "Discard my edit"). Rules: RokBotHub/AgentRules.cs
-- DecideConfig + warhorn_config.php wh_config_decide (keep both in step).
CREATE TABLE IF NOT EXISTS warhorn_configs (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  agent_id      INT UNSIGNED NOT NULL,
  name          VARCHAR(80)  NOT NULL,
  game_account  VARCHAR(40)  NULL,
  account_json  TEXT         NULL,
  settings_json MEDIUMTEXT   NOT NULL,
  version       INT UNSIGNED NOT NULL DEFAULT 1,
  hash          CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  updated_at    DATETIME     NOT NULL,
  updated_by    INT UNSIGNED NULL,
  source        ENUM('agent','portal') NOT NULL DEFAULT 'agent',
  conflict_json MEDIUMTEXT   NULL,
  base_json     MEDIUMTEXT   NULL,
  UNIQUE KEY ux_whcfg (agent_id, name),
  CONSTRAINT fk_whcfg_agent FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- stats + marches ride inside the emulator state; apply_settings carries a full settings json.
ALTER TABLE agent_emulators MODIFY COLUMN state_json MEDIUMTEXT NULL;
ALTER TABLE agent_commands MODIFY COLUMN args_json MEDIUMTEXT NULL;
ALTER TABLE agent_commands MODIFY COLUMN result_json MEDIUMTEXT NULL;
-- Warhorn's loadout scan (GET .../presets) and character detection (GET .../characters/detected) ride along with a config upload.
ALTER TABLE warhorn_configs ADD COLUMN IF NOT EXISTS presets_json MEDIUMTEXT NULL;
ALTER TABLE warhorn_configs ADD COLUMN IF NOT EXISTS detected_json MEDIUMTEXT NULL;


-- v8: sign-in pairing (POST /api/agent/v1/pair-login). machine_id = a random id the bot server generated once per install; the same id signing in
-- again rotates that server's token instead of adding a duplicate row. NULL for servers paired with a code.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS machine_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL;
ALTER TABLE agents ADD INDEX IF NOT EXISTS ix_agent_machine (user_id, machine_id);
