// Windows built-in OCR — extracts all visible text from a screenshot.
// Uses Windows.Media.Ocr (no external packages needed).
// Fallback when UIAutomation text is sparse (e.g. Chrome, games, custom renderers).

using System;
using System.IO;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Diagnostics;
using System.Threading.Tasks;
using Marrow.Services;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;

namespace Marrow.Context;

public static class OcrHelper
{
    private static readonly OcrEngine? _engine =
        OcrEngine.TryCreateFromUserProfileLanguages() ??
        OcrEngine.TryCreateFromLanguage(new Windows.Globalization.Language("en-US"));

    public static async Task<string> ExtractTextAsync(byte[] pngBytes)
    {
        if (_engine == null || pngBytes.Length == 0) return "";

        try
        {
            var sw = Stopwatch.StartNew();
            using var ms = new MemoryStream(pngBytes);
            using var ra = ms.AsRandomAccessStream();
            var decoder = await BitmapDecoder.CreateAsync(ra);
            using var softwareBitmap = await decoder.GetSoftwareBitmapAsync(
                BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);

            var result = await _engine.RecognizeAsync(softwareBitmap);
            PerfLog.Write("windows.ocr", new
            {
                bytes = pngBytes.Length,
                durationMs = sw.ElapsedMilliseconds,
                chars = result.Text.Length
            });
            return result.Text;
        }
        catch
        {
            return "";
        }
    }
}
