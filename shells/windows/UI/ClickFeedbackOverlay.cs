using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Shapes;
using System.Windows.Threading;
using WpfApplication = System.Windows.Application;
using WpfBrushes = System.Windows.Media.Brushes;
using WpfColor = System.Windows.Media.Color;
using WpfHA = System.Windows.HorizontalAlignment;
using WpfPoint = System.Windows.Point;

namespace Marrow.UI;

public enum ClickFeedbackKind
{
    Move,
    Click,
    Scroll,
}

public static class ClickFeedbackOverlay
{
    public static void ShowAt(int physicalX, int physicalY, ClickFeedbackKind kind)
    {
        var dispatcher = WpfApplication.Current?.Dispatcher;
        if (dispatcher is null) return;

        dispatcher.BeginInvoke(() => ShowCore(physicalX, physicalY, kind), DispatcherPriority.Send);
    }

    private static void ShowCore(int physicalX, int physicalY, ClickFeedbackKind kind)
    {
        var dpi = GetDpiScale();
        var size = kind switch
        {
            ClickFeedbackKind.Move => 34.0,
            ClickFeedbackKind.Scroll => 44.0,
            _ => 58.0,
        };

        var accent = kind switch
        {
            ClickFeedbackKind.Move => WpfColor.FromRgb(0x7C, 0xC8, 0xFF),
            ClickFeedbackKind.Scroll => WpfColor.FromRgb(0xF5, 0xA5, 0x24),
            _ => WpfColor.FromRgb(0x7C, 0x7C, 0xFF),
        };

        var window = new Window
        {
            Width = size,
            Height = size,
            Left = physicalX / dpi - size / 2,
            Top = physicalY / dpi - size / 2,
            WindowStyle = WindowStyle.None,
            AllowsTransparency = true,
            Background = WpfBrushes.Transparent,
            Topmost = true,
            ShowInTaskbar = false,
            ShowActivated = false,
            ResizeMode = ResizeMode.NoResize,
            IsHitTestVisible = false,
            Focusable = false,
        };

        var scale = new ScaleTransform(0.45, 0.45);
        var ring = new Ellipse
        {
            Width = size - 8,
            Height = size - 8,
            StrokeThickness = kind == ClickFeedbackKind.Move ? 1.5 : 2.4,
            Stroke = new SolidColorBrush(accent),
            Fill = new SolidColorBrush(WpfColor.FromArgb(kind == ClickFeedbackKind.Click ? (byte)28 : (byte)16, accent.R, accent.G, accent.B)),
            RenderTransform = scale,
            RenderTransformOrigin = new WpfPoint(0.5, 0.5),
            HorizontalAlignment = WpfHA.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Opacity = 0.95,
        };

        var dot = new Ellipse
        {
            Width = 7,
            Height = 7,
            Fill = new SolidColorBrush(accent),
            HorizontalAlignment = WpfHA.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Opacity = kind == ClickFeedbackKind.Move ? 0.75 : 1.0,
        };

        var grid = new Grid();
        grid.Children.Add(ring);
        grid.Children.Add(dot);
        window.Content = grid;
        window.Show();

        var duration = new Duration(TimeSpan.FromMilliseconds(kind == ClickFeedbackKind.Move ? 260 : 420));
        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };

        scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(0.45, 1.18, duration) { EasingFunction = ease });
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.45, 1.18, duration) { EasingFunction = ease });
        ring.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0.95, 0, duration) { EasingFunction = ease });
        dot.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(dot.Opacity, 0, duration) { EasingFunction = ease });

        var timer = new DispatcherTimer { Interval = duration.TimeSpan + TimeSpan.FromMilliseconds(40) };
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            window.Close();
        };
        timer.Start();
    }

    private static double GetDpiScale()
    {
        var source = PresentationSource.FromVisual(WpfApplication.Current?.MainWindow);
        return source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
    }
}
