using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Marrow.Context;

public sealed class PushToTalkHotkey : IDisposable
{
    public static event Action<bool>? StateChanged;

    private const int WH_KEYBOARD_LL = 13;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_KEYUP = 0x0101;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int WM_SYSKEYUP = 0x0105;
    private const int VK_SPACE = 0x20;
    private const int VK_F8 = 0x77;
    private const int VK_CONTROL = 0x11;
    private const int VK_LCONTROL = 0xA2;
    private const int VK_RCONTROL = 0xA3;
    private const int VK_MENU = 0x12;
    private const int VK_LMENU = 0xA4;
    private const int VK_RMENU = 0xA5;

    private readonly LowLevelKeyboardProc _proc;
    private IntPtr _hook = IntPtr.Zero;
    private bool _isActive;

    public PushToTalkHotkey()
    {
        _proc = HookCallback;
    }

    public void Start()
    {
        if (_hook != IntPtr.Zero) return;
        using var currentProcess = Process.GetCurrentProcess();
        using var currentModule = currentProcess.MainModule;
        _hook = SetWindowsHookEx(WH_KEYBOARD_LL, _proc, GetModuleHandle(currentModule?.ModuleName), 0);
        if (_hook == IntPtr.Zero)
            throw new InvalidOperationException($"Push-to-talk keyboard hook failed ({Marshal.GetLastWin32Error()})");
    }

    private IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode < 0) return CallNextHookEx(_hook, nCode, wParam, lParam);

        var vkCode = Marshal.ReadInt32(lParam);
        var isDown = wParam == WM_KEYDOWN || wParam == WM_SYSKEYDOWN;
        var isUp = wParam == WM_KEYUP || wParam == WM_SYSKEYUP;
        var controlDown = IsDown(VK_CONTROL) || IsDown(VK_LCONTROL) || IsDown(VK_RCONTROL);
        var altDown = IsDown(VK_MENU) || IsDown(VK_LMENU) || IsDown(VK_RMENU);

        if (((vkCode == VK_SPACE && controlDown && altDown) || vkCode == VK_F8) && isDown)
        {
            SetActive(true);
            return (IntPtr)1;
        }

        if (_isActive && isUp && (vkCode == VK_F8 || vkCode == VK_SPACE || vkCode == VK_CONTROL || vkCode == VK_LCONTROL ||
                                  vkCode == VK_RCONTROL || vkCode == VK_MENU || vkCode == VK_LMENU ||
                                  vkCode == VK_RMENU))
        {
            SetActive(false);
            return vkCode is VK_SPACE or VK_F8 ? (IntPtr)1 : CallNextHookEx(_hook, nCode, wParam, lParam);
        }

        return CallNextHookEx(_hook, nCode, wParam, lParam);
    }

    private void SetActive(bool active)
    {
        if (_isActive == active) return;
        _isActive = active;
        AudioCapture.SetPushToTalkActive(active);
        StateChanged?.Invoke(active);
    }

    private static bool IsDown(int key) => (GetAsyncKeyState(key) & 0x8000) != 0;

    public void Dispose()
    {
        SetActive(false);
        if (_hook != IntPtr.Zero)
        {
            UnhookWindowsHookEx(_hook);
            _hook = IntPtr.Zero;
        }
    }

    private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hhk);
    [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vKey);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto)] private static extern IntPtr GetModuleHandle(string? lpModuleName);
}
