// Screen capture via ScreenCaptureKit (macOS 12.3+).
// Two modes:
//   1. On-demand: brain requests a screenshot → shell captures → sends back
//   2. Continuous (optional): low-FPS stream for ambient visual context
// Requires Screen Recording permission in System Settings.

import ScreenCaptureKit
import Foundation
import CoreImage
import CoreMedia
import ImageIO
import AppKit
import CoreText
import Vision

public struct CapturedImage {
    public let data: Data
    public let width: Int
    public let height: Int
    public let ocrText: String?
}

@available(macOS 12.3, *)
@MainActor
public final class ScreenCapture: NSObject {
    private var stream: SCStream?
    private var pendingCapture: CheckedContinuation<CapturedImage, Error>?
    private var filter: SCContentFilter?
    private var pendingWithGrid = false
    private var pendingGridColumns = 64
    private var pendingGridRows = 36
    private var pendingIncludeOcr = false
    private var pendingMaxDimension = 0

    public func setup() async {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(
                false,
                onScreenWindowsOnly: true
            )
            let display = content.displays.first
            guard let display else { return }
            filter = SCContentFilter(display: display, excludingWindows: [])
        } catch {
            print("ScreenCapture setup failed: \(error)")
        }
    }

    // One-shot screenshot — called when brain sends screenshot_request
    public func captureOnce(
        withGrid: Bool = false,
        gridColumns: Int = 64,
        gridRows: Int = 36,
        includeOcr: Bool = false,
        maxDimension: Int = 0
    ) async throws -> CapturedImage {
        guard let filter else {
            throw NSError(domain: "ScreenCapture", code: 1,
                         userInfo: [NSLocalizedDescriptionKey: "Screen capture not set up"])
        }

        return try await withCheckedThrowingContinuation { continuation in
            self.pendingCapture = continuation
            self.pendingWithGrid = withGrid
            self.pendingGridColumns = gridColumns
            self.pendingGridRows = gridRows
            self.pendingIncludeOcr = includeOcr
            self.pendingMaxDimension = maxDimension

            let config = SCStreamConfiguration()
            config.width = 2560
            config.height = 1600
            config.pixelFormat = kCVPixelFormatType_32BGRA
            config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
            config.queueDepth = 1

            let stream = SCStream(filter: filter, configuration: config, delegate: nil)
            self.stream = stream

            do {
                try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: .global())
                try stream.startCapture()
            } catch {
                continuation.resume(throwing: error)
                self.pendingCapture = nil
            }
        }
    }
}

@available(macOS 12.3, *)
extension ScreenCapture: SCStreamOutput {
    public nonisolated func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of outputType: SCStreamOutputType
    ) {
        guard outputType == .screen else { return }

        Task { @MainActor in
            // Stop after first frame — we only need one screenshot
            try? stream.stopCapture()
            self.stream = nil

            guard
                let continuation = self.pendingCapture,
                let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer)
            else { return }

            let withGrid = self.pendingWithGrid
            let gridColumns = self.pendingGridColumns
            let gridRows = self.pendingGridRows
            let includeOcr = self.pendingIncludeOcr
            let maxDimension = self.pendingMaxDimension
            self.pendingCapture = nil

            let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
            let context = CIContext()
            guard
                let cgImage = context.createCGImage(ciImage, from: ciImage.extent)
            else {
                continuation.resume(throwing: NSError(domain: "ScreenCapture", code: 2,
                    userInfo: [NSLocalizedDescriptionKey: "PNG conversion failed"]))
                return
            }

            let resizedImage = resizeIfNeeded(cgImage, maxDimension: maxDimension) ?? cgImage
            let outputImage: CGImage
            if withGrid {
                outputImage = drawInternalGrid(on: resizedImage, columns: gridColumns, rows: gridRows) ?? resizedImage
            } else {
                outputImage = resizedImage
            }
            let ocrText = includeOcr ? recognizeText(in: resizedImage) : nil

            guard let data = cgImageToPNG(outputImage) else {
                continuation.resume(throwing: NSError(domain: "ScreenCapture", code: 2,
                    userInfo: [NSLocalizedDescriptionKey: "PNG conversion failed"]))
                return
            }

            continuation.resume(returning: CapturedImage(
                data: data,
                width: outputImage.width,
                height: outputImage.height,
                ocrText: ocrText
            ))
        }
    }
}

private func resizeIfNeeded(_ image: CGImage, maxDimension: Int) -> CGImage? {
    guard maxDimension > 0, max(image.width, image.height) > maxDimension else { return image }
    let scale = CGFloat(maxDimension) / CGFloat(max(image.width, image.height))
    let width = max(1, Int(CGFloat(image.width) * scale))
    let height = max(1, Int(CGFloat(image.height) * scale))
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let context = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return nil }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage()
}

private func recognizeText(in image: CGImage) -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .fast
    request.usesLanguageCorrection = false
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    do {
        try handler.perform([request])
        let lines = (request.results ?? [])
            .compactMap { $0.topCandidates(1).first?.string.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return Array(NSOrderedSet(array: lines)).compactMap { $0 as? String }.joined(separator: "\n").prefix(8000).description
    } catch {
        print("[OCR] Vision text recognition failed: \(error)")
        return ""
    }
}

private func cgImageToPNG(_ image: CGImage) -> Data? {
    let mutableData = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(
        mutableData, "public.png" as CFString, 1, nil
    ) else { return nil }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return mutableData as Data
}

private func drawInternalGrid(on image: CGImage, columns columnsInput: Int, rows rowsInput: Int) -> CGImage? {
    let width = image.width
    let height = image.height
    let columns = max(4, min(160, columnsInput))
    let rows = max(4, min(120, rowsInput))
    let cellWidth = CGFloat(width) / CGFloat(columns)
    let cellHeight = CGFloat(height) / CGFloat(rows)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let context = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return nil }

    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

    func yFromTop(_ topY: CGFloat) -> CGFloat {
        CGFloat(height) - topY
    }

    for col in 0...columns {
        let x = CGFloat(col) * cellWidth
        context.setLineWidth(col % 8 == 0 ? 2 : 1)
        context.setStrokeColor(CGColor(red: 0.25, green: 0.72, blue: 1.0, alpha: col % 8 == 0 ? 0.55 : 0.3))
        context.move(to: CGPoint(x: x, y: 0))
        context.addLine(to: CGPoint(x: x, y: CGFloat(height)))
        context.strokePath()
    }

    for row in 0...rows {
        let y = yFromTop(CGFloat(row) * cellHeight)
        context.setLineWidth(row % 6 == 0 ? 2 : 1)
        context.setStrokeColor(CGColor(red: 0.25, green: 0.72, blue: 1.0, alpha: row % 6 == 0 ? 0.55 : 0.3))
        context.move(to: CGPoint(x: 0, y: y))
        context.addLine(to: CGPoint(x: CGFloat(width), y: y))
        context.strokePath()
    }

    let headerColStep = max(1, columns / 32)
    let headerRowStep = max(1, rows / 18)
    for col in stride(from: 1, through: columns, by: headerColStep) {
        drawLabel("C\(col)", in: context, imageHeight: height, topX: CGFloat(col - 1) * cellWidth + 2, topY: 2, fontSize: 10)
    }
    for row in stride(from: 1, through: rows, by: headerRowStep) {
        drawLabel("R\(row)", in: context, imageHeight: height, topX: 2, topY: CGFloat(row - 1) * cellHeight + 14, fontSize: 10)
    }

    let total = columns * rows
    let stepCol = total <= 5000 ? 1 : max(2, columns / 32)
    let stepRow = total <= 5000 ? 1 : max(2, rows / 18)
    let fontSize: CGFloat = cellWidth < 24 || cellHeight < 24 ? 6 : 7
    for row in stride(from: 1, through: rows, by: stepRow) {
        for col in stride(from: 1, through: columns, by: stepCol) {
            let cell = (row - 1) * columns + col
            drawLabel(
                "\(cell)",
                in: context,
                imageHeight: height,
                topX: CGFloat(col - 1) * cellWidth + 2,
                topY: CGFloat(row - 1) * cellHeight + 2,
                fontSize: fontSize
            )
        }
    }

    return context.makeImage()
}

private func drawLabel(_ text: String, in context: CGContext, imageHeight: Int, topX: CGFloat, topY: CGFloat, fontSize: CGFloat) {
    let attrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.systemFont(ofSize: fontSize, weight: .bold),
        .foregroundColor: NSColor.white,
    ]
    let attributed = NSAttributedString(string: text, attributes: attrs)
    let line = CTLineCreateWithAttributedString(attributed)
    let bounds = CTLineGetBoundsWithOptions(line, [])
    let x = topX
    let y = CGFloat(imageHeight) - topY - fontSize - 2
    context.setFillColor(CGColor(gray: 0, alpha: 0.48))
    context.fill(CGRect(x: x, y: y - 1, width: bounds.width + 4, height: fontSize + 4))
    context.textPosition = CGPoint(x: x + 2, y: y)
    CTLineDraw(line, context)
}
