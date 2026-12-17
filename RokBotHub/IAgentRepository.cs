namespace RokBotHub;

/// <summary>The agent row behind a token. <c>PcJson</c> is the stored pc_json ("{}" when empty).</summary>
public sealed record AgentIdentity(long Id, bool UserActive, string? Version, string PcJson);

/// <summary>A command result (the agent's <c>result</c> message, or one entry of a state's <c>results</c>). DataJson = the flat apply_settings fields (AgentRules.ResultData), stored as result_json.data.</summary>
public sealed record CommandResult(long Id, bool Ok, string? Message, string? DataJson = null);

/// <summary>What one <c>state</c> message writes: agents row, emulators (null = leave as is; otherwise upsert these and delete the rest), results.</summary>
public sealed record StateUpdate(string? Version, string PcJson, IReadOnlyDictionary<string, string>? Emulators, IReadOnlyList<CommandResult> Results);

/// <summary>A queued command, already flipped to 'sent' for this delivery.</summary>
public sealed record PendingCommand(long Id, string Emulator, string Cmd, string ArgsJson);

/// <summary>All database access of the hub (production: <see cref="MySqlAgentRepository"/>; tests: an in-memory fake).</summary>
public interface IAgentRepository
{
    Task<AgentIdentity?> FindByTokenHashAsync(string tokenHash, CancellationToken ct);
    /// <summary>Same writes as agent_v1_heartbeat: last_seen/version/pc_json, emulators upsert + delete, results, expiry.</summary>
    Task ApplyStateAsync(long agentId, StateUpdate update, CancellationToken ct);
    Task ApplyResultAsync(long agentId, CommandResult result, CancellationToken ct);
    /// <summary>Expire queued commands older than 10 min, then claim up to 20 queued ones (queued -> sent, one winner per row).</summary>
    Task<IReadOnlyList<PendingCommand>> ClaimQueuedAsync(long agentId, CancellationToken ct);
    /// <summary>A push that could not be sent: sent -> queued again.</summary>
    Task RequeueAsync(long commandId, CancellationToken ct);
    /// <summary>The stored state of a config (null = none yet); Pending is computed against apply_settings commands in flight.</summary>
    Task<AgentRules.ConfigState?> GetConfigStateAsync(long agentId, string name, AgentRules.ConfigUpload incoming, CancellationToken ct);
    /// <summary>The agent row still exists, its member is active AND the connection's token is still the agent's current one (a rotated token
    /// drops the old open socket at the next check; checked while connected; false = close the socket). An empty hash skips the token comparison.</summary>
    Task<bool> AgentStillValidAsync(long agentId, string tokenHash, CancellationToken ct);
    /// <summary>Apply a decided upload to warhorn_configs (Insert / Overwrite / Conflict; Noop writes nothing).</summary>
    Task WriteConfigAsync(long agentId, AgentRules.ConfigUpload config, AgentRules.ConfigAction action, long? existingId, CancellationToken ct);
    /// <summary>Agents that have at least one queued command (the poll fallback).</summary>
    Task<IReadOnlyList<long>> AgentsWithQueuedAsync(CancellationToken ct);
}
