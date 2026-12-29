package okhttp3

import java.net.InetAddress
import java.net.unescape

/** `http` and `https` addresses, cleaned up the way OkHttp does it. */
class HttpUrl internal constructor(
    val scheme: String, private val encodedUser: String, private val encodedSecret: String, val host: String, val port: Int,
    val encodedPathSegments: List<String>, private val queryParts: List<Pair<String, String?>>?, val encodedFragment: String?,
) {
    val isHttps: Boolean get() = scheme == "https"
    val username: String get() = unescape(encodedUser)
    val password: String get() = unescape(encodedSecret)
    val encodedPath: String get() = "/" + encodedPathSegments.joinToString("/")
    val pathSegments: List<String> get() = encodedPathSegments.map { unescape(it) }
    val encodedQuery: String? get() = queryParts?.joinToString("&") { (name, value) -> if (value == null) name else "$name=$value" }
    val query: String? get() = queryParts?.joinToString("&") { (name, value) -> unescape(name, true) + if (value == null) "" else "=" + unescape(value, true) }
    val fragment: String? get() = encodedFragment?.let(::unescape)
    val queryParameterNames: Set<String> get() = queryParts.orEmpty().map { unescape(it.first, true) }.toSet()

    fun queryParameter(name: String): String? = queryParts?.firstOrNull { unescape(it.first, true) == name }?.second?.let { unescape(it, true) }

    fun newBuilder(): Builder = Builder().also {
        it.scheme = scheme
        it.user = encodedUser
        it.secret = encodedSecret
        it.host = host
        it.port = port
        it.path = encodedPathSegments.toMutableList()
        it.query = queryParts?.toMutableList()
        it.fragment = encodedFragment
    }

    fun resolve(link: String): HttpUrl? = runCatching { Builder.parse(this, link).build() }.getOrNull()
    fun newBuilder(link: String): Builder? = runCatching { Builder.parse(this, link) }.getOrNull()
    fun toUrl(): HttpUrl = this
    fun redact(): String = newBuilder().also {
        it.user = ""
        it.secret = ""
        it.query = null
        it.fragment = null
        it.path = mutableListOf("...")
    }.build().toString()

    override fun toString(): String = buildString {
        append(scheme).append("://")
        if (encodedUser.isNotEmpty() || encodedSecret.isNotEmpty()) {
            append(encodedUser)
            if (encodedSecret.isNotEmpty()) append(':').append(encodedSecret)
            append('@')
        }
        append(if (':' in host) "[$host]" else host)
        if (port != defaultPort(scheme)) append(':').append(port)
        append(encodedPath)
        encodedQuery?.let { append('?').append(it) }
        encodedFragment?.let { append('#').append(it) }
    }

    override fun equals(other: Any?) = other is HttpUrl && other.toString() == toString()
    override fun hashCode() = toString().hashCode()

    class Builder {
        internal var scheme = ""
        internal var user = ""
        internal var secret = ""
        internal var host = ""
        internal var port = -1
        internal var path = mutableListOf("")
        internal var query: MutableList<Pair<String, String?>>? = null
        internal var fragment: String? = null

        fun scheme(value: String) = apply {
            require(value == "http" || value == "https") { "unexpected scheme: $value" }
            scheme = value
        }
        fun host(value: String) = apply { host = cleanHost(value) ?: throw IllegalArgumentException("unexpected host: $value") }
        fun port(value: Int) = apply {
            require(value in 1..65535) { "unexpected port: $value" }
            port = value
        }
        fun username(value: String) = apply { user = escape(value, USER) }
        fun password(value: String) = apply { secret = escape(value, USER) }

        fun encodedPath(value: String) = apply {
            require(value.startsWith("/")) { "unexpected encodedPath: $value" }
            path = mutableListOf("")
            value.drop(1).split('/', '\\').also { all -> all.forEachIndexed { at, part -> push(escape(part, PATH, keep = true), at < all.lastIndex) } }
        }
        fun addPathSegment(value: String) = apply { push(escape(value, PATH), false) }
        fun addPathSegments(value: String) = apply {
            value.split('/', '\\').also { all -> all.forEachIndexed { at, part -> push(escape(part, PATH), at < all.lastIndex) } }
        }
        fun addEncodedPathSegments(value: String) = apply {
            value.split('/', '\\').also { all -> all.forEachIndexed { at, part -> push(escape(part, PATH, keep = true), at < all.lastIndex) } }
        }

        fun addQueryParameter(name: String, value: String?) = apply {
            (query ?: mutableListOf<Pair<String, String?>>().also { query = it }) += escape(name, COMPONENT, plus = true) to value?.let { escape(it, COMPONENT, plus = true) }
        }
        fun setQueryParameter(name: String, value: String?) = removeAllQueryParameters(name).addQueryParameter(name, value)
        fun removeAllQueryParameters(name: String) = apply {
            query?.removeAll { unescape(it.first, true) == name }
            if (query?.isEmpty() == true) query = null
        }
        fun query(value: String?) = apply { query = value?.let { parts(escape(it, QUERY, plus = true)) } }
        fun encodedQuery(value: String?) = apply { query = value?.let { parts(escape(it, QUERY, keep = true)) } }
        fun fragment(value: String?) = apply { fragment = value?.let { escape(it, FRAGMENT) } }

        /** `.` and `..` are worked out here, so no address can climb out of its path later. */
        private fun push(segment: String, slash: Boolean) {
            when (segment.lowercase().replace("%2e", ".")) {
                "." -> return
                ".." -> {
                    val last = path.removeAt(path.lastIndex)
                    if (last.isEmpty() && path.isNotEmpty()) path[path.lastIndex] = "" else path += ""
                    return
                }
            }
            if (path.last().isEmpty()) path[path.lastIndex] = segment else path += segment
            if (slash) path += ""
        }

        fun build(): HttpUrl {
            check(scheme.isNotEmpty()) { "scheme == null" }
            check(host.isNotEmpty()) { "host == null" }
            return HttpUrl(scheme, user, secret, host, if (port > 0) port else defaultPort(scheme), path.toList(), query?.toList(), fragment)
        }

        override fun toString() = build().toString()

        internal companion object {
            fun parse(base: HttpUrl?, typed: String): Builder {
                val text = typed.trim { it in "\t\n\u000C\r " }
                val named = Regex("^([A-Za-z][A-Za-z0-9+.-]*):").find(text)?.groupValues?.get(1)
                val builder = Builder()
                var rest = text
                if (named != null) {
                    require(named.equals("http", true) || named.equals("https", true)) { "Expected URL scheme 'http' or 'https' but was '$named'" }
                    builder.scheme = named.lowercase()
                    rest = text.substring(named.length + 1)
                } else {
                    builder.scheme = base?.scheme ?: throw IllegalArgumentException("Expected URL scheme 'http' or 'https' but no scheme was found for $text")
                }
                val slashes = rest.takeWhile { it == '/' || it == '\\' }.length
                if (slashes >= 2 || base == null || base.scheme != builder.scheme) {
                    rest = rest.drop(slashes)
                    val end = rest.indexOfFirst { it in "/\\?#" }.let { if (it < 0) rest.length else it }
                    val authority = rest.take(end)
                    rest = rest.drop(end)
                    if ('@' in authority) {
                        val login = authority.substringBeforeLast('@')
                        builder.user = escape(login.substringBefore(':'), USER, keep = true)
                        builder.secret = escape(login.substringAfter(':', ""), USER, keep = true)
                    }
                    val server = authority.substringAfterLast('@')
                    val colon = server.indexOf(':', if (server.startsWith("[")) maxOf(server.indexOf(']'), 0) else 0)
                    builder.host = cleanHost(unescape(if (colon < 0) server else server.take(colon))) ?: throw IllegalArgumentException("Invalid URL host: \"$server\"")
                    if (colon >= 0) {
                        builder.port = server.substring(colon + 1).toIntOrNull()?.takeIf { it in 1..65535 } ?: throw IllegalArgumentException("Invalid URL port: \"${server.substring(colon + 1)}\"")
                    }
                } else {
                    builder.user = base.encodedUser
                    builder.secret = base.encodedSecret
                    builder.host = base.host
                    builder.port = base.port
                    builder.path = base.encodedPathSegments.toMutableList()
                    if (rest.isEmpty() || rest.startsWith("#")) builder.query = base.queryParts?.toMutableList()
                }
                val pathEnd = rest.indexOfFirst { it in "?#" }.let { if (it < 0) rest.length else it }
                var path = rest.take(pathEnd)
                rest = rest.drop(pathEnd)
                if (path.isNotEmpty()) {
                    if (path[0] == '/' || path[0] == '\\') {
                        builder.path = mutableListOf("")
                        path = path.drop(1)
                    } else {
                        builder.path[builder.path.lastIndex] = ""
                    }
                    builder.addEncodedPathSegments(path)
                }
                if (rest.startsWith("?")) {
                    val queryEnd = rest.indexOf('#').let { if (it < 0) rest.length else it }
                    builder.query = parts(escape(rest.substring(1, queryEnd), QUERY, keep = true))
                    rest = rest.drop(queryEnd)
                }
                if (rest.startsWith("#")) builder.fragment = escape(rest.drop(1), FRAGMENT, keep = true, ascii = false)
                return builder
            }

            private fun parts(query: String): MutableList<Pair<String, String?>> =
                query.split('&').map { it.substringBefore('=') to if ('=' in it) it.substringAfter('=') else null }.toMutableList()
        }
    }

    companion object {
        private const val USER = " \"':;<=>@[]^`{}|/\\?#"
        private const val PATH = " \"<>^`{}|/\\?#"
        private const val QUERY = " \"'<>#"
        private const val COMPONENT = " !\"#$&'(),/:;<=>?@[]\\^`{|}~"
        private const val FRAGMENT = ""

        fun defaultPort(scheme: String): Int = if (scheme == "http") 80 else if (scheme == "https") 443 else -1
        fun String.toHttpUrl(): HttpUrl = Builder.parse(null, this).build()
        fun String.toHttpUrlOrNull(): HttpUrl? = try {
            toHttpUrl()
        } catch (e: IllegalArgumentException) {
            null
        }

        private fun escape(text: String, set: String, keep: Boolean = false, plus: Boolean = false, ascii: Boolean = true): String = buildString {
            var at = 0
            while (at < text.length) {
                val pair = text[at].isHighSurrogate() && at + 1 < text.length
                val piece = text.substring(at, at + if (pair) 2 else 1)
                val char = piece[0]
                at += piece.length
                when {
                    keep && char in "\t\n\u000C\r" -> Unit
                    plus && char == '+' -> append(if (keep) "+" else "%2B")
                    char.code < 0x20 || char.code == 0x7F || char.code >= 0x80 && ascii || char in set || char == '%' && !keep ->
                        piece.encodeToByteArray().forEach { append('%').append(it.toUByte().toString(16).uppercase().padStart(2, '0')) }
                    else -> append(piece)
                }
            }
        }

        private fun cleanHost(host: String): String? {
            if (':' in host) return InetAddress.literal(host.removeSurrounding("[", "]"))?.let(::shortest)
            val name = host.lowercase()
            // Names in other scripts would need the Punycode table; none of the apps' servers has one.
            if (name.isEmpty() || name.length > 253 || name.any { it.code <= 0x1F || it.code >= 0x7F || it in " #%/:?@[\\]" }) return null
            if (name.removeSuffix(".").split('.').any { it.isEmpty() || it.length > 63 }) return null
            return name
        }

        /** An IPv6 address with its longest run of zeros left out. */
        private fun shortest(bytes: ByteArray): String {
            if (bytes.size == 4) return bytes.joinToString(".") { (it.toInt() and 0xFF).toString() }
            val groups = (0 until 8).map { ((bytes[it * 2].toInt() and 0xFF) shl 8) or (bytes[it * 2 + 1].toInt() and 0xFF) }
            var best = -1
            var length = 0
            var at = 0
            while (at < 8) {
                val run = groups.drop(at).takeWhile { it == 0 }.size
                if (run > length && run >= 2) {
                    best = at
                    length = run
                }
                at += maxOf(run, 1)
            }
            fun text(part: List<Int>) = part.joinToString(":") { it.toString(16) }
            return if (best < 0) text(groups) else text(groups.take(best)) + "::" + text(groups.drop(best + length))
        }
    }
}
