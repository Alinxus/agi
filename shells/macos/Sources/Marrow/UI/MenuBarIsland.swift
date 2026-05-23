import SwiftUI
import AppKit

@MainActor
final class MenuBarIslandController {
    private var panel: NSPanel?
    private let vm = MenuBarIslandVM()
    private var onOpen: (() -> Void)?

    func setup(onOpen: @escaping () -> Void = {}) {
        guard panel == nil else { return }
        self.onOpen = onOpen
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 260, height: 36),
            styleMask: [.nonactivatingPanel, .fullSizeContentView, .borderless],
            backing: .buffered,
            defer: false
        )
        panel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.floatingWindow)) + 2)
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.isMovable = false
        panel.contentView = NSHostingView(rootView: MenuBarIslandView(vm: vm, onOpen: { [weak self] in
            self?.onOpen?()
        }))
        self.panel = panel
        position(width: 180)
        panel.orderFrontRegardless()
    }

    func update(mode: String, detail: String = "", busy: Bool = false) {
        vm.mode = mode
        vm.detail = detail.isEmpty ? mode.replacingOccurrences(of: "_", with: " ") : detail
        vm.busy = busy
        let width = min(max(CGFloat(vm.detail.count * 7 + 84), 168), 360)
        position(width: width)
    }

    private func position(width: CGFloat) {
        guard let panel, let screen = NSScreen.main else { return }
        let y = screen.visibleFrame.maxY - 42
        let x = screen.visibleFrame.midX - width / 2
        panel.setFrame(NSRect(x: x, y: y, width: width, height: 36), display: true, animate: true)
    }
}

@MainActor
final class MenuBarIslandVM: ObservableObject {
    @Published var mode = "watching"
    @Published var detail = "watching"
    @Published var busy = false
}

private struct MenuBarIslandView: View {
    @ObservedObject var vm: MenuBarIslandVM
    let onOpen: () -> Void

    var color: Color {
        switch vm.mode {
        case "blocked": return .red
        case "waiting_for_approval": return .orange
        case "thinking", "working", "learning": return .indigo
        case "understanding": return .cyan
        default: return .green
        }
    }

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 8) {
                Circle()
                    .fill(color)
                    .frame(width: 8, height: 8)
                    .shadow(color: color.opacity(vm.busy ? 0.7 : 0.2), radius: vm.busy ? 5 : 1)
                Text(vm.detail)
                    .font(.system(size: 12, weight: .medium))
                    .lineLimit(1)
                    .foregroundStyle(.primary)
                if vm.busy {
                    ProgressView()
                        .controlSize(.small)
                        .scaleEffect(0.55)
                        .frame(width: 12, height: 12)
                } else {
                    Image(systemName: "text.cursor")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 13)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .buttonStyle(.plain)
        .help("Open Marrow")
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(Capsule().stroke(.white.opacity(0.16), lineWidth: 1))
    }
}
