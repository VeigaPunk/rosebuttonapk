package okhttp3

import java.io.IOException
import java.io.InterruptedIOException
import java.net.InetSocketAddress
import java.util.concurrent.TimeUnit
import javax.net.ssl.X509TrustManager
import kotlin.concurrent.Volatile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okio.BufferedSource

fun interface Interceptor {
    fun intercept(chain: Chain): Response

    interface Chain {
        fun request(): Request
        fun proceed(request: Request): Response

        /** Null until there is a connection, which is before the network interceptors run. */
        fun connection(): Connection?
        fun call(): Call
    }
}

class Route internal constructor(val socketAddress: InetSocketAddress)

class Connection internal constructor(private val route: Route) {
    fun route(): Route = route
}

interface Callback {
    fun onFailure(call: Call, e: IOException)
    fun onResponse(call: Call, response: Response)
}

interface Call {
    fun request(): Request
    fun execute(): Response
    fun enqueue(callback: Callback)
    fun cancel()
    fun isCanceled(): Boolean
    fun isExecuted(): Boolean
}

class ConnectionPool(@Suppress("UNUSED_PARAMETER") idle: Int = 5, @Suppress("UNUSED_PARAMETER") keep: Long = 5, @Suppress("UNUSED_PARAMETER") unit: TimeUnit = TimeUnit.MINUTES) {
    internal var onEvict: () -> Unit = {}
    fun evictAll() = onEvict()
}

class Dispatcher {
    /** Nothing to shut down: the threads are the system's. */
    val executorService = Threads

    object Threads {
        fun shutdown() = Unit
    }

    internal val calls = mutableSetOf<RealCall>()
    fun cancelAll() = opd.jvm.synchronized(this) { calls.toList() }.forEach { it.cancel() }
}

/** What a connection needs to know of its client; milliseconds, where 0 is no limit. */
internal class Limits(val connect: Long, val read: Long, val write: Long, val call: Long, val redirects: Boolean, val trust: X509TrustManager?, val dns: Dns)

/** Asked for `http` only; `https` is the system's own business. */
fun interface Dns {
    fun lookup(hostname: String): List<java.net.InetAddress>

    companion object {
        val SYSTEM = Dns { name -> java.net.InetAddress.lookUp(name).ifEmpty { throw java.net.UnknownHostException("Unable to resolve host \"$name\"") } }
    }
}

/** An answer whose body still comes in. [abort] may be called from any thread, also before the answer. */
internal class Exchange(val code: Int, val message: String, val headers: Headers, val source: BufferedSource, val protocol: Protocol = Protocol.HTTP_1_1)

/** Set by whoever does the work, so that [RealCall.cancel] can end it. */
internal class Abort {
    private var action: (() -> Unit)? = null
    @Volatile
    var done = false
        private set

    fun set(action: () -> Unit) {
        val now = opd.jvm.synchronized(this) {
            this.action = action
            done
        }
        if (now) action()
    }

    fun abort() {
        val action = opd.jvm.synchronized(this) {
            done = true
            action
        }
        action?.invoke()
    }
}

/**
 * OkHttp's client over the system's own networking: `https` goes through the system, which also checks
 * the certificate, and `http`, which the apps only allow at home, over a plain socket whose address the
 * network interceptors can look at before anything is sent.
 */
class OkHttpClient internal constructor(builder: Builder) {
    val followRedirects = builder.redirects
    val interceptors = builder.interceptors.toList()
    val networkInterceptors = builder.networkInterceptors.toList()
    val connectionPool = builder.pool
    val dispatcher = builder.dispatcher
    internal val limits = Limits(builder.connect, builder.read, builder.write, builder.call, builder.redirects, builder.trust, builder.dns)
    internal val secure = SecureTransport(limits).also { connectionPool.onEvict = it::reset }

    constructor() : this(Builder())

    fun newCall(request: Request): Call = RealCall(this, request)

    fun newBuilder() = Builder().also {
        it.interceptors += interceptors
        it.networkInterceptors += networkInterceptors
        it.redirects = followRedirects
        it.dispatcher = dispatcher
        it.connect = limits.connect
        it.read = limits.read
        it.write = limits.write
        it.call = limits.call
        it.trust = limits.trust
        it.dns = limits.dns
    }

    class Builder {
        internal val interceptors = mutableListOf<Interceptor>()
        internal val networkInterceptors = mutableListOf<Interceptor>()
        internal var redirects = true
        internal var pool = ConnectionPool()
        internal var dispatcher = Dispatcher()
        internal var connect = 10_000L
        internal var read = 10_000L
        internal var write = 10_000L
        internal var call = 0L
        internal var trust: X509TrustManager? = null
        internal var dns = Dns.SYSTEM

        fun addInterceptor(value: Interceptor) = apply { interceptors += value }
        fun addNetworkInterceptor(value: Interceptor) = apply { networkInterceptors += value }
        fun followRedirects(value: Boolean) = apply { redirects = value }
        fun followSslRedirects(@Suppress("UNUSED_PARAMETER") value: Boolean) = this
        fun retryOnConnectionFailure(@Suppress("UNUSED_PARAMETER") value: Boolean) = this
        fun connectionPool(value: ConnectionPool) = apply { pool = value }
        fun dispatcher(value: Dispatcher) = apply { dispatcher = value }
        fun dns(value: Dns) = apply { dns = value }
        fun connectTimeout(time: java.time.Duration) = apply { connect = time.toMillis() }
        fun connectTimeout(amount: Long, unit: TimeUnit) = apply { connect = unit.toMillis(amount) }
        fun readTimeout(amount: Long, unit: TimeUnit) = apply { read = unit.toMillis(amount) }
        fun writeTimeout(amount: Long, unit: TimeUnit) = apply { write = unit.toMillis(amount) }
        fun callTimeout(amount: Long, unit: TimeUnit) = apply { call = unit.toMillis(amount) }
        fun pingInterval(@Suppress("UNUSED_PARAMETER") amount: Long, @Suppress("UNUSED_PARAMETER") unit: TimeUnit) = this
        fun protocols(@Suppress("UNUSED_PARAMETER") value: List<Protocol>) = this
        fun cookieJar(@Suppress("UNUSED_PARAMETER") value: Any?) = this
        fun cache(@Suppress("UNUSED_PARAMETER") value: Any?) = this
        fun sslSocketFactory(@Suppress("UNUSED_PARAMETER") factory: javax.net.ssl.SSLSocketFactory, manager: X509TrustManager) = apply { trust = manager }

        /** Only used together with a pinned certificate, where the name says nothing. */
        fun hostnameVerifier(@Suppress("UNUSED_PARAMETER") verifier: (String, Any?) -> Boolean) = this
        fun build() = OkHttpClient(this)
    }
}

internal val background = CoroutineScope(SupervisorJob() + Dispatchers.IO)

internal class RealCall(private val client: OkHttpClient, private val original: Request) : Call {
    private val abort = Abort()
    @Volatile
    private var executed = false

    override fun request() = original
    override fun isCanceled() = abort.done
    override fun isExecuted() = executed
    override fun cancel() = abort.abort()

    override fun execute(): Response {
        opd.jvm.synchronized(this) {
            check(!executed) { "Already Executed" }
            executed = true
            client.dispatcher.calls += this
        }
        try {
            if (abort.done) throw IOException("Canceled")
            val response = Step(client.interceptors, 0, original, null) { connect(it) }.proceed(original)
            if (abort.done) {
                response.close()
                throw IOException("Canceled")
            }
            return response
        } catch (e: IOException) {
            // Whatever a cut connection looks like from the inside, the reason was the cancel.
            throw if (abort.done && e !is InterruptedIOException) IOException("Canceled") else e
        } finally {
            opd.jvm.synchronized(this) { client.dispatcher.calls -= this }
        }
    }

    override fun enqueue(callback: Callback) {
        background.launch {
            val response = try {
                execute()
            } catch (e: IOException) {
                return@launch callback.onFailure(this@RealCall, e)
            }
            callback.onResponse(this@RealCall, response)
        }
    }

    private fun connect(first: Request): Response {
        var request = first
        repeat(21) {
            val response = once(request)
            val next = if (client.followRedirects && response.isRedirect) response.header("Location")?.let(request.url::resolve) else null
            if (next == null) return response
            response.close()
            val same = next.host == request.url.host && next.port == request.url.port && next.scheme == request.url.scheme
            request = request.newBuilder().url(next).apply {
                if (!same) removeHeader("Authorization")
                if (response.code !in setOf(307, 308) && request.method != "HEAD") get()
            }.build()
        }
        throw IOException("Too many follow-up requests: 21")
    }

    private fun once(request: Request): Response {
        val plain = if (request.url.isHttps) null else PlainConnection.open(request.url, client.limits, abort)
        val connection = Connection(Route(InetSocketAddress(plain?.address, request.url.port)))
        try {
            return Step(client.networkInterceptors, 0, request, connection) { final ->
                val exchange = plain?.exchange(complete(final)) ?: client.secure.exchange(complete(final), abort)
                val type = with(MediaType) { exchange.headers["Content-Type"]?.toMediaTypeOrNull() }
                val length = exchange.headers["Content-Length"]?.toLongOrNull() ?: -1
                Response(final, exchange.protocol, exchange.code, exchange.message, exchange.headers, with(ResponseBody) { exchange.source.asResponseBody(type, length) })
            }.proceed(request)
        } catch (e: Throwable) {
            plain?.close()
            throw e
        }
    }

    private fun complete(request: Request) = request.newBuilder().apply {
        request.body?.contentType()?.let { header("Content-Type", it.toString()) }
        if (request.header("User-Agent") == null) header("User-Agent", "okhttp/5.4.0")
    }.build()

    private inner class Step(
        private val all: List<Interceptor>, private val at: Int, private val request: Request, private val connection: Connection?, private val end: (Request) -> Response,
    ) : Interceptor.Chain {
        override fun request() = request
        override fun connection() = connection
        override fun call(): Call = this@RealCall
        override fun proceed(request: Request): Response =
            if (at == all.size) end(request) else all[at].intercept(Step(all, at + 1, request, connection, end))
    }
}
