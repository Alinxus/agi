// Ambient dot UI — replaces the 640px overlay.
// A 28px dot lives at the bottom-right of the screen, always on top.
// Click (or Cmd+Shift+Space) → expands into a floating card upward.
// Dot color reflects state: idle=dark, listening=blue, thinking=purple, speaking=green.

import SwiftUI
import AppKit
import Carbon

// MARK: — Shared types

enum MessageRole { case user, assistant }

struct MarrowMessage: Identifiable {
    let id = UUID()
    let role: MessageRole
    var content: String
}

enum DotState: Equatable { case idle, listening, thinking, speaking }

// MARK: — View model

@MainActor
final class AmbientDotVM: ObservableObject {
    static let shared = AmbientDotVM()

    @Published var isExpanded = false
    @Published var dotState: DotState = .idle
    @Published var messages: [MarrowMessage] = []
    @Published var inputText = ""
    @Published var isBusy = false
    @Published var toolActivity = ""
    @Published var presence = "watching"
    @Published var question: String?
    @Published var choices: [String] = []
    @Published var isApproval = false

    private let client = BrainClient.shared
    private var streamingIndex: Int?

    func submit() {
        let text = inputText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        inputText = ""
        messages.append(MarrowMessage(role: .user, content: text))
        isBusy = true
        dotState = .thinking
        client.sendMessage(text)
    }

    func stop() {
        client.stopGeneration()
        isBusy = false
        toolActivity = "stopped"
        dotState = .idle
    }

    func answerQuestion(_ answer: String) {
        if isApproval {
            client.sendApprovalResponse(answer.lowercased().contains("allow"))
        } else {
            client.sendClarifyAnswer(answer)
        }
        question = nil
        choices = []
        isApproval = false
    }

    func handle(_ event: BrainEvent) {
        switch event {
        case .assistantChunk(let delta):
            if streamingIndex == nil {
                messages.append(MarrowMessage(role: .assistant, content: ""))
                streamingIndex = messages.count - 1
            }
            if let idx = streamingIndex { messages[idx].content += delta }

        case .assistantDone(let text):
            if let idx = streamingIndex, messages.indices.contains(idx), messages[idx].content.isEmpty, !text.isEmpty {
                messages[idx].content = text
            }
            streamingIndex = nil
            isBusy = false
            dotState = .idle
            toolActivity = ""

        case .toolStart(let name, _, let display):
            toolActivity = display.isEmpty ? name.replacingOccurrences(of: "_", with: " ") : display
            dotState = .thinking

        case .toolDone:
            toolActivity = ""

        case .proactiveSurface(_, _, _, _):
            // Proactive surfaces stay in the banner/island lane unless the user opens them.
            break

        case .statusUpdate:
            dotState = .thinking

        case .presenceUpdate(let mode, let detail, _):
            presence = detail.isEmpty ? mode.replacingOccurrences(of: "_", with: " ") : detail
            switch mode {
            case "thinking", "working", "learning":
                dotState = .thinking
            case "waiting_for_approval":
                dotState = .thinking
                toolActivity = presence
            case "blocked":
                toolActivity = presence
            case "watching", "understanding":
                if !isBusy { dotState = .idle }
            default:
                break
            }

        case .clarifyQuestion(let q, let c):
            question = q
            choices = c
            isApproval = false
            isBusy = false
            if !isExpanded { AmbientDotController.sharedInstance?.expand() }

        case .approvalRequest(let cmd, let reason, let title, let summary, let risk, _, let sideEffects, let dataInvolved, let rollback, let verification, let approveLabel):
            question = Self.formatApprovalReview(
                cmd: cmd,
                reason: reason,
                title: title,
                summary: summary,
                risk: risk,
                sideEffects: sideEffects,
                dataInvolved: dataInvolved,
                rollback: rollback,
                verification: verification
            )
            choices = [approveLabel.isEmpty ? "Approve" : approveLabel, "Block"]
            isApproval = true
            isBusy = false
            if !isExpanded { AmbientDotController.sharedInstance?.expand() }

        case .error(let msg):
            messages.append(MarrowMessage(role: .assistant, content: "Error: \(msg)"))
            isBusy = false
            dotState = .idle

        case .connected:
            if !isBusy { toolActivity = "" }

        case .disconnected:
            isBusy = false
            toolActivity = "brain offline, reconnecting"

        default:
            break
        }
    }

    private static func formatApprovalReview(
        cmd: String,
        reason: String,
        title: String,
        summary: String,
        risk: String,
        sideEffects: [String],
        dataInvolved: [String],
        rollback: String,
        verification: String
    ) -> String {
        var lines = [
            title.isEmpty ? "Review action" : title,
            "Risk: \(risk)",
            "",
            summary.isEmpty ? cmd : summary,
        ]
        if !reason.isEmpty {
            lines += ["", "Why approval is needed: \(reason)"]
        }
        if !dataInvolved.isEmpty {
            lines += ["", "Data involved:"]
            lines += dataInvolved.map { "- \($0)" }
        }
        if !sideEffects.isEmpty {
            lines += ["", "What may happen:"]
            lines += sideEffects.map { "- \($0)" }
        }
        if !rollback.isEmpty {
            lines += ["", "Rollback: \(rollback)"]
        }
        if !verification.isEmpty {
            lines += ["", "Verification: \(verification)"]
        }
        return lines.joined(separator: "\n")
    }
}

// MARK: — Controller

@MainActor
final class AmbientDotController {
    static weak var sharedInstance: AmbientDotController?

    private var panel: NSPanel?
    private var hotKeyRef: EventHotKeyRef?
    private let vm = AmbientDotVM.shared

    private let margin: CGFloat = 14
    private let cardSize = NSSize(width: 420, height: 560)

    func setup() {
        buildPanel()
        registerHotKey()
    }

    func toggle() { vm.isExpanded ? collapse() : expand() }
    func show()   { expand() }

    func expand() {
        guard let panel, let screen = NSScreen.main else { return }
        vm.isExpanded = true
        panel.setFrame(expandedFrame(screen.visibleFrame), display: true, animate: true)
        panel.makeKeyAndOrderFront(nil)
    }

    func collapse() {
        guard let panel else { return }
        vm.isExpanded = false
        panel.orderOut(nil)
    }

    func setDotState(_ state: DotState) { vm.dotState = state }

    // MARK: — Panel

    private func buildPanel() {
        guard let screen = NSScreen.main else { return }
        let frame = expandedFrame(screen.visibleFrame)

        let panel = NSPanel(
            contentRect: frame,
            styleMask: [.nonactivatingPanel, .fullSizeContentView, .borderless],
            backing: .buffered,
            defer: false
        )
        panel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.floatingWindow)) + 1)
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.isMovable = false

        let hostingView = NSHostingView(
            rootView: AmbientDotRootView(vm: vm, controller: self)
        )
        hostingView.frame = NSRect(origin: .zero, size: frame.size)
        hostingView.autoresizingMask = [.width, .height]
        panel.contentView = hostingView

        self.panel = panel
    }

    // MARK: — Frame helpers

    private func expandedFrame(_ screen: NSRect) -> NSRect {
        let width = min(cardSize.width, screen.width - (margin * 2))
        let height = min(cardSize.height, screen.height - 72)
        NSRect(
            x: screen.midX - width / 2,
            y: screen.maxY - height - 52,
            width: width,
            height: height
        )
    }

    // MARK: — Hotkey (Cmd+Shift+Space)

    private func registerHotKey() {
        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let hotKeyID = EventHotKeyID(signature: 0x4D525257, id: 1)

        InstallEventHandler(
            GetApplicationEventTarget(),
            { _, _, _ -> OSStatus in
                Task { @MainActor in AmbientDotController.sharedInstance?.toggle() }
                return noErr
            },
            1, &eventType, nil, nil
        )

        RegisterEventHotKey(
            UInt32(kVK_Space),
            UInt32(cmdKey | shiftKey),
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
    }
}

// MARK: — Root view

struct AmbientDotRootView: View {
    @ObservedObject var vm: AmbientDotVM
    let controller: AmbientDotController

    var body: some View {
        ZStack(alignment: .top) {
            if vm.isExpanded {
                CardView(vm: vm)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    .transition(.asymmetric(
                        insertion: .scale(scale: 0.96, anchor: .top).combined(with: .opacity),
                        removal: .scale(scale: 0.96, anchor: .top).combined(with: .opacity)
                    ))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .animation(.spring(response: 0.3, dampingFraction: 0.8), value: vm.isExpanded)
    }
}

// MARK: — Dot button

// MARK: — Card

struct CardView: View {
    @ObservedObject var vm: AmbientDotVM

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Marrow")
                    .font(.system(size: 13, weight: .semibold))
                Text(vm.presence)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer()
                Button(action: vm.stop) {
                    Image(systemName: "stop.circle")
                }
                .buttonStyle(.plain)
                .opacity(vm.isBusy ? 1 : 0)
            }
            .padding(.horizontal, 14)
            .padding(.top, 12)
            .padding(.bottom, 8)

            if let question = vm.question {
                VStack(alignment: .leading, spacing: 10) {
                    Text(question)
                        .font(.system(size: 13))
                        .textSelection(.enabled)
                    HStack {
                        if vm.choices.isEmpty {
                            Button("Send typed answer") { vm.answerQuestion(vm.inputText) }
                        } else {
                            ForEach(vm.choices, id: \.self) { choice in
                                Button(choice) { vm.answerQuestion(choice) }
                            }
                        }
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 10))
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
            }

            // Response scroll area
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        ForEach(vm.messages) { msg in
                            MessageRow(message: msg).id(msg.id)
                        }
                        if !vm.toolActivity.isEmpty {
                            ToolRow(name: vm.toolActivity).id("tool")
                        }
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .onChange(of: vm.messages.count) { _ in
                    if let last = vm.messages.last {
                        withAnimation { proxy.scrollTo(last.id, anchor: .bottom) }
                    }
                }
                .onChange(of: vm.toolActivity) { activity in
                    if !activity.isEmpty {
                        withAnimation { proxy.scrollTo("tool", anchor: .bottom) }
                    }
                }
            }

            Divider()

            // Input bar
            HStack(spacing: 8) {
                TextField("Message...", text: $vm.inputText)
                    .textFieldStyle(.plain)
                    .font(.system(size: 14))
                    .onSubmit { vm.submit() }

                if vm.isBusy {
                    Button(action: vm.stop) {
                        Image(systemName: "stop.circle.fill")
                            .font(.system(size: 20))
                            .foregroundColor(.red.opacity(0.85))
                    }
                    .buttonStyle(.plain)
                } else {
                    Button(action: vm.submit) {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 20))
                            .foregroundColor(.accentColor)
                    }
                    .buttonStyle(.plain)
                    .disabled(vm.inputText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .shadow(color: .black.opacity(0.18), radius: 24, y: 8)
    }
}

// MARK: — Message rows

struct MessageRow: View {
    let message: MarrowMessage

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            if message.role == .assistant {
                Circle()
                    .fill(.indigo)
                    .frame(width: 6, height: 6)
                    .padding(.top, 5)
            }
            Text(message.content)
                .font(.system(size: 13))
                .foregroundColor(message.role == .user ? .secondary : .primary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct ToolRow: View {
    let name: String

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: "gearshape.fill")
                .font(.system(size: 10))
            Text(name + "...")
                .font(.system(size: 11))
        }
        .foregroundColor(.secondary)
        .padding(.vertical, 2)
    }
}
