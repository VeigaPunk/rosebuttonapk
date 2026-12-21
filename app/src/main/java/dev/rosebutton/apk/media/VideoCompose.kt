package dev.rosebutton.apk.media

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.max
import kotlin.math.min

/**
 * Android video/audio compose using framework media APIs only (`MediaExtractor`,
 * `MediaMuxer`, `MediaCodec`, `MediaMetadataRetriever`).
 *
 * Device capabilities are deliberately narrow: track-copy remux, Pornhub cover frame
 * extraction and PCM->AAC mux. Rescale/transcode, FLAC/WAV muxers and loudness normalization
 * are reported honestly as `needs_host_render`; pure policy helpers are JVM-testable and every
 * Android call is guarded so unit tests run with `isReturnDefaultValues=true`.
 */
object VideoCompose {
    const val AAC_BITRATE = 192_000
    private const val DEFAULT_SAMPLE_RATE = 48_000
    private const val MAX_SAMPLE_BYTES = 64L * 1024L * 1024L
    private const val PCM_16BIT = 2
    private const val PCM_8BIT = 3
    private const val PCM_FLOAT = 4
    private const val PCM_24BIT_PACKED = 21
    private const val PCM_32BIT = 22

    private val VIDEO_CODEC_BY_MIME = mapOf(
        "video/avc" to "h264",
        "video/hevc" to "hevc",
        "video/x-vnd.on2.vp8" to "vp8",
        "video/x-vnd.on2.vp9" to "vp9",
        "video/mp4v-es" to "mpeg4",
        "video/mpeg2" to "mpeg2video",
    )
    private val AUDIO_CODEC_BY_MIME = mapOf(
        "audio/mp4a-latm" to "aac",
        "audio/opus" to "opus",
        "audio/ac3" to "ac3",
        "audio/flac" to "flac",
        "audio/mpeg" to "mp3",
        "audio/ogg" to "vorbis",
        "audio/raw" to "pcm_s16le",
    )
    private val EXT_CONTAINERS = mapOf(
        "mp4" to "mp4",
        "m4v" to "mp4",
        "mov" to "mov",
        "webm" to "webm",
        "mkv" to "mkv",
        "wav" to "wav",
        "flac" to "flac",
        "mp3" to "mp3",
        "ogg" to "ogg",
        "3gp" to "3gp",
        "ts" to "ts",
        "mpegts" to "ts",
        "avi" to "avi",
        "wmv" to "wmv",
        "mpg" to "mpeg",
        "mpeg" to "mpeg",
    )
    private val MIME_CONTAINERS = mapOf(
        "video/mp4" to "mp4",
        "video/quicktime" to "mov",
        "video/webm" to "webm",
        "video/x-matroska" to "mkv",
        "video/3gpp" to "3gp",
        "video/mp2t" to "ts",
        "video/x-msvideo" to "avi",
        "video/x-ms-wmv" to "wmv",
        "video/mpeg" to "mpeg",
        "audio/mp4" to "mp4",
        "audio/wav" to "wav",
        "audio/x-wav" to "wav",
        "audio/flac" to "flac",
        "audio/mpeg" to "mp3",
        "audio/ogg" to "ogg",
    )

    // ------------------------------------------------------------ pure helpers

    fun mapVideoCodec(mime: String?): String? {
        val key = mime?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        return VIDEO_CODEC_BY_MIME[key] ?: key
    }

    fun mapAudioCodec(mime: String?, pcmEncoding: Int? = null): String? {
        val key = mime?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        if (key == "audio/raw" || key == "audio/wav" || key == "audio/x-wav") {
            return when (pcmEncoding) {
                PCM_24BIT_PACKED -> "pcm_s24le"
                PCM_32BIT -> "pcm_s32le"
                PCM_FLOAT -> "pcm_f32le"
                PCM_8BIT -> "pcm_u8"
                else -> "pcm_s16le"
            }
        }
        return AUDIO_CODEC_BY_MIME[key] ?: key
    }

    fun containerFromMimeAndName(mime: String?, fileName: String?): String? {
        val ext = fileName?.substringAfterLast('.', "")?.trim()?.lowercase()
        if (!ext.isNullOrEmpty() && EXT_CONTAINERS.containsKey(ext)) return EXT_CONTAINERS[ext]
        val key = mime?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        return MIME_CONTAINERS[key] ?: MediaPolicy.normalizeContainer(key)
    }

    fun pcmBytesPerSample(pcmEncoding: Int?): Int = when (pcmEncoding) {
        PCM_8BIT -> 1
        PCM_24BIT_PACKED -> 3
        PCM_32BIT, PCM_FLOAT -> 4
        else -> 2
    }

    fun bitDepthForPcm(pcmEncoding: Int?, codec: String? = null): Int? = when {
        pcmEncoding == PCM_24BIT_PACKED -> 24
        pcmEncoding == PCM_32BIT || pcmEncoding == PCM_FLOAT -> 32
        pcmEncoding == PCM_8BIT -> 8
        pcmEncoding == PCM_16BIT -> 16
        codec != null && codec.contains("24") -> 24
        codec != null && codec.contains("32") -> 32
        else -> null
    }

    /** Convert signed 24-bit little-endian PCM to signed 16-bit LE by keeping the high 16 bits. */
    fun pcm24To16(input: ByteArray, length: Int = input.size): ByteArray {
        val frames = length / 3
        val out = ByteArray(frames * 2)
        for (i in 0 until frames) {
            val src = i * 3
            out[i * 2] = input[src + 1]
            out[i * 2 + 1] = input[src + 2]
        }
        return out
    }

    /** Convert signed 32-bit little-endian PCM to signed 16-bit LE by keeping the high 16 bits. */
    fun pcm32To16(input: ByteArray, length: Int = input.size): ByteArray {
        val frames = length / 4
        val out = ByteArray(frames * 2)
        for (i in 0 until frames) {
            val src = i * 4
            out[i * 2] = input[src + 2]
            out[i * 2 + 1] = input[src + 3]
        }
        return out
    }

    /** Convert IEEE float little-endian PCM to signed 16-bit LE, clamping to [-1, 1]. */
    fun pcmFloatTo16(input: ByteArray, length: Int = input.size): ByteArray {
        val frames = length / 4
        val out = ByteArray(frames * 2)
        val buffer = ByteBuffer.wrap(input, 0, length).order(ByteOrder.LITTLE_ENDIAN)
        for (i in 0 until frames) {
            val f = buffer.getFloat(i * 4).coerceIn(-1f, 1f)
            val s = (f * 32768f).toInt().coerceIn(-32768, 32767)
            out[i * 2] = (s and 0xff).toByte()
            out[i * 2 + 1] = ((s shr 8) and 0xff).toByte()
        }
        return out
    }

    /** Convert unsigned 8-bit PCM to signed 16-bit LE. */
    fun pcm8To16(input: ByteArray, length: Int = input.size): ByteArray {
        val out = ByteArray(length * 2)
        for (i in 0 until length) {
            val v = ((input[i].toInt() and 0xff) - 128) shl 8
            out[i * 2] = (v and 0xff).toByte()
            out[i * 2 + 1] = ((v shr 8) and 0xff).toByte()
        }
        return out
    }

    fun convertPcmTo16(input: ByteArray, length: Int, pcmEncoding: Int?): ByteArray = when (pcmEncoding) {
        PCM_24BIT_PACKED -> pcm24To16(input, length)
        PCM_32BIT -> pcm32To16(input, length)
        PCM_FLOAT -> pcmFloatTo16(input, length)
        PCM_8BIT -> pcm8To16(input, length)
        else -> input.copyOf(min(length, input.size))
    }

    /**
     * Pure compose decision for a role. Returns `{ok, platform, role, action, needs_host_render,
     * reasons, target}` where action is `remux`, `mux_audio`, `needs_host_render` or
     * `image_normalize`. No Android API is touched.
     */
    fun plan(
        probe: Map<String, Any?>,
        platformMap: Map<String, Any?>,
        role: String,
        options: Map<String, Any?>? = null,
    ): LinkedHashMap<String, Any?> {
        val r = role.trim().lowercase()
        val pid = (str(platformMap["id"]) ?: "").trim().lowercase()
        if (r == MediaPolicy.ROLE_COVER || r == MediaPolicy.ROLE_MUSIC_COVER) {
            val coverTarget = MediaPolicy.targetFor(platformMap, r)
                ?: return fail("E_ARGUMENT", "no $r target for platform ${pid.ifEmpty { "unknown" }}")
            return decision(
                pid, r, "image_normalize", false,
                listOf("cover targets are normalized by ImageNormalize"),
                coverTarget.toMap(),
            )
        }
        val target = MediaPolicy.targetFor(platformMap, r)
            ?: return fail("E_ARGUMENT", "no $r target for platform ${pid.ifEmpty { "unknown" }}")
        val reasons = ArrayList<String>()
        if (options?.get("loudnorm") == true || options?.get("normalize") == true) {
            reasons.add("loudnorm is host-render only")
            return decision(pid, r, "needs_host_render", true, reasons, target.toMap())
        }
        val music = asMap(platformMap["music"])
        val musicRole = str(music?.get("role"))?.lowercase()
        if (r == MediaPolicy.ROLE_AUDIO || musicRole == "distributor") {
            reasons.add("audio deliverable (FLAC/WAV muxer and loudnorm) is host-render only")
            return decision(pid, r, "needs_host_render", true, reasons, target.toMap())
        }

        val video = probeVideo(probe)
        val audio = probeAudio(probe)
        if (r == MediaPolicy.ROLE_MUSIC_WRAP) {
            if (audio == null) return fail("E_ARGUMENT", "music wrap requires an audio stream")
            if (video == null) {
                reasons.add("still-cover wrap video encoding is host-render only")
                return decision(pid, r, "needs_host_render", true, reasons, target.toMap())
            }
        } else if (r == MediaPolicy.ROLE_CLIP && video == null) {
            return fail("E_NO_VIDEO", "input has no video stream")
        }

        var needsHost = false
        val vCodec = MediaPolicy.normalizeCodec(str(video?.get("codec")))
        val vw = intVal(video?.get("width"))
        val vh = intVal(video?.get("height"))
        val rotation = intVal(video?.get("rotation"))
        val dispW = if (rotation == 90 || rotation == 270) vh else vw
        val dispH = if (rotation == 90 || rotation == 270) vw else vh
        if (dispW == null || dispH == null) {
            needsHost = true
            reasons.add("video dimensions unavailable; cannot prove exact target without host probe")
        } else if (target.width != null && target.height != null &&
            (dispW != target.width || dispH != target.height)
        ) {
            needsHost = true
            reasons.add("video rescale ${dispW}x${dispH} -> ${target.width}x${target.height} requires host render")
        }
        if (vCodec == null) {
            needsHost = true
            reasons.add("video codec unavailable; cannot prove track-copy acceptance")
        } else {
            val acceptedV = target.videoCodecs.mapNotNull { MediaPolicy.normalizeCodec(it) }.toSet()
            if (acceptedV.isNotEmpty() && vCodec !in acceptedV) {
                needsHost = true
                reasons.add("video codec $vCodec not accepted by $pid; transcode requires host render")
            }
            val pix = str(video?.get("pix_fmt"))
            if (vCodec == "h264" && pix != null && pix != "yuv420p") {
                needsHost = true
                reasons.add("h264 pix_fmt $pix requires transcode")
            }
        }

        val delivery = asMap(platformMap["delivery"])
        val platformContainers = stringList(
            platformMap["accepted_containers"] ?: delivery?.get("accepted_containers"),
        ).ifEmpty { target.acceptedContainers }
        val acceptedContainers = platformContainers
            .mapNotNull { MediaPolicy.normalizeContainer(it) }
            .toSet()
        val probeContainer = MediaPolicy.normalizeContainer(
            str(probe["container"]) ?: str(asMap(probe["format"])?.get("container")),
        )
        if (acceptedContainers.isNotEmpty() && "mp4" !in acceptedContainers && "mov" !in acceptedContainers) {
            needsHost = true
            reasons.add("platform accepts no device-muxable container ${acceptedContainers.sorted()}; host render required")
        } else if (probeContainer != null && acceptedContainers.isNotEmpty() && probeContainer !in acceptedContainers) {
            reasons.add("container $probeContainer -> mp4 (track copy)")
        }

        var audioMode = "none"
        if (audio != null) {
            val aCodec = MediaPolicy.normalizeCodec(str(audio["codec"]))
            val acceptedA = target.audioCodecs.mapNotNull { MediaPolicy.normalizeCodec(it) }.toSet()
            val isPcm = aCodec != null && aCodec.startsWith("pcm")
            when {
                aCodec == null -> {
                    needsHost = true
                    reasons.add("audio codec unavailable; cannot prove track-copy acceptance")
                }
                isPcm && (acceptedA.isEmpty() || "aac" in acceptedA) -> {
                    audioMode = "aac"
                    reasons.add("audio $aCodec -> aac (PCM->AAC on device)")
                }
                acceptedA.isNotEmpty() && aCodec !in acceptedA -> {
                    needsHost = true
                    reasons.add("audio codec $aCodec not accepted by $pid; transcode requires host render")
                }
                else -> audioMode = "copy"
            }
            if (r == MediaPolicy.ROLE_MUSIC_WRAP && target.sampleRate != null) {
                val sr = intVal(audio["sample_rate"])
                if (sr == null) {
                    needsHost = true
                    reasons.add("audio sample rate unavailable; cannot prove ${target.sampleRate} Hz target")
                } else if (sr != target.sampleRate) {
                    needsHost = true
                    reasons.add("audio sample rate $sr != target ${target.sampleRate}; resampling requires host render")
                }
            }
        }

        val duration = doubleVal(probe["duration"] ?: asMap(probe["format"])?.get("duration"))
        val bytes = longVal(probe["bytes"] ?: probe["size"] ?: asMap(probe["format"])?.get("size"))
        val maxDuration = target.maxDurationSeconds
            ?: doubleVal(platformMap["max_duration_seconds"] ?: delivery?.get("max_duration_seconds"))
        if (maxDuration != null) {
            if (duration == null) {
                needsHost = true
                reasons.add("duration unavailable; cannot verify max_duration_seconds $maxDuration")
            } else if (duration > maxDuration) {
                needsHost = true
                reasons.add("duration ${duration}s exceeds max ${maxDuration}s; trim/transcode requires host render")
            }
        }
        val maxBytes = target.maxBytes ?: longVal(platformMap["max_bytes"] ?: delivery?.get("max_bytes"))
        if (maxBytes != null && bytes != null && bytes > maxBytes) {
            needsHost = true
            reasons.add("size $bytes bytes exceeds max_bytes $maxBytes; re-encode requires host render")
        }

        val action = when {
            needsHost -> "needs_host_render"
            audioMode == "aac" -> "mux_audio"
            else -> "remux"
        }
        val outTarget = LinkedHashMap<String, Any?>()
        outTarget["width"] = target.width
        outTarget["height"] = target.height
        outTarget["container"] = "mp4"
        outTarget["video_codec"] = vCodec
        outTarget["audio_mode"] = audioMode
        outTarget["source_container"] = probeContainer
        return decision(pid, r, action, needsHost, reasons, outTarget)
    }

    private fun decision(
        platform: String,
        role: String,
        action: String,
        needsHost: Boolean,
        reasons: List<String>,
        target: Map<String, Any?>,
    ): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["ok"] = true
        out["platform"] = platform
        out["role"] = role
        out["action"] = action
        out["needs_host_render"] = needsHost
        out["reasons"] = reasons
        out["target"] = target
        return out
    }

    // -------------------------------------------------------- Android runtime

    /** Probe a media file into a JSON-friendly map (flat fields + `video`/`audio` + `streams`). */
    fun probe(file: File): LinkedHashMap<String, Any?> {
        if (!file.isFile) return fail("E_NOT_FOUND", "media file not found: ${file.path}")
        var extractor: MediaExtractor? = null
        var retriever: MediaMetadataRetriever? = null
        try {
            val ex = MediaExtractor()
            extractor = ex
            ex.setDataSource(file.absolutePath)
            var videoMap: LinkedHashMap<String, Any?>? = null
            var audioMap: LinkedHashMap<String, Any?>? = null
            var trackMime: String? = null
            var trackDurationUs = 0L
            val streams = ArrayList<LinkedHashMap<String, Any?>>()
            for (i in 0 until ex.trackCount) {
                val format = ex.getTrackFormat(i)
                val mime = try {
                    format.getString(MediaFormat.KEY_MIME)
                } catch (_: Throwable) {
                    null
                } ?: continue
                if (trackMime == null) trackMime = mime
                if (mime.startsWith("video/") && videoMap == null) {
                    val rotation = intFormat(format, MediaFormat.KEY_ROTATION) ?: 0
                    val width = intFormat(format, MediaFormat.KEY_WIDTH)
                    val height = intFormat(format, MediaFormat.KEY_HEIGHT)
                    val durationUs = longFormat(format, MediaFormat.KEY_DURATION)
                    if (durationUs != null && durationUs > trackDurationUs) trackDurationUs = durationUs
                    val codec = mapVideoCodec(mime)
                    videoMap = LinkedHashMap<String, Any?>().apply {
                        put("present", true)
                        put("codec", codec)
                        put("mime", mime)
                        put("width", width)
                        put("height", height)
                        put("rotation", rotation)
                        put("frame_rate", frameRateOf(format))
                    }
                    streams.add(LinkedHashMap<String, Any?>().apply {
                        put("codec_type", "video")
                        put("codec_name", codec)
                        put("width", width)
                        put("height", height)
                        if (rotation != 0) put("rotation", rotation)
                    })
                } else if (mime.startsWith("audio/") && audioMap == null) {
                    val sampleRate = intFormat(format, MediaFormat.KEY_SAMPLE_RATE)
                    val channels = intFormat(format, MediaFormat.KEY_CHANNEL_COUNT)
                    val pcmEncoding = intFormat(format, MediaFormat.KEY_PCM_ENCODING)
                    val codec = mapAudioCodec(mime, pcmEncoding)
                    val durationUs = longFormat(format, MediaFormat.KEY_DURATION)
                    if (durationUs != null && durationUs > trackDurationUs) trackDurationUs = durationUs
                    audioMap = LinkedHashMap<String, Any?>().apply {
                        put("present", true)
                        put("codec", codec)
                        put("mime", mime)
                        put("sample_rate", sampleRate)
                        put("channels", channels)
                        put("pcm_encoding", pcmEncoding)
                        put("bit_depth", bitDepthForPcm(pcmEncoding, codec))
                    }
                    streams.add(LinkedHashMap<String, Any?>().apply {
                        put("codec_type", "audio")
                        put("codec_name", codec)
                        put("sample_rate", sampleRate)
                        put("channels", channels)
                    })
                }
            }
            var retrieverMime: String? = null
            var retrieverDurationMs: Long? = null
            try {
                val ret = MediaMetadataRetriever()
                retriever = ret
                ret.setDataSource(file.absolutePath)
                retrieverMime = ret.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE)
                retrieverDurationMs = ret.extractMetadata(
                    MediaMetadataRetriever.METADATA_KEY_DURATION,
                )?.toLongOrNull()
            } catch (_: Throwable) {
            }
            val container = containerFromMimeAndName(retrieverMime ?: trackMime, file.name)
            val duration = when {
                trackDurationUs > 0L -> trackDurationUs / 1_000_000.0
                retrieverDurationMs != null && retrieverDurationMs > 0L -> retrieverDurationMs / 1000.0
                else -> null
            }
            val size = file.length()
            val out = LinkedHashMap<String, Any?>()
            out["ok"] = true
            out["file"] = file.name
            out["container"] = container
            out["duration"] = duration
            out["bytes"] = size
            out["size"] = size
            out["has_video"] = videoMap != null
            out["has_audio"] = audioMap != null
            out["video"] = videoMap
            out["audio"] = audioMap
            if (videoMap != null) {
                out["video_codec"] = videoMap["codec"]
                out["width"] = videoMap["width"]
                out["height"] = videoMap["height"]
            }
            if (audioMap != null) {
                out["audio_codec"] = audioMap["codec"]
                out["sample_rate"] = audioMap["sample_rate"]
                out["channels"] = audioMap["channels"]
            }
            out["streams"] = streams
            return out
        } catch (t: Throwable) {
            return fail("E_PROBE", "media probe failed for ${file.name}: ${t.message ?: t.javaClass.simpleName}")
        } finally {
            try {
                retriever?.release()
            } catch (_: Throwable) {
            }
            try {
                extractor?.release()
            } catch (_: Throwable) {
            }
        }
    }

    /**
     * Extract a frame at [atMs] (Pornhub cover from clip), normalize to exact [width]x[height]
     * and encode [out] (JPEG/PNG by extension).
     */
    fun extractFrame(
        video: File,
        atMs: Long,
        out: File,
        width: Int,
        height: Int,
        fit: String = "cover",
        maxBytes: Long? = null,
    ): LinkedHashMap<String, Any?> {
        if (!video.isFile) return fail("E_NOT_FOUND", "video not found: ${video.path}")
        if (atMs < 0L) return fail("E_ARGUMENT", "atMs must be nonnegative")
        if (width <= 0 || height <= 0) return fail("E_ARGUMENT", "target dimensions must be positive")
        var retriever: MediaMetadataRetriever? = null
        var frame: android.graphics.Bitmap? = null
        try {
            val ret = MediaMetadataRetriever()
            retriever = ret
            ret.setDataSource(video.absolutePath)
            frame = ret.getFrameAtTime(atMs * 1000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                ?: ret.getFrameAtTime(atMs * 1000L, MediaMetadataRetriever.OPTION_CLOSEST)
            if (frame == null) return fail("E_DECODE", "no frame at ${atMs}ms in ${video.name}")
            val ext = out.extension.lowercase()
            val formats = when (ext) {
                "png" -> listOf("png")
                "jpg", "jpeg" -> listOf("jpg")
                else -> emptyList()
            }
            val result = ImageNormalize.renderAndEncode(
                source = frame,
                output = out,
                targetWidth = width,
                targetHeight = height,
                fit = fit,
                allowUpscale = true,
                targetFormats = formats,
                maxBytes = maxBytes,
            )
            if (result["ok"] == true) {
                result["at_ms"] = atMs
                result["video"] = video.name
            }
            return result
        } catch (e: OutOfMemoryError) {
            return fail("E_OOM", "OOM extracting frame: ${e.message ?: "out of memory"}")
        } catch (t: Throwable) {
            return fail("E_DECODE", "frame extraction failed: ${t.message ?: t.javaClass.simpleName}")
        } finally {
            try {
                frame?.recycle()
            } catch (_: Throwable) {
            }
            try {
                retriever?.release()
            } catch (_: Throwable) {
            }
        }
    }

    /** Track-copy remux (first video + first audio track) into an MP4 container. */
    fun remux(input: File, out: File): LinkedHashMap<String, Any?> {
        if (!input.isFile) return fail("E_NOT_FOUND", "input not found: ${input.path}")
        val argError = validateOutput(input, out)
        if (argError != null) return argError
        var probe: MediaExtractor? = null
        val opened = ArrayList<MediaExtractor>()
        try {
            probe = MediaExtractor()
            probe.setDataSource(input.absolutePath)
            var videoTrack = -1
            var audioTrack = -1
            for (i in 0 until probe.trackCount) {
                val mime = try {
                    probe.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
                } catch (_: Throwable) {
                    null
                } ?: continue
                if (mime.startsWith("video/") && videoTrack < 0) videoTrack = i
                else if (mime.startsWith("audio/") && audioTrack < 0) audioTrack = i
            }
            try {
                probe.release()
            } catch (_: Throwable) {
            }
            probe = null
            if (videoTrack < 0 && audioTrack < 0) {
                return fail("E_ARGUMENT", "no video or audio tracks in ${input.name}")
            }
            val sources = ArrayList<TrackSource>()
            // One MediaExtractor per copied track: a shared extractor would advance one cursor
            // and write every sample to the first muxer track.
            if (videoTrack >= 0) {
                val vEx = MediaExtractor()
                opened.add(vEx)
                vEx.setDataSource(input.absolutePath)
                sources.add(TrackSource(vEx, videoTrack))
            }
            if (audioTrack >= 0) {
                val aEx = MediaExtractor()
                opened.add(aEx)
                aEx.setDataSource(input.absolutePath)
                sources.add(TrackSource(aEx, audioTrack))
            }
            val copied = copyTracks(sources, out)
            if (copied["ok"] != true) return copied
            val result = LinkedHashMap<String, Any?>()
            result["ok"] = true
            result["action"] = "remux"
            result["container"] = "mp4"
            result["path"] = out.name
            result["bytes"] = out.length()
            val tracks = ArrayList<String>()
            if (videoTrack >= 0) tracks.add("video")
            if (audioTrack >= 0) tracks.add("audio")
            result["tracks"] = tracks
            return result
        } catch (t: Throwable) {
            deleteQuietly(out)
            return fail("E_MUX", "remux failed: ${t.message ?: t.javaClass.simpleName}")
        } finally {
            for (ex in opened) {
                try {
                    ex.release()
                } catch (_: Throwable) {
                }
            }
            try {
                probe?.release()
            } catch (_: Throwable) {
            }
        }
    }

    /**
     * Copy the first video track from [videoIn] and mux audio from [audioIn]: AAC tracks are
     * copied, PCM (WAV/raw) is encoded to AAC via MediaCodec. Other audio codecs return
     * `NEEDS_HOST_RENDER` honestly (no FLAC/WAV muxer or general transcoder on device).
     */
    fun muxAudio(videoIn: File, audioIn: File, out: File): LinkedHashMap<String, Any?> {
        if (!videoIn.isFile) return fail("E_NOT_FOUND", "video input not found: ${videoIn.path}")
        if (!audioIn.isFile) return fail("E_NOT_FOUND", "audio input not found: ${audioIn.path}")
        val argError = validateOutput(videoIn, out)
        if (argError != null) return argError
        var videoEx: MediaExtractor? = null
        var audioEx: MediaExtractor? = null
        var encodedEx: MediaExtractor? = null
        var temp: File? = null
        try {
            val vEx = MediaExtractor()
            videoEx = vEx
            vEx.setDataSource(videoIn.absolutePath)
            var vTrack = -1
            for (i in 0 until vEx.trackCount) {
                val mime = try {
                    vEx.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
                } catch (_: Throwable) {
                    null
                }
                if (mime != null && mime.startsWith("video/")) {
                    vTrack = i
                    break
                }
            }
            if (vTrack < 0) return fail("E_NO_VIDEO", "no video track in ${videoIn.name}")
            val aEx = MediaExtractor()
            audioEx = aEx
            aEx.setDataSource(audioIn.absolutePath)
            var aTrack = -1
            var aMime: String? = null
            for (i in 0 until aEx.trackCount) {
                val mime = try {
                    aEx.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
                } catch (_: Throwable) {
                    null
                }
                if (mime != null && mime.startsWith("audio/")) {
                    aTrack = i
                    aMime = mime
                    break
                }
            }
            if (aTrack < 0) return fail("E_NO_AUDIO", "no audio track in ${audioIn.name}")

            val outDir = out.absoluteFile.parentFile ?: File(".")
            if (!outDir.exists() && !outDir.mkdirs()) {
                return fail("E_MUX", "cannot create output directory ${outDir.path}")
            }
            var audioSourceEx: MediaExtractor = aEx
            var audioSourceTrack = aTrack
            var audioMode: String
            if (aMime == MediaFormat.MIMETYPE_AUDIO_AAC || aMime == "audio/mp4a-latm") {
                audioMode = "copy"
            } else if (aMime == MediaFormat.MIMETYPE_AUDIO_RAW || aMime == "audio/raw" ||
                aMime == "audio/wav" || aMime == "audio/x-wav"
            ) {
                val tempFile = File.createTempFile(".${out.name}.", ".m4a", outDir)
                temp = tempFile
                val encoded = encodePcmToAacMp4(aEx, aTrack, tempFile)
                if (encoded["ok"] != true) return encoded
                val eEx = MediaExtractor()
                encodedEx = eEx
                eEx.setDataSource(tempFile.absolutePath)
                var encTrack = -1
                for (i in 0 until eEx.trackCount) {
                    val mime = try {
                        eEx.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
                    } catch (_: Throwable) {
                        null
                    }
                    if (mime != null && mime.startsWith("audio/")) {
                        encTrack = i
                        break
                    }
                }
                if (encTrack < 0) return fail("E_MUX", "encoded AAC track missing")
                audioSourceEx = eEx
                audioSourceTrack = encTrack
                audioMode = "aac"
            } else {
                return fail(
                    "NEEDS_HOST_RENDER",
                    "audio codec $aMime requires host render (device supports AAC copy or PCM->AAC only)",
                    needsHostRender = true,
                )
            }

            val sources = ArrayList<TrackSource>()
            sources.add(TrackSource(vEx, vTrack))
            sources.add(TrackSource(audioSourceEx, audioSourceTrack))
            val copied = copyTracks(sources, out)
            if (copied["ok"] != true) return copied
            val result = LinkedHashMap<String, Any?>()
            result["ok"] = true
            result["action"] = "mux_audio"
            result["container"] = "mp4"
            result["path"] = out.name
            result["bytes"] = out.length()
            result["tracks"] = listOf("video", "aac")
            result["audio_mode"] = audioMode
            return result
        } catch (t: Throwable) {
            deleteQuietly(out)
            return fail("E_MUX", "muxAudio failed: ${t.message ?: t.javaClass.simpleName}")
        } finally {
            try {
                encodedEx?.release()
            } catch (_: Throwable) {
            }
            try {
                videoEx?.release()
            } catch (_: Throwable) {
            }
            try {
                audioEx?.release()
            } catch (_: Throwable) {
            }
            if (temp != null && temp.exists()) temp.delete()
        }
    }

    // ------------------------------------------------------- internal helpers

    private data class TrackSource(val extractor: MediaExtractor, val trackIndex: Int)

    private fun copyTracks(sources: List<TrackSource>, out: File): LinkedHashMap<String, Any?> {
        val extractorIds = sources.map { System.identityHashCode(it.extractor) }.toSet()
        if (extractorIds.size != sources.size) {
            return fail("E_MUX", "internal error: TrackSource entries must not share a MediaExtractor")
        }
        val muxer = MediaMuxer(out.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var started = false
        try {
            val muxTracks = ArrayList<Int>()
            var maxInput = 64 * 1024
            for (src in sources) {
                val fmt = src.extractor.getTrackFormat(src.trackIndex)
                val maxSize = intFormat(fmt, MediaFormat.KEY_MAX_INPUT_SIZE) ?: 0
                if (maxSize > maxInput) maxInput = maxSize
                muxTracks.add(muxer.addTrack(fmt))
                src.extractor.selectTrack(src.trackIndex)
            }
            muxer.start()
            started = true
            val info = MediaCodec.BufferInfo()
            var buffer = ByteBuffer.allocateDirect(maxInput)
            val done = BooleanArray(sources.size)
            while (done.any { !it }) {
                var best = -1
                var bestTime = Long.MAX_VALUE
                for (i in sources.indices) {
                    if (done[i]) continue
                    val ex = sources[i].extractor
                    if (ex.sampleTrackIndex < 0) {
                        done[i] = true
                        continue
                    }
                    val t = ex.sampleTime
                    if (best < 0 || t < bestTime) {
                        best = i
                        bestTime = t
                    }
                }
                if (best < 0) break
                val ex = sources[best].extractor
                val needed = try {
                    ex.sampleSize
                } catch (_: Throwable) {
                    -1L
                }
                if (needed > MAX_SAMPLE_BYTES) {
                    throw IllegalStateException("sample of $needed bytes exceeds cap $MAX_SAMPLE_BYTES")
                }
                if (needed > buffer.capacity().toLong()) {
                    buffer = ByteBuffer.allocateDirect(needed.toInt())
                }
                var size = -1
                var grew = false
                try {
                    size = ex.readSampleData(buffer, 0)
                } catch (e: IllegalArgumentException) {
                    val grownSize = max(buffer.capacity().toLong() * 2L, 1L shl 20)
                    if (grownSize > MAX_SAMPLE_BYTES) {
                        throw IllegalStateException(
                            "sample buffer growth exceeds cap $MAX_SAMPLE_BYTES",
                            e,
                        )
                    }
                    buffer = ByteBuffer.allocateDirect(grownSize.toInt())
                    grew = true
                    size = ex.readSampleData(buffer, 0)
                }
                if (size < 0) {
                    if (needed > 0L || grew) {
                        throw IllegalStateException(
                            "cannot read sample (needed=$needed bytes, buffer=${buffer.capacity()})",
                        )
                    }
                    done[best] = true
                    continue
                }
                if (size > 0) {
                    buffer.position(0)
                    buffer.limit(size)
                    info.set(0, size, ex.sampleTime, muxerFlags(ex.sampleFlags))
                    muxer.writeSampleData(muxTracks[best], buffer, info)
                }
                if (!ex.advance()) done[best] = true
            }
            muxer.stop()
            started = false
            val result = LinkedHashMap<String, Any?>()
            result["ok"] = true
            result["bytes"] = out.length()
            return result
        } finally {
            if (started) {
                try {
                    muxer.stop()
                } catch (_: Throwable) {
                }
            }
            try {
                muxer.release()
            } catch (_: Throwable) {
            }
        }
    }

    /**
     * Extractor and codec flags share values but not meanings: an extractor's ENCRYPTED and PARTIAL_FRAME
     * bits read as CODEC_CONFIG and END_OF_STREAM to the muxer.
     */
    internal fun muxerFlags(sampleFlags: Int): Int {
        check(sampleFlags and MediaExtractor.SAMPLE_FLAG_ENCRYPTED == 0) { "encrypted samples cannot be remuxed" }
        var flags = 0
        if (sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) flags = MediaCodec.BUFFER_FLAG_KEY_FRAME
        if (sampleFlags and MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME != 0) {
            flags = flags or MediaCodec.BUFFER_FLAG_PARTIAL_FRAME
        }
        return flags
    }

    private fun encodePcmToAacMp4(
        extractor: MediaExtractor,
        trackIndex: Int,
        outFile: File,
    ): LinkedHashMap<String, Any?> {
        val inputFormat = extractor.getTrackFormat(trackIndex)
        val sampleRate = (intFormat(inputFormat, MediaFormat.KEY_SAMPLE_RATE) ?: DEFAULT_SAMPLE_RATE)
            .takeIf { it > 0 } ?: DEFAULT_SAMPLE_RATE
        val channels = (intFormat(inputFormat, MediaFormat.KEY_CHANNEL_COUNT) ?: 2).coerceAtLeast(1)
        val pcmEncoding = intFormat(inputFormat, MediaFormat.KEY_PCM_ENCODING) ?: PCM_16BIT
        val frameBytes = channels * 2
        var encoder: MediaCodec? = null
        var muxer: MediaMuxer? = null
        var muxerStarted = false
        try {
            val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, sampleRate, channels).apply {
                setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                setInteger(MediaFormat.KEY_BIT_RATE, AAC_BITRATE)
            }
            val enc = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
            encoder = enc
            enc.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            enc.start()
            val mux = MediaMuxer(outFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            muxer = mux
            extractor.selectTrack(trackIndex)
            val maxSample = intFormat(inputFormat, MediaFormat.KEY_MAX_INPUT_SIZE) ?: 65536
            val pcmBuffer = ByteBuffer.allocateDirect(
                maxSample.coerceAtLeast(65536).coerceAtMost(4 * 1024 * 1024),
            )
            val info = MediaCodec.BufferInfo()
            var inputEos = false
            var outputEos = false
            var muxTrack = -1
            var pending: ByteArray? = null
            var pendingOffset = 0
            var pendingPtsUs = 0L
            var samplesFed = 0L
            while (!outputEos) {
                if (!inputEos) {
                    val inIdx = enc.dequeueInputBuffer(10_000L)
                    if (inIdx >= 0) {
                        val inputBuf = enc.getInputBuffer(inIdx)
                        if (inputBuf == null) {
                            inputEos = true
                        } else {
                            inputBuf.clear()
                            var wrote = 0
                            var firstPts = 0L
                            while (inputBuf.remaining() >= frameBytes) {
                                val cur = pending
                                if (cur == null || pendingOffset >= cur.size) {
                                    val sampleSize = extractor.readSampleData(pcmBuffer, 0)
                                    if (sampleSize < 0) {
                                        if (wrote == 0) {
                                            enc.queueInputBuffer(
                                                inIdx, 0, 0, ptsUs(samplesFed, sampleRate),
                                                MediaCodec.BUFFER_FLAG_END_OF_STREAM,
                                            )
                                            inputEos = true
                                        }
                                        break
                                    }
                                    pcmBuffer.position(0)
                                    pcmBuffer.limit(sampleSize)
                                    val raw = ByteArray(sampleSize)
                                    pcmBuffer.get(raw)
                                    val converted = convertPcmTo16(raw, sampleSize, pcmEncoding)
                                    if (converted.isEmpty()) {
                                        extractor.advance()
                                        continue
                                    }
                                    pending = converted
                                    pendingOffset = 0
                                    pendingPtsUs = if (extractor.sampleTime >= 0L) {
                                        extractor.sampleTime
                                    } else {
                                        ptsUs(samplesFed, sampleRate)
                                    }
                                    extractor.advance()
                                }
                                val curPending = pending ?: break
                                val avail = curPending.size - pendingOffset
                                if (avail <= 0) continue
                                var copy = min(inputBuf.remaining(), avail)
                                copy = (copy / frameBytes) * frameBytes
                                if (copy <= 0) break
                                val pts = pendingPtsUs +
                                    (pendingOffset / frameBytes).toLong() * 1_000_000L / sampleRate
                                if (wrote == 0) firstPts = pts
                                inputBuf.put(curPending, pendingOffset, copy)
                                pendingOffset += copy
                                wrote += copy
                                samplesFed += (copy / frameBytes).toLong()
                            }
                            if (!inputEos && wrote > 0) {
                                enc.queueInputBuffer(inIdx, 0, wrote, firstPts, 0)
                            }
                        }
                    }
                }
                while (true) {
                    val outIdx = enc.dequeueOutputBuffer(info, if (inputEos) 10_000L else 0L)
                    if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        if (!muxerStarted) {
                            muxTrack = mux.addTrack(enc.outputFormat)
                            mux.start()
                            muxerStarted = true
                        }
                    } else if (outIdx >= 0) {
                        val outBuf = enc.getOutputBuffer(outIdx)
                        if (outBuf != null && info.size > 0 && muxerStarted) {
                            outBuf.position(info.offset)
                            outBuf.limit(info.offset + info.size)
                            mux.writeSampleData(muxTrack, outBuf, info)
                        }
                        enc.releaseOutputBuffer(outIdx, false)
                        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                            outputEos = true
                            break
                        }
                    } else {
                        break
                    }
                }
            }
            if (muxerStarted) {
                mux.stop()
                muxerStarted = false
            }
            val result = LinkedHashMap<String, Any?>()
            result["ok"] = true
            result["bytes"] = outFile.length()
            result["sample_rate"] = sampleRate
            result["channels"] = channels
            return result
        } catch (t: Throwable) {
            deleteQuietly(outFile)
            return fail("E_AAC", "PCM->AAC encode failed: ${t.message ?: t.javaClass.simpleName}")
        } finally {
            if (muxerStarted) {
                try {
                    muxer?.stop()
                } catch (_: Throwable) {
                }
            }
            try {
                muxer?.release()
            } catch (_: Throwable) {
            }
            try {
                encoder?.stop()
            } catch (_: Throwable) {
            }
            try {
                encoder?.release()
            } catch (_: Throwable) {
            }
        }
    }

    private fun ptsUs(samples: Long, sampleRate: Int): Long =
        if (sampleRate > 0) samples * 1_000_000L / sampleRate else 0L

    private fun validateOutput(input: File, out: File): LinkedHashMap<String, Any?>? {
        if (out.name.isEmpty()) return fail("E_ARGUMENT", "output path has no file name")
        if (out.absolutePath == input.absolutePath) return fail("E_ARGUMENT", "output must differ from input")
        val dir = out.absoluteFile.parentFile ?: File(".")
        if (!dir.exists() && !dir.mkdirs()) return fail("E_MUX", "cannot create output directory ${dir.path}")
        if (out.exists() && !out.delete()) return fail("E_MUX", "cannot replace existing output ${out.path}")
        return null
    }

    private fun deleteQuietly(file: File) {
        try {
            if (file.exists()) file.delete()
        } catch (_: Throwable) {
        }
    }

    private fun intFormat(format: MediaFormat, key: String): Int? = try {
        if (format.containsKey(key)) format.getInteger(key) else null
    } catch (_: Throwable) {
        null
    }

    private fun longFormat(format: MediaFormat, key: String): Long? = try {
        if (!format.containsKey(key)) {
            null
        } else {
            try {
                format.getLong(key)
            } catch (_: Throwable) {
                format.getInteger(key).toLong()
            }
        }
    } catch (_: Throwable) {
        null
    }

    private fun frameRateOf(format: MediaFormat): Double? = try {
        if (!format.containsKey(MediaFormat.KEY_FRAME_RATE)) {
            null
        } else {
            try {
                format.getFloat(MediaFormat.KEY_FRAME_RATE).toDouble()
            } catch (_: Throwable) {
                format.getInteger(MediaFormat.KEY_FRAME_RATE).toDouble()
            }
        }
    } catch (_: Throwable) {
        null
    }

    // --------------------------------------------------------- probe-map readers

    private fun probeVideo(probe: Map<String, Any?>): Map<String, Any?>? {
        val direct = asMap(probe["video"])
        if (direct != null) return if (direct["present"] == false) null else direct
        val hasFlat = probe.containsKey("video_codec") || probe.containsKey("width") || probe.containsKey("height")
        if (hasFlat) {
            return linkedMapOf(
                "present" to true,
                "codec" to probe["video_codec"],
                "width" to probe["width"],
                "height" to probe["height"],
                "pix_fmt" to probe["pix_fmt"],
                "rotation" to probe["rotation"],
            )
        }
        val streams = probe["streams"] as? List<*>
        if (streams != null) {
            for (entry in streams) {
                val m = asMap(entry) ?: continue
                if (str(m["codec_type"]) == "video" && m["attached_pic"] != true) {
                    return linkedMapOf(
                        "present" to true,
                        "codec" to (m["codec_name"] ?: m["codec"]),
                        "width" to m["width"],
                        "height" to m["height"],
                        "pix_fmt" to m["pix_fmt"],
                        "rotation" to m["rotation"],
                    )
                }
            }
        }
        return null
    }

    private fun probeAudio(probe: Map<String, Any?>): Map<String, Any?>? {
        val direct = asMap(probe["audio"])
        if (direct != null) return if (direct["present"] == false) null else direct
        val hasFlat = probe.containsKey("audio_codec") || probe.containsKey("sample_rate") ||
            probe.containsKey("channels")
        if (hasFlat) {
            return linkedMapOf(
                "present" to true,
                "codec" to probe["audio_codec"],
                "sample_rate" to probe["sample_rate"],
                "channels" to probe["channels"],
            )
        }
        val streams = probe["streams"] as? List<*>
        if (streams != null) {
            for (entry in streams) {
                val m = asMap(entry) ?: continue
                if (str(m["codec_type"]) == "audio") {
                    return linkedMapOf(
                        "present" to true,
                        "codec" to (m["codec_name"] ?: m["codec"]),
                        "sample_rate" to m["sample_rate"],
                        "channels" to m["channels"],
                    )
                }
            }
        }
        return null
    }

    @Suppress("UNCHECKED_CAST")
    private fun asMap(value: Any?): Map<String, Any?>? = when (value) {
        is Map<*, *> -> {
            val out = LinkedHashMap<String, Any?>()
            for ((k, v) in value) if (k is String) out[k] = v
            out
        }
        else -> null
    }

    private fun str(value: Any?): String? = (value as? String)?.trim()?.takeIf { it.isNotEmpty() }

    private fun intVal(value: Any?): Int? = when (value) {
        is Number -> value.toDouble().takeIf { it.isFinite() }?.toInt()
        is String -> value.trim().toIntOrNull() ?: value.trim().toDoubleOrNull()?.toInt()
        else -> null
    }

    private fun longVal(value: Any?): Long? = when (value) {
        is Number -> value.toDouble().takeIf { it.isFinite() }?.toLong()
        is String -> value.trim().toLongOrNull() ?: value.trim().toDoubleOrNull()?.toLong()
        else -> null
    }

    private fun doubleVal(value: Any?): Double? = when (value) {
        is Number -> value.toDouble().takeIf { it.isFinite() }
        is String -> value.trim().toDoubleOrNull()?.takeIf { it.isFinite() }
        else -> null
    }

    private fun stringList(value: Any?): List<String> = when (value) {
        is List<*> -> value.mapNotNull { str(it) }
        else -> emptyList()
    }

    private fun fail(
        code: String,
        message: String,
        needsHostRender: Boolean = false,
    ): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["ok"] = false
        out["code"] = code
        out["message"] = message
        if (needsHostRender) out["needs_host_render"] = true
        return out
    }
}
