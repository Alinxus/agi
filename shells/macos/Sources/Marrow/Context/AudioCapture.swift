// Push-to-talk audio capture.
// The AVAudioEngine is opened only while the user holds Control+Option+Space.

import AVFoundation
import Foundation

@MainActor
public final class AudioCapture {
    private var engine: AVAudioEngine?
    private var inputNode: AVAudioInputNode?
    private var isSpeaking = false
    private var pushToTalkActive = false
    private let client = BrainClient.shared

    private let sampleRate: Double = 24000
    private let speechThreshold: Float = 0.004

    public func start() throws {
        let session = AVCaptureDevice.authorizationStatus(for: .audio)
        if session == .notDetermined {
            AVCaptureDevice.requestAccess(for: .audio) { _ in }
        }
    }

    public func setPushToTalkActive(_ active: Bool) {
        guard active != pushToTalkActive else { return }
        pushToTalkActive = active
        if active {
            try? startRecordingSession()
        } else {
            stopRecordingSession()
        }
        client.sendVoiceInputState(active: active)
    }

    public func stop() {
        stopRecordingSession()
        pushToTalkActive = false
    }

    private func startRecordingSession() throws {
        if engine != nil { return }

        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let format = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: sampleRate,
            channels: 1,
            interleaved: false
        )!

        inputNode.installTap(onBus: 0, bufferSize: 2400, format: format) { [weak self] buffer, _ in
            self?.processSamples(buffer)
        }

        try engine.start()
        self.engine = engine
        self.inputNode = inputNode
    }

    private func stopRecordingSession() {
        engine?.stop()
        inputNode?.removeTap(onBus: 0)
        engine = nil
        inputNode = nil
        isSpeaking = false
        client.sendAudioChunk(Data(repeating: 0, count: 48000), final: true)
    }

    private func processSamples(_ buffer: AVAudioPCMBuffer) {
        guard pushToTalkActive, let channelData = buffer.floatChannelData?[0] else { return }
        let frameCount = Int(buffer.frameLength)
        if frameCount == 0 { return }

        var sumSquares: Float = 0
        var int16Samples = [Int16](repeating: 0, count: frameCount)
        for i in 0..<frameCount {
            let sample = max(-1.0, min(1.0, channelData[i]))
            sumSquares += sample * sample
            int16Samples[i] = Int16(sample * Float(Int16.max))
        }

        let rms = sqrt(sumSquares / Float(frameCount))
        let active = rms > speechThreshold
        if active != isSpeaking {
            isSpeaking = active
            Task { @MainActor in AmbientDotVM.shared.dotState = active ? .listening : .idle }
        }

        let chunkData = int16Samples.withUnsafeBytes { Data($0) }
        Task { @MainActor in
            self.client.sendAudioChunk(chunkData, final: false)
        }
    }
}
