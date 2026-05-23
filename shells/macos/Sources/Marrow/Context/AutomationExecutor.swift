// AutomationExecutor — receives automation_action events from brain,
// executes them using macOS CGEvent APIs, sends automation_result back.

import AppKit
import CoreGraphics
import Foundation

@MainActor
public final class AutomationExecutor {
    private let client = BrainClient.shared

    public func execute(action: [String: Any]) {
        let actionId = action["actionId"] as? String ?? UUID().uuidString
        let type = action["type"] as? String ?? ""

        Task {
            let result = await perform(type: type, action: action)
            client.send(type: "automation_result", payload: [
                "actionId": actionId,
                "success": result.success,
                "error": result.error as Any,
            ])
        }
    }

    private func perform(type: String, action: [String: Any]) async -> (success: Bool, error: String?) {
        switch type {
        case "mouse_move":
            guard let x = action["x"] as? CGFloat, let y = action["y"] as? CGFloat else {
                return (false, "Missing x/y")
            }
            CGDisplayMoveCursorToPoint(CGMainDisplayID(), CGPoint(x: x, y: y))
            return (true, nil)

        case "mouse_click":
            guard let x = action["x"] as? CGFloat, let y = action["y"] as? CGFloat else {
                return (false, "Missing x/y")
            }
            let button = action["button"] as? String ?? "left"
            let cgButton: CGMouseButton = button == "right" ? .right : button == "middle" ? .center : .left
            let point = CGPoint(x: x, y: y)
            let downType: CGEventType = cgButton == .left ? .leftMouseDown : .rightMouseDown
            let upType: CGEventType = cgButton == .left ? .leftMouseUp : .rightMouseUp

            let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: point, mouseButton: cgButton)
            let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: point, mouseButton: cgButton)
            down?.post(tap: .cghidEventTap)
            try? await Task.sleep(for: .milliseconds(50))
            up?.post(tap: .cghidEventTap)
            return (true, nil)

        case "scroll":
            guard let x = action["x"] as? CGFloat, let y = action["y"] as? CGFloat else {
                return (false, "Missing x/y")
            }
            let direction = (action["direction"] as? String ?? "down").lowercased()
            let rawAmount = action["amount"] as? Double ?? 300
            let units = max(1, min(30, Int32(abs(rawAmount / 30))))
            let vertical: Int32
            let horizontal: Int32
            switch direction {
            case "up":
                vertical = units
                horizontal = 0
            case "left":
                vertical = 0
                horizontal = units
            case "right":
                vertical = 0
                horizontal = -units
            default:
                vertical = -units
                horizontal = 0
            }
            let event = CGEvent(
                scrollWheelEvent2Source: nil,
                units: .line,
                wheelCount: 2,
                wheel1: vertical,
                wheel2: horizontal,
                wheel3: 0
            )
            event?.location = CGPoint(x: x, y: y)
            event?.post(tap: .cghidEventTap)
            return (true, nil)

        case "keyboard_type":
            guard let text = action["text"] as? String else { return (false, "Missing text") }
            // Use NSPasteboard + cmd+v for longer text (faster and more reliable than keystrokes)
            let pb = NSPasteboard.general
            let previous = pb.string(forType: .string) ?? ""
            pb.clearContents()
            pb.setString(text, forType: .string)
            postKeystroke(key: "v", modifiers: [.maskCommand])
            try? await Task.sleep(for: .milliseconds(100))
            pb.clearContents()
            pb.setString(previous, forType: .string)
            return (true, nil)

        case "keyboard_key":
            guard let key = action["key"] as? String else { return (false, "Missing key") }
            if !postKeyCombo(key) { return (false, "Unknown key: \(key)") }
            return (true, nil)

        case "app_launch":
            guard let appName = action["appName"] as? String else { return (false, "Missing appName") }
            return launchApp(appName: appName, appPath: action["appPath"] as? String)

        case "app_launch_verified":
            guard let appName = action["appName"] as? String else { return (false, "Missing appName") }
            let launched = launchApp(appName: appName, appPath: action["appPath"] as? String)
            guard launched.success else { return launched }
            let waitMs = max(200, Int(action["waitMs"] as? Double ?? 1800))
            try? await Task.sleep(for: .milliseconds(waitMs))
            return activateApp(named: appName, requireRunning: true)

        case "app_focus_by_name":
            guard let appName = action["appName"] as? String else { return (false, "Missing appName") }
            return activateApp(named: appName, requireRunning: false)

        case "app_focus_by_name_verified":
            guard let appName = action["appName"] as? String else { return (false, "Missing appName") }
            let focused = activateApp(named: appName, requireRunning: true)
            guard focused.success else { return focused }
            let waitMs = max(100, Int(action["waitMs"] as? Double ?? 500))
            try? await Task.sleep(for: .milliseconds(waitMs))
            return activateApp(named: appName, requireRunning: true)

        case "window_focus_by_title", "window_focus_by_title_verified":
            guard let title = action["title"] as? String,
                  !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return (false, "Missing title")
            }
            return focusWindow(containingTitle: title)

        case "clipboard_read":
            let text = NSPasteboard.general.string(forType: .string) ?? ""
            // Send clipboard update back so brain can resolve pending read
            client.send(type: "clipboard_update", payload: ["text": text])
            return (true, nil)

        case "clipboard_write":
            let text = action["text"] as? String ?? ""
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            return (true, nil)

        default:
            return (false, "Unknown action type: \(type)")
        }
    }

    // ── Key helpers ────────────────────────────────────────────────────────────

    private func launchApp(appName: String, appPath: String?) -> (success: Bool, error: String?) {
        if let path = appPath {
            NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: path), configuration: .init())
        } else {
            NSWorkspace.shared.launchApplication(resolveLaunchName(appName))
        }
        return (true, nil)
    }

    private func activateApp(named appName: String, requireRunning: Bool) -> (success: Bool, error: String?) {
        let raw = appName.lowercased()
        let resolved = resolveLaunchName(appName).lowercased()
        let app = NSWorkspace.shared.runningApplications.first {
            let name = $0.localizedName?.lowercased() ?? ""
            return name == raw || name == resolved || name.contains(raw) || name.contains(resolved)
        }
        guard let app else {
            return requireRunning ? (false, "Process not found: \(appName)") : (true, nil)
        }
        app.activate(options: [.activateIgnoringOtherApps])
        return (true, nil)
    }

    private func focusWindow(containingTitle title: String) -> (success: Bool, error: String?) {
        let needle = title.lowercased()
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return (false, "Could not inspect windows")
        }
        for window in windows {
            let windowTitle = (window[kCGWindowName as String] as? String ?? "").lowercased()
            let ownerName = (window[kCGWindowOwnerName as String] as? String ?? "").lowercased()
            guard windowTitle.contains(needle) || ownerName.contains(needle) else { continue }
            if let pid = window[kCGWindowOwnerPID as String] as? pid_t,
               let app = NSRunningApplication(processIdentifier: pid) {
                app.activate(options: [.activateIgnoringOtherApps])
                return (true, nil)
            }
        }
        return (false, "Window not found: \(title)")
    }

    private func resolveLaunchName(_ appName: String) -> String {
        let normalized = appName
            .lowercased()
            .replacingOccurrences(of: "-", with: " ")
            .replacingOccurrences(of: "_", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        switch normalized {
        case "camera", "webcam", "mac camera", "photo booth":
            return "Photo Booth"
        default:
            return appName
        }
    }

    @discardableResult
    private func postKeyCombo(_ combo: String) -> Bool {
        let parts = combo.lowercased().components(separatedBy: "+")
        let keyName = parts.last ?? combo
        let modifiers = parts.dropLast()

        var cgMods: CGEventFlags = []
        for mod in modifiers {
            switch mod {
            case "cmd", "command": cgMods.insert(.maskCommand)
            case "ctrl", "control": cgMods.insert(.maskControl)
            case "alt", "option": cgMods.insert(.maskAlternate)
            case "shift": cgMods.insert(.maskShift)
            default: break
            }
        }

        guard let keyCode = keyCodeForName(keyName) else { return false }

        let src = CGEventSource(stateID: .hidSystemState)
        let down = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: true)
        let up = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: false)
        down?.flags = cgMods
        up?.flags = cgMods
        down?.post(tap: .cghidEventTap)
        up?.post(tap: .cghidEventTap)
        return true
    }

    private func postKeystroke(key: String, modifiers: CGEventFlags) {
        guard let keyCode = keyCodeForName(key) else { return }
        let src = CGEventSource(stateID: .hidSystemState)
        let down = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: true)
        let up = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: false)
        down?.flags = modifiers
        up?.flags = modifiers
        down?.post(tap: .cghidEventTap)
        up?.post(tap: .cghidEventTap)
    }

    private func keyCodeForName(_ name: String) -> CGKeyCode? {
        let map: [String: CGKeyCode] = [
            "return": 36, "enter": 36, "tab": 48, "space": 49,
            "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
            "left": 123, "right": 124, "down": 125, "up": 126,
            "a": 0, "b": 11, "c": 8, "d": 2, "e": 14, "f": 3,
            "g": 5, "h": 4, "i": 34, "j": 38, "k": 40, "l": 37,
            "m": 46, "n": 45, "o": 31, "p": 35, "q": 12, "r": 15,
            "s": 1, "t": 17, "u": 32, "v": 9, "w": 13, "x": 7,
            "y": 16, "z": 6,
            "0": 29, "1": 18, "2": 19, "3": 20, "4": 21,
            "5": 23, "6": 22, "7": 26, "8": 28, "9": 25,
            "f1": 122, "f2": 120, "f3": 99, "f4": 118,
            "f5": 96, "f6": 97, "f7": 98, "f8": 100,
        ]
        return map[name.lowercased()]
    }
}
