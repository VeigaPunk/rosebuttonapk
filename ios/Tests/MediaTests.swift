import AVFoundation
import ImageIO
import RosebuttonKit
import UniformTypeIdentifiers
import XCTest
@testable import RosebuttonApp

/// What the app does with sound, pictures and videos, on files made here.
final class MediaTests: XCTestCase {
    private let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    override func setUpWithError() throws {
        continueAfterFailure = false
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(at: home) }

    private func path(_ name: String) -> String { home.appendingPathComponent(name).path }

    private func look(_ path: String) throws -> (mime: String?, ms: Int, tracks: [[String: Any]]) {
        let d = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(Media.look(path).utf8)) as? [String: Any])
        XCTAssertNil(d["problem"], "\(d)")
        return (d["mime"] as? String, d["durationMs"] as? Int ?? 0, d["tracks"] as? [[String: Any]] ?? [])
    }

    /// Two seconds of a tone.
    private func tone(_ name: String, rate: Int = 44100, channels: Int = 2) throws -> String {
        var samples = Data()
        for i in 0 ..< rate * 2 { let v = Int16(8000 * sin(Double(i) * 440 * 2 * .pi / Double(rate))); for _ in 0 ..< channels { withUnsafeBytes(of: v.littleEndian) { samples.append(contentsOf: $0) } } }
        var file = Data()
        func n(_ v: Int, _ bytes: Int) { for i in 0 ..< bytes { file.append(UInt8(v >> (8 * i) & 255)) } }
        file.append(Data("RIFF".utf8)); n(36 + samples.count, 4); file.append(Data("WAVEfmt ".utf8)); n(16, 4); n(1, 2); n(channels, 2); n(rate, 4); n(rate * channels * 2, 4); n(channels * 2, 2); n(16, 2)
        file.append(Data("data".utf8)); n(samples.count, 4); file.append(samples)
        try file.write(to: URL(fileURLWithPath: path(name)))
        return path(name)
    }

    /// Two seconds: red, then blue; `turned` as a phone held upright films it.
    private func film(_ name: String, turned: Bool = false) throws -> String {
        let url = URL(fileURLWithPath: path(name))
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 320, AVVideoHeightKey: 240])
        if turned { input.transform = CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: 240, ty: 0) }
        let frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: 320, kCVPixelBufferHeightKey as String: 240])
        writer.add(input)
        XCTAssertTrue(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        for i in 0 ..< 60 {
            var made: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, try XCTUnwrap(frames.pixelBufferPool), &made)
            let b = try XCTUnwrap(made)
            CVPixelBufferLockBaseAddress(b, [])
            let p = CVPixelBufferGetBaseAddress(b)!.assumingMemoryBound(to: UInt8.self), row = CVPixelBufferGetBytesPerRow(b)
            for y in 0 ..< 240 { for x in 0 ..< 320 { let at = y * row + x * 4; p[at] = i < 30 ? 0 : 255; p[at + 1] = 0; p[at + 2] = i < 30 ? 255 : 0; p[at + 3] = 255 } }
            CVPixelBufferUnlockBaseAddress(b, [])
            while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.005) }
            XCTAssertTrue(frames.append(b, withPresentationTime: CMTime(value: CMTimeValue(i), timescale: 30)))
        }
        input.markAsFinished()
        let done = expectation(description: "written")
        writer.finishWriting { done.fulfill() }
        wait(for: [done], timeout: 60)
        XCTAssertEqual(writer.status, .completed)
        return path(name)
    }

    /// A picture whose left half is red and right half blue.
    private func picture(_ name: String, orientation: Int = 1) throws -> String {
        let c = try XCTUnwrap(CGContext(data: nil, width: 200, height: 100, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        c.setFillColor(red: 1, green: 0, blue: 0, alpha: 1); c.fill(CGRect(x: 0, y: 0, width: 100, height: 100))
        c.setFillColor(red: 0, green: 0, blue: 1, alpha: 1); c.fill(CGRect(x: 100, y: 0, width: 100, height: 100))
        let out = try XCTUnwrap(CGImageDestinationCreateWithURL(URL(fileURLWithPath: path(name)) as CFURL, UTType.jpeg.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(out, c.makeImage()!, [kCGImagePropertyOrientation: orientation] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(out))
        return path(name)
    }

    private func colour(_ file: String, _ x: Int, _ y: Int) throws -> (Int, Int, Int) {
        let image = try XCTUnwrap(Pictures.read(file, -1))
        var pixel = [UInt8](repeating: 0, count: 4)
        let c = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        c.draw(image, in: CGRect(x: -x, y: y + 1 - image.height, width: image.width, height: image.height))
        return (Int(pixel[0]), Int(pixel[1]), Int(pixel[2]))
    }

    private func isRed(_ c: (Int, Int, Int)) -> Bool { c.0 > 180 && c.2 < 80 }
    private func isBlue(_ c: (Int, Int, Int)) -> Bool { c.2 > 180 && c.0 < 80 }
    private func isBlack(_ c: (Int, Int, Int)) -> Bool { c.0 < 30 && c.1 < 30 && c.2 < 30 }

    func testATone() throws {
        // The app keeps files without an ending.
        let seen = try look(tone("tone"))
        XCTAssertEqual(seen.mime, "audio/x-wav")
        XCTAssertEqual(seen.ms, 2000)
        XCTAssertEqual(seen.tracks.count, 1)
        XCTAssertEqual(seen.tracks[0]["mime"] as? String, "audio/raw")
        XCTAssertEqual(seen.tracks[0]["sample-rate"] as? Int, 44100)
        XCTAssertEqual(seen.tracks[0]["channel-count"] as? Int, 2)
        XCTAssertEqual(seen.tracks[0]["pcm-encoding"] as? Int, 2)
    }

    func testAToneAsAac() throws {
        for (rate, channels) in [(44100, 2), (48000, 1), (16000, 1)] {
            let from = try tone("tone\(rate)", rate: rate, channels: channels)
            XCTAssertNil(Media.encode(from, 0, 128_000, to: path("aac\(rate)")))
            let seen = try look(path("aac\(rate)"))
            XCTAssertEqual(seen.mime, "audio/mp4")
            XCTAssertEqual(seen.tracks[0]["mime"] as? String, "audio/mp4a-latm")
            XCTAssertEqual(seen.tracks[0]["channel-count"] as? Int, channels)
            XCTAssertEqual(Double(seen.ms), 2000, accuracy: 120)
        }
    }

    func testAFilmGetsASound() throws {
        let silent = try film("film")
        XCTAssertNil(Media.encode(try tone("tone"), 0, 128_000, to: path("sound")))
        XCTAssertNil(Media.copy([(silent, 0), (path("sound"), 0)], to: path("both")))
        let seen = try look(path("both"))
        XCTAssertEqual(seen.mime, "video/mp4")
        XCTAssertEqual(Set(seen.tracks.compactMap { $0["mime"] as? String }), ["video/avc", "audio/mp4a-latm"])
        let video = try XCTUnwrap(seen.tracks.first { $0["mime"] as? String == "video/avc" })
        XCTAssertEqual(video["width"] as? Int, 320)
        XCTAssertEqual(video["height"] as? Int, 240)
        XCTAssertEqual(video["frame-rate"] as? Double ?? 0, 30, accuracy: 0.5)
        XCTAssertNotNil(Media.copy([(silent, 3)], to: path("nothing")))
    }

    func testAFrameOfAFilm() throws {
        let made = try film("film", turned: true)
        XCTAssertEqual(try look(made).tracks[0]["rotation-degrees"] as? Int, 90)
        let size = try XCTUnwrap(PhoneSide().pictureSize(path: made, atMs: 0))
        XCTAssertEqual([size.width, size.height], [240, 320])
        for (at, name) in [(200, "early"), (1700, "late")] {
            XCTAssertTrue(PhoneSide().draw(drawing: Drawing(path: made, atMs: Int64(at), source: PhoneKt.box(left: 0, top: 0, right: 240, bottom: 320), target: PhoneKt.box(left: 0, top: 0, right: 120, bottom: 160), width: 120, height: 160, png: true, quality: 100, file: path(name))))
        }
        XCTAssertTrue(isRed(try colour(path("early"), 60, 80)))
        XCTAssertTrue(isBlue(try colour(path("late"), 60, 80)))
    }

    func testAPictureStandsUpright() throws {
        // Orientation 6: shown a quarter turn to the right, so what was left is on top.
        let from = try picture("turned", orientation: 6)
        let size = try XCTUnwrap(PhoneSide().pictureSize(path: from, atMs: -1))
        XCTAssertEqual([size.width, size.height], [100, 200])
        XCTAssertFalse(size.alpha)
        // Its lower half goes to the lower half of a wider picture.
        XCTAssertTrue(PhoneSide().draw(drawing: Drawing(path: from, atMs: -1, source: PhoneKt.box(left: 0, top: 100, right: 100, bottom: 200), target: PhoneKt.box(left: 50, top: 100, right: 150, bottom: 200), width: 200, height: 200, png: false, quality: 90, file: path("drawn"))))
        XCTAssertTrue(isRed(try colour(from, 50, 20)))
        XCTAssertTrue(isBlue(try colour(path("drawn"), 100, 150)))
        XCTAssertTrue(isBlack(try colour(path("drawn"), 100, 50)))
        XCTAssertTrue(isBlack(try colour(path("drawn"), 10, 150)))
    }

    func testWhatIsNoMedia() throws {
        try Data("not a film, only some words".utf8).write(to: URL(fileURLWithPath: path("words")))
        XCTAssertTrue(Media.look(path("words")).contains("problem"))
        XCTAssertTrue(Media.look(path("missing")).contains("problem"))
        XCTAssertNil(PhoneSide().pictureSize(path: path("words"), atMs: -1))
    }

    func testTheKeyStays() throws {
        let key = try XCTUnwrap(PhoneSide().masterKey())
        XCTAssertEqual(key.count, 64)
        XCTAssertEqual(PhoneSide().masterKey(), key)
    }
}
