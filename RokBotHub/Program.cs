using RokBotHub;

// RokBotHub: live WebSocket hub for the Warhorn PC agents. Usage:
//   RokBotHub.exe [--config <path>]    run (default config: C:\www\auto-rok\config\config.json); listens on 127.0.0.1:<hub.port, 5090>
// Apache proxies wss://botportal.digitalarch.nl/agent/ws here (RokBotWeb/deploy/apache-ws.ps1). Contract: docs/warhorn-portal-integration.md 6c.

var configPath = HubConfig.DefaultPath;
var i = Array.IndexOf(args, "--config");
if (i >= 0 && i + 1 < args.Length) configPath = args[i + 1];

HubConfig cfg;
try { cfg = HubConfig.Load(configPath); }
catch (Exception ex)
{
    HubLog.Error($"Cannot load {configPath}: {ex.Message}");
    return 2;
}
if (cfg.Hub.NotifySecret.Length == 0) HubLog.Warn("config.json has no hub.notify_secret: /notify is off, commands are delivered by the 2 s DB poll");

var app = HubApp.Build(new MySqlAgentRepository(cfg.ConnectionString), cfg, cfg.Hub.Port);
// nssm stops a console service with Ctrl+C first: graceful shutdown closes the sockets.
Console.CancelKeyPress += (_, e) => { e.Cancel = true; app.Lifetime.StopApplication(); };
HubLog.Info($"RokBotHub listening on 127.0.0.1:{cfg.Hub.Port}");
await app.RunAsync();
return 0;
