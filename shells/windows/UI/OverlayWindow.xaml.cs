using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;
using Marrow.Brain;
using Marrow.Context;
using Marrow.Services;
using Color = System.Windows.Media.Color;

namespace Marrow.UI;

public sealed partial class OverlayWindow : Window
{
    private readonly BrainClient _client = BrainClient.Instance;
    private bool _isBusy;
    private bool _hasResponse;
    private bool _userScrolled;
    private bool _awaitingConfirmation;
    private string _responseText = "";
    private readonly List<string> _history = new();
    private int _historyIndex = -1;
    private readonly ProactiveBanner _banner = new();
    // Proactive events that arrived while the agent was streaming — shown after done
    private readonly Queue<BrainEvent.ProactiveSurface> _pendingProactives = new();

    // Thinking-dot animation
    private DispatcherTimer? _dotTimer;
    private int _dotStep;

    // Mic pulse animation
    private DispatcherTimer? _micTimer;
    private bool _micPulseOn;

    [DllImport("user32.dll")] private static extern bool RegisterHotKey(nint hWnd, int id, uint fsModifiers, uint vk);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(nint hWnd, int id);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT lpPoint);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    private const uint MOD_CONTROL = 0x0002;
    private const uint MOD_SHIFT   = 0x0004;
    private const uint VK_SPACE    = 0x20;
    private const int  HOTKEY_ID   = 9000;
    private const int  WM_HOTKEY   = 0x0312;

    public OverlayWindow()
    {
        InitializeComponent();
        ResponseScroll.ScrollChanged += ResponseScroll_ScrollChanged;
        StartEventLoop();

        // Subscribe to mic state from AudioCapture
        AudioCapture.ListeningStateChanged += OnListeningStateChanged;
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        var hwnd = new WindowInteropHelper(this).Handle;
        HwndSource.FromHwnd(hwnd)?.AddHook(WndProc);
        RegisterHotKey(hwnd, HOTKEY_ID, MOD_CONTROL | MOD_SHIFT, VK_SPACE);
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WM_HOTKEY && wParam.ToInt32() == HOTKEY_ID)
        {
            Dispatcher.BeginInvoke(() =>
            {
                if (Visibility == Visibility.Visible) AnimateOut();
                else ShowAndFocus();
            });
            handled = true;
        }
        return IntPtr.Zero;
    }

    public void ShowAndFocus()
    {
        PositionNearCursor();
        Show();
        AnimateIn();
        Activate();
        InputBox.Focus();
    }

    private void PositionNearCursor()
    {
        UpdateLayout();
        var work = SystemParameters.WorkArea;

        // Get the physical cursor position and convert to logical (WPF) coordinates
        double dpiScale = GetDpiScale();
        GetCursorPos(out var pt);
        double cursorX = pt.X / dpiScale;
        double cursorY = pt.Y / dpiScale;

        // Place the overlay 12px below and centered on the cursor
        double x = cursorX - ActualWidth / 2;
        double y = cursorY + 20;

        // Clamp to work area so it never goes off screen
        x = Math.Max(work.Left + 8, Math.Min(x, work.Right  - ActualWidth  - 8));
        y = Math.Max(work.Top  + 8, Math.Min(y, work.Bottom - ActualHeight - 8));

        // If too close to bottom, flip above the cursor
        if (y + ActualHeight > work.Bottom - 8)
            y = cursorY - ActualHeight - 12;

        Left = x;
        Top  = y;
    }

    private double GetDpiScale()
    {
        var source = PresentationSource.FromVisual(this);
        return source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
    }

    // ── Entry / exit animations ────────────────────────────────────────────────

    private void AnimateIn()
    {
        RootBorder.Opacity = 0;
        RootScale.ScaleX = 0.94;
        RootScale.ScaleY = 0.94;

        var dur = new Duration(TimeSpan.FromMilliseconds(140));
        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };

        var opacity = new DoubleAnimation(0, 1, dur) { EasingFunction = ease };
        var sx      = new DoubleAnimation(0.94, 1.0, dur) { EasingFunction = ease };
        var sy      = new DoubleAnimation(0.94, 1.0, dur) { EasingFunction = ease };

        RootBorder.BeginAnimation(OpacityProperty, opacity);
        RootScale.BeginAnimation(ScaleTransform.ScaleXProperty, sx);
        RootScale.BeginAnimation(ScaleTransform.ScaleYProperty, sy);
    }

    private void AnimateOut()
    {
        var dur = new Duration(TimeSpan.FromMilliseconds(110));
        var ease = new CubicEase { EasingMode = EasingMode.EaseIn };

        var opacity = new DoubleAnimation(1, 0, dur) { EasingFunction = ease };
        var sx      = new DoubleAnimation(1.0, 0.96, dur) { EasingFunction = ease };
        var sy      = new DoubleAnimation(1.0, 0.96, dur) { EasingFunction = ease };

        opacity.Completed += (_, _) => Hide();
        RootBorder.BeginAnimation(OpacityProperty, opacity);
        RootScale.BeginAnimation(ScaleTransform.ScaleXProperty, sx);
        RootScale.BeginAnimation(ScaleTransform.ScaleYProperty, sy);
    }

    // ── Drag to move ───────────────────────────────────────────────────────────

    protected override void OnMouseLeftButtonDown(System.Windows.Input.MouseButtonEventArgs e)
    {
        base.OnMouseLeftButtonDown(e);
        if (e.OriginalSource is System.Windows.Controls.TextBox ||
            e.OriginalSource is System.Windows.Controls.Button) return;
        try { DragMove(); } catch { }
    }

    // ── Dismiss on click-away ──────────────────────────────────────────────────

    protected override void OnDeactivated(EventArgs e)
    {
        base.OnDeactivated(e);
        if (!_isBusy && !_hasResponse) AnimateOut();
    }

    // ── Input focus border highlight ───────────────────────────────────────────

    private void InputBox_GotFocus(object sender, RoutedEventArgs e)
        => InputBorder.BorderBrush = new SolidColorBrush(Color.FromRgb(0x4A, 0x4A, 0x4F));

    private void InputBox_LostFocus(object sender, RoutedEventArgs e)
        => InputBorder.BorderBrush = new SolidColorBrush(Color.FromRgb(0x2A, 0x2A, 0x2C));

    // ── Mic listening indicator ────────────────────────────────────────────────

    private void OnListeningStateChanged(bool isListening)
    {
        Dispatcher.BeginInvoke(() =>
        {
            if (isListening)
            {
                MicIcon.Visibility = Visibility.Collapsed;
                MicDot.Visibility  = Visibility.Visible;
                StartMicPulse();
            }
            else
            {
                StopMicPulse();
                MicDot.Visibility  = Visibility.Collapsed;
                MicIcon.Visibility = Visibility.Visible;
            }
        });
    }

    private void StartMicPulse()
    {
        if (_micTimer != null) return;
        _micPulseOn = true;
        _micTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(300) };
        _micTimer.Tick += (_, _) =>
        {
            _micPulseOn = !_micPulseOn;
            MicDotBrush.Color = _micPulseOn
                ? Color.FromRgb(0xFF, 0x44, 0x44)
                : Color.FromRgb(0x88, 0x22, 0x22);
        };
        _micTimer.Start();
    }

    private void StopMicPulse()
    {
        _micTimer?.Stop();
        _micTimer = null;
    }

    // ── Keyboard ───────────────────────────────────────────────────────────────

    private void InputBox_KeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        switch (e.Key)
        {
            case Key.Enter when Keyboard.Modifiers == ModifierKeys.None:
                e.Handled = true;
                Submit();
                break;

            case Key.Escape:
                if (_isBusy)
                {
                    e.Handled = true;
                    StopGeneration();
                }
                else
                {
                    _hasResponse = false;
                    AnimateOut();
                }
                break;

            case Key.Up when string.IsNullOrEmpty(InputBox.Text):
                e.Handled = true;
                NavigateHistory(1);
                break;

            case Key.Down when !string.IsNullOrEmpty(InputBox.Text) && _historyIndex > 0:
                e.Handled = true;
                NavigateHistory(-1);
                break;
        }
    }

    private void NavigateHistory(int delta)
    {
        if (_history.Count == 0) return;
        _historyIndex = Math.Clamp(_historyIndex + delta, 0, _history.Count - 1);
        InputBox.Text = _history[_history.Count - 1 - _historyIndex];
        InputBox.CaretIndex = InputBox.Text.Length;
    }

    private void SendButton_Click(object sender, RoutedEventArgs e) => Submit();

    private void StopButton_Click(object sender, RoutedEventArgs e) => StopGeneration();

    private void ProceedButton_Click(object sender, RoutedEventArgs e)
    {
        _awaitingConfirmation = false;
        ConfirmRow.Visibility = Visibility.Collapsed;
        SetResponseText("");
        ShowStatusRow(thinking: true);
        SetBusy(true);
        _ = _client.SendMessageAsync("yes, proceed");
    }

    private void CancelConfirmButton_Click(object sender, RoutedEventArgs e)
    {
        _awaitingConfirmation = false;
        ConfirmRow.Visibility = Visibility.Collapsed;
        _hasResponse = false;
        AnimateOut();
    }

    private void StopGeneration()
    {
        AudioPlayer.Stop();
        ShowStatusRow(thinking: false, toolName: "stopped");
        SetBusy(false);
        _ = _client.StopGenerationAsync();
    }

    // ── Submit ─────────────────────────────────────────────────────────────────

    private void Submit()
    {
        var text = InputBox.Text.Trim();
        if (string.IsNullOrEmpty(text) || _isBusy) return;

        _history.Add(text);
        if (_history.Count > 50) _history.RemoveAt(0);
        _historyIndex = -1;

        InputBox.Text = "";
        QueryLabel.Text = text;
        SetResponseText("");
        _hasResponse = false;
        _awaitingConfirmation = false;
        _userScrolled = false;
        ConfirmRow.Visibility = Visibility.Collapsed;
        ShowResponsePanel(false);
        ShowStatusRow(thinking: true);
        SetBusy(true);
        _ = _client.SendMessageAsync(text);
    }

    // ── Brain event loop ───────────────────────────────────────────────────────

    private void StartEventLoop()
    {
        _ = Task.Run(async () =>
        {
            await foreach (var evt in _client.Events.ReadAllAsync())
            {
                if (TryHandleBackgroundEvent(evt)) continue;
                _ = Dispatcher.BeginInvoke(() => HandleEvent(evt));
            }
        });
    }

    private bool TryHandleBackgroundEvent(BrainEvent evt)
    {
        switch (evt)
        {
            case BrainEvent.TtsChunk tts:
                AudioPlayer.PlayWav(tts.Data);
                return true;

            case BrainEvent.TtsDone done:
                if (done.Cancelled) AudioPlayer.Stop();
                return true;

            case BrainEvent.AutomationAction action:
                _ = Task.Run(async () =>
                {
                    using var doc = System.Text.Json.JsonDocument.Parse(action.PayloadJson);
                    await new AutomationExecutor().ExecuteAsync(doc.RootElement);
                });
                return true;

            case BrainEvent.ScreenshotRequest req:
                HandleScreenshotRequest(req);
                return true;

            default:
                return false;
        }
    }

    private void HandleScreenshotRequest(BrainEvent.ScreenshotRequest req)
    {
        _ = Task.Run(async () =>
        {
            var sw = Stopwatch.StartNew();
            using var capture = new ScreenCapture();
            var (b64, w, h) = await capture.CaptureAsync(req.WithGrid, req.GridColumns, req.GridRows, req.Quality, req.MaxDimension);
            var ocrSource = b64;
            string ocrText = "";
            if (req.IncludeOcr && req.WithGrid)
            {
                var (rawB64, _, _) = await capture.CaptureAsync(false, req.GridColumns, req.GridRows, req.Quality, req.MaxDimension);
                ocrSource = rawB64;
            }
            if (req.IncludeOcr)
            {
                var png = Convert.FromBase64String(ocrSource);
                ocrText = await OcrHelper.ExtractTextAsync(png);
            }
            PerfLog.Write("windows.screenshot", new
            {
                req.RequestId,
                req.Quality,
                req.WithGrid,
                req.IncludeOcr,
                width = w,
                height = h,
                base64Chars = b64.Length,
                ocrChars = ocrText.Length,
                durationMs = sw.ElapsedMilliseconds
            });
            await _client.SendAsync("screenshot_response",
                new { requestId = req.RequestId, data = b64, width = w, height = h, ocrText, gridAnnotated = req.WithGrid });
            MemoryGuard.NoteLargeTransfer(b64.Length + ocrSource.Length + ocrText.Length);
        });
    }

    private void HandleEvent(BrainEvent evt)
    {
        switch (evt)
        {
            case BrainEvent.AssistantChunk chunk:
                if (!_hasResponse)
                {
                    _hasResponse = true;
                    ShowResponsePanel(true);
                    ShowStatusRow(thinking: false);
                    // Pop overlay for voice-triggered responses
                    if (Visibility != Visibility.Visible) ShowAndFocus();
                }
                AppendResponseText(chunk.Delta);
                if (!_userScrolled) ScrollResponseToBottom();
                break;

            case BrainEvent.AssistantDone done:
                // Server final text is sanitized; replace streamed draft if cleanup changed it.
                if (!string.IsNullOrWhiteSpace(done.Text) && _responseText.Trim() != done.Text.Trim())
                {
                    SetResponseText(done.Text);
                    _hasResponse = true;
                    ShowResponsePanel(true);
                }
                SetBusy(false);
                ShowStatusRow(thinking: false);
                if (!_userScrolled) ScrollResponseToBottom();
                // Flush any proactives that arrived during streaming
                if (_pendingProactives.Count > 0)
                {
                    var queued = _pendingProactives.ToArray();
                    _pendingProactives.Clear();
                    _ = Task.Delay(1500).ContinueWith(_ =>
                        Dispatcher.BeginInvoke(() =>
                        {
                            foreach (var p in queued) SurfaceProactive(p);
                        }));
                }
                break;

            case BrainEvent.ToolStart start:
                ShowStatusRow(thinking: false, toolName: FriendlyToolText(start));
                break;

            case BrainEvent.ToolDone:
                if (_isBusy) ShowStatusRow(thinking: true);
                break;

            case BrainEvent.PresenceUpdate presence:
                if (!string.IsNullOrWhiteSpace(presence.Detail) && (_isBusy || presence.Mode == "waiting_for_approval" || presence.Mode == "blocked"))
                {
                    ShowStatusRow(thinking: false, toolName: presence.Detail);
                    if (presence.Mode == "waiting_for_approval" && Visibility != Visibility.Visible) ShowAndFocus();
                }
                break;

            case BrainEvent.ProactiveSurface surface:
                if (_isBusy)
                {
                    // Never overwrite a streaming response — queue for after done
                    _pendingProactives.Enqueue(surface);
                    break;
                }
                SurfaceProactive(surface);
                break;

            case BrainEvent.TtsChunk tts:
                AudioPlayer.PlayWav(tts.Data);
                break;

            case BrainEvent.TtsDone done:
                if (done.Cancelled) AudioPlayer.Stop();
                break;

            case BrainEvent.AutomationAction action:
                _ = Task.Run(async () =>
                {
                    using var doc = System.Text.Json.JsonDocument.Parse(action.PayloadJson);
                    await new AutomationExecutor().ExecuteAsync(doc.RootElement);
                });
                break;

            case BrainEvent.ScreenshotRequest req:
                HandleScreenshotRequest(req);
                break;

            case BrainEvent.StatusUpdate status:
                if (!string.IsNullOrEmpty(status.Text) && !_isBusy)
                {
                    StatusRow.Visibility    = Visibility.Visible;
                    ThinkingDots.Visibility = Visibility.Collapsed;
                    StatusLabel.Text        = status.Text;
                    StatusLabel.Visibility  = Visibility.Visible;
                    // Pop overlay for any voice activity
                    if (Visibility != Visibility.Visible) ShowAndFocus();
                }
                break;

            case BrainEvent.Disconnected:
                ShowStatusRow(thinking: false, toolName: "brain offline, reconnecting");
                SetBusy(false);
                break;

            case BrainEvent.Connected:
                if (!_isBusy) ShowStatusRow(thinking: false);
                break;

            case BrainEvent.Error error:
                if (!_hasResponse)
                {
                    _hasResponse = true;
                    ShowResponsePanel(true);
                }
                SetResponseText($"Error: {error.Message}");
                ShowStatusRow(thinking: false);
                SetBusy(false);
                break;

            case BrainEvent.CardFlow flow:
                _ = Task.Run(() =>
                {
                    using var doc    = System.Text.Json.JsonDocument.Parse(flow.PayloadJson);
                    var root   = doc.RootElement;
                    var flowId = root.TryGetProperty("flowId", out var fi) ? fi.GetString() ?? "" : "";
                    var topic  = root.TryGetProperty("topic",  out var tp) ? tp.GetString() ?? ""  : "";
                    var anchor = root.TryGetProperty("anchor", out var an) ? an.GetString() ?? "cursor" : "cursor";
                    var style  = root.TryGetProperty("style",  out var st) ? st.GetString() ?? "tooltip" : "tooltip";
                    var steps  = root.TryGetProperty("steps",  out var se) ? se.GetRawText() : "[]";
                    var targetX = ReadOptionalDouble(root, "targetX", "anchorX", "x");
                    var targetY = ReadOptionalDouble(root, "targetY", "anchorY", "y");
                    Dispatcher.BeginInvoke(() =>
                    {
                        var win = new CardWindow(flowId, topic, steps, anchor, style, targetX, targetY);
                        win.Show();
                    });
                });
                break;
        }
    }

    // ── Helpers ────────────────────────────────────────────────────────────────

    private static double? ReadOptionalDouble(System.Text.Json.JsonElement root, params string[] keys)
    {
        foreach (var key in keys)
        {
            if (!root.TryGetProperty(key, out var value)) continue;
            if (value.ValueKind == System.Text.Json.JsonValueKind.Number && value.TryGetDouble(out var n)) return n;
            if (value.ValueKind == System.Text.Json.JsonValueKind.String && double.TryParse(value.GetString(), out n)) return n;
        }
        return null;
    }

    private void ShowProactive(BrainEvent.ProactiveSurface surface)
    {
        QueryLabel.Text = "";
        SetResponseText(surface.Text);
        _hasResponse = true;
        _awaitingConfirmation = surface.RequiresConfirmation;
        ConfirmRow.Visibility = surface.RequiresConfirmation ? Visibility.Visible : Visibility.Collapsed;
        ShowResponsePanel(true);
        ShowStatusRow(thinking: false);
        if (Visibility != Visibility.Visible) ShowAndFocus();
    }

    private void SurfaceProactive(BrainEvent.ProactiveSurface surface)
    {
        if (string.IsNullOrWhiteSpace(surface.Text)) return;
        _banner.Show(
            surface.Text,
            surface.RequiresConfirmation,
            onAccept: surface.RequiresConfirmation ? () => ShowProactive(surface) : null,
            onOpen: () => ShowProactive(surface),
            topic: surface.Topic,
            targetX: surface.TargetX,
            targetY: surface.TargetY);
    }

    private void ShowResponsePanel(bool show)
    {
        ResponsePanel.Visibility = show ? Visibility.Visible  : Visibility.Collapsed;
        Separator.Visibility     = show ? Visibility.Visible  : Visibility.Collapsed;
    }

    private void ShowStatusRow(bool thinking, string? toolName = null)
    {
        if (!thinking && toolName == null)
        {
            StopDotAnimation();
            StatusRow.Visibility    = Visibility.Collapsed;
            ThinkingDots.Visibility = Visibility.Collapsed;
            StatusLabel.Visibility  = Visibility.Collapsed;
            return;
        }

        StatusRow.Visibility = Visibility.Visible;

        if (thinking)
        {
            ThinkingDots.Visibility = Visibility.Visible;
            StatusLabel.Visibility  = Visibility.Collapsed;
            StartDotAnimation();
        }
        else
        {
            StopDotAnimation();
            ThinkingDots.Visibility = Visibility.Collapsed;
            StatusLabel.Text        = toolName ?? "";
            StatusLabel.Visibility  = Visibility.Visible;
        }
    }

    private static string FriendlyToolText(BrainEvent.ToolStart start)
    {
        if (!string.IsNullOrWhiteSpace(start.Display)) return start.Display;
        return start.Name.Replace("_", " ") + "...";
    }

    private void SetResponseText(string text)
    {
        _responseText = text;
        ResponseFormatter.Render(ResponseBody, _responseText);
    }

    private void AppendResponseText(string delta)
    {
        _responseText += delta;
        ResponseFormatter.Render(ResponseBody, _responseText);
    }

    private void SetBusy(bool busy)
    {
        _isBusy = busy;
        StopButton.Visibility = busy ? Visibility.Visible   : Visibility.Collapsed;
        SendButton.Visibility  = busy ? Visibility.Collapsed : Visibility.Visible;
    }

    private void ScrollResponseToBottom()
    {
        ResponseScroll.UpdateLayout();
        ResponseScroll.ScrollToVerticalOffset(ResponseScroll.ScrollableHeight);
    }

    private void ResponseScroll_ScrollChanged(object sender, System.Windows.Controls.ScrollChangedEventArgs e)
    {
        if (e.ExtentHeightChange == 0)
            _userScrolled = ResponseScroll.VerticalOffset < ResponseScroll.ScrollableHeight - 2;
    }

    // ── Thinking dot animation ─────────────────────────────────────────────────

    private void StartDotAnimation()
    {
        if (_dotTimer != null) return;
        _dotStep = 0;
        _dotTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(180) };
        _dotTimer.Tick += DotTick;
        _dotTimer.Start();
    }

    private void StopDotAnimation()
    {
        _dotTimer?.Stop();
        _dotTimer = null;
        SetDotColor(Dot1Brush, false);
        SetDotColor(Dot2Brush, false);
        SetDotColor(Dot3Brush, false);
    }

    private void DotTick(object? sender, EventArgs e)
    {
        _dotStep = (_dotStep + 1) % 6;
        SetDotColor(Dot1Brush, _dotStep == 0 || _dotStep == 1);
        SetDotColor(Dot2Brush, _dotStep == 1 || _dotStep == 2);
        SetDotColor(Dot3Brush, _dotStep == 2 || _dotStep == 3);
    }

    private static void SetDotColor(SolidColorBrush brush, bool active)
        => brush.Color = active
            ? Color.FromRgb(0x7C, 0x7C, 0xFF)
            : Color.FromRgb(0x40, 0x40, 0x44);

    // ── Cleanup ────────────────────────────────────────────────────────────────

    protected override void OnClosed(EventArgs e)
    {
        _dotTimer?.Stop();
        _micTimer?.Stop();
        AudioCapture.ListeningStateChanged -= OnListeningStateChanged;
        var hwnd = new WindowInteropHelper(this).Handle;
        UnregisterHotKey(hwnd, HOTKEY_ID);
        base.OnClosed(e);
    }
}
