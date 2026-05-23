// Accessibility observer — uses AXUIElement to get real-time semantic context.
// No OCR. No screenshots. Direct structured access to what the user is looking at.
// Requires Accessibility permission in System Settings → Privacy & Security.

import AppKit
import ApplicationServices

@MainActor
public final class AccessibilityObserver {
    private var pollTimer: Timer?
    private var lastAppName = ""
    private var lastWindowTitle = ""
    private var lastSelectedText = ""
    private var lastURL = ""
    private var lastAccessibilityText = ""
    private var lastOpenWindows = ""

    private let client = BrainClient.shared
    private let pollInterval: TimeInterval = 0.5

    public func start() {
        guard AXIsProcessTrusted() else {
            requestAccessibilityPermission()
            return
        }

        // Watch for app switches immediately
        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(activeAppChanged),
            name: NSWorkspace.didActivateApplicationNotification,
            object: nil
        )

        // Poll for fine-grained changes (selected text, URL, window title)
        pollTimer = Timer.scheduledTimer(
            withTimeInterval: pollInterval,
            repeats: true
        ) { [weak self] _ in
            Task { @MainActor in self?.poll() }
        }
    }

    public func stop() {
        pollTimer?.invalidate()
        pollTimer = nil
        NSWorkspace.shared.notificationCenter.removeObserver(self)
    }

    // MARK: — Polling

    private func poll() {
        let app = NSWorkspace.shared.frontmostApplication
        let appName = app?.localizedName ?? ""

        // App switch
        if appName != lastAppName {
            lastAppName = appName
            client.sendContextUpdate(signalType: "app_focus", value: appName)
        }

        guard let pid = app?.processIdentifier else { return }
        let axApp = AXUIElementCreateApplication(pid)

        // Window title
        let focusedWindow = axElement(axApp, kAXFocusedWindowAttribute)
        if let title = focusedWindow.flatMap({ axString($0, kAXTitleAttribute) }),
           title != lastWindowTitle
        {
            lastWindowTitle = title
            client.sendContextUpdate(signalType: "window_title", value: title)
        }

        // Selected text — works in any text field, editor, terminal
        let focusedElement = axElement(axApp, kAXFocusedUIElementAttribute)
        if let selected = focusedElement.flatMap({ axString($0, kAXSelectedTextAttribute) }),
           !selected.isEmpty,
           selected != lastSelectedText
        {
            lastSelectedText = selected
            client.sendContextUpdate(signalType: "selected_text", value: selected)
        }

        // Active URL — from browser URL bar (works with Safari, Chrome, Firefox, Arc)
        if let url = extractBrowserURL(pid: pid), url != lastURL {
            lastURL = url
            client.sendContextUpdate(signalType: "active_url", value: url)
        }

        if let focusedWindow {
            let text = collectAccessibilityText(focusedWindow)
            if !text.isEmpty && text != lastAccessibilityText {
                lastAccessibilityText = text
                client.sendContextUpdate(signalType: "accessibility_tree", value: text)
                client.sendContextUpdate(signalType: "window_text", value: text)
            }
        }

        let windows = openWindowInventory()
        if windows != lastOpenWindows {
            lastOpenWindows = windows
            client.sendContextUpdate(signalType: "open_windows", value: windows)
        }
    }

    @objc private func activeAppChanged(_ notification: Notification) {
        let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        let name = app?.localizedName ?? ""
        if name != lastAppName {
            lastAppName = name
            client.sendContextUpdate(signalType: "app_focus", value: name)
        }
    }

    // MARK: — Browser URL extraction
    // Gets the current URL from the browser's address bar via accessibility tree.
    private func extractBrowserURL(pid: pid_t) -> String? {
        let axApp = AXUIElementCreateApplication(pid)

        // Try to find the URL field — browsers expose it with AXURLField or a text field
        // with the URL role. Walk the focused window's children.
        guard let window = axElement(axApp, kAXFocusedWindowAttribute) else { return nil }

        return findURLField(in: window)
    }

    private func findURLField(in element: AXUIElement, depth: Int = 0) -> String? {
        guard depth < 10 else { return nil }

        // Check if this element is a URL field
        if let role = axString(element, kAXRoleAttribute),
           let subrole = axString(element, kAXSubroleAttribute),
           subrole == "AXURLField" || role == "AXTextField",
           let value = axString(element, kAXValueAttribute),
           value.hasPrefix("http") || value.hasPrefix("https")
        {
            return value
        }

        // Recurse into children
        var childrenRef: CFTypeRef?
        AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenRef)
        guard let children = childrenRef as? [AXUIElement] else { return nil }

        for child in children {
            if let url = findURLField(in: child, depth: depth + 1) {
                return url
            }
        }

        return nil
    }

    private func collectAccessibilityText(_ element: AXUIElement, depth: Int = 0, limit: Int = 80) -> String {
        guard depth < 7 else { return "" }
        var parts: [String] = []
        for attr in [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXHelpAttribute] {
            if let text = axString(element, attr), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                parts.append(text)
            }
        }

        var childrenRef: CFTypeRef?
        AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenRef)
        if let children = childrenRef as? [AXUIElement] {
            for child in children.prefix(max(0, limit - parts.count)) {
                let childText = collectAccessibilityText(child, depth: depth + 1, limit: limit)
                if !childText.isEmpty { parts.append(childText) }
                if parts.count >= limit { break }
            }
        }

        return Array(NSOrderedSet(array: parts.map { normalize($0) })).compactMap { $0 as? String }.joined(separator: "\n").prefix(6000).description
    }

    private func openWindowInventory() -> String {
        let apps = NSWorkspace.shared.runningApplications
            .filter { $0.activationPolicy == .regular }
            .compactMap { $0.localizedName }
            .sorted()
        guard let data = try? JSONSerialization.data(withJSONObject: apps),
              let text = String(data: data, encoding: .utf8)
        else { return "[]" }
        return text
    }

    private func normalize(_ text: String) -> String {
        text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: — AX helpers

    private func axElement(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
        var ref: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &ref)
        guard result == .success else { return nil }
        // swiftlint:disable:next force_cast
        return (ref as! AXUIElement)
    }

    private func axString(_ element: AXUIElement, _ attribute: String) -> String? {
        var ref: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &ref)
        guard result == .success else { return nil }
        return ref as? String
    }

    private func requestAccessibilityPermission() {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true]
        AXIsProcessTrustedWithOptions(options as CFDictionary)
    }
}
