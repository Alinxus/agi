// Wake word detector — runs openwakeword via Python subprocess.
// Prints "DETECTED" to stdout when "Hey Marrow" is heard.
// Install: pip install openwakeword pyaudio

using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;
using Marrow.Brain;

namespace Marrow.Context;

public sealed class WakeWord : IDisposable
{
    private Process? _process;
    private readonly Action _onDetected;
    private readonly string _scriptPath;

    public WakeWord(Action onDetected)
    {
        _onDetected = onDetected;
        _scriptPath = Path.Combine(AppContext.BaseDirectory, "wakeword.py");
    }

    public void Start()
    {
        _process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = "python",
                Arguments = $"\"{_scriptPath}\"",
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
            }
        };

        _process.OutputDataReceived += (_, e) =>
        {
            if (e.Data?.Trim() == "DETECTED")
                _onDetected();
        };

        _process.Start();
        _process.BeginOutputReadLine();
    }

    public void Stop()
    {
        try { _process?.Kill(); } catch { }
        _process?.Dispose();
        _process = null;
    }

    public void Dispose()
    {
        Stop();
        GC.SuppressFinalize(this);
    }
}
