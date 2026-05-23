using System;
using System.Collections.Concurrent;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using NAudio.Wave;

namespace Marrow.Context;

public static class AudioPlayer
{
    private static WaveOutEvent? _current;
    private static readonly object _lock = new();
    private static readonly ConcurrentQueue<byte[]> _queue = new();
    private static int _isDraining;
    private static volatile bool _stopRequested;
    public static bool IsPlaying { get; private set; }

    public static void Stop()
    {
        lock (_lock)
        {
            _stopRequested = true;
            while (_queue.TryDequeue(out _)) { }
            try { _current?.Stop(); } catch { }
            IsPlaying = false;
        }
    }

    public static void PlayWav(byte[] mp3Data)
    {
        _queue.Enqueue(mp3Data);
        _stopRequested = false;
        if (Interlocked.Exchange(ref _isDraining, 1) == 0)
            _ = Task.Run(DrainQueue);
    }

    private static void DrainQueue()
    {
        try
        {
            while (!_stopRequested && _queue.TryDequeue(out var mp3Data))
            {
                WaveOutEvent? output = null;
                try
                {
                    using var ms = new MemoryStream(mp3Data);
                    using var reader = new Mp3FileReader(ms);
                    output = new WaveOutEvent();
                    lock (_lock)
                    {
                        _current = output;
                        IsPlaying = true;
                    }
                    var tcs = new TaskCompletionSource<bool>();
                    output.PlaybackStopped += (_, _) => tcs.TrySetResult(true);
                    output.Init(reader);
                    output.Play();
                    tcs.Task.Wait(TimeSpan.FromSeconds(60));
                }
                catch (Exception ex)
                {
                    Log($"AudioPlayer error: {ex.Message}");
                }
                finally
                {
                    lock (_lock)
                    {
                        if (_current == output) _current = null;
                        IsPlaying = false;
                    }
                    output?.Dispose();
                }
            }
        }
        finally
        {
            Interlocked.Exchange(ref _isDraining, 0);
            if (!_queue.IsEmpty && !_stopRequested && Interlocked.Exchange(ref _isDraining, 1) == 0)
                _ = Task.Run(DrainQueue);
        }
    }

    private static void Log(string msg)
    {
        try
        {
            var path = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                ".marrow", "audio.log");
            File.AppendAllText(path, $"[{DateTime.Now:HH:mm:ss}] {msg}{Environment.NewLine}");
        }
        catch { }
    }
}
