import AVFoundation

/// Sound and video files, with Android's names for what is in them.
enum Media {
    /// A file under a name that says what it is: AVFoundation goes by the ending.
    final class Named {
        let asset: AVURLAsset
        let mime: String
        private let link: URL?

        init?(_ path: String) {
            guard let file = FileHandle(forReadingAtPath: path), let head = try? file.read(upToCount: 16), head.count >= 12 else { return nil }
            func text(_ r: Range<Int>) -> String { String(decoding: head[r], as: UTF8.self) }
            let kind: (String, String)
            switch true {
            case text(4 ..< 8) == "ftyp": kind = text(8 ..< 12) == "qt  " ? ("video/quicktime", "mov") : text(8 ..< 12).hasPrefix("M4A") ? ("audio/mp4", "m4a") : ("video/mp4", "mp4")
            case text(0 ..< 4) == "RIFF" && text(8 ..< 12) == "WAVE": kind = ("audio/x-wav", "wav")
            case text(0 ..< 3) == "ID3" || head[0] == 0xFF && head[1] & 0xE6 == 0xE2: kind = ("audio/mpeg", "mp3")
            case head[0] == 0xFF && head[1] & 0xF6 == 0xF0: kind = ("audio/aac", "aac")
            case text(0 ..< 4) == "fLaC": kind = ("audio/flac", "flac")
            case text(0 ..< 4) == "OggS": kind = ("audio/ogg", "ogg")
            case head.prefix(4) == Data([0x1A, 0x45, 0xDF, 0xA3]): kind = ("video/webm", "webm")
            default: return nil
            }
            mime = kind.0
            var url = URL(fileURLWithPath: path)
            if url.pathExtension.lowercased() != kind.1 {
                let other = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + kind.1)
                do { try FileManager.default.createSymbolicLink(at: other, withDestinationURL: url) } catch { return nil }
                link = other
                url = other
            } else { link = nil }
            asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        }

        deinit { if let link { try? FileManager.default.removeItem(at: link) } }

        var tracks: [AVAssetTrack] { asset.tracks.filter { $0.mediaType == .video || $0.mediaType == .audio } }
    }

    static func look(_ path: String) -> String {
        guard let file = Named(path) else { return json(["problem": "not a sound or video file that iOS knows"]) }
        let tracks = file.tracks
        guard !tracks.isEmpty else { return json(["problem": "iOS finds no track in it"]) }
        func whole(_ t: CMTime, _ scale: Double) -> Int { t.isNumeric ? Int((t.seconds * scale).rounded()) : 0 }
        let video = tracks.contains { $0.mediaType == .video }
        return json([
            "mime": file.mime == "video/mp4" && !video ? "audio/mp4" : file.mime,
            "durationMs": whole(file.asset.duration, 1000),
            "tracks": tracks.map { t -> [String: Any] in
                let format = t.formatDescriptions.first.map { $0 as! CMFormatDescription }
                let code = format.map { CMFormatDescriptionGetMediaSubType($0) } ?? 0
                var d: [String: Any] = ["durationUs": whole(t.timeRange.duration, 1_000_000)]
                if t.mediaType == .video {
                    d["mime"] = videoMime(code)
                    d["width"] = Int(abs(t.naturalSize.width))
                    d["height"] = Int(abs(t.naturalSize.height))
                    let m = t.preferredTransform
                    d["rotation-degrees"] = (Int((atan2(m.b, m.a) * 180 / .pi).rounded()) + 360) % 360
                    if t.nominalFrameRate > 0 { d["frame-rate"] = Double(t.nominalFrameRate) }
                } else {
                    d["mime"] = audioMime(code)
                    if let format, let s = CMAudioFormatDescriptionGetStreamBasicDescription(format)?.pointee {
                        d["sample-rate"] = Int(s.mSampleRate)
                        d["channel-count"] = Int(s.mChannelsPerFrame)
                        if code == kAudioFormatLinearPCM {
                            // android.media.AudioFormat's numbers.
                            d["pcm-encoding"] = s.mFormatFlags & kAudioFormatFlagIsFloat != 0 ? 4 : [8: 3, 24: 21, 32: 22][s.mBitsPerChannel] ?? 2
                        }
                    }
                }
                return d
            },
        ])
    }

    private static func json(_ value: [String: Any]) -> String { String(decoding: (try? JSONSerialization.data(withJSONObject: value)) ?? Data(), as: UTF8.self) }

    private static func videoMime(_ code: FourCharCode) -> String {
        switch code {
        case kCMVideoCodecType_H264, fourcc("avc3"): return "video/avc"
        case kCMVideoCodecType_HEVC, fourcc("hev1"), kCMVideoCodecType_HEVCWithAlpha: return "video/hevc"
        case kCMVideoCodecType_VP9: return "video/x-vnd.on2.vp9"
        case fourcc("vp08"): return "video/x-vnd.on2.vp8"
        case kCMVideoCodecType_AV1: return "video/av01"
        case kCMVideoCodecType_MPEG4Video: return "video/mp4v-es"
        default: return "video/" + name(code)
        }
    }

    private static func audioMime(_ code: FourCharCode) -> String {
        switch code {
        case kAudioFormatLinearPCM: return "audio/raw"
        case kAudioFormatMPEGLayer3: return "audio/mpeg"
        case kAudioFormatAppleLossless: return "audio/alac"
        case kAudioFormatFLAC: return "audio/flac"
        case kAudioFormatOpus: return "audio/opus"
        case kAudioFormatAC3: return "audio/ac3"
        case kAudioFormatEnhancedAC3: return "audio/eac3"
        case fourcc("vorb"): return "audio/vorbis"
        // AAC in all its kinds.
        case _ where name(code).hasPrefix("aac"): return "audio/mp4a-latm"
        default: return "audio/" + name(code)
        }
    }

    private static func fourcc(_ s: String) -> FourCharCode { s.utf8.reduce(0) { $0 << 8 | FourCharCode($1) } }
    private static func name(_ code: FourCharCode) -> String { String(decoding: (0 ..< 4).map { UInt8(truncatingIfNeeded: code >> (24 - 8 * $0)) }, as: UTF8.self).trimmingCharacters(in: .whitespaces) }

    // MARK: Writing an MP4. What comes back says what went wrong.

    static func copy(_ sources: [(path: String, track: Int)], to path: String) -> String? {
        write(sources, to: path) { track in
            (nil, AVAssetWriterInput(mediaType: track.mediaType, outputSettings: nil, sourceFormatHint: track.formatDescriptions.first.map { $0 as! CMFormatDescription }))
        }
    }

    static func encode(_ path: String, _ track: Int, _ bitrate: Int, to out: String) -> String? {
        write([(path, track)], to: out) { track in
            let s = track.formatDescriptions.first.flatMap { CMAudioFormatDescriptionGetStreamBasicDescription($0 as! CMFormatDescription)?.pointee }
            let rate = s.map { $0.mSampleRate > 0 ? $0.mSampleRate : 48000 } ?? 48000, channels = min(Int(s?.mChannelsPerFrame ?? 2), 2)
            let plain: [String: Any] = [AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
                                        AVNumberOfChannelsKey: channels, AVSampleRateKey: rate]
            // Low rates can't carry a high bitrate; the encoder refuses then.
            let most = rate >= 44100 ? bitrate : min(bitrate, rate >= 24000 ? 64000 * channels : 32000 * channels)
            return (plain, AVAssetWriterInput(mediaType: .audio, outputSettings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVNumberOfChannelsKey: channels, AVSampleRateKey: rate, AVEncoderBitRateKey: most]))
        }
    }

    private static func write(_ sources: [(path: String, track: Int)], to path: String, _ make: (AVAssetTrack) -> ([String: Any]?, AVAssetWriterInput)) -> String? {
        let out = URL(fileURLWithPath: path)
        try? FileManager.default.removeItem(at: out)
        var files: [Named] = [], lines: [(AVAssetReader, AVAssetReaderTrackOutput, AVAssetWriterInput)] = []
        do {
            let writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
            for (path, at) in sources {
                guard let file = Named(path), file.tracks.indices.contains(at) else { return "a track cannot be read" }
                files.append(file)
                let track = file.tracks[at]
                let (plain, input) = make(track)
                input.expectsMediaDataInRealTime = false
                input.transform = track.preferredTransform
                let reader = try AVAssetReader(asset: file.asset)
                let output = AVAssetReaderTrackOutput(track: track, outputSettings: plain)
                output.alwaysCopiesSampleData = false
                guard reader.canAdd(output), writer.canAdd(input) else { return "an MP4 cannot hold this track" }
                reader.add(output)
                writer.add(input)
                lines.append((reader, output, input))
            }
            guard writer.startWriting() else { return writer.error?.localizedDescription ?? "the file cannot be written" }
            writer.startSession(atSourceTime: .zero)
            let all = DispatchGroup()
            for (i, line) in lines.enumerated() {
                let (reader, output, input) = line
                guard reader.startReading() else { writer.cancelWriting(); return reader.error?.localizedDescription ?? "a track cannot be read" }
                all.enter()
                var ended = false
                input.requestMediaDataWhenReady(on: DispatchQueue(label: "dev.rosebutton.track\(i)")) {
                    while !ended, input.isReadyForMoreMediaData {
                        if let part = output.copyNextSampleBuffer(), input.append(part) { continue }
                        ended = true
                        input.markAsFinished()
                        all.leave()
                    }
                }
            }
            all.wait()
            if let bad = lines.first(where: { $0.0.status == .failed })?.0 { writer.cancelWriting(); return bad.error?.localizedDescription ?? "a track cannot be read" }
            let done = DispatchSemaphore(value: 0)
            writer.finishWriting { done.signal() }
            done.wait()
            if writer.status == .completed { return nil }
            try? FileManager.default.removeItem(at: out)
            return writer.error?.localizedDescription ?? "the file cannot be written"
        } catch { return error.localizedDescription }
    }
}
