import AppKit

@MainActor
public final class PushToTalkMonitor {
    private var localKeyDown: Any?
    private var localKeyUp: Any?
    private var localFlags: Any?
    private var globalKeyDown: Any?
    private var globalKeyUp: Any?
    private var globalFlags: Any?
    private var isActive = false
    private let onChange: (Bool) -> Void

    public init(onChange: @escaping (Bool) -> Void) {
        self.onChange = onChange
    }

    public func start() {
        localKeyDown = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            self?.handle(event)
            return event
        }
        localKeyUp = NSEvent.addLocalMonitorForEvents(matching: .keyUp) { [weak self] event in
            self?.handle(event)
            return event
        }
        localFlags = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { [weak self] event in
            self?.handle(event)
            return event
        }
        globalKeyDown = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] event in
            Task { @MainActor in self?.handle(event) }
        }
        globalKeyUp = NSEvent.addGlobalMonitorForEvents(matching: .keyUp) { [weak self] event in
            Task { @MainActor in self?.handle(event) }
        }
        globalFlags = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { [weak self] event in
            Task { @MainActor in self?.handle(event) }
        }
    }

    public func stop() {
        for monitor in [localKeyDown, localKeyUp, localFlags, globalKeyDown, globalKeyUp, globalFlags].compactMap({ $0 }) {
            NSEvent.removeMonitor(monitor)
        }
        localKeyDown = nil
        localKeyUp = nil
        localFlags = nil
        globalKeyDown = nil
        globalKeyUp = nil
        globalFlags = nil
        setActive(false)
    }

    private func handle(_ event: NSEvent) {
        let hasModifiers = event.modifierFlags.contains(.control) && event.modifierFlags.contains(.option)
        let isSpace = event.keyCode == 49
        if event.type == .keyDown, isSpace, hasModifiers {
            setActive(true)
        } else if event.type == .keyUp, isSpace, isActive {
            setActive(false)
        } else if event.type == .flagsChanged, isActive, !hasModifiers {
            setActive(false)
        }
    }

    private func setActive(_ active: Bool) {
        guard active != isActive else { return }
        isActive = active
        onChange(active)
    }
}
