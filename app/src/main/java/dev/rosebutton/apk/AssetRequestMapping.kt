package dev.rosebutton.apk

import java.net.URI

data class AssetRequest(
    /** 0 = not an appassets URL (let WebView handle), 200 = serve asset, otherwise HTTP error status. */
    val status: Int,
    val reason: String,
    val assetPath: String? = null,
    val mime: String? = null,
    val charset: String? = null,
)

/** Pure-JVM mapping from https://appassets.androidplatform.net/<path> to assets/<path> with explicit MIME. */
object AssetRequestMapping {
    const val HOST = "appassets.androidplatform.net"
    const val LOOPBACK_BRIDGE_PORT = 5190
    private val LOOPBACK_BRIDGE_HOSTS = setOf("127.0.0.1", "localhost")
    private val LOOPBACK_BRIDGE_METHODS = setOf("GET", "POST", "HEAD", "OPTIONS")

    private val MIME_TYPES = mapOf(
        "html" to "text/html",
        "htm" to "text/html",
        "js" to "text/javascript",
        "mjs" to "text/javascript",
        "css" to "text/css",
        "json" to "application/json",
        "webmanifest" to "application/manifest+json",
        "manifest" to "application/manifest+json",
        "svg" to "image/svg+xml",
        "png" to "image/png",
        "jpg" to "image/jpeg",
        "jpeg" to "image/jpeg",
        "gif" to "image/gif",
        "webp" to "image/webp",
        "ico" to "image/x-icon",
        "woff2" to "font/woff2",
        "woff" to "font/woff",
        "ttf" to "font/ttf",
        "otf" to "font/otf",
        "wasm" to "application/wasm",
        "txt" to "text/plain",
        "hex" to "text/plain",
        "xml" to "application/xml",
    )

    private val TEXT_TYPES = setOf(
        "text/html", "text/javascript", "text/css", "application/json",
        "application/manifest+json", "image/svg+xml", "text/plain", "application/xml",
    )

    fun mimeFor(path: String): String {
        val name = path.substringAfterLast('/')
        val ext = if (name.contains('.')) name.substringAfterLast('.').lowercase() else ""
        return MIME_TYPES[ext] ?: "application/octet-stream"
    }

    /**
     * Exact loopback allowance for the rosebutton tab's bridge transport:
     * `http://127.0.0.1:5190/...` or `http://localhost:5190/...`, GET/POST/HEAD/OPTIONS only,
     * with a `/` path prefix and no userinfo or fragment. Query strings (session/token) are allowed.
     */
    fun isLoopbackBridgeRequest(url: String, method: String): Boolean {
        val uri = try {
            URI(url)
        } catch (_: Throwable) {
            return false
        }
        return isLoopbackBridgeUri(uri, method)
    }

    private fun isLoopbackBridgeUri(uri: URI, method: String): Boolean {
        if (method.uppercase() !in LOOPBACK_BRIDGE_METHODS) return false
        if (!"http".equals(uri.scheme, ignoreCase = true)) return false
        val host = uri.host?.lowercase() ?: return false
        if (host !in LOOPBACK_BRIDGE_HOSTS) return false
        if (uri.port != LOOPBACK_BRIDGE_PORT) return false
        if (uri.rawUserInfo != null || uri.rawFragment != null) return false
        val rawPath = uri.rawPath ?: return false
        if (!rawPath.startsWith("/")) return false
        if (rawPath.any { it.isISOControl() || it == '\\' }) return false
        return true
    }

    fun resolve(url: String, method: String): AssetRequest {
        val uri = try {
            URI(url)
        } catch (t: Throwable) {
            return AssetRequest(403, "Forbidden")
        }
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return AssetRequest(0, "")
        // Let the WebView reach only the exact loopback bridge endpoints; all other non-appassets
        // http(s) URLs stay blocked below.
        if (isLoopbackBridgeUri(uri, method)) return AssetRequest(0, "")
        if (scheme != "https" || !HOST.equals(uri.host, ignoreCase = true) || (uri.port != -1 && uri.port != 443) || uri.rawUserInfo != null) {
            return AssetRequest(403, "Forbidden")
        }
        if (method.uppercase() != "GET" && method.uppercase() != "HEAD") {
            return AssetRequest(405, "Method Not Allowed")
        }
        val rawPath = uri.rawPath ?: "/"
        val decoded = percentDecode(rawPath) ?: return AssetRequest(403, "Forbidden")
        if (decoded.contains('\u0000') || decoded.contains('\\')) return AssetRequest(403, "Forbidden")
        var relative = decoded.trimStart('/')
        if (relative.isEmpty() || relative.endsWith("/")) relative += "index.html"
        val segments = relative.split('/')
        for (seg in segments) {
            if (seg.isEmpty() || seg == "." || seg == "..") return AssetRequest(403, "Forbidden")
        }
        val mime = mimeFor(relative)
        val charset = if (mime in TEXT_TYPES) "utf-8" else null
        return AssetRequest(200, "OK", relative, mime, charset)
    }

    private fun percentDecode(input: String): String? {
        val out = StringBuilder(input.length)
        var i = 0
        while (i < input.length) {
            val ch = input[i]
            if (ch == '%') {
                if (i + 2 >= input.length) return null
                val hi = Character.digit(input[i + 1], 16)
                val lo = Character.digit(input[i + 2], 16)
                if (hi < 0 || lo < 0) return null
                out.append(((hi shl 4) or lo).toChar())
                i += 3
            } else {
                out.append(ch)
                i++
            }
        }
        return out.toString()
    }
}
