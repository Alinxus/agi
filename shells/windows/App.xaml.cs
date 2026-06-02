using System;
using System.Drawing;
using System.IO;
using System.Windows;
using System.Windows.Interop;
using Marrow.Brain;
using Marrow.Context;
using Marrow.Services;
using Marrow.UI;
using WinForms = System.Windows.Forms;

namespace Marrow;

public partial class App : System.Windows.Application
{
    private AmbientDot? _overlay;
    private AccessibilityObserver? _accessibility;
    private AudioCapture? _audio;
    private PushToTalkHotkey? _pushToTalk;
    private WinForms.NotifyIcon? _tray;
    private System.Threading.Timer? _perfTimer;

    private static readonly string LogPath =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                     ".marrow", "crash.log");

    public App()
    {
        AppDomain.CurrentDomain.UnhandledException += (_, e) =>
            Log($"UnhandledException: {e.ExceptionObject}");
        DispatcherUnhandledException += (_, e) =>
        {
            Log($"DispatcherUnhandledException: {e.Exception}");
            e.Handled = true;
        };
    }

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        ShutdownMode = System.Windows.ShutdownMode.OnExplicitShutdown;

        Log("Starting...");
        if (PerfLog.Enabled)
        {
            _perfTimer = new System.Threading.Timer(_ => PerfLog.WriteProcessTree(), null,
                TimeSpan.Zero, TimeSpan.FromSeconds(30));
        }

        try
        {
            _overlay = new AmbientDot();
            new WindowInteropHelper(_overlay).EnsureHandle();
            Log("Window handle ready");
        }
        catch (Exception ex) { Log($"Window init failed: {ex}"); return; }

        try { SetupTray(); Log("Tray ready"); }
        catch (Exception ex) { Log($"Tray failed: {ex}"); }

        try
        {
            if (SettingsWindow.NeedsOnboarding())
            {
                Log("Showing setup");
                new SettingsWindow { Owner = _overlay }.ShowDialog();
            }
        }
        catch (Exception ex) { Log($"Setup failed: {ex}"); }

        try { await BrainHost.EnsureStartedAsync(Log); }
        catch (Exception ex) { Log($"Brain host failed: {ex}"); }

        try
        {
            _accessibility = new AccessibilityObserver();
            _accessibility.Start();
            Log("Accessibility started");
        }
        catch (Exception ex) { Log($"Accessibility failed: {ex}"); }

        try
        {
            _audio = new AudioCapture();
            _audio.Start();
            Log("Audio started");
        }
        catch (Exception ex) { Log($"Audio failed (no mic?): {ex.Message}"); }

        try
        {
            _pushToTalk = new PushToTalkHotkey();
            _pushToTalk.Start();
            Log("Push-to-talk hotkey ready (F8 or Ctrl+Alt+Space)");
        }
        catch (Exception ex) { Log($"Push-to-talk hotkey failed: {ex.Message}"); }

        Log("Connecting to brain...");
        _ = BrainClient.Instance.ConnectAsync();
    }

    private void SetupTray()
    {
        var menu = new WinForms.ContextMenuStrip();
        menu.Items.Add("Open Marrow", null, (_, _) => ShowOverlay());
        menu.Items.Add("Settings", null, (_, _) => ShowSettings());
        menu.Items.Add("Check for Updates", null, (_, _) => _ = UpdateChecker.CheckAsync(_overlay));
        menu.Items.Add(new WinForms.ToolStripSeparator());
        menu.Items.Add("Quit Marrow", null, (_, _) => Shutdown());

        _tray = new WinForms.NotifyIcon
        {
            Text = "Marrow",
            Icon = MakeTrayIcon(),
            Visible = true,
            ContextMenuStrip = menu,
        };
        _tray.MouseClick += (_, args) =>
        {
            if (args.Button == WinForms.MouseButtons.Left)
            {
                _overlay?.ToggleExpand();
            }
        };
    }

    private void ShowOverlay() => _overlay?.ShowAndFocus();

    private void ShowSettings()
    {
        Current.Dispatcher.BeginInvoke(() =>
        {
            try
            {
                var window = new SettingsWindow { Owner = _overlay };
                window.Show();
                window.Activate();
            }
            catch (Exception ex) { Log($"Settings failed: {ex}"); }
        });
    }

    private static Icon MakeTrayIcon()
    {
        var bmp = new Bitmap(16, 16);
        using (var g = Graphics.FromImage(bmp))
        {
            g.Clear(Color.Transparent);
            g.FillEllipse(new SolidBrush(Color.FromArgb(99, 102, 241)), 2, 2, 12, 12);
        }
        var icon = Icon.FromHandle(bmp.GetHicon());
        bmp.Dispose();
        return icon;
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _tray?.Dispose();
        _perfTimer?.Dispose();
        _pushToTalk?.Dispose();
        _audio?.Dispose();
        _accessibility?.Stop();
        try { BrainClient.Instance.DisposeAsync().AsTask().Wait(1000); }
        catch { }
        BrainHost.StopOwnedBrain();
        BrainHost.StopLocalMarrowHelpers(Log);
        base.OnExit(e);
    }

    private static void Log(string msg)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(LogPath)!);
            File.AppendAllText(LogPath, $"[{DateTime.Now:HH:mm:ss}] {msg}{Environment.NewLine}");
        }
        catch { }
    }
}
