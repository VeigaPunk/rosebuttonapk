package dev.rosebutton.apk.bridge

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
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
        val decoded = percentDecodeDots(segment).lowercase(Locale.ROOT)
        return decoded == ".." || decoded == "." || decoded.contains("/../") || decoded.endsWith("/..")
    }

    private fun percentDecodeDots(segment: String): String {
        // Decode %2e / %2E (dot) and %2f / %2F (slash) to catch encoded traversal segments.
        val sb = StringBuilder()
        var i = 0
        while (i < segment.length) {
            if (segment[i] == '%' && i + 2 < segment.length) {
                val hex = segment.substring(i + 1, i + 3)
                val code = hex.toIntOrNull(16)
                if (code != null && (code == '.'.code || code == '/'.code || code == '\\'.code)) {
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
)

interface OpenDesignTransport {
    fun execute(request: OpenDesignHttpRequest): OpenDesignHttpResponse

    /** Downloads a signed asset URL without Authorization into [dest] atomically (no overwrite). */
    fun download(
        request: OpenDesignHttpRequest,
        dest: File,
        maxBytes: Long = MAX_IMAGE_BYTES,
    ): OpenDesignDownloadResult

    companion object {
        const val DEFAULT_CONNECT_TIMEOUT_MS = 10_000
        const val DEFAULT_READ_TIMEOUT_MS = 30_000
        const val PROBE_TIMEOUT_MS = 2_000
        const val MAX_JSON_BYTES = 16L * 1024 * 1024
        const val MAX_ERROR_BYTES = 64L * 1024
        const val MAX_IMAGE_BYTES = 256L * 1024 * 1024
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
                conn.setRequestProperty("Idempotency-Key", UUID.randomUUID().toString())
                conn.doOutput = true
                conn.setFixedLengthStreamingMode(body.size.toLong())
            }
            conn.connect()
            if (method == "POST" && body != null) {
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

    override fun download(request: OpenDesignHttpRequest, dest: File, maxBytes: Long): OpenDesignDownloadResult {
        val method = request.method.uppercase(Locale.ROOT)
        if (method != "GET") invalid("asset download must be GET")
        val url = OpenDesignUrls.validateSignedAssetUrl(request.url, baseUrl)
        if (!activeKey.isNullOrEmpty() && url.contains(activeKey)) invalid("input contains the active credential")
        val limit = maxBytes.coerceIn(1L, OpenDesignTransport.MAX_IMAGE_BYTES)
        val target = dest.absoluteFile.toPath()
        if (Files.exists(target, java.nio.file.LinkOption.NOFOLLOW_LINKS)) assetError("refusing to overwrite an existing file")
        val parent = target.parent ?: assetError("invalid output path")
        try {
            Files.createDirectories(parent)
        } catch (_: IOException) {
            assetError("cannot write image")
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
            val contentLength = conn.getHeaderField("Content-Length")?.trim()?.toLongOrNull()
            val contentEncoding = conn.getHeaderField("Content-Encoding")
            if (contentLength != null && contentLength > limit) assetError("asset exceeds size limit")
            val digest = MessageDigest.getInstance("SHA-256")
            val prefix = ByteArrayOutputStream()
            var total = 0L
            val outputStream = try {
                Files.newOutputStream(tmp, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)
            } catch (_: IOException) {
                assetError("cannot write image")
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
                        val remainingPrefix = OpenDesignImages.PREFIX_BYTES - prefix.size()
                        if (remainingPrefix > 0) prefix.write(buf, 0, minOf(n, remainingPrefix))
                        out.write(buf, 0, n)
                    }
                }
            }
            if (total == 0L) assetError("empty asset")
            if (contentEncoding == null && contentLength != null && total != contentLength) assetError("truncated image")
            val prefixBytes = prefix.toByteArray()
            val mime = OpenDesignImages.sniffMime(prefixBytes) ?: assetError("unsupported or invalid image")
            val dims = OpenDesignImages.dimensions(mime, prefixBytes)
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
                assetError("cannot write image")
            }
            return OpenDesignDownloadResult(
                mime = mime,
                bytes = total,
                sha256 = OpenDesignHashes.hex(digest.digest()),
                width = dims?.width,
                height = dims?.height,
            )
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

    fun submit(prepared: OpenDesignPrepared): OpenDesignSubmitResult {
        val key = requireKey()
        if (prepared.uploads.isNotEmpty()) invalid("local references require upload before submission")
        val bodyText = Json.stringify(prepared.body)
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

    fun pollTask(taskId: String, maxTransientRetries: Int = maxPollRetries): OpenDesignTask {
        val key = requireKey()
        val id = OpenDesignWire.validateTaskId(taskId)
        if (id.contains(key)) invalid("input contains the active credential")
        val request = OpenDesignHttpRequest(
            method = "GET",
            url = baseUrl + "/images/tasks/" + id,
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

    fun downloadAsset(url: String, dest: File, maxBytes: Long = OpenDesignTransport.MAX_IMAGE_BYTES): OpenDesignDownloadResult {
        val request = OpenDesignHttpRequest(
            method = "GET",
            url = url,
            authenticate = false,
            connectTimeoutMs = connectTimeoutMs,
            readTimeoutMs = readTimeoutMs,
            maxResponseBytes = maxBytes,
        )
        return transport.download(request, dest, maxBytes)
    }

    companion object {
        const val DEFAULT_MAX_POLL_RETRIES = 3
    }
}
