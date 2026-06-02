// Marrow macOS - menu bar companion shell.
// Local-first: starts the bundled/local brain, observes context, and talks over ws://localhost:7700.

import SwiftUI
import AppKit

@main
struct MarrowApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        Settings { EmptyView() }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem?
    private var dotController: AmbientDotController?
    private var bannerController: ProactiveBannerController?
    private var islandController: MenuBarIslandController?
    private var automationExecutor: AutomationExecutor?
    private var clipboardWatcher: ClipboardWatcher?
    private var ttsPlayer: TTSPlayer?
    private var screenCapture: ScreenCapture?
    private var wakeWordDetector: WakeWordDetector?
    private var pushToTalkMonitor: PushToTalkMonitor?

    private let accessibilityObserver = AccessibilityObserver()
    private let audioCapture = AudioCapture()
    private let client = BrainClient.shared

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        setupMenuBar()
        if MarrowSettingsStore.needsOnboarding() {
            SettingsWindowController.shared.show()
        }
        Task { await BrainHost.shared.ensureStarted(log: Self.log) }

        let dot = AmbientDotController()
        AmbientDotController.sharedInstance = dot
        dot.setup()
        dotController = dot
        let island = MenuBarIslandController()
        island.setup { [weak dot] in
            dot?.expand()
        }
        islandController = island

        bannerController = ProactiveBannerController()
        automationExecutor = AutomationExecutor()
        clipboardWatcher = ClipboardWatcher()
        ttsPlayer = TTSPlayer()
        wakeWordDetector = WakeWordDetector()

        if #available(macOS 12.3, *) {
            let capture = ScreenCapture()
            screenCapture = capture
            Task { await capture.setup() }
        }

        accessibilityObserver.start()
        try? audioCapture.start()
        pushToTalkMonitor = PushToTalkMonitor { [weak self] active in
            if active {
                self?.ttsPlayer?.stop()
            }
            self?.audioCapture.setPushToTalkActive(active)
            AmbientDotVM.shared.dotState = active ? .listening : .idle
        }
        pushToTalkMonitor?.start()
        clipboardWatcher?.start()

        client.connect()
        sendShellCapabilities()
        startEventLoop()

        if MarrowSettingsStore.read()["MARROW_WAKE_WORD"] == "1" {
            wakeWordDetector?.start { [weak self] in
                self?.dotController?.expand()
                self?.client.send(type: "wake_word_detected", payload: [:])
            }
        }
    }

    private func startEventLoop() {
        Task {
            for await event in client.events {
                handleEvent(event)
            }
        }
    }

    private func handleEvent(_ event: BrainEvent) {
        AmbientDotVM.shared.handle(event)

        switch event {
        case .ttsChunk(let data):
            ttsPlayer?.play(data: data)
            AmbientDotVM.shared.dotState = .speaking
            islandController?.update(mode: "speaking", detail: "speaking", busy: true)

        case .ttsDone(let cancelled):
            if cancelled {
                ttsPlayer?.stop()
                AmbientDotVM.shared.dotState = .idle
                islandController?.update(mode: "watching", detail: "watching", busy: false)
            }

        case .proactiveSurface(let text, let requiresConfirmation, let topic, let agentPrompt):
            if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                AmbientDotVM.shared.dotState = .listening
                return
            }
            bannerController?.show(text: text, requiresConfirmation: requiresConfirmation, topic: topic) { [weak self] in
                self?.dotController?.expand()
                if agentPrompt.isEmpty {
                    self?.client.sendMessage("Yes, go ahead")
                } else {
                    self?.client.sendAgentPrompt(text: text, agentPrompt: agentPrompt)
                }
            }

        case .automationAction(let action):
            automationExecutor?.execute(action: action)

        case .screenshotRequest(let requestId, let withGrid, let gridColumns, let gridRows, let includeOcr, let maxDimension):
            guard #available(macOS 12.3, *), let capture = screenCapture else { return }
            Task {
                do {
                    let image = try await capture.captureOnce(
                        withGrid: withGrid,
                        gridColumns: gridColumns,
                        gridRows: gridRows,
                        includeOcr: includeOcr,
                        maxDimension: maxDimension
                    )
                    var payload: [String: Any] = [
                        "requestId": requestId,
                        "data": image.data.base64EncodedString(),
                        "width": image.width,
                        "height": image.height,
                        "mediaType": "image/png",
                        "gridAnnotated": withGrid,
                    ]
                    if let ocrText = image.ocrText, !ocrText.isEmpty {
                        payload["ocrText"] = ocrText
                    }
                    client.send(type: "screenshot_response", payload: payload)
                } catch {
                    client.send(type: "screenshot_response", payload: [
                        "requestId": requestId,
                        "error": error.localizedDescription,
                    ])
                }
            }

        case .disconnected:
            AmbientDotVM.shared.toolActivity = "brain offline, reconnecting"
            islandController?.update(mode: "blocked", detail: "brain offline", busy: false)
            Task { await BrainHost.shared.ensureStarted(log: Self.log) }

        case .connected:
            AmbientDotVM.shared.toolActivity = ""
            sendShellCapabilities()
            islandController?.update(mode: "watching", detail: "watching", busy: false)

        case .presenceUpdate(let mode, let detail, _):
            let busy = ["thinking", "working", "learning", "waiting_for_approval"].contains(mode)
            islandController?.update(mode: mode, detail: detail, busy: busy)

        case .statusUpdate(let text):
            if !text.isEmpty {
                islandController?.update(mode: "working", detail: text, busy: true)
            }

        default:
            break
        }
    }

    private func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem?.button?.image = NSImage(systemSymbolName: "brain", accessibilityDescription: "Marrow")
        statusItem?.button?.action = #selector(statusBarClicked)
        statusItem?.button?.target = self

        let menu = NSMenu()
        menu.addItem(NSMenuItem(title: "Open Marrow  Cmd+Shift+Space", action: #selector(openDot), keyEquivalent: ""))
        menu.addItem(NSMenuItem(title: "Settings", action: #selector(openSettings), keyEquivalent: ","))
        menu.addItem(NSMenuItem(title: "Check for Updates", action: #selector(checkForUpdates), keyEquivalent: ""))
        menu.addItem(NSMenuItem(title: "Open Privacy Permissions", action: #selector(openPrivacySettings), keyEquivalent: ""))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "Quit Marrow", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        statusItem?.menu = menu
    }

    private func sendShellCapabilities() {
        client.sendContextUpdate(signalType: "shell_platform", value: "macos", source: "macos")
        client.sendContextUpdate(signalType: "ui_surface", value: "menu_bar_island,floating_card,proactive_banner", source: "macos")
        let capabilities: [String: Bool] = [
            "menubar_island": true,
            "floating_card": true,
            "proactive_banner": true,
            "screen_capturekit": true,
            "accessibility_ax_tree": true,
            "selected_text": true,
            "browser_url_accessibility": true,
            "clipboard_read_write": true,
            "push_to_talk": true,
            "audio_capture": true,
            "tts_playback": true,
            "cg_event_automation": true,
            "scroll_automation": true,
            "app_launch_focus": true,
            "camera_app_bridge": true,
            "native_notifications": true,
            "apple_script_shortcuts_possible": true,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: capabilities),
           let value = String(data: data, encoding: .utf8) {
            client.sendContextUpdate(signalType: "shell_capabilities", value: value, source: "macos")
        }
    }

    @objc private func statusBarClicked() { dotController?.toggle() }
    @objc private func openDot() { dotController?.expand() }
    @objc private func openSettings() { SettingsWindowController.shared.show() }
    @objc private func checkForUpdates() { Task { await UpdateChecker.check() } }
    @objc private func openPrivacySettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy") {
            NSWorkspace.shared.open(url)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        accessibilityObserver.stop()
        audioCapture.stop()
        pushToTalkMonitor?.stop()
        clipboardWatcher?.stop()
        wakeWordDetector?.stop()
        BrainHost.shared.stopOwnedBrain()
    }

    private static func log(_ message: String) {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".marrow", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let path = dir.appendingPathComponent("macos.log")
        let line = "[\(Date())] \(message)\n"
        if let data = line.data(using: .utf8), let handle = try? FileHandle(forWritingTo: path) {
            try? handle.seekToEnd()
            try? handle.write(contentsOf: data)
            try? handle.close()
        } else {
            try? line.write(to: path, atomically: true, encoding: .utf8)
        }
    }
}
