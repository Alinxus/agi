using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;
using Marrow.Brain;
using Color       = System.Windows.Media.Color;
using WpfBtn      = System.Windows.Controls.Button;
using WpfCheckBox = System.Windows.Controls.CheckBox;
using WpfCursors  = System.Windows.Input.Cursors;
using WpfFont     = System.Windows.Media.FontFamily;
using WpfHA       = System.Windows.HorizontalAlignment;
using WpfVA       = System.Windows.VerticalAlignment;

namespace Marrow.UI;

public sealed partial class CardWindow : Window
{
    private readonly BrainClient _client = BrainClient.Instance;

    private readonly string            _flowId;
    private readonly string            _topic;
    private readonly List<CardStep>    _steps;
    private readonly string            _anchor;
    private readonly string            _style;
    private readonly double?           _targetX;
    private readonly double?           _targetY;
    private readonly RECT?             _foregroundRect;
    private int  _currentIndex;
    private bool _interacted;  // quiz answered / checklist in progress
    private enum TooltipSide { None, Left, Right, Above, Below }

    // ── Step model ────────────────────────────────────────────────────────────

    private record CardStep(
        string   Title,
        string   Content,
        string   Type,
        string[] Choices,
        string[] Items,
        string[] Consequences,
        string[] Bullets,
        int      CorrectIndex,
        string   Hint,
        string   Prompt,
        string   Placeholder,
        string   YesLabel,
        string   NoLabel,
        string   Icon
    );

    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT pt);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool GetWindowRect(nint hWnd, out RECT rect);
    [StructLayout(LayoutKind.Sequential)] private struct POINT  { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] private struct RECT   { public int Left; public int Top; public int Right; public int Bottom; }

    // ── Constructor ───────────────────────────────────────────────────────────

    public CardWindow(string flowId, string topic, string stepsJson, string anchor, string style, double? targetX = null, double? targetY = null)
    {
        _flowId  = flowId;
        _topic   = topic;
        _steps   = ParseSteps(stepsJson);
        _anchor  = anchor;
        _style   = style;
        _targetX = targetX;
        _targetY = targetY;
        _foregroundRect = TryGetForegroundRect();

        InitializeComponent();

        TopicLabel.Text = _topic.ToUpperInvariant();
        Width = style == "sidebar" ? 480 : 360;

        Loaded += (_, _) =>
        {
            RenderStep();
            Dispatcher.BeginInvoke(() =>
            {
                UpdateLayout();
                PositionWindow();
                AnimateIn();
            }, DispatcherPriority.Loaded);
        };
    }

    // ── Parsing ───────────────────────────────────────────────────────────────

    private static List<CardStep> ParseSteps(string json)
    {
        var list = new List<CardStep>();
        try
        {
            using var doc = JsonDocument.Parse(json);
            foreach (var el in doc.RootElement.EnumerateArray())
            {
                list.Add(new CardStep(
                    Title:        S(el, "title"),
                    Content:      S(el, "content"),
                    Type:         S(el, "type", "info"),
                    Choices:      Arr(el, "choices"),
                    Items:        Arr(el, "items"),
                    Consequences: Arr(el, "consequences"),
                    Bullets:      Arr(el, "bullets"),
                    CorrectIndex: Int(el, "correctIndex"),
                    Hint:         S(el, "hint"),
                    Prompt:       S(el, "prompt"),
                    Placeholder:  S(el, "placeholder"),
                    YesLabel:     S(el, "yesLabel", "Yes, proceed"),
                    NoLabel:      S(el, "noLabel", "No, cancel"),
                    Icon:         S(el, "icon", "info")
                ));
            }
        }
        catch { /* malformed JSON */ }
        return list;
    }

    private static string   S(JsonElement el, string key, string fallback = "") =>
        el.TryGetProperty(key, out var v) ? v.GetString() ?? fallback : fallback;
    private static int      Int(JsonElement el, string key) =>
        el.TryGetProperty(key, out var v) && v.TryGetInt32(out var n) ? n : 0;
    private static string[] Arr(JsonElement el, string key) =>
        el.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.Array
            ? v.EnumerateArray().Select(x => x.GetString() ?? "").Where(s => s.Length > 0).ToArray()
            : Array.Empty<string>();

    // ── Positioning ───────────────────────────────────────────────────────────

    private void PositionWindow()
    {
        var work = SystemParameters.WorkArea;
        double winW = ActualWidth  > 0 ? ActualWidth  : Width + 28;

        PointerNub.Visibility = Visibility.Collapsed;
        Left = work.Left + (work.Width - winW) / 2;
        Top = work.Top + 24;
    }

    private bool TryResolveTargetPoint(double dpi, out double x, out double y)
    {
        if (_targetX is double tx && _targetY is double ty && double.IsFinite(tx) && double.IsFinite(ty))
        {
            x = tx / dpi;
            y = ty / dpi;
            return true;
        }

        if (_anchor is "cursor" or "point")
        {
            GetCursorPos(out var pt);
            x = pt.X / dpi;
            y = pt.Y / dpi;
            return true;
        }

        if ((_anchor is "active-window" or "foreground-window") && _foregroundRect is RECT rect)
        {
            x = rect.Right / dpi;
            y = (rect.Top + (rect.Bottom - rect.Top) * 0.35) / dpi;
            return true;
        }

        x = 0;
        y = 0;
        return false;
    }

    private void PositionNearPoint(double targetX, double targetY, Rect work, double winW, double winH)
    {
        const double gap = 16;
        const double pad = 12;

        var side = TooltipSide.Right;
        var left = targetX + gap;
        var top = targetY - 72;

        if (left + winW > work.Right - pad)
        {
            side = TooltipSide.Left;
            left = targetX - winW - gap;
        }

        if (left < work.Left + pad)
        {
            side = TooltipSide.Below;
            left = Clamp(targetX - winW / 2, work.Left + pad, work.Right - winW - pad);
            top = targetY + gap;
        }

        if (top + winH > work.Bottom - pad)
        {
            if (side == TooltipSide.Below)
            {
                side = TooltipSide.Above;
                top = targetY - winH - gap;
            }
            else
            {
                top = work.Bottom - winH - pad;
            }
        }

        if (top < work.Top + pad)
        {
            if (side is TooltipSide.Left or TooltipSide.Right)
            {
                top = work.Top + pad;
            }
            else
            {
                side = TooltipSide.Below;
                top = targetY + gap;
            }
        }

        Left = left;
        Top = top;
        PositionPointer(side, targetX - left, targetY - top, winW, winH);
    }

    private void PositionPointer(TooltipSide side, double relX, double relY, double winW, double winH)
    {
        const double nub = 14;
        PointerNub.Visibility = Visibility.Visible;

        switch (side)
        {
            case TooltipSide.Right:
                PointerNub.Points = PointCollection.Parse("12,0 12,18 0,9");
                PointerNub.HorizontalAlignment = WpfHA.Left;
                PointerNub.VerticalAlignment = WpfVA.Top;
                PointerNub.Margin = new Thickness(2, Clamp(relY - 9, nub, winH - nub - 18), 0, 0);
                break;
            case TooltipSide.Left:
                PointerNub.Points = PointCollection.Parse("0,0 0,18 12,9");
                PointerNub.HorizontalAlignment = WpfHA.Left;
                PointerNub.VerticalAlignment = WpfVA.Top;
                PointerNub.Margin = new Thickness(Math.Max(0, winW - 14), Clamp(relY - 9, nub, winH - nub - 18), 0, 0);
                break;
            case TooltipSide.Below:
                PointerNub.Points = PointCollection.Parse("0,12 18,12 9,0");
                PointerNub.HorizontalAlignment = WpfHA.Left;
                PointerNub.VerticalAlignment = WpfVA.Top;
                PointerNub.Margin = new Thickness(Clamp(relX - 9, nub, winW - nub - 18), 2, 0, 0);
                break;
            case TooltipSide.Above:
                PointerNub.Points = PointCollection.Parse("0,0 18,0 9,12");
                PointerNub.HorizontalAlignment = WpfHA.Left;
                PointerNub.VerticalAlignment = WpfVA.Top;
                PointerNub.Margin = new Thickness(Clamp(relX - 9, nub, winW - nub - 18), Math.Max(0, winH - 14), 0, 0);
                break;
            default:
                PointerNub.Visibility = Visibility.Collapsed;
                break;
        }
    }

    private static double Clamp(double value, double min, double max)
    {
        if (max < min) return min;
        return Math.Min(Math.Max(value, min), max);
    }

    private static RECT? TryGetForegroundRect()
    {
        try
        {
            var hWnd = GetForegroundWindow();
            return hWnd != 0 && GetWindowRect(hWnd, out var rect) ? rect : null;
        }
        catch { return null; }
    }

    private double GetDpiScale()
    {
        var src = PresentationSource.FromVisual(this);
        return src?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
    }

    // ── Animations ────────────────────────────────────────────────────────────

    private void AnimateIn()
    {
        RootBorder.Opacity = 0;
        RootScale.ScaleY   = 0.93;

        var dur  = new Duration(TimeSpan.FromMilliseconds(160));
        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
        RootBorder.BeginAnimation(OpacityProperty,  new DoubleAnimation(0, 1, dur)       { EasingFunction = ease });
        RootScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.93, 1.0, dur) { EasingFunction = ease });
    }

    private void AnimateOut()
    {
        var anim = new DoubleAnimation(1, 0, new Duration(TimeSpan.FromMilliseconds(110)))
            { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseIn } };
        anim.Completed += (_, _) => Close();
        RootBorder.BeginAnimation(OpacityProperty, anim);
    }

    private void CrossFade(Action render)
    {
        var fadeOut = new DoubleAnimation(1, 0, new Duration(TimeSpan.FromMilliseconds(80)));
        fadeOut.Completed += (_, _) =>
        {
            render();
            RootBorder.BeginAnimation(OpacityProperty,
                new DoubleAnimation(0, 1, new Duration(TimeSpan.FromMilliseconds(120)))
                { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } });
        };
        RootBorder.BeginAnimation(OpacityProperty, fadeOut);
    }

    // ── Rendering ─────────────────────────────────────────────────────────────

    private void RenderStep()
    {
        if (_steps.Count == 0) { Close(); return; }
        var step = _steps[_currentIndex];
        _interacted = false;

        // Progress
        bool multiStep = _steps.Count > 1;
        ProgressTrack.Visibility = multiStep ? Visibility.Visible : Visibility.Collapsed;
        if (multiStep)
        {
            StepCounter.Text  = $"{_currentIndex + 1} / {_steps.Count}";
            UpdateProgress();
        }
        else
        {
            StepCounter.Text = "";
        }

        // Reset all interactive panels
        HideAllInteractive();
        HideFeedback();
        ConfirmNav.Visibility  = Visibility.Collapsed;
        StandardNav.Visibility = Visibility.Visible;

        // Type badge + accent color
        ApplyTypeBadge(step.Type);

        StepTitle.Text   = step.Title;
        StepContent.Text = step.Content;

        // Step-type specific rendering
        switch (step.Type)
        {
            case "quiz":
                RenderChoices(step, isQuiz: true);
                break;
            case "choice":
                RenderChoices(step, isQuiz: false);
                break;
            case "checklist":
                RenderChecklist(step);
                break;
            case "input":
                RenderInput(step);
                break;
            case "confirm":
                RenderConfirm(step);
                return;  // confirm has its own nav — skip standard nav setup
            case "summary":
                RenderSummary(step);
                break;
        }

        // Standard nav buttons
        bool isLast  = _currentIndex == _steps.Count - 1;
        bool isQuizStep = step.Type == "quiz";
        bool isChoiceStep = step.Type == "choice";
        bool isInputStep = step.Type == "input";
        bool isCheckStep = step.Type == "checklist";

        PrevBtn.Visibility = _currentIndex > 0 ? Visibility.Visible : Visibility.Collapsed;

        if (step.Type == "summary")
        {
            // Summary: Dismiss only, no Prev/Skip
            SkipBtn.Visibility = Visibility.Collapsed;
            PrevBtn.Visibility = Visibility.Collapsed;
            NextLabel.Text = "Dismiss";
            NextBtn.IsEnabled  = true;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x30, 0x30, 0x38));
        }
        else if (isChoiceStep)
        {
            // Choice: no Next button — the choice IS the action
            StandardNav.Visibility = Visibility.Collapsed;
        }
        else if (isQuizStep)
        {
            SkipBtn.Visibility = Visibility.Collapsed;
            NextLabel.Text     = isLast ? "Done ✓" : "Next →";
            NextBtn.IsEnabled  = false;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x30, 0x30, 0x38));
        }
        else if (isCheckStep)
        {
            SkipBtn.Visibility = Visibility.Collapsed;
            NextLabel.Text     = "Continue";
            NextBtn.IsEnabled  = false;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x30, 0x30, 0x38));
        }
        else if (isInputStep)
        {
            SkipBtn.Visibility = Visibility.Collapsed;
            NextLabel.Text     = "Submit →";
            NextBtn.IsEnabled  = true;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x7C, 0x7C, 0xFF));
        }
        else
        {
            SkipBtn.Visibility = isLast ? Visibility.Collapsed : Visibility.Visible;
            NextLabel.Text     = isLast ? "Done ✓" : "Next →";
            NextBtn.IsEnabled  = true;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x7C, 0x7C, 0xFF));
        }
    }

    private void ApplyTypeBadge(string type)
    {
        switch (type)
        {
            case "quiz":
                ShowBadge("QUIZ", Color.FromRgb(0x7C, 0x7C, 0xFF));
                StepTitle.Margin = new Thickness(18, 4, 18, 8);
                break;
            case "demo":
                ShowBadge("EXAMPLE", Color.FromRgb(0x22, 0xCC, 0x88));
                StepTitle.Margin = new Thickness(18, 4, 18, 8);
                break;
            case "choice":
                ShowBadge("DECIDE", Color.FromRgb(0xF0, 0xA0, 0x30));
                AccentDot.Color = Color.FromRgb(0xF0, 0xA0, 0x30);
                StepTitle.Margin = new Thickness(18, 4, 18, 8);
                break;
            case "confirm":
                ShowBadge("ACTION NEEDED", Color.FromRgb(0xFF, 0x70, 0x40));
                AccentDot.Color = Color.FromRgb(0xFF, 0x70, 0x40);
                StepTitle.Margin = new Thickness(18, 4, 18, 8);
                break;
            case "summary":
                ShowBadge("DONE", Color.FromRgb(0x22, 0xCC, 0x70));
                AccentDot.Color = Color.FromRgb(0x22, 0xCC, 0x70);
                StepTitle.Margin = new Thickness(18, 4, 18, 8);
                break;
            case "checklist":
                ShowBadge("CHECKLIST", Color.FromRgb(0x50, 0xC8, 0xFF));
                AccentDot.Color = Color.FromRgb(0x50, 0xC8, 0xFF);
                StepTitle.Margin = new Thickness(18, 4, 18, 8);
                break;
            case "input":
                ShowBadge("INPUT NEEDED", Color.FromRgb(0xA0, 0x80, 0xFF));
                AccentDot.Color = Color.FromRgb(0xA0, 0x80, 0xFF);
                StepTitle.Margin = new Thickness(18, 4, 18, 8);
                break;
            default:
                TypeBadge.Visibility = Visibility.Collapsed;
                AccentDot.Color = Color.FromRgb(0x7C, 0x7C, 0xFF);
                StepTitle.Margin = new Thickness(18, 0, 18, 8);
                break;
        }
    }

    private void ShowBadge(string text, Color accent)
    {
        TypeBadge.Visibility = Visibility.Visible;
        TypeBadge.Background = new SolidColorBrush(accent) { Opacity = 0.15 };
        TypeLabel.Text       = text;
        TypeLabel.Foreground = new SolidColorBrush(accent);
    }

    // ── Step-type renderers ───────────────────────────────────────────────────

    private void RenderChoices(CardStep step, bool isQuiz)
    {
        ChoicesGrid.Visibility = Visibility.Visible;
        ChoicesGrid.Children.Clear();
        var choices = step.Choices.Length > 0 ? step.Choices : new[] { "Yes", "No" };
        foreach (var (choice, i) in choices.Select((c, i) => (c, i)))
            ChoicesGrid.Children.Add(BuildChoiceButton(choice, i, isQuiz));
    }

    private void RenderChecklist(CardStep step)
    {
        ChecklistScroll.Visibility = Visibility.Visible;
        ChecklistPanel.Children.Clear();
        foreach (var item in step.Items)
        {
            var cb = new WpfCheckBox
            {
                Content   = new TextBlock { Text = item, TextWrapping = TextWrapping.Wrap, FontSize = 13, FontFamily = new WpfFont("Segoe UI Variable, Segoe UI"), Foreground = new SolidColorBrush(Color.FromRgb(0xB0, 0xB0, 0xC0)) },
                Foreground = new SolidColorBrush(Color.FromRgb(0xB0, 0xB0, 0xC0)),
                Margin     = new Thickness(0, 4, 0, 4),
                Cursor     = WpfCursors.Hand,
            };
            cb.Checked   += (_, _) => UpdateChecklistProgress();
            cb.Unchecked += (_, _) => UpdateChecklistProgress();
            ChecklistPanel.Children.Add(cb);
        }
    }

    private void RenderInput(CardStep step)
    {
        InputArea.Visibility = Visibility.Visible;
        CardInput.Text = "";
        if (!string.IsNullOrEmpty(step.Placeholder))
        {
            // Simple placeholder simulation via tag
            CardInput.Tag = step.Placeholder;
        }
        Dispatcher.BeginInvoke(() => CardInput.Focus(), DispatcherPriority.Input);
    }

    private void RenderConfirm(CardStep step)
    {
        // Show consequences if any
        if (step.Consequences.Length > 0)
        {
            ConsequencesList.Visibility = Visibility.Visible;
            ConsequencesList.Children.Clear();
            foreach (var c in step.Consequences)
            {
                ConsequencesList.Children.Add(new TextBlock
                {
                    Text        = $"• {c}",
                    Foreground  = new SolidColorBrush(Color.FromRgb(0xD0, 0x80, 0x60)),
                    FontSize    = 12,
                    FontFamily  = new WpfFont("Segoe UI Variable, Segoe UI"),
                    TextWrapping = TextWrapping.Wrap,
                    Margin      = new Thickness(0, 2, 0, 2),
                });
            }
        }

        // Confirm nav
        YesLabel.Text = step.YesLabel;
        NoLabel.Text  = step.NoLabel;
        YesBtn.Background = new SolidColorBrush(Color.FromRgb(0xFF, 0x60, 0x30));
        ConfirmNav.Visibility  = Visibility.Visible;
        StandardNav.Visibility = Visibility.Collapsed;
    }

    private void RenderSummary(CardStep step)
    {
        if (step.Bullets.Length > 0)
        {
            SummaryList.Visibility = Visibility.Visible;
            SummaryList.Children.Clear();
            Color bulletColor = step.Icon == "warning"
                ? Color.FromRgb(0xF0, 0xC0, 0x40)
                : Color.FromRgb(0x60, 0xD0, 0xA0);
            foreach (var b in step.Bullets)
            {
                SummaryList.Children.Add(new TextBlock
                {
                    Text         = $"✓  {b}",
                    Foreground   = new SolidColorBrush(bulletColor),
                    FontSize     = 12,
                    FontFamily   = new WpfFont("Segoe UI Variable, Segoe UI"),
                    TextWrapping = TextWrapping.Wrap,
                    Margin       = new Thickness(0, 2, 0, 2),
                });
            }
        }
    }

    private void HideAllInteractive()
    {
        ChoicesGrid.Visibility     = Visibility.Collapsed;
        ChecklistScroll.Visibility = Visibility.Collapsed;
        InputArea.Visibility       = Visibility.Collapsed;
        ConsequencesList.Visibility = Visibility.Collapsed;
        SummaryList.Visibility     = Visibility.Collapsed;
        ChoicesGrid.Children.Clear();
        ChecklistPanel.Children.Clear();
        ConsequencesList.Children.Clear();
        SummaryList.Children.Clear();
    }

    // ── Progress ──────────────────────────────────────────────────────────────

    private void UpdateProgress()
    {
        double fraction   = _steps.Count > 1 ? (double)_currentIndex / (_steps.Count - 1) : 1.0;
        double trackWidth = Math.Max(0, RootBorder.ActualWidth - 36);
        if (trackWidth <= 0) trackWidth = Width - 36;
        ProgressFill.BeginAnimation(FrameworkElement.WidthProperty,
            new DoubleAnimation(ProgressFill.Width, trackWidth * fraction,
                new Duration(TimeSpan.FromMilliseconds(280)))
            { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } });
    }

    private void UpdateChecklistProgress()
    {
        int total   = ChecklistPanel.Children.Count;
        int checked_ = ChecklistPanel.Children.OfType<WpfCheckBox>().Count(cb => cb.IsChecked == true);
        NextBtn.IsEnabled  = checked_ > 0;
        NextBtn.Background = checked_ == total
            ? new SolidColorBrush(Color.FromRgb(0x1A, 0x7C, 0x48))
            : new SolidColorBrush(Color.FromRgb(0x7C, 0x7C, 0xFF));
    }

    // ── Choice buttons ────────────────────────────────────────────────────────

    private WpfBtn BuildChoiceButton(string text, int index, bool isQuiz)
    {
        var label = new TextBlock
        {
            Text                = text,
            TextWrapping        = TextWrapping.Wrap,
            FontSize            = 12,
            FontFamily          = new WpfFont("Segoe UI Variable, Segoe UI"),
            HorizontalAlignment = WpfHA.Center,
            TextAlignment       = TextAlignment.Center,
        };
        var btn = new WpfBtn
        {
            Content         = label,
            Tag             = index,
            Margin          = new Thickness(3),
            Padding         = new Thickness(10, 9, 10, 9),
            Cursor          = WpfCursors.Hand,
            BorderThickness = new Thickness(1),
            BorderBrush     = new SolidColorBrush(Color.FromRgb(0x2E, 0x2E, 0x38)),
            Background      = new SolidColorBrush(Color.FromRgb(0x1E, 0x1E, 0x26)),
            Foreground      = new SolidColorBrush(Color.FromRgb(0xC0, 0xC0, 0xCC)),
            Style           = BuildChoiceBtnStyle(),
        };
        btn.Click += isQuiz ? QuizChoiceBtn_Click : DecisionChoiceBtn_Click;
        return btn;
    }

    private static Style BuildChoiceBtnStyle()
    {
        var t    = typeof(WpfBtn);
        var tmpl = new ControlTemplate(t);
        var bd   = new FrameworkElementFactory(typeof(Border));
        bd.SetBinding(Border.BackgroundProperty,  new System.Windows.Data.Binding { RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent), Path = new PropertyPath("Background") });
        bd.SetBinding(Border.BorderBrushProperty, new System.Windows.Data.Binding { RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent), Path = new PropertyPath("BorderBrush") });
        bd.SetBinding(Border.PaddingProperty,     new System.Windows.Data.Binding { RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent), Path = new PropertyPath("Padding") });
        bd.SetValue(Border.CornerRadiusProperty,    new CornerRadius(7));
        bd.SetValue(Border.BorderThicknessProperty, new Thickness(1));
        var cp = new FrameworkElementFactory(typeof(ContentPresenter));
        cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, WpfHA.Center);
        cp.SetValue(ContentPresenter.VerticalAlignmentProperty,   WpfVA.Center);
        bd.AppendChild(cp);
        tmpl.VisualTree = bd;
        var style = new Style(t);
        style.Setters.Add(new Setter(WpfBtn.TemplateProperty, tmpl));
        return style;
    }

    // ── Quiz interaction ──────────────────────────────────────────────────────

    private void QuizChoiceBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_interacted) return;
        var btn      = (WpfBtn)sender;
        int selected = (int)btn.Tag;
        var step     = _steps[_currentIndex];
        bool correct = selected == step.CorrectIndex;
        _interacted  = true;

        foreach (WpfBtn b in ChoicesGrid.Children)
        {
            int idx = (int)b.Tag;
            b.Background = idx == step.CorrectIndex
                ? new SolidColorBrush(Color.FromRgb(0x1A, 0x3A, 0x28))
                : idx == selected && !correct
                    ? new SolidColorBrush(Color.FromRgb(0x3A, 0x18, 0x18))
                    : new SolidColorBrush(Color.FromRgb(0x16, 0x16, 0x20));
            b.IsEnabled = false;
        }

        if (correct)
        {
            ShowFeedback(true, "Correct! 🎉");
            NextBtn.IsEnabled  = true;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x1A, 0x7C, 0x48));
            if (_currentIndex < _steps.Count - 1)
            {
                var t = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1400) };
                t.Tick += (_, _) => { t.Stop(); Advance(); };
                t.Start();
            }
        }
        else
        {
            ShowFeedback(false, string.IsNullOrWhiteSpace(step.Hint)
                ? "Not quite — think it through, then tap Next."
                : $"Hint: {step.Hint}");
            NextBtn.IsEnabled  = true;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x7C, 0x7C, 0xFF));
        }

        SendResponse(step, correct ? "quiz_correct" : "quiz_wrong", ((TextBlock)btn.Content).Text);
    }

    // ── Decision choice interaction ───────────────────────────────────────────

    private void DecisionChoiceBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_interacted) return;
        var btn  = (WpfBtn)sender;
        var step = _steps[_currentIndex];
        var ans  = ((TextBlock)btn.Content).Text;
        _interacted = true;

        // Highlight selected
        foreach (WpfBtn b in ChoicesGrid.Children)
        {
            b.Background = b == btn
                ? new SolidColorBrush(Color.FromRgb(0x20, 0x20, 0x60))
                : new SolidColorBrush(Color.FromRgb(0x16, 0x16, 0x20));
            b.IsEnabled = false;
        }
        ShowFeedback(true, $"Got it — '{ans}'.");

        SendResponse(step, "choice_selected", ans);

        // Brief pause then close/advance
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(900) };
        timer.Tick += (_, _) => { timer.Stop(); Advance(); };
        timer.Start();
    }

    // ── Confirm nav ───────────────────────────────────────────────────────────

    private void YesBtn_Click(object sender, RoutedEventArgs e)
    {
        SendResponse(_steps[_currentIndex], "confirmed", "yes");
        ShowFeedback(true, "Confirmed — on it.");
        ConfirmNav.IsEnabled = false;
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(800) };
        timer.Tick += (_, _) => { timer.Stop(); AnimateOut(); };
        timer.Start();
    }

    private void NoBtn_Click(object sender, RoutedEventArgs e)
    {
        SendResponse(_steps[_currentIndex], "declined", "no");
        AnimateOut();
    }

    // ── Input interaction ─────────────────────────────────────────────────────

    private void CardInput_KeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (e.Key == Key.Enter && Keyboard.Modifiers == ModifierKeys.None)
        {
            e.Handled = true;
            SubmitInput();
        }
    }

    private void SubmitInput()
    {
        var text = CardInput.Text.Trim();
        if (string.IsNullOrEmpty(text)) return;
        SendResponse(_steps[_currentIndex], "input_submitted", text);
        ShowFeedback(true, "Got it.");
        NextBtn.IsEnabled  = false;
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(700) };
        timer.Tick += (_, _) => { timer.Stop(); Advance(); };
        timer.Start();
    }

    // ── Navigation ────────────────────────────────────────────────────────────

    private void Advance()
    {
        if (_currentIndex >= _steps.Count - 1)
        {
            var step = _steps[_currentIndex];
            if (step.Type == "input") SubmitInput(); else SendResponse(step, "completed", "");
            AnimateOut();
            return;
        }
        _currentIndex++;
        CrossFade(RenderStep);
    }

    private void NextBtn_Click(object sender, RoutedEventArgs e)
    {
        var step = _steps[_currentIndex];
        if (step.Type == "input")   { SubmitInput(); return; }
        if (step.Type == "summary") { SendResponse(step, "dismissed", ""); AnimateOut(); return; }
        if (step.Type == "checklist")
        {
            var done  = ChecklistPanel.Children.OfType<WpfCheckBox>().Where(cb => cb.IsChecked == true)
                            .Select(cb => ((TextBlock)cb.Content).Text).ToArray();
            SendResponse(step, "checklist_done", string.Join(", ", done));
        }
        Advance();
    }

    private void PrevBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_currentIndex <= 0) return;
        _currentIndex--;
        CrossFade(RenderStep);
    }

    private void SkipBtn_Click(object sender, RoutedEventArgs e)
    {
        SendResponse(_steps[_currentIndex], "closed", "skipped");
        AnimateOut();
    }

    private void CloseBtn_Click(object sender, RoutedEventArgs e)
    {
        SendResponse(_steps[_currentIndex], "closed", "");
        AnimateOut();
    }

    // ── Feedback panel ────────────────────────────────────────────────────────

    private void ShowFeedback(bool ok, string message)
    {
        FeedbackBorder.Background = ok
            ? new SolidColorBrush(Color.FromRgb(0x12, 0x28, 0x1C))
            : new SolidColorBrush(Color.FromRgb(0x28, 0x12, 0x12));
        FeedbackIcon.Text       = ok ? "✓" : "✗";
        FeedbackIcon.Foreground = ok
            ? new SolidColorBrush(Color.FromRgb(0x22, 0xCC, 0x70))
            : new SolidColorBrush(Color.FromRgb(0xFF, 0x55, 0x55));
        FeedbackText.Text       = message;
        FeedbackText.Foreground = ok
            ? new SolidColorBrush(Color.FromRgb(0x80, 0xD0, 0xA0))
            : new SolidColorBrush(Color.FromRgb(0xD0, 0x80, 0x80));
        FeedbackBorder.Visibility = Visibility.Visible;
    }

    private void HideFeedback() => FeedbackBorder.Visibility = Visibility.Collapsed;

    // ── Protocol ──────────────────────────────────────────────────────────────

    private void SendResponse(CardStep step, string action, string answer)
    {
        _ = _client.SendCardFlowResponseAsync(_flowId, _currentIndex, step.Type, action, answer);
    }

    // ── Drag ─────────────────────────────────────────────────────────────────

    private void Header_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        try { DragMove(); } catch { }
    }
}
