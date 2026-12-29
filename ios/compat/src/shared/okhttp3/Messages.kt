package okhttp3

import java.io.Closeable
import java.io.File
import java.io.IOException
import okio.Buffer
import okio.BufferedSink
import okio.BufferedSource
import okio.ByteString
import okio.buffer

class Headers internal constructor(private val all: List<Pair<String, String>>) : Iterable<Pair<String, String>> {
    val size: Int get() = all.size
    operator fun get(name: String): String? = all.lastOrNull { it.first.equals(name, ignoreCase = true) }?.second
    fun name(index: Int) = all[index].first
    fun value(index: Int) = all[index].second
    fun values(name: String) = all.filter { it.first.equals(name, ignoreCase = true) }.map { it.second }
    fun names(): Set<String> = all.map { it.first }.toSet()
    override fun iterator() = all.iterator()
    fun newBuilder() = Builder().also { it.all += all }

    class Builder {
        internal val all = mutableListOf<Pair<String, String>>()
        fun add(name: String, value: String) = apply {
            require(name.isNotEmpty() && name.all { it in '!'..'~' }) { "Unexpected char in header name: $name" }
            // The value is not in the message, because it may be a key.
            require(value.all { it == '\t' || it in ' '..'~' }) { "Unexpected char in $name value" }
            all += name to value.trim()
        }
        fun set(name: String, value: String) = removeAll(name).add(name, value)
        fun removeAll(name: String) = apply { all.removeAll { it.first.equals(name, ignoreCase = true) } }
        fun build() = Headers(all.toList())
    }

    companion object {
        fun headersOf(vararg pairs: String) = Builder().apply { pairs.toList().chunked(2).forEach { add(it[0], it[1]) } }.build()
        fun Map<String, String>.toHeaders() = Builder().also { builder -> forEach { (name, value) -> builder.add(name, value) } }.build()
    }
}

class MediaType private constructor(private val text: String, val type: String, val subtype: String) {
    override fun toString() = text
    override fun equals(other: Any?) = other is MediaType && other.text == text
    override fun hashCode() = text.hashCode()

    companion object {
        private val SHAPE = Regex("""([a-zA-Z0-9-!#$%&'*+.^_`{|}~]+)/([a-zA-Z0-9-!#$%&'*+.^_`{|}~]+)\s*(;.*)?""")
        fun String.toMediaTypeOrNull(): MediaType? = SHAPE.matchEntire(this)?.let { MediaType(this, it.groupValues[1].lowercase(), it.groupValues[2].lowercase()) }
        fun String.toMediaType(): MediaType = toMediaTypeOrNull() ?: throw IllegalArgumentException("No subtype found for: \"$this\"")
    }
}

enum class Protocol { HTTP_1_1, HTTP_2 }

abstract class RequestBody {
    abstract fun contentType(): MediaType?
    open fun contentLength(): Long = -1
    abstract fun writeTo(sink: BufferedSink)

    companion object {
        fun ByteArray.toRequestBody(type: MediaType? = null, offset: Int = 0, count: Int = size): RequestBody = object : RequestBody() {
            override fun contentType() = type
            override fun contentLength() = count.toLong()
            override fun writeTo(sink: BufferedSink) {
                sink.write(this@toRequestBody, offset, count)
            }
        }

        fun String.toRequestBody(type: MediaType? = null): RequestBody =
            encodeToByteArray().toRequestBody(if (type != null && "charset" !in type.toString()) with(MediaType) { "$type; charset=utf-8".toMediaType() } else type)

        fun ByteString.toRequestBody(type: MediaType? = null): RequestBody = toByteArray().toRequestBody(type)

        fun File.asRequestBody(type: MediaType? = null): RequestBody = object : RequestBody() {
            override fun contentType() = type
            override fun contentLength() = length()
            override fun writeTo(sink: BufferedSink) = inputStream().use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    sink.write(buffer, 0, count)
                }
            }
        }
    }
}

class MultipartBody private constructor(private val boundary: String, private val type: MediaType, private val parts: List<Part>) : RequestBody() {
    class Part internal constructor(internal val headers: Headers?, internal val body: RequestBody) {
        companion object {
            fun create(headers: Headers?, body: RequestBody) = Part(headers, body)
            fun create(body: RequestBody) = Part(null, body)
            fun createFormData(name: String, value: String) = createFormData(name, null, with(RequestBody) { value.encodeToByteArray().toRequestBody() })
            fun createFormData(name: String, filename: String?, body: RequestBody): Part {
                fun quoted(text: String) = "\"" + text.replace("\n", "%0A").replace("\r", "%0D").replace("\"", "%22") + "\""
                val line = "form-data; name=" + quoted(name) + if (filename != null) "; filename=" + quoted(filename) else ""
                // Names outside ASCII are allowed here, so the check of Headers.Builder does not apply.
                return Part(Headers(listOf("Content-Disposition" to line)), body)
            }
        }
    }

    private fun head(part: Part) = buildString {
        append("--").append(boundary).append("\r\n")
        part.headers?.forEach { (name, value) -> append(name).append(": ").append(value).append("\r\n") }
        part.body.contentType()?.let { append("Content-Type: ").append(it).append("\r\n") }
        part.body.contentLength().takeIf { it >= 0 }?.let { append("Content-Length: ").append(it).append("\r\n") }
        append("\r\n")
    }
    private val end = "--$boundary--\r\n"

    override fun contentType() = with(MediaType) { "$type; boundary=$boundary".toMediaType() }

    override fun contentLength(): Long {
        if (parts.any { it.body.contentLength() < 0 }) return -1
        return parts.sumOf { head(it).encodeToByteArray().size + it.body.contentLength() + 2 } + end.length
    }

    override fun writeTo(sink: BufferedSink) {
        parts.forEach {
            sink.writeUtf8(head(it))
            it.body.writeTo(sink)
            sink.writeUtf8("\r\n")
        }
        sink.writeUtf8(end)
    }

    class Builder(private val boundary: String = java.util.UUID.randomUUID().toString()) {
        private var type = MIXED
        private val parts = mutableListOf<Part>()
        fun setType(value: MediaType) = apply { type = value }
        fun addPart(part: Part) = apply { parts += part }
        fun addFormDataPart(name: String, value: String) = addPart(Part.createFormData(name, value))
        fun addFormDataPart(name: String, filename: String?, body: RequestBody) = addPart(Part.createFormData(name, filename, body))
        fun build(): MultipartBody {
            check(parts.isNotEmpty()) { "Multipart body must have at least one part." }
            return MultipartBody(boundary, type, parts.toList())
        }
    }

    companion object {
        val MIXED = with(MediaType) { "multipart/mixed".toMediaType() }
        val FORM = with(MediaType) { "multipart/form-data".toMediaType() }
    }
}

class Request internal constructor(val url: HttpUrl, val method: String, val headers: Headers, val body: RequestBody?, private val tags: Map<Any, Any>) {
    val isHttps: Boolean get() = url.isHttps
    fun header(name: String): String? = headers[name]
    fun headers(name: String): List<String> = headers.values(name)
    fun tag(): Any? = tags[Any::class]
    fun newBuilder() = Builder().also {
        it.url = url
        it.method = method
        it.headers = headers.newBuilder()
        it.body = body
        it.tags = tags
    }
    override fun toString() = "Request{method=$method, url=${url.redact()}}"

    open class Builder {
        internal var url: HttpUrl? = null
        internal var method = "GET"
        internal var headers = Headers.Builder()
        internal var body: RequestBody? = null
        internal var tags = emptyMap<Any, Any>()

        fun url(value: HttpUrl) = apply { url = value }
        fun url(value: String) = apply { url = with(HttpUrl) { value.toHttpUrl() } }
        fun header(name: String, value: String) = apply { headers.set(name, value) }
        fun addHeader(name: String, value: String) = apply { headers.add(name, value) }
        fun removeHeader(name: String) = apply { headers.removeAll(name) }
        fun headers(value: Headers) = apply { headers = value.newBuilder() }
        fun get() = method("GET", null)
        fun head() = method("HEAD", null)
        fun post(value: RequestBody) = method("POST", value)
        fun put(value: RequestBody) = method("PUT", value)
        fun patch(value: RequestBody) = method("PATCH", value)
        fun delete(value: RequestBody? = null) = method("DELETE", value)
        fun tag(value: Any?) = apply { tags = if (value == null) emptyMap() else mapOf(Any::class to value) }
        fun method(name: String, value: RequestBody?) = apply {
            require(name !in setOf("POST", "PUT", "PATCH") || value != null) { "method $name must have a request body." }
            require(name !in setOf("GET", "HEAD") || value == null) { "method $name must not have a request body." }
            method = name
            body = value
        }
        fun build() = Request(url ?: throw IllegalStateException("url == null"), method, headers.build(), body, tags)
    }
}

abstract class ResponseBody : Closeable {
    abstract fun contentType(): MediaType?
    abstract fun contentLength(): Long
    abstract fun source(): BufferedSource

    fun string(): String = use { source().readUtf8() }
    fun bytes(): ByteArray = use { source().readByteArray() }
    fun byteStream(): java.io.InputStream = SourceStream(source())
    override fun close() = source().close()

    companion object {
        fun BufferedSource.asResponseBody(type: MediaType? = null, length: Long = -1): ResponseBody = object : ResponseBody() {
            override fun contentType() = type
            override fun contentLength() = length
            override fun source() = this@asResponseBody
        }
        fun ByteArray.toResponseBody(type: MediaType? = null): ResponseBody = Buffer().write(this).asResponseBody(type, size.toLong())
        fun String.toResponseBody(type: MediaType? = null): ResponseBody = encodeToByteArray().toResponseBody(type)
    }
}

private class SourceStream(private val source: BufferedSource) : java.io.InputStream() {
    override fun read(): Int = if (source.exhausted()) -1 else source.readByte().toInt() and 0xFF
    override fun read(buffer: ByteArray, offset: Int, length: Int): Int = if (length == 0) 0 else source.read(buffer, offset, length)
    override fun close() = source.close()
}

class Response internal constructor(
    val request: Request, val protocol: Protocol, val code: Int, val message: String, val headers: Headers, val body: ResponseBody,
) : Closeable {
    val isSuccessful: Boolean get() = code in 200..299
    val isRedirect: Boolean get() = code in setOf(300, 301, 302, 303, 307, 308)
    fun header(name: String): String? = headers[name]
    fun header(name: String, otherwise: String?): String? = headers[name] ?: otherwise

    fun peekBody(most: Long): ResponseBody {
        val peeked = body.source().peek()
        val kept = Buffer()
        while (kept.size < most && peeked.read(kept, most - kept.size) >= 0) Unit
        return with(ResponseBody) { kept.asResponseBody(body.contentType(), kept.size) }
    }

    fun newBuilder() = Builder().also {
        it.request = request
        it.protocol = protocol
        it.code = code
        it.message = message
        it.headers = headers.newBuilder()
        it.body = body
    }

    override fun close() = body.close()

    class Builder {
        internal var request: Request? = null
        internal var protocol = Protocol.HTTP_1_1
        internal var code = -1
        internal var message = ""
        internal var headers = Headers.Builder()
        internal var body: ResponseBody = with(ResponseBody) { ByteArray(0).toResponseBody() }
        fun request(value: Request) = apply { request = value }
        fun protocol(value: Protocol) = apply { protocol = value }
        fun code(value: Int) = apply { code = value }
        fun message(value: String) = apply { message = value }
        fun header(name: String, value: String) = apply { headers.set(name, value) }
        fun addHeader(name: String, value: String) = apply { headers.add(name, value) }
        fun removeHeader(name: String) = apply { headers.removeAll(name) }
        fun headers(value: Headers) = apply { headers = value.newBuilder() }
        fun body(value: ResponseBody) = apply { body = value }
        fun build(): Response {
            check(code >= 0) { "code < 0: $code" }
            return Response(checkNotNull(request) { "request == null" }, protocol, code, message, headers.build(), body)
        }
    }
}
