import AppKit
import Sparkle

@MainActor
final class UpdateChecker: NSObject {
    static let shared = UpdateChecker()

    private let updaterController: SPUStandardUpdaterController

    private override init() {
        updaterController = SPUStandardUpdaterController(
            startingUpdater: true,
            updaterDelegate: nil,
            userDriverDelegate: nil
        )
        super.init()
    }

    static func check() async {
        shared.updaterController.checkForUpdates(nil)
    }
}
