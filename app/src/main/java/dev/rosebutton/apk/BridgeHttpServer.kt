package dev.rosebutton.apk

import android.util.Log
import dev.rosebutton.apk.bridge.BridgeEventHub
import dev.rosebutton.apk.bridge.BridgeProtocol
import dev.rosebutton.apk.bridge.Hex
import dev.rosebutton.apk.bridge.Json
import org.json.JSONObject
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Loopback HTTP server on 127.0.0.1:5190 exposing the same operations as window.RosebuttonNative. */
class BridgeHttpServer(private val runtime: BridgeRuntime, private val port: Int = BridgeRuntime.PORT) {
    private var serverSocket: ServerSocket? = null
    var boundPort: Int = -1
        private set
    private val workers = Executors.newFixedThreadPool(4) { r ->
        Thread(r, "rosebutton-http").apply { isDaemon = true }
    }
    @Volatile private var stopped = false
    private val sseLock = Any()
    private val sseClients = CopyOnWriteArrayList<SseClient>()

    fun start() {
        stopped = false
        val socket = ServerSocket()
        socket.reuseAddress = true
        socket.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 16)
        serverSocket = socket
        boundPort = socket.localPort
        BridgeRuntime.httpListening = true
        Thread({ acceptLoop(socket) }, "rosebutton-http-accept").apply { isDaemon = true }.start()
    }

    fun stop() {
        stopped = true
        try {
            serverSocket?.close()
        } catch (_: Throwable) {
        }
        val clients = synchronized(sseLock) { sseClients.toList().also { sseClients.clear() } }
        for (client in clients) client.close()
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
        var keepOpen = false
        try {
            socket.soTimeout = 5000
            // readLine() pulls single bytes; buffering keeps that from being one syscall per byte.
            val input = socket.getInputStream().buffered()
            val output = socket.getOutputStream()
            val requestLine = readLine(input, 8192) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) {
                respondJson(output, 400, "Bad Request", Json.stringify(Json.obj("ok" to false, "code" to "E_REQUEST", "message" to "bad request line")))
                return
            }
            val method = parts[0].uppercase()
            val target = parts[1]
            var contentLength = 0
            var originHeader: String? = null
            var contentTypeHeader: String? = null
            var hostHeader: String? = null
            var hostHeaderCount = 0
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
                if (colon > 0) {
                    val headerName = line.substring(0, colon).trim()
                    val headerValue = line.substring(colon + 1).trim()
                    if (headerName.equals("Content-Length", ignoreCase = true)) {
                        val parsed = headerValue.toIntOrNull()
                        if (parsed == null || parsed < 0) {
                            respondJson(output, 400, "Bad Request", errorBody("E_REQUEST", "invalid Content-Length"))
                            return
                        }
                        contentLength = parsed
                    } else if (headerName.equals("Origin", ignoreCase = true)) {
                        originHeader = headerValue
                    } else if (headerName.equals("Content-Type", ignoreCase = true)) {
                        contentTypeHeader = headerValue
                    } else if (headerName.equals("Host", ignoreCase = true)) {
                        hostHeader = headerValue
                        hostHeaderCount++
                    }
                }
            }
            if (hostHeaderCount != 1 || !loopbackHostAllowed(hostHeader)) {
                respondJson(output, 403, "Forbidden", errorBody("E_HOST", "Host header must be loopback"))
                return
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
            if (isProtocolPath(path)) {
                keepOpen = handleProtocolRoute(socket, output, method, path, query, originHeader)
                return
            }
            if (isIrPath(path)) {
                handleIrRoute(output, method, path, bodyText, originHeader, contentTypeHeader)
                return
            }
            if (method == "POST" && !protocolOriginAllowed(originHeader)) {
                respondLegacyJson(
                    output,
                    403,
                    "Forbidden",
                    errorBody("E_ORIGIN", "origin not allowed"),
                    path,
                    originHeader,
                )
                return
            }
            if (method == "OPTIONS") {
                if (isSensitiveCorsPath(path)) {
                    respond(
                        output,
                        204,
                        "No Content",
                        "",
                        "application/json; charset=utf-8",
                        corsOrigin = legacyCorsOrigin(originHeader),
                        sensitiveCors = true,
                    )
                } else {
                    respond(output, 204, "No Content", "", "application/json; charset=utf-8")
                }
                return
            }
            route(output, method, path, query, bodyText, originHeader, contentTypeHeader)
        } catch (_: Throwable) {
            try {
                respondJson(socket.getOutputStream(), 500, "Internal Server Error", errorBody("E_INTERNAL", "internal error"))
            } catch (_: Throwable) {
            }
        } finally {
            if (!keepOpen) {
                try {
                    socket.close()
                } catch (_: Throwable) {
                }
            }
        }
    }

    private fun queryParameter(query: String, name: String): String? {
        if (query.isEmpty()) return null
        for (part in query.split('&')) {
            val key = decodeQueryPart(part.substringBefore('='))
            if (key == name) return decodeQueryPart(part.substringAfter('=', ""))
        }
        return null
    }

    private fun decodeQueryPart(value: String): String = try {
        // String-overload (not decode(String, Charset), API 33+) keeps minSdk 29 working.
        URLDecoder.decode(value, "UTF-8")
    } catch (_: Throwable) {
        value
    }

    private fun route(
        output: OutputStream,
        method: String,
        path: String,
        query: String,
        body: String,
        origin: String?,
        contentType: String?,
    ) {
        if (method == "GET") {
            when (path) {
                "/health" -> {
                    val health = Json.obj(
                        "ok" to true,
                        "bridge" to "rosebutton",
                        "version" to BridgeRuntime.VERSION,
                        "appVersion" to BridgeRuntime.appVersion(),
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
                "/settings" -> respondJson(
                    output,
                    200,
                    "OK",
                    runtime.settingsJson(),
                    corsOrigin = legacyCorsOrigin(origin),
                    sensitiveCors = true,
                )
                "/services" -> respondJson(
                    output,
                    200,
                    "OK",
                    runtime.probeServicesJson(),
                    corsOrigin = legacyCorsOrigin(origin),
                    sensitiveCors = true,
                )
                "/openDesign/catalog" -> respondJson(output, 200, "OK", runtime.openDesignCatalogJson(false))
                "/self-improve" -> respondJson(output, 200, "OK", runtime.selfImproveHistoryJson())
                "/direction/platforms" -> respondJson(output, 200, "OK", runtime.directionPlatformsJson())
                "/direction/plan" -> {
                    val platform = queryParameter(query, "platform")?.trim()
                    val role = queryParameter(query, "role")?.trim()
                    if (platform.isNullOrEmpty() || role.isNullOrEmpty()) {
                        respondJson(output, 400, "Bad Request", errorBody("E_ARGUMENT", "platform and role are required"))
                    } else {
                        val result = runtime.directionPlanJson(platform, role)
                        if (isArgumentError(result)) {
                            respondJson(output, 400, "Bad Request", result)
                        } else {
                            respondJson(output, 200, "OK", result)
                        }
                    }
                }
                "/media/list" -> respondJson(output, 200, "OK", runtime.openDesignMediaListJson())
                "/media/meta" -> {
                    val id = queryParameter(query, "id")
                    if (id.isNullOrEmpty()) {
                        respondJson(output, 400, "Bad Request", errorBody("E_ARGUMENT", "id is required"))
                    } else {
                        val result = runtime.openDesignMediaMetaJson(id)
                        if (isArgumentError(result)) {
                            respondJson(output, 400, "Bad Request", result)
                        } else {
                            respondJson(output, 200, "OK", result)
                        }
                    }
                }
                else -> respondJson(output, 404, "Not Found", errorBody("E_NOT_FOUND", "no such endpoint: $path"))
            }
            return
        }
        if (method == "POST") {
            if (requiresJsonContentType(path) && !isJsonContentType(contentType)) {
                respondJson(output, 415, "Unsupported Media Type", errorBody("E_CONTENT_TYPE", "Content-Type must be application/json"))
                return
            }
            when (path) {
                "/spatial", "/settings", "/services", "/openDesign/catalog", "/self-improve",
                "/direction/platforms", "/direction/plan", "/media/list", "/media/meta" -> {
                    respondLegacyJson(
                        output,
                        405,
                        "Method Not Allowed",
                        errorBody("E_METHOD", "method $method not allowed"),
                        path,
                        origin,
                    )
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
        respondLegacyJson(
            output,
            405,
            "Method Not Allowed",
            errorBody("E_METHOD", "method $method not allowed"),
            path,
            origin,
        )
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

    private fun isArgumentError(json: String): Boolean {
        // Skip re-parsing a large success body: an argument error always contains its code verbatim.
        if (!json.contains("\"E_ARGUMENT\"")) return false
        return try {
            val obj = JSONObject(json)
            !obj.optBoolean("ok", true) && obj.optString("code") == "E_ARGUMENT"
        } catch (_: Throwable) {
            false
        }
    }

    private fun respondJson(
        output: OutputStream,
        status: Int,
        reason: String,
        json: String,
        corsOrigin: String? = null,
        sensitiveCors: Boolean = false,
    ) {
        respond(output, status, reason, json, "application/json; charset=utf-8", corsOrigin, sensitiveCors)
    }

    private fun respondRawJson(output: OutputStream, status: Int, reason: String, json: String) {
        respond(output, status, reason, json, "application/json; charset=utf-8")
    }

    private fun respond(
        output: OutputStream,
        status: Int,
        reason: String,
        body: String,
        contentType: String,
        corsOrigin: String? = null,
        sensitiveCors: Boolean = false,
    ) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val headers = buildString {
            append("HTTP/1.1 $status $reason\r\n")
            append("Content-Type: $contentType\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Connection: close\r\n")
            append("Cache-Control: no-store\r\n")
            if (sensitiveCors) {
                append("Vary: Origin\r\n")
                if (corsOrigin != null) {
                    append("Access-Control-Allow-Origin: $corsOrigin\r\n")
                    append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n")
                    append("Access-Control-Allow-Headers: Content-Type\r\n")
                }
            } else {
                append("Access-Control-Allow-Origin: *\r\n")
                append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n")
                append("Access-Control-Allow-Headers: Content-Type\r\n")
            }
            append("\r\n")
        }
        // One write per response: a separate small header segment can stall on Nagle + delayed ACK.
        output.write(headers.toByteArray(Charsets.US_ASCII) + bytes)
        output.flush()
    }

    private fun isSensitiveCorsPath(path: String): Boolean = path == "/settings" || path == "/services"

    private fun legacyCorsOrigin(origin: String?): String? =
        if (origin != null && protocolOriginAllowed(origin)) origin else null

    private fun respondLegacyJson(
        output: OutputStream,
        status: Int,
        reason: String,
        json: String,
        path: String,
        origin: String?,
    ) {
        if (isSensitiveCorsPath(path)) {
            respondJson(output, status, reason, json, corsOrigin = legacyCorsOrigin(origin), sensitiveCors = true)
        } else {
            respondJson(output, status, reason, json)
        }
    }

    private fun requiresJsonContentType(path: String): Boolean =
        path == "/command" || path == "/frame" || path == "/calibration" || path == "/correlation" || path == "/press"

    private fun isProtocolPath(path: String): Boolean =
        path == "/clock" || path == "/events" || path == "/tmux/dictionary"

    private fun isIrPath(path: String): Boolean = path == "/ir/status" || path == "/ir/transmit"

    /**
     * IR routes reuse the strict protocol Origin allowlist (no wildcard CORS), require JSON for
     * the POST body, and never introduce a new auth/permission model. Hardware capability is
     * reported honestly via runtime.irStatusJson / runtime.irTransmitJson.
     */
    private fun handleIrRoute(
        output: OutputStream,
        method: String,
        path: String,
        body: String,
        origin: String?,
        contentType: String?,
    ) {
        if (!protocolOriginAllowed(origin)) {
            respondPlainJson(output, 403, "Forbidden", Json.stringify(Json.obj("error" to "origin not allowed")))
            return
        }
        if (method == "OPTIONS") {
            respondProtocolOptions(output, origin, IR_ALLOW_METHODS)
            return
        }
        when (path) {
            "/ir/status" -> {
                if (method != "GET") {
                    respondProtocolJson(
                        output,
                        405,
                        "Method Not Allowed",
                        errorBody("E_METHOD", "method $method not allowed"),
                        origin,
                        IR_ALLOW_METHODS,
                    )
                    return
                }
                respondProtocolJson(output, 200, "OK", runtime.irStatusJson(), origin, IR_ALLOW_METHODS)
            }
            "/ir/transmit" -> {
                if (method != "POST") {
                    respondProtocolJson(
                        output,
                        405,
                        "Method Not Allowed",
                        errorBody("E_METHOD", "method $method not allowed"),
                        origin,
                        IR_ALLOW_METHODS,
                    )
                    return
                }
                if (!isJsonContentType(contentType)) {
                    respondProtocolJson(
                        output,
                        415,
                        "Unsupported Media Type",
                        errorBody("E_CONTENT_TYPE", "Content-Type must be application/json"),
                        origin,
                        IR_ALLOW_METHODS,
                    )
                    return
                }
                val trimmed = body.trim()
                val validObject = trimmed.startsWith("{") && try {
                    JSONObject(trimmed)
                    true
                } catch (_: Throwable) {
                    false
                }
                if (!validObject) {
                    respondProtocolJson(
                        output,
                        400,
                        "Bad Request",
                        errorBody("E_JSON", "request body must be a JSON object"),
                        origin,
                        IR_ALLOW_METHODS,
                    )
                    return
                }
                respondProtocolJson(output, 200, "OK", runtime.irTransmitJson(trimmed), origin, IR_ALLOW_METHODS)
            }
        }
    }

    private fun isJsonContentType(value: String?): Boolean {
        if (value == null) return false
        return value.substringBefore(';').trim().equals("application/json", ignoreCase = true)
    }

    /**
     * Host rosebutton bridge protocol subset on the loopback server: /clock, /events SSE and
     * /tmux/dictionary. Unlike the legacy unauthenticated routes (wildcard CORS unchanged), these
     * browser-facing routes echo only the WebView asset origin or a loopback http origin and never
     * advertise Private-Network access to other origins.
     */
    private fun handleProtocolRoute(
        socket: Socket,
        output: OutputStream,
        method: String,
        path: String,
        query: String,
        origin: String?,
    ): Boolean {
        if (!protocolOriginAllowed(origin)) {
            respondPlainJson(output, 403, "Forbidden", Json.stringify(Json.obj("error" to "origin not allowed")))
            return false
        }
        if (method == "OPTIONS") {
            respondProtocolOptions(output, origin)
            return false
        }
        if (method == "GET") {
            when (path) {
                "/clock" -> respondProtocolJson(
                    output,
                    200,
                    "OK",
                    Json.stringify(BridgeProtocol.clockMap(System.nanoTime() / 1000, System.currentTimeMillis() * 1000)),
                    origin,
                )
                "/tmux/dictionary" -> respondProtocolJson(
                    output,
                    200,
                    "OK",
                    Json.stringify(BridgeProtocol.tmuxDictionaryMap()),
                    origin,
                )
                "/events" -> return serveEvents(socket, output, query, origin)
            }
            return false
        }
        respondProtocolJson(
            output,
            405,
            "Method Not Allowed",
            Json.stringify(Json.obj("error" to "method $method not allowed")),
            origin,
        )
        return false
    }

    private fun protocolOriginAllowed(origin: String?): Boolean {
        if (origin == null) return true
        if (origin == "https://${AssetRequestMapping.HOST}") return true
        val uri = try {
            URI(origin)
        } catch (_: Throwable) {
            return false
        }
        if (!"http".equals(uri.scheme, ignoreCase = true)) return false
        if (!uri.rawPath.isNullOrEmpty() || uri.rawQuery != null || uri.rawFragment != null || uri.rawUserInfo != null) return false
        if (uri.rawAuthority?.endsWith(":") == true) return false
        val host = uri.host?.lowercase() ?: return false
        if (host != "127.0.0.1" && host != "localhost" && host != "[::1]" && host != "::1") return false
        return uri.port == -1 || uri.port in 1..65535
    }

    private fun loopbackHostAllowed(host: String?): Boolean {
        if (host.isNullOrEmpty()) return false
        val portText: String?
        if (host.startsWith("[")) {
            val close = host.indexOf(']')
            if (close < 0 || host.substring(1, close) != "::1") return false
            val rest = host.substring(close + 1)
            if (rest.isEmpty()) {
                portText = null
            } else {
                if (!rest.startsWith(":")) return false
                portText = rest.substring(1)
            }
        } else {
            val colon = host.indexOf(':')
            if (colon >= 0) {
                if (host.indexOf(':', colon + 1) >= 0) return false
                val name = host.substring(0, colon).lowercase()
                if (name != "127.0.0.1" && name != "localhost") return false
                portText = host.substring(colon + 1)
            } else {
                val name = host.lowercase()
                if (name != "127.0.0.1" && name != "localhost") return false
                portText = null
            }
        }
        if (portText == null) return true
        if (portText.isEmpty()) return false
        for (c in portText) {
            if (c !in '0'..'9') return false
        }
        val parsed = portText.toIntOrNull() ?: return false
        return parsed in 1..65535
    }

    private fun appendProtocolCors(headers: StringBuilder, origin: String?, allowMethods: String = "GET, OPTIONS") {
        headers.append("Vary: Origin\r\n")
        if (origin != null) headers.append("Access-Control-Allow-Origin: $origin\r\n")
        headers.append("Access-Control-Allow-Methods: $allowMethods\r\n")
        headers.append("Access-Control-Allow-Headers: Authorization, Content-Type\r\n")
        headers.append("Access-Control-Allow-Private-Network: true\r\n")
        headers.append("Access-Control-Max-Age: 600\r\n")
    }

    private fun respondProtocolJson(
        output: OutputStream,
        status: Int,
        reason: String,
        json: String,
        origin: String?,
        allowMethods: String = "GET, OPTIONS",
    ) {
        val bytes = json.toByteArray(Charsets.UTF_8)
        val headers = buildString {
            append("HTTP/1.1 $status $reason\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Connection: close\r\n")
            append("Cache-Control: no-store\r\n")
            appendProtocolCors(this, origin, allowMethods)
            append("\r\n")
        }
        output.write(headers.toByteArray(Charsets.US_ASCII))
        if (bytes.isNotEmpty()) output.write(bytes)
        output.flush()
    }

    private fun respondProtocolOptions(output: OutputStream, origin: String?, allowMethods: String = "GET, OPTIONS") {
        val headers = buildString {
            append("HTTP/1.1 204 No Content\r\n")
            append("Content-Length: 0\r\n")
            append("Connection: close\r\n")
            append("Cache-Control: no-store\r\n")
            appendProtocolCors(this, origin, allowMethods)
            append("\r\n")
        }
        output.write(headers.toByteArray(Charsets.US_ASCII))
        output.flush()
    }

    private fun respondPlainJson(output: OutputStream, status: Int, reason: String, json: String) {
        val bytes = json.toByteArray(Charsets.UTF_8)
        val headers = buildString {
            append("HTTP/1.1 $status $reason\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Connection: close\r\n")
            append("Cache-Control: no-store\r\n")
            append("\r\n")
        }
        output.write(headers.toByteArray(Charsets.US_ASCII))
        if (bytes.isNotEmpty()) output.write(bytes)
        output.flush()
    }

    /**
     * `/events` SSE stream for rosebutton's capture/bridge/client.ts. The writer runs on its own
     * daemon thread so a long-lived stream never occupies the 4-thread request pool; the socket is
     * handed off from [handle] (keepOpen=true) and closed by [SseClient.close].
     */
    private fun serveEvents(socket: Socket, output: OutputStream, query: String, origin: String?): Boolean {
        val session = BridgeProtocol.validSession(queryParameter(query, "session"))
        if (session == null) {
            respondProtocolJson(
                output,
                400,
                "Bad Request",
                Json.stringify(Json.obj("error" to "session must be 1..128 safe characters")),
                origin,
            )
            return false
        }
        val client = SseClient(socket, output, session)
        return try {
            val accepted = synchronized(sseLock) {
                if (stopped) {
                    false
                } else {
                    sseClients.add(client)
                    true
                }
            }
            if (!accepted) {
                client.close()
                return false
            }
            // Register the subscriber before the response becomes visible to the client, so an
            // immediate POST /frame after EventSource "open" cannot race past a live listener.
            runtime.addEventListener(client.listener)
            if (client.isClosed) {
                client.close()
                return false
            }
            val headers = buildString {
                append("HTTP/1.1 200 OK\r\n")
                append("Content-Type: text/event-stream; charset=utf-8\r\n")
                append("Cache-Control: no-cache, no-transform\r\n")
                append("Connection: keep-alive\r\n")
                append("X-Accel-Buffering: no\r\n")
                appendProtocolCors(this, origin)
                append("\r\n")
            }
            output.write(headers.toByteArray(Charsets.US_ASCII))
            output.write(": rosebutton bridge\nretry: 2000\n\n".toByteArray(Charsets.UTF_8))
            output.flush()
            client.start()
            true
        } catch (_: Throwable) {
            client.close()
            false
        }
    }

    private inner class SseClient(
        private val socket: Socket,
        private val output: OutputStream,
        private val session: String,
    ) {
        private val queue = LinkedBlockingQueue<LinkedHashMap<String, Any?>>(SSE_QUEUE_CAPACITY)
        private val closed = AtomicBoolean(false)
        private var arrivalIndex = 0
        @Volatile private var thread: Thread? = null

        val listener = BridgeEventHub.Listener { observations ->
            for (observation in observations) {
                if (closed.get() || !queue.offer(observation)) {
                    close()
                    return@Listener
                }
            }
        }

        fun start() {
            val worker = Thread({ run() }, "rosebutton-sse").apply { isDaemon = true }
            thread = worker
            worker.start()
            if (closed.get()) worker.interrupt()
        }

        private fun run() {
            try {
                while (!closed.get()) {
                    val observation = queue.poll(SSE_KEEPALIVE_MS, TimeUnit.MILLISECONDS)
                    if (closed.get()) break
                    if (observation == null) {
                        output.write(": keepalive\n\n".toByteArray(Charsets.US_ASCII))
                        output.flush()
                        continue
                    }
                    val outgoing = LinkedHashMap<String, Any?>(observation)
                    outgoing["sessionId"] = session
                    outgoing["arrivalIndex"] = arrivalIndex++
                    val frame = "id: ${outgoing["obsId"]}\nevent: observation\ndata: ${Json.stringify(outgoing)}\n\n"
                    output.write(frame.toByteArray(Charsets.UTF_8))
                    output.flush()
                }
            } catch (_: InterruptedException) {
            } catch (_: Throwable) {
            } finally {
                close()
            }
        }

        val isClosed: Boolean get() = closed.get()

        fun close() {
            runtime.removeEventListener(listener)
            if (!closed.compareAndSet(false, true)) return
            sseClients.remove(this)
            try {
                socket.close()
            } catch (_: Throwable) {
            }
            if (thread !== Thread.currentThread()) thread?.interrupt()
        }
    }

    private companion object {
        const val SSE_QUEUE_CAPACITY = 256
        const val SSE_KEEPALIVE_MS = 15_000L
        const val IR_ALLOW_METHODS = "GET, POST, OPTIONS"
    }
}
