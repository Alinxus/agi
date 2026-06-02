import Foundation
import Darwin

@MainActor
public final class BrainHost {
    public static let shared = BrainHost()

    private var process: Process?
    private var processLogHandle: FileHandle?

    public func ensureStarted(log: ((String) -> Void)? = nil) async {
        #if !DEBUG
        log?("Cloud brain mode enabled; local Node brain will not be started.")
        stopOwnedBrain()
        return
        #endif
        if await isListening() { return }

        let bundleDir = Bundle.main.bundleURL.deletingLastPathComponent()
        let resourceDir = Bundle.main.resourceURL ?? bundleDir

        log?("BrainHost bundleDir=\(bundleDir.path) resourceDir=\(resourceDir.path) arch=\(Self.runtimeArch)")

        let packagedBrainRoots = [
            resourceDir.appendingPathComponent("brain-darwin-\(Self.runtimeArch)"),
            resourceDir.appendingPathComponent("brain"),
            bundleDir.appendingPathComponent("brain-darwin-\(Self.runtimeArch)"),
            bundleDir.appendingPathComponent("brain"),
        ]

        if let brainRoot = packagedBrainRoots.first(where: { root in
            FileManager.default.fileExists(atPath: root.appendingPathComponent("dist/server.js").path)
                || FileManager.default.fileExists(atPath: root.appendingPathComponent("dist/brain/src/server.js").path)
        }) {
            let packagedServers = [
                brainRoot.appendingPathComponent("dist/server.js"),
                brainRoot.appendingPathComponent("dist/brain/src/server.js"),
            ]
            let server = packagedServers.first(where: { FileManager.default.fileExists(atPath: $0.path) })!
            let archNode = brainRoot.appendingPathComponent("node/darwin-\(Self.runtimeArch)/node")
            let packagedNode = brainRoot.appendingPathComponent("node/node")
            let siblingNode = bundleDir.appendingPathComponent("node/node")
            let node: String
            if FileManager.default.isExecutableFile(atPath: archNode.path) {
                node = archNode.path
            } else if FileManager.default.isExecutableFile(atPath: packagedNode.path) {
                node = packagedNode.path
            } else if FileManager.default.isExecutableFile(atPath: siblingNode.path) {
                node = siblingNode.path
            } else {
                node = "/usr/bin/env"
            }
            log?("Using brainRoot=\(brainRoot.path) server=\(server.path) node=\(node)")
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
        try? processLogHandle?.close()
        processLogHandle = nil
    }

    private func start(executable: String, arguments: [String], cwd: URL, log: ((String) -> Void)?) {
        log?("Starting brain: \(executable) \(arguments.joined(separator: " "))")
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: executable)
        proc.arguments = arguments
        proc.currentDirectoryURL = cwd
        let output = Self.openBrainLog()
        processLogHandle = output
        proc.standardOutput = output ?? FileHandle.nullDevice
        proc.standardError = output ?? FileHandle.nullDevice
        proc.terminationHandler = { process in
            Task { @MainActor in
                log?("Brain exited status=\(process.terminationStatus) reason=\(process.terminationReason.rawValue)")
            }
        }
        do {
            try proc.run()
            process = proc
        } catch {
            log?("Brain start failed: \(error.localizedDescription)")
        }
    }

    private static var runtimeArch: String {
        #if arch(arm64)
        return "arm64"
        #elseif arch(x86_64)
        return "x64"
        #else
        return "unknown"
        #endif
    }

    private static func openBrainLog() -> FileHandle? {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".marrow", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let path = dir.appendingPathComponent("brain-macos.log")
        if !FileManager.default.fileExists(atPath: path.path) {
            FileManager.default.createFile(atPath: path.path, contents: nil)
        }
        guard let handle = try? FileHandle(forWritingTo: path) else { return nil }
        try? handle.seekToEnd()
        let header = "\n[\(Date())] Starting Marrow brain\n"
        if let data = header.data(using: .utf8) {
            try? handle.write(contentsOf: data)
        }
        return handle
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
