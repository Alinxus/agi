using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace Marrow.Services;

public static class PerfLog
{
    private sealed record ProcessSnapshot(string ProcessName, int Id, long WorkingSet, long PrivateBytes, double CpuSeconds);

    public static bool Enabled { get; } =
        IsEnabled(Environment.GetEnvironmentVariable("MARROW_PERF_LOG"));

    public static bool LowPowerMode { get; } =
        IsEnabled(Environment.GetEnvironmentVariable("MARROW_LOW_POWER"));

    private static readonly string LogPath =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            ".marrow", "perf-windows.log");

    public static void Write(string evt, object? data = null)
    {
        if (!Enabled) return;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(LogPath)!);
            var payload = JsonSerializer.Serialize(new
            {
                ts = DateTimeOffset.UtcNow.ToString("o"),
                @event = evt,
                data
            });
            File.AppendAllText(LogPath, payload + Environment.NewLine);
        }
        catch { }
    }

    public static void WriteProcessTree()
    {
        if (!Enabled) return;
        try
        {
            var current = Process.GetCurrentProcess();
            var children = Process.GetProcesses()
                .Where(p => IsLikelyOwnedHelper(p, current.Id))
                .Select(p => Snapshot(p))
                .ToArray();

            Write("windows.process_tree", new
            {
                shell = Snapshot(current),
                helpers = children,
                totalWorkingSet = current.WorkingSet64 + children.Sum(c => c.WorkingSet),
                totalPrivateBytes = current.PrivateMemorySize64 + children.Sum(c => c.PrivateBytes)
            });
        }
        catch { }
    }

    private static bool IsEnabled(string? value) =>
        value is not null && (value == "1" ||
            value.Equals("true", StringComparison.OrdinalIgnoreCase) ||
            value.Equals("yes", StringComparison.OrdinalIgnoreCase) ||
            value.Equals("on", StringComparison.OrdinalIgnoreCase));

    private static bool IsLikelyOwnedHelper(Process p, int currentPid)
    {
        try
        {
            if (p.Id == currentPid) return false;
            var name = p.ProcessName.ToLowerInvariant();
            if (name is not ("node" or "python" or "cmd" or "esbuild")) return false;
            var path = p.MainModule?.FileName ?? "";
            return path.Contains("Marrow", StringComparison.OrdinalIgnoreCase) ||
                   path.Contains(".marrow", StringComparison.OrdinalIgnoreCase);
        }
        catch { return false; }
    }

    private static ProcessSnapshot Snapshot(Process p)
    {
        try
        {
            return new ProcessSnapshot(p.ProcessName, p.Id, p.WorkingSet64,
                p.PrivateMemorySize64, p.TotalProcessorTime.TotalSeconds);
        }
        catch
        {
            return new ProcessSnapshot(p.ProcessName, p.Id, 0, 0, 0);
        }
    }
}
