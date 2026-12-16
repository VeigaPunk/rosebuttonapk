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

    fun resolve(url: String, method: String): AssetRequest {
        val uri = try {
            URI(url)
        } catch (t: Throwable) {
            return AssetRequest(403, "Forbidden")
        }
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return AssetRequest(0, "")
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
