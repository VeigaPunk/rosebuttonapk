@file:OptIn(ExperimentalForeignApi::class)

package okhttp3

import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.SocketTimeoutException
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned
import okio.Buffer
import okio.BufferedSource
import okio.Sink
import okio.Source
import okio.Timeout
import okio.buffer
import platform.posix.EAGAIN
import platform.posix.EINTR
import platform.posix.SHUT_RDWR
import platform.posix.errno
import platform.posix.recv
import platform.posix.shutdown

/** One HTTP/1.1 exchange over a socket of its own. */
internal class PlainConnection private constructor(private val socket: Int, val address: InetAddress, private val limits: Limits) {
    private var open = true

    private val input = object : Source {
        override fun read(sink: Buffer, byteCount: Long): Long {
            val bytes = ByteArray(minOf(byteCount, 32 * 1024).toInt())
            while (true) {
                val count = bytes.usePinned { recv(socket, it.addressOf(0), bytes.size.convert(), 0) }.toInt()
                if (count > 0) {
                    sink.write(bytes, 0, count)
                    return count.toLong()
                }
                if (count == 0) return -1
                if (errno == EINTR) continue
                throw if (errno == EAGAIN) SocketTimeoutException("timeout") else IOException("the connection was lost")
            }
        }
        override fun timeout() = Timeout.NONE
        override fun close() = this@PlainConnection.close()
    }.buffer()

    private val output = object : Sink {
        override fun write(source: Buffer, byteCount: Long) {
            val bytes = source.readByteArray(byteCount)
            var at = 0
            while (at < bytes.size) {
                val count = bytes.usePinned { sendQuietly(socket, it.addressOf(at), bytes.size - at) }
                if (count > 0) at += count else if (errno != EINTR) throw if (errno == EAGAIN) SocketTimeoutException("timeout") else IOException("the connection was lost")
            }
        }
        override fun flush() = Unit
        override fun timeout() = Timeout.NONE
        override fun close() = Unit
    }.buffer()

    fun close() = opd.jvm.synchronized(this) {
        if (open) platform.posix.close(socket)
        open = false
    }

    private fun abort() = opd.jvm.synchronized(this) {
        if (open) shutdown(socket, SHUT_RDWR)
    }

    fun exchange(request: Request): Exchange {
        val url = request.url
        val body = request.body
        val length = body?.contentLength() ?: 0
        val target = url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: "")
        output.writeUtf8("${request.method} $target HTTP/1.1\r\n")
        if (request.header("Host") == null) {
            val name = if (':' in url.host) "[${url.host}]" else url.host
            output.writeUtf8("Host: $name${if (url.port == 80) "" else ":${url.port}"}\r\n")
        }
        request.headers.forEach { (name, value) -> if (!name.equals("Connection", true) && !name.equals("Content-Length", true)) output.writeUtf8("$name: $value\r\n") }
        output.writeUtf8("Connection: close\r\n")
        if (body != null) output.writeUtf8(if (length >= 0) "Content-Length: $length\r\n" else "Transfer-Encoding: chunked\r\n")
        output.writeUtf8("\r\n")
        if (body != null) {
            if (length >= 0) {
                body.writeTo(output)
            } else {
                val chunks = Chunks(output).buffer()
                body.writeTo(chunks)
                chunks.close()
            }
        }
        output.flush()

        while (true) {
            val status = STATUS.matchEntire(input.readUtf8Line() ?: throw IOException("unexpected end of stream")) ?: throw IOException("Unexpected status line")
            val headers = headers()
            val code = status.groupValues[1].toInt()
            if (code in 100..199) continue
            val bodyless = request.method == "HEAD" || code == 204 || code == 304
            val size = headers["Content-Length"]?.toLongOrNull()
            val source: BufferedSource = when {
                bodyless -> Limited(0).buffer()
                headers["Transfer-Encoding"].equals("chunked", ignoreCase = true) -> Chunked().buffer()
                size != null -> Limited(size).buffer()
                else -> input
            }
            return Exchange(code, status.groupValues[2], headers, source)
        }
    }

    private fun headers(): Headers {
        val all = mutableListOf<Pair<String, String>>()
        while (true) {
            val line = input.readUtf8Line() ?: throw IOException("unexpected end of stream")
            if (line.isEmpty()) return Headers(all)
            if (all.size > 200) throw IOException("too many headers")
            all += line.substringBefore(':').trim() to line.substringAfter(':', "").trim()
        }
    }

    private inner class Limited(private var left: Long) : Source {
        override fun read(sink: Buffer, byteCount: Long): Long {
            if (left == 0L) return -1
            val count = input.read(sink, minOf(byteCount, left))
            if (count < 0) throw IOException("unexpected end of stream")
            left -= count
            return count
        }
        override fun timeout() = Timeout.NONE
        override fun close() = this@PlainConnection.close()
    }

    private inner class Chunked : Source {
        private var left = 0L
        private var first = true
        private var done = false

        override fun read(sink: Buffer, byteCount: Long): Long {
            if (done) return -1
            if (left == 0L) {
                if (!first) input.readUtf8Line()
                first = false
                left = input.readUtf8Line()?.substringBefore(';')?.trim()?.toLongOrNull(16)?.takeIf { it >= 0 } ?: throw IOException("unexpected end of stream")
                if (left == 0L) {
                    headers()
                    done = true
                    return -1
                }
            }
            val count = input.read(sink, minOf(byteCount, left))
            if (count < 0) throw IOException("unexpected end of stream")
            left -= count
            return count
        }
        override fun timeout() = Timeout.NONE
        override fun close() = this@PlainConnection.close()
    }

    private class Chunks(private val out: okio.BufferedSink) : Sink {
        override fun write(source: Buffer, byteCount: Long) {
            if (byteCount == 0L) return
            out.writeUtf8(byteCount.toString(16)).writeUtf8("\r\n")
            out.write(source, byteCount)
            out.writeUtf8("\r\n")
        }
        override fun flush() = out.flush()
        override fun timeout() = Timeout.NONE
        override fun close() {
            out.writeUtf8("0\r\n\r\n")
        }
    }

    companion object {
        private val STATUS = Regex("""HTTP/1\.[01] (\d{3}) ?(.*)""")

        fun open(url: HttpUrl, limits: Limits, abort: Abort): PlainConnection {
            val addresses = limits.dns.lookup(url.host)
            var problem: IOException? = null
            for (address in addresses) {
                try {
                    val connection = PlainConnection(connect(address, url.port, limits), address, limits)
                    abort.set(connection::abort)
                    return connection
                } catch (e: IOException) {
                    if (abort.done) throw e
                    problem = e
                }
            }
            throw problem ?: ConnectException("Failed to connect to ${url.host}")
        }
    }
}
