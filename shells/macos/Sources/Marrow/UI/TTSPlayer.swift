// TTS audio playback via AVAudioPlayer.
// Receives complete MP3 audio chunks from the brain and plays them.
// stop() supports barge-in — cuts current playback immediately.

import AVFoundation
import Foundation

@MainActor
final class TTSPlayer: NSObject {
    private var player: AVAudioPlayer?
    private var queue: [Data] = []
    private var stopRequested = false
    var isPlaying: Bool { player?.isPlaying == true || !queue.isEmpty }

    func play(data: Data) {
        queue.append(data)
        drain()
    }

    private func drain() {
        guard player?.isPlaying != true, !queue.isEmpty, !stopRequested else { return }
        let data = queue.removeFirst()
        do {
            player = try AVAudioPlayer(data: data)
            player?.delegate = self
            player?.prepareToPlay()
            player?.play()
        } catch {
            print("[TTS] Playback error: \(error)")
        }
    }

    func stop() {
        stopRequested = true
        queue.removeAll()
        player?.stop()
        player = nil
        stopRequested = false
    }
}

extension TTSPlayer: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.drain() }
    }
    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        if let error { print("[TTS] Decode error: \(error)") }
        Task { @MainActor in self.drain() }
    }
}
