@file:OptIn(ExperimentalForeignApi::class)

package java.net

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlin.concurrent.Volatile
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.IntVar
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.alloc
import kotlinx.cinterop.convert
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.sizeOf
import kotlinx.cinterop.usePinned
import kotlinx.cinterop.value
import opd.jvm.synchronized
import platform.posix.AF_INET
import platform.posix.AF_INET6
import platform.posix.EAGAIN
import platform.posix.EINTR
import platform.posix.F_GETFL
import platform.posix.F_SETFL
import platform.posix.O_NONBLOCK
import platform.posix.POLLIN
import platform.posix.SHUT_RDWR
import platform.posix.SHUT_WR
import platform.posix.SOCK_STREAM
import platform.posix.SOL_SOCKET
import platform.posix.SO_RCVTIMEO
import platform.posix.SO_REUSEADDR
import platform.posix.accept
import platform.posix.bind
import platform.posix.close
import platform.posix.errno
import platform.posix.fcntl
import platform.posix.getsockname
import platform.posix.listen
import platform.posix.poll
import platform.posix.pollfd
import platform.posix.recv
import platform.posix.setsockopt
import platform.posix.shutdown
import platform.posix.socket
import platform.posix.socklen_tVar
import platform.posix.timeval
import platform.posix.usleep

/** The system may give a closed number to the next socket, so it is closed when nobody uses it any more. */
private class Handle(private val number: Int) {
    private var users = 0

    /** Whether the number was given back to the system. */
    @Volatile
    var free = false
        private set

    @Volatile
    var closed = false
        private set

    fun <T> use(block: (Int) -> T): T {
        synchronized(this) {
            if (closed) throw SocketException("Socket closed")
            users++
        }
        try {
            return block(number)
        } finally {
            synchronized(this) { if (--users == 0 && closed) giveBack() }
        }
    }

    fun close() = synchronized(this) {
        if (closed) return@synchronized
        closed = true
        shutdown(number, SHUT_RDWR)
        if (users == 0) giveBack()
    }

    private fun giveBack() {
        close(number)
        free = true
    }
}

private fun name(address: InetAddress, port: Int): ByteArray {
    val short = address.address.size == 4
    val name = ByteArray(if (short) 16 else 28)
    okhttp3.family(if (short) AF_INET else AF_INET6, name.size).copyInto(name)
    name[2] = (port shr 8).toByte()
    name[3] = port.toByte()
    address.address.copyInto(name, if (short) 4 else 8)
    return name
}

class ServerSocket() : java.io.Closeable {
    constructor(port: Int, backlog: Int = 50, address: InetAddress = InetAddress.getByName("127.0.0.1")) : this() {
        bind(InetSocketAddress(address, port), backlog)
    }

    var reuseAddress = true
    var localPort = -1
        private set
    private var handle: Handle? = null
    var isClosed = false
        private set

    fun bind(to: InetSocketAddress, backlog: Int = 50) {
        val address = to.address ?: throw SocketException("Unresolved address")
        val name = name(address, to.port)
        val made = socket(if (name.size == 16) AF_INET else AF_INET6, SOCK_STREAM, 0)
        if (made < 0) throw SocketException("no socket")
        memScoped {
            val on = alloc<IntVar>()
            on.value = 1
            if (reuseAddress) setsockopt(made, SOL_SOCKET, SO_REUSEADDR, on.ptr, sizeOf<IntVar>().convert())
            val fine = name.usePinned { bind(made, it.addressOf(0).reinterpret(), name.size.convert()) } == 0 && listen(made, backlog) == 0
            if (!fine) {
                close(made)
                throw BindException("Address already in use")
            }
            val size = alloc<socklen_tVar>()
            size.value = name.size.convert()
            name.usePinned { getsockname(made, it.addressOf(0).reinterpret(), size.ptr) }
        }
        fcntl(made, F_SETFL, fcntl(made, F_GETFL, 0) or O_NONBLOCK)
        localPort = (name[2].toInt() and 0xFF shl 8) or (name[3].toInt() and 0xFF)
        handle = Handle(made)
    }

    fun accept(): Socket = (handle ?: throw SocketException("Socket is not bound yet")).let { handle ->
        handle.use { number ->
            while (true) {
                if (handle.closed) throw SocketException("Socket closed")
                val got = accept(number, null, null)
                if (got >= 0) {
                    okhttp3.quieten(got)
                    fcntl(got, F_SETFL, fcntl(got, F_GETFL, 0) and O_NONBLOCK.inv())
                    return@use Socket(got)
                }
                if (errno != EAGAIN && errno != EINTR) throw SocketException("the socket no longer accepts")
                memScoped {
                    val asked = alloc<pollfd>()
                    asked.fd = number
                    asked.events = POLLIN.convert()
                    poll(asked.ptr, 1.convert(), 200)
                }
            }
            @Suppress("UNREACHABLE_CODE")
            error("")
        }
    }

    override fun close() {
        isClosed = true
        val handle = handle ?: return
        handle.close()
        // A thread that waits in accept() lets go within 200 ms. Until then the port is taken, and a server that starts again needs it.
        for (turn in 0 until 200) {
            if (handle.free) return
            usleep(5_000u)
        }
    }
}

class BindException(message: String? = null) : SocketException(message)

class Socket internal constructor(number: Int) : java.io.Closeable {
    constructor(host: String, port: Int) : this(InetAddress.getByName(host), port)
    constructor(address: InetAddress, port: Int) : this(okhttp3.connect(address, port, okhttp3.Limits(0, 0, 0, 0, false, null, okhttp3.Dns.SYSTEM)))

    private val handle = Handle(number)
    val isClosed: Boolean get() = handle.closed
    var tcpNoDelay = false

    /** Milliseconds a read may wait; 0 is no limit. */
    var soTimeout: Int = 0
        set(value) {
            field = value
            handle.use { number ->
                memScoped {
                    val time = alloc<timeval>()
                    time.tv_sec = (value / 1000).convert()
                    time.tv_usec = (value % 1000 * 1000).convert()
                    setsockopt(number, SOL_SOCKET, SO_RCVTIMEO, time.ptr, sizeOf<timeval>().convert())
                }
            }
        }

    private val input = object : InputStream() {
        override fun read(): Int = ByteArray(1).let { if (read(it, 0, 1) < 0) -1 else it[0].toInt() and 0xFF }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int = if (length == 0) 0 else handle.use { number ->
            while (true) {
                val count = buffer.usePinned { recv(number, it.addressOf(offset), length.convert(), 0) }.toInt()
                if (count > 0) return@use count
                if (count == 0) return@use if (handle.closed) throw SocketException("Socket closed") else -1
                if (errno == EINTR) continue
                throw if (errno == EAGAIN) SocketTimeoutException("Read timed out") else SocketException("Connection reset")
            }
            @Suppress("UNREACHABLE_CODE")
            -1
        }

        override fun close() = this@Socket.close()
    }

    private val output = object : OutputStream() {
        override fun write(value: Int) = write(byteArrayOf(value.toByte()), 0, 1)

        override fun write(buffer: ByteArray, offset: Int, length: Int) {
            if (length == 0) return
            handle.use { number ->
                var at = offset
                while (at < offset + length) {
                    val count = buffer.usePinned { okhttp3.sendQuietly(number, it.addressOf(at), offset + length - at) }
                    if (count > 0) at += count else if (errno != EINTR) throw SocketException("Broken pipe")
                }
            }
        }

        override fun close() = this@Socket.close()
    }

    fun getInputStream(): InputStream = input
    fun getOutputStream(): OutputStream = output
    val localPort: Int
        get() = handle.use { number ->
            val name = ByteArray(28)
            memScoped {
                val size = alloc<socklen_tVar>()
                size.value = name.size.convert()
                name.usePinned { getsockname(number, it.addressOf(0).reinterpret(), size.ptr) }
            }
            (name[2].toInt() and 0xFF shl 8) or (name[3].toInt() and 0xFF)
        }

    fun shutdownOutput() = handle.use { shutdown(it, SHUT_WR); Unit }
    override fun close() = handle.close()
}
