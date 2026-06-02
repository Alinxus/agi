using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Threading.Tasks;

namespace Marrow.Brain;

public static class BrainHost
{
    private static Process? _startedProcess;

    public static async Task EnsureStartedAsync(Action<string>? log = null)
    {
#if DEBUG
        if (await IsListeningAsync()) return;
        StopLocalMarrowHelpers(log);

        var baseDir = AppContext.BaseDirectory;
        var packagedServer = FirstExisting(
            Path.Combine(baseDir, "brain", "dist", "server.js"),
            Path.Combine(baseDir, "brain", "dist", "brain", "src", "server.js"));
        var packagedNode = Path.Combine(baseDir, "brain", "node", "node.exe");
        var siblingNode = Path.Combine(baseDir, "node", "node.exe");

        if (packagedServer is not null)
        {
            var node = File.Exists(packagedNode)
                ? packagedNode
                : File.Exists(siblingNode)
                    ? siblingNode
                    : "node.exe";
            Start(node, $"\"{packagedServer}\"", Path.GetDirectoryName(packagedServer)!, log);
            await WaitForBrainAsync(log);
            return;
        }

        var devBrainDir = FindDevBrainDir(baseDir);
        if (devBrainDir is not null)
        {
            Start("npm.cmd", "run start", devBrainDir, log);
            await WaitForBrainAsync(log);
        }
#else
        log?.Invoke("Cloud brain mode enabled; local Node brain will not be started.");
        StopOwnedBrain();
        StopLocalMarrowHelpers(log);
        await Task.CompletedTask;
#endif
    }

    private static string? FirstExisting(params string[] paths)
        => Array.Find(paths, File.Exists);

    public static void StopOwnedBrain()
    {
        try
        {
            if (_startedProcess is { HasExited: false })
                _startedProcess.Kill(entireProcessTree: true);
        }
        catch { }
        finally
        {
            _startedProcess = null;
        }
    }

    public static void StopLocalMarrowHelpers(Action<string>? log = null)
    {
        try
        {
            var roots = new[]
            {
                AppContext.BaseDirectory,
                FindDevBrainDir(AppContext.BaseDirectory) ?? "",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".marrow", "browser-use"),
            };
            var rootList = string.Join(",", roots
                .Where(r => !string.IsNullOrWhiteSpace(r))
                .Select(r => $"'{r.Replace("'", "''")}'"));

            var script = $@"
$roots = @({rootList})
$names = @('node.exe','cmd.exe','esbuild.exe','python.exe')
Get-CimInstance Win32_Process | Where-Object {{
  $cmd = $_.CommandLine
  if ([string]::IsNullOrWhiteSpace($cmd)) {{ return $false }}
  if ($names -notcontains $_.Name) {{ return $false }}
  foreach ($root in $roots) {{
    if ($cmd.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0) {{ return $true }}
  }}
  return $false
}} | ForEach-Object {{
  try {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }} catch {{ }}
}}
";
            var encoded = Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(script));
            using var proc = Process.Start(new ProcessStartInfo
            {
                FileName = "powershell.exe",
                Arguments = $"-NoProfile -ExecutionPolicy Bypass -EncodedCommand {encoded}",
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            });
            proc?.WaitForExit(2500);
        }
        catch (Exception ex)
        {
            log?.Invoke($"Helper cleanup failed: {ex.Message}");
        }
    }

    private static void Start(string fileName, string args, string workingDirectory, Action<string>? log)
    {
        log?.Invoke($"Starting brain: {fileName} {args}");
        _startedProcess = Process.Start(new ProcessStartInfo
        {
            FileName = fileName,
            Arguments = args,
            WorkingDirectory = workingDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
        });
    }

    private static async Task WaitForBrainAsync(Action<string>? log)
    {
        for (var i = 0; i < 30; i++)
        {
            if (await IsListeningAsync())
            {
                log?.Invoke("Brain is listening");
                return;
            }
            await Task.Delay(500);
        }
        log?.Invoke("Brain did not start within 15s");
    }

    private static async Task<bool> IsListeningAsync()
    {
        try
        {
            using var client = new TcpClient();
            var connect = client.ConnectAsync("127.0.0.1", 7700);
            var done = await Task.WhenAny(connect, Task.Delay(250));
            return done == connect && client.Connected;
        }
        catch { return false; }
    }

    private static string? FindDevBrainDir(string baseDir)
    {
        var dir = new DirectoryInfo(baseDir);
        for (var i = 0; i < 10 && dir is not null; i++, dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, "brain", "package.json");
            if (File.Exists(candidate)) return Path.GetDirectoryName(candidate);

            candidate = Path.Combine(dir.FullName, "agi", "brain", "package.json");
            if (File.Exists(candidate)) return Path.GetDirectoryName(candidate);
        }
        return null;
    }
}
