// Compact proactive banner: predictable top-center lane, restrained, and separate from the chat surface.

using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using Button = System.Windows.Controls.Button;
using Brushes = System.Windows.Media.Brushes;
using Color = System.Windows.Media.Color;
using HorizontalAlignment = System.Windows.HorizontalAlignment;
using Orientation = System.Windows.Controls.Orientation;
using Ellipse = System.Windows.Shapes.Ellipse;

namespace Marrow.UI;

public sealed class ProactiveBanner
{
    private Window? _window;
    private DispatcherTimer? _dismissTimer;

    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT pt);
    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X; public int Y; }

    public void Show(
        string text,
        bool requiresConfirmation,
        Action? onAccept = null,
        Action? onOpen = null,
        string topic = "",
        double? targetX = null,
        double? targetY = null)
    {
        Dismiss();

        var work = SystemParameters.WorkArea;
        var width = Math.Min(620, Math.Max(460, work.Width * 0.44));
        width = Math.Min(width, work.Width - 32);
        const int height = 84;
        var accent = AccentFor(topic, requiresConfirmation);
        var (left, top) = PositionAtTopCenter(work, width);

        _window = new Window
        {
            Width = width,
            Height = height,
            Left = left,
            Top = top,
            WindowStyle = WindowStyle.None,
            AllowsTransparency = true,
            Background = Brushes.Transparent,
            Topmost = true,
            ShowInTaskbar = false,
            ResizeMode = ResizeMode.NoResize,
        };

        var root = new Button
        {
            Background = new SolidColorBrush(Color.FromArgb(250, 255, 255, 255)),
            BorderBrush = new SolidColorBrush(Color.FromRgb(221, 228, 238)),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(14, 12, 12, 12),
            Cursor = System.Windows.Input.Cursors.Hand,
            Template = RoundedButtonTemplate(8),
        };
        root.Click += (_, _) =>
        {
            if (onOpen is null) return;
            Dismiss();
            onOpen();
        };

        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var iconBox = new Border
        {
            Width = 24,
            Height = 24,
            CornerRadius = new CornerRadius(8),
            Background = new SolidColorBrush(Color.FromArgb(24, accent.R, accent.G, accent.B)),
            Margin = new Thickness(0, 1, 10, 0),
            VerticalAlignment = VerticalAlignment.Top,
            Child = new Ellipse
            {
                Width = 7,
                Height = 7,
                Fill = new SolidColorBrush(accent),
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
            },
        };
        Grid.SetColumn(iconBox, 0);
        grid.Children.Add(iconBox);

        var copy = new StackPanel
        {
            Orientation = Orientation.Vertical,
            VerticalAlignment = VerticalAlignment.Center,
        };
        Grid.SetColumn(copy, 1);
        copy.Children.Add(new TextBlock
        {
            Text = requiresConfirmation ? "Risk" : LabelFor(topic),
            Foreground = new SolidColorBrush(accent),
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            TextTrimming = TextTrimming.CharacterEllipsis,
        });
        copy.Children.Add(new TextBlock
        {
            Text = text,
            Foreground = new SolidColorBrush(Color.FromRgb(0x17, 0x20, 0x33)),
            FontSize = 13,
            FontWeight = FontWeights.Normal,
            TextWrapping = TextWrapping.Wrap,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxHeight = 36,
            LineHeight = 17,
            Margin = new Thickness(0, 3, 0, 0),
        });
        grid.Children.Add(copy);

        var actions = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(14, 0, 0, 0),
        };
        Grid.SetColumn(actions, 2);

        if (onAccept is not null)
        {
            var review = new Button
            {
                Content = requiresConfirmation ? "Review" : "Run",
                Margin = new Thickness(8, 0, 0, 0),
                Padding = new Thickness(12, 5, 12, 5),
                Background = new SolidColorBrush(accent),
                BorderBrush = new SolidColorBrush(accent),
                Foreground = Brushes.White,
                BorderThickness = new Thickness(1),
                Cursor = System.Windows.Input.Cursors.Hand,
                Template = RoundedButtonTemplate(7),
            };
            review.Click += (_, e) =>
            {
                e.Handled = true;
                Dismiss();
                onAccept();
            };
            actions.Children.Add(review);
        }

        var close = new Button
        {
            Content = "Not now",
            Width = 62,
            Height = 24,
            Padding = new Thickness(0),
            Margin = new Thickness(6, 0, 0, 0),
            Background = new SolidColorBrush(Color.FromRgb(0xF1, 0xF5, 0xF9)),
            BorderThickness = new Thickness(1),
            BorderBrush = new SolidColorBrush(Color.FromRgb(0xDD, 0xE4, 0xEE)),
            Foreground = new SolidColorBrush(Color.FromRgb(0x56, 0x65, 0x7A)),
            FontSize = 11,
            Cursor = System.Windows.Input.Cursors.Hand,
            Template = RoundedButtonTemplate(7),
        };
        close.Click += (_, e) =>
        {
            e.Handled = true;
            Dismiss();
        };
        actions.Children.Add(close);
        grid.Children.Add(actions);

        root.Content = grid;
        _window.Content = root;
        _window.Show();

        _dismissTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(requiresConfirmation ? 18 : 9) };
        _dismissTimer.Tick += (_, _) => Dismiss();
        _dismissTimer.Start();
    }

    public void Dismiss()
    {
        _dismissTimer?.Stop();
        _dismissTimer = null;
        _window?.Close();
        _window = null;
    }

    private static ControlTemplate RoundedButtonTemplate(double radius)
    {
        var template = new ControlTemplate(typeof(Button));
        var border = new FrameworkElementFactory(typeof(Border));
        border.SetValue(Border.CornerRadiusProperty, new CornerRadius(radius));
        border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
        border.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Button.BorderBrushProperty));
        border.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Button.BorderThicknessProperty));
        border.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));

        var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
        presenter.SetValue(FrameworkElement.HorizontalAlignmentProperty, HorizontalAlignment.Center);
        presenter.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
        border.AppendChild(presenter);

        template.VisualTree = border;
        return template;
    }

    private static (double Left, double Top) PositionAtTopCenter(Rect work, double width)
    {
        const double pad = 16;
        var left = work.Left + (work.Width - width) / 2;
        var top = work.Top + pad;
        return (left, top);
    }

    private static (double Left, double Top) PositionNearTarget(Rect work, double width, double height, double? targetX, double? targetY)
    {
        const double pad = 14;
        const double gap = 18;
        var dpi = GetDpiScale();

        double x;
        double y;
        if (targetX is double tx && targetY is double ty)
        {
            x = tx / dpi;
            y = ty / dpi;
        }
        else if (GetCursorPos(out var pt))
        {
            x = pt.X / dpi;
            y = pt.Y / dpi;
        }
        else
        {
            return (work.Right - width - 24, work.Top + 24);
        }

        var left = x + gap;
        var top = y - height * 0.45;
        if (left + width > work.Right - pad) left = x - width - gap;
        left = Math.Min(Math.Max(left, work.Left + pad), work.Right - width - pad);
        top = Math.Min(Math.Max(top, work.Top + pad), work.Bottom - height - pad);
        return (left, top);
    }

    private static double GetDpiScale()
    {
        var source = PresentationSource.FromVisual(System.Windows.Application.Current?.MainWindow);
        return source?.CompositionTarget?.TransformToDevice.M11 ?? 1.0;
    }

    private static Color AccentFor(string topic, bool requiresConfirmation)
    {
        var t = topic.ToLowerInvariant();
        if (requiresConfirmation) return Color.FromRgb(217, 119, 6);
        if (t.Contains("security")) return Color.FromRgb(220, 38, 38);
        if (t.Contains("task") || t.Contains("workflow")) return Color.FromRgb(24, 160, 88);
        if (t.Contains("calendar") || t.Contains("meeting")) return Color.FromRgb(255, 138, 61);
        return Color.FromRgb(47, 107, 255);
    }

    private static string IconFor(string topic, bool requiresConfirmation)
    {
        var t = topic.ToLowerInvariant();
        if (requiresConfirmation) return "!";
        if (t.Contains("security")) return "S";
        if (t.Contains("calendar") || t.Contains("meeting")) return "C";
        if (t.Contains("task") || t.Contains("workflow")) return "T";
        return "*";
    }

    private static string LabelFor(string topic)
    {
        var t = topic.Replace("_", " ").Trim();
        return string.IsNullOrWhiteSpace(t) ? "Suggestion" : t;
    }
}
