// Wake word detection — "Hey Marrow" triggers the overlay without a hotkey.
// Runs openwakeword via Python subprocess, listening on the mic continuously.
// Install: pip install openwakeword pyaudio

import Foundation

@MainActor
public final class WakeWordDetector {
    private var process: Process?
    private var onDetected: (() -> Void)?
    private let scriptPath: String

    public init() {
        // Script lives next to the brain's voice/ directory
        scriptPath = Bundle.main.path(forResource: "wakeword", ofType: "py")
            ?? "wakeword.py"
    }

    public func start(onDetected: @escaping () -> Void) {
        self.onDetected = onDetected
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        proc.arguments = ["python3", scriptPath]

        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = Pipe() // silence stderr

        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let output = String(data: handle.availableData, encoding: .utf8) ?? ""
            if output.trimmingCharacters(in: .whitespacesAndNewlines) == "DETECTED" {
                Task { @MainActor in self?.onDetected?() }
            }
        }

        try? proc.run()
        process = proc
    }

    public func stop() {
        process?.terminate()
        process = nil
    }
}
