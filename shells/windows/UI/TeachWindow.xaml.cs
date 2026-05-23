using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;
using Marrow.Brain;
using Color       = System.Windows.Media.Color;
using WpfButton   = System.Windows.Controls.Button;
using WpfHA       = System.Windows.HorizontalAlignment;
using WpfVA       = System.Windows.VerticalAlignment;
using WpfFont     = System.Windows.Media.FontFamily;

namespace Marrow.UI;

public sealed partial class TeachWindow : Window
{
    private readonly BrainClient _client = BrainClient.Instance;

    private readonly string        _topic;
    private readonly List<TeachStep> _steps;
    private readonly string        _style;
    private int  _currentIndex;
    private bool _quizAnswered;

    private record TeachStep(
        string   Title,
        string   Content,
        string   Type,
        string[] Choices,
        int      CorrectIndex,
        string   Hint
    );

    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT pt);
    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X; public int Y; }

    public TeachWindow(string topic, string stepsJson, string style)
    {
        _topic         = topic;
        _steps         = ParseSteps(stepsJson);
        _style         = style;
        _currentIndex  = 0;

        InitializeComponent();

        TopicLabel.Text = _topic.ToUpperInvariant();
        Width = style == "sidebar" ? 480 : 400;

        Loaded += (_, _) =>
        {
            PositionWindow();
            RenderStep();
            AnimateIn();
        };
    }

    // ── Parsing ───────────────────────────────────────────────────────────────

    private static List<TeachStep> ParseSteps(string json)
    {
        var list = new List<TeachStep>();
        try
        {
            using var doc = JsonDocument.Parse(json);
            foreach (var el in doc.RootElement.EnumerateArray())
            {
                var title   = Str(el, "title");
                var content = Str(el, "content");
                var type    = Str(el, "type", "info");
                var hint    = Str(el, "hint");

                string[] choices = Array.Empty<string>();
                if (el.TryGetProperty("choices", out var ch) && ch.ValueKind == JsonValueKind.Array)
                    choices = ch.EnumerateArray().Select(x => x.GetString() ?? "").Where(s => s.Length > 0).ToArray();

                int correctIndex = 0;
                if (el.TryGetProperty("correctIndex", out var ci) && ci.TryGetInt32(out var idx))
                    correctIndex = idx;

                list.Add(new TeachStep(title, content, type, choices, correctIndex, hint));
            }
        }
        catch { /* malformed JSON */ }
        return list;
    }

    private static string Str(JsonElement el, string key, string fallback = "")
        => el.TryGetProperty(key, out var v) ? v.GetString() ?? fallback : fallback;

    // ── Positioning ───────────────────────────────────────────────────────────

    private void PositionWindow()
    {
        var work = SystemParameters.WorkArea;
        double dpi = GetDpiScale();
        GetCursorPos(out var pt);

        double cursorX = pt.X / dpi;
        double cursorY = pt.Y / dpi;

        double winW = ActualWidth  > 0 ? ActualWidth  : Width + 40;
        double winH = ActualHeight > 0 ? ActualHeight : 340;

        double left = cursorX + 24;
        double top  = cursorY - 60;

        if (left + winW > work.Right  - 16) left = work.Right  - winW - 16;
        if (top  + winH > work.Bottom - 16) top  = work.Bottom - winH - 16;
        if (left < work.Left + 16)          left = work.Left   + 16;
        if (top  < work.Top  + 16)          top  = work.Top    + 16;

        Left = left;
        Top  = top;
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
        RootScale.ScaleY   = 0.92;

        var dur  = new Duration(TimeSpan.FromMilliseconds(160));
        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };

        RootBorder.BeginAnimation(OpacityProperty,
            new DoubleAnimation(0, 1, dur) { EasingFunction = ease });
        RootScale.BeginAnimation(ScaleTransform.ScaleYProperty,
            new DoubleAnimation(0.92, 1.0, dur) { EasingFunction = ease });
    }

    private void AnimateStepTransition(Action render)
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

    private void AnimateOut()
    {
        var anim = new DoubleAnimation(1, 0, new Duration(TimeSpan.FromMilliseconds(110)))
            { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseIn } };
        anim.Completed += (_, _) => Close();
        RootBorder.BeginAnimation(OpacityProperty, anim);
    }

    // ── Rendering ─────────────────────────────────────────────────────────────

    private void RenderStep()
    {
        if (_steps.Count == 0) { Close(); return; }

        var step = _steps[_currentIndex];
        _quizAnswered = false;

        StepCounter.Text = $"{_currentIndex + 1} / {_steps.Count}";
        UpdateProgress();

        // Type badge
        if (step.Type == "quiz")
        {
            TypeBadge.Visibility = Visibility.Visible;
            TypeBadge.Background = new SolidColorBrush(Color.FromRgb(0x7C, 0x7C, 0xFF)) { Opacity = 0.15 };
            TypeLabel.Text       = "QUIZ";
            TypeLabel.Foreground = new SolidColorBrush(Color.FromRgb(0x7C, 0x7C, 0xFF));
            StepTitle.Margin     = new Thickness(18, 4, 18, 8);
        }
        else if (step.Type == "demo")
        {
            TypeBadge.Visibility = Visibility.Visible;
            TypeBadge.Background = new SolidColorBrush(Color.FromRgb(0x22, 0xCC, 0x88)) { Opacity = 0.15 };
            TypeLabel.Text       = "EXAMPLE";
            TypeLabel.Foreground = new SolidColorBrush(Color.FromRgb(0x22, 0xCC, 0x88));
            StepTitle.Margin     = new Thickness(18, 4, 18, 8);
        }
        else
        {
            TypeBadge.Visibility = Visibility.Collapsed;
            StepTitle.Margin     = new Thickness(18, 0, 18, 8);
        }

        StepTitle.Text   = step.Title;
        StepContent.Text = step.Content;

        HideFeedback();

        if (step.Type == "quiz" && step.Choices.Length > 0)
        {
            ChoicesGrid.Visibility = Visibility.Visible;
            ChoicesGrid.Children.Clear();
            for (int i = 0; i < step.Choices.Length; i++)
                ChoicesGrid.Children.Add(BuildChoiceButton(step.Choices[i], i));
            NextBtn.IsEnabled  = false;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x30, 0x30, 0x38));
        }
        else
        {
            ChoicesGrid.Visibility = Visibility.Collapsed;
            ChoicesGrid.Children.Clear();
            NextBtn.IsEnabled  = true;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x7C, 0x7C, 0xFF));
        }

        bool isLast = _currentIndex == _steps.Count - 1;
        NextLabel.Text     = isLast ? "Done ✓" : "Next →";
        PrevBtn.Visibility = _currentIndex > 0 ? Visibility.Visible : Visibility.Collapsed;
        SkipBtn.Visibility = isLast ? Visibility.Collapsed : Visibility.Visible;
    }

    private void UpdateProgress()
    {
        double fraction  = _steps.Count > 1 ? (double)_currentIndex / (_steps.Count - 1) : 1.0;
        double trackWidth = Math.Max(0, RootBorder.ActualWidth - 36);
        if (trackWidth <= 0) trackWidth = Width - 36;

        ProgressFill.BeginAnimation(FrameworkElement.WidthProperty,
            new DoubleAnimation(ProgressFill.Width, trackWidth * fraction,
                new Duration(TimeSpan.FromMilliseconds(280)))
            { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } });
    }

    private WpfButton BuildChoiceButton(string text, int index)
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

        var btn = new WpfButton
        {
            Content         = label,
            Tag             = index,
            Margin          = new Thickness(3),
            Padding         = new Thickness(10, 8, 10, 8),
            Cursor          = System.Windows.Input.Cursors.Hand,
            BorderThickness = new Thickness(1),
            BorderBrush     = new SolidColorBrush(Color.FromRgb(0x2E, 0x2E, 0x38)),
            Background      = new SolidColorBrush(Color.FromRgb(0x1E, 0x1E, 0x24)),
            Foreground      = new SolidColorBrush(Color.FromRgb(0xC0, 0xC0, 0xCC)),
            Style           = BuildChoiceStyle(),
        };
        btn.Click += ChoiceBtn_Click;
        return btn;
    }

    private static Style BuildChoiceStyle()
    {
        var btnType  = typeof(WpfButton);
        var style    = new Style(btnType);
        var template = new ControlTemplate(btnType);

        var border = new FrameworkElementFactory(typeof(Border));
        border.SetBinding(Border.BackgroundProperty,
            new System.Windows.Data.Binding { RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent), Path = new PropertyPath("Background") });
        border.SetBinding(Border.BorderBrushProperty,
            new System.Windows.Data.Binding { RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent), Path = new PropertyPath("BorderBrush") });
        border.SetBinding(Border.PaddingProperty,
            new System.Windows.Data.Binding { RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent), Path = new PropertyPath("Padding") });
        border.SetValue(Border.CornerRadiusProperty,  new CornerRadius(7));
        border.SetValue(Border.BorderThicknessProperty, new Thickness(1));

        var cp = new FrameworkElementFactory(typeof(ContentPresenter));
        cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, WpfHA.Center);
        cp.SetValue(ContentPresenter.VerticalAlignmentProperty, WpfVA.Center);
        border.AppendChild(cp);

        template.VisualTree = border;
        style.Setters.Add(new Setter(WpfButton.TemplateProperty, template));
        return style;
    }

    // ── Quiz interaction ──────────────────────────────────────────────────────

    private void ChoiceBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_quizAnswered) return;
        var btn      = (WpfButton)sender;
        int selected = (int)btn.Tag;
        var step     = _steps[_currentIndex];
        bool correct = selected == step.CorrectIndex;
        _quizAnswered = true;

        foreach (WpfButton b in ChoicesGrid.Children)
        {
            int idx = (int)b.Tag;
            b.Background = idx == step.CorrectIndex
                ? new SolidColorBrush(Color.FromRgb(0x1A, 0x3A, 0x28))
                : idx == selected && !correct
                    ? new SolidColorBrush(Color.FromRgb(0x3A, 0x18, 0x18))
                    : new SolidColorBrush(Color.FromRgb(0x18, 0x18, 0x1E));
            b.IsEnabled = false;
        }

        if (correct)
        {
            ShowFeedback(isCorrect: true, "Correct! 🎉");
            NextBtn.IsEnabled  = true;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x1A, 0x7C, 0x48));
            if (_currentIndex < _steps.Count - 1)
            {
                var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1400) };
                timer.Tick += (_, _) => { timer.Stop(); Advance(); };
                timer.Start();
            }
        }
        else
        {
            string msg = string.IsNullOrWhiteSpace(step.Hint)
                ? "Not quite — give it another think, then tap Next."
                : $"Hint: {step.Hint}";
            ShowFeedback(isCorrect: false, msg);
            NextBtn.IsEnabled  = true;
            NextBtn.Background = new SolidColorBrush(Color.FromRgb(0x7C, 0x7C, 0xFF));
        }

        _ = _client.SendTeachResponseAsync(
            _currentIndex,
            correct ? "quiz_correct" : "quiz_wrong",
            ((TextBlock)btn.Content).Text);
    }

    private void ShowFeedback(bool isCorrect, string message)
    {
        FeedbackBorder.Background = isCorrect
            ? new SolidColorBrush(Color.FromRgb(0x12, 0x28, 0x1C))
            : new SolidColorBrush(Color.FromRgb(0x28, 0x12, 0x12));
        FeedbackIcon.Text        = isCorrect ? "✓" : "✗";
        FeedbackIcon.Foreground  = isCorrect
            ? new SolidColorBrush(Color.FromRgb(0x22, 0xCC, 0x70))
            : new SolidColorBrush(Color.FromRgb(0xFF, 0x55, 0x55));
        FeedbackText.Text        = message;
        FeedbackText.Foreground  = isCorrect
            ? new SolidColorBrush(Color.FromRgb(0x80, 0xD0, 0xA0))
            : new SolidColorBrush(Color.FromRgb(0xD0, 0x80, 0x80));
        FeedbackBorder.Visibility = Visibility.Visible;
    }

    private void HideFeedback() => FeedbackBorder.Visibility = Visibility.Collapsed;

    // ── Navigation ────────────────────────────────────────────────────────────

    private void Advance()
    {
        if (_currentIndex >= _steps.Count - 1)
        {
            _ = _client.SendTeachResponseAsync(_currentIndex, "lesson_complete");
            AnimateOut();
            return;
        }
        _currentIndex++;
        AnimateStepTransition(RenderStep);
    }

    private void NextBtn_Click(object sender, RoutedEventArgs e) => Advance();
    private void PrevBtn_Click(object sender, RoutedEventArgs e)
    {
        if (_currentIndex <= 0) return;
        _currentIndex--;
        AnimateStepTransition(RenderStep);
    }

    private void SkipBtn_Click(object sender, RoutedEventArgs e)
    {
        _ = _client.SendTeachResponseAsync(_currentIndex, "lesson_skipped");
        AnimateOut();
    }

    private void CloseBtn_Click(object sender, RoutedEventArgs e)
    {
        _ = _client.SendTeachResponseAsync(_currentIndex, "lesson_closed");
        AnimateOut();
    }

    // ── Drag ─────────────────────────────────────────────────────────────────

    private void Header_MouseLeftButtonDown(object sender, System.Windows.Input.MouseButtonEventArgs e)
    {
        try { DragMove(); } catch { }
    }
}
