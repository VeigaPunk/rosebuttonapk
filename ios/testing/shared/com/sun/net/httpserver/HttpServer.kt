package com.sun.net.httpserver

import java.io.BufferedInputStream
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.concurrent.Executor
import opd.jvm.Thread

/** Names are kept as the JDK's server keeps them: `Content-type`. */
class Headers : LinkedHashMapOfLists() {
    fun getFirst(name: String): String? = this[tidy(name)]?.firstOrNull()
    fun set(name: String, value: String) = set(name, listOf(value))
    fun add(name: String, value: String) = set(name, this[tidy(name)].orEmpty() + value)
}

open class LinkedHashMapOfLists(private val kept: LinkedHashMap<String, List<String>> = LinkedHashMap()) : Map<String, List<String>> by kept {
    protected fun tidy(name: String) = name.lowercase().replaceFirstChar { it.uppercase() }
    operator fun set(name: String, values: List<String>) {
        kept[tidy(name)] = values
    }

    override fun get(key: String) = kept[tidy(key)]
}

fun interface HttpHandler {
    fun handle(exchange: HttpExchange)
}

class HttpExchange internal constructor(private val socket: Socket, val requestMethod: String, val requestURI: URI, val requestHeaders: Headers, val requestBody: InputStream) {
    val responseHeaders = Headers()
    val localAddress get() = InetSocketAddress("127.0.0.1", socket.localPort)
    private val out = socket.getOutputStream()
    private var length = 0L

    /** As in the JDK: 0 is a body of unknown length, and -1 is none. */
    fun sendResponseHeaders(status: Int, length: Long) {
        this.length = length
        val lines = StringBuilder("HTTP/1.1 $status Status\r\n")
        for ((name, values) in responseHeaders) for (value in values) lines.append("$name: $value\r\n")
        lines.append(if (length == 0L) "Transfer-encoding: chunked\r\n" else "Content-length: ${maxOf(length, 0)}\r\n")
        out.write(lines.append("Connection: close\r\n\r\n").toString().encodeToByteArray())
        out.flush()
    }

    val responseBody: OutputStream = object : OutputStream() {
        private var ended = false
        override fun write(byte: Int) = write(byteArrayOf(byte.toByte()), 0, 1)
        override fun write(bytes: ByteArray, offset: Int, count: Int) {
            if (count == 0) return
            if (length == 0L) out.write((count.toString(16) + "\r\n").encodeToByteArray())
            out.write(bytes, offset, count)
            if (length == 0L) out.write("\r\n".encodeToByteArray())
        }

        override fun flush() = out.flush()
        override fun close() {
            if (ended) return
            ended = true
            if (length == 0L) out.write("0\r\n\r\n".encodeToByteArray())
            this@HttpExchange.close()
        }
    }

    fun close() = socket.close()
}

class HttpServer private constructor(private val socket: ServerSocket) {
    private var handler: HttpHandler? = null
    var executor: Executor? = null
    val address: InetSocketAddress get() = InetSocketAddress("127.0.0.1", socket.localPort)

    fun createContext(path: String, handler: HttpHandler) {
        require(path == "/")
        this.handler = handler
    }

    fun start() {
        Thread({
            while (!socket.isClosed) {
                val client = try {
                    socket.accept()
                } catch (_: Exception) {
                    break
                }
                Thread({
                    try {
                        read(client)?.let { handler!!.handle(it) }
                    } catch (_: Exception) {
                        client.close()
                    }
                }, "test-exchange").also { it.isDaemon = true }.start()
            }
        }, "test-server").also { it.isDaemon = true }.start()
    }

    fun stop(@Suppress("UNUSED_PARAMETER") seconds: Int) = socket.close()

    private fun read(client: Socket): HttpExchange? {
        val input = BufferedInputStream(client.getInputStream())
        fun line(): String? {
            val kept = ByteArrayOutputStream()
            while (true) {
                val byte = input.read()
                if (byte < 0) return null
                if (byte == '\n'.code) return kept.toByteArray().decodeToString().trimEnd('\r')
                kept.write(byte)
            }
        }
        val (method, path) = (line() ?: return null).split(' ')
        val headers = Headers()
        while (true) {
            val text = line() ?: return null
            if (text.isEmpty()) break
            headers.add(text.substringBefore(':'), text.substringAfter(':').trim())
        }
        val body = ByteArrayOutputStream()
        fun take(count: Int) = repeat(count) { body.write(input.read()) }
        if (headers.getFirst("Transfer-encoding").equals("chunked", ignoreCase = true)) {
            while (true) {
                val size = line()!!.trim().toInt(16)
                take(size)
                line()
                if (size == 0) break
            }
        } else {
            take(headers.getFirst("Content-length")?.toInt() ?: 0)
        }
        return HttpExchange(client, method, URI(path), headers, ByteArrayInputStream(body.toByteArray()))
    }

    companion object {
        fun create(address: InetSocketAddress, backlog: Int) = HttpServer(ServerSocket(address.port, backlog, address.address!!))
    }
}
