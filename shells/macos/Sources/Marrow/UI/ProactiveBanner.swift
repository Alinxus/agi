// Proactive surface banner — appears at the top of the screen without opening the full overlay.
// One sentence. Dismisses automatically after 8s or on user interaction.

import SwiftUI
import AppKit

@MainActor
public final class ProactiveBannerController {
    private var bannerWindow: NSPanel?
    private var dismissTask: Task<Void, Never>?

    public func show(text: String, requiresConfirmation: Bool, topic: String = "", onAccept: @escaping () -> Void) {
        dismiss()

        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 480, height: 64),
            styleMask: [.nonactivatingPanel, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        panel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.floatingWindow)) + 1)
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.isMovable = false

        // Position: top center of main screen
        if let screen = NSScreen.main {
            let x = (screen.frame.width - 480) / 2
            let y = screen.frame.height - 80
            panel.setFrameOrigin(NSPoint(x: x, y: y))
        }

        panel.contentView = NSHostingView(
            rootView: BannerView(
                text: text,
                requiresConfirmation: requiresConfirmation,
                topic: topic,
                onAccept: { [weak self] in
                    self?.dismiss()
                    onAccept()
                },
                onDismiss: { [weak self] in self?.dismiss() }
            )
        )

        panel.orderFrontRegardless()
        bannerWindow = panel

        dismissTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(requiresConfirmation ? 15 : 8))
            if !Task.isCancelled {
                await MainActor.run { self?.dismiss() }
            }
        }
    }

    public func dismiss() {
        dismissTask?.cancel()
        dismissTask = nil
        bannerWindow?.orderOut(nil)
        bannerWindow = nil
    }
}

private struct BannerView: View {
    let text: String
    let requiresConfirmation: Bool
    let topic: String
    let onAccept: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Circle()
                .fill(.indigo)
                .frame(width: 8, height: 8)

            Text(text)
                .font(.system(size: 13, weight: .medium))
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)

            if requiresConfirmation {
                Button("Review") { onAccept() }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                    .tint(.indigo)
            } else if !topic.isEmpty {
                Button("Open") { onAccept() }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
            }

            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(.secondary)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .shadow(color: .black.opacity(0.15), radius: 8, y: 4)
    }
}
