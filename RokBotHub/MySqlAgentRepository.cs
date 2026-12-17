using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using MySqlConnector;

namespace RokBotHub;

/// <summary>The SQL of agent_v1_heartbeat, the same in effect. Connections are put on UTC like RokBotWorker's.</summary>
public sealed class MySqlAgentRepository(string connectionString) : IAgentRepository
{
    private async Task<MySqlConnection> OpenAsync(CancellationToken ct)
    {
        var c = new MySqlConnection(connectionString);
        await c.OpenAsync(ct);
        await using var cmd = new MySqlCommand("SET time_zone='+00:00'", c);
        await cmd.ExecuteNonQueryAsync(ct);
        return c;
    }

    private static MySqlCommand Cmd(MySqlConnection c, string sql, params (string, object?)[] p)
    {
        var cmd = new MySqlCommand(sql, c);
        foreach (var (n, v) in p) cmd.Parameters.AddWithValue(n, v ?? DBNull.Value);
        return cmd;
    }

    public async Task<AgentIdentity?> FindByTokenHashAsync(string tokenHash, CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        await using var cmd = Cmd(c, "SELECT a.id, a.version, a.pc_json, a.token_hash, u.active FROM agents a JOIN users u ON u.id = a.user_id WHERE a.token_hash = @h", ("@h", tokenHash));
        await using var r = await cmd.ExecuteReaderAsync(ct);
        if (!await r.ReadAsync(ct)) return null;
        // hash_equals() like PHP: the lookup is by hash already; this also rejects a collation-insensitive near match
        if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(r.GetString(3)), Encoding.UTF8.GetBytes(tokenHash))) return null;
        return new AgentIdentity(r.GetInt64(0), r.GetInt32(4) == 1, r.IsDBNull(1) ? null : r.GetString(1), r.IsDBNull(2) ? "{}" : r.GetString(2));
    }

    public async Task ApplyStateAsync(long agentId, StateUpdate u, CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        await using (var cmd = Cmd(c, "UPDATE agents SET last_seen = UTC_TIMESTAMP(3), version = @v, pc_json = @pc WHERE id = @id",
                         ("@v", u.Version), ("@pc", u.PcJson), ("@id", agentId)))
            await cmd.ExecuteNonQueryAsync(ct);

        if (u.Emulators is { } emus)
        {
            foreach (var (key, json) in emus)
                await using (var cmd = Cmd(c, "INSERT INTO agent_emulators (agent_id, emu_key, state_json, updated_at) VALUES (@a, @k, @j, UTC_TIMESTAMP()) " +
                                 "ON DUPLICATE KEY UPDATE state_json = VALUES(state_json), updated_at = VALUES(updated_at)", ("@a", agentId), ("@k", key), ("@j", json)))
                    await cmd.ExecuteNonQueryAsync(ct);
            if (emus.Count > 0)
            {
                var names = emus.Keys.Select((_, i) => "@k" + i).ToArray();
                await using var del = Cmd(c, $"DELETE FROM agent_emulators WHERE agent_id = @a AND emu_key NOT IN ({string.Join(",", names)})", ("@a", agentId));
                var i = 0;
                foreach (var key in emus.Keys) del.Parameters.AddWithValue("@k" + i++, key);
                await del.ExecuteNonQueryAsync(ct);
            }
            else
            {
                await using var del = Cmd(c, "DELETE FROM agent_emulators WHERE agent_id = @a", ("@a", agentId));
                await del.ExecuteNonQueryAsync(ct);
            }
        }

        foreach (var r in u.Results) await ApplyResultAsync(c, agentId, r, ct);
        await ExpireAsync(c, agentId, ct);   // also scrubs finished apply_settings args
    }

    private static async Task ExpireAsync(MySqlConnection c, long agentId, CancellationToken ct)
    {
        // 'sent' expires too: a command that was handed out and never answered must not block the page (or keep its args) for ever
        await using (var exp = Cmd(c, $"UPDATE agent_commands SET state = 'expired', done_at = UTC_TIMESTAMP() WHERE agent_id = @a AND ((state = 'queued' AND created_at < UTC_TIMESTAMP() - INTERVAL {AgentRules.CommandTtlSeconds} SECOND) OR (state = 'sent' AND created_at < UTC_TIMESTAMP() - INTERVAL {2 * AgentRules.CommandTtlSeconds} SECOND))", ("@a", agentId)))
            await exp.ExecuteNonQueryAsync(ct);
        await ScrubAsync(c, agentId, ct);
    }

    /// <summary>A finished apply_settings keeps only {config, baseVersion} (no settings, no typed 2Captcha key). Same as wh_scrub_apply_args.</summary>
    private static async Task ScrubAsync(MySqlConnection c, long agentId, CancellationToken ct)
    {
        await using var s = Cmd(c, "UPDATE agent_commands SET args_json = JSON_OBJECT('config', JSON_UNQUOTE(JSON_EXTRACT(args_json, '$.config')), 'baseVersion', JSON_EXTRACT(args_json, '$.baseVersion')) WHERE agent_id = @a AND cmd = 'apply_settings' AND state IN ('done','failed','expired') AND JSON_EXTRACT(args_json, '$.settings') IS NOT NULL", ("@a", agentId));
        await s.ExecuteNonQueryAsync(ct);
    }

    public async Task ApplyResultAsync(long agentId, CommandResult r, CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        await ApplyResultAsync(c, agentId, r, ct);
        await ScrubAsync(c, agentId, ct);
    }

    private static async Task ApplyResultAsync(MySqlConnection c, long agentId, CommandResult r, CancellationToken ct)
    {
        var res = new System.Text.Json.Nodes.JsonObject { ["ok"] = r.Ok, ["message"] = r.Message };
        if (r.DataJson is { } dj && System.Text.Json.Nodes.JsonNode.Parse(dj) is { } dn) res["data"] = dn;
        var json = res.ToJsonString(AgentRules.JsonOut);
        await using var cmd = Cmd(c, "UPDATE agent_commands SET state = @s, result_json = @j, done_at = UTC_TIMESTAMP() WHERE id = @id AND agent_id = @a AND state IN ('sent','queued')",
            ("@s", r.Ok ? "done" : "failed"), ("@j", json), ("@id", r.Id), ("@a", agentId));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    public async Task<IReadOnlyList<PendingCommand>> ClaimQueuedAsync(long agentId, CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        await ExpireAsync(c, agentId, ct);
        var rows = new List<PendingCommand>();
        await using (var sel = Cmd(c, $"SELECT id, emu_key, cmd, args_json FROM agent_commands WHERE agent_id = @a AND state = 'queued' ORDER BY id LIMIT {AgentRules.MaxClaim}", ("@a", agentId)))
        await using (var r = await sel.ExecuteReaderAsync(ct))
            while (await r.ReadAsync(ct))
                rows.Add(new PendingCommand(r.GetInt64(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? "{}" : r.GetString(3)));
        var won = new List<PendingCommand>();
        foreach (var p in rows)
        {
            await using var up = Cmd(c, "UPDATE agent_commands SET state = 'sent' WHERE id = @id AND state = 'queued'", ("@id", p.Id));
            if (await up.ExecuteNonQueryAsync(ct) == 1) won.Add(p);   // one winner per row: hub poll vs notify vs an HTTPS heartbeat
        }
        return won;
    }

    public async Task RequeueAsync(long commandId, CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        await using var cmd = Cmd(c, "UPDATE agent_commands SET state = 'queued' WHERE id = @id AND state = 'sent'", ("@id", commandId));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    public async Task<bool> AgentStillValidAsync(long agentId, string tokenHash, CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        await using var cmd = tokenHash.Length == 0
            ? Cmd(c, "SELECT u.active FROM agents a JOIN users u ON u.id = a.user_id WHERE a.id = @a", ("@a", agentId))
            : Cmd(c, "SELECT u.active FROM agents a JOIN users u ON u.id = a.user_id WHERE a.id = @a AND a.token_hash = @h", ("@a", agentId), ("@h", tokenHash));
        return await cmd.ExecuteScalarAsync(ct) is { } v && Convert.ToInt32(v) == 1;
    }

    public async Task<AgentRules.ConfigState?> GetConfigStateAsync(long agentId, string name, AgentRules.ConfigUpload incoming, CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        long id, version; string? hash; string source; string settings;
        await using (var cmd = Cmd(c, "SELECT id, version, hash, source, settings_json FROM warhorn_configs WHERE agent_id = @a AND name = @n", ("@a", agentId), ("@n", name)))
        await using (var r = await cmd.ExecuteReaderAsync(ct))
        {
            if (!await r.ReadAsync(ct)) return null;
            id = r.GetInt64(0); version = r.GetInt64(1); hash = r.IsDBNull(2) ? null : r.GetString(2); source = r.GetString(3); settings = r.GetString(4);
        }
        var pending = false;
        if (source == "portal")
        {
            await using var p = Cmd(c, $"SELECT COUNT(*) FROM agent_commands WHERE agent_id = @a AND cmd = 'apply_settings' AND state IN ('queued','sent') AND created_at > UTC_TIMESTAMP() - INTERVAL {AgentRules.PendingWindowSeconds} SECOND AND JSON_UNQUOTE(JSON_EXTRACT(args_json, '$.config')) = @n",
                ("@a", agentId), ("@n", name));
            pending = Convert.ToInt64(await p.ExecuteScalarAsync(ct)) > 0;
        }
        return new AgentRules.ConfigState(id, version, hash, source, pending, source == "portal" && AgentRules.Canon(settings) == AgentRules.Canon(incoming.SettingsJson));
    }

    public async Task WriteConfigAsync(long agentId, AgentRules.ConfigUpload u, AgentRules.ConfigAction action, long? existingId, CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        switch (action)
        {
            case AgentRules.ConfigAction.Noop: break;
            case AgentRules.ConfigAction.Insert:
                await using (var cmd = Cmd(c, "INSERT INTO warhorn_configs (agent_id, name, game_account, account_json, settings_json, version, hash, updated_at, updated_by, source) VALUES (@a, @n, @g, @aj, @sj, @v, @h, UTC_TIMESTAMP(), NULL, 'agent')",
                    ("@a", agentId), ("@n", u.Name), ("@g", u.GameAccount), ("@aj", u.AccountJson), ("@sj", u.SettingsJson), ("@v", u.Version), ("@h", u.Hash)))
                    await cmd.ExecuteNonQueryAsync(ct);
                break;
            case AgentRules.ConfigAction.Overwrite:
                await using (var cmd = Cmd(c, "UPDATE warhorn_configs SET game_account = @g, account_json = @aj, settings_json = @sj, version = @v, hash = @h, updated_at = UTC_TIMESTAMP(), updated_by = NULL, source = 'agent', conflict_json = NULL WHERE id = @id",
                    ("@g", u.GameAccount), ("@aj", u.AccountJson), ("@sj", u.SettingsJson), ("@v", u.Version), ("@h", u.Hash), ("@id", existingId)))
                    await cmd.ExecuteNonQueryAsync(ct);
                break;
            case AgentRules.ConfigAction.Conflict:
                await using (var cmd = Cmd(c, "UPDATE warhorn_configs SET conflict_json = @j WHERE id = @id", ("@j", AgentRules.ConflictJson(u)), ("@id", existingId)))
                    await cmd.ExecuteNonQueryAsync(ct);
                break;
        }
        // loadout scan / detected characters are not edits: they update whatever the decision was
        if (u.PresetsSet || u.DetectedSet)
        {
            await using var ex = Cmd(c, "UPDATE warhorn_configs SET presets_json = IF(@ps, @p, presets_json), detected_json = IF(@ds, @d, detected_json) WHERE agent_id = @a AND name = @n",
                ("@ps", u.PresetsSet), ("@p", u.PresetsJson), ("@ds", u.DetectedSet), ("@d", u.DetectedJson), ("@a", agentId), ("@n", u.Name));
            await ex.ExecuteNonQueryAsync(ct);
        }
    }

    public async Task<IReadOnlyList<long>> AgentsWithQueuedAsync(CancellationToken ct)
    {
        await using var c = await OpenAsync(ct);
        await using var cmd = Cmd(c, "SELECT DISTINCT agent_id FROM agent_commands WHERE state = 'queued'");
        var list = new List<long>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct)) list.Add(r.GetInt64(0));
        return list;
    }
}
