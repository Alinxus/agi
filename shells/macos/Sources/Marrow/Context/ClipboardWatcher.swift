// Clipboard watcher — polls NSPasteboard every 500ms.
// Sends clipboard_update to brain when content changes.
// Also handles clipboard read/write requests from brain automation actions.

import AppKit
import Foundation

@MainActor
public final class ClipboardWatcher {
    private var timer: Timer?
    private var lastChangeCount: Int = NSPasteboard.general.changeCount
    private let client = BrainClient.shared

    public func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.check() }
        }
    }

    public func stop() {
        timer?.invalidate()
        timer = nil
    }

    public func read() -> String {
        NSPasteboard.general.string(forType: .string) ?? ""
    }

    public func write(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        lastChangeCount = NSPasteboard.general.changeCount
    }

    private func check() {
        let current = NSPasteboard.general.changeCount
        guard current != lastChangeCount else { return }
        lastChangeCount = current

        let text = NSPasteboard.general.string(forType: .string) ?? ""
        guard !text.isEmpty else { return }

        // Send to brain as clipboard signal
        client.sendContextUpdate(signalType: "clipboard", value: text)

        // Also send as clipboard_update event so server can resolve pending reads
        sendClipboardUpdate(text)
    }

    private func sendClipboardUpdate(_ text: String) {
        // Use the existing context update channel — brain server handles "clipboard_update" type
        // We send it as a dedicated event type for the pending read resolver
        let event: [String: Any] = [
            "type": "clipboard_update",
            "payload": ["text": text],
            "timestamp": Int(Date().timeIntervalSince1970 * 1000),
            "id": UUID().uuidString,
        ]
        guard
            let data = try? JSONSerialization.data(withJSONObject: event),
            let str = String(data: data, encoding: .utf8)
        else { return }
        // Route through BrainClient's raw send — extend BrainClient to support this
        BrainClient.shared.sendRaw(str)
    }
}
