package dev.rosebutton.apk

import android.util.Log
import dev.rosebutton.apk.bridge.Hex
import dev.rosebutton.apk.bridge.Json
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors

/** Loopback HTTP server on 127.0.0.1:5190 exposing the same operations as window.RosebuttonNative. */
class BridgeHttpServer(private val runtime: BridgeRuntime, private val port: Int = BridgeRuntime.PORT) {
    private var serverSocket: ServerSocket? = null
    var boundPort: Int = -1
        private set
    private val workers = Executors.newFixedThreadPool(4) { r ->
        Thread(r, "rosebutton-http").apply { isDaemon = true }
    }

    fun start() {
        val socket = ServerSocket()
        socket.reuseAddress = true
        socket.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 16)
        serverSocket = socket
        boundPort = socket.localPort
        BridgeRuntime.httpListening = true
        Thread({ acceptLoop(socket) }, "rosebutton-http-accept").apply { isDaemon = true }.start()
    }

    fun stop() {
        try {
            serverSocket?.close()
        } catch (_: Throwable) {
        }
        BridgeRuntime.httpListening = false
        workers.shutdownNow()
    }

    private fun acceptLoop(socket: ServerSocket) {
        while (!socket.isClosed) {
            try {
                val client = socket.accept()
                workers.execute { handle(client) }
            } catch (t: Throwable) {
                if (socket.isClosed) break
                Log.w("Rosebutton", "http accept error: ${t.message}")
            }
        }
    }

    private fun handle(socket: Socket) {
        socket.use { s ->
            try {
                s.soTimeout = 5000
                val input = s.getInputStream()
                val output = s.getOutputStream()
                val requestLine = readLine(input, 8192) ?: return
                val parts = requestLine.split(" ")
                if (parts.size < 2) {
                    respondJson(output, 400, "Bad Request", Json.stringify(Json.obj("ok" to false, "code" to "E_REQUEST", "message" to "bad request line")))
                    return
                }
                val method = parts[0].uppercase()
                val target = parts[1]
                var contentLength = 0
                var headerBytes = requestLine.length
                while (true) {
                    val line = readLine(input, 8192) ?: return
                    if (line.isEmpty()) break
                    headerBytes += line.length
                    if (headerBytes > 32768) {
                        respondJson(output, 431, "Request Header Fields Too Large", errorBody("E_REQUEST", "headers too large"))
                        return
                    }
                    val colon = line.indexOf(':')
                    if (colon > 0 && line.substring(0, colon).trim().equals("Content-Length", ignoreCase = true)) {
                        val parsed = line.substring(colon + 1).trim().toIntOrNull()
                        if (parsed == null || parsed < 0) {
                            respondJson(output, 400, "Bad Request", errorBody("E_REQUEST", "invalid Content-Length"))
                            return
                        }
                        contentLength = parsed
                    }
                }
                if (contentLength > 1_048_576) {
                    respondJson(output, 413, "Payload Too Large", errorBody("E_REQUEST", "body too large"))
                    return
                }
                val body = ByteArray(contentLength)
                var read = 0
                while (read < contentLength) {
                    val n = input.read(body, read, contentLength - read)
                    if (n < 0) break
                    read += n
                }
                val bodyText = String(body, 0, read, Charsets.UTF_8)
                val path = target.substringBefore('?')
                val query = target.substringAfter('?', "")
                if (method == "OPTIONS") {
                    respond(output, 204, "No Content", "", "application/json; charset=utf-8")
                    return
                }
                route(output, method, path, query, bodyText)
                } catch (_: Throwable) {
                    try {
                        respondJson(s.getOutputStream(), 500, "Internal Server Error", errorBody("E_INTERNAL", "internal error"))
                    } catch (_: Throwable) {
                    }
                }
        }
    }

    private fun queryParameter(query: String, name: String): String? {
        if (query.isEmpty()) return null
        for (part in query.split('&')) {
            if (part.substringBefore('=') == name) return part.substringAfter('=', "")
        }
        return null
    }

    private fun route(output: OutputStream, method: String, path: String, query: String, body: String) {
        if (method == "GET") {
            when (path) {
                "/health" -> {
                    val health = Json.obj(
                        "ok" to true,
                        "bridge" to "rosebutton",
                        "version" to BridgeRuntime.VERSION,
                        "port" to BridgeRuntime.PORT,
                        "profile" to Json.obj(
                            "name" to "android",
                            "profiles" to runtime.engine.config.profiles,
                            "active" to runtime.engine.activeProfile,
                            "buttons" to 21,
                        ),
                            "hardware" to Json.obj(
                                "usb" to Json.obj(
                                    "connected" to runtime.usbConnected,
                                    "status" to runtime.usbStatus,
                                    "vendor_id" to runtime.usbVendorId,
                                    "product_id" to runtime.usbProductId,
                                ),
                                "calibration" to runtime.calibrationStatus(),
                                "loopback" to Json.obj("host" to "127.0.0.1", "port" to BridgeRuntime.PORT, "listening" to BridgeRuntime.httpListening),
                            ),
                    )
                    respondJson(output, 200, "OK", Json.stringify(health))
                }
                "/state" -> respondJson(output, 200, "OK", runtime.stateJson())
                "/components" -> respondJson(output, 200, "OK", runtime.componentsJson())
                "/profile" -> respondJson(output, 200, "OK", runtime.profileJson())
                "/correlation" -> respondRawJson(output, 200, "OK", runtime.correlationJson())
                "/spatial" -> {
                    val rawWindow = queryParameter(query, "window_ms") ?: queryParameter(query, "windowMs")
                    if (rawWindow == null) {
                        respondJson(output, 200, "OK", runtime.spatialJson())
                    } else {
                        val parsed = rawWindow.toDoubleOrNull()
                        if (parsed == null || !parsed.isFinite() || parsed <= 0.0) {
                            respondJson(output, 400, "Bad Request", errorBody("E_ARGUMENT", "window_ms must be a positive number"))
                        } else {
                            respondJson(output, 200, "OK", runtime.spatialWindowJson(parsed))
                        }
                    }
                }
                "/settings" -> respondJson(output, 200, "OK", runtime.settingsJson())
                "/services" -> respondJson(output, 200, "OK", runtime.probeServicesJson())
                "/openDesign/catalog" -> respondJson(output, 200, "OK", runtime.openDesignCatalogJson(false))
                "/self-improve" -> respondJson(output, 200, "OK", runtime.selfImproveHistoryJson())
                else -> respondJson(output, 404, "Not Found", errorBody("E_NOT_FOUND", "no such endpoint: $path"))
            }
            return
        }
        if (method == "POST") {
            when (path) {
                "/spatial", "/settings", "/services", "/openDesign/catalog", "/self-improve" -> {
                    respondJson(output, 405, "Method Not Allowed", errorBody("E_METHOD", "method $method not allowed"))
                    return
                }
                "/command" -> {
                    val trimmed = body.trim()
                    val command = if (trimmed.startsWith("{")) {
                        try {
                            JSONObject(trimmed).optString("command", "")
                        } catch (t: Throwable) {
                            respondJson(output, 400, "Bad Request", errorBody("E_JSON", "invalid JSON body"))
                            return
                        }
                    } else trimmed
                    if (command.isBlank()) {
                        respondJson(output, 400, "Bad Request", errorBody("E_EMPTY", "empty command"))
                    } else {
                        respondJson(output, 200, "OK", runtime.commandJson(command))
                    }
                }
                "/frame" -> handleFrame(output, body)
                "/calibration" -> {
                    val trimmed = body.trim()
                    val hex = if (trimmed.startsWith("{")) {
                        try {
                            JSONObject(trimmed).optString("hex", "")
                        } catch (t: Throwable) {
                            respondJson(output, 400, "Bad Request", errorBody("E_JSON", "invalid JSON body"))
                            return
                        }
                    } else trimmed
                    respondJson(output, 200, "OK", runtime.calibrationJson(hex))
                }
                "/correlation" -> {
                    respondJson(output, 200, "OK", runtime.setCorrelationJson(body))
                }
                "/press" -> {
                    val result = try {
                        val json = JSONObject(body)
                        val control = json.optString("control", "")
                        val event = json.optString("event", "")
                        val duration = if (json.has("duration_ms")) json.optLong("duration_ms", 0L) else json.optLong("durationMs", 0L)
                        if (control.isEmpty() || event.isEmpty()) {
                            errorBody("E_ARGUMENT", "control and event are required")
                        } else {
                            runtime.pressJson(control, event, duration)
                        }
                    } catch (_: Throwable) {
                        errorBody("E_JSON", "invalid press JSON")
                    }
                    respondJson(output, 200, "OK", result)
                }
                else -> respondJson(output, 404, "Not Found", errorBody("E_NOT_FOUND", "no such endpoint: $path"))
            }
            return
        }
        respondJson(output, 405, "Method Not Allowed", errorBody("E_METHOD", "method $method not allowed"))
    }

    private fun handleFrame(output: OutputStream, body: String) {
        val trimmed = body.trim()
        if (trimmed.startsWith("{")) {
            try {
                val json = JSONObject(trimmed)
                if (json.has("hex")) {
                    respondJson(output, 200, "OK", runtime.feedFrameJson(json.optString("hex")))
                    return
                }
                val reportId = if (json.has("reportId")) json.optInt("reportId", -1) else json.optInt("report_id", -1)
                val payloadHex = json.optString("payload", "")
                val payload = Hex.parse(payloadHex)
                if (reportId !in 0..255 || payload == null) {
                    respondJson(output, 400, "Bad Request", errorBody("E_SYNTAX", "frame JSON needs hex or reportId+payload"))
                    return
                }
                val wire = ByteArray(payload.size + 1)
                wire[0] = reportId.toByte()
                payload.copyInto(wire, 1)
                respondJson(output, 200, "OK", Json.stringify(runtime.feedFrameBytes(wire)))
            } catch (_: Throwable) {
                respondJson(output, 400, "Bad Request", errorBody("E_JSON", "invalid frame JSON"))
            }
            return
        }
        respondJson(output, 200, "OK", runtime.feedFrameJson(trimmed))
    }

    private fun readLine(input: InputStream, max: Int): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b < 0) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) {
                if (sb.isNotEmpty() && sb[sb.length - 1] == '\r') sb.setLength(sb.length - 1)
                return sb.toString()
            }
            if (sb.length >= max) return null
            sb.append(b.toChar())
        }
    }

    private fun errorBody(code: String, message: String): String =
        Json.stringify(Json.obj("ok" to false, "code" to code, "message" to message))

    private fun respondJson(output: OutputStream, status: Int, reason: String, json: String) {
        respond(output, status, reason, json, "application/json; charset=utf-8")
    }

    private fun respondRawJson(output: OutputStream, status: Int, reason: String, json: String) {
        respond(output, status, reason, json, "application/json; charset=utf-8")
    }

    private fun respond(output: OutputStream, status: Int, reason: String, body: String, contentType: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val headers = buildString {
            append("HTTP/1.1 $status $reason\r\n")
            append("Content-Type: $contentType\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Connection: close\r\n")
            append("Cache-Control: no-store\r\n")
            append("Access-Control-Allow-Origin: *\r\n")
            append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n")
            append("Access-Control-Allow-Headers: Content-Type\r\n")
            append("\r\n")
        }
        output.write(headers.toByteArray(Charsets.US_ASCII))
        if (bytes.isNotEmpty()) output.write(bytes)
        output.flush()
    }
}
