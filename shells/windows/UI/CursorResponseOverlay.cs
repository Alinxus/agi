using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Threading;
using Brushes = System.Windows.Media.Brushes;
using Color = System.Windows.Media.Color;
using FontFamily = System.Windows.Media.FontFamily;

namespace Marrow.UI;

// A WPF port of the MIT-licensed Clicky cursor response overlay pattern:
// stream short ambient answers near the cursor without stealing focus.
public sealed class CursorResponseOverlay : IDisposable
{
    private readonly Window _window;
    private readonly Border _bubble;
    private readonly TextBlock _text;
    private readonly DispatcherTimer _trackingTimer;
    private readonly DispatcherTimer _hideTimer;
    private string _currentText = "";
    private bool _isVisible;

    private const double OffsetX = 22;
    private const double OffsetY = 8;
    private const double MaxWidth = 340;

    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_NOACTIVATE = 0x08000000;

    public CursorResponseOverlay()
    {
        _text = new TextBlock
        {
            Text = "",
            Foreground = new SolidColorBrush(Color.FromRgb(0xEC, 0xEE, 0xED)),
            FontFamily = new FontFamily("Segoe UI Variable, Segoe UI"),
            FontSize = 13,
            FontWeight = FontWeights.Normal,
            LineHeight = 19,
            TextWrapping = TextWrapping.Wrap,
            MaxWidth = 300,
        };

        _bubble = new Border
        {
            Child = _text,
            Background = new SolidColorBrush(Color.FromArgb(244, 23, 25, 24)),
            BorderBrush = new SolidColorBrush(Color.FromArgb(80, 55, 59, 57)),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 10, 14, 10),
            Effect = new DropShadowEffect
            {
                Color = Colors.Black,
                BlurRadius = 18,
                ShadowDepth = 7,
                Opacity = 0.34,
            },
            IsHitTestVisible = false,
        };

        _window = new Window
        {
            Content = _bubble,
            Width = MaxWidth,
            SizeToContent = SizeToContent.WidthAndHeight,
            WindowStyle = WindowStyle.None,
            AllowsTransparency = true,
            Background = Brushes.Transparent,
            ResizeMode = ResizeMode.NoResize,
            ShowInTaskbar = false,
            ShowActivated = false,
            Topmost = true,
            Focusable = false,
            IsHitTestVisible = false,
            Visibility = Visibility.Hidden,
            Opacity = 0,
        };

        _window.SourceInitialized += (_, _) =>
        {
            var hwnd = new WindowInteropHelper(_window).Handle;
            var exStyle = GetWindowLong(hwnd, GWL_EXSTYLE);
            SetWindowLong(hwnd, GWL_EXSTYLE, exStyle | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW);
        };

        _trackingTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(16) };
        _trackingTimer.Tick += (_, _) => PositionNearCursor();

        _hideTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(6) };
        _hideTimer.Tick += (_, _) => FadeOut();
    }

    public void BeginStreaming()
    {
        _hideTimer.Stop();
        _currentText = "";
        _text.Text = "...";
        _window.Opacity = 1;
        _window.Visibility = Visibility.Visible;
        if (!_window.IsVisible) _window.Show();
        _window.Show();
        _isVisible = true;
        PositionNearCursor();
        _trackingTimer.Start();
    }

    public void UpdateText(string text)
    {
        _currentText = text;
        _text.Text = string.IsNullOrWhiteSpace(text) ? "..." : text.Trim();
        if (!_isVisible) BeginStreaming();
        PositionNearCursor();
    }

    public void FinishStreaming()
    {
        if (!_isVisible) return;
        _trackingTimer.Stop();
        _hideTimer.Stop();
        _hideTimer.Interval = TimeSpan.FromSeconds(6);
        _hideTimer.Start();
    }

    public void ShowAt(double x, double y, string text, int holdSeconds = 4)
    {
        _trackingTimer.Stop();
        _hideTimer.Stop();
        _hideTimer.Interval = TimeSpan.FromSeconds(Math.Max(1, holdSeconds));
        _currentText = text;
        _text.Text = string.IsNullOrWhiteSpace(text) ? "Right here." : text.Trim();
        _window.Opacity = 1;
        _window.Visibility = Visibility.Visible;
        if (!_window.IsVisible) _window.Show();
        _window.Show();
        _isVisible = true;
        PositionNearPoint(x, y);
        _hideTimer.Start();
    }

    public void Hide()
    {
        _trackingTimer.Stop();
        _hideTimer.Stop();
        _isVisible = false;
        _currentText = "";
        _text.Text = "";
        _window.Hide();
    }

    private void FadeOut()
    {
        _hideTimer.Stop();
        var animation = new DoubleAnimation(1, 0, new Duration(TimeSpan.FromMilliseconds(320)))
        {
            EasingFunction = new CubicEase { EasingMode = EasingMode.EaseIn },
        };
        animation.Completed += (_, _) => Hide();
        _window.BeginAnimation(UIElement.OpacityProperty, animation);
    }

    private void PositionNearCursor()
    {
        if (!_isVisible || !GetCursorPos(out var point)) return;
        PositionNearPoint(point.X, point.Y);
    }

    private void PositionNearPoint(double pointX, double pointY)
    {
        _window.UpdateLayout();
        var work = SystemParameters.WorkArea;
        var width = Math.Max(_window.ActualWidth, 120);
        var height = Math.Max(_window.ActualHeight, 40);

        var x = pointX + OffsetX;
        var y = pointY + OffsetY;

        if (x + width > work.Right)
            x = pointX - OffsetX - width;
        if (y + height > work.Bottom)
            y = pointY - OffsetY - height;

        _window.Left = Math.Max(work.Left + 8, Math.Min(x, work.Right - width - 8));
        _window.Top = Math.Max(work.Top + 8, Math.Min(y, work.Bottom - height - 8));
    }

    public void Dispose()
    {
        _trackingTimer.Stop();
        _hideTimer.Stop();
        _window.Close();
    }
}
