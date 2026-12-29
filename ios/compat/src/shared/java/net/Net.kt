@file:OptIn(ExperimentalForeignApi::class)

package java.net

import java.io.IOException
import java.io.InterruptedIOException
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned

open class SocketException(message: String? = null) : IOException(message)
class ConnectException(message: String? = null) : SocketException(message)
class NoRouteToHostException(message: String? = null) : SocketException(message)
class UnknownHostException(message: String? = null) : IOException(message)
class SocketTimeoutException(message: String? = null) : InterruptedIOException(message)
class URISyntaxException(text: String, reason: String) : Exception("$reason: $text")

private val PLAIN = Regex("[A-Za-z0-9._*-]")

object URLEncoder {
    fun encode(text: String, @Suppress("UNUSED_PARAMETER") charset: String): String = buildString {
        for (byte in text.encodeToByteArray()) {
            val char = (byte.toInt() and 0xFF).toChar()
            when {
                char == ' ' -> append('+')
                char.code < 0x80 && PLAIN.matches(char.toString()) -> append(char)
                else -> append('%').append(byte.toUByte().toString(16).uppercase().padStart(2, '0'))
            }
        }
    }
}

object URLDecoder {
    fun decode(text: String, @Suppress("UNUSED_PARAMETER") charset: String): String = unescape(text, plusIsSpace = true, strict = true)
}

internal fun unescape(text: String, plusIsSpace: Boolean = false, strict: Boolean = false): String {
    if ('%' !in text && (!plusIsSpace || '+' !in text)) return text
    val out = okio.Buffer()
    var at = 0
    while (at < text.length) {
        val char = text[at]
        val value = if (char == '%' && at + 2 < text.length + 0) text.substring(at + 1, at + 3).takeIf { it.all(::isHex) }?.toInt(16) else null
        when {
            value != null -> {
                out.writeByte(value)
                at += 2
            }
            char == '%' && strict -> throw IllegalArgumentException("Illegal hex characters in escape (%) pattern")
            char == '+' && plusIsSpace -> out.writeByte(' '.code)
            char.isHighSurrogate() && at + 1 < text.length -> {
                out.writeUtf8(text, at, at + 2)
                at++
            }
            else -> out.writeUtf8(char.toString())
        }
        at++
    }
    return out.readUtf8()
}

private fun isHex(char: Char) = char in '0'..'9' || char in 'a'..'f' || char in 'A'..'F'

/** RFC 2396 as `java.net.URI` reads it: an illegal character is an error and an odd host is no host. */
class URI(private val text: String) {
    val scheme: String?
    val rawAuthority: String?
    val rawUserInfo: String?
    val userInfo: String? get() = rawUserInfo?.let(::unescape)
    val host: String?
    val port: Int
    val rawPath: String?
    val rawQuery: String?
    val rawFragment: String?

    val path: String? get() = rawPath?.let(::unescape)
    val query: String? get() = rawQuery?.let(::unescape)
    val fragment: String? get() = rawFragment?.let(::unescape)
    val authority: String? get() = rawAuthority?.let(::unescape)
    val isAbsolute: Boolean get() = scheme != null
    val isOpaque: Boolean get() = rawPath == null

    init {
        text.forEachIndexed { at, char ->
            val fine = if (char == '%') text.length > at + 2 && isHex(text[at + 1]) && isHex(text[at + 2]) else char.code > 0x9F && !char.isWhitespace() || char in LEGAL
            if (!fine) throw URISyntaxException(text, "Illegal character at index $at")
        }
        if (text.isEmpty()) throw URISyntaxException(text, "Expected something")
        val parts = SHAPE.matchEntire(text) ?: throw URISyntaxException(text, "Not a URI")
        scheme = parts.groups[1]?.value
        if (scheme == null && ':' in text.substringBefore('/').substringBefore('?').substringBefore('#')) throw URISyntaxException(text, "Illegal character in scheme name")
        rawFragment = parts.groups[5]?.value
        val rest = parts.groups[2]?.value
        rawAuthority = rest?.ifEmpty { null }
        val opaque = scheme != null && rest == null && !parts.groups[3]!!.value.startsWith('/')
        if (opaque && parts.groups[3]!!.value.isEmpty() && parts.groups[4] == null) throw URISyntaxException(text, "Expected scheme-specific part")
        rawPath = if (opaque) null else parts.groups[3]!!.value
        rawQuery = if (opaque) null else parts.groups[4]?.value
        if (rest != null && rest.isEmpty() && rawPath.isNullOrEmpty()) throw URISyntaxException(text, "Expected authority")
        val server = rawAuthority?.let(SERVER::matchEntire)
        rawUserInfo = server?.groups?.get(1)?.value
        host = server?.groups?.get(2)?.value
        port = server?.groups?.get(3)?.value?.toIntOrNull() ?: -1
    }

    /** RFC 2396, 5.2. */
    fun resolve(other: String): URI {
        val given = create(other)
        if (given.isAbsolute || isOpaque) return given
        if (given.rawPath.isNullOrEmpty() && given.rawAuthority == null && given.rawQuery == null) return if (given.rawFragment == null) this else create(text.substringBefore('#') + "#" + given.rawFragment)
        val path = given.rawPath.orEmpty()
        val merged = if (given.rawAuthority != null || path.startsWith('/')) path else clean(rawPath.orEmpty().substringBeforeLast('/', "") + "/" + path)
        return create("$scheme:" + (given.rawAuthority ?: rawAuthority)?.let { "//$it" }.orEmpty() + merged + given.rawQuery?.let { "?$it" }.orEmpty() + given.rawFragment?.let { "#$it" }.orEmpty())
    }

    private fun clean(path: String): String {
        val kept = ArrayList<String>()
        val parts = path.split('/')
        parts.forEachIndexed { at, part ->
            when (part) {
                "." -> if (at == parts.lastIndex) kept += ""
                ".." -> {
                    if (kept.size > 1) kept.removeLast() else kept += part
                    if (at == parts.lastIndex) kept += ""
                }
                else -> kept += part
            }
        }
        return kept.joinToString("/")
    }

    override fun toString() = text
    override fun equals(other: Any?) = other is URI && other.text == text
    override fun hashCode() = text.hashCode()
    fun toASCIIString() = text

    companion object {
        private val LEGAL = (('a'..'z') + ('A'..'Z') + ('0'..'9') + "-_.!~*'();/?:@&=+$,[]#%".toList()).toSet()
        private val SHAPE = Regex("""(?:([A-Za-z][A-Za-z0-9+.-]*):)?(?://([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#([^#]*))?""")
        private val SERVER = Regex("""(?:([^@]*)@)?(\[[0-9A-Fa-f:.%]+]|(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)*[A-Za-z](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.?|\d{1,3}(?:\.\d{1,3}){3})(?::(\d*))?""")
        fun create(text: String) = try {
            URI(text)
        } catch (e: URISyntaxException) {
            throw IllegalArgumentException(e.message, e)
        }
    }
}

/** A numeric address. Names are only looked up by the connection that needs them. */
abstract class InetAddress internal constructor(val address: ByteArray, val hostName: String) {
    protected fun at(index: Int) = address[index].toInt() and 0xFF

    abstract val isLoopbackAddress: Boolean
    abstract val isLinkLocalAddress: Boolean
    abstract val isSiteLocalAddress: Boolean
    abstract val isAnyLocalAddress: Boolean
    abstract val hostAddress: String
    override fun toString() = "$hostName/$hostAddress"

    companion object {
        fun getByName(name: String): InetAddress {
            val text = name.removeSurrounding("[", "]").substringBefore('%')
            literal(text)?.let { return of(it, name) }
            return lookUp(name).firstOrNull() ?: throw UnknownHostException(name)
        }

        fun getByAddress(bytes: ByteArray) = of(bytes, "")

        internal fun of(bytes: ByteArray, name: String): InetAddress {
            val mapped = bytes.size == 16 && (0..9).all { bytes[it] == 0.toByte() } && bytes[10] == 0xFF.toByte() && bytes[11] == 0xFF.toByte()
            return if (bytes.size == 4) Inet4Address(bytes, name) else if (mapped) Inet4Address(bytes.copyOfRange(12, 16), name) else Inet6Address(bytes, name)
        }

        internal fun literal(text: String): ByteArray? {
            for ((family, size) in listOf(platform.posix.AF_INET to 4, platform.posix.AF_INET6 to 16)) {
                val bytes = ByteArray(size)
                val read = bytes.usePinned { inetPton(family, text, it.addressOf(0)) }
                if (read == 1) return bytes
            }
            return null
        }

        internal fun lookUp(name: String): List<InetAddress> = resolve(name).map { of(it, name) }
    }
}

class Inet4Address internal constructor(address: ByteArray, name: String) : InetAddress(address, name) {
    override val isLoopbackAddress get() = at(0) == 127
    override val isLinkLocalAddress get() = at(0) == 169 && at(1) == 254
    override val isSiteLocalAddress get() = at(0) == 10 || at(0) == 172 && at(1) in 16..31 || at(0) == 192 && at(1) == 168
    override val isAnyLocalAddress get() = address.all { it == 0.toByte() }
    override val hostAddress get() = address.joinToString(".") { (it.toInt() and 0xFF).toString() }
}

class Inet6Address internal constructor(address: ByteArray, name: String) : InetAddress(address, name) {
    override val isLoopbackAddress get() = (0..14).all { at(it) == 0 } && at(15) == 1
    override val isLinkLocalAddress get() = at(0) == 0xFE && at(1) and 0xC0 == 0x80
    override val isSiteLocalAddress get() = at(0) == 0xFE && at(1) and 0xC0 == 0xC0
    override val isAnyLocalAddress get() = address.all { it == 0.toByte() }
    override val hostAddress get() = (0 until 16 step 2).joinToString(":") { ((at(it) shl 8) or at(it + 1)).toString(16) }
}

class InetSocketAddress(val address: InetAddress?, val port: Int) {
    constructor(host: String, port: Int) : this(InetAddress.getByName(host), port)
}
