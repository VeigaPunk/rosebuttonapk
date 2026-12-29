package java.net

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.TimeUnit

class MalformedURLException(message: String) : IOException(message)

class URL(private val text: String) {
    private val uri = try {
        URI(text.trim())
    } catch (e: URISyntaxException) {
        throw MalformedURLException(e.message.orEmpty())
    }

    val protocol: String = uri.scheme?.lowercase()?.takeIf { it == "http" || it == "https" } ?: throw MalformedURLException("unknown protocol: ${uri.scheme}")
    val host: String get() = uri.host.orEmpty()
    val port: Int get() = uri.port
    val defaultPort: Int get() = if (protocol == "http") 80 else 443
    val path: String get() = uri.rawPath.orEmpty()
    val query: String? get() = uri.rawQuery

    fun openConnection(): URLConnection = HttpURLConnection(text.trim())
    override fun toString() = text
}

abstract class URLConnection

/** One request through the client of this folder, sent when its answer is first asked for. */
class HttpURLConnection internal constructor(private val url: String) : URLConnection() {
    var instanceFollowRedirects = true
    var connectTimeout = 0
    var readTimeout = 0
    var useCaches = true
    var doOutput = false
    var requestMethod = "GET"

    private val asked = LinkedHashMap<String, String>()
    private var length = -1L
    private var body: java.io.File? = null
    private var client: okhttp3.OkHttpClient? = null
    private var call: okhttp3.Call? = null
    private var answer: okhttp3.Response? = null
    private var gone = false

    fun setRequestProperty(name: String, value: String) {
        asked.keys.removeAll { it.equals(name, ignoreCase = true) }
        asked[name] = value
    }

    fun getRequestProperty(name: String): String? = asked.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
    fun setFixedLengthStreamingMode(length: Long) {
        this.length = length
    }

    fun setFixedLengthStreamingMode(length: Int) = setFixedLengthStreamingMode(length.toLong())
    fun connect() = Unit

    /** The body waits in a file, whatever its size. */
    val outputStream: OutputStream by lazy {
        val file = java.io.File.createTempFile("body", ".tmp")
        body = file
        java.io.FileOutputStream(file)
    }

    private fun answer(): okhttp3.Response {
        answer?.let { return it }
        if (gone) throw IOException("the connection was closed")
        val made = okhttp3.OkHttpClient.Builder()
            .connectTimeout(connectTimeout.toLong(), TimeUnit.MILLISECONDS).readTimeout(readTimeout.toLong(), TimeUnit.MILLISECONDS)
            .writeTimeout(readTimeout.toLong(), TimeUnit.MILLISECONDS).followRedirects(instanceFollowRedirects).build()
        client = made
        val address = with(okhttp3.HttpUrl) { url.toHttpUrlOrNull() } ?: throw MalformedURLException(url)
        val file = body
        if (file != null && length >= 0 && file.length() != length) throw IOException("the body has another length than announced")
        val sent = if (!doOutput) null else object : okhttp3.RequestBody() {
            override fun contentType(): okhttp3.MediaType? = null
            override fun contentLength(): Long = file?.length() ?: 0
            override fun writeTo(sink: okio.BufferedSink) {
                val part = ByteArray(64 * 1024)
                file?.inputStream()?.use { input ->
                    while (true) {
                        val count = input.read(part)
                        if (count < 0) break
                        sink.write(part, 0, count)
                    }
                }
            }
        }
        val request = okhttp3.Request.Builder().url(address).method(requestMethod, sent).apply { asked.forEach { (name, value) -> header(name, value) } }.build()
        return made.newCall(request).also { call = it }.execute().also { answer = it }
    }

    val responseCode: Int get() = answer().code
    val contentType: String? get() = getHeaderField("Content-Type")
    fun getHeaderField(name: String): String? = answer().header(name)

    private val stream: InputStream by lazy { answer().body.byteStream() }
    val inputStream: InputStream get() = if (responseCode >= 400) throw IOException("Server returned HTTP response code: $responseCode") else stream
    val errorStream: InputStream? get() = answer?.takeIf { it.code >= 400 }?.let { stream }

    fun disconnect() {
        gone = true
        if (answer == null) call?.cancel()
        answer?.close()
        client?.connectionPool?.evictAll()
        body?.delete()
    }
}
