// AutomationExecutor — receives automation_action events from brain,
// executes them using Win32 SendInput + P/Invoke, sends result back.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Marrow.Brain;
using Marrow.UI;
using Microsoft.Win32;

namespace Marrow.Context;

public sealed class AutomationExecutor
{
    private readonly BrainClient _client = BrainClient.Instance;

    public async Task ExecuteAsync(JsonElement payload)
    {
        var actionId = payload.GetProperty("actionId").GetString() ?? "";
        var type     = payload.GetProperty("type").GetString() ?? "";

        var (success, error) = type switch
        {
            "mouse_move"        => await MouseMoveAsync(payload),
            "mouse_click"       => await MouseClickAsync(payload),
            "keyboard_type"     => await KeyboardTypeAsync(payload),
            "keyboard_key"      => await KeyboardKeyAsync(payload),
            "app_launch"        => await AppLaunchAsync(payload),
            "app_launch_verified" => await AppLaunchVerifiedAsync(payload),
            "app_focus_by_name" => await AppFocusAsync(payload),
            "app_focus_by_name_verified" => await AppFocusVerifiedAsync(payload),
            "window_focus_by_title" => await WindowFocusByTitleAsync(payload, verify: false),
            "window_focus_by_title_verified" => await WindowFocusByTitleAsync(payload, verify: true),
            "clipboard_read"    => await ClipboardReadAsync(),
            "clipboard_write"   => await ClipboardWriteAsync(payload),
            "scroll"            => await ScrollAsync(payload),
            _                   => (false, $"Unknown action: {type}")
        };

        await _client.SendAsync("automation_result", new { actionId, success, error });
    }

    // ── P/Invoke ───────────────────────────────────────────────────────────────

    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(nint hWnd);
    [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern bool SetPhysicalCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out POINT pt);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT pt);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
    // mouse_event for wheel scroll
    [DllImport("user32.dll")] static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, nint dwExtraInfo);

    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public nint dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public nint dwExtraInfo; }

    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion u; }

    const uint INPUT_MOUSE    = 0;
    const uint INPUT_KEYBOARD = 1;
    const uint MOUSEEVENTF_LEFTDOWN  = 0x0002;
    const uint MOUSEEVENTF_LEFTUP    = 0x0004;
    const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    const uint MOUSEEVENTF_RIGHTUP   = 0x0010;
    const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    const uint MOUSEEVENTF_MIDDLEUP   = 0x0040;
    const uint KEYEVENTF_KEYUP       = 0x0002;
    const int SM_CXSCREEN = 0;
    const int SM_CYSCREEN = 1;

    // ── Mouse ──────────────────────────────────────────────────────────────────

    private static async Task<(bool, string?)> MouseMoveAsync(JsonElement p)
    {
        // SetPhysicalCursorPos uses physical pixels — matches screenshots captured at physical resolution
        var point = ReadScreenPoint(p);
        if (!point.Ok) return (false, point.Error);

        await SmoothMoveToAsync(point.X, point.Y, ReadInt(p, "durationMs", 120));
        ClickFeedbackOverlay.ShowAt(point.X, point.Y, ClickFeedbackKind.Move);
        return (true, null);
    }

    private static async Task<(bool, string?)> MouseClickAsync(JsonElement p)
    {
        var point = ReadScreenPoint(p);
        if (!point.Ok) return (false, point.Error);

        var button = p.TryGetProperty("button", out var b) ? b.GetString() : "left";
        var clickCount = Math.Clamp(ReadInt(p, "clickCount", 1), 1, 3);

        await SmoothMoveToAsync(point.X, point.Y, ReadInt(p, "durationMs", 140));
        await Task.Delay(30);

        var (downFlag, upFlag) = MouseFlagsFor(button);
        ClickFeedbackOverlay.ShowAt(point.X, point.Y, ClickFeedbackKind.Click);

        for (var i = 0; i < clickCount; i++)
        {
            SendMouseEvent(downFlag);
            await Task.Delay(45);
            SendMouseEvent(upFlag);
            if (i < clickCount - 1) await Task.Delay(85);
        }
        return (true, null);
    }

    private static void SendMouseEvent(uint flags)
    {
        var inputs = new INPUT[]
        {
            new INPUT { type = INPUT_MOUSE, u = new InputUnion { mi = new MOUSEINPUT { dwFlags = flags } } }
        };
        SendInput(1, inputs, Marshal.SizeOf<INPUT>());
    }

    // ── Keyboard ───────────────────────────────────────────────────────────────

    private static async Task SmoothMoveToAsync(int targetX, int targetY, int durationMs)
    {
        if (!GetPhysicalCursorPos(out var start) && !GetCursorPos(out start))
        {
            SetPhysicalCursorPos(targetX, targetY);
            return;
        }

        durationMs = Math.Clamp(durationMs, 0, 600);
        if (durationMs <= 0)
        {
            SetPhysicalCursorPos(targetX, targetY);
            return;
        }

        var steps = Math.Clamp(durationMs / 12, 4, 22);
        for (var i = 1; i <= steps; i++)
        {
            var t = (double)i / steps;
            var ease = 1 - Math.Pow(1 - t, 3);
            var x = (int)Math.Round(start.X + (targetX - start.X) * ease);
            var y = (int)Math.Round(start.Y + (targetY - start.Y) * ease);
            SetPhysicalCursorPos(x, y);
            await Task.Delay(Math.Max(1, durationMs / steps));
        }

        SetPhysicalCursorPos(targetX, targetY);
    }

    private static (uint Down, uint Up) MouseFlagsFor(string? button) =>
        button?.ToLowerInvariant() switch
        {
            "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
            _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        };

    private static (bool Ok, int X, int Y, string? Error) ReadScreenPoint(JsonElement p)
    {
        if (!p.TryGetProperty("x", out var xEl) || !p.TryGetProperty("y", out var yEl) ||
            !xEl.TryGetDouble(out var xd) || !yEl.TryGetDouble(out var yd) ||
            !double.IsFinite(xd) || !double.IsFinite(yd))
        {
            return (false, 0, 0, "Automation action requires finite x/y screen coordinates.");
        }

        var x = (int)Math.Round(xd);
        var y = (int)Math.Round(yd);
        var width = GetSystemMetrics(SM_CXSCREEN);
        var height = GetSystemMetrics(SM_CYSCREEN);

        if (x < 0 || y < 0 || x >= width || y >= height)
        {
            return (false, x, y, $"Coordinate ({x}, {y}) is outside the captured screen bounds {width}x{height}.");
        }

        return (true, x, y, null);
    }

    private static int ReadInt(JsonElement p, string key, int fallback)
    {
        return p.TryGetProperty(key, out var el) && el.TryGetDouble(out var n) && double.IsFinite(n)
            ? (int)Math.Round(n)
            : fallback;
    }

    private static async Task<(bool, string?)> KeyboardTypeAsync(JsonElement p)
    {
        var text     = p.GetProperty("text").GetString() ?? "";
        var previous = ClipboardGet();
        ClipboardSet(text);
        await Task.Delay(50);

        SendKey(VK_CONTROL, true);
        SendKey(VK_V,       true);
        SendKey(VK_V,       false);
        SendKey(VK_CONTROL, false);

        await Task.Delay(100);
        if (!string.IsNullOrEmpty(previous)) ClipboardSet(previous);

        return (true, null);
    }

    private static Task<(bool, string?)> KeyboardKeyAsync(JsonElement p)
    {
        var combo   = p.GetProperty("key").GetString() ?? "";
        var parts   = combo.Split('+');
        var keyName = parts[^1].ToLower();

        if (!KeyMap.TryGetValue(keyName, out var vk))
            return Task.FromResult<(bool, string?)>((false, $"Unknown key: {keyName}"));

        foreach (var mod in parts[..^1])
            if (ModMap.TryGetValue(mod.ToLower(), out var modVk)) SendKey(modVk, true);

        SendKey(vk, true);
        SendKey(vk, false);

        foreach (var mod in parts[..^1])
            if (ModMap.TryGetValue(mod.ToLower(), out var modVk)) SendKey(modVk, false);

        return Task.FromResult<(bool, string?)>((true, null));
    }

    private static void SendKey(ushort vk, bool down)
    {
        var inputs = new INPUT[]
        {
            new INPUT
            {
                type = INPUT_KEYBOARD,
                u    = new InputUnion { ki = new KEYBDINPUT { wVk = vk, dwFlags = down ? 0u : KEYEVENTF_KEYUP } }
            }
        };
        SendInput(1, inputs, Marshal.SizeOf<INPUT>());
    }

    // ── Apps ───────────────────────────────────────────────────────────────────

    private static Task<(bool, string?)> AppLaunchAsync(JsonElement p)
    {
        var appPath = p.TryGetProperty("appPath", out var path) ? path.GetString() : null;
        var appName = p.TryGetProperty("appName", out var name) ? name.GetString() : null;
        var target = ResolveAppLaunchTarget(appName, appPath);
        try
        {
            Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
            return Task.FromResult<(bool, string?)>((true, null));
        }
        catch (Exception ex) { return Task.FromResult<(bool, string?)>((false, $"Could not launch '{appName ?? appPath}': {ex.Message}")); }
    }

    private static async Task<(bool, string?)> AppLaunchVerifiedAsync(JsonElement p)
    {
        var launch = await AppLaunchAsync(p);
        if (!launch.Item1) return launch;

        var appName = p.TryGetProperty("appName", out var name) ? name.GetString() ?? "" : "";
        var waitMs = p.TryGetProperty("waitMs", out var wait) ? Math.Max(200, (int)wait.GetDouble()) : 1800;
        var deadline = DateTime.UtcNow.AddMilliseconds(waitMs);
        while (DateTime.UtcNow < deadline)
        {
            await Task.Delay(180);
            if (FindProcessesFor(appName).Any(proc => !proc.HasExited))
            {
                var focus = await AppFocusAsync(p);
                return focus.Item1
                    ? (true, null)
                    : (true, $"Launched but focus verification was uncertain: {focus.Item2}");
            }
        }
        return (false, $"Launched '{appName}', but no matching process/window appeared within {waitMs}ms");
    }

    private static Task<(bool, string?)> AppFocusAsync(JsonElement p)
    {
        var appName = p.GetProperty("appName").GetString() ?? "";
        var procs = FindProcessesFor(appName).ToArray();
        if (procs.Length == 0) return Task.FromResult<(bool, string?)>((false, "Process not found"));
        var hwnd = procs.FirstOrDefault(proc => proc.MainWindowHandle != IntPtr.Zero)?.MainWindowHandle ?? procs[0].MainWindowHandle;
        if (hwnd != IntPtr.Zero) SetForegroundWindow(hwnd);
        return Task.FromResult<(bool, string?)>((true, null));
    }

    private static async Task<(bool, string?)> AppFocusVerifiedAsync(JsonElement p)
    {
        var appName = p.GetProperty("appName").GetString() ?? "";
        var focus = await AppFocusAsync(p);
        if (!focus.Item1) return focus;

        var waitMs = p.TryGetProperty("waitMs", out var wait) ? Math.Max(100, (int)wait.GetDouble()) : 500;
        await Task.Delay(waitMs);
        return FindProcessesFor(appName).Any(proc => !proc.HasExited && proc.MainWindowHandle != IntPtr.Zero)
            ? (true, null)
            : (false, $"Focused '{appName}', but no visible matching window could be verified");
    }

    private static async Task<(bool, string?)> WindowFocusByTitleAsync(JsonElement p, bool verify)
    {
        var title = p.TryGetProperty("title", out var t) ? t.GetString() ?? "" : "";
        if (string.IsNullOrWhiteSpace(title)) return (false, "Window title is required");

        var match = FindWindowProcessByTitle(title);
        if (match == null) return (false, $"Window not found: {title}");
        SetForegroundWindow(match.MainWindowHandle);

        if (!verify) return (true, null);
        var waitMs = p.TryGetProperty("waitMs", out var wait) ? Math.Max(100, (int)wait.GetDouble()) : 500;
        await Task.Delay(waitMs);
        return FindWindowProcessByTitle(title) != null
            ? (true, null)
            : (false, $"Focused '{title}', but verification failed");
    }

    private static string ResolveAppLaunchTarget(string? appName, string? appPath)
    {
        if (!string.IsNullOrWhiteSpace(appPath) && File.Exists(appPath)) return appPath;

        var raw = (appName ?? appPath ?? "").Trim();
        if (string.IsNullOrWhiteSpace(raw)) return raw;

        foreach (var candidate in LaunchCandidates(raw))
        {
            var appPaths = FindInAppPaths(candidate);
            if (!string.IsNullOrWhiteSpace(appPaths)) return appPaths;
            if (File.Exists(candidate)) return candidate;
        }

        var shortcut = FindStartMenuShortcut(raw);
        if (!string.IsNullOrWhiteSpace(shortcut)) return shortcut;

        var known = FindKnownInstallPath(raw);
        if (!string.IsNullOrWhiteSpace(known)) return known;

        return LaunchCandidates(raw).FirstOrDefault() ?? raw;
    }

    private static IEnumerable<string> LaunchCandidates(string appName)
    {
        var n = NormalizeAppName(appName);
        var aliases = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            ["chrome"] = new[] { "chrome.exe", "chrome", "Google Chrome" },
            ["googlechrome"] = new[] { "chrome.exe", "chrome", "Google Chrome" },
            ["google chrome"] = new[] { "chrome.exe", "chrome", "Google Chrome" },
            ["edge"] = new[] { "msedge.exe", "msedge", "Microsoft Edge" },
            ["microsoftedge"] = new[] { "msedge.exe", "msedge", "Microsoft Edge" },
            ["microsoft edge"] = new[] { "msedge.exe", "msedge", "Microsoft Edge" },
            ["vscode"] = new[] { "Code.exe", "code", "Visual Studio Code" },
            ["vs code"] = new[] { "Code.exe", "code", "Visual Studio Code" },
            ["visualstudiocode"] = new[] { "Code.exe", "code", "Visual Studio Code" },
            ["visual studio code"] = new[] { "Code.exe", "code", "Visual Studio Code" },
            ["notepad"] = new[] { "notepad.exe", "notepad" },
            ["calculator"] = new[] { "calc.exe", "calc" },
            ["camera"] = new[] { "microsoft.windows.camera:", "Camera" },
            ["webcam"] = new[] { "microsoft.windows.camera:", "Camera" },
            ["windows camera"] = new[] { "microsoft.windows.camera:", "Camera" },
            ["terminal"] = new[] { "wt.exe", "wt", "Windows Terminal" },
            ["powershell"] = new[] { "powershell.exe", "pwsh.exe", "powershell" },
            ["spotify"] = new[] { "Spotify.exe", "spotify", "Spotify" },
        };

        if (aliases.TryGetValue(n, out var aliased))
        {
            foreach (var item in aliased) yield return item;
        }

        yield return appName;
        if (!appName.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) yield return appName + ".exe";
    }

    private static IEnumerable<string> ProcessNamesFor(string appName)
    {
        foreach (var candidate in LaunchCandidates(appName))
        {
            var file = Path.GetFileNameWithoutExtension(candidate);
            if (!string.IsNullOrWhiteSpace(file)) yield return file;
        }
    }

    private static IEnumerable<Process> FindProcessesFor(string appName)
    {
        var names = ProcessNamesFor(appName).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        foreach (var process in Process.GetProcesses())
        {
            if (process.HasExited) continue;
            var processName = "";
            var title = "";
            try
            {
                processName = process.ProcessName;
                title = process.MainWindowTitle ?? "";
            }
            catch { continue; }

            if (names.Any(n => string.Equals(n, processName, StringComparison.OrdinalIgnoreCase)))
                yield return process;
            else if (!string.IsNullOrWhiteSpace(title) && title.Contains(appName, StringComparison.OrdinalIgnoreCase))
                yield return process;
        }
    }

    private static Process? FindWindowProcessByTitle(string title)
    {
        return Process.GetProcesses()
            .Where(proc => {
                try
                {
                    return !proc.HasExited
                        && proc.MainWindowHandle != IntPtr.Zero
                        && !string.IsNullOrWhiteSpace(proc.MainWindowTitle)
                        && proc.MainWindowTitle.Contains(title, StringComparison.OrdinalIgnoreCase);
                }
                catch { return false; }
            })
            .OrderByDescending(proc => {
                try { return proc.MainWindowTitle.Length; }
                catch { return 0; }
            })
            .FirstOrDefault();
    }

    private static string NormalizeAppName(string value) =>
        value.ToLowerInvariant().Replace("-", " ").Replace("_", " ").Trim();

    private static string? FindInAppPaths(string executable)
    {
        var exe = executable.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? executable : executable + ".exe";
        foreach (var root in new[] { Registry.CurrentUser, Registry.LocalMachine })
        {
            using var key = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exe);
            var value = key?.GetValue(null) as string;
            if (!string.IsNullOrWhiteSpace(value) && File.Exists(value)) return value;
        }
        return null;
    }

    private static string? FindStartMenuShortcut(string appName)
    {
        var needle = NormalizeAppName(appName).Replace(" ", "");
        var roots = new[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.StartMenu),
            Environment.GetFolderPath(Environment.SpecialFolder.CommonStartMenu),
        }.Where(Directory.Exists);

        foreach (var root in roots)
        {
            try
            {
                var match = Directory.EnumerateFiles(root, "*.lnk", SearchOption.AllDirectories)
                    .FirstOrDefault(path => NormalizeAppName(Path.GetFileNameWithoutExtension(path)).Replace(" ", "").Contains(needle));
                if (!string.IsNullOrWhiteSpace(match)) return match;
            }
            catch { }
        }
        return null;
    }

    private static string? FindKnownInstallPath(string appName)
    {
        var n = NormalizeAppName(appName).Replace(" ", "");
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        var candidates = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            ["chrome"] = new[] {
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe"),
            },
            ["googlechrome"] = new[] {
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe"),
            },
            ["vscode"] = new[] {
                Path.Combine(local, "Programs", "Microsoft VS Code", "Code.exe"),
                Path.Combine(pf, "Microsoft VS Code", "Code.exe"),
            },
            ["visualstudiocode"] = new[] {
                Path.Combine(local, "Programs", "Microsoft VS Code", "Code.exe"),
                Path.Combine(pf, "Microsoft VS Code", "Code.exe"),
            },
        };
        return candidates.TryGetValue(n, out var paths) ? paths.FirstOrDefault(File.Exists) : null;
    }

    // ── Scroll ─────────────────────────────────────────────────────────────────

    private static async Task<(bool, string?)> ScrollAsync(JsonElement p)
    {
        var point = ReadScreenPoint(p);
        if (!point.Ok) return (false, point.Error);

        var direction = p.TryGetProperty("direction", out var d) ? d.GetString() : "down";
        var amount    = p.TryGetProperty("amount", out var a) ? (int)a.GetDouble() : 300;
        var ticks     = Math.Max(1, amount / 120); // WHEEL_DELTA = 120

        await SmoothMoveToAsync(point.X, point.Y, ReadInt(p, "durationMs", 90));
        ClickFeedbackOverlay.ShowAt(point.X, point.Y, ClickFeedbackKind.Scroll);
        const uint MOUSEEVENTF_WHEEL = 0x0800;
        for (int i = 0; i < ticks; i++)
        {
            mouse_event(MOUSEEVENTF_WHEEL, point.X, point.Y, direction == "up" ? 120 : -120, IntPtr.Zero);
            await Task.Delay(18);
        }

        return (true, null);
    }

    // ── Clipboard ──────────────────────────────────────────────────────────────

    private Task<(bool, string?)> ClipboardReadAsync()
    {
        var text = ClipboardGet();
        _ = _client.SendAsync("clipboard_update", new { text });
        return Task.FromResult<(bool, string?)>((true, null));
    }

    private static Task<(bool, string?)> ClipboardWriteAsync(JsonElement p)
    {
        var text = p.TryGetProperty("text", out var t) ? t.GetString() ?? "" : "";
        ClipboardSet(text);
        return Task.FromResult<(bool, string?)>((true, null));
    }

    private static string ClipboardGet()
    {
        string text = "";
        var thread = new Thread(() => { try { text = System.Windows.Clipboard.GetText(); } catch { } });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start(); thread.Join(200);
        return text;
    }

    private static void ClipboardSet(string text)
    {
        var thread = new Thread(() => { try { System.Windows.Clipboard.SetText(text); } catch { } });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start(); thread.Join(200);
    }

    // ── Key maps ───────────────────────────────────────────────────────────────

    const ushort VK_CONTROL = 0x11, VK_SHIFT = 0x10, VK_MENU = 0x12, VK_LWIN = 0x5B, VK_V = 0x56;

    private static readonly Dictionary<string, ushort> ModMap = new()
    {
        ["ctrl"] = VK_CONTROL, ["control"] = VK_CONTROL,
        ["shift"] = VK_SHIFT,
        ["alt"]   = VK_MENU,
        ["cmd"]   = VK_LWIN, ["win"] = VK_LWIN,
    };

    private static readonly Dictionary<string, ushort> KeyMap = new()
    {
        ["enter"]     = 0x0D, ["return"] = 0x0D,
        ["tab"]       = 0x09, ["escape"] = 0x1B, ["esc"] = 0x1B,
        ["space"]     = 0x20, ["backspace"] = 0x08, ["delete"] = 0x2E,
        ["left"]      = 0x25, ["up"] = 0x26, ["right"] = 0x27, ["down"] = 0x28,
        ["v"]         = VK_V,
        ["a"]         = 0x41, ["c"] = 0x43, ["x"] = 0x58, ["z"] = 0x5A,
        ["f5"]        = 0x74, ["f12"] = 0x7B,
    };
}
