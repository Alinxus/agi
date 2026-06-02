// Accessibility observer — uses UI Automation to get real-time semantic context.
// Fires events on focus change, text selection, window title change, URL bar change.
// Also extracts all visible text from the focused window (OCR-equivalent via UIA).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Windows.Automation;
using Marrow.Brain;
using Marrow.Services;

namespace Marrow.Context;

public sealed class AccessibilityObserver : IDisposable
{
    private readonly BrainClient _client = BrainClient.Instance;
    private AutomationFocusChangedEventHandler? _focusHandler;
    private string _lastApp = "";
    private string _lastWindowTitle = "";
    private string _lastSelectedText = "";
    private string _lastUrl = "";
    private string _lastWindows = "";
    private string _lastWindowText = "";
    private string _lastActiveFile = "";
    private System.Threading.Timer? _pollTimer;
    private int _pollCount;
    private int _extractingWindowText;
    private DateTime _lastOcrAt = DateTime.MinValue;

    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);
    private const int SM_CXSCREEN = 0, SM_CYSCREEN = 1;

    public void Start()
    {
        _focusHandler = OnFocusChanged;
        Automation.AddAutomationFocusChangedEventHandler(_focusHandler);
        var interval = PerfLog.LowPowerMode ? 3000 : 1000;
        _pollTimer = new System.Threading.Timer(_ => Poll(), null, 0, interval);
    }

    public void Stop()
    {
        _pollTimer?.Dispose();
        if (_focusHandler is not null)
            Automation.RemoveAutomationFocusChangedEventHandler(_focusHandler);
    }

    // ── Event handlers ─────────────────────────────────────────────────────────

    private void OnFocusChanged(object sender, AutomationFocusChangedEventArgs e)
    {
        try
        {
            if (sender is not AutomationElement focused) return;

            var procId = focused.Current.ProcessId;
            var procName = GetProcessName(procId);
            if (!string.IsNullOrEmpty(procName) && procName != _lastApp)
            {
                _lastApp = procName;
                _ = _client.SendContextUpdateAsync("app_focus", procName);
            }

            var window = GetWindow(focused);
            var title = window?.Current.Name ?? "";
            if (!string.IsNullOrEmpty(title) && title != _lastWindowTitle)
            {
                _lastWindowTitle = title;
                _ = _client.SendContextUpdateAsync("window_title", title);

                // Extract active file path from window title
                var activeFile = ExtractActiveFile(title);
                if (!string.IsNullOrEmpty(activeFile) && activeFile != _lastActiveFile)
                {
                    _lastActiveFile = activeFile;
                    _ = _client.SendContextUpdateAsync("active_file", activeFile);
                }
            }
        }
        catch (ElementNotAvailableException) { }
    }

    private void Poll()
    {
        _pollCount++;

        // Screen resolution — once on startup, then every 60 polls (30s)
        if (_pollCount == 1 || _pollCount % 60 == 0)
        {
            var w = GetSystemMetrics(SM_CXSCREEN);
            var h = GetSystemMetrics(SM_CYSCREEN);
            if (w > 0 && h > 0)
                _ = _client.SendContextUpdateAsync("screen_resolution", $"{w}x{h}");
        }

        // Open windows — every 10 polls (5s)
        if (_pollCount % 10 == 0)
        {
            try
            {
                var windows = Process.GetProcesses()
                    .Where(p => !string.IsNullOrWhiteSpace(p.MainWindowTitle)
                                && p.MainWindowHandle != IntPtr.Zero)
                    .Select(p => p.ProcessName)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .OrderBy(n => n)
                    .ToList();

                var json = JsonSerializer.Serialize(windows);
                if (json != _lastWindows)
                {
                    _lastWindows = json;
                    _ = _client.SendContextUpdateAsync("open_windows", json);
                }
            }
            catch { }
        }

        // Window text extraction — every 6 polls (3s), on background thread
        if (_pollCount % 10 == 0 && Interlocked.Exchange(ref _extractingWindowText, 1) == 0)
        {
            _ = System.Threading.Tasks.Task.Run(ExtractWindowTextAsync);
        }

        try
        {
            var focused = AutomationElement.FocusedElement;
            if (focused is null) return;

            // Selected text via TextPattern
            if (focused.TryGetCurrentPattern(TextPattern.Pattern, out var patternObj)
                && patternObj is TextPattern textPattern)
            {
                var ranges = textPattern.GetSelection();
                if (ranges.Length > 0)
                {
                    var selected = ranges[0].GetText(2000).Trim();
                    if (!string.IsNullOrEmpty(selected) && selected != _lastSelectedText)
                    {
                        _lastSelectedText = selected;
                        _ = _client.SendContextUpdateAsync("selected_text", selected);
                    }
                }
            }

            // URL bar in browsers
            var url = ExtractBrowserUrl(focused);
            if (!string.IsNullOrEmpty(url) && url != _lastUrl)
            {
                _lastUrl = url;
                _ = _client.SendContextUpdateAsync("active_url", url);
            }
        }
        catch { }
    }

    // ── Window text extraction ─────────────────────────────────────────────────
    // First tries UIAutomation (fast, structured). Falls back to Windows OCR when
    // UIAutomation text is sparse — catches Chrome/Edge web content, PDFs, images, etc.

    private async System.Threading.Tasks.Task ExtractWindowTextAsync()
    {
        try
        {
            var focused = AutomationElement.FocusedElement;
            if (focused is null) return;

            var window = GetWindow(focused);
            if (window is null) return;

            // Skip Marrow's own overlay
            var procName = GetProcessName(window.Current.ProcessId);
            if (string.Equals(procName, "Marrow", StringComparison.OrdinalIgnoreCase)) return;

            // Try UIAutomation first
            var sb = new StringBuilder(4000);
            CollectText(window, sb, depth: 0, maxDepth: 8, maxChars: 3500);
            var uiaText = sb.ToString().Trim();
            uiaText = System.Text.RegularExpressions.Regex.Replace(uiaText, @"\n{3,}", "\n\n");
            uiaText = System.Text.RegularExpressions.Regex.Replace(uiaText, @"[ \t]{2,}", " ");

            string text = uiaText;

            // If UIAutomation returned very little (e.g. Chrome rendering web content),
            // fall back to Windows OCR on a screenshot
            if (!PerfLog.LowPowerMode && uiaText.Length < 120 && DateTime.UtcNow - _lastOcrAt > TimeSpan.FromSeconds(45))
            {
                try
                {
                    _lastOcrAt = DateTime.UtcNow;
                    var capture = new ScreenCapture();
                    var (b64, _, _) = await capture.CaptureAsync(false, 64, 36, "low", 1280);
                    var png = Convert.FromBase64String(b64);
                    var ocrText = await OcrHelper.ExtractTextAsync(png);
                    if (ocrText.Length > uiaText.Length)
                        text = ocrText;
                }
                catch { }
            }

            if (text.Length > 20 && text != _lastWindowText)
            {
                _lastWindowText = text;
                _ = _client.SendContextUpdateAsync("window_text", text);
            }
        }
        catch { }
        finally
        {
            Interlocked.Exchange(ref _extractingWindowText, 0);
        }
    }

    private static void CollectText(AutomationElement element, StringBuilder sb, int depth, int maxDepth, int maxChars)
    {
        if (sb.Length >= maxChars || depth > maxDepth) return;

        try
        {
            var ct = element.Current.ControlType;

            // Skip containers that don't carry text themselves
            if (ct == ControlType.Window || ct == ControlType.Pane ||
                ct == ControlType.Group  || ct == ControlType.Tab)
            {
                // Recurse into children
                var children = element.FindAll(TreeScope.Children, Condition.TrueCondition);
                foreach (AutomationElement child in children)
                {
                    CollectText(child, sb, depth + 1, maxDepth, maxChars);
                    if (sb.Length >= maxChars) return;
                }
                return;
            }

            // Extract text from value-bearing elements
            string? text = null;

            if (element.TryGetCurrentPattern(TextPattern.Pattern, out var tp) && tp is TextPattern textPat)
            {
                try { text = textPat.DocumentRange.GetText(500); }
                catch { }
            }

            if (string.IsNullOrWhiteSpace(text) &&
                element.TryGetCurrentPattern(ValuePattern.Pattern, out var vp) && vp is ValuePattern valPat)
            {
                text = valPat.Current.Value;
            }

            if (string.IsNullOrWhiteSpace(text))
            {
                text = element.Current.Name;
            }

            if (!string.IsNullOrWhiteSpace(text))
            {
                sb.AppendLine(text.Trim());
            }

            // Recurse into children
            var kids = element.FindAll(TreeScope.Children, Condition.TrueCondition);
            foreach (AutomationElement kid in kids)
            {
                CollectText(kid, sb, depth + 1, maxDepth, maxChars);
                if (sb.Length >= maxChars) return;
            }
        }
        catch (ElementNotAvailableException) { }
        catch { }
    }

    // ── Browser URL extraction ─────────────────────────────────────────────────

    private static string? ExtractBrowserUrl(AutomationElement focused)
    {
        var window = GetWindow(focused);
        if (window is null) return null;

        foreach (var id in new[] { "omnibox", "urlbar-input", "addressEditBox", "address" })
        {
            try
            {
                var bar = window.FindFirst(
                    TreeScope.Descendants,
                    new PropertyCondition(AutomationElement.AutomationIdProperty, id)
                );
                if (bar is not null
                    && bar.TryGetCurrentPattern(ValuePattern.Pattern, out var vp)
                    && vp is ValuePattern vPattern)
                {
                    var val = vPattern.Current.Value;
                    if (val.StartsWith("http", StringComparison.OrdinalIgnoreCase))
                        return val;
                }
            }
            catch { }
        }

        return null;
    }

    // ── Helpers ────────────────────────────────────────────────────────────────

    private static AutomationElement? GetWindow(AutomationElement element)
    {
        try
        {
            var walker = TreeWalker.ControlViewWalker;
            var current = element;
            while (current is not null)
            {
                if (current.Current.ControlType == ControlType.Window) return current;
                current = walker.GetParent(current);
            }
        }
        catch { }
        return null;
    }

    private static string GetProcessName(int processId)
    {
        try { return Process.GetProcessById(processId).ProcessName; }
        catch { return ""; }
    }

    // Extract the active file path/name from a window title.
    // Handles: VS Code, Acrobat, Word, Excel, Notepad, etc.
    private static string? ExtractActiveFile(string title)
    {
        if (string.IsNullOrWhiteSpace(title)) return null;

        // Known separators between filename and app name
        var appPrefixes = new[]
        {
            " - Adobe Acrobat", " — Adobe Acrobat",
            " - Microsoft Word", " — Microsoft Word",
            " - Microsoft Excel", " — Microsoft Excel",
            " - Microsoft PowerPoint", " — Microsoft PowerPoint",
            " - Notepad", " — Notepad",
            " - Notepad++",
            " - Visual Studio Code",
        };

        var candidate = title.Trim();
        foreach (var prefix in appPrefixes)
        {
            var idx = candidate.IndexOf(prefix, StringComparison.OrdinalIgnoreCase);
            if (idx > 0) { candidate = candidate[..idx].Trim().TrimStart('*').Trim(); break; }
        }

        // VS Code format: "filename.ts - folder - Visual Studio Code"
        // Take the first segment
        if (title.Contains(" - Visual Studio Code", StringComparison.OrdinalIgnoreCase))
        {
            var parts = candidate.Split(" - ");
            candidate = parts[0].Trim().TrimStart('●').Trim();
        }

        // Only return if it looks like a file (has an extension)
        if (System.IO.Path.HasExtension(candidate) && candidate.Length < 260
            && !candidate.Contains('\n') && !candidate.Contains('<'))
            return candidate;

        return null;
    }

    public void Dispose()
    {
        Stop();
        GC.SuppressFinalize(this);
    }
}
