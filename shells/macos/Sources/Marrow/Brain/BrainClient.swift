// WebSocket client — connects to the Marrow brain at ws://localhost:7700.
// Publishes events to the rest of the shell via async streams.

import Foundation

public enum BrainEvent {
    case assistantChunk(String)
    case assistantDone(String)
    case toolStart(name: String, input: [String: Any], display: String)
    case toolDone(name: String, result: [String: Any])
    case proactiveSurface(text: String, requiresConfirmation: Bool, topic: String, agentPrompt: String)
    case presenceUpdate(mode: String, detail: String, confidence: Double)
    case statusUpdate(text: String)
    case ttsChunk(data: Data)
    case ttsDone(cancelled: Bool)
    case automationAction([String: Any])
    case screenshotRequest(requestId: String, withGrid: Bool, gridColumns: Int, gridRows: Int, includeOcr: Bool, maxDimension: Int)
    case clarifyQuestion(question: String, choices: [String])
    case approvalRequest(cmd: String, reason: String, title: String, summary: String, risk: String, toolName: String, sideEffects: [String], dataInvolved: [String], rollback: String, verification: String, approveLabel: String)
    case error(String)
    case connected
    case disconnected
}

@MainActor
public final class BrainClient: NSObject {
    public static let shared = BrainClient()

    private var socket: URLSessionWebSocketTask?
    private var session: URLSession?
    private let eventContinuation: AsyncStream<BrainEvent>.Continuation
    public let events: AsyncStream<BrainEvent>
    private var reconnectTask: Task<Void, Never>?
    private var isConnected = false

    override private init() {
        var cont: AsyncStream<BrainEvent>.Continuation!
        events = AsyncStream { cont = $0 }
        eventContinuation = cont
        super.init()
    }

    public func connect() {
        session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
        socket = session?.webSocketTask(with: Self.brainRequest())
        socket?.resume()
        listen()
    }

    public func disconnect() {
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        isConnected = false
    }

    // MARK: — Send

    public func sendMessage(_ text: String) {
        send(type: "user_message", payload: ["text": text])
    }

    public func sendAgentPrompt(text: String, agentPrompt: String) {
        send(type: "user_message", payload: ["text": text, "agentPrompt": agentPrompt])
    }

    public func stopGeneration() {
        send(type: "stop_generation", payload: [:])
    }

    public func sendAudioChunk(_ pcmData: Data, final: Bool) {
        send(type: "audio_chunk", payload: [
            "data": pcmData.base64EncodedString(),
            "final": final,
        ])
    }

    public func sendVoiceInputState(active: Bool) {
        send(type: "voice_input_state", payload: [
            "active": active,
            "mode": "push_to_talk",
        ])
    }

    public func sendContextUpdate(signalType: String, value: String, source: String = "macos") {
        send(type: "context_update", payload: [
            "signalType": signalType,
            "value": value,
            "source": source,
        ])
    }

    public func sendStatus() {
        send(type: "status", payload: [:])
    }

    public func sendClarifyAnswer(_ answer: String) {
        send(type: "clarify_answer", payload: ["answer": answer])
    }

    public func sendApprovalResponse(_ approved: Bool) {
        send(type: "approval_response", payload: ["approved": approved])
    }

    // MARK: — Internal

    func send(type: String, payload: [String: Any]) {
        let event: [String: Any] = [
            "type": type,
            "payload": payload,
            "timestamp": Int(Date().timeIntervalSince1970 * 1000),
            "id": UUID().uuidString,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: event),
              let string = String(data: data, encoding: .utf8)
        else { return }
        sendRaw(string)
    }

    public func sendRaw(_ string: String) {
        socket?.send(.string(string)) { [weak self] error in
            if let error {
                self?.eventContinuation.yield(.error(error.localizedDescription))
            }
        }
    }

    private static func brainRequest() -> URLRequest {
        let values = readSettings()
        let api = values["MARROW_CLOUD_API_URL"] ?? "https://marrow-cloud.alameencodes.workers.dev"
        var components = URLComponents(string: api.trimmingCharacters(in: CharacterSet(charactersIn: "/")))!
        components.scheme = components.scheme == "http" ? "ws" : "wss"
        components.path = "/v1/device/stream"
        let url = components.url!
        var request = URLRequest(url: url)
        if url.host != "localhost" && url.host != "127.0.0.1" {
            if let token = values["MARROW_CLOUD_TOKEN"], !token.isEmpty {
                request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            }
            if let deviceSecret = values["MARROW_CLOUD_DEVICE_SECRET"], !deviceSecret.isEmpty {
                request.setValue(deviceSecret, forHTTPHeaderField: "x-marrow-device-secret")
            }
        }
        return request
    }

    private static func readSettings() -> [String: String] {
        let envFile = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".marrow", isDirectory: true)
            .appendingPathComponent(".env")
        guard let text = try? String(contentsOf: envFile, encoding: .utf8) else { return [:] }
        var values: [String: String] = [:]
        for raw in text.split(separator: "\n", omittingEmptySubsequences: true) {
            let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.hasPrefix("#"), let equal = line.firstIndex(of: "=") else { continue }
            let key = String(line[..<equal]).trimmingCharacters(in: .whitespacesAndNewlines)
            let value = String(line[line.index(after: equal)...]).trimmingCharacters(in: CharacterSet(charactersIn: "\" ").union(.whitespacesAndNewlines))
            values[key] = value
        }
        return values
    }

    private func listen() {
        socket?.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let message):
                switch message {
                case .string(let text):
                    self.handleRaw(text)
                case .data(let data):
                    if let text = String(data: data, encoding: .utf8) {
                        self.handleRaw(text)
                    }
                @unknown default:
                    break
                }
                self.listen()

            case .failure(let error):
                self.eventContinuation.yield(.disconnected)
                self.scheduleReconnect()
            }
        }
    }

    private func handleRaw(_ text: String) {
        guard
            let data = text.data(using: .utf8),
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let type = json["type"] as? String,
            let payload = json["payload"] as? [String: Any]
        else { return }

        let event: BrainEvent? = switch type {
        case "assistant_chunk":
            (payload["delta"] as? String).map { .assistantChunk($0) }
        case "assistant_done":
            (payload["text"] as? String).map { .assistantDone($0) }
        case "tool_start":
            .toolStart(
                name: payload["name"] as? String ?? "",
                input: payload["input"] as? [String: Any] ?? [:],
                display: payload["display"] as? String ?? ""
            )
        case "tool_done":
            .toolDone(
                name: payload["name"] as? String ?? "",
                result: payload["result"] as? [String: Any] ?? [:]
            )
        case "proactive_surface":
            .proactiveSurface(
                text: payload["text"] as? String ?? "",
                requiresConfirmation: payload["requiresConfirmation"] as? Bool ?? false,
                topic: payload["topic"] as? String ?? "",
                agentPrompt: payload["agentPrompt"] as? String ?? ""
            )
        case "presence_update":
            .presenceUpdate(
                mode: payload["mode"] as? String ?? "watching",
                detail: payload["detail"] as? String ?? "",
                confidence: payload["confidence"] as? Double ?? 0
            )
        case "status":
            (payload["text"] as? String).map { .statusUpdate(text: $0) }
        case "tts_chunk":
            (payload["data"] as? String)
                .flatMap { Data(base64Encoded: $0) }
                .map { .ttsChunk(data: $0) }
        case "tts_done":
            .ttsDone(cancelled: payload["cancelled"] as? Bool ?? false)
        case "automation_action":
            .automationAction(payload)
        case "screenshot_request":
            (payload["requestId"] as? String).map {
                .screenshotRequest(
                    requestId: $0,
                    withGrid: payload["withGrid"] as? Bool ?? false,
                    gridColumns: payload["gridColumns"] as? Int ?? payload["columns"] as? Int ?? 64,
                    gridRows: payload["gridRows"] as? Int ?? payload["rows"] as? Int ?? 36,
                    includeOcr: payload["includeOcr"] as? Bool ?? false,
                    maxDimension: payload["maxDimension"] as? Int ?? 0
                )
            }
        case "clarify_question":
            .clarifyQuestion(
                question: payload["question"] as? String ?? "",
                choices: payload["choices"] as? [String] ?? []
            )
        case "approval_request":
            .approvalRequest(
                cmd: payload["cmd"] as? String ?? "",
                reason: payload["reason"] as? String ?? "",
                title: payload["title"] as? String ?? "Review action",
                summary: payload["summary"] as? String ?? "",
                risk: payload["risk"] as? String ?? "medium",
                toolName: payload["toolName"] as? String ?? "",
                sideEffects: payload["sideEffects"] as? [String] ?? [],
                dataInvolved: payload["dataInvolved"] as? [String] ?? [],
                rollback: payload["rollback"] as? String ?? "",
                verification: payload["verification"] as? String ?? "",
                approveLabel: payload["approveLabel"] as? String ?? "Approve"
            )
        case "error":
            (payload["message"] as? String).map { .error($0) }
        default:
            nil
        }

        if let event { eventContinuation.yield(event) }
    }

    private func scheduleReconnect() {
        reconnectTask?.cancel()
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            await self?.connect()
        }
    }
}

extension BrainClient: URLSessionWebSocketDelegate {
    public nonisolated func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didOpenWithProtocol protocol: String?
    ) {
        Task { @MainActor in
            self.isConnected = true
            self.eventContinuation.yield(.connected)
        }
    }

    public nonisolated func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        Task { @MainActor in
            self.isConnected = false
            self.eventContinuation.yield(.disconnected)
            self.scheduleReconnect()
        }
    }
}
