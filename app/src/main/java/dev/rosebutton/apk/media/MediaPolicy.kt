package dev.rosebutton.apk.media

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure-JVM media policy shared by image normalization, video compose and verification.
 *
 * The policy is deliberately decoupled from the direction catalog class: [targetFor] accepts
 * either a compact catalog map (`{platforms:[...]}`), a single platform map, or explicit target
 * fields. Probe maps may be either the flat probe emitted by [VideoCompose.probe] or the
 * ytchan/ffprobe-shaped `{streams:[...], format:{...}}` object used by host parity fixtures.
 */
object MediaPolicy {
    const val ROLE_COVER = "cover"
    const val ROLE_CLIP = "clip"
    const val ROLE_MUSIC_COVER = "music_cover"
    const val ROLE_MUSIC_WRAP = "music_wrap"
    const val ROLE_AUDIO = "audio"

    val ROLES: List<String> = listOf(
        ROLE_COVER, ROLE_CLIP, ROLE_MUSIC_COVER, ROLE_MUSIC_WRAP, ROLE_AUDIO,
    )
    val FITS: List<String> = listOf("contain", "cover", "stretch")

    private val CONTAINER_ALIASES = mapOf(
        "matroska" to "mkv",
        "quicktime" to "mov",
        "m4v" to "mp4",
        "mpegts" to "ts",
        "mpg" to "mpeg",
        "mpegps" to "mpeg",
        "asf" to "wmv",
    )
    private val CODEC_ALIASES = mapOf(
        "avc" to "h264",
        "h265" to "hevc",
        "x264" to "h264",
        "x265" to "hevc",
    )
    private val STANDARD_PROFILES = mapOf(
        "landscape" to (1920 to 1080),
        "portrait" to (1080 to 1920),
        "square" to (1080 to 1080),
    )

    private data class Delivery(
        val acceptedContainers: List<String>,
        val videoCodecs: List<String>,
        val audioCodecs: List<String>,
        val maxBytes: Long?,
        val maxDurationSeconds: Double?,
    )

    // Fallback delivery constraints for the six frozen ytchan profiles (revision
    // fc168286db4899575219723a1d3b906170269c05). Used only when a compact catalog map omits
    // the delivery fields (e.g. the S1 projection) so portable verify never silently skips
    // known container/codec/byte/duration constraints.
    private val FALLBACK_DELIVERY: Map<String, Delivery> = mapOf(
        "youtube" to Delivery(
            listOf("mp4", "mov", "mpeg", "mpg", "mpegps", "avi", "wmv", "flv", "3gp", "webm"),
            listOf("h264", "hevc", "mpeg1video", "mpeg2video", "prores", "dnxhd", "cfhd"),
            listOf("aac", "opus", "mp2", "ac3"),
            274_877_906_944L,
            43_200.0,
        ),
        "vimeo" to Delivery(
            listOf("mp4", "mov"),
            listOf("h264", "hevc", "prores"),
            listOf("aac"),
            300_000_000_000L,
            86_400.0,
        ),
        "tiktok" to Delivery(
            listOf("mp4", "webm", "mov"),
            listOf("h264", "hevc", "vp8", "vp9"),
            emptyList(),
            4_000_000_000L,
            600.0,
        ),
        "x" to Delivery(
            listOf("mp4", "mov", "webm", "mpegts"),
            listOf("h264"),
            listOf("aac"),
            null,
            null,
        ),
        "pornhub" to Delivery(
            listOf("avi", "wmv", "mp4", "mpg", "mov"),
            emptyList(),
            emptyList(),
            10_000_000_000L,
            null,
        ),
        "spotify" to Delivery(
            listOf("wav", "flac"),
            emptyList(),
            listOf("pcm_s24le", "pcm_s16le", "flac"),
            null,
            null,
        ),
    )

    data class Target(
        val platform: String,
        val role: String,
        val kind: String,
        val width: Int?,
        val height: Int?,
        val aspect: String?,
        val formats: List<String>,
        val maxBytes: Long?,
        val maxSeconds: Double?,
        val maxDurationSeconds: Double?,
        val source: String,
        val allowUpscale: Boolean,
        val musicRole: String?,
        val sampleRate: Int?,
        val bitDepth: Int?,
        val channels: Int?,
        val acceptedContainers: List<String>,
        val videoCodecs: List<String>,
        val audioCodecs: List<String>,
        val disclosure: Map<String, Any?>?,
    ) {
        fun toMap(): LinkedHashMap<String, Any?> {
            val out = LinkedHashMap<String, Any?>()
            out["platform"] = platform
            out["role"] = role
            out["kind"] = kind
            out["width"] = width
            out["height"] = height
            out["aspect"] = aspect
            out["formats"] = formats
            out["max_bytes"] = maxBytes
            out["max_seconds"] = maxSeconds
            out["max_duration_seconds"] = maxDurationSeconds
            out["source"] = source
            out["allow_upscale"] = allowUpscale
            out["music_role"] = musicRole
            out["sample_rate"] = sampleRate
            out["bit_depth"] = bitDepth
            out["channels"] = channels
            out["accepted_containers"] = acceptedContainers
            out["video_codecs"] = videoCodecs
            out["audio_codecs"] = audioCodecs
            out["disclosure"] = disclosure
            return out
        }
    }

    data class NormalizePlan(
        val sourceWidth: Int,
        val sourceHeight: Int,
        val targetWidth: Int,
        val targetHeight: Int,
        val fit: String,
        val allowUpscale: Boolean,
        val scaleX: Double,
        val scaleY: Double,
        val cropX: Int,
        val cropY: Int,
        val cropW: Int,
        val cropH: Int,
        val dstX: Int,
        val dstY: Int,
        val dstW: Int,
        val dstH: Int,
        val pad: Boolean,
        val upscaled: Boolean,
        val needsUpscale: Boolean,
        val focalX: Double,
        val focalY: Double,
    ) {
        fun toMap(): LinkedHashMap<String, Any?> {
            val out = LinkedHashMap<String, Any?>()
            out["source_width"] = sourceWidth
            out["source_height"] = sourceHeight
            out["target_width"] = targetWidth
            out["target_height"] = targetHeight
            out["fit"] = fit
            out["allow_upscale"] = allowUpscale
            out["scale_x"] = scaleX
            out["scale_y"] = scaleY
            out["crop"] = linkedMapOf<String, Any?>(
                "x" to cropX, "y" to cropY, "w" to cropW, "h" to cropH,
            )
            out["dst"] = linkedMapOf<String, Any?>(
                "x" to dstX, "y" to dstY, "w" to dstW, "h" to dstH,
            )
            out["pad"] = pad
            out["upscaled"] = upscaled
            out["needs_upscale"] = needsUpscale
            out["focal"] = linkedMapOf<String, Any?>("x" to focalX, "y" to focalY)
            return out
        }
    }

    // ------------------------------------------------------------------ helpers

    @Suppress("UNCHECKED_CAST")
    private fun asMap(value: Any?): Map<String, Any?>? = when (value) {
        is Map<*, *> -> {
            val out = LinkedHashMap<String, Any?>()
            for ((k, v) in value) if (k is String) out[k] = v
            out
        }
        else -> null
    }

    private fun str(value: Any?): String? =
        (value as? String)?.trim()?.takeIf { it.isNotEmpty() }

    private fun longVal(value: Any?): Long? = when (value) {
        is Number -> {
            val d = value.toDouble()
            if (!d.isFinite()) null else value.toLong()
        }
        is String -> value.trim().toLongOrNull() ?: value.trim().toDoubleOrNull()?.takeIf { it.isFinite() }?.toLong()
        else -> null
    }

    private fun intVal(value: Any?): Int? = when (value) {
        is Number -> {
            val d = value.toDouble()
            if (!d.isFinite() || d < Int.MIN_VALUE || d > Int.MAX_VALUE) null else value.toInt()
        }
        is String -> value.trim().toIntOrNull() ?: value.trim().toDoubleOrNull()?.takeIf { it.isFinite() }?.toInt()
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

    private fun normalizeList(values: List<String>, normalize: (String) -> String): List<String> =
        values.map { normalize(it) }.distinct().sorted()

    fun normalizeContainer(name: String?): String? {
        val lower = name?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        return CONTAINER_ALIASES[lower] ?: lower
    }

    fun normalizeCodec(name: String?): String? {
        val lower = name?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        return CODEC_ALIASES[lower] ?: lower
    }

    private fun normalizeImageFormat(name: String?): String? {
        val lower = name?.trim()?.lowercase()?.removePrefix("image/")?.takeIf { it.isNotEmpty() } ?: return null
        return when (lower) {
            "jpg", "jpeg", "mjpeg", "pjpeg" -> "jpg"
            "png" -> "png"
            else -> lower
        }
    }

    private fun aspectString(width: Int?, height: Int?): String? {
        if (width == null || height == null || width <= 0 || height <= 0) return null
        val g = gcd(width, height)
        return "${width / g}:${height / g}"
    }

    private fun gcd(a: Int, b: Int): Int {
        var x = a
        var y = b
        while (y != 0) {
            val t = x % y
            x = y
            y = t
        }
        return if (x == 0) 1 else x
    }

    private fun disclosureBlock(platformMap: Map<String, Any?>): Map<String, Any?>? =
        asMap(platformMap["disclosure"]) ?: asMap(asMap(platformMap["generation"])?.get("disclosure"))

    private fun platformMap(catalog: Map<String, Any?>, platform: String): Map<String, Any?>? {
        val want = platform.trim().lowercase()
        val platforms = catalog["platforms"]
        if (platforms is List<*>) {
            for (entry in platforms) {
                val m = asMap(entry) ?: continue
                if (str(m["id"])?.trim()?.lowercase() == want) return m
            }
            return null
        }
        val key = catalog.keys.firstOrNull { it.trim().lowercase() == want }
        if (key != null) {
            val keyed = asMap(catalog[key])
            if (keyed != null) return keyed
        }
        val id = str(catalog["id"])
        if (id != null && id.trim().lowercase() == want) return catalog
        if (id == null && (catalog.containsKey("cover") || catalog.containsKey("clip") || catalog.containsKey("music"))) {
            return catalog
        }
        return null
    }

    private fun deliveryFor(platformMap: Map<String, Any?>, pid: String): Delivery {
        val delivery = asMap(platformMap["delivery"])
        val fallback = FALLBACK_DELIVERY[pid.trim().lowercase()]
        fun present(key: String): Boolean =
            platformMap.containsKey(key) || (delivery?.containsKey(key) == true)

        val containers = if (present("accepted_containers")) {
            stringList(platformMap["accepted_containers"] ?: delivery?.get("accepted_containers"))
        } else {
            fallback?.acceptedContainers ?: emptyList()
        }
        val videoCodecs = if (present("video_codecs")) {
            stringList(platformMap["video_codecs"] ?: delivery?.get("video_codecs"))
        } else {
            fallback?.videoCodecs ?: emptyList()
        }
        val audioCodecs = if (present("audio_codecs")) {
            stringList(platformMap["audio_codecs"] ?: delivery?.get("audio_codecs"))
        } else {
            fallback?.audioCodecs ?: emptyList()
        }
        val maxBytes = if (present("max_bytes")) {
            longVal(platformMap["max_bytes"] ?: delivery?.get("max_bytes"))
        } else {
            fallback?.maxBytes
        }
        val maxDuration = if (present("max_duration_seconds")) {
            doubleVal(platformMap["max_duration_seconds"] ?: delivery?.get("max_duration_seconds"))
        } else {
            fallback?.maxDurationSeconds
        }
        return Delivery(containers, videoCodecs, audioCodecs, maxBytes, maxDuration)
    }

    // --------------------------------------------------------------- targetFor

    /** Look up a platform map in a catalog map (`{platforms:[...]}`) or id-keyed map. */
    fun findPlatform(catalog: Map<String, Any?>, platform: String): Map<String, Any?>? =
        platformMap(catalog, platform)

    /** Resolve a role target from a catalog map (`{platforms:[...]}`) or id-keyed map. */
    fun targetFor(catalog: Map<String, Any?>, platform: String, role: String): Target? {
        val pm = platformMap(catalog, platform) ?: return null
        return targetForInternal(pm, role, platform)
    }

    /** Resolve a role target from a single platform map (catalog projection or ytchan profile). */
    fun targetFor(platformMap: Map<String, Any?>, role: String): Target? =
        targetForInternal(platformMap, role, str(platformMap["id"]))

    /** Resolve a target from explicit fields, without requiring a catalog. */
    fun targetFor(
        platform: String,
        role: String,
        width: Int? = null,
        height: Int? = null,
        aspect: String? = null,
        formats: List<String> = emptyList(),
        maxBytes: Long? = null,
        maxSeconds: Double? = null,
        disclosure: Map<String, Any?>? = null,
        allowUpscale: Boolean = true,
        sampleRate: Int? = null,
        channels: Int? = null,
    ): Target? {
        val r = role.trim().lowercase()
        if (r !in ROLES) return null
        val kind = when (r) {
            ROLE_COVER, ROLE_MUSIC_COVER -> "image"
            ROLE_CLIP, ROLE_MUSIC_WRAP -> "video"
            else -> "audio"
        }
        if (r != ROLE_AUDIO && (width == null || height == null || width <= 0 || height <= 0)) return null
        if (r == ROLE_AUDIO && ((width != null && width <= 0) || (height != null && height <= 0))) return null
        val pid = platform.trim().lowercase()
        val source = when {
            r == ROLE_AUDIO -> "audio"
            r == ROLE_COVER && coverSource(pid) == "clip_frame" -> "clip_frame"
            else -> "generated"
        }
        return Target(
            platform = pid,
            role = r,
            kind = kind,
            width = width,
            height = height,
            aspect = aspect ?: aspectString(width, height),
            formats = formats,
            maxBytes = maxBytes,
            maxSeconds = maxSeconds,
            maxDurationSeconds = maxSeconds,
            source = source,
            allowUpscale = allowUpscale,
            musicRole = if (r == ROLE_AUDIO || r == ROLE_MUSIC_WRAP) "explicit" else null,
            sampleRate = sampleRate,
            bitDepth = null,
            channels = channels,
            acceptedContainers = if (kind == "image") emptyList() else formats,
            videoCodecs = emptyList(),
            audioCodecs = emptyList(),
            disclosure = disclosure,
        )
    }

    private fun targetForInternal(
        platformMap: Map<String, Any?>,
        roleRaw: String,
        platformIdOverride: String?,
    ): Target? {
        val role = roleRaw.trim().lowercase()
        if (role !in ROLES) return null
        val pid = (platformIdOverride ?: str(platformMap["id"]) ?: "").trim().lowercase()
        val delivery = deliveryFor(platformMap, pid)
        val acceptedContainers = delivery.acceptedContainers
        val videoCodecs = delivery.videoCodecs
        val audioCodecs = delivery.audioCodecs
        val platformMaxBytes = delivery.maxBytes
        val platformMaxDuration = delivery.maxDurationSeconds
        val profiles = asMap(platformMap["profiles"])
        val defaultFrame = str(platformMap["default_frame"])
        val music = asMap(platformMap["music"])
        val generation = asMap(platformMap["generation"])
        val generationTargets = asMap(generation?.get("targets"))
        val coverBlock = asMap(platformMap["cover"]) ?: asMap(generationTargets?.get("cover"))
        val clipBlock = asMap(platformMap["clip"]) ?: asMap(generationTargets?.get("clip"))
        val disclosure = disclosureBlock(platformMap)
        val musicRole = str(music?.get("role"))?.lowercase()
        val allowUpscale = pid != "spotify"

        when (role) {
            ROLE_COVER -> {
                val block = coverBlock ?: return null
                val w = intVal(block["width"])
                val h = intVal(block["height"])
                if (w == null || h == null || w <= 0 || h <= 0) return null
                val source = if (coverSource(pid) == "clip_frame") "clip_frame" else "generated"
                return Target(
                    platform = pid,
                    role = role,
                    kind = "image",
                    width = w,
                    height = h,
                    aspect = aspectString(w, h),
                    formats = stringList(block["formats"]),
                    maxBytes = longVal(block["max_bytes"]),
                    maxSeconds = null,
                    maxDurationSeconds = null,
                    source = source,
                    allowUpscale = allowUpscale && block["no_upscale"] != true,
                    musicRole = musicRole,
                    sampleRate = null,
                    bitDepth = null,
                    channels = null,
                    acceptedContainers = emptyList(),
                    videoCodecs = emptyList(),
                    audioCodecs = emptyList(),
                    disclosure = disclosure,
                )
            }
            ROLE_CLIP -> {
                if (pid == "spotify") return null
                val block = clipBlock ?: return null
                if (str(block["evidence"])?.lowercase() == "unavailable") return null
                val w = intVal(block["width"])
                val h = intVal(block["height"])
                if (w == null || h == null || w <= 0 || h <= 0) return null
                return Target(
                    platform = pid,
                    role = role,
                    kind = "video",
                    width = w,
                    height = h,
                    aspect = str(block["aspect"]) ?: aspectString(w, h),
                    formats = acceptedContainers,
                    maxBytes = platformMaxBytes,
                    maxSeconds = doubleVal(block["max_seconds"]),
                    maxDurationSeconds = platformMaxDuration,
                    source = "generated",
                    allowUpscale = allowUpscale,
                    musicRole = musicRole,
                    sampleRate = null,
                    bitDepth = null,
                    channels = null,
                    acceptedContainers = acceptedContainers,
                    videoCodecs = videoCodecs,
                    audioCodecs = audioCodecs,
                    disclosure = disclosure,
                )
            }
            ROLE_MUSIC_COVER -> {
                val block = asMap(music?.get("cover")) ?: return null
                val w = intVal(block["width"])
                val h = intVal(block["height"])
                if (w == null || h == null || w <= 0 || h <= 0) return null
                return Target(
                    platform = pid,
                    role = role,
                    kind = "image",
                    width = w,
                    height = h,
                    aspect = aspectString(w, h),
                    formats = stringList(block["formats"]),
                    maxBytes = longVal(block["max_bytes"]),
                    maxSeconds = null,
                    maxDurationSeconds = null,
                    source = "generated",
                    allowUpscale = allowUpscale && block["no_upscale"] != true,
                    musicRole = musicRole,
                    sampleRate = null,
                    bitDepth = null,
                    channels = null,
                    acceptedContainers = emptyList(),
                    videoCodecs = emptyList(),
                    audioCodecs = emptyList(),
                    disclosure = disclosure,
                )
            }
            ROLE_MUSIC_WRAP -> {
                val wrap = asMap(music?.get("wrap")) ?: return null
                val frame = str(wrap["frame"]) ?: defaultFrame ?: return null
                // Live ytchan `_plan_wrap` resolves profiles[wrap.frame]; for x that is
                // profiles.landscape 1920x1080 (matching S1 DirectionPlan), although contract
                // §1.1 and x.json notes mention 1280x720. Flagged contradiction; keep the live
                // source/catalog profile as the single source of truth.
                val dims = profileDims(profiles, frame)
                val w = dims?.first
                val h = dims?.second
                if (w == null || h == null) return null
                val container = str(wrap["container"]) ?: "mp4"
                return Target(
                    platform = pid,
                    role = role,
                    kind = "video",
                    width = w,
                    height = h,
                    aspect = aspectString(w, h),
                    formats = listOf(container),
                    maxBytes = platformMaxBytes,
                    maxSeconds = platformMaxDuration,
                    maxDurationSeconds = platformMaxDuration,
                    source = "audio",
                    allowUpscale = allowUpscale,
                    musicRole = musicRole,
                    sampleRate = intVal(music?.get("sample_rate")),
                    bitDepth = intVal(music?.get("bit_depth")),
                    channels = intVal(music?.get("channels")),
                    acceptedContainers = stringList(music?.get("accepted_containers")),
                    videoCodecs = videoCodecs,
                    audioCodecs = stringList(music?.get("audio_codecs")),
                    disclosure = disclosure,
                )
            }
            ROLE_AUDIO -> {
                if (music == null || musicRole != "distributor") return null
                val cover = asMap(music["cover"])
                val w = intVal(cover?.get("width"))
                val h = intVal(cover?.get("height"))
                return Target(
                    platform = pid,
                    role = role,
                    kind = "audio",
                    width = w,
                    height = h,
                    aspect = aspectString(w, h),
                    formats = stringList(music["accepted_containers"]),
                    maxBytes = platformMaxBytes,
                    maxSeconds = platformMaxDuration,
                    maxDurationSeconds = platformMaxDuration,
                    source = "audio",
                    allowUpscale = allowUpscale,
                    musicRole = musicRole,
                    sampleRate = intVal(music["sample_rate"]),
                    bitDepth = intVal(music["bit_depth"]),
                    channels = intVal(music["channels"]),
                    acceptedContainers = stringList(music["accepted_containers"]),
                    videoCodecs = emptyList(),
                    audioCodecs = stringList(music["audio_codecs"]),
                    disclosure = disclosure,
                )
            }
        }
        return null
    }

    private fun profileDims(profiles: Map<String, Any?>?, frame: String): Pair<Int, Int>? {
        val entry = asMap(profiles?.get(frame))
        val w = intVal(entry?.get("width"))
        val h = intVal(entry?.get("height"))
        if (w != null && h != null && w > 0 && h > 0) return w to h
        return STANDARD_PROFILES[frame.trim().lowercase()]
    }

    // ------------------------------------------------------------- coverSource

    /** Where the platform cover comes from: `clip_frame`, `no_clip` (never derive), or `generated`. */
    fun coverSource(platform: String): String = when (platform.trim().lowercase()) {
        "pornhub" -> "clip_frame"
        "spotify" -> "no_clip"
        else -> "generated"
    }

    fun coverSource(platform: Map<String, Any?>): String = coverSource(str(platform["id"]) ?: "")

    // ------------------------------------------------------------ disclosureFor

    fun disclosureFor(platform: Map<String, Any?>, surface: String? = null): LinkedHashMap<String, Any?> {
        val block = disclosureBlock(platform)
        val pid = str(platform["id"]) ?: "unknown"
        return buildDisclosure(
            pid,
            surface ?: str(block?.get("surface")),
            str(block?.get("field")),
            block?.get("value"),
            str(block?.get("evidence")),
        )
    }

    fun disclosureFor(
        catalog: Map<String, Any?>,
        platform: String,
        surface: String? = null,
    ): LinkedHashMap<String, Any?> {
        val pm = platformMap(catalog, platform)
        val block = pm?.let { disclosureBlock(it) }
        return buildDisclosure(
            platform,
            surface ?: str(block?.get("surface")),
            str(block?.get("field")),
            block?.get("value"),
            str(block?.get("evidence")),
        )
    }

    fun disclosureFor(
        platformId: String,
        disclosure: Map<String, Any?>?,
        surface: String?,
    ): LinkedHashMap<String, Any?> = buildDisclosure(
        platformId,
        surface ?: str(disclosure?.get("surface")),
        str(disclosure?.get("field")),
        disclosure?.get("value"),
        str(disclosure?.get("evidence")),
    )

    fun disclosureFor(platformId: String, surface: String?): LinkedHashMap<String, Any?> =
        buildDisclosure(platformId, surface, null, null, null)

    private fun buildDisclosure(
        pid: String,
        surfaceRaw: String?,
        field: String?,
        value: Any?,
        evidence: String?,
    ): LinkedHashMap<String, Any?> {
        val surface = when (surfaceRaw?.trim()?.lowercase()) {
            "api", "web", "none" -> surfaceRaw.trim().lowercase()
            else -> "none"
        }
        val operatorRequired: String? = when (surface) {
            "web" -> "$pid exposes '$field' only in its web/app UI; the operator must set it to " +
                "${jsonLiteral(value)} when publishing"
            "none" -> "$pid has no documented synthetic-media disclosure control (${evidence ?: "unavailable"}); " +
                "the operator must disclose AI-generated content manually (e.g. in the description)"
            else -> null
        }
        val out = LinkedHashMap<String, Any?>()
        out["declared"] = true
        out["surface"] = surface
        out["field"] = field
        out["value"] = value
        out["evidence"] = evidence
        out["operator_required"] = operatorRequired
        return out
    }

    private fun jsonLiteral(value: Any?): String = when (value) {
        null -> "null"
        is Boolean -> value.toString()
        is Number -> value.toString()
        is String -> "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
        else -> value.toString()
    }

    // ------------------------------------------------------------- normalizePlan

    /**
     * Exact-target geometry. Mirrors ytchan's fit semantics (`contain` pads, `cover` crops,
     * `stretch` fills) and supports a focal point for cover crops. When [allowUpscale] is false
     * (Spotify cover rules) the source is never enlarged: it is drawn at <=1:1 and padded.
     */
    fun normalizePlan(
        srcW: Int,
        srcH: Int,
        targetW: Int,
        targetH: Int,
        fit: String = "contain",
        allowUpscale: Boolean = true,
        focalX: Double = 0.5,
        focalY: Double = 0.5,
    ): NormalizePlan {
        require(srcW > 0 && srcH > 0 && targetW > 0 && targetH > 0) {
            "source and target dimensions must be positive"
        }
        val f = fit.trim().lowercase()
        require(f in FITS) { "fit must be contain, cover or stretch" }
        val fx = focalX.coerceIn(0.0, 1.0)
        val fy = focalY.coerceIn(0.0, 1.0)
        when (f) {
            "contain" -> {
                val raw = min(targetW.toDouble() / srcW, targetH.toDouble() / srcH)
                val needsUpscale = raw > 1.0
                val s = if (!allowUpscale && needsUpscale) 1.0 else raw
                val dw = max(1, min(targetW, (srcW * s).roundToInt()))
                val dh = max(1, min(targetH, (srcH * s).roundToInt()))
                return NormalizePlan(
                    sourceWidth = srcW,
                    sourceHeight = srcH,
                    targetWidth = targetW,
                    targetHeight = targetH,
                    fit = f,
                    allowUpscale = allowUpscale,
                    scaleX = s,
                    scaleY = s,
                    cropX = 0,
                    cropY = 0,
                    cropW = srcW,
                    cropH = srcH,
                    dstX = (targetW - dw) / 2,
                    dstY = (targetH - dh) / 2,
                    dstW = dw,
                    dstH = dh,
                    pad = dw != targetW || dh != targetH,
                    upscaled = s > 1.0,
                    needsUpscale = needsUpscale,
                    focalX = fx,
                    focalY = fy,
                )
            }
            "cover" -> {
                val raw = max(targetW.toDouble() / srcW, targetH.toDouble() / srcH)
                val needsUpscale = raw > 1.0
                val s = if (!allowUpscale && needsUpscale) 1.0 else raw
                val covers = srcW * s >= targetW - 1e-6 && srcH * s >= targetH - 1e-6
                if (covers) {
                    val cw = max(1, min(srcW, (targetW / s).roundToInt()))
                    val ch = max(1, min(srcH, (targetH / s).roundToInt()))
                    val cx = (fx * srcW - cw / 2.0).roundToInt().coerceIn(0, srcW - cw)
                    val cy = (fy * srcH - ch / 2.0).roundToInt().coerceIn(0, srcH - ch)
                    return NormalizePlan(
                        sourceWidth = srcW,
                        sourceHeight = srcH,
                        targetWidth = targetW,
                        targetHeight = targetH,
                        fit = f,
                        allowUpscale = allowUpscale,
                        scaleX = s,
                        scaleY = s,
                        cropX = cx,
                        cropY = cy,
                        cropW = cw,
                        cropH = ch,
                        dstX = 0,
                        dstY = 0,
                        dstW = targetW,
                        dstH = targetH,
                        pad = false,
                        upscaled = s > 1.0,
                        needsUpscale = needsUpscale,
                        focalX = fx,
                        focalY = fy,
                    )
                }
                // Source smaller than target and upscaling is forbidden: no crop, center and pad.
                val dw = max(1, min(targetW, (srcW * s).roundToInt()))
                val dh = max(1, min(targetH, (srcH * s).roundToInt()))
                return NormalizePlan(
                    sourceWidth = srcW,
                    sourceHeight = srcH,
                    targetWidth = targetW,
                    targetHeight = targetH,
                    fit = f,
                    allowUpscale = allowUpscale,
                    scaleX = s,
                    scaleY = s,
                    cropX = 0,
                    cropY = 0,
                    cropW = srcW,
                    cropH = srcH,
                    dstX = (targetW - dw) / 2,
                    dstY = (targetH - dh) / 2,
                    dstW = dw,
                    dstH = dh,
                    pad = dw != targetW || dh != targetH,
                    upscaled = false,
                    needsUpscale = needsUpscale,
                    focalX = fx,
                    focalY = fy,
                )
            }
            else -> { // stretch
                val rawX = targetW.toDouble() / srcW
                val rawY = targetH.toDouble() / srcH
                val sx = if (!allowUpscale && rawX > 1.0) 1.0 else rawX
                val sy = if (!allowUpscale && rawY > 1.0) 1.0 else rawY
                val dw = max(1, min(targetW, (srcW * sx).roundToInt()))
                val dh = max(1, min(targetH, (srcH * sy).roundToInt()))
                return NormalizePlan(
                    sourceWidth = srcW,
                    sourceHeight = srcH,
                    targetWidth = targetW,
                    targetHeight = targetH,
                    fit = f,
                    allowUpscale = allowUpscale,
                    scaleX = sx,
                    scaleY = sy,
                    cropX = 0,
                    cropY = 0,
                    cropW = srcW,
                    cropH = srcH,
                    dstX = (targetW - dw) / 2,
                    dstY = (targetH - dh) / 2,
                    dstW = dw,
                    dstH = dh,
                    pad = dw != targetW || dh != targetH,
                    upscaled = sx > 1.0 || sy > 1.0,
                    needsUpscale = rawX > 1.0 || rawY > 1.0,
                    focalX = fx,
                    focalY = fy,
                )
            }
        }
    }

    // ------------------------------------------------------------ portableChecks

    private data class StreamView(
        val codec: String?,
        val width: Int?,
        val height: Int?,
        val pixFmt: String?,
        val sampleRate: Int?,
        val channels: Int?,
        val rotation: Int?,
        val duration: Double?,
    ) {
        val displayWidth: Int? get() = if (rotation == 90 || rotation == 270) height else width
        val displayHeight: Int? get() = if (rotation == 90 || rotation == 270) width else height
    }

    private data class ProbeView(
        val container: String?,
        val size: Long?,
        val duration: Double?,
        val video: StreamView?,
        val audio: StreamView?,
        val imageWidth: Int?,
        val imageHeight: Int?,
        val imageFormat: String?,
    )

    private fun rotationOf(map: Map<String, Any?>?): Int? {
        if (map == null) return null
        val direct = intVal(map["rotation"])
        if (direct != null) return ((direct % 360) + 360) % 360
        val sideData = map["side_data_list"] as? List<*>
        if (sideData != null) {
            for (entry in sideData) {
                val m = asMap(entry) ?: continue
                if (m.containsKey("rotation")) {
                    val raw = intVal(m["rotation"]) ?: continue
                    return ((raw % 360) + 360) % 360
                }
            }
        }
        return null
    }

    private fun mediaExtension(probe: Map<String, Any?>): String? {
        val name = str(probe["path"]) ?: str(probe["file"]) ?: str(probe["name"])
        if (name == null) return null
        val ext = name.substringAfterLast('.', "").trim().lowercase()
        return ext.takeIf { it.isNotEmpty() }
    }

    private fun containerFromProbeFormat(
        formatMap: Map<String, Any?>?,
        probe: Map<String, Any?>,
    ): String? {
        val formatName = str(formatMap?.get("format_name")) ?: return null
        val names = formatName.split(',').map { it.trim().lowercase() }.filter { it.isNotEmpty() }
        val ext = mediaExtension(probe)
        if ("mp4" in names || "mov" in names) {
            val brand = str(asMap(formatMap?.get("tags"))?.get("major_brand"))?.lowercase()
            return when {
                brand == "qt" -> "mov"
                brand != null && brand.startsWith("3g") -> "3gp"
                brand != null -> "mp4"
                ext == "mov" -> "mov"
                ext == "mp4" || ext == "m4v" -> "mp4"
                else -> "mp4"
            }
        }
        if ("matroska" in names || "webm" in names) {
            return if (ext == "webm" || (ext == null && "webm" in names)) "webm" else "mkv"
        }
        return normalizeContainer(names.firstOrNull())
    }

    private fun parseProbe(probe: Map<String, Any?>, role: String): ProbeView {
        val formatMap = asMap(probe["format"])
        val streams = probe["streams"] as? List<*>
        var video: StreamView? = null
        var audio: StreamView? = null
        if (streams != null) {
            for (entry in streams) {
                val m = asMap(entry) ?: continue
                val type = str(m["codec_type"]) ?: str(m["type"])
                if (type == "video" && m["attached_pic"] != true && video == null) {
                    video = StreamView(
                        codec = normalizeCodec(str(m["codec_name"]) ?: str(m["codec"])),
                        width = intVal(m["width"]),
                        height = intVal(m["height"]),
                        pixFmt = str(m["pix_fmt"]),
                        sampleRate = intVal(m["sample_rate"]),
                        channels = intVal(m["channels"]),
                        rotation = rotationOf(m) ?: 0,
                        duration = doubleVal(m["duration"]),
                    )
                } else if (type == "audio" && audio == null) {
                    audio = StreamView(
                        codec = normalizeCodec(str(m["codec_name"]) ?: str(m["codec"])),
                        width = null,
                        height = null,
                        pixFmt = null,
                        sampleRate = intVal(m["sample_rate"]),
                        channels = intVal(m["channels"]),
                        rotation = null,
                        duration = doubleVal(m["duration"]),
                    )
                }
            }
        }
        val flatVideo = asMap(probe["video"])
        if (video == null && flatVideo != null && flatVideo["present"] != false) {
            video = StreamView(
                codec = normalizeCodec(
                    str(flatVideo["codec"]) ?: str(flatVideo["codec_name"]) ?: str(probe["video_codec"]),
                ),
                width = intVal(flatVideo["width"] ?: probe["video_width"]),
                height = intVal(flatVideo["height"] ?: probe["video_height"]),
                pixFmt = str(flatVideo["pix_fmt"] ?: probe["pix_fmt"]),
                sampleRate = null,
                channels = null,
                rotation = rotationOf(flatVideo) ?: rotationOf(probe) ?: 0,
                duration = doubleVal(flatVideo["duration"]),
            )
        }
        if (video == null && role != ROLE_COVER && role != ROLE_MUSIC_COVER && role != ROLE_AUDIO) {
            val hasVideo = probe.containsKey("video_codec") || probe.containsKey("width") || probe.containsKey("height")
            if (hasVideo) {
                video = StreamView(
                    codec = normalizeCodec(str(probe["video_codec"])),
                    width = intVal(probe["width"]),
                    height = intVal(probe["height"]),
                    pixFmt = str(probe["pix_fmt"]),
                    sampleRate = null,
                    channels = null,
                    rotation = rotationOf(probe) ?: 0,
                    duration = doubleVal(probe["video_duration"]),
                )
            }
        }
        val flatAudio = asMap(probe["audio"])
        if (audio == null && flatAudio != null && flatAudio["present"] != false) {
            audio = StreamView(
                codec = normalizeCodec(
                    str(flatAudio["codec"]) ?: str(flatAudio["codec_name"]) ?: str(probe["audio_codec"]),
                ),
                width = null,
                height = null,
                pixFmt = null,
                sampleRate = intVal(flatAudio["sample_rate"] ?: probe["sample_rate"]),
                channels = intVal(flatAudio["channels"] ?: probe["channels"]),
                rotation = null,
                duration = doubleVal(flatAudio["duration"]),
            )
        }
        if (audio == null) {
            val hasAudio = probe.containsKey("audio_codec") || probe.containsKey("sample_rate") ||
                probe.containsKey("channels") || probe["audio_stream"] == true
            if (hasAudio && role != ROLE_COVER && role != ROLE_MUSIC_COVER) {
                audio = StreamView(
                    codec = normalizeCodec(str(probe["audio_codec"])),
                    width = null,
                    height = null,
                    pixFmt = null,
                    sampleRate = intVal(probe["sample_rate"]),
                    channels = intVal(probe["channels"]),
                    rotation = null,
                    duration = null,
                )
            }
        }
        val isImageRole = role == ROLE_COVER || role == ROLE_MUSIC_COVER
        val imageMap = asMap(probe["image"])
        val imageWidth = if (isImageRole) {
            intVal(imageMap?.get("width")) ?: intVal(probe["width"]) ?: video?.displayWidth
        } else null
        val imageHeight = if (isImageRole) {
            intVal(imageMap?.get("height")) ?: intVal(probe["height"]) ?: video?.displayHeight
        } else null
        val rawImageFormat = str(imageMap?.get("format"))
            ?: str(probe["image_format"])
            ?: str(probe["format"])
            ?: str(formatMap?.get("container"))
            ?: str(probe["container"])
        val imageFormat = if (isImageRole) {
            val raw = rawImageFormat?.lowercase()
            val effective = if (raw == null || raw == "image2" || raw == "image") video?.codec else rawImageFormat
            normalizeImageFormat(effective)
        } else null
        val explicitContainer = str(probe["container"]) ?: str(formatMap?.get("container"))
        val rawContainer = when {
            isImageRole -> null
            explicitContainer != null -> explicitContainer
            formatMap != null -> containerFromProbeFormat(formatMap, probe) ?: str(probe["format"])
            else -> str(probe["format"])
        }
        val size = longVal(probe["bytes"])
            ?: longVal(probe["size"])
            ?: longVal(formatMap?.get("size"))
            ?: longVal(formatMap?.get("bytes"))
        val duration = doubleVal(probe["duration"])
            ?: doubleVal(formatMap?.get("duration"))
            ?: video?.duration
        return ProbeView(
            container = normalizeContainer(rawContainer),
            size = size,
            duration = duration,
            video = video,
            audio = audio,
            imageWidth = imageWidth,
            imageHeight = imageHeight,
            imageFormat = imageFormat,
        )
    }

    private fun check(name: String, ok: Boolean, detail: String): LinkedHashMap<String, Any?> =
        linkedMapOf("name" to name, "status" to if (ok) "pass" else "fail", "detail" to detail)

    private fun skip(name: String, detail: String): LinkedHashMap<String, Any?> =
        linkedMapOf("name" to name, "status" to "skipped", "detail" to detail)

    /** Match Python's `sorted(set)` repr so host parity detail strings stay comparable. */
    private fun pyList(values: Collection<String>): String =
        values.joinToString(", ", "[", "]") { "'$it'" }

    /**
     * Portable subset of ytchan `verify_probe` plus dimensions/bytes/sample_rate checks that the
     * Android framework can observe. Unknown or non-portable constraints are `skipped`, never
     * failed. Host `media verify` remains authoritative.
     */
    fun portableChecks(
        probe: Map<String, Any?>,
        platformMap: Map<String, Any?>,
        role: String,
    ): List<LinkedHashMap<String, Any?>> {
        val r = role.trim().lowercase()
        require(r in ROLES) { "unknown role: $role" }
        val target = targetFor(platformMap, r)
            ?: throw IllegalArgumentException(
                "no $r target for platform ${(str(platformMap["id"]) ?: "unknown")}",
            )
        return buildPortableChecks(probe, platformMap, target, r)
    }

    fun portableChecks(
        probe: Map<String, Any?>,
        catalog: Map<String, Any?>,
        platform: String,
        role: String,
    ): List<LinkedHashMap<String, Any?>> {
        val pm = platformMap(catalog, platform) ?: throw IllegalArgumentException("unknown platform: $platform")
        return portableChecks(probe, pm, role)
    }

    private fun buildPortableChecks(
        probe: Map<String, Any?>,
        platformMap: Map<String, Any?>,
        target: Target,
        role: String,
    ): List<LinkedHashMap<String, Any?>> {
        val pid = target.platform
        val delivery = deliveryFor(platformMap, pid)
        val music = asMap(platformMap["music"])
        val isImage = role == ROLE_COVER || role == ROLE_MUSIC_COVER
        val isAudio = role == ROLE_AUDIO
        val isVideo = role == ROLE_CLIP || role == ROLE_MUSIC_WRAP
        val label = if (isAudio) "music." else ""
        val p = parseProbe(probe, role)
        val checks = ArrayList<LinkedHashMap<String, Any?>>(13)

        // 1. video_stream
        when {
            isImage -> checks.add(skip("video_stream", "image deliverable has no video stream constraint"))
            isAudio -> checks.add(skip("video_stream", "audio-only deliverable"))
            else -> checks.add(
                if (p.video != null) check("video_stream", true, "video stream present")
                else check("video_stream", false, "no video stream"),
            )
        }

        // 2. audio_stream
        when {
            isImage -> checks.add(skip("audio_stream", "image deliverable has no audio stream constraint"))
            isAudio -> checks.add(
                if (p.audio != null) check("audio_stream", true, "audio stream present")
                else check("audio_stream", false, "no audio stream"),
            )
            role == ROLE_MUSIC_WRAP -> checks.add(
                if (p.audio != null) check("audio_stream", true, "audio stream present")
                else check("audio_stream", false, "no audio stream (music wrap requires audio)"),
            )
            else -> checks.add(
                if (p.audio != null) check("audio_stream", true, "audio stream present")
                else skip("audio_stream", "no audio stream (optional for video deliverable)"),
            )
        }

        // 3. container (images: format list enforcement, jpg/jpeg equivalent)
        if (isImage) {
            val allowed = target.formats.mapNotNull { normalizeImageFormat(it) }.distinct()
            val actual = p.imageFormat
            if (allowed.isEmpty()) {
                checks.add(skip("container", ".${actual ?: "unknown"}; formats unknown (empty), not enforced"))
            } else {
                checks.add(
                    check(
                        "container",
                        actual != null && actual in allowed,
                        ".${actual ?: "unknown"} vs ${allowed.joinToString(", ")}",
                    ),
                )
            }
        } else {
            val acceptedValues = if (isAudio) {
                val musicValues = stringList(music?.get("accepted_containers"))
                if (musicValues.isNotEmpty() || music?.containsKey("accepted_containers") == true) musicValues
                else delivery.acceptedContainers
            } else {
                delivery.acceptedContainers
            }
            val accepted: Set<String>? = if (acceptedValues.isEmpty()) null
            else normalizeList(acceptedValues) { normalizeContainer(it) ?: it.lowercase() }.toSet()
            if (accepted == null) {
                checks.add(skip("container", "${p.container}; $pid ${label}accepted_containers undocumented"))
            } else {
                val container = p.container
                checks.add(
                    check(
                        "container",
                        container != null && container in accepted,
                        "$container in $pid ${label}accepted_containers ${pyList(accepted.sorted())}",
                    ),
                )
            }
        }

        // 4. video_codec
        if (!isVideo) {
            checks.add(skip("video_codec", "not a video deliverable"))
        } else if (p.video == null) {
            checks.add(skip("video_codec", "no video stream"))
        } else {
            val codecsValues = delivery.videoCodecs
            val codecs: Set<String>? = if (codecsValues.isEmpty()) null
            else normalizeList(codecsValues) { normalizeCodec(it) ?: it.lowercase() }.toSet()
            if (codecs == null) {
                checks.add(skip("video_codec", "${p.video.codec}; $pid video_codecs undocumented"))
            } else {
                val codec = p.video.codec
                checks.add(
                    check("video_codec", codec != null && codec in codecs, "$codec in ${pyList(codecs.sorted())}"),
                )
            }
            if (p.video.codec == "h264") {
                val pix = p.video.pixFmt
                if (pix == null) {
                    checks.add(skip("pix_fmt", "h264 pix_fmt not observable via Android framework; host media verify authoritative"))
                } else {
                    checks.add(
                        check("pix_fmt", pix == "yuv420p", "h264 pix_fmt $pix (require yuv420p)"),
                    )
                }
            }
        }

        // 5. audio_codec
        if (isImage) {
            checks.add(skip("audio_codec", "not an audio deliverable"))
        } else if (p.audio == null) {
            checks.add(skip("audio_codec", "no audio stream"))
        } else {
            val codecsValues = if (isAudio) {
                val musicValues = stringList(music?.get("audio_codecs"))
                if (musicValues.isNotEmpty() || music?.containsKey("audio_codecs") == true) musicValues
                else delivery.audioCodecs
            } else {
                delivery.audioCodecs
            }
            val codecs: Set<String>? = if (codecsValues.isEmpty()) null
            else normalizeList(codecsValues) { normalizeCodec(it) ?: it.lowercase() }.toSet()
            if (codecs == null) {
                checks.add(skip("audio_codec", "${p.audio.codec}; $pid ${label}audio_codecs undocumented"))
            } else {
                val codec = p.audio.codec
                checks.add(
                    check(
                        "audio_codec",
                        codec != null && codec in codecs,
                        "$codec in $pid ${label}audio_codecs ${pyList(codecs.sorted())}",
                    ),
                )
            }
        }

        // 6. dimensions
        when {
            isImage -> {
                val w = p.imageWidth
                val h = p.imageHeight
                val tw = target.width
                val th = target.height
                if (tw == null || th == null) {
                    checks.add(skip("dimensions", "no target dimensions"))
                } else if (w == null || h == null) {
                    checks.add(check("dimensions", false, "image dimensions unavailable (target ${tw}x${th})"))
                } else {
                    checks.add(check("dimensions", w == tw && h == th, "${w}x${h} == target ${tw}x${th}"))
                }
            }
            isAudio -> checks.add(skip("dimensions", "audio deliverable has no video dimensions"))
            else -> {
                val tw = target.width
                val th = target.height
                if (tw == null || th == null) {
                    checks.add(skip("dimensions", "no target dimensions"))
                } else if (p.video == null) {
                    checks.add(skip("dimensions", "no video stream"))
                } else {
                    val w = p.video.displayWidth
                    val h = p.video.displayHeight
                    if (w == null || h == null) {
                        checks.add(check("dimensions", false, "video dimensions unavailable (target ${tw}x${th})"))
                    } else {
                        checks.add(check("dimensions", w == tw && h == th, "${w}x${h} == target ${tw}x${th}"))
                    }
                }
            }
        }

        // 7. duration
        if (isImage) {
            checks.add(skip("duration", "image deliverable has no duration"))
        } else {
            val d = p.duration
            checks.add(
                when {
                    d == null -> check("duration", false, "duration unavailable")
                    d < 0.0 -> check("duration", false, "${d}s is negative")
                    else -> check("duration", true, "${d}s")
                },
            )
        }

        // 8. bytes
        val size = p.size
        checks.add(
            when {
                size == null -> check("bytes", false, "bytes unavailable")
                size <= 0L -> check("bytes", false, "$size bytes")
                else -> check("bytes", true, "$size bytes")
            },
        )

        // 9. sample_rate
        if (isImage) {
            checks.add(skip("sample_rate", "image deliverable has no audio sample rate"))
        } else {
            val wantRate = when {
                isAudio -> target.sampleRate
                role == ROLE_MUSIC_WRAP -> target.sampleRate
                else -> null
            }
            when {
                wantRate == null -> checks.add(skip("sample_rate", "no sample_rate target for $role"))
                p.audio == null -> checks.add(skip("sample_rate", "no audio stream"))
                p.audio.sampleRate == null -> checks.add(check("sample_rate", false, "sample_rate unavailable"))
                else -> checks.add(
                    check(
                        "sample_rate",
                        p.audio.sampleRate == wantRate,
                        "${p.audio.sampleRate} == ${wantRate} Hz",
                    ),
                )
            }
        }

        // 10. channels
        if (isImage) {
            checks.add(skip("channels", "image deliverable has no audio channels"))
        } else {
            val wantChannels = when {
                isAudio -> target.channels
                role == ROLE_MUSIC_WRAP -> target.channels
                else -> null
            }
            when {
                wantChannels == null -> checks.add(
                    skip("channels", "${p.audio?.channels} channels; $pid music.channels undocumented"),
                )
                p.audio == null -> checks.add(skip("channels", "no audio stream"))
                p.audio.channels == null -> checks.add(check("channels", false, "channels unavailable"))
                else -> checks.add(
                    check(
                        "channels",
                        p.audio.channels == wantChannels,
                        "${p.audio.channels} channels == $pid music.channels $wantChannels",
                    ),
                )
            }
        }

        // 11. max_bytes
        val maxBytes = if (isImage) target.maxBytes else delivery.maxBytes
        if (maxBytes == null) {
            checks.add(skip("max_bytes", "$size bytes; $pid max_bytes unknown (null)"))
        } else {
            checks.add(
                check(
                    "max_bytes",
                    size != null && size <= maxBytes,
                    "$size <= $maxBytes bytes",
                ),
            )
        }

        // 12. max_duration_seconds
        if (isImage) {
            checks.add(skip("max_duration_seconds", "image deliverable has no duration limit"))
        } else {
            val maxDuration = delivery.maxDurationSeconds
                ?: if (role == ROLE_CLIP) target.maxSeconds else target.maxDurationSeconds
            if (maxDuration == null) {
                checks.add(skip("max_duration_seconds", "${p.duration}s; $pid max_duration_seconds unknown (null)"))
            } else {
                val d = p.duration
                checks.add(
                    check(
                        "max_duration_seconds",
                        d != null && d <= maxDuration,
                        "${d}s <= ${maxDuration}s",
                    ),
                )
            }
        }
        return checks
    }

    /** ytchan semantics: skipped checks count as ok; only an explicit fail rejects the media. */
    fun verifyVerdict(checks: List<Map<String, Any?>>): Boolean =
        checks.none { (it["status"] as? String)?.lowercase() == "fail" }
}
