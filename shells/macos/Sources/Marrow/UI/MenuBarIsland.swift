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
        default: return .mint
        }
    }

    var iconName: String {
        switch vm.mode {
        case "blocked": return "exclamationmark.triangle.fill"
        case "waiting_for_approval": return "checkmark.seal.fill"
        case "thinking", "working", "learning": return "waveform"
        case "understanding": return "eye.fill"
        default: return "sparkle"
        }
    }

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: 8) {
                Image(systemName: iconName)
                    .font(.system(size: 11, weight: .semibold))
                    .symbolRenderingMode(.monochrome)
                    .foregroundStyle(color)
                    .frame(width: 14, height: 14)
                Text(vm.detail)
                    .font(.system(size: 12, weight: .medium))
                    .lineLimit(1)
                    .foregroundStyle(.white.opacity(0.92))
                if vm.busy {
                    ProgressView()
                        .controlSize(.small)
                        .scaleEffect(0.55)
                        .frame(width: 12, height: 12)
                } else {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.white.opacity(0.48))
                }
            }
            .padding(.horizontal, 13)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .buttonStyle(.plain)
        .help("Open Marrow")
        .background(Color.black.opacity(0.78), in: Capsule())
        .overlay(Capsule().stroke(.white.opacity(0.12), lineWidth: 1))
        .shadow(color: color.opacity(vm.busy ? 0.28 : 0.08), radius: vm.busy ? 12 : 4, y: 2)
    }
}
