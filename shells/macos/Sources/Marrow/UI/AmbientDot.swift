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

        case .proactiveSurface(let text, _, _, _):
            messages.append(MarrowMessage(role: .assistant, content: text))
            if !isExpanded { AmbientDotController.sharedInstance?.expand() }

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

        case .approvalRequest(let cmd, let reason):
            question = "Approval required: \(reason)\n\n\(cmd)"
            choices = ["Allow", "Block"]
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
}

// MARK: — Controller

@MainActor
final class AmbientDotController {
    static weak var sharedInstance: AmbientDotController?

    private var panel: NSPanel?
    private var hotKeyRef: EventHotKeyRef?
    private let vm = AmbientDotVM.shared

    private let margin: CGFloat = 20
    private let dotSize = NSSize(width: 56, height: 56)
    private let cardSize = NSSize(width: 360, height: 520)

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
        guard let panel, let screen = NSScreen.main else { return }
        vm.isExpanded = false
        panel.setFrame(collapsedFrame(screen.visibleFrame), display: true, animate: true)
    }

    func setDotState(_ state: DotState) { vm.dotState = state }

    // MARK: — Panel

    private func buildPanel() {
        guard let screen = NSScreen.main else { return }
        let frame = collapsedFrame(screen.visibleFrame)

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
        panel.hasShadow = false
        panel.isMovable = false

        let hostingView = NSHostingView(
            rootView: AmbientDotRootView(vm: vm, controller: self)
        )
        hostingView.frame = NSRect(origin: .zero, size: frame.size)
        hostingView.autoresizingMask = [.width, .height]
        panel.contentView = hostingView

        panel.orderFrontRegardless()
        self.panel = panel
    }

    // MARK: — Frame helpers

    private func collapsedFrame(_ screen: NSRect) -> NSRect {
        NSRect(
            x: screen.maxX - dotSize.width - margin,
            y: screen.minY + margin,
            width: dotSize.width,
            height: dotSize.height
        )
    }

    private func expandedFrame(_ screen: NSRect) -> NSRect {
        NSRect(
            x: screen.maxX - cardSize.width - margin,
            y: screen.minY + margin,
            width: cardSize.width,
            height: cardSize.height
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
        ZStack(alignment: .bottomTrailing) {
            if vm.isExpanded {
                CardView(vm: vm)
                    .padding(.bottom, 56)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                    .transition(.asymmetric(
                        insertion: .scale(scale: 0.92, anchor: .bottomTrailing).combined(with: .opacity),
                        removal:   .scale(scale: 0.92, anchor: .bottomTrailing).combined(with: .opacity)
                    ))
            }

            DotButton(dotState: vm.dotState) { controller.toggle() }
                .frame(width: 56, height: 56)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
        .animation(.spring(response: 0.3, dampingFraction: 0.8), value: vm.isExpanded)
    }
}

// MARK: — Dot button

struct DotButton: View {
    let dotState: DotState
    let action: () -> Void

    @State private var glowing = false

    var dotColor: Color {
        switch dotState {
        case .idle:      return Color(white: 0.28)
        case .listening: return .blue
        case .thinking:  return .purple
        case .speaking:  return Color(red: 0.2, green: 0.75, blue: 0.45)
        }
    }

    var body: some View {
        Button(action: action) {
            ZStack {
                if dotState != .idle {
                    Circle()
                        .fill(dotColor.opacity(0.25))
                        .frame(width: 40, height: 40)
                        .scaleEffect(glowing ? 1.35 : 1.0)
                        .animation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true), value: glowing)
                }
                Circle()
                    .fill(dotColor)
                    .frame(width: 24, height: 24)
                    .shadow(color: dotColor.opacity(0.5), radius: dotState == .idle ? 0 : 6)
            }
            .frame(width: 44, height: 44)
        }
        .buttonStyle(.plain)
        .onAppear { glowing = dotState != .idle }
        .onChange(of: dotState) { newState in glowing = newState != .idle }
    }
}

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
