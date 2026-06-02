using System;
using System.Runtime;
using System.Threading;
using System.Threading.Tasks;

namespace Marrow.Services;

public static class MemoryGuard
{
    private const long LargeTransferBytes = 1L * 1024 * 1024;
    private const long CompactAfterBytes = 24L * 1024 * 1024;
    private static long _pendingBytes;
    private static int _scheduled;
    private static long _lastCompactTicks;

    public static void NoteLargeTransfer(long bytes)
    {
        if (bytes < LargeTransferBytes) return;
        Interlocked.Add(ref _pendingBytes, bytes);
        if (Interlocked.Exchange(ref _scheduled, 1) == 0)
            _ = Task.Run(CompactAfterIdleAsync);
    }

    private static async Task CompactAfterIdleAsync()
    {
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(6)).ConfigureAwait(false);
            var bytes = Interlocked.Exchange(ref _pendingBytes, 0);
            var now = DateTime.UtcNow.Ticks;
            var last = Interlocked.Read(ref _lastCompactTicks);
            if (bytes < CompactAfterBytes && now - last < TimeSpan.FromMinutes(2).Ticks) return;

            GCSettings.LargeObjectHeapCompactionMode = GCLargeObjectHeapCompactionMode.CompactOnce;
            GC.Collect(2, GCCollectionMode.Optimized, blocking: false, compacting: true);
            Interlocked.Exchange(ref _lastCompactTicks, now);
            PerfLog.Write("windows.memory.compact", new { bytes });
        }
        catch { }
        finally
        {
            Interlocked.Exchange(ref _scheduled, 0);
            if (Interlocked.Read(ref _pendingBytes) >= CompactAfterBytes &&
                Interlocked.Exchange(ref _scheduled, 1) == 0)
                _ = Task.Run(CompactAfterIdleAsync);
        }
    }
}
