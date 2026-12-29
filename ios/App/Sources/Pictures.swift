import AVFoundation
import ImageIO
import RosebuttonKit
import UniformTypeIdentifiers

/// Pictures and single frames of videos.
enum Pictures {
    /// Upright. With `atMs` below zero the file is a picture, else a video.
    static func read(_ path: String, _ atMs: Int64) -> CGImage? {
        if atMs >= 0 {
            guard let video = Media.Named(path) else { return nil }
            let frames = AVAssetImageGenerator(asset: video.asset)
            frames.appliesPreferredTrackTransform = true
            let near = CMTime(value: 100, timescale: 1000)
            frames.requestedTimeToleranceBefore = near
            frames.requestedTimeToleranceAfter = near
            let at = CMTime(value: atMs, timescale: 1000)
            if let exact = try? frames.copyCGImage(at: at, actualTime: nil) { return exact }
            frames.requestedTimeToleranceBefore = .positiveInfinity
            frames.requestedTimeToleranceAfter = .positiveInfinity
            return try? frames.copyCGImage(at: at, actualTime: nil)
        }
        guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let p = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = p[kCGImagePropertyPixelWidth] as? Int, let h = p[kCGImagePropertyPixelHeight] as? Int else { return nil }
        if (p[kCGImagePropertyOrientation] as? Int ?? 1) == 1 { return CGImageSourceCreateImageAtIndex(source, 0, nil) }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: max(w, h)] as CFDictionary)
    }

    static func hasAlpha(_ image: CGImage) -> Bool { ![.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo) }

    static func draw(_ d: Drawing) -> Bool {
        let width = Int(d.width), height = Int(d.height)
        let from = CGRect(x: Int(d.source.left), y: Int(d.source.top), width: Int(d.source.right - d.source.left), height: Int(d.source.bottom - d.source.top))
        guard let image = read(d.path, d.atMs), let part = image.cropping(to: from), let space = CGColorSpace(name: CGColorSpace.sRGB),
              let c = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
        c.setFillColor(red: 0, green: 0, blue: 0, alpha: 1)
        c.fill(CGRect(x: 0, y: 0, width: width, height: height))
        c.interpolationQuality = .high
        // Here the first row is the lowest one.
        c.draw(part, in: CGRect(x: Int(d.target.left), y: height - Int(d.target.bottom), width: Int(d.target.right - d.target.left), height: Int(d.target.bottom - d.target.top)))
        guard let made = c.makeImage(), let out = CGImageDestinationCreateWithURL(URL(fileURLWithPath: d.file) as CFURL, (d.png ? UTType.png : .jpeg).identifier as CFString, 1, nil) else { return false }
        CGImageDestinationAddImage(out, made, [kCGImageDestinationLossyCompressionQuality: Double(d.quality) / 100] as CFDictionary)
        return CGImageDestinationFinalize(out)
    }
}
