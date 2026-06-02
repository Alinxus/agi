// Push-to-talk audio capture. The microphone recording session is opened only
// while the user holds F8 or Ctrl+Alt+Space, then torn down on release.

using System;
using System.Threading.Tasks;
using Marrow.Brain;
using NAudio.Wave;

namespace Marrow.Context;

public sealed class AudioCapture : IDisposable
{
    public static event Action<bool>? ListeningStateChanged;

    private static bool _pushToTalkActive;
    private static AudioCapture? _current;

    private readonly BrainClient _client = BrainClient.Instance;
    private readonly object _gate = new();
    private WaveInEvent? _waveIn;
    private bool _wasActive;

    private const float EnergyThreshold = 0.003f;
    private const int PostTtsMuteMs = 600;
    private DateTime _muteUntil = DateTime.MinValue;

    public static bool IsPushToTalkActive => _pushToTalkActive;

    public static void SetPushToTalkActive(bool active)
    {
        if (_pushToTalkActive == active) return;

        _pushToTalkActive = active;
        if (active)
        {
            AudioPlayer.Stop();
            _current?.StartRecordingSession();
        }
        else
        {
            _current?.StopRecordingSession();
        }

        ListeningStateChanged?.Invoke(active);
        _ = BrainClient.Instance.SendVoiceInputStateAsync(active);
    }

    public void Start()
    {
        _current = this;
        Log("AudioCapture ready (F8 or Ctrl+Alt+Space push-to-talk)");
    }

    public void Stop()
    {
        if (_current == this) _current = null;
        StopRecordingSession();
    }

    private void StartRecordingSession()
    {
        lock (_gate)
        {
            if (_waveIn is not null) return;

            _waveIn = new WaveInEvent
            {
                WaveFormat = new WaveFormat(24000, 16, 1),
                BufferMilliseconds = 100,
            };
            _waveIn.DataAvailable += OnDataAvailable;
            _waveIn.RecordingStopped += (_, e) =>
            {
                if (e.Exception is not null)
                    Log($"Recording error: {e.Exception.Message}");
            };
            _waveIn.StartRecording();
            Log("AudioCapture recording started");
        }
    }

    private void StopRecordingSession()
    {
        WaveInEvent? waveIn;
        lock (_gate)
        {
            waveIn = _waveIn;
            _waveIn = null;
        }

        if (waveIn is null) return;
        waveIn.StopRecording();
        waveIn.Dispose();
        _ = Task.Run(() => _client.SendAudioChunkAsync(new byte[48000], final: true));
        _wasActive = false;
        ListeningStateChanged?.Invoke(false);
        Log("AudioCapture recording stopped");
    }

    private void OnDataAvailable(object? sender, WaveInEventArgs e)
    {
        float sumSq = 0;
        int n = e.BytesRecorded / 2;
        for (int i = 0; i < e.BytesRecorded; i += 2)
        {
            short s = (short)(e.Buffer[i] | (e.Buffer[i + 1] << 8));
            float f = s / 32768f;
            sumSq += f * f;
        }
        float rms = n > 0 ? MathF.Sqrt(sumSq / n) : 0f;

        if (AudioPlayer.IsPlaying)
            _muteUntil = DateTime.Now.AddMilliseconds(PostTtsMuteMs);

        bool muted = DateTime.Now < _muteUntil;
        bool active = _pushToTalkActive && !muted && rms > EnergyThreshold;
        if (active != _wasActive)
        {
            _wasActive = active;
            ListeningStateChanged?.Invoke(active);
        }

        if (muted || !_pushToTalkActive) return;

        var chunk = new byte[e.BytesRecorded];
        Array.Copy(e.Buffer, chunk, e.BytesRecorded);
        _ = Task.Run(() => _client.SendAudioChunkAsync(chunk, final: false));
    }

    private static void Log(string msg)
    {
        try
        {
            var path = System.IO.Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                ".marrow", "audio.log");
            System.IO.File.AppendAllText(path, $"[{DateTime.Now:HH:mm:ss}] {msg}{Environment.NewLine}");
        }
        catch { }
    }

    public void Dispose()
    {
        Stop();
        GC.SuppressFinalize(this);
    }
}
