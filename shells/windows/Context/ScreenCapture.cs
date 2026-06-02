// Screen capture via GDI32 BitBlt — always captures at PHYSICAL pixel resolution.
// GetSystemMetrics returns physical pixels regardless of DPI scaling.
// SetPhysicalCursorPos in AutomationExecutor matches this coordinate space.

using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace Marrow.Context;

public sealed class ScreenCapture : IDisposable
{
    // Physical screen dimensions — NOT DPI-scaled logical pixels
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
    [DllImport("gdi32.dll")]  static extern bool BitBlt(IntPtr hdcDest, int xDest, int yDest, int width, int height, IntPtr hdcSrc, int xSrc, int ySrc, uint rop);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int   ReleaseDC(IntPtr hwnd, IntPtr hdc);
    [DllImport("gdi32.dll")]  static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll")]  static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int width, int height);
    [DllImport("gdi32.dll")]  static extern IntPtr SelectObject(IntPtr hdc, IntPtr h);
    [DllImport("gdi32.dll")]  static extern bool   DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")]  static extern bool   DeleteObject(IntPtr ho);

    const int SM_CXSCREEN = 0;
    const int SM_CYSCREEN = 1;
    const uint SRCCOPY    = 0x00CC0020;

    public void Initialize() { }

    public Task<(string Base64, int Width, int Height)> CaptureAsync(
        bool withGrid = false,
        int gridColumns = 64,
        int gridRows = 36,
        string quality = "high",
        int maxDimension = 0)
    {
        // Physical pixel dimensions — correct regardless of display scaling
        int width  = GetSystemMetrics(SM_CXSCREEN);
        int height = GetSystemMetrics(SM_CYSCREEN);

        var screenDC   = GetDC(IntPtr.Zero);
        var memDC      = CreateCompatibleDC(screenDC);
        var hBitmap    = CreateCompatibleBitmap(screenDC, width, height);
        var oldBitmap  = SelectObject(memDC, hBitmap);

        try
        {
            BitBlt(memDC, 0, 0, width, height, screenDC, 0, 0, SRCCOPY);
            using var full = Image.FromHbitmap(hBitmap);
            if (withGrid)
            {
                DrawInternalGrid(full, gridColumns, gridRows);
            }

            using var resized = ShouldDownscale(quality, withGrid, full.Width, full.Height, maxDimension)
                ? ResizeToMaxDimension(full, maxDimension)
                : null;
            var output = resized ?? full;

            using var ms  = new MemoryStream();
            output.Save(ms, ImageFormat.Png);
            return Task.FromResult((Convert.ToBase64String(ms.ToArray()), output.Width, output.Height));
        }
        finally
        {
            SelectObject(memDC, oldBitmap);
            DeleteObject(hBitmap);
            DeleteDC(memDC);
            ReleaseDC(IntPtr.Zero, screenDC);
        }
    }

    public void Dispose() { }

    private static bool ShouldDownscale(string quality, bool withGrid, int width, int height, int maxDimension)
    {
        if (withGrid) return false;
        if (!string.Equals(quality, "low", StringComparison.OrdinalIgnoreCase)) return false;
        if (maxDimension <= 0) return false;
        return Math.Max(width, height) > maxDimension;
    }

    private static Bitmap ResizeToMaxDimension(Image source, int maxDimension)
    {
        var scale = Math.Min(maxDimension / (double)source.Width, maxDimension / (double)source.Height);
        var width = Math.Max(1, (int)Math.Round(source.Width * scale));
        var height = Math.Max(1, (int)Math.Round(source.Height * scale));
        var dest = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        using var g = Graphics.FromImage(dest);
        g.CompositingQuality = CompositingQuality.HighSpeed;
        g.InterpolationMode = InterpolationMode.Bilinear;
        g.SmoothingMode = SmoothingMode.HighSpeed;
        g.DrawImage(source, 0, 0, width, height);
        return dest;
    }

    private static void DrawInternalGrid(Image bmp, int columnsInput, int rowsInput)
    {
        var columns = Math.Clamp(columnsInput, 4, 160);
        var rows = Math.Clamp(rowsInput, 4, 120);
        var cellWidth = bmp.Width / (float)columns;
        var cellHeight = bmp.Height / (float)rows;
        var total = columns * rows;

        using var g = Graphics.FromImage(bmp);
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.SingleBitPerPixelGridFit;

        using var linePen = new Pen(Color.FromArgb(72, 80, 170, 255), 1f);
        using var majorPen = new Pen(Color.FromArgb(130, 70, 220, 255), 2f);
        using var labelBrush = new SolidBrush(Color.FromArgb(190, 255, 255, 255));
        using var labelBackBrush = new SolidBrush(Color.FromArgb(120, 0, 0, 0));
        using var font = new Font(FontFamily.GenericSansSerif, cellWidth < 24 || cellHeight < 24 ? 6f : 7f, FontStyle.Bold, GraphicsUnit.Pixel);
        using var headerFont = new Font(FontFamily.GenericSansSerif, 10f, FontStyle.Bold, GraphicsUnit.Pixel);

        for (var col = 0; col <= columns; col++)
        {
            var x = col * cellWidth;
            g.DrawLine(col % 8 == 0 ? majorPen : linePen, x, 0, x, bmp.Height);
        }

        for (var row = 0; row <= rows; row++)
        {
            var y = row * cellHeight;
            g.DrawLine(row % 6 == 0 ? majorPen : linePen, 0, y, bmp.Width, y);
        }

        // Row/column headers give the model a fast visual coordinate system without covering the UI.
        for (var col = 1; col <= columns; col += Math.Max(1, columns / 32))
        {
            DrawLabel(g, $"C{col}", (col - 1) * cellWidth + 2, 2, headerFont, labelBrush, labelBackBrush);
        }
        for (var row = 1; row <= rows; row += Math.Max(1, rows / 18))
        {
            DrawLabel(g, $"R{row}", 2, (row - 1) * cellHeight + 14, headerFont, labelBrush, labelBackBrush);
        }

        // Number cells directly when the grid is small enough; sparse labels for very dense grids.
        var stepCol = total <= 5000 ? 1 : Math.Max(2, columns / 32);
        var stepRow = total <= 5000 ? 1 : Math.Max(2, rows / 18);
        for (var row = 1; row <= rows; row += stepRow)
        {
            for (var col = 1; col <= columns; col += stepCol)
            {
                var cell = (row - 1) * columns + col;
                var x = (col - 1) * cellWidth + 2;
                var y = (row - 1) * cellHeight + 2;
                DrawLabel(g, cell.ToString(), x, y, font, labelBrush, labelBackBrush);
            }
        }
    }

    private static void DrawLabel(Graphics g, string text, float x, float y, Font font, Brush foreground, Brush background)
    {
        var size = g.MeasureString(text, font);
        g.FillRectangle(background, x, y, size.Width, size.Height);
        g.DrawString(text, font, foreground, x, y);
    }
}
