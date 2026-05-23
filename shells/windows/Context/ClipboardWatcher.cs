// Clipboard watcher — polls Windows clipboard every 500ms.
// Sends clipboard_update to brain on change.

using System;
using System.Threading;
using Marrow.Brain;

namespace Marrow.Context;

public sealed class ClipboardWatcher : IDisposable
{
    private readonly BrainClient _client = BrainClient.Instance;
    private System.Threading.Timer? _timer;
    private string _lastText = "";

    public void Start()
    {
        _timer = new System.Threading.Timer(_ => Check(), null, 0, 500);
    }

    public void Stop()
    {
        _timer?.Dispose();
        _timer = null;
    }

    private void Check()
    {
        try
        {
            // Clipboard requires STA thread
            string text = "";
            var thread = new Thread(() =>
            {
                try { text = System.Windows.Clipboard.GetText(); } catch { }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            thread.Join(200);

            if (!string.IsNullOrEmpty(text) && text != _lastText)
            {
                _lastText = text;
                _ = _client.SendAsync("clipboard_update", new { text });
            }
        }
        catch { /* swallow — polling */ }
    }

    public void Dispose()
    {
        Stop();
        GC.SuppressFinalize(this);
    }
}
