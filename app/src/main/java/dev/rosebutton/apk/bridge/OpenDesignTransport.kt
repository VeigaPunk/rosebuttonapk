package dev.rosebutton.apk.bridge

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.StandardOpenOption
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

/** URL policy shared by transport, settings and probes. */
object OpenDesignUrls {
    const val DEFAULT_MEDIA_BASE_URL = "https://amr-link.open-design.ai/api/v1/media"
    const val DEFAULT_PUBLIC_CATALOG_URL = "https://amr-api.open-design.ai/api/v1/public/media/catalog"
    const val DEFAULT_HOST_RELAY_URL = "http://10.0.2.2:5189"
    const val DEFAULT_OPEN_DESIGN_MODEL = "gpt-image-2.6-flare"

    private val cleartextHosts = setOf("127.0.0.1", "localhost", "10.0.2.2", "::1")
    private val loopbackHosts = setOf("127.0.0.1", "localhost", "::1")

    /**
     * Validates a configured base URL or full endpoint URL: HTTPS for remote hosts, HTTP only
     * for loopback hosts and `10.0.2.2`; no userinfo, fragment, whitespace, control chars, `..`
     * segments, or query when [allowQuery] is false. Returns the URL without a trailing slash.
     */
    fun validateBaseUrl(raw: String, field: String = "URL", allowQuery: Boolean = false): String {
        if (raw.isEmpty()) invalid("$field is required")
        if (raw.any { it.isWhitespace() || it.isISOControl() }) invalid("$field contains whitespace or control characters")
        if (raw.contains('\\')) invalid("$field is not a valid URL")
        val uri = try {
            URI(raw)
        } catch (_: Exception) {
            invalid("$field is not a valid URL")
        }
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: invalid("$field must be an absolute URL")
        if (scheme != "https" && scheme != "http") invalid("$field must use HTTPS (or loopback HTTP)")
        if (uri.rawUserInfo != null) invalid("$field must not include credentials")
        if (uri.rawFragment != null || raw.contains('#')) invalid("$field must not include a fragment")
        if (!allowQuery && (uri.rawQuery != null || raw.contains('?'))) invalid("$field must not include a query")
        val host = normalizeHost(uri.host) ?: invalid("$field must include a valid host")
        if (host.isEmpty()) invalid("$field must include a valid host")
        if (uri.port != -1 && (uri.port < 1 || uri.port > 65535)) invalid("$field has an invalid port")
        if (scheme == "http" && host !in cleartextHosts) invalid("$field must use HTTPS for remote hosts")
        if (scheme == "https" && uri.host == null) invalid("$field must include a valid host")
        val path = uri.rawPath ?: ""
        if (path.isNotEmpty()) {
            for (segment in path.split('/')) {
                if (segment.isEmpty()) continue
                if (isTraversalSegment(segment)) invalid("$field must not contain path traversal")
            }
        }
        val trimmed = raw.trimEnd('/')
        return if (trimmed.isEmpty()) raw else trimmed
    }

    /** Validates a request or signed-asset URL. Query strings are allowed but never logged. */
    fun validateRequestUrl(raw: String, field: String = "URL"): String {
        if (raw.isEmpty()) invalid("$field is required")
        return validateUrlInternal(raw, field, allowQuery = true)
    }

    /**
     * Signed asset URLs are stricter than general API URLs: only HTTPS remote hosts, or loopback
     * HTTP when the configured API base itself is loopback (e.g. localhost mock/relay).
     * `10.0.2.2` is never accepted for signed assets.
     */
    fun validateSignedAssetUrl(raw: String, baseUrl: String, field: String = "asset URL"): String {
        val validated = validateRequestUrl(raw, field)
        val uri = try {
            URI(validated)
        } catch (_: Exception) {
            invalid("$field is not a valid URL")
        }
        if (uri.scheme?.lowercase(Locale.ROOT) == "http") {
            val host = normalizeHost(uri.host) ?: invalid("$field must include a valid host")
            val baseHost = normalizeHost(URI(baseUrl).host)
            if (!isLoopbackHost(host) || baseHost == null || !isLoopbackHost(baseHost)) {
                invalid("$field must use HTTPS for remote hosts")
            }
        }
        return validated
    }

    private fun validateUrlInternal(raw: String, field: String, allowQuery: Boolean): String {
        if (raw.any { it.isWhitespace() || it.isISOControl() }) invalid("$field contains whitespace or control characters")
        if (raw.contains('\\')) invalid("$field is not a valid URL")
        val uri = try {
            URI(raw)
        } catch (_: Exception) {
            invalid("$field is not a valid URL")
        }
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: invalid("$field must be an absolute URL")
        if (scheme != "https" && scheme != "http") invalid("$field must use HTTPS (or loopback HTTP)")
        if (uri.rawUserInfo != null) invalid("$field must not include credentials")
        if (uri.rawFragment != null || raw.contains('#')) invalid("$field must not include a fragment")
        if (!allowQuery && (uri.rawQuery != null || raw.contains('?'))) invalid("$field must not include a query")
        val host = normalizeHost(uri.host) ?: invalid("$field must include a valid host")
        if (host.isEmpty()) invalid("$field must include a valid host")
        if (uri.port != -1 && (uri.port < 1 || uri.port > 65535)) invalid("$field has an invalid port")
        if (scheme == "http" && host !in cleartextHosts) invalid("$field must use HTTPS for remote hosts")
        val path = uri.rawPath ?: ""
        if (path.isNotEmpty()) {
            for (segment in path.split('/')) {
                if (segment.isEmpty()) continue
                if (isTraversalSegment(segment)) invalid("$field must not contain path traversal")
            }
        }
        return raw
    }

    private fun isTraversalSegment(segment: String): Boolean {
        val decoded = percentDecodeRepeatedly(segment) ?: return true
        if (decoded == "." || decoded == "..") return true
        if (decoded.any { it.isISOControl() }) return true
        if (decoded.contains('/') || decoded.contains('\\')) return true
        return decoded.split('/', '\\').any { it == "." || it == ".." }
    }

    /** Decodes all `%XX` escapes until stable, capped at 4 iterations; null if still unstable. */
    private fun percentDecodeRepeatedly(segment: String): String? {
        var current = segment
        repeat(4) {
            val next = percentDecodeAll(current)
            if (next == current) return current
            current = next
        }
        return if (percentDecodeAll(current) == current) current else null
    }

    private fun percentDecodeAll(segment: String): String {
        if (!segment.contains('%')) return segment
        val sb = StringBuilder(segment.length)
        var i = 0
        while (i < segment.length) {
            if (segment[i] == '%' && i + 2 < segment.length) {
                val code = hexByte(segment, i + 1)
                if (code != null) {
                    sb.append(code.toChar())
                    i += 3
                    continue
                }
            }
            sb.append(segment[i])
            i++
        }
        return sb.toString()
    }

    private fun hexByte(text: String, offset: Int): Int? {
        var value = 0
        for (i in 0 until 2) {
            val ch = text[offset + i]
            val digit = when (ch) {
                in '0'..'9' -> ch - '0'
                in 'a'..'f' -> ch - 'a' + 10
                in 'A'..'F' -> ch - 'A' + 10
                else -> return null
            }
            value = value * 16 + digit
        }
        return value
    }

    fun normalizeHost(raw: String?): String? {
        val h = raw?.trim()?.lowercase(Locale.ROOT) ?: return null
        if (h.isEmpty()) return null
        if (h.contains('@') || h.contains('/') || h.contains('\\')) return null
        return if (h.startsWith("[") && h.endsWith("]")) h.substring(1, h.length - 1) else h
    }

    fun isLoopbackHost(host: String): Boolean = normalizeHost(host) in loopbackHosts

    fun isCleartextHost(host: String): Boolean = normalizeHost(host) in cleartextHosts

    /** Canonical `scheme://host:effective_port` used for origin-restricted Authorization. */
    fun origin(raw: String): String {
        val uri = try {
            URI(raw)
        } catch (_: Exception) {
            invalid("invalid URL")
        }
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: invalid("invalid URL")
        val host = normalizeHost(uri.host) ?: invalid("invalid URL")
        val port = if (uri.port == -1) (if (scheme == "https") 443 else 80) else uri.port
        val hostPart = if (host.contains(':')) "[$host]" else host
        return "$scheme://$hostPart:$port"
    }

    fun sameOrigin(a: String, b: String): Boolean = try {
        origin(a) == origin(b)
    } catch (_: Exception) {
        false
    }

    fun resolveRedirect(currentUrl: String, location: String): String {
        if (location.isBlank() || location.any { it.isWhitespace() || it.isISOControl() }) invalid("redirect target is not allowed")
        val base = try {
            URI(currentUrl)
        } catch (_: Exception) {
            invalid("invalid URL")
        }
        val resolved = try {
            base.resolve(location).toString()
        } catch (_: Exception) {
            invalid("redirect target is not allowed")
        }
        return validateRequestUrl(resolved, "redirect target")
    }
}

class OpenDesignHttpRequest(
    val method: String,
    val url: String,
    val body: ByteArray? = null,
    val headers: Map<String, String> = emptyMap(),
    val authenticate: Boolean = false,
    val connectTimeoutMs: Int = OpenDesignTransport.DEFAULT_CONNECT_TIMEOUT_MS,
    val readTimeoutMs: Int = OpenDesignTransport.DEFAULT_READ_TIMEOUT_MS,
    /** Optional absolute wall-clock budget covering connect, headers, redirects and body reads. */
    val maxDurationMs: Long? = null,
    val maxResponseBytes: Long = OpenDesignTransport.MAX_JSON_BYTES,
    val followSingleRedirectWithoutAuth: Boolean = false,
    val submit: Boolean = false,
    /** Optional caller-supplied fresh Idempotency-Key for a POST; otherwise one is generated. */
    val idempotencyKey: String? = null,
) {
    override fun toString(): String = "OpenDesignHttpRequest(method=$method, authenticate=$authenticate, bytes=${body?.size ?: 0})"

    companion object {
        /** Free read-only probe request: 2 s connect/read timeout, 64 KiB body cap, no retries. */
        fun probe(
            url: String,
            headers: Map<String, String> = emptyMap(),
            authenticate: Boolean = false,
        ): OpenDesignHttpRequest = OpenDesignHttpRequest(
            method = "GET",
            url = url,
            headers = headers,
            authenticate = authenticate,
            connectTimeoutMs = OpenDesignTransport.PROBE_TIMEOUT_MS,
            readTimeoutMs = OpenDesignTransport.PROBE_TIMEOUT_MS,
            maxResponseBytes = OpenDesignTransport.MAX_ERROR_BYTES,
        )
    }
}

class OpenDesignHttpResponse(
    val status: Int,
    val body: ByteArray,
    val contentType: String? = null,
    val contentLength: Long? = null,
    val location: String? = null,
    val redirectsFollowed: Int = 0,
) {
    fun bodyText(): String = String(body, Charsets.UTF_8)

    override fun toString(): String = "OpenDesignHttpResponse(status=$status, bytes=${body.size}, redirects=$redirectsFollowed)"
}

data class OpenDesignDownloadResult(
    val mime: String,
    val bytes: Long,
    val sha256: String,
    val width: Int?,
    val height: Int?,
    val durationSeconds: Double? = null,
)

interface OpenDesignTransport {
    fun execute(request: OpenDesignHttpRequest): OpenDesignHttpResponse

    /** Downloads a signed asset URL without Authorization into [dest] atomically (no overwrite). */
    fun download(
        request: OpenDesignHttpRequest,
        dest: File,
        maxBytes: Long = MAX_IMAGE_BYTES,
    ): OpenDesignDownloadResult

    /** Signed asset download generalized by store kind (image|video|audio|asset|auto). */
    fun downloadAsset(
        request: OpenDesignHttpRequest,
        dest: File,
        maxBytes: Long,
        kind: String,
    ): OpenDesignDownloadResult = download(request, dest, maxBytes)

    /** Signed upload PUT (no Authorization, no Idempotency-Key). */
    fun upload(request: OpenDesignHttpRequest, source: File, maxBytes: Long): OpenDesignHttpResponse {
        if (source.length() > maxBytes) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "reference exceeds size limit")
        val bytes = source.readBytes()
        val copy = OpenDesignHttpRequest(
            method = request.method,
            url = request.url,
            body = bytes,
            headers = request.headers,
            authenticate = request.authenticate,
            connectTimeoutMs = request.connectTimeoutMs,
            readTimeoutMs = request.readTimeoutMs,
            maxDurationMs = request.maxDurationMs,
            maxResponseBytes = request.maxResponseBytes,
            followSingleRedirectWithoutAuth = request.followSingleRedirectWithoutAuth,
            submit = request.submit,
            idempotencyKey = request.idempotencyKey,
        )
        return execute(copy)
    }

    /** Authenticated API content download with at most one redirect dropping Authorization. */
    fun downloadContent(
        request: OpenDesignHttpRequest,
        dest: File,
        maxBytes: Long,
        kind: String,
    ): OpenDesignDownloadResult {
        if (request.authenticate) {
            throw OpenDesignException(OpenDesignCodes.API_ERROR, "content download is unsupported by this transport")
        }
        return downloadAsset(request, dest, maxBytes, kind)
    }

    companion object {
        const val DEFAULT_CONNECT_TIMEOUT_MS = 10_000
        const val DEFAULT_READ_TIMEOUT_MS = 30_000
        const val PROBE_TIMEOUT_MS = 2_000
        const val MAX_JSON_BYTES = 16L * 1024 * 1024
        const val MAX_ERROR_BYTES = 64L * 1024
        const val MAX_IMAGE_BYTES = 256L * 1024 * 1024
        const val MAX_VIDEO_BYTES = 512L * 1024 * 1024
        const val MAX_AUDIO_BYTES = 64L * 1024 * 1024
        const val MAX_ASSET_BYTES = 512L * 1024 * 1024
    }
}

object OpenDesignImages {
    const val PREFIX_BYTES = 256 * 1024

    fun sniffMime(prefix: ByteArray): String? {
        if (prefix.size >= 8 &&
            prefix[0] == 0x89.toByte() && prefix[1] == 0x50.toByte() && prefix[2] == 0x4E.toByte() && prefix[3] == 0x47.toByte() &&
            prefix[4] == 0x0D.toByte() && prefix[5] == 0x0A.toByte() && prefix[6] == 0x1A.toByte() && prefix[7] == 0x0A.toByte()
        ) return "image/png"
        if (prefix.size >= 3 && prefix[0] == 0xFF.toByte() && prefix[1] == 0xD8.toByte() && prefix[2] == 0xFF.toByte()) return "image/jpeg"
        if (prefix.size >= 12 &&
            prefix[0] == 'R'.code.toByte() && prefix[1] == 'I'.code.toByte() && prefix[2] == 'F'.code.toByte() && prefix[3] == 'F'.code.toByte() &&
            prefix[8] == 'W'.code.toByte() && prefix[9] == 'E'.code.toByte() && prefix[10] == 'B'.code.toByte() && prefix[11] == 'P'.code.toByte()
        ) return "image/webp"
        return null
    }

    fun dimensions(mime: String, prefix: ByteArray): ImageDimensions? = when (mime) {
        "image/png" -> pngDimensions(prefix)
        "image/jpeg" -> jpegDimensions(prefix)
        "image/webp" -> webpDimensions(prefix)
        else -> null
    }

    data class ImageDimensions(val width: Int, val height: Int)

    private fun u8(b: ByteArray, i: Int): Int = b[i].toInt() and 0xFF

    private fun u16be(b: ByteArray, i: Int): Int = (u8(b, i) shl 8) or u8(b, i + 1)

    private fun u24le(b: ByteArray, i: Int): Int = u8(b, i) or (u8(b, i + 1) shl 8) or (u8(b, i + 2) shl 16)

    private fun u32be(b: ByteArray, i: Int): Long =
        (u8(b, i).toLong() shl 24) or (u8(b, i + 1).toLong() shl 16) or (u8(b, i + 2).toLong() shl 8) or u8(b, i + 3).toLong()

    private fun pngDimensions(prefix: ByteArray): ImageDimensions? {
        if (prefix.size < 24) return null
        if (prefix[12] != 'I'.code.toByte() || prefix[13] != 'H'.code.toByte() || prefix[14] != 'D'.code.toByte() || prefix[15] != 'R'.code.toByte()) return null
        val w = u32be(prefix, 16)
        val h = u32be(prefix, 20)
        if (w <= 0 || h <= 0 || w > Int.MAX_VALUE || h > Int.MAX_VALUE) return null
        return ImageDimensions(w.toInt(), h.toInt())
    }

    private fun jpegDimensions(prefix: ByteArray): ImageDimensions? {
        if (prefix.size < 4) return null
        var i = 2
        val n = prefix.size
        while (i + 1 < n) {
            if (u8(prefix, i) != 0xFF) {
                i++
                continue
            }
            while (i < n && u8(prefix, i) == 0xFF) i++
            if (i >= n) break
            val marker = u8(prefix, i)
            i++
            if (marker == 0xD9 || marker == 0xDA) break
            if (marker == 0x01 || marker in 0xD0..0xD8) continue
            if (i + 2 > n) break
            val len = u16be(prefix, i)
            if (len < 2) break
            if (marker in jpegSofMarkers) {
                if (i + 7 > n) break
                val h = u16be(prefix, i + 3)
                val w = u16be(prefix, i + 5)
                if (w <= 0 || h <= 0) return null
                return ImageDimensions(w, h)
            }
            i += len
        }
        return null
    }

    private val jpegSofMarkers = setOf(
        0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF,
    )

    private fun webpDimensions(prefix: ByteArray): ImageDimensions? {
        if (prefix.size < 16) return null
        val chunk = String(prefix, 12, 4, Charsets.US_ASCII)
        return when (chunk) {
            "VP8X" -> {
                if (prefix.size < 30) return null
                val w = 1 + u24le(prefix, 24)
                val h = 1 + u24le(prefix, 27)
                if (w <= 0 || h <= 0) null else ImageDimensions(w, h)
            }
            "VP8L" -> {
                if (prefix.size < 25) return null
                if (u8(prefix, 20) != 0x2F) return null
                val bits = u8(prefix, 21) or (u8(prefix, 22) shl 8) or (u8(prefix, 23) shl 16) or (u8(prefix, 24) shl 24)
                val w = 1 + (bits and 0x3FFF)
                val h = 1 + ((bits ushr 14) and 0x3FFF)
                if (w <= 0 || h <= 0) null else ImageDimensions(w, h)
            }
            "VP8 " -> {
                if (prefix.size < 30) return null
                if (u8(prefix, 23) != 0x9D || u8(prefix, 24) != 0x01 || u8(prefix, 25) != 0x2A) return null
                val w = u16be(prefix, 26) and 0x3FFF
                val h = u16be(prefix, 28) and 0x3FFF
                if (w <= 0 || h <= 0) null else ImageDimensions(w, h)
            }
            else -> null
        }
    }
}

/** Generalized media sniffing, probing and validation shared by wire, transport and store. */
object OpenDesignMedia {
    const val PREFIX_BYTES = 256 * 1024

    data class MediaInfo(
        val mime: String,
        val width: Int?,
        val height: Int?,
        val durationSeconds: Double?,
    )

    private fun ascii(prefix: ByteArray, start: Int, end: Int): String =
        String(prefix, start, end - start, Charsets.ISO_8859_1)

    private fun u8(b: ByteArray, i: Int): Int = b[i].toInt() and 0xFF

    private fun u32le(b: ByteArray, i: Int): Long =
        u8(b, i).toLong() or (u8(b, i + 1).toLong() shl 8) or (u8(b, i + 2).toLong() shl 16) or (u8(b, i + 3).toLong() shl 24)

    private fun u32be(b: ByteArray, i: Int): Long =
        (u8(b, i).toLong() shl 24) or (u8(b, i + 1).toLong() shl 16) or (u8(b, i + 2).toLong() shl 8) or u8(b, i + 3).toLong()

    fun sniffMime(prefix: ByteArray): String? {
        OpenDesignImages.sniffMime(prefix)?.let { return it }
        if (prefix.size >= 6 && ascii(prefix, 0, 6).let { it == "GIF87a" || it == "GIF89a" }) return "image/gif"
        if (prefix.size >= 2 && ascii(prefix, 0, 2) == "BM") return "image/bmp"
        if (prefix.size >= 12 && ascii(prefix, 4, 8) == "ftyp") {
            return if (ascii(prefix, 8, 12) == "qt  ") "video/quicktime" else "video/mp4"
        }
        if (prefix.size >= 4 && u8(prefix, 0) == 0x1A && u8(prefix, 1) == 0x45 && u8(prefix, 2) == 0xDF && u8(prefix, 3) == 0xA3) {
            return "video/webm"
        }
        if (prefix.size >= 12 && ascii(prefix, 0, 4) == "RIFF" && ascii(prefix, 8, 12) == "WAVE") return "audio/wav"
        if (prefix.size >= 3 && ascii(prefix, 0, 3) == "ID3") return "audio/mpeg"
        if (prefix.size >= 4 && ascii(prefix, 0, 4) == "OggS") return "audio/ogg"
        if (prefix.size >= 4 && ascii(prefix, 0, 4) == "fLaC") return "audio/flac"
        if (prefix.size >= 2 && u8(prefix, 0) == 0xFF) {
            val b1 = u8(prefix, 1)
            if ((b1 and 0xF6) == 0xF0) return "audio/aac"
            if ((b1 and 0xE0) == 0xE0) return "audio/mpeg"
        }
        if (prefix.size >= 4 && ascii(prefix, 0, 4) == "glTF") return "model/gltf-binary"
        if (prefix.size >= 4 && u8(prefix, 0) == 0x50 && u8(prefix, 1) == 0x4B && u8(prefix, 2) == 0x03 && u8(prefix, 3) == 0x04) {
            return "model/vnd.usdz+zip"
        }
        val text = String(prefix, Charsets.UTF_8)
        val trimmed = text.trimStart()
        if (trimmed.startsWith("Kaydara FBX Binary") || trimmed.startsWith("; FBX")) return "model/fbx"
        if (trimmed.startsWith("solid")) return "model/stl"
        if (trimmed.startsWith("{")) {
            if (trimmed.contains("\"asset\"") || trimmed.contains("\"version\"")) return "model/gltf+json"
        }
        val lines = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.take(8).toList()
        if (lines.isNotEmpty()) {
            val objPrefixes = listOf("v ", "o ", "g ", "mtllib ", "usemtl ", "f ", "#", "vn ", "vt ", "s ")
            if (lines.any { line -> objPrefixes.any { line.startsWith(it) } }) return "model/obj"
        }
        return null
    }

    fun matchesKind(kind: String, mime: String): Boolean = when (kind) {
        "image" -> mime.startsWith("image/")
        "video" -> mime.startsWith("video/")
        "audio" -> mime.startsWith("audio/")
        "asset" -> mime.startsWith("model/") || mime == "application/zip"
        "auto" -> mime.startsWith("image/") || mime.startsWith("video/") || mime.startsWith("audio/") ||
            mime.startsWith("model/") || mime == "application/zip"
        else -> false
    }

    fun modalityOfMime(mime: String): String? = when {
        mime.startsWith("image/") -> "image"
        mime.startsWith("video/") -> "video"
        mime.startsWith("audio/") -> "audio"
        mime.startsWith("model/") || mime == "application/zip" -> "asset"
        else -> null
    }

    fun probeFile(file: File, kind: String): MediaInfo? {
        val prefix = GeneratedImageStore.sniffFilePrefix(file, PREFIX_BYTES) ?: return null
        val mime = sniffMime(prefix) ?: return null
        if (!matchesKind(kind, mime)) return null
        if (mime.startsWith("image/")) {
            val dims = OpenDesignImages.dimensions(mime, prefix)
            return MediaInfo(mime, dims?.width, dims?.height, null)
        }
        var width: Int? = null
        var height: Int? = null
        var duration: Double? = null
        when (mime) {
            "audio/wav" -> duration = wavDuration(prefix)
            "audio/flac" -> duration = flacDuration(prefix)
            "video/mp4", "video/quicktime" -> {
                val mp4 = probeMp4(file)
                width = mp4?.width
                height = mp4?.height
                duration = mp4?.durationSeconds
            }
        }
        return MediaInfo(mime, width, height, duration)
    }

    private fun wavDuration(prefix: ByteArray): Double? {
        if (prefix.size < 12) return null
        var i = 12
        var byteRate = 0L
        var dataSize = -1L
        while (i + 8 <= prefix.size) {
            val id = ascii(prefix, i, i + 4)
            val size = u32le(prefix, i + 4)
            val body = i + 8
            if (id == "fmt " && body + 16 <= prefix.size) {
                byteRate = u32le(prefix, body + 8)
            } else if (id == "data") {
                dataSize = size
                break
            }
            if (size < 0 || body + size <= i) break
            val next = body + size
            i = if (next > prefix.size) prefix.size else next.toInt()
        }
        if (byteRate <= 0 || dataSize < 0) return null
        return dataSize.toDouble() / byteRate.toDouble()
    }

    private fun flacDuration(prefix: ByteArray): Double? {
        if (prefix.size < 26 || ascii(prefix, 0, 4) != "fLaC") return null
        val blockType = u8(prefix, 4) and 0x7F
        if (blockType != 0) return null
        val base = 8 + 10
        if (prefix.size < base + 8) return null
        val b0 = u8(prefix, base)
        val b1 = u8(prefix, base + 1)
        val b2 = u8(prefix, base + 2)
        val sampleRate = (b0 shl 12) or (b1 shl 4) or (b2 ushr 4)
        if (sampleRate <= 0) return null
        var total = ((b2 and 0x0F).toLong() shl 32)
        for (i in 3..6) total = (total shl 8) or u8(prefix, base + i).toLong()
        total = (total shl 4) or (u8(prefix, base + 7).toLong() ushr 4)
        if (total <= 0L) return null
        return total.toDouble() / sampleRate.toDouble()
    }

    private data class Mp4Info(val width: Int?, val height: Int?, val durationSeconds: Double?)

    private fun probeMp4(file: File): Mp4Info? {
        return try {
            RandomAccessFile(file, "r").use { raf ->
                val length = raf.length()
                var pos = 0L
                var moov: ByteArray? = null
                var guard = 0
                while (pos + 8 <= length && guard++ < 4096) {
                    raf.seek(pos)
                    val size32 = raf.readInt().toLong() and 0xFFFFFFFFL
                    val type = ByteArray(4).also { raf.readFully(it) }.toString(Charsets.ISO_8859_1)
                    var header = 8L
                    var size = size32
                    if (size32 == 1L) {
                        if (pos + 16 > length) break
                        size = raf.readLong()
                        header = 16L
                    } else if (size32 == 0L) {
                        size = length - pos
                    }
                    if (size < header || pos + size > length) break
                    if (type == "moov") {
                        val bodyLen = (size - header).coerceAtMost(16L * 1024 * 1024).toInt()
                        val bytes = ByteArray(bodyLen)
                        raf.readFully(bytes)
                        moov = bytes
                        break
                    }
                    pos += size
                }
                val bytes = moov ?: return null
                parseMoov(bytes)
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun parseMoov(moov: ByteArray): Mp4Info? {
        var duration: Double? = null
        var width: Int? = null
        var height: Int? = null
        fun walk(start: Int, end: Int, depth: Int) {
            if (depth > 4) return
            var i = start
            while (i + 8 <= end) {
                val size = u32be(moov, i)
                if (size < 8 || i + size > end) break
                val type = ascii(moov, i + 4, i + 8)
                val bodyStart = i + 8
                val bodyEnd = (i + size).toInt()
                when (type) {
                    "mvhd" -> {
                        if (bodyStart + 4 <= bodyEnd) {
                            val version = u8(moov, bodyStart)
                            if (version == 1 && bodyStart + 32 <= bodyEnd) {
                                val timescale = u32be(moov, bodyStart + 20)
                                val dur = readU64be(moov, bodyStart + 24)
                                if (timescale > 0 && dur > 0) duration = dur.toDouble() / timescale.toDouble()
                            } else if (version == 0 && bodyStart + 20 <= bodyEnd) {
                                val timescale = u32be(moov, bodyStart + 12)
                                val dur = u32be(moov, bodyStart + 16)
                                if (timescale > 0 && dur > 0) duration = dur.toDouble() / timescale.toDouble()
                            }
                        }
                    }
                    "trak" -> walk(bodyStart, bodyEnd, depth + 1)
                    "tkhd" -> {
                        if (bodyStart + 4 <= bodyEnd) {
                            val version = u8(moov, bodyStart)
                            val offset = if (version == 1) 88 else 76
                            if (bodyStart + offset + 8 <= bodyEnd) {
                                val w = u32be(moov, bodyStart + offset)
                                val h = u32be(moov, bodyStart + offset + 4)
                                val pw = (w ushr 16).toInt()
                                val ph = (h ushr 16).toInt()
                                if (pw > 0 && ph > 0 && width == null) {
                                    width = pw
                                    height = ph
                                }
                            }
                        }
                    }
                }
                i = bodyEnd
            }
        }
        walk(0, moov.size, 0)
        if (duration == null && width == null && height == null) return null
        return Mp4Info(width, height, duration)
    }

    private fun readU64be(b: ByteArray, i: Int): Long {
        var v = 0L
        for (k in 0 until 8) v = (v shl 8) or u8(b, i + k).toLong()
        return v
    }
}

/**
 * Real `HttpURLConnection` transport with strict URL policy, origin-restricted Authorization,
 * manual redirects, fresh POST Idempotency-Key values, bounded reads, and atomic image writes.
 */
class HttpUrlConnectionTransport(
    baseUrl: String = OpenDesignUrls.DEFAULT_MEDIA_BASE_URL,
    private val apiKey: String? = null,
) : OpenDesignTransport {
    private val baseUrl: String = OpenDesignUrls.validateBaseUrl(baseUrl, "openDesign.baseUrl")
    private val baseOrigin: String = OpenDesignUrls.origin(this.baseUrl)
    private val activeKey: String? = apiKey?.takeIf { it.isNotEmpty() }

    override fun execute(request: OpenDesignHttpRequest): OpenDesignHttpResponse {
        val method = request.method.uppercase(Locale.ROOT)
        if (!OpenDesignWire.allowedMethod(method)) invalid("unsupported HTTP method")
        if (method == "POST" && request.body == null) invalid("POST requires a request body")
        if (method == "PUT" && request.body == null) invalid("PUT requires a request body")
        if (method == "GET" && request.body != null && request.body.isNotEmpty()) invalid("GET must not include a body")
        val url = OpenDesignUrls.validateRequestUrl(request.url)
        if (!activeKey.isNullOrEmpty()) {
            if (url.contains(activeKey)) invalid("input contains the active credential")
            if (request.body != null && String(request.body, Charsets.UTF_8).contains(activeKey)) {
                invalid("input contains the active credential")
            }
        }
        val timeoutLimit = 120_000
        val connect = request.connectTimeoutMs.coerceIn(1, timeoutLimit)
        val read = request.readTimeoutMs.coerceIn(1, timeoutLimit)
        val maxBytes = request.maxResponseBytes.coerceIn(1L, OpenDesignTransport.MAX_JSON_BYTES)
        val deadlineNanos = request.maxDurationMs?.let { System.nanoTime() + it.coerceAtLeast(1L) * 1_000_000L }
        return perform(
            method = method,
            url = url,
            headers = request.headers,
            body = request.body,
            authenticate = request.authenticate,
            follow = request.followSingleRedirectWithoutAuth,
            hops = 0,
            connectTimeoutMs = connect,
            readTimeoutMs = read,
            maxResponseBytes = maxBytes,
            submit = request.submit || method == "POST",
            deadlineNanos = deadlineNanos,
            idempotencyKey = request.idempotencyKey,
        )
    }

    private fun perform(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: ByteArray?,
        authenticate: Boolean,
        follow: Boolean,
        hops: Int,
        connectTimeoutMs: Int,
        readTimeoutMs: Int,
        maxResponseBytes: Long,
        submit: Boolean,
        deadlineNanos: Long? = null,
        idempotencyKey: String? = null,
    ): OpenDesignHttpResponse {
        fun deadlineExpired(): Boolean = deadlineNanos?.let { System.nanoTime() >= it } ?: false
        fun remainingMs(): Long? = deadlineNanos?.let { ((it - System.nanoTime()) / 1_000_000L) }
        fun cappedTimeout(limitMs: Int): Int {
            val remaining = remainingMs() ?: return limitMs
            if (remaining <= 0L) throw OpenDesignException(OpenDesignCodes.TIMEOUT, "request timed out")
            return minOf(limitMs.toLong(), maxOf(1L, remaining)).toInt()
        }
        var connection: HttpURLConnection? = null
        try {
            val conn = URL(url).openConnection() as HttpURLConnection
            connection = conn
            conn.instanceFollowRedirects = false
            conn.connectTimeout = cappedTimeout(connectTimeoutMs)
            conn.readTimeout = cappedTimeout(readTimeoutMs)
            conn.useCaches = false
            conn.requestMethod = method
            for ((name, value) in headers) {
                if (isForbiddenHeader(name)) continue
                conn.setRequestProperty(name, value)
            }
            val attachAuth = authenticate && !activeKey.isNullOrEmpty() &&
                OpenDesignUrls.sameOrigin(url, baseOrigin.ifEmpty { baseUrl })
            if (attachAuth) conn.setRequestProperty("Authorization", "Bearer $activeKey")
            if (method == "POST" && body != null) {
                if (conn.getRequestProperty("Content-Type") == null) conn.setRequestProperty("Content-Type", "application/json")
                val requestKey = idempotencyKey?.takeIf { Regex("^[A-Za-z0-9._-]{1,128}$").matches(it) }
                    ?: UUID.randomUUID().toString()
                conn.setRequestProperty("Idempotency-Key", requestKey)
                conn.doOutput = true
                conn.setFixedLengthStreamingMode(body.size.toLong())
            } else if (method == "PUT" && body != null) {
                if (conn.getRequestProperty("Content-Type") == null) conn.setRequestProperty("Content-Type", "application/octet-stream")
                conn.doOutput = true
                conn.setFixedLengthStreamingMode(body.size.toLong())
            }
            conn.connect()
            if ((method == "POST" || method == "PUT") && body != null) {
                conn.outputStream.use { it.write(body) }
            }
            conn.readTimeout = cappedTimeout(readTimeoutMs)
            val status = conn.responseCode
            val contentType = conn.contentType
            val contentLength = conn.getHeaderField("Content-Length")?.trim()?.toLongOrNull()
            if (status in redirectStatuses) {
                val location = conn.getHeaderField("Location")
                if (follow && hops == 0 && method == "GET" && body == null && !location.isNullOrBlank()) {
                    val resolved = OpenDesignUrls.resolveRedirect(url, location)
                    return perform(
                        method = "GET",
                        url = resolved,
                        headers = headers,
                        body = null,
                        authenticate = false,
                        follow = false,
                        hops = 1,
                        connectTimeoutMs = connectTimeoutMs,
                        readTimeoutMs = readTimeoutMs,
                        maxResponseBytes = maxResponseBytes,
                        submit = false,
                        deadlineNanos = deadlineNanos,
                        idempotencyKey = null,
                    )
                }
                return OpenDesignHttpResponse(status, ByteArray(0), contentType, contentLength, location, hops)
            }
            val success = status in 200..299
            val limit = if (success) maxResponseBytes else minOf(OpenDesignTransport.MAX_ERROR_BYTES, maxResponseBytes)
            if (success && contentLength != null && contentLength > maxResponseBytes) {
                throw OpenDesignException(OpenDesignCodes.API_ERROR, "oversized API response", status = status)
            }
            val stream = if (success) conn.inputStream else (conn.errorStream ?: runCatching { conn.inputStream }.getOrNull())
            val out = ByteArrayOutputStream()
            if (stream != null) {
                stream.use { input ->
                    val buf = ByteArray(8192)
                    var total = 0L
                    while (true) {
                        conn.readTimeout = cappedTimeout(readTimeoutMs)
                        val n = input.read(buf)
                        if (n <= 0) break
                        if (!success) {
                            val remaining = limit - total
                            if (remaining <= 0) break
                            val take = minOf(n.toLong(), remaining).toInt()
                            out.write(buf, 0, take)
                            total += take
                            if (take < n) break
                        } else {
                            total += n
                            if (total > limit) {
                                throw OpenDesignException(OpenDesignCodes.API_ERROR, "oversized API response", status = status)
                            }
                            out.write(buf, 0, n)
                        }
                    }
                }
            }
            return OpenDesignHttpResponse(status, out.toByteArray(), contentType, contentLength, null, hops)
        } catch (e: OpenDesignException) {
            throw e
        } catch (e: SocketTimeoutException) {
            if (deadlineExpired()) throw OpenDesignException(OpenDesignCodes.TIMEOUT, "request timed out")
            throw OpenDesignWire.mapNetworkError(timedOut = true, submit = submit)
        } catch (e: IOException) {
            if (deadlineExpired()) throw OpenDesignException(OpenDesignCodes.TIMEOUT, "request timed out")
            throw OpenDesignWire.mapNetworkError(timedOut = false, submit = submit)
        } catch (e: IllegalArgumentException) {
            invalid("invalid URL")
        } finally {
            connection?.disconnect()
        }
    }

    override fun download(request: OpenDesignHttpRequest, dest: File, maxBytes: Long): OpenDesignDownloadResult =
        downloadAsset(request, dest, maxBytes, "image")

    override fun downloadAsset(request: OpenDesignHttpRequest, dest: File, maxBytes: Long, kind: String): OpenDesignDownloadResult {
        val method = request.method.uppercase(Locale.ROOT)
        if (method != "GET") invalid("asset download must be GET")
        val url = OpenDesignUrls.validateSignedAssetUrl(request.url, baseUrl)
        if (!activeKey.isNullOrEmpty() && url.contains(activeKey)) invalid("input contains the active credential")
        val limit = maxBytes.coerceIn(1L, OpenDesignKinds.maxBytes(kind))
        val target = dest.absoluteFile.toPath()
        if (Files.exists(target, java.nio.file.LinkOption.NOFOLLOW_LINKS)) assetError("refusing to overwrite an existing file")
        val parent = target.parent ?: assetError("invalid output path")
        val messageKind = if (kind == "image") "image" else if (kind == "auto") "media" else kind
        try {
            Files.createDirectories(parent)
        } catch (_: IOException) {
            assetError("cannot write $messageKind")
        }
        val tmp = parent.resolve(".${target.fileName}.${UUID.randomUUID()}.tmp")
        var connection: HttpURLConnection? = null
        try {
            val conn = URL(url).openConnection() as HttpURLConnection
            connection = conn
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.requestMethod = "GET"
            conn.connectTimeout = request.connectTimeoutMs.coerceIn(1, 120_000)
            conn.readTimeout = request.readTimeoutMs.coerceIn(1, 120_000)
            // Signed asset downloads never carry Authorization, cookies or Idempotency-Key.
            conn.connect()
            val status = conn.responseCode
            if (status !in 200..299) {
                throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "storage transfer failed", status = status)
            }
            return streamDownloadResponse(conn, tmp, target, limit, kind, messageKind)
        } catch (e: OpenDesignException) {
            throw e
        } catch (e: SocketTimeoutException) {
            throw OpenDesignWire.mapNetworkError(timedOut = true, submit = false)
        } catch (e: IOException) {
            throw OpenDesignWire.mapNetworkError(timedOut = false, submit = false)
        } finally {
            connection?.disconnect()
            runCatching { Files.deleteIfExists(tmp) }
        }
    }

    override fun upload(request: OpenDesignHttpRequest, source: File, maxBytes: Long): OpenDesignHttpResponse {
        val method = request.method.uppercase(Locale.ROOT)
        if (method != "PUT") invalid("signed upload must be PUT")
        val url = OpenDesignUrls.validateSignedAssetUrl(request.url, baseUrl)
        if (!activeKey.isNullOrEmpty() && url.contains(activeKey)) invalid("input contains the active credential")
        if (!source.isFile) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "cannot read reference media")
        val length = source.length()
        if (length <= 0L) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "empty reference media")
        if (length > maxBytes) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "reference exceeds size limit")
        val contentType = request.headers.entries.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value
            ?: "application/octet-stream"
        var connection: HttpURLConnection? = null
        try {
            val conn = URL(url).openConnection() as HttpURLConnection
            connection = conn
            conn.instanceFollowRedirects = false
            conn.useCaches = false
            conn.requestMethod = "PUT"
            conn.connectTimeout = request.connectTimeoutMs.coerceIn(1, 120_000)
            conn.readTimeout = request.readTimeoutMs.coerceIn(1, 120_000)
            conn.setRequestProperty("Content-Type", contentType)
            conn.doOutput = true
            conn.setFixedLengthStreamingMode(length)
            // Signed upload PUT never carries Authorization, cookies or Idempotency-Key.
            conn.connect()
            conn.outputStream.use { out ->
                FileInputStream(source).use { input ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                    }
                }
            }
            val status = conn.responseCode
            val stream = if (status in 200..299) runCatching { conn.inputStream }.getOrNull()
            else (conn.errorStream ?: runCatching { conn.inputStream }.getOrNull())
            val bytes = readBoundedBytes(stream, OpenDesignTransport.MAX_ERROR_BYTES)
            return OpenDesignHttpResponse(
                status = status,
                body = bytes,
                contentType = conn.contentType,
                contentLength = conn.getHeaderField("Content-Length")?.trim()?.toLongOrNull(),
                location = conn.getHeaderField("Location"),
                redirectsFollowed = 0,
            )
        } catch (e: OpenDesignException) {
            throw e
        } catch (e: SocketTimeoutException) {
            throw OpenDesignWire.mapNetworkError(timedOut = true, submit = false)
        } catch (e: IOException) {
            throw OpenDesignWire.mapNetworkError(timedOut = false, submit = false)
        } finally {
            connection?.disconnect()
        }
    }

    override fun downloadContent(
        request: OpenDesignHttpRequest,
        dest: File,
        maxBytes: Long,
        kind: String,
    ): OpenDesignDownloadResult {
        val method = request.method.uppercase(Locale.ROOT)
        if (method != "GET") invalid("content download must be GET")
        val url = OpenDesignUrls.validateRequestUrl(request.url)
        if (!activeKey.isNullOrEmpty() && url.contains(activeKey)) invalid("input contains the active credential")
        val limit = maxBytes.coerceIn(1L, OpenDesignTransport.MAX_VIDEO_BYTES)
        val target = dest.absoluteFile.toPath()
        if (Files.exists(target, java.nio.file.LinkOption.NOFOLLOW_LINKS)) assetError("refusing to overwrite an existing file")
        val parent = target.parent ?: assetError("invalid output path")
        val messageKind = if (kind == "auto") "media" else kind
        try {
            Files.createDirectories(parent)
        } catch (_: IOException) {
            assetError("cannot write $messageKind")
        }
        val tmp = parent.resolve(".${target.fileName}.${UUID.randomUUID()}.tmp")
        var connection: HttpURLConnection? = null
        try {
            var active = openContentConnection(url, request.authenticate, request)
            connection = active
            var status = active.responseCode
            if (status in redirectStatuses) {
                if (!request.followSingleRedirectWithoutAuth) {
                    throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "storage transfer failed", status = status)
                }
                val location = active.getHeaderField("Location")
                if (location.isNullOrBlank()) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "storage transfer failed", status = status)
                val resolved = OpenDesignUrls.resolveRedirect(url, location)
                val signed = OpenDesignUrls.validateSignedAssetUrl(resolved, baseUrl)
                active.disconnect()
                val second = openContentConnection(signed, false, request)
                connection = second
                active = second
                status = second.responseCode
                if (status in redirectStatuses) {
                    throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "storage transfer failed", status = status)
                }
            }
            if (status !in 200..299) {
                val body = readBoundedBytes(
                    active.errorStream ?: runCatching { active.inputStream }.getOrNull(),
                    OpenDesignTransport.MAX_ERROR_BYTES,
                )
                throw OpenDesignWire.mapHttpError(status, String(body, Charsets.UTF_8), submit = false, apiKey = activeKey)
            }
            return streamDownloadResponse(active, tmp, target, limit, kind, messageKind)
        } catch (e: OpenDesignException) {
            throw e
        } catch (e: SocketTimeoutException) {
            throw OpenDesignWire.mapNetworkError(timedOut = true, submit = false)
        } catch (e: IOException) {
            throw OpenDesignWire.mapNetworkError(timedOut = false, submit = false)
        } finally {
            connection?.disconnect()
            runCatching { Files.deleteIfExists(tmp) }
        }
    }

    private fun openContentConnection(url: String, authenticate: Boolean, request: OpenDesignHttpRequest): HttpURLConnection {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.instanceFollowRedirects = false
        conn.useCaches = false
        conn.requestMethod = "GET"
        conn.connectTimeout = request.connectTimeoutMs.coerceIn(1, 120_000)
        conn.readTimeout = request.readTimeoutMs.coerceIn(1, 120_000)
        val accept = request.headers.entries.firstOrNull { it.key.equals("Accept", ignoreCase = true) }?.value
        if (accept != null) conn.setRequestProperty("Accept", accept)
        if (authenticate && !activeKey.isNullOrEmpty() && OpenDesignUrls.sameOrigin(url, baseUrl)) {
            conn.setRequestProperty("Authorization", "Bearer $activeKey")
        }
        conn.connect()
        return conn
    }

    private fun streamDownloadResponse(
        conn: HttpURLConnection,
        tmp: java.nio.file.Path,
        target: java.nio.file.Path,
        limit: Long,
        kind: String,
        messageKind: String,
    ): OpenDesignDownloadResult {
        val contentLength = conn.getHeaderField("Content-Length")?.trim()?.toLongOrNull()
        val contentEncoding = conn.getHeaderField("Content-Encoding")
        if (contentLength != null && contentLength > limit) assetError("asset exceeds size limit")
        val digest = MessageDigest.getInstance("SHA-256")
        val prefix = ByteArrayOutputStream()
        var total = 0L
        val outputStream = try {
            Files.newOutputStream(tmp, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)
        } catch (_: IOException) {
            assetError("cannot write $messageKind")
        }
        conn.inputStream.use { input ->
            outputStream.use { out ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    total += n
                    if (total > limit) assetError("asset exceeds size limit")
                    digest.update(buf, 0, n)
                    val remainingPrefix = OpenDesignMedia.PREFIX_BYTES - prefix.size()
                    if (remainingPrefix > 0) prefix.write(buf, 0, minOf(n, remainingPrefix))
                    out.write(buf, 0, n)
                }
            }
        }
        if (total == 0L) assetError("empty asset")
        if (contentEncoding == null && contentLength != null && total != contentLength) assetError("truncated $messageKind")
        val prefixBytes = prefix.toByteArray()
        val sniffed = OpenDesignMedia.sniffMime(prefixBytes)
        if (sniffed == null || !OpenDesignMedia.matchesKind(kind, sniffed)) {
            assetError("unsupported or invalid $messageKind")
        }
        val info = OpenDesignMedia.probeFile(tmp.toFile(), kind)
        val mime = info?.mime ?: sniffed
        try {
            try {
                Files.createLink(target, tmp)
            } catch (_: UnsupportedOperationException) {
                try {
                    Files.move(tmp, target)
                } catch (_: FileAlreadyExistsException) {
                    assetError("refusing to overwrite an existing file")
                }
            }
        } catch (e: OpenDesignException) {
            throw e
        } catch (_: FileAlreadyExistsException) {
            assetError("refusing to overwrite an existing file")
        } catch (_: IOException) {
            assetError("cannot write $messageKind")
        }
        return OpenDesignDownloadResult(
            mime = mime,
            bytes = total,
            sha256 = OpenDesignHashes.hex(digest.digest()),
            width = info?.width,
            height = info?.height,
            durationSeconds = info?.durationSeconds,
        )
    }

    private fun readBoundedBytes(stream: java.io.InputStream?, limit: Long): ByteArray {
        if (stream == null) return ByteArray(0)
        val out = ByteArrayOutputStream()
        stream.use { input ->
            val buf = ByteArray(8192)
            var total = 0L
            while (total < limit) {
                val n = input.read(buf)
                if (n <= 0) break
                val take = minOf(n.toLong(), limit - total).toInt()
                out.write(buf, 0, take)
                total += take
                if (take < n) break
            }
        }
        return out.toByteArray()
    }

    private fun assetError(detail: String): Nothing =
        throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, detail)

    private fun isForbiddenHeader(name: String): Boolean = name.lowercase(Locale.ROOT) in forbiddenHeaders

    companion object {
        private val redirectStatuses = setOf(301, 302, 303, 307, 308)
        private val forbiddenHeaders = setOf(
            "authorization", "proxy-authorization", "cookie", "set-cookie", "idempotency-key",
            "host", "content-length", "connection", "transfer-encoding", "accept-encoding",
        )
    }
}

/**
 * High-level image wire client: public/entitled catalog reads, paid submit (never retried),
 * same-task poll with bounded transient retries, and unsigned signed-asset downloads.
 */
class OpenDesignClient(
    private val transport: OpenDesignTransport,
    baseUrl: String = OpenDesignUrls.DEFAULT_MEDIA_BASE_URL,
    apiKey: String? = null,
    publicCatalogUrl: String = OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL,
    private val connectTimeoutMs: Int = OpenDesignTransport.DEFAULT_CONNECT_TIMEOUT_MS,
    private val readTimeoutMs: Int = OpenDesignTransport.DEFAULT_READ_TIMEOUT_MS,
    private val maxPollRetries: Int = DEFAULT_MAX_POLL_RETRIES,
    private val pollDelayMs: (Int) -> Long = { attempt -> minOf(2000L shl (attempt - 1).coerceIn(0, 4), 10_000L) },
    private val sleeper: (Long) -> Unit = { ms -> if (ms > 0) Thread.sleep(ms) },
    private val now: () -> String = { OpenDesignSidecar.utcNow() },
) {
    val baseUrl: String = OpenDesignUrls.validateBaseUrl(baseUrl, "openDesign.baseUrl")
    val publicCatalogUrl: String = OpenDesignUrls.validateBaseUrl(publicCatalogUrl, "publicCatalogUrl")
    private val activeKey: String? = apiKey?.takeIf { it.isNotEmpty() }

    private fun requireKey(): String = activeKey ?: throw OpenDesignException(
        OpenDesignCodes.NO_CREDENTIAL, "API key is not configured",
    )

    fun fetchPublicCatalog(): OpenDesignCatalog {
        val response = transport.execute(
            OpenDesignHttpRequest(
                method = "GET",
                url = publicCatalogUrl,
                headers = mapOf("Accept" to "application/json"),
                authenticate = false,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs,
                maxResponseBytes = OpenDesignTransport.MAX_JSON_BYTES,
            ),
        )
        if (response.status !in 200..299) {
            throw OpenDesignWire.mapHttpError(response.status, response.bodyText(), submit = false, apiKey = activeKey)
        }
        return OpenDesignCatalog.parseLive(response.bodyText(), "public")
    }

    fun fetchEntitledCatalog(): OpenDesignCatalog {
        requireKey()
        val response = transport.execute(
            OpenDesignHttpRequest(
                method = "GET",
                url = baseUrl + OpenDesignWire.MODELS_QUERY,
                headers = mapOf("Accept" to "application/json"),
                authenticate = true,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs,
                maxResponseBytes = OpenDesignTransport.MAX_JSON_BYTES,
            ),
        )
        if (response.status !in 200..299) {
            throw OpenDesignWire.mapHttpError(response.status, response.bodyText(), submit = false, apiKey = activeKey)
        }
        return OpenDesignCatalog.parseLive(response.bodyText(), "entitled")
    }

    fun submit(prepared: OpenDesignPrepared, idempotencyKey: String? = null): OpenDesignSubmitResult {
        val key = requireKey()
        val bodyCopy = OpenDesignParse.parseObjectOrThrow(Json.stringify(prepared.body))
        if (prepared.uploadSlots.isNotEmpty()) {
            val assetIds = ArrayList<String>(prepared.uploadSlots.size)
            for (slot in prepared.uploadSlots) {
                val source = File(slot.source)
                if (!source.isFile) invalid("reference media not found")
                val prefix = GeneratedImageStore.sniffFilePrefix(source, 16)
                    ?: throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "cannot read reference media")
                val mime = OpenDesignMedia.sniffMime(prefix) ?: invalid("unsupported reference media")
                if (OpenDesignMedia.modalityOfMime(mime) != slot.modality) {
                    invalid("expected ${slot.modality} reference media")
                }
                val byMod = OpenDesignParse.asMap(prepared.limits["by_modality"])
                val specific = OpenDesignParse.asMap(byMod?.get(slot.modality))
                val maxBytes = OpenDesignParse.asLong(specific?.get("max_file_bytes") ?: prepared.limits["max_file_bytes"])
                val allowed = OpenDesignParse.stringList(specific?.get("allowed_mime_types") ?: prepared.limits["allowed_mime_types"])
                if (maxBytes != null && source.length() > maxBytes) invalid("reference exceeds model file limit")
                if (allowed != null && mime !in allowed) invalid("unsupported reference media")
                assetIds.add(uploadLocalFile(source, mime, maxBytes ?: OpenDesignTransport.MAX_VIDEO_BYTES))
            }
            val preparedCopy = OpenDesignPrepared(
                model = prepared.model,
                edits = prepared.edits,
                route = prepared.route,
                fullRoute = prepared.fullRoute,
                body = bodyCopy,
                estimatedUsd = prepared.estimatedUsd,
                price = prepared.price,
                uploads = prepared.uploads,
                kind = prepared.kind,
                uploadSlots = prepared.uploadSlots,
                limits = prepared.limits,
            )
            OpenDesignWire.applyUploads(preparedCopy, assetIds)
        }
        val bodyText = Json.stringify(bodyCopy)
        if (bodyText.contains(key)) invalid("input contains the active credential")
        val url = baseUrl + prepared.route
        if (url.contains(key)) invalid("input contains the active credential")
        val request = OpenDesignHttpRequest(
            method = "POST",
            url = url,
            body = bodyText.toByteArray(Charsets.UTF_8),
            headers = mapOf("Accept" to "application/json", "Content-Type" to "application/json"),
            authenticate = true,
            connectTimeoutMs = connectTimeoutMs,
            readTimeoutMs = readTimeoutMs,
            maxResponseBytes = OpenDesignTransport.MAX_JSON_BYTES,
            submit = true,
            idempotencyKey = idempotencyKey,
        )
        val response = try {
            transport.execute(request)
        } catch (e: OpenDesignException) {
            if (e.code == OpenDesignCodes.TIMEOUT || e.code == OpenDesignCodes.NETWORK_ERROR) {
                throw OpenDesignWire.mapSubmitOutcomeUnknown(e)
            }
            throw e
        }
        if (response.status !in 200..299) {
            throw OpenDesignWire.mapHttpError(response.status, response.bodyText(), submit = true, apiKey = key)
        }
        val parsed = OpenDesignWire.parseSubmitResponse(response.bodyText(), key, now())
        return parsed
    }

    /**
     * Free entitled-catalog validation followed by one paid POST. Never submits against a
     * bundled/public catalog unless the caller explicitly passes an entitled one from this key.
     */
    fun submitRequest(requestJson: String?, entitledCatalog: OpenDesignCatalog? = null): OpenDesignSubmitResult {
        requireKey()
        val request = OpenDesignWire.parseRequest(requestJson)
        if (!request.confirm) invalid("confirm:true is required for paid submission")
        val catalog = if (entitledCatalog != null && entitledCatalog.source == "entitled") {
            entitledCatalog
        } else {
            fetchEntitledCatalog()
        }
        val prepared = OpenDesignWire.build(catalog, request)
        return submit(prepared)
    }

    fun pollTask(taskId: String, kind: String = OpenDesignKinds.IMAGE, maxTransientRetries: Int = maxPollRetries): OpenDesignTask {
        val key = requireKey()
        val id = OpenDesignWire.validateTaskId(taskId)
        if (id.contains(key)) invalid("input contains the active credential")
        val normalizedKind = OpenDesignKinds.normalize(kind) ?: invalid("unsupported kind")
        val request = OpenDesignHttpRequest(
            method = "GET",
            url = baseUrl + OpenDesignKinds.taskRoute(normalizedKind) + "/" + id,
            headers = mapOf("Accept" to "application/json"),
            authenticate = true,
            connectTimeoutMs = connectTimeoutMs,
            readTimeoutMs = readTimeoutMs,
            maxResponseBytes = OpenDesignTransport.MAX_JSON_BYTES,
        )
        val retries = maxTransientRetries.coerceIn(0, 3)
        var attempt = 0
        while (true) {
            val error: OpenDesignException? = try {
                val response = transport.execute(request)
                if (response.status in 200..299) {
                    return OpenDesignWire.parseTaskResponse(response.bodyText(), expectedTaskId = id, apiKey = key)
                }
                OpenDesignWire.mapHttpError(response.status, response.bodyText(), submit = false, apiKey = key)
            } catch (e: OpenDesignException) {
                e
            }
            if (error != null) {
                if (error.retryable && attempt < retries) {
                    attempt++
                    sleeper(pollDelayMs(attempt))
                    continue
                }
                throw error
            }
        }
    }

    fun uploadLocalFile(
        source: File,
        mimeHint: String? = null,
        maxBytes: Long = OpenDesignTransport.MAX_VIDEO_BYTES,
    ): String {
        val key = requireKey()
        if (!source.isFile) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "cannot read reference media")
        val length = source.length()
        if (length <= 0L) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "empty reference media")
        if (length > maxBytes) invalid("reference exceeds model file limit")
        val prefix = GeneratedImageStore.sniffFilePrefix(source, 16)
            ?: throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "cannot read reference media")
        val mime = OpenDesignMedia.sniffMime(prefix) ?: invalid("unsupported reference media")
        if (OpenDesignMedia.modalityOfMime(mime) == null) invalid("unsupported reference media")
        if (mimeHint != null && mimeHint != mime) invalid("unsupported reference media")
        val createBody = Json.stringify(Json.obj("mime_type" to mime, "size_bytes" to length))
        val createUrl = baseUrl + OpenDesignWire.UPLOADS_ROUTE
        if (createUrl.contains(key) || createBody.contains(key)) invalid("input contains the active credential")
        val create = transport.execute(
            OpenDesignHttpRequest(
                method = "POST",
                url = createUrl,
                body = createBody.toByteArray(Charsets.UTF_8),
                headers = mapOf("Accept" to "application/json", "Content-Type" to "application/json"),
                authenticate = true,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs,
                maxResponseBytes = OpenDesignTransport.MAX_JSON_BYTES,
            ),
        )
        if (create.status !in 200..299) {
            throw OpenDesignWire.mapHttpError(create.status, create.bodyText(), submit = false, apiKey = key)
        }
        val created = OpenDesignParse.parseObjectOrThrow(create.bodyText())
        val assetId = OpenDesignParse.asString(created["asset_id"])
            ?: throw OpenDesignException(OpenDesignCodes.API_ERROR, "invalid upload response")
        if (!Regex("^[A-Za-z0-9_-]{1,180}$").matches(assetId) || assetId.contains(key)) invalid("invalid asset id")
        val uploadUrlRaw = OpenDesignParse.asString(created["upload_url"])
            ?: throw OpenDesignException(OpenDesignCodes.API_ERROR, "missing upload URL")
        val uploadUrl = OpenDesignUrls.validateSignedAssetUrl(uploadUrlRaw, baseUrl)
        val put = transport.upload(
            OpenDesignHttpRequest(
                method = "PUT",
                url = uploadUrl,
                headers = mapOf("Content-Type" to mime),
                authenticate = false,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs,
                maxResponseBytes = OpenDesignTransport.MAX_ERROR_BYTES,
            ),
            source,
            maxBytes,
        )
        if (put.status !in 200..299) {
            throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "storage transfer failed", status = put.status)
        }
        val commitUrl = baseUrl + "/uploads/" + assetId + "/commit"
        if (commitUrl.contains(key)) invalid("input contains the active credential")
        val commit = transport.execute(
            OpenDesignHttpRequest(
                method = "POST",
                url = commitUrl,
                body = "{}".toByteArray(Charsets.UTF_8),
                headers = mapOf("Accept" to "application/json", "Content-Type" to "application/json"),
                authenticate = true,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs,
                maxResponseBytes = OpenDesignTransport.MAX_JSON_BYTES,
            ),
        )
        if (commit.status !in 200..299) {
            throw OpenDesignWire.mapHttpError(commit.status, commit.bodyText(), submit = false, apiKey = key)
        }
        val committed = OpenDesignParse.parseObjectOrThrow(commit.bodyText())
        val status = OpenDesignParse.asString(committed["status"])
        val echoed = OpenDesignParse.asString(committed["asset_id"])
        if (status != "ready" || (echoed != null && echoed != assetId)) {
            throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "reference was not committed")
        }
        return assetId
    }

    fun downloadAsset(
        url: String,
        dest: File,
        maxBytes: Long = OpenDesignTransport.MAX_IMAGE_BYTES,
        kind: String = "image",
    ): OpenDesignDownloadResult {
        val request = OpenDesignHttpRequest(
            method = "GET",
            url = url,
            authenticate = false,
            connectTimeoutMs = connectTimeoutMs,
            readTimeoutMs = readTimeoutMs,
            maxResponseBytes = maxBytes,
        )
        return transport.downloadAsset(request, dest, maxBytes, kind)
    }

    fun downloadContent(
        kind: String,
        taskId: String,
        dest: File,
        artifact: String? = null,
        maxBytes: Long = OpenDesignKinds.maxBytes(kind),
    ): OpenDesignDownloadResult {
        requireKey()
        val normalized = OpenDesignKinds.normalize(kind) ?: invalid("unsupported kind")
        val id = OpenDesignWire.validateTaskId(taskId)
        val path = when (normalized) {
            OpenDesignKinds.VIDEO -> "/videos/tasks/$id/content"
            OpenDesignKinds.THREE_D -> "/3d/tasks/$id/content"
            OpenDesignKinds.WORLD -> "/worlds/tasks/$id/content"
            else -> invalid("kind does not publish a content endpoint")
        }
        val query = if (artifact != null) {
            if (!Regex("^[A-Za-z0-9._-]{1,80}$").matches(artifact) || artifact.contains("..")) invalid("invalid artifact name")
            "?artifact=" + java.net.URLEncoder.encode(artifact, "UTF-8")
        } else ""
        val url = baseUrl + path + query
        if (!activeKey.isNullOrEmpty() && url.contains(activeKey)) invalid("input contains the active credential")
        val request = OpenDesignHttpRequest(
            method = "GET",
            url = url,
            headers = mapOf("Accept" to "application/octet-stream"),
            authenticate = true,
            connectTimeoutMs = connectTimeoutMs,
            readTimeoutMs = readTimeoutMs,
            maxResponseBytes = maxBytes,
            followSingleRedirectWithoutAuth = true,
        )
        return transport.downloadContent(request, dest, maxBytes, OpenDesignKinds.storeKind(normalized))
    }

    fun downloadAssetContent(
        assetId: String,
        dest: File,
        maxBytes: Long = OpenDesignTransport.MAX_AUDIO_BYTES,
    ): OpenDesignDownloadResult {
        requireKey()
        if (!Regex("^[A-Za-z0-9_-]{1,180}$").matches(assetId)) invalid("invalid asset id")
        val url = baseUrl + "/assets/" + assetId + "/content"
        if (!activeKey.isNullOrEmpty() && url.contains(activeKey)) invalid("input contains the active credential")
        val request = OpenDesignHttpRequest(
            method = "GET",
            url = url,
            headers = mapOf("Accept" to "application/octet-stream"),
            authenticate = true,
            connectTimeoutMs = connectTimeoutMs,
            readTimeoutMs = readTimeoutMs,
            maxResponseBytes = maxBytes,
            followSingleRedirectWithoutAuth = true,
        )
        return transport.downloadContent(request, dest, maxBytes, "auto")
    }

    /** Fetches one audio subtitle file; a 404 is non-fatal and returns null. */
    fun fetchSubtitle(taskId: String, file: String): String? {
        val key = requireKey()
        val id = OpenDesignWire.validateTaskId(taskId)
        val allowed = setOf("subtitles.srt", "subtitles.jsonl", "subtitles_source.srt", "subtitles_source.jsonl")
        if (file !in allowed) invalid("invalid subtitle file")
        val url = baseUrl + "/audio/tasks/" + id + "/subtitles/" + file
        if (!activeKey.isNullOrEmpty() && url.contains(key)) invalid("input contains the active credential")
        val response = transport.execute(
            OpenDesignHttpRequest(
                method = "GET",
                url = url,
                headers = mapOf("Accept" to "text/plain, application/json"),
                authenticate = true,
                connectTimeoutMs = connectTimeoutMs,
                readTimeoutMs = readTimeoutMs,
                maxResponseBytes = 16L * 1024 * 1024,
                followSingleRedirectWithoutAuth = true,
            ),
        )
        if (response.status == 404) return null
        if (response.status !in 200..299) {
            throw OpenDesignWire.mapHttpError(response.status, response.bodyText(), submit = false, apiKey = key)
        }
        return response.bodyText()
    }

    companion object {
        const val DEFAULT_MAX_POLL_RETRIES = 3
    }
}
