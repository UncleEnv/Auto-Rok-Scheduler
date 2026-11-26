using System.Reflection;
using AutoRokScheduler.Services;
using OpenQA.Selenium;
using OpenQA.Selenium.Edge;
using RokBotWorker;

// RokBot worker. Usage:
//   RokBotWorker.exe [--config <path>]   run the service loop (default config: C:\www\auto-rok\config\config.json)
//   RokBotWorker.exe --selftest          open auto-rok.pro's login page in headless Edge and exit 0/1 (no DB, no account)

const string DataRoot = @"C:\ProgramData\RokBot";

var version = Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>()
                  ?.InformationalVersion.Split('+')[0] ?? "0";

// Browser profiles live under ProgramData, and Selenium Manager caches msedgedriver there
// too. The service runs as the non-admin local account svc-rokbot, NOT LocalSystem: Edge
// crashes on launch in the LocalSystem service session ("DevToolsActivePort file doesn't
// exist"). See RokBotWeb/deploy/service-account.ps1.
AppPaths.RootOverride = DataRoot;
Directory.CreateDirectory(DataRoot);
Environment.SetEnvironmentVariable("SE_CACHE_PATH", Path.Combine(DataRoot, "selenium-cache"));
Log.Dir = Path.Combine(DataRoot, "logs");

if (args.Contains("--selftest")) return SelfTest();

var configPath = WorkerConfig.DefaultPath;
var i = Array.IndexOf(args, "--config");
if (i >= 0 && i + 1 < args.Length) configPath = args[i + 1];

WorkerConfig cfg;
try { cfg = WorkerConfig.Load(configPath); }
catch (Exception ex)
{
    Log.Error($"Cannot load {configPath}: {ex.Message}");
    return 2;
}

// nssm stops a console service with Ctrl+C first: turn that into a graceful shutdown so
// running jobs are cancelled and their browsers torn down by SeleniumBot.Dispose.
// Deliberately not disposed: ProcessExit fires *after* Main returns, and cancelling a disposed
// source throws an unhandled ObjectDisposedException on every service stop.
var stop = new CancellationTokenSource();
void RequestStop() { try { stop.Cancel(); } catch (ObjectDisposedException) { } }
Console.CancelKeyPress += (_, e) => { e.Cancel = true; RequestStop(); };
AppDomain.CurrentDomain.ProcessExit += (_, _) => RequestStop();

var worker = new Worker(cfg, new Db(cfg.ConnectionString), new SecretBox(Convert.FromBase64String(cfg.SecretKey)), version);
await worker.RunAsync(stop.Token);
return 0;

// Proves the browser stack works under the service account: launch headless Edge with the
// same switches SeleniumBot uses, open the sign-in page, check the username field. Signs
// into nothing and presses nothing.
static int SelfTest()
{
    var dir = Path.Combine(DataRoot, "BrowserProfiles", "selftest");
    Directory.CreateDirectory(dir);
    IWebDriver? driver = null;
    try
    {
        var o = new EdgeOptions();
        foreach (var a in new[]
                 {
                     $"--user-data-dir={dir}", "--profile-directory=Default", "--no-first-run",
                     "--no-default-browser-check", "--disable-features=Translate,ChromeWhatsNewUI",
                     "--disable-blink-features=AutomationControlled", "--window-size=1280,900",
                     "--headless=new", "--disable-gpu",
                 })
            o.AddArgument(a);
        o.AddExcludedArgument("enable-automation");
        var service = EdgeDriverService.CreateDefaultService();
        service.HideCommandPromptWindow = true;
        service.SuppressInitialDiagnosticInformation = true;

        Log.Info("Selftest: launching headless Edge...");
        driver = new EdgeDriver(service, o);
        driver.Manage().Timeouts().PageLoad = TimeSpan.FromSeconds(60);
        driver.Navigate().GoToUrl("https://auto-rok.pro/login");

        var deadline = DateTime.UtcNow.AddSeconds(20);
        var found = false;
        while (DateTime.UtcNow < deadline && !found)
        {
            found = driver.FindElements(By.CssSelector("input[autocomplete='username']")).Count > 0;
            if (!found) Thread.Sleep(500);
        }
        Log.Info($"Selftest: title '{driver.Title}', url {driver.Url}, username field {(found ? "found" : "NOT found")}.");
        return found ? 0 : 1;
    }
    catch (Exception ex)
    {
        Log.Error($"Selftest failed: {ex.GetType().Name}: {ex.Message}");
        return 1;
    }
    finally
    {
        try { driver?.Quit(); } catch { }
        try { driver?.Dispose(); } catch { }
        BrowserProcessCleanup.KillOrphansFor(dir, Log.Info);
    }
}
