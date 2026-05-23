import Foundation
import Darwin

@MainActor
public final class BrainHost {
    public static let shared = BrainHost()

    private var process: Process?

    public func ensureStarted(log: ((String) -> Void)? = nil) async {
        if await isListening() { return }

        let bundleDir = Bundle.main.bundleURL.deletingLastPathComponent()
        let resourceDir = Bundle.main.resourceURL ?? bundleDir

        let packagedServers = [
            resourceDir.appendingPathComponent("brain/dist/server.js"),
            resourceDir.appendingPathComponent("brain/dist/brain/src/server.js"),
            bundleDir.appendingPathComponent("brain/dist/server.js"),
            bundleDir.appendingPathComponent("brain/dist/brain/src/server.js"),
        ]

        if let server = packagedServers.first(where: { FileManager.default.fileExists(atPath: $0.path) }) {
            let packagedNode = resourceDir.appendingPathComponent("brain/node/node")
            let siblingNode = bundleDir.appendingPathComponent("node/node")
            let node = FileManager.default.fileExists(atPath: packagedNode.path)
                ? packagedNode.path
                : FileManager.default.fileExists(atPath: siblingNode.path)
                    ? siblingNode.path
                    : "/usr/bin/env"
            let args = node == "/usr/bin/env" ? ["node", server.path] : [server.path]
            start(executable: node, arguments: args, cwd: server.deletingLastPathComponent(), log: log)
            await waitForBrain(log: log)
            return
        }

        if let devBrain = findDevBrainDir(startingAt: bundleDir) {
            start(executable: "/usr/bin/env", arguments: ["npm", "run", "start"], cwd: devBrain, log: log)
            await waitForBrain(log: log)
        }
    }

    public func stopOwnedBrain() {
        process?.terminate()
        process = nil
    }

    private func start(executable: String, arguments: [String], cwd: URL, log: ((String) -> Void)?) {
        log?("Starting brain: \(executable) \(arguments.joined(separator: " "))")
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: executable)
        proc.arguments = arguments
        proc.currentDirectoryURL = cwd
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            process = proc
        } catch {
            log?("Brain start failed: \(error.localizedDescription)")
        }
    }

    private func waitForBrain(log: ((String) -> Void)?) async {
        for _ in 0..<30 {
            if await isListening() {
                log?("Brain is listening")
                return
            }
            try? await Task.sleep(for: .milliseconds(500))
        }
        log?("Brain did not start within 15s")
    }

    private func isListening() async -> Bool {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                var addr = sockaddr_in()
                addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
                addr.sin_family = sa_family_t(AF_INET)
                addr.sin_port = UInt16(7700).bigEndian
                inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr)

                let fd = socket(AF_INET, SOCK_STREAM, 0)
                guard fd >= 0 else {
                    continuation.resume(returning: false)
                    return
                }
                defer { close(fd) }

                let ok = withUnsafePointer(to: &addr) {
                    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
                    }
                }
                continuation.resume(returning: ok)
            }
        }
    }

    private func findDevBrainDir(startingAt start: URL) -> URL? {
        var dir: URL? = start
        for _ in 0..<10 {
            guard let current = dir else { return nil }
            let direct = current.appendingPathComponent("brain/package.json")
            if FileManager.default.fileExists(atPath: direct.path) {
                return direct.deletingLastPathComponent()
            }
            let nested = current.appendingPathComponent("agi/brain/package.json")
            if FileManager.default.fileExists(atPath: nested.path) {
                return nested.deletingLastPathComponent()
            }
            dir = current.deletingLastPathComponent()
        }
        return nil
    }
}
