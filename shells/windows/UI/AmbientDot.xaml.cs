using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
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
using WpfContextMenu = System.Windows.Controls.ContextMenu;
using WpfMenuItem = System.Windows.Controls.MenuItem;
using WpfSeparator = System.Windows.Controls.Separator;
using WpfBorder = System.Windows.Controls.Border;
using WpfButton = System.Windows.Controls.Button;
using WpfColumnDefinition = System.Windows.Controls.ColumnDefinition;
using WpfGrid = System.Windows.Controls.Grid;
using WpfStackPanel = System.Windows.Controls.StackPanel;
using WpfTextBlock = System.Windows.Controls.TextBlock;
using WpfFontFamily = System.Windows.Media.FontFamily;
using WpfHorizontalAlignment = System.Windows.HorizontalAlignment;

namespace Marrow.UI;

public sealed partial class AmbientDot : Window
{
    private readonly BrainClient _client = BrainClient.Instance;
    private bool _isBusy;
    private bool _hasResponse;
    private bool _userScrolled;
    private bool _isExpanded;
    private bool _inQuestion;
    private bool _quietResponse;
    private string _responseText = "";
    private string _pendingResponseDelta = "";
    private readonly List<string> _history = new();
    private readonly List<(string Role, string Text)> _transcript = new();
    private int _historyIndex = -1;
    private bool _historyVisible;
    private string? _resumedSessionId;
    private readonly CursorResponseOverlay _cursorResponseOverlay = new();
    private readonly DispatcherTimer _responseFlushTimer = new() { Interval = TimeSpan.FromMilliseconds(80) };

    // Anchor = screen position of the window's bottom-right corner (where the dot lives)
    private double _anchorX;
    private double _anchorY;

    // Drag state
    private bool _isDragging;
    private System.Windows.Point _dragScreenOrigin;
    private System.Windows.Point _dragWindowOrigin;

    // Dot state animation
    private DispatcherTimer? _dotStateTimer;
    private bool _glowPulseOn;

    // Thinking dot animation (in card)
    private DispatcherTimer? _thinkingTimer;
    private int _thinkingStep;

    // Pinned presence mode: Marrow stays where the user placed it.
    private DispatcherTimer? _cursorFollowTimer;
    private bool _followCursor = false;
    private DateTime _freezeFollowUntil = DateTime.MinValue;
    private const double CursorOffsetX = 22;
    private const double CursorOffsetY = 18;
    private readonly ProactiveBanner _banner = new();

    private enum DotState { Idle, Watching, Listening, Thinking, Waiting, Blocked, Done }
    private DotState _currentDotState = DotState.Idle;

    // Position persistence
    private static readonly string PositionFile =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                     ".marrow", "dot_position.txt");
    private static readonly string SessionsDir =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                     ".marrow", "sessions");

    // Win32
    [DllImport("user32.dll")] private static extern bool RegisterHotKey(nint hWnd, int id, uint fsModifiers, uint vk);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(nint hWnd, int id);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT lp);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    private const uint MOD_CONTROL = 0x0002;
    private const uint MOD_SHIFT   = 0x0004;
    private const uint VK_SPACE    = 0x20;
    private const int  HOTKEY_ID   = 9001;
    private const int  WM_HOTKEY   = 0x0312;

    public AmbientDot()
    {
        InitializeComponent();
        LoadPosition();
        SizeChanged += OnWindowSizeChanged;
        _responseFlushTimer.Tick += (_, _) => FlushResponseDelta();
        StartEventLoop();
        AudioCapture.ListeningStateChanged += OnListeningStateChanged;
        ResponseScroll.PreviewMouseWheel += ScrollViewer_PreviewMouseWheel;
        TranscriptScroll.PreviewMouseWheel += ScrollViewer_PreviewMouseWheel;
        Loaded += (_, _) => ApplyDotState(DotState.Idle);
        Show();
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
            Dispatcher.BeginInvoke(() => { if (_isExpanded) Collapse(); else Expand(); });
            handled = true;
        }
        return IntPtr.Zero;
    }

    // ── Position persistence ───────────────────────────────────────────────────

    private void LoadPosition()
    {
        try
        {
            if (File.Exists(PositionFile))
            {
                var parts = File.ReadAllText(PositionFile).Split(',');
                if (parts.Length == 2 &&
                    double.TryParse(parts[0], out var ax) &&
                    double.TryParse(parts[1], out var ay))
                {
                    var oldDefaultX = SystemParameters.WorkArea.Right - 16;
                    var oldDefaultY = SystemParameters.WorkArea.Bottom - 80;
                    if (Math.Abs(ax - oldDefaultX) < 8 && Math.Abs(ay - oldDefaultY) < 8)
                    {
                        SetDefaultPosition();
                        return;
                    }

                    _anchorX = ax;
                    _anchorY = ay;
                    Left = ax - 40;
                    Top  = ay - 34;
                    return;
                }
            }
        }
        catch { }

        SetDefaultPosition();
    }

    private void SetDefaultPosition()
    {
        var work = SystemParameters.WorkArea;
        _anchorX = work.Right  - 24;
        _anchorY = work.Bottom - 96;
        Left = _anchorX - 40;
        Top  = _anchorY - 34;
    }

    private void SavePosition()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(PositionFile)!);
            File.WriteAllText(PositionFile, $"{_anchorX},{_anchorY}");
        }
        catch { }
    }

    private void StartCursorCompanion()
    {
        if (!_followCursor) return;
        if (_cursorFollowTimer != null) return;
        _cursorFollowTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(55) };
        _cursorFollowTimer.Tick += (_, _) => FollowCursorIfCollapsed();
        _cursorFollowTimer.Start();
    }

    private void FollowCursorIfCollapsed()
    {
        if (!_followCursor || _isExpanded || _isDragging) return;
        if (!GetCursorPos(out var p)) return;

        var dpi = GetDpiScale();
        var work = SystemParameters.WorkArea;
        var cursorX = p.X / dpi;
        var cursorY = p.Y / dpi;
        var dotCenterX = Left + (ActualWidth / 2);
        var dotCenterY = Top + (ActualHeight / 2);
        var nearDot = Math.Sqrt(Math.Pow(cursorX - dotCenterX, 2) + Math.Pow(cursorY - dotCenterY, 2)) < 46;
        if (nearDot)
        {
            _freezeFollowUntil = DateTime.Now.AddMilliseconds(900);
            return;
        }
        if (DateTime.Now < _freezeFollowUntil) return;

        var targetLeft = cursorX + CursorOffsetX;
        var targetTop = cursorY + CursorOffsetY;

        targetLeft = Math.Max(work.Left + 4, Math.Min(targetLeft, work.Right - ActualWidth - 4));
        targetTop = Math.Max(work.Top + 4, Math.Min(targetTop, work.Bottom - ActualHeight - 4));

        Left += (targetLeft - Left) * 0.45;
        Top += (targetTop - Top) * 0.45;
        _anchorX = Left + ActualWidth;
        _anchorY = Top + ActualHeight;
    }

    private void PointAtTarget(BrainEvent.PointerTarget target)
    {
        void Place()
        {
            var dpi = GetDpiScale();
            var work = SystemParameters.WorkArea;
            var pointX = target.X / dpi;
            var pointY = target.Y / dpi;
            var width = Math.Max(ActualWidth, 40);
            var height = Math.Max(ActualHeight, 34);
            var targetLeft = pointX + CursorOffsetX;
            var targetTop = pointY + CursorOffsetY;

            targetLeft = Math.Max(work.Left + 4, Math.Min(targetLeft, work.Right - width - 4));
            targetTop = Math.Max(work.Top + 4, Math.Min(targetTop, work.Bottom - height - 4));

            _followCursor = false;
            _anchorX = targetLeft + width;
            _anchorY = targetTop + height;

            var duration = new Duration(TimeSpan.FromMilliseconds(180));
            var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
            BeginAnimation(LeftProperty, new DoubleAnimation(Left, targetLeft, duration) { EasingFunction = ease });
            BeginAnimation(TopProperty, new DoubleAnimation(Top, targetTop, duration) { EasingFunction = ease });

            var bubbleText = !string.IsNullOrWhiteSpace(target.Label) ? target.Label : target.Text;
            _cursorResponseOverlay.ShowAt(pointX, pointY, bubbleText, holdSeconds: 5);
            ApplyDotState(DotState.Done);
        }

        if (_isExpanded && !_inQuestion)
        {
            Collapse();
            _ = Task.Delay(180).ContinueWith(_ => Dispatcher.BeginInvoke((Action)Place));
        }
        else
        {
            Place();
        }
    }

    // When window height changes (card expands or collapses), keep the dot anchored.
    private void OnWindowSizeChanged(object sender, SizeChangedEventArgs e)
    {
        Left = _anchorX - ActualWidth;
        Top  = _anchorY - ActualHeight;
    }

    // ── Expand / Collapse ──────────────────────────────────────────────────────

    public bool IsExpanded => _isExpanded;

    public void ToggleExpand() { if (_isExpanded) Collapse(); else Expand(); }

    public void ShowAndFocus() => Expand();

    public void Expand()
    {
        if (_isExpanded) return;
        _isExpanded = true;
        _followCursor = false;
        _cursorResponseOverlay.Hide();

        // Freeze anchor to current dot position before size changes
        _anchorX = Left + ActualWidth;
        _anchorY = Top  + ActualHeight;

        Width = 430;
        CardOuter.Visibility = Visibility.Visible;

        // Card entrance: scale from 0 → 1 at bottom-right origin
        CardScale.ScaleX = 0.85;
        CardScale.ScaleY = 0.85;
        CardBorder.Opacity = 0;
        var dur  = new Duration(TimeSpan.FromMilliseconds(160));
        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
        CardScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(0.85, 1.0, dur) { EasingFunction = ease });
        CardScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.85, 1.0, dur) { EasingFunction = ease });
        CardBorder.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, dur) { EasingFunction = ease });

        Dispatcher.BeginInvoke(InputBox.Focus, System.Windows.Threading.DispatcherPriority.Input);
    }

    public void Collapse()
    {
        if (!_isExpanded) return;
        _isExpanded = false;

        var dur  = new Duration(TimeSpan.FromMilliseconds(110));
        var ease = new CubicEase { EasingMode = EasingMode.EaseIn };
        var anim = new DoubleAnimation(1, 0, dur) { EasingFunction = ease };
        anim.Completed += (_, _) =>
        {
            CardOuter.Visibility = Visibility.Collapsed;
            Width = 40;
            // Restore correct position after width snaps back
            Left = _anchorX - 40;
            Top  = _anchorY - 34;
            _followCursor = false;
        };
        CardBorder.BeginAnimation(OpacityProperty, anim);
        CardScale.BeginAnimation(ScaleTransform.ScaleXProperty,
            new DoubleAnimation(1.0, 0.9, dur) { EasingFunction = ease });
        CardScale.BeginAnimation(ScaleTransform.ScaleYProperty,
            new DoubleAnimation(1.0, 0.9, dur) { EasingFunction = ease });
    }

    // ── Dot drag ───────────────────────────────────────────────────────────────

    private void Dot_MouseDown(object sender, MouseButtonEventArgs e)
    {
        _isDragging = false;
        GetCursorPos(out var p);
        _dragScreenOrigin = new System.Windows.Point(p.X, p.Y);
        _dragWindowOrigin = new System.Windows.Point(Left, Top);
        ((UIElement)sender).CaptureMouse();
        e.Handled = true;
    }

    private void Dot_MouseMove(object sender, System.Windows.Input.MouseEventArgs e)
    {
        if (e.LeftButton != MouseButtonState.Pressed) return;
        GetCursorPos(out var p);
        var dpi = GetDpiScale();
        var dx  = (p.X - _dragScreenOrigin.X) / dpi;
        var dy  = (p.Y - _dragScreenOrigin.Y) / dpi;

        if (!_isDragging && (Math.Abs(dx) > 4 || Math.Abs(dy) > 4))
            _isDragging = true;

        if (_isDragging)
        {
            Left = _dragWindowOrigin.X + dx;
            Top  = _dragWindowOrigin.Y + dy;
        }
    }

    private void Dot_MouseUp(object sender, MouseButtonEventArgs e)
    {
        ((UIElement)sender).ReleaseMouseCapture();

        if (_isDragging)
        {
            _isDragging = false;
            _followCursor = false;
            _anchorX = Left + ActualWidth;
            _anchorY = Top  + ActualHeight;
            SavePosition();
        }
        else
        {
            if (_isExpanded) Collapse();
            else             Expand();
        }
        e.Handled = true;
    }

    // ── Deactivated → collapse ────────────────────────────────────────────────

    private void Dot_RightClick(object sender, MouseButtonEventArgs e)
    {
        var menu = new WpfContextMenu
        {
            PlacementTarget = DotArea,
            StaysOpen = false
        };
        menu.Items.Add(MakeMenuItem("Settings", OpenSettings));
        menu.Items.Add(MakeMenuItem("Check for Updates", () => _ = UpdateChecker.CheckAsync(this)));
        menu.Items.Add(MakeMenuItem("Mute voice", () => VoiceMuteButton_Click(this, new RoutedEventArgs())));
        menu.Items.Add(MakeMenuItem("Snooze nudges", () => SnoozeButton_Click(this, new RoutedEventArgs())));
        menu.Items.Add(new WpfSeparator());
        menu.Items.Add(MakeMenuItem("Quit Marrow", QuitMarrow));
        menu.IsOpen = true;
        e.Handled = true;
    }

    private static WpfMenuItem MakeMenuItem(string label, Action action)
    {
        var item = new WpfMenuItem
        {
            Header = label,
            FontSize = 12
        };
        item.Click += (_, _) => action();
        return item;
    }

    private void OpenSettings()
    {
        try
        {
            var window = new SettingsWindow { Owner = this };
            window.Show();
            window.Activate();
        }
        catch
        {
            var window = new SettingsWindow();
            window.Show();
            window.Activate();
        }
    }

    private static void ScrollViewer_PreviewMouseWheel(object sender, MouseWheelEventArgs e)
    {
        if (sender is not System.Windows.Controls.ScrollViewer scroll) return;
        var notches = Math.Clamp(Math.Abs(e.Delta) / 120.0, 0.25, 2.0);
        var direction = e.Delta > 0 ? -1 : 1;
        scroll.ScrollToVerticalOffset(scroll.VerticalOffset + direction * 38 * notches);
        e.Handled = true;
    }

    private void Window_Deactivated(object sender, EventArgs e)
    {
        if (!_isBusy && !_inQuestion && _isExpanded)
            Collapse();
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
                e.Handled = true;
                if (_isBusy) StopGeneration();
                else         Collapse();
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
    private void CloseButton_Click(object sender, RoutedEventArgs e) => Collapse();
    private void QuitButton_Click(object sender, RoutedEventArgs e) => QuitMarrow();
    private void SettingsButton_Click(object sender, RoutedEventArgs e) => OpenSettings();
    private void HistoryButton_Click(object sender, RoutedEventArgs e) => ToggleHistory();
    private void AttachButton_Click(object sender, RoutedEventArgs e) => AttachFiles();
    private void TalkButton_Click(object sender, RoutedEventArgs e) => AudioCapture.SetPushToTalkActive(!AudioCapture.IsPushToTalkActive);
    private void SnoozeButton_Click(object sender, RoutedEventArgs e)
    {
        ShowStatusRow(thinking: false, toolName: "nudges snoozed for 30 minutes");
        _ = _client.SendMessageAsync("Snooze proactive nudges for 30 minutes.");
    }
    private void VoiceMuteButton_Click(object sender, RoutedEventArgs e)
    {
        AudioPlayer.Stop();
        ShowStatusRow(thinking: false, toolName: "voice muted for 10 minutes");
        _ = _client.SendMessageAsync("Mute your voice output for 10 minutes.");
    }

    private void QuitMarrow()
    {
        try { BrainHost.StopOwnedBrain(); } catch { }
        try { BrainHost.StopLocalMarrowHelpers(); } catch { }
        System.Windows.Application.Current.Shutdown();
    }

    private void StopGeneration()
    {
        AudioPlayer.Stop();
        _quietResponse = false;
        _cursorResponseOverlay.Hide();
        ShowStatusRow(thinking: false, toolName: "stopped");
        SetBusy(false);
        ApplyDotState(DotState.Watching);
        _ = _client.StopGenerationAsync();
    }

    // ── Submit ─────────────────────────────────────────────────────────────────

    private void Submit()
    {
        var text = InputBox.Text.Trim();
        if (string.IsNullOrEmpty(text)) return;

        // If waiting for a clarify answer (no choices shown), treat input as the answer
        if (_inQuestion)
        {
            InputBox.Text = "";
            AnswerClarify(text);
            return;
        }

        if (_isBusy) return;

        _history.Add(text);
        if (_history.Count > 50) _history.RemoveAt(0);
        _historyIndex = -1;

        InputBox.Text = "";
        SetResponseText("");
        AddTranscript("You", text);
        _hasResponse = false;
        _userScrolled = false;
        ShowResponsePanel(false);
        ShowStatusRow(thinking: true);
        SetBusy(true);
        ApplyDotState(DotState.Thinking);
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
                    _quietResponse = !_isExpanded && !_isBusy;
                    ShowResponsePanel(true);
                    ShowStatusRow(thinking: false);
                    if (_quietResponse)
                    {
                        ApplyDotState(DotState.Thinking);
                        _cursorResponseOverlay.BeginStreaming();
                    }
                    else if (!_isExpanded)
                    {
                        Expand();
                    }
                }
                QueueResponseDelta(chunk.Delta);
                break;

            case BrainEvent.AssistantDone done:
                FlushResponseDelta();
                if (!string.IsNullOrWhiteSpace(done.Text) && _responseText.Trim() != done.Text.Trim())
                {
                    SetResponseText(done.Text);
                    _hasResponse = true;
                    ShowResponsePanel(true);
                }
                var finalAssistantText = string.IsNullOrWhiteSpace(done.Text) ? _responseText : done.Text;
                AddTranscript("Marrow", finalAssistantText);
                SetBusy(false);
                ShowStatusRow(thinking: false);
                ApplyDotState(DotState.Done);
                if (_quietResponse && !_isExpanded && !string.IsNullOrWhiteSpace(done.Text))
                {
                    _cursorResponseOverlay.UpdateText(done.Text);
                    _cursorResponseOverlay.FinishStreaming();
                }
                else if (_quietResponse)
                {
                    _cursorResponseOverlay.FinishStreaming();
                }
                _quietResponse = false;
                if (!_userScrolled) ScrollToBottom();
                break;

            case BrainEvent.ToolStart start:
                ShowStatusRow(thinking: false, toolName: FriendlyToolText(start));
                break;

            case BrainEvent.ToolDone:
                if (_isBusy) ShowStatusRow(thinking: true);
                break;

            case BrainEvent.PresenceUpdate presence:
                ApplyPresence(presence);
                break;

            case BrainEvent.PointerTarget target:
                PointAtTarget(target);
                break;

            case BrainEvent.ProactiveSurface surface:
                if (string.IsNullOrWhiteSpace(surface.Text))
                {
                    ApplyDotState(DotState.Listening);
                    break;
                }
                // Ambient/proactive output must not overwrite the command/chat card.
                // Keep it in the notification lane unless the user explicitly opens it.
                _banner.Show(
                    surface.Text,
                    surface.RequiresConfirmation,
                    onAccept: surface.RequiresConfirmation
                        ? () => ShowProactiveInCard(surface)
                        : string.IsNullOrWhiteSpace(surface.AgentPrompt) ? null : () => ExecuteProactive(surface),
                    onOpen: () => ShowProactiveInCard(surface),
                    topic: surface.Topic,
                    targetX: surface.TargetX,
                    targetY: surface.TargetY);
                if (!_isBusy) ApplyDotState(DotState.Done);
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
                if (string.IsNullOrEmpty(status.Text)) break;
                if (status.Text == "Listening—" || status.Text == "Listening...")
                {
                    ApplyDotState(DotState.Listening);
                }
                else if (status.Text.StartsWith("Hearing:") || status.Text.StartsWith("Transcribing"))
                {
                    ApplyDotState(DotState.Listening);
                    if (_isExpanded) ShowStatusRow(thinking: false, toolName: status.Text);
                }
                else if (_isBusy)
                {
                    ShowStatusRow(thinking: false, toolName: status.Text);
                }
                break;

            case BrainEvent.Disconnected:
                ShowStatusRow(thinking: false, toolName: "brain offline, reconnecting");
                SetBusy(false);
                ApplyDotState(DotState.Blocked);
                break;

            case BrainEvent.Connected:
                if (!_isBusy)
                {
                    ShowStatusRow(thinking: false);
                    ApplyDotState(DotState.Watching);
                }
                break;

            case BrainEvent.ClarifyQuestion clarify:
                _inQuestion = true;
                QuestionLabel.Text = clarify.Question;
                ChoicesPanel.Children.Clear();
                if (clarify.Choices.Length > 0)
                {
                    foreach (var choice in clarify.Choices)
                    {
                        var c = choice;
                        ChoicesPanel.Children.Add(MakeChoiceButton(c, false, () => AnswerClarify(c)));
                    }
                }
                // No choices → user types into InputBox and presses Enter
                QuestionPanel.Visibility = Visibility.Visible;
                ShowStatusRow(thinking: false);
                SetBusy(false);
                ApplyDotState(DotState.Waiting);
                if (!_isExpanded) Expand();
                break;

            case BrainEvent.ApprovalRequest approval:
                _inQuestion = true;
                QuestionLabel.Text = FormatApprovalReview(approval);
                ChoicesPanel.Children.Clear();
                ChoicesPanel.Children.Add(MakeChoiceButton(string.IsNullOrWhiteSpace(approval.ApproveLabel) ? "Approve" : approval.ApproveLabel, false, () =>
                {
                    _ = _client.SendApprovalResponseAsync(true);
                    DismissQuestion();
                }));
                ChoicesPanel.Children.Add(MakeChoiceButton("Block", true, () =>
                {
                    _ = _client.SendApprovalResponseAsync(false);
                    DismissQuestion();
                }));
                QuestionPanel.Visibility = Visibility.Visible;
                ShowStatusRow(thinking: false);
                SetBusy(false);
                ApplyDotState(DotState.Waiting);
                if (!_isExpanded) Expand();
                break;

            case BrainEvent.Error error:
                if (!_hasResponse)
                {
                    _hasResponse = true;
                    ShowResponsePanel(true);
                }
                SetResponseText($"Error: {error.Message}");
                _quietResponse = false;
                _cursorResponseOverlay.Hide();
                ShowStatusRow(thinking: false);
                SetBusy(false);
                ApplyDotState(DotState.Blocked);
                if (!_isExpanded) Expand();
                break;

            case BrainEvent.CardFlow flow:
                _ = Task.Run(() =>
                {
                    try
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
                            try
                            {
                                var win = new CardWindow(flowId, topic, steps, anchor, style, targetX, targetY);
                                win.Show();
                            }
                            catch (Exception ex)
                            {
                                LogCardFlow($"CardWindow failed: {ex}");
                            }
                        });
                    }
                    catch (Exception ex) { LogCardFlow($"CardFlow parse failed: {ex}"); }
                });
                break;
        }
    }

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

    private static void LogCardFlow(string msg)
    {
        var path = System.IO.Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            ".marrow", "cardflow.log");
        try { System.IO.File.AppendAllText(path, $"[{DateTime.Now:HH:mm:ss.fff}] {msg}\n"); } catch { }
    }

    // ── UI helpers ─────────────────────────────────────────────────────────────

    private void ShowResponsePanel(bool show)
    {
        ResponseScroll.Visibility = show ? Visibility.Visible  : Visibility.Collapsed;
        Separator.Visibility      = show ? Visibility.Visible  : Visibility.Collapsed;
    }

    private void ToggleHistory()
    {
        _historyVisible = !_historyVisible;
        TranscriptPanel.Visibility = _historyVisible ? Visibility.Visible : Visibility.Collapsed;
        if (_historyVisible) RenderTranscript();
    }

    private void AddTranscript(string role, string text)
    {
        var clean = PreviewText(text, 1200);
        if (string.IsNullOrWhiteSpace(clean)) return;
        if (_transcript.Count > 0)
        {
            var last = _transcript[^1];
            if (last.Role == role && last.Text == clean) return;
        }

        _transcript.Add((role, clean));
        if (_transcript.Count > 40) _transcript.RemoveAt(0);
        if (_historyVisible) RenderTranscript();
    }

    private void RenderTranscript()
    {
        TranscriptBody.Children.Clear();
        RenderSessions();
        if (_transcript.Count == 0)
        {
            TranscriptBody.Children.Add(new WpfTextBlock
            {
                Text = "No turns in this window yet.",
                Foreground = new SolidColorBrush(Color.FromRgb(0x87, 0x92, 0xA2)),
                FontSize = 12,
                FontFamily = new WpfFontFamily("Segoe UI Variable, Segoe UI"),
                Margin = new Thickness(0, 4, 0, 0),
            });
            return;
        }

        foreach (var turn in _transcript)
        {
            var isUser = turn.Role.Equals("You", StringComparison.OrdinalIgnoreCase);
            var row = new WpfBorder
            {
                Background = new SolidColorBrush(isUser ? Color.FromRgb(0xEE, 0xF3, 0xFF) : Color.FromRgb(0xFF, 0xFF, 0xFF)),
                BorderBrush = new SolidColorBrush(Color.FromRgb(0xDD, 0xE4, 0xEE)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(9, 7, 9, 7),
                Margin = new Thickness(0, 0, 0, 7),
                HorizontalAlignment = isUser ? WpfHorizontalAlignment.Right : WpfHorizontalAlignment.Stretch,
                MaxWidth = isUser ? 330 : double.PositiveInfinity,
            };
            var stack = new WpfStackPanel();
            stack.Children.Add(new WpfTextBlock
            {
                Text = turn.Role,
                Foreground = new SolidColorBrush(isUser ? Color.FromRgb(0x2F, 0x6B, 0xFF) : Color.FromRgb(0x18, 0xA0, 0x58)),
                FontSize = 10.5,
                FontWeight = FontWeights.SemiBold,
                FontFamily = new WpfFontFamily("Segoe UI Variable, Segoe UI"),
                Margin = new Thickness(0, 0, 0, 3),
            });
            stack.Children.Add(new WpfTextBlock
            {
                Text = turn.Text,
                Foreground = new SolidColorBrush(Color.FromRgb(0x17, 0x20, 0x33)),
                FontSize = 12.25,
                LineHeight = 18,
                TextWrapping = TextWrapping.Wrap,
                FontFamily = new WpfFontFamily("Segoe UI Variable, Segoe UI"),
            });
            row.Child = stack;
            TranscriptBody.Children.Add(row);
        }
    }

    private void RenderSessions()
    {
        var title = new WpfTextBlock
        {
            Text = "Sessions",
            Foreground = new SolidColorBrush(Color.FromRgb(0x17, 0x20, 0x33)),
            FontSize = 12.5,
            FontWeight = FontWeights.SemiBold,
            FontFamily = new WpfFontFamily("Segoe UI Variable, Segoe UI"),
            Margin = new Thickness(0, 0, 0, 7),
        };
        TranscriptBody.Children.Add(title);

        var sessions = ReadSessionSummaries().Take(5).ToList();
        if (sessions.Count == 0)
        {
            TranscriptBody.Children.Add(new WpfTextBlock
            {
                Text = "No saved sessions yet.",
                Foreground = new SolidColorBrush(Color.FromRgb(0x87, 0x92, 0xA2)),
                FontSize = 12,
                FontFamily = new WpfFontFamily("Segoe UI Variable, Segoe UI"),
                Margin = new Thickness(0, 0, 0, 10),
            });
        }
        else
        {
            foreach (var session in sessions)
            {
                var row = new WpfGrid
                {
                    Margin = new Thickness(0, 0, 0, 7),
                };
                row.ColumnDefinitions.Add(new WpfColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new WpfColumnDefinition { Width = GridLength.Auto });

                var copy = new WpfStackPanel();
                copy.Children.Add(new WpfTextBlock
                {
                    Text = session.Title,
                    Foreground = new SolidColorBrush(Color.FromRgb(0x17, 0x20, 0x33)),
                    FontSize = 12,
                    FontWeight = FontWeights.SemiBold,
                    TextTrimming = TextTrimming.CharacterEllipsis,
                    FontFamily = new WpfFontFamily("Segoe UI Variable, Segoe UI"),
                });
                copy.Children.Add(new WpfTextBlock
                {
                    Text = $"{session.MessageCount} messages - {session.UpdatedAt:g}",
                    Foreground = new SolidColorBrush(Color.FromRgb(0x87, 0x92, 0xA2)),
                    FontSize = 10.5,
                    TextTrimming = TextTrimming.CharacterEllipsis,
                    FontFamily = new WpfFontFamily("Segoe UI Variable, Segoe UI"),
                });
                WpfGrid.SetColumn(copy, 0);
                row.Children.Add(copy);

                var resume = new WpfButton
                {
                    Content = session.Id == _resumedSessionId ? "Active" : "Resume",
                    Padding = new Thickness(10, 3, 10, 3),
                    Margin = new Thickness(10, 0, 0, 0),
                    Background = new SolidColorBrush(session.Id == _resumedSessionId ? Color.FromRgb(0xEC, 0xFD, 0xF3) : Color.FromRgb(0xEE, 0xF3, 0xFF)),
                    BorderBrush = new SolidColorBrush(session.Id == _resumedSessionId ? Color.FromRgb(0xB7, 0xE4, 0xC7) : Color.FromRgb(0xC9, 0xD7, 0xFF)),
                    BorderThickness = new Thickness(1),
                    Foreground = new SolidColorBrush(session.Id == _resumedSessionId ? Color.FromRgb(0x18, 0xA0, 0x58) : Color.FromRgb(0x2F, 0x6B, 0xFF)),
                    FontSize = 11,
                    Cursor = System.Windows.Input.Cursors.Hand,
                };
                resume.Click += (_, _) => ResumeSession(session.Id);
                WpfGrid.SetColumn(resume, 1);
                row.Children.Add(resume);
                TranscriptBody.Children.Add(row);
            }
        }

        TranscriptBody.Children.Add(new WpfSeparator { Margin = new Thickness(0, 3, 0, 9) });
    }

    private sealed record SessionSummary(string Id, string Title, int MessageCount, DateTime UpdatedAt);

    private static List<SessionSummary> ReadSessionSummaries()
    {
        var sessions = new List<SessionSummary>();
        try
        {
            if (!Directory.Exists(SessionsDir)) return sessions;
            foreach (var file in Directory.EnumerateFiles(SessionsDir, "*.json"))
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(file));
                if (doc.RootElement.ValueKind != JsonValueKind.Array) continue;
                var count = doc.RootElement.GetArrayLength();
                var title = "Untitled session";
                foreach (var msg in doc.RootElement.EnumerateArray())
                {
                    if (!msg.TryGetProperty("role", out var role) || role.GetString() != "user") continue;
                    title = PreviewSessionText(ReadMessageContent(msg));
                    if (!string.IsNullOrWhiteSpace(title)) break;
                }

                sessions.Add(new SessionSummary(
                    Path.GetFileNameWithoutExtension(file),
                    string.IsNullOrWhiteSpace(title) ? "Untitled session" : title,
                    count,
                    File.GetLastWriteTime(file)));
            }
        }
        catch { }
        return sessions.OrderByDescending(s => s.UpdatedAt).ToList();
    }

    private static string ReadMessageContent(JsonElement msg)
    {
        if (!msg.TryGetProperty("content", out var content)) return "";
        if (content.ValueKind == JsonValueKind.String) return content.GetString() ?? "";
        if (content.ValueKind != JsonValueKind.Array) return "";
        var parts = new List<string>();
        foreach (var part in content.EnumerateArray())
        {
            if (part.TryGetProperty("text", out var text)) parts.Add(text.GetString() ?? "");
        }
        return string.Join(" ", parts);
    }

    private static string PreviewSessionText(string text)
    {
        var clean = text.Replace("\r\n", " ").Replace('\n', ' ').Trim();
        while (clean.Contains("  ", StringComparison.Ordinal)) clean = clean.Replace("  ", " ");
        return clean.Length > 64 ? clean[..61].TrimEnd() + "..." : clean;
    }

    private void ResumeSession(string sessionId)
    {
        _resumedSessionId = sessionId;
        _transcript.Clear();
        try
        {
            var file = Path.Combine(SessionsDir, $"{sessionId}.json");
            using var doc = JsonDocument.Parse(File.ReadAllText(file));
            foreach (var msg in doc.RootElement.EnumerateArray().TakeLast(12))
            {
                var role = msg.TryGetProperty("role", out var r) ? r.GetString() ?? "" : "";
                var label = role == "user" ? "You" : role == "assistant" ? "Marrow" : "System";
                AddTranscript(label, ReadMessageContent(msg));
            }
        }
        catch { }
        _ = _client.SendSessionResumeAsync(sessionId);
        RenderTranscript();
        ShowStatusRow(thinking: false, toolName: $"resumed session {sessionId[..Math.Min(8, sessionId.Length)]}");
    }

    private void AttachFiles()
    {
        var dialog = new Microsoft.Win32.OpenFileDialog
        {
            Title = "Attach context to Marrow",
            Multiselect = true,
            CheckFileExists = true,
            Filter = "All supported files|*.txt;*.md;*.json;*.csv;*.log;*.cs;*.ts;*.tsx;*.js;*.py;*.png;*.jpg;*.jpeg;*.webp;*.pdf|All files|*.*"
        };
        if (dialog.ShowDialog() != true || dialog.FileNames.Length == 0) return;

        var note = InputBox.Text.Trim();
        var fileContext = BuildAttachmentContext(dialog.FileNames);
        var prompt = string.IsNullOrWhiteSpace(note)
            ? fileContext
            : $"{note}{Environment.NewLine}{Environment.NewLine}{fileContext}";

        InputBox.Text = prompt;
        Submit();
    }

    private static string BuildAttachmentContext(IEnumerable<string> paths)
    {
        var sb = new StringBuilder();
        sb.AppendLine("Use these attached local files as context.");
        sb.AppendLine("Small text files are included below; large or binary files are provided as local paths.");

        foreach (var path in paths)
        {
            sb.AppendLine();
            sb.AppendLine($"File: {path}");
            try
            {
                var info = new FileInfo(path);
                if (!IsTextLike(path) || info.Length > 96 * 1024)
                {
                    sb.AppendLine($"Content: not embedded ({info.Length:N0} bytes). Read from the local path if needed.");
                    continue;
                }

                var text = File.ReadAllText(path);
                if (text.Length > 12000) text = text[..12000] + "\n[truncated]";
                sb.AppendLine("Content:");
                sb.AppendLine("```");
                sb.AppendLine(text);
                sb.AppendLine("```");
            }
            catch (Exception ex)
            {
                sb.AppendLine($"Content: unavailable ({ex.Message}).");
            }
        }

        return sb.ToString().Trim();
    }

    private static bool IsTextLike(string path)
    {
        var ext = Path.GetExtension(path).ToLowerInvariant();
        return ext is ".txt" or ".md" or ".json" or ".csv" or ".log" or ".cs" or ".ts" or ".tsx" or ".js" or ".jsx" or ".py" or ".ps1" or ".xml" or ".yaml" or ".yml" or ".toml" or ".ini" or ".env";
    }

    private void ShowProactiveInCard(BrainEvent.ProactiveSurface surface)
    {
        SetResponseText(surface.Text);
        _hasResponse = true;
        _quietResponse = false;
        _cursorResponseOverlay.Hide();
        ShowResponsePanel(true);
        ShowStatusRow(thinking: false);
        SetBusy(false);
        ApplyDotState(DotState.Done);
        if (!_isExpanded) Expand();
    }

    private void ExecuteProactive(BrainEvent.ProactiveSurface surface)
    {
        var prompt = string.IsNullOrWhiteSpace(surface.AgentPrompt) ? surface.Text : surface.AgentPrompt;
        SetResponseText("");
        _hasResponse = false;
        _quietResponse = false;
        _cursorResponseOverlay.Hide();
        ShowResponsePanel(false);
        ShowStatusRow(thinking: true);
        SetBusy(true);
        ApplyDotState(DotState.Thinking);
        _ = _client.SendAgentPromptAsync(surface.Text, prompt);
    }

    private void ShowStatusRow(bool thinking, string? toolName = null)
    {
        if (!thinking && toolName == null)
        {
            StopThinkingAnimation();
            StatusRow.Visibility    = Visibility.Collapsed;
            ThinkingDots.Visibility = Visibility.Collapsed;
            StatusLabel.Visibility  = Visibility.Collapsed;
            StatusStateLabel.Text   = "";
            return;
        }

        StatusRow.Visibility = Visibility.Visible;
        StatusTitle.Text = thinking
            ? "Thinking"
            : IsAgentStatus(toolName) ? "Coordinating agents" : "Executing";
        StatusStateLabel.Text = thinking ? "running" : "done";

        if (thinking)
        {
            ThinkingDots.Visibility = Visibility.Visible;
            StatusLabel.Visibility  = Visibility.Collapsed;
            StartThinkingAnimation();
        }
        else
        {
            StopThinkingAnimation();
            ThinkingDots.Visibility = Visibility.Collapsed;
            StatusLabel.Text        = toolName ?? "";
            StatusLabel.Visibility  = Visibility.Visible;
            StatusStateLabel.Text   = StateTextForStatus(toolName);
        }
    }

    private static string StateTextForStatus(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return "";
        var lower = text.ToLowerInvariant();
        if (lower.Contains("approval")) return "waiting";
        if (lower.Contains("offline") || lower.Contains("error") || lower.Contains("failed")) return "failed";
        if (lower.Contains("stopped") || lower.Contains("canceled") || lower.Contains("cancelled")) return "canceled";
        if (lower.Contains("snoozed") || lower.Contains("muted")) return "done";
        return "running";
    }

    private static bool IsAgentStatus(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return false;
        var lower = text.ToLowerInvariant();
        return lower.Contains("agent") || lower.Contains("worker") || lower.Contains("delegate");
    }

    private static string FriendlyToolText(BrainEvent.ToolStart start)
    {
        if (!string.IsNullOrWhiteSpace(start.Display)) return PreviewText(start.Display, 46);

        var name = start.Name.Trim().ToLowerInvariant();
        return name switch
        {
            "web_search" => "Searching the web",
            "browser_navigate" or "browser_use" => "Using the browser",
            "read_file" or "read_document" => "Reading a file",
            "write_file" or "edit_file" => "Editing a file",
            "shell_command" or "terminal" => "Running a command",
            "stage_artifact" => "Preparing a review draft",
            "approval_request" => "Waiting for approval",
            "agent_spawn" => "Starting a worker agent",
            "agent_batch" => "Starting parallel worker agents",
            "agent_collect" => "Collecting worker results",
            "agent_send" => "Updating a worker agent",
            "agent_resume" => "Resuming a worker agent",
            "delegate_task" => "Delegating a task",
            "mixture_of_agents" => "Coordinating agent opinions",
            _ => $"Using {start.Name.Replace("_", " ")}"
        };
    }

    private void SetResponseText(string text)
    {
        _responseFlushTimer.Stop();
        _pendingResponseDelta = "";
        _responseText = text;
        ResponseFormatter.Render(ResponseBody, _responseText, compact: true);
    }

    private void QueueResponseDelta(string delta)
    {
        if (string.IsNullOrEmpty(delta)) return;
        _pendingResponseDelta += delta;
        if (!_responseFlushTimer.IsEnabled)
            _responseFlushTimer.Start();
    }

    private void FlushResponseDelta()
    {
        if (string.IsNullOrEmpty(_pendingResponseDelta))
        {
            _responseFlushTimer.Stop();
            return;
        }

        _responseText += _pendingResponseDelta;
        _pendingResponseDelta = "";
        ResponseFormatter.Render(ResponseBody, _responseText, compact: true);
        if (_quietResponse) _cursorResponseOverlay.UpdateText(_responseText);
        if (!_userScrolled) ScrollToBottom();
    }

    private void SetBusy(bool busy)
    {
        _isBusy = busy;
        StopButton.Visibility = busy ? Visibility.Visible   : Visibility.Collapsed;
        SendButton.Visibility  = busy ? Visibility.Collapsed : Visibility.Visible;
    }

    private static string PreviewText(string text, int maxLength)
    {
        var clean = text.Replace("\r\n", " ").Replace('\n', ' ').Trim();
        while (clean.Contains("  ", StringComparison.Ordinal))
            clean = clean.Replace("  ", " ");
        return clean.Length > maxLength ? clean[..Math.Max(0, maxLength - 3)].TrimEnd() + "..." : clean;
    }

    private static string FriendlyPresenceText(BrainEvent.PresenceUpdate presence)
    {
        var detail = string.IsNullOrWhiteSpace(presence.Detail)
            ? presence.Mode.Replace("_", " ")
            : presence.Detail;

        detail = detail.Replace(";", " ").Trim();
        while (detail.Contains("  ", StringComparison.Ordinal))
            detail = detail.Replace("  ", " ");

        var lower = detail.ToLowerInvariant();
        if (lower.Contains("working in a codebase")) return "Coding context";
        if (lower.StartsWith("reading staged/")) return "Reading staged file";
        if (lower.StartsWith("reading ")) return "Reading context";
        if (lower.Contains("approval")) return "Waiting for approval";
        if (lower.Contains("browser")) return "Browser context";
        if (string.Equals(presence.Mode, "watching", StringComparison.OrdinalIgnoreCase)) return "Watching quietly";
        if (string.Equals(presence.Mode, "understanding", StringComparison.OrdinalIgnoreCase)) return "Reading context";
        return detail;
    }

    private void ApplyPresence(BrainEvent.PresenceUpdate presence)
    {
        var detail = FriendlyPresenceText(presence);
        PresencePill.Text = PreviewText(detail, 34);

        switch (presence.Mode)
        {
            case "thinking":
            case "working":
            case "learning":
                StatusTitle.Text = "Executing";
                ApplyDotState(DotState.Thinking);
                if (_isBusy) ShowStatusRow(thinking: false, toolName: PreviewText(detail, 52));
                break;
            case "waiting_for_approval":
                StatusTitle.Text = "Approval needed";
                ApplyDotState(DotState.Waiting);
                ShowStatusRow(thinking: false, toolName: PreviewText(detail, 52));
                break;
            case "blocked":
                StatusTitle.Text = "Blocked";
                ApplyDotState(DotState.Blocked);
                ShowStatusRow(thinking: false, toolName: PreviewText(detail, 52));
                break;
            case "watching":
            case "understanding":
                StatusTitle.Text = string.Equals(presence.Mode, "understanding", StringComparison.OrdinalIgnoreCase)
                    ? "Reading context"
                    : "Ask Marrow";
                if (!_isBusy) ApplyDotState(DotState.Watching);
                break;
            default:
                StatusTitle.Text = "Ask Marrow";
                if (!_isBusy) ApplyDotState(DotState.Idle);
                break;
        }
    }

    private void AnswerClarify(string answer)
    {
        _ = _client.SendClarifyAnswerAsync(answer);
        DismissQuestion();
    }

    private void DismissQuestion()
    {
        _inQuestion = false;
        QuestionPanel.Visibility = Visibility.Collapsed;
        QuestionLabel.Text = "";
        ChoicesPanel.Children.Clear();
    }

    private static string FormatApprovalReview(BrainEvent.ApprovalRequest approval)
    {
        var lines = new List<string>
        {
            string.IsNullOrWhiteSpace(approval.Title) ? "Review action" : approval.Title,
            $"Risk: {approval.Risk}",
            "",
            string.IsNullOrWhiteSpace(approval.Summary) ? approval.Cmd : approval.Summary,
        };
        if (!string.IsNullOrWhiteSpace(approval.Reason))
        {
            lines.Add("");
            lines.Add($"Why approval is needed: {approval.Reason}");
        }
        if (approval.DataInvolved.Length > 0)
        {
            lines.Add("");
            lines.Add("Data involved:");
            lines.AddRange(approval.DataInvolved.Select(item => $"• {item}"));
        }
        if (approval.SideEffects.Length > 0)
        {
            lines.Add("");
            lines.Add("What may happen:");
            lines.AddRange(approval.SideEffects.Select(item => $"• {item}"));
        }
        if (!string.IsNullOrWhiteSpace(approval.Rollback))
        {
            lines.Add("");
            lines.Add($"Rollback: {approval.Rollback}");
        }
        if (!string.IsNullOrWhiteSpace(approval.Verification))
        {
            lines.Add("");
            lines.Add($"Verification: {approval.Verification}");
        }
        return string.Join("\n", lines);
    }

    private System.Windows.Controls.Button MakeChoiceButton(string label, bool danger, Action onClick)
    {
        var accent = Color.FromRgb(0x2F, 0x6B, 0xFF);
        var red    = Color.FromRgb(0xDC, 0x26, 0x26);
        var btn = new System.Windows.Controls.Button
        {
            Content         = label,
            Padding         = new Thickness(12, 5, 12, 5),
            Margin          = new Thickness(0, 0, 8, 0),
            Background      = new SolidColorBrush(Color.FromRgb(0xF8, 0xFA, 0xFD)),
            BorderThickness = new Thickness(1),
            BorderBrush     = new SolidColorBrush(danger ? red : accent),
            Foreground      = new SolidColorBrush(danger ? red : Color.FromRgb(0x17, 0x20, 0x33)),
            FontSize        = 12,
            Cursor          = System.Windows.Input.Cursors.Hand,
        };
        btn.Click += (_, _) => onClick();
        return btn;
    }

    private void ScrollToBottom()
    {
        ResponseScroll.UpdateLayout();
        ResponseScroll.ScrollToVerticalOffset(ResponseScroll.ScrollableHeight);
    }

    // ── Dot state animation ────────────────────────────────────────────────────

    private void ApplyDotState(DotState state)
    {
        _dotStateTimer?.Stop();
        _dotStateTimer = null;
        _currentDotState = state;
        // Stop listening scale animation when leaving Listening state
        DotGlow.BeginAnimation(OpacityProperty, null);
        DotEllipse.BeginAnimation(OpacityProperty, null);
        if (DotEllipse.RenderTransform is ScaleTransform st)
        {
            st.BeginAnimation(ScaleTransform.ScaleXProperty, null);
            st.BeginAnimation(ScaleTransform.ScaleYProperty, null);
        }
        DotEllipse.RenderTransform = null;

        switch (state)
        {
            case DotState.Idle:
                StatusTitle.Text = _isBusy ? StatusTitle.Text : "Ask Marrow";
                DotArea.ToolTip = "Marrow is idle";
                DotArea.BorderBrush = new SolidColorBrush(Color.FromRgb(0xDD, 0xE4, 0xEE));
                DotFill.Color    = Color.FromRgb(0x87, 0x92, 0xA2);
                GlowBrush.Color  = Color.FromRgb(0x87, 0x92, 0xA2);
                DotGlow.Opacity  = 0;
                break;

            case DotState.Watching:
                DotArea.ToolTip = "Watching context";
                DotArea.BorderBrush = new SolidColorBrush(Color.FromRgb(0xC9, 0xD7, 0xFF));
                DotFill.Color    = Color.FromRgb(0x2F, 0x6B, 0xFF);
                GlowBrush.Color  = Color.FromRgb(0x2F, 0x6B, 0xFF);
                DotGlow.Opacity  = 0.18;
                break;

            case DotState.Listening:
                StatusTitle.Text = "Listening";
                PresencePill.Text = "Voice input active";
                DotArea.ToolTip = "Listening";
                DotArea.BorderBrush = new SolidColorBrush(Color.FromRgb(0x2F, 0x6B, 0xFF));
                GlowBrush.Color = Color.FromRgb(0x2F, 0x6B, 0xFF);
                DotFill.Color   = Color.FromRgb(0x2F, 0x6B, 0xFF);
                var breatheIn  = new DoubleAnimation(0.15, 0.7, new Duration(TimeSpan.FromMilliseconds(500)))
                    { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever,
                      EasingFunction = new SineEase { EasingMode = EasingMode.EaseInOut } };
                DotGlow.BeginAnimation(OpacityProperty, breatheIn);
                var scaleUp = new DoubleAnimation(1.0, 1.25, new Duration(TimeSpan.FromMilliseconds(500)))
                    { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever,
                      EasingFunction = new SineEase { EasingMode = EasingMode.EaseInOut } };
                DotEllipse.RenderTransformOrigin = new System.Windows.Point(0.5, 0.5);
                DotEllipse.RenderTransform = new ScaleTransform();
                ((ScaleTransform)DotEllipse.RenderTransform).BeginAnimation(ScaleTransform.ScaleXProperty, scaleUp);
                ((ScaleTransform)DotEllipse.RenderTransform).BeginAnimation(ScaleTransform.ScaleYProperty, scaleUp);
                break;

            case DotState.Thinking:
                StatusTitle.Text = _isBusy ? "Thinking" : StatusTitle.Text;
                DotArea.ToolTip = "Thinking";
                DotArea.BorderBrush = new SolidColorBrush(Color.FromRgb(0x2F, 0x6B, 0xFF));
                GlowBrush.Color = Color.FromRgb(0x2F, 0x6B, 0xFF);
                DotFill.Color   = Color.FromRgb(0x2F, 0x6B, 0xFF);
                _glowPulseOn    = true;
                DotGlow.Opacity = 0.5;
                _dotStateTimer  = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(600) };
                _dotStateTimer.Tick += (_, _) =>
                {
                    _glowPulseOn = !_glowPulseOn;
                    DotGlow.Opacity = _glowPulseOn ? 0.6 : 0.15;
                };
                _dotStateTimer.Start();
                break;

            case DotState.Waiting:
                StatusTitle.Text = "Approval needed";
                DotArea.ToolTip = "Needs approval";
                DotArea.BorderBrush = new SolidColorBrush(Color.FromRgb(0xD9, 0x77, 0x06));
                GlowBrush.Color = Color.FromRgb(0xD9, 0x77, 0x06);
                DotFill.Color   = Color.FromRgb(0xD9, 0x77, 0x06);
                DotGlow.Opacity = 0.45;
                break;

            case DotState.Blocked:
                StatusTitle.Text = "Offline";
                DotArea.ToolTip = "Offline";
                DotArea.BorderBrush = new SolidColorBrush(Color.FromRgb(0xDC, 0x26, 0x26));
                GlowBrush.Color = Color.FromRgb(0xDC, 0x26, 0x26);
                DotFill.Color   = Color.FromRgb(0xDC, 0x26, 0x26);
                DotGlow.Opacity = 0.45;
                break;

            case DotState.Done:
                DotArea.ToolTip = "Completed";
                DotArea.BorderBrush = new SolidColorBrush(Color.FromRgb(0x18, 0xA0, 0x58));
                DotFill.Color   = Color.FromRgb(0x18, 0xA0, 0x58);
                GlowBrush.Color = Color.FromRgb(0x18, 0xA0, 0x58);
                DotGlow.Opacity = 0.6;
                // Flash then fade back to idle after 1.2s
                _dotStateTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1200) };
                _dotStateTimer.Tick += (_, _) =>
                {
                    _dotStateTimer?.Stop();
                    _dotStateTimer = null;
                    ApplyDotState(DotState.Idle);
                };
                _dotStateTimer.Start();
                break;
        }
    }

    // ── Thinking dot animation (in card) ──────────────────────────────────────

    private void StartThinkingAnimation()
    {
        if (_thinkingTimer != null) return;
        _thinkingStep = 0;
        _thinkingTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(180) };
        _thinkingTimer.Tick += ThinkingTick;
        _thinkingTimer.Start();
    }

    private void StopThinkingAnimation()
    {
        _thinkingTimer?.Stop();
        _thinkingTimer = null;
        SetThinkingDot(TDot1Brush, false);
        SetThinkingDot(TDot2Brush, false);
        SetThinkingDot(TDot3Brush, false);
    }

    private void ThinkingTick(object? sender, EventArgs e)
    {
        _thinkingStep = (_thinkingStep + 1) % 6;
        SetThinkingDot(TDot1Brush, _thinkingStep is 0 or 1);
        SetThinkingDot(TDot2Brush, _thinkingStep is 1 or 2);
        SetThinkingDot(TDot3Brush, _thinkingStep is 2 or 3);
    }

    private static void SetThinkingDot(SolidColorBrush brush, bool active)
        => brush.Color = active
            ? Color.FromRgb(0x2F, 0x6B, 0xFF)
            : Color.FromRgb(0x87, 0x92, 0xA2);

    // ── Mic listening callback ─────────────────────────────────────────────────

    private void OnListeningStateChanged(bool isListening)
    {
        if (isListening && AudioPlayer.IsPlaying) AudioPlayer.Stop(); // barge-in
        Dispatcher.BeginInvoke(() =>
        {
            if (isListening)
            {
                TalkButton.Content = "Stop";
                ApplyDotState(DotState.Listening);
            }
            else if (!_isBusy)
            {
                TalkButton.Content = "Talk";
                ApplyDotState(DotState.Watching);
            }
        });
    }

    // ── DPI ───────────────────────────────────────────────────────────────────

    private double GetDpiScale()
    {
        var src = PresentationSource.FromVisual(this);
        return src?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
    }

    // ── Cleanup ────────────────────────────────────────────────────────────────

    protected override void OnClosed(EventArgs e)
    {
        _dotStateTimer?.Stop();
        _thinkingTimer?.Stop();
        _responseFlushTimer.Stop();
        _cursorFollowTimer?.Stop();
        _banner.Dismiss();
        _cursorResponseOverlay.Dispose();
        AudioCapture.ListeningStateChanged -= OnListeningStateChanged;
        var hwnd = new WindowInteropHelper(this).Handle;
        UnregisterHotKey(hwnd, HOTKEY_ID);
        base.OnClosed(e);
    }
}
