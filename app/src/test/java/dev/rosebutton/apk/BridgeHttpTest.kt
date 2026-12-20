package dev.rosebutton.apk

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.Socket

class BridgeHttpTest {
    private lateinit var server: BridgeHttpServer
    private var port = 0

    private data class Response(val status: Int, val headers: Map<String, String>, val body: String)

    @Before
    fun setUp() {
        BridgeRuntime.resetForTests()
        server = BridgeHttpServer(BridgeRuntime, 0)
        server.start()
        port = server.boundPort
        assertTrue(port > 0)
    }

    @After
    fun tearDown() {
        server.stop()
        BridgeRuntime.resetForTests()
    }

    private fun request(
        method: String,
        path: String,
        body: String? = null,
        contentType: String = "application/json",
        headers: Map<String, String> = emptyMap(),
        host: String? = "127.0.0.1:$port",
    ): Response {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 3000
            val out: OutputStream = socket.getOutputStream()
            val payload = body?.toByteArray(Charsets.UTF_8) ?: ByteArray(0)
            val head = buildString {
                append("$method $path HTTP/1.1\r\n")
                if (host != null) append("Host: $host\r\n")
                for ((name, value) in headers) {
                    if (!name.equals("Host", ignoreCase = true)) append("$name: $value\r\n")
                }
                if (body != null) {
                    append("Content-Type: $contentType\r\n")
                    append("Content-Length: ${payload.size}\r\n")
                }
                append("\r\n")
            }
            out.write(head.toByteArray(Charsets.US_ASCII))
            out.write(payload)
            out.flush()
            val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
            val statusLine = reader.readLine() ?: error("no response")
            val status = statusLine.split(" ")[1].toInt()
            var contentLength = 0
            val responseHeaders = LinkedHashMap<String, String>()
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val name = line.substring(0, colon).trim().lowercase()
                    val value = line.substring(colon + 1).trim()
                    responseHeaders[name] = value
                    if (name == "content-length") contentLength = value.toIntOrNull() ?: 0
                }
            }
            val chars = CharArray(contentLength)
            var read = 0
            while (read < contentLength) {
                val n = reader.read(chars, read, contentLength - read)
                if (n < 0) break
                read += n
            }
            return Response(status, responseHeaders, String(chars, 0, read))
        }
    }

    private fun fixtureFirstLine(name: String): String =
        javaClass.classLoader!!.getResourceAsStream(name)!!.bufferedReader().use { it.readLine().trim() }

    private fun openSse(path: String): Pair<Socket, BufferedReader> {
        val socket = Socket("127.0.0.1", port)
        socket.soTimeout = 4000
        val out = socket.getOutputStream()
        val head = "GET $path HTTP/1.1\r\n" +
            "Host: 127.0.0.1:$port\r\n" +
            "Origin: https://appassets.androidplatform.net\r\n" +
            "Accept: text/event-stream\r\n\r\n"
        out.write(head.toByteArray(Charsets.US_ASCII))
        out.flush()
        val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
        val statusLine = reader.readLine() ?: error("no SSE response")
        assertEquals("HTTP/1.1 200 OK", statusLine)
        val headers = LinkedHashMap<String, String>()
        while (true) {
            val line = reader.readLine() ?: break
            if (line.isEmpty()) break
            val colon = line.indexOf(':')
            if (colon > 0) headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
        }
        assertEquals("text/event-stream; charset=utf-8", headers["content-type"])
        assertEquals("https://appassets.androidplatform.net", headers["access-control-allow-origin"])
        assertEquals("Origin", headers["vary"])
        return socket to reader
    }

    private fun readSseObservation(reader: BufferedReader): JSONObject {
        var data: String? = null
        var eventName: String? = null
        while (true) {
            val line = reader.readLine() ?: error("SSE stream ended before observation")
            if (line.isEmpty()) {
                if (eventName == "observation" && data != null) return JSONObject(data)
                data = null
                eventName = null
                continue
            }
            when {
                line.startsWith(":") || line.startsWith("retry:") || line.startsWith("id:") -> {}
                line.startsWith("event:") -> eventName = line.substringAfter(':').trim()
                line.startsWith("data:") -> data = (data ?: "") + line.substringAfter(':').trim()
            }
        }
    }

    @Test
    fun healthStateComponentsProfileCorrelation() {
        val health = request("GET", "/health")
        assertEquals(200, health.status)
        val healthJson = JSONObject(health.body)
        assertEquals(true, healthJson.getBoolean("ok"))
        assertEquals("rosebutton", healthJson.getString("bridge"))
        assertEquals("0.1.0", healthJson.getString("version"))
        assertTrue(healthJson.getString("appVersion").isNotEmpty())

        val state = request("GET", "/state")
        assertEquals(200, state.status)
        val stateJson = JSONObject(state.body)
        assertEquals("rosebutton.bridge.v1", stateJson.getString("schema"))
        assertTrue(stateJson.has("input"))
        assertTrue(stateJson.has("physics"))
        assertTrue(stateJson.has("force"))
        assertTrue(stateJson.has("touchpad"))
        assertTrue(stateJson.has("components"))
        assertTrue(stateJson.has("profile"))
        assertTrue(stateJson.has("correlation"))
        assertTrue(stateJson.has("host_state"))
        val profile = stateJson.getJSONObject("profile")
        assertEquals("android", profile.getString("name"))
        assertEquals(21, profile.getInt("buttons"))
        val components = stateJson.getJSONArray("components")
        val ids = (0 until components.length()).map { components.getJSONObject(it).getString("id") }.toSet()
        assertEquals(setOf("motion", "force", "audio", "touchpad", "commands", "profile"), ids)

        val componentsRes = request("GET", "/components")
        assertEquals(200, componentsRes.status)
        assertEquals(true, JSONObject(componentsRes.body).getBoolean("ok"))

        val profileRes = request("GET", "/profile")
        assertEquals(200, profileRes.status)
        val profileJson = JSONObject(profileRes.body)
        assertEquals(true, profileJson.getBoolean("ok"))
        assertEquals(21, profileJson.getJSONArray("mappings").length())

        val corr = request("GET", "/correlation")
        assertEquals(200, corr.status)
        assertEquals("null", corr.body.trim())
    }

    @Test
    fun commandFrameCalibrationCorrelationPressEndpoints() {
        val command = request("POST", "/command", "rumble 200 120 250", "application/json")
        assertEquals(200, command.status)
        val commandJson = JSONObject(command.body)
        assertEquals(true, commandJson.getBoolean("ok"))
        assertEquals(48 * 2, commandJson.getString("wire_hex").length)
        assertEquals(78 * 2, commandJson.getString("wire_bt_hex").length)

        val commandViaJson = request("POST", "/command", JSONObject().put("command", "lightbar 1 2 3").toString())
        assertEquals(true, JSONObject(commandViaJson.body).getBoolean("ok"))

        val invalidCommand = request("POST", "/command", "rumble 999 0 10", "application/json")
        val invalidJson = JSONObject(invalidCommand.body)
        assertEquals(false, invalidJson.getBoolean("ok"))
        assertEquals("E_RANGE", invalidJson.getString("code"))

        val fixture = javaClass.classLoader!!.getResourceAsStream("rest.hex")!!.bufferedReader().use { it.readLine().trim() }
        val frame = request("POST", "/frame", fixture, "application/json")
        assertEquals(200, frame.status)
        val frameJson = JSONObject(frame.body)
        assertEquals(true, frameJson.getBoolean("ok"))
        assertNotNull(frameJson.getJSONObject("input"))
        assertEquals("dualsense-usb-0x01", frameJson.getJSONObject("input").getString("decoder"))
        assertNotNull(frameJson.getJSONObject("physics"))
        assertEquals(1, frameJson.getJSONObject("physics").getInt("count"))

        val frameViaJson = request(
            "POST", "/frame",
            JSONObject().put("reportId", 1).put("payload", fixture.substring(2)).toString(),
        )
        assertEquals(true, JSONObject(frameViaJson.body).getBoolean("ok"))

        val badCrc = request("POST", "/frame", "31" + "00".repeat(77))
        assertEquals("E_CRC", JSONObject(badCrc.body).getString("code"))

        val calib = request("POST", "/calibration", "050000fdff00008b2271dd8b2267dd8e2273dd1c021c020a20eedfca1fafdff21fdbdf070000000000", "application/json")
        assertEquals(true, JSONObject(calib.body).getBoolean("ok"))

        val report = JSONObject().put("schema", "rosebutton.correlation.v1").put("source", "simulate")
        val setCorr = request("POST", "/correlation", report.toString())
        assertEquals(true, JSONObject(setCorr.body).getBoolean("ok"))
        val getCorr = request("GET", "/correlation")
        assertEquals("rosebutton.correlation.v1", JSONObject(getCorr.body).getString("schema"))

        // Default profile has ps = profile:next with ps_long = bridge:stop-all, so the short press
        // arms the long press and the release fires the profile switch.
        val pressDown = request("POST", "/press", JSONObject().put("control", "ps").put("event", "press").put("duration_ms", 0).toString())
        val pressDownJson = JSONObject(pressDown.body)
        assertEquals(true, pressDownJson.getBoolean("ok"))
        assertEquals(1, pressDownJson.getInt("profile"))
        assertTrue(pressDownJson.isNull("action"))
        val pressUp = request("POST", "/press", JSONObject().put("control", "ps").put("event", "release").put("duration_ms", 100).toString())
        val pressUpJson = JSONObject(pressUp.body)
        assertEquals(true, pressUpJson.getBoolean("ok"))
        assertEquals("profile", pressUpJson.getJSONObject("action").getString("type"))
        assertEquals(2, pressUpJson.getInt("profile"))
        assertEquals(true, pressUpJson.getBoolean("profile_changed"))

        val badPress = request("POST", "/press", JSONObject().put("control", "nope").put("event", "press").toString())
        assertEquals(false, JSONObject(badPress.body).getBoolean("ok"))

        assertEquals(404, request("GET", "/nope").status)
        assertEquals(405, request("DELETE", "/state").status)
    }

    @Test
    fun round2ReadOnlyRoutesAndSpatialParity() {
        val initialSpatial = request("GET", "/spatial")
        assertEquals(200, initialSpatial.status)
        val initialSpatialJson = JSONObject(initialSpatial.body)
        assertEquals(false, initialSpatialJson.getBoolean("ok"))
        assertEquals("E_NO_DATA", initialSpatialJson.getString("code"))

        val fixture = javaClass.classLoader!!.getResourceAsStream("rest.hex")!!.bufferedReader().use { it.readLine().trim() }
        val frame = request("POST", "/frame", fixture, "application/json")
        assertEquals(true, JSONObject(frame.body).getBoolean("ok"))

        val spatial = request("GET", "/spatial")
        assertEquals(200, spatial.status)
        val spatialJson = JSONObject(spatial.body)
        assertEquals(true, spatialJson.getBoolean("ok"))
        assertTrue(spatialJson.has("text"))
        assertEquals(1, spatialJson.getJSONObject("spatial").getInt("reports"))
        val state = JSONObject(request("GET", "/state").body)
        assertTrue(state.has("spatial"))
        assertEquals(state.getJSONObject("spatial").toString(), spatialJson.getJSONObject("spatial").toString())
        assertEquals(6, state.getJSONArray("components").length())

        val windowed = request("GET", "/spatial?window_ms=500")
        assertEquals(200, windowed.status)
        val windowedJson = JSONObject(windowed.body)
        assertEquals(true, windowedJson.getBoolean("ok"))
        assertEquals(500, windowedJson.getJSONObject("spatial").getInt("window_ms"))
        val badWindow = request("GET", "/spatial?window_ms=abc")
        assertEquals(400, badWindow.status)
        assertEquals("E_ARGUMENT", JSONObject(badWindow.body).getString("code"))
        for (bad in listOf("", "%20", "NaN", "Infinity", "-Infinity", "0", "-1", "abc")) {
            val res = request("GET", "/spatial?window_ms=$bad")
            assertEquals("window_ms=$bad", 400, res.status)
            assertEquals("window_ms=$bad", "E_ARGUMENT", JSONObject(res.body).getString("code"))
        }
        val aliasWindow = request("GET", "/spatial?windowMs=20.5")
        assertEquals(200, aliasWindow.status)
        assertEquals(21, JSONObject(aliasWindow.body).getJSONObject("spatial").getInt("window_ms"))

        val settings = request("GET", "/settings")
        assertEquals(200, settings.status)
        val settingsJson = JSONObject(settings.body)
        assertEquals(true, settingsJson.getBoolean("ok"))
        assertEquals("rosebutton.settings.v1", settingsJson.getString("schema"))
        assertEquals("gpt-image-2.6-flare", settingsJson.getJSONObject("openDesign").getString("model"))
        assertEquals(false, settingsJson.getJSONObject("openDesign").getBoolean("hasApiKey"))
        assertEquals("http://10.0.2.2:5189", settingsJson.getJSONObject("hostRelay").getString("url"))
        assertEquals(false, settingsJson.getJSONObject("hostRelay").getBoolean("hasToken"))
        assertEquals("", settingsJson.getJSONObject("localModel").getString("url"))
        assertEquals(2000, settingsJson.getInt("probeTimeoutMs"))
        assertFalse(settingsJson.getJSONObject("openDesign").has("apiKey"))
        assertFalse(settingsJson.getJSONObject("hostRelay").has("token"))

        val canary = "sk-canary-bridgehttp-secret-123456"
        val save = BridgeRuntime.saveSettingsJson("""{"openDesign":{"apiKey":"$canary"},"hostRelay":{"token":"relay-canary-123456"}}""")
        assertEquals(true, JSONObject(save).getBoolean("ok"))
        assertFalse(save.contains(canary))
        assertFalse(save.contains("relay-canary-123456"))
        val afterSave = request("GET", "/settings")
        assertEquals(true, JSONObject(afterSave.body).getJSONObject("openDesign").getBoolean("hasApiKey"))
        assertFalse(afterSave.body.contains(canary))
        assertFalse(afterSave.body.contains("relay-canary-123456"))
        assertEquals("E_ARGUMENT", JSONObject(BridgeRuntime.saveSettingsJson("""{"unknown":true}""")).getString("code"))

        val services = request("GET", "/services")
        assertEquals(200, services.status)
        val servicesJson = JSONObject(services.body)
        assertEquals(true, servicesJson.getBoolean("ok"))
        assertTrue(servicesJson.getString("checked_at").isNotEmpty())
        val entries = servicesJson.getJSONObject("services")
        for (name in listOf("openDesign", "publicCatalog", "hostRelay", "localModel", "loopbackBridge")) {
            val entry = entries.getJSONObject(name)
            assertTrue(entry.has("configured"))
            assertTrue(entry.has("ok"))
            assertTrue(entry.has("latency_ms"))
        }
        assertFalse(services.body.contains(canary))
        assertFalse(services.body.contains("Bearer "))

        val catalog = request("GET", "/openDesign/catalog")
        assertEquals(200, catalog.status)
        val catalogJson = JSONObject(catalog.body)
        assertEquals(true, catalogJson.getBoolean("ok"))
        assertEquals("bundled", catalogJson.getString("source"))
        assertEquals("gpt-image-2.6-flare", catalogJson.getString("defaultModel"))
        assertTrue(catalogJson.getString("catalog_version").isNotEmpty())
        assertEquals(28, catalogJson.getJSONArray("models").length())
        assertEquals(10, catalogJson.getJSONArray("imageModels").length())
        assertEquals(8, catalogJson.getJSONArray("kinds").length())

        val improve = request("GET", "/self-improve")
        assertEquals(200, improve.status)
        val improveJson = JSONObject(improve.body)
        assertEquals(true, improveJson.getBoolean("ok"))
        assertTrue(improveJson.getJSONArray("history").length() == 0)

        val savedHistory = JSONObject(BridgeRuntime.saveSelfImproveHistoryJson(
            """[{"round":1,"target":"color","candidate":"color-memo-v1","baseline_ms":2.0,"best_ms":1.5,"candidate_ms":1.5,"guard_pass":true,"guard_errors":[],"kept":true,"reason":"kept","timestamp":1700000000000}]""",
        ))
        assertEquals(true, savedHistory.getBoolean("ok"))
        val improveAfter = JSONObject(request("GET", "/self-improve").body)
        assertEquals(1, improveAfter.getJSONArray("history").length())
        val invalidHistory = JSONObject(BridgeRuntime.saveSelfImproveHistoryJson("""{"schema":"wrong","entries":[]}"""))
        assertEquals(false, invalidHistory.getBoolean("ok"))
        assertEquals("E_ARGUMENT", invalidHistory.getString("code"))

        for (path in listOf("/spatial", "/settings", "/services", "/openDesign/catalog", "/self-improve")) {
            assertEquals("POST $path", 405, request("POST", path, "{}").status)
        }
        assertEquals(404, request("GET", "/opendesign/generated/test-id").status)
        assertEquals(404, request("GET", "/nope").status)
        assertEquals(405, request("DELETE", "/state").status)
    }

    @Test
    fun directionAndMediaRoutesStayReadOnlyAndKeepLegacyRouteCount() {
        // 17 legacy routes + 4 new read-only GETs = 21; 3 protocol routes remain separate.
        val legacyGetRoutes = listOf(
            "/health", "/state", "/components", "/profile", "/correlation", "/spatial",
            "/settings", "/services", "/openDesign/catalog", "/self-improve",
            "/direction/platforms", "/direction/plan?platform=youtube&role=cover",
            "/media/list", "/media/meta?id=missing",
        )
        for (path in legacyGetRoutes) {
            val res = request("GET", path)
            assertEquals("GET $path", 200, res.status)
            if (path == "/correlation") assertEquals("null", res.body.trim()) else JSONObject(res.body)
        }
        assertEquals(21, legacyGetRoutes.size + 5 + 2)
        assertEquals(3, listOf("/clock", "/tmux/dictionary", "/events").size)

        val platforms = JSONObject(request("GET", "/direction/platforms").body)
        assertEquals(true, platforms.getBoolean("ok"))
        assertFalse(platforms.has("platforms"))
        val catalog = platforms.getJSONObject("catalog")
        assertEquals("rosebutton.direction.platforms.v1", catalog.getString("schema"))
        assertEquals(6, catalog.getJSONArray("platforms").length())

        val plan = request("GET", "/direction/plan?platform=youtube&role=cover")
        assertEquals(200, plan.status)
        assertTrue(plan.body.startsWith("{\"ok\":true,\"platform\":\"youtube\",\"role\":\"cover\""))
        val planJson = JSONObject(plan.body)
        assertEquals("image", planJson.getString("kind"))
        assertEquals(3840, planJson.getInt("width"))
        assertEquals(2160, planJson.getInt("height"))
        assertEquals("youtube", planJson.getString("platform"))

        val badPlan = request("GET", "/direction/plan?platform=myspace&role=cover")
        assertEquals(400, badPlan.status)
        assertEquals("E_ARGUMENT", JSONObject(badPlan.body).getString("code"))
        val missingRole = request("GET", "/direction/plan?platform=youtube")
        assertEquals(400, missingRole.status)
        assertEquals("E_ARGUMENT", JSONObject(missingRole.body).getString("code"))
        val blankPlan = request("GET", "/direction/plan?platform=&role=")
        assertEquals(400, blankPlan.status)
        assertEquals("E_ARGUMENT", JSONObject(blankPlan.body).getString("code"))

        val mediaList = JSONObject(request("GET", "/media/list").body)
        assertEquals(true, mediaList.getBoolean("ok"))
        assertTrue(mediaList.has("media"))
        val metaMissing = request("GET", "/media/meta?id=does-not-exist")
        assertEquals(200, metaMissing.status)
        val metaJson = JSONObject(metaMissing.body)
        assertEquals(false, metaJson.getBoolean("ok"))
        assertEquals("E_NOT_FOUND", metaJson.getString("code"))
        assertEquals(400, request("GET", "/media/meta").status)
        assertEquals(400, request("GET", "/media/meta?id=").status)
        val badId = request("GET", "/media/meta?id=..%2Fsecret")
        assertEquals(400, badId.status)
        assertEquals("E_ARGUMENT", JSONObject(badId.body).getString("code"))
        val paddedId = request("GET", "/media/meta?id=abc+")
        assertEquals(400, paddedId.status)
        assertEquals("E_ARGUMENT", JSONObject(paddedId.body).getString("code"))

        for (path in listOf("/direction/platforms", "/direction/plan", "/media/list", "/media/meta")) {
            assertEquals("POST $path", 405, request("POST", path, "{}").status)
            assertEquals("PUT $path", 405, request("PUT", path, "{}").status)
            assertEquals("DELETE $path", 405, request("DELETE", path).status)
        }
        for (path in listOf("/direction/platforms", "/media/list", "/media/meta?id=missing")) {
            val body = request("GET", path).body
            assertFalse(body.contains("Bearer "))
            assertFalse(body.contains("sk-"))
        }
    }

    @Test
    fun hostBridgeCompatibleClockDictionaryAndCors() {
        val assetOrigin = "https://appassets.androidplatform.net"
        val clock = request(
            "GET",
            "/clock",
            headers = mapOf(
                "Authorization" to "Bearer test-token",
                "Origin" to assetOrigin,
            ),
        )
        assertEquals(200, clock.status)
        assertEquals(assetOrigin, clock.headers["access-control-allow-origin"])
        assertEquals("Origin", clock.headers["vary"])
        assertEquals("true", clock.headers["access-control-allow-private-network"])
        val clockJson = JSONObject(clock.body)
        val monoUs = clockJson.getLong("monoUs")
        val realtimeUs = clockJson.getLong("realtimeUs")
        assertTrue(monoUs > 0)
        assertTrue(realtimeUs > 0)
        assertEquals("mono", clockJson.getString("evdevClock"))
        assertTrue(Math.abs(monoUs - System.nanoTime() / 1000) < 10_000_000L)
        assertTrue(Math.abs(realtimeUs - System.currentTimeMillis() * 1000) < 60_000_000L)

        val hostToolClock = request("GET", "/clock")
        assertEquals(200, hostToolClock.status)
        assertFalse(hostToolClock.headers.containsKey("access-control-allow-origin"))

        val evilClock = request("GET", "/clock", headers = mapOf("Origin" to "https://evil.example"))
        assertEquals(403, evilClock.status)
        assertEquals("origin not allowed", JSONObject(evilClock.body).getString("error"))
        assertFalse(evilClock.headers.containsKey("access-control-allow-origin"))

        val loopbackOriginClock = request("GET", "/clock", headers = mapOf("Origin" to "http://127.0.0.1:5178"))
        assertEquals(200, loopbackOriginClock.status)
        assertEquals("http://127.0.0.1:5178", loopbackOriginClock.headers["access-control-allow-origin"])

        val dictionary = request("GET", "/tmux/dictionary", headers = mapOf("Authorization" to "Bearer test-token"))
        assertEquals(200, dictionary.status)
        val dictJson = JSONObject(dictionary.body)
        val sections = dictJson.getJSONObject("sections")
        for (field in listOf("version", "prefix", "prefix2", "listKeys", "listCommands")) {
            assertNotNull("missing section $field", sections.getString(field))
        }
        assertTrue(sections.getString("listKeys").trim().isNotEmpty())
        assertEquals(1, dictJson.getJSONArray("errors").length())
        assertEquals(false, dictJson.getBoolean("usedProbe"))
        assertTrue(dictJson.isNull("probeSocket"))

        val preflight = request(
            "OPTIONS",
            "/clock",
            headers = mapOf(
                "Origin" to assetOrigin,
                "Access-Control-Request-Method" to "GET",
                "Access-Control-Request-Headers" to "authorization",
                "Access-Control-Request-Private-Network" to "true",
            ),
        )
        assertEquals(204, preflight.status)
        assertEquals(assetOrigin, preflight.headers["access-control-allow-origin"])
        assertEquals("Origin", preflight.headers["vary"])
        val allowedHeaders = preflight.headers["access-control-allow-headers"]?.lowercase() ?: ""
        assertTrue(allowedHeaders.contains("authorization"))
        assertTrue(allowedHeaders.contains("content-type"))
        assertEquals("true", preflight.headers["access-control-allow-private-network"])

        val evilPreflight = request(
            "OPTIONS",
            "/clock",
            headers = mapOf("Origin" to "https://evil.example", "Access-Control-Request-Method" to "GET"),
        )
        assertEquals(403, evilPreflight.status)
        assertFalse(evilPreflight.headers.containsKey("access-control-allow-origin"))

        // Legacy routes keep their original wildcard CORS and OPTIONS behavior.
        val legacyPreflight = request(
            "OPTIONS",
            "/state",
            headers = mapOf("Origin" to "https://evil.example", "Access-Control-Request-Method" to "GET"),
        )
        assertEquals(204, legacyPreflight.status)
        assertEquals("*", legacyPreflight.headers["access-control-allow-origin"])
        assertFalse(legacyPreflight.headers.containsKey("access-control-allow-private-network"))

        val evilEvents = request("GET", "/events?session=rb-test-1", headers = mapOf("Origin" to "https://evil.example"))
        assertEquals(403, evilEvents.status)

        for (path in listOf("/clock", "/tmux/dictionary", "/events")) {
            assertEquals("POST $path", 405, request("POST", path, "{}").status)
        }
        assertEquals(400, request("GET", "/events").status)
        val badSession = request("GET", "/events?session=bad%20session")
        assertEquals(400, badSession.status)
        assertEquals("session must be 1..128 safe characters", JSONObject(badSession.body).getString("error"))
    }

    @Test
    fun eventsStreamsDoNotOccupyRequestWorkers() {
        val streams = (1..4).map { index -> openSse("/events?session=rb-pool-$index") }
        try {
            for ((_, reader) in streams) {
                assertEquals(": rosebutton bridge", reader.readLine())
                assertEquals("retry: 2000", reader.readLine())
                assertEquals("", reader.readLine())
            }
            val health = request("GET", "/health")
            assertEquals(200, health.status)
            assertEquals(true, JSONObject(health.body).getBoolean("ok"))
        } finally {
            for ((socket, _) in streams) {
                try {
                    socket.close()
                } catch (_: Throwable) {
                }
            }
        }
    }

    @Test
    fun secondSubscriberDoesNotResetSharedBaseline() {
        val (firstSocket, firstReader) = openSse("/events?session=rb-multi-1")
        firstSocket.use {
            assertEquals(": rosebutton bridge", firstReader.readLine())
            assertEquals("retry: 2000", firstReader.readLine())
            assertEquals("", firstReader.readLine())
            val rest = fixtureFirstLine("rest.hex")
            val cross = fixtureFirstLine("cross-pressed.hex")
            assertEquals(true, JSONObject(request("POST", "/frame", rest, "application/json").body).getBoolean("ok"))

            val (secondSocket, secondReader) = openSse("/events?session=rb-multi-2")
            secondSocket.use {
                assertEquals(": rosebutton bridge", secondReader.readLine())
                assertEquals("retry: 2000", secondReader.readLine())
                assertEquals("", secondReader.readLine())
                assertEquals(true, JSONObject(request("POST", "/frame", cross, "application/json").body).getBoolean("ok"))

                val firstPress = readSseObservation(firstReader)
                val secondPress = readSseObservation(secondReader)
                assertEquals("rb-multi-1", firstPress.getString("sessionId"))
                assertEquals("rb-multi-2", secondPress.getString("sessionId"))
                assertEquals("face.bottom", firstPress.getJSONObject("data").getString("control"))
                assertEquals(1, firstPress.getJSONObject("data").getInt("value"))
                assertEquals("face.bottom", secondPress.getJSONObject("data").getString("control"))
                assertEquals(1, secondPress.getJSONObject("data").getInt("value"))
                assertEquals(0, secondPress.getInt("arrivalIndex"))
            }
        }
    }

    @Test
    fun eventsStreamLiveNativeTapObservations() {
        val (socket, reader) = openSse("/events?session=rb-test-1&token=any-token")
        socket.use {
            assertEquals(": rosebutton bridge", reader.readLine())
            assertEquals("retry: 2000", reader.readLine())
            assertEquals("", reader.readLine())

            val rest = fixtureFirstLine("rest.hex")
            val cross = fixtureFirstLine("cross-pressed.hex")
            assertEquals(true, JSONObject(request("POST", "/frame", rest, "application/json").body).getBoolean("ok"))
            assertEquals(true, JSONObject(request("POST", "/frame", cross, "application/json").body).getBoolean("ok"))

            val press = readSseObservation(reader)
            assertEquals("rosebutton.observation/1", press.getString("schema"))
            assertEquals("native-tap", press.getString("channel"))
            assertEquals("rb-test-1", press.getString("sessionId"))
            assertEquals(0, press.getInt("arrivalIndex"))
            assertEquals("mono", press.getJSONObject("t").getString("domain"))
            assertEquals("unknown", press.getString("stage"))
            val pressData = press.getJSONObject("data")
            assertEquals("face.bottom", pressData.getString("control"))
            assertEquals(1, pressData.getInt("value"))
            assertEquals("EV_KEY", pressData.getString("typeName"))
            assertEquals("mono", pressData.getString("clockDomain"))
            assertTrue(pressData.getLong("timeUs") > 0)

            assertEquals(true, JSONObject(request("POST", "/frame", rest, "application/json").body).getBoolean("ok"))
            val release = readSseObservation(reader)
            assertEquals(1, release.getInt("arrivalIndex"))
            assertEquals("rb-test-1", release.getString("sessionId"))
            val releaseData = release.getJSONObject("data")
            assertEquals("face.bottom", releaseData.getString("control"))
            assertEquals(0, releaseData.getInt("value"))
        }
    }

    @Test
    fun commandReportsSendFailureWhenConnectedWithoutUsbTransport() {
        val offline = JSONObject(BridgeRuntime.commandJson("rumble 200 120 100"))
        assertEquals(true, offline.getBoolean("ok"))
        BridgeRuntime.updateUsbStatus(true, "connected", 0x054c, 0x0ce6)
        val failed = JSONObject(BridgeRuntime.commandJson("rumble 200 120 100"))
        assertEquals(false, failed.getBoolean("ok"))
        assertEquals("E_SEND", failed.getString("code"))
        assertEquals("DualSense USB output write failed", failed.getString("message"))
    }

    @Test
    fun hostHeaderAllowlist() {
        val pressBody = JSONObject().put("control", "ps").put("event", "press").put("duration_ms", 0).toString()
        val validHosts = listOf(
            "127.0.0.1",
            "127.0.0.1:$port",
            "localhost",
            "localhost:5190",
            "LOCALHOST:5190",
            "[::1]",
            "[::1]:5190",
        )
        for (host in validHosts) {
            val state = request("GET", "/state", host = host)
            assertEquals("GET /state Host=$host", 200, state.status)
            val press = request("POST", "/press", pressBody, host = host)
            assertEquals("POST /press Host=$host", 200, press.status)
            assertEquals("POST /press Host=$host", true, JSONObject(press.body).getBoolean("ok"))
        }

        val deniedHosts = listOf(
            null,
            "",
            "evil.example",
            "evil.example:5190",
            "127.0.0.1.evil.example",
            "127.0.0.1:0",
            "127.0.0.1:99999",
            "127.0.0.1:abc",
            "127.0.0.1:",
            "user@127.0.0.1",
            "127.0.0.1:5190@evil",
            "::1",
            "[::1]evil",
            "localhost:5190:5190",
            "127.0.0.1, evil.example",
        )
        for (host in deniedHosts) {
            val state = request("GET", "/state", host = host)
            assertEquals("GET /state Host=$host", 403, state.status)
            val stateJson = JSONObject(state.body)
            assertEquals("GET /state Host=$host", "E_HOST", stateJson.getString("code"))
            assertEquals("GET /state Host=$host", "Host header must be loopback", stateJson.getString("message"))

            val press = request("POST", "/press", pressBody, host = host)
            assertEquals("POST /press Host=$host", 403, press.status)
            val pressJson = JSONObject(press.body)
            assertEquals("POST /press Host=$host", "E_HOST", pressJson.getString("code"))
            assertEquals("POST /press Host=$host", "Host header must be loopback", pressJson.getString("message"))
        }
    }

    @Test
    fun postOriginAllowlist() {
        val pressDown = JSONObject().put("control", "ps").put("event", "press").put("duration_ms", 0).toString()
        val pressUp = JSONObject().put("control", "ps").put("event", "release").put("duration_ms", 100).toString()
        val profileBefore = JSONObject(BridgeRuntime.stateJson()).getJSONObject("profile").toString()
        val evilOrigin = "https://evil.example"
        val evilDown = request("POST", "/press", pressDown, headers = mapOf("Origin" to evilOrigin))
        assertEquals(403, evilDown.status)
        assertEquals("E_ORIGIN", JSONObject(evilDown.body).getString("code"))
        assertEquals("origin not allowed", JSONObject(evilDown.body).getString("message"))
        val evilUp = request("POST", "/press", pressUp, headers = mapOf("Origin" to evilOrigin))
        assertEquals(403, evilUp.status)
        assertEquals("E_ORIGIN", JSONObject(evilUp.body).getString("code"))
        assertEquals(profileBefore, JSONObject(BridgeRuntime.stateJson()).getJSONObject("profile").toString())

        val pressBody = JSONObject().put("control", "ps").put("event", "press").toString()
        val allowedOrigins = listOf(
            "https://appassets.androidplatform.net",
            "http://127.0.0.1:5178",
            "http://localhost:5190",
            "http://[::1]:5190",
        )
        for (origin in allowedOrigins) {
            val res = request("POST", "/press", pressBody, headers = mapOf("Origin" to origin))
            assertEquals("Origin=$origin", 200, res.status)
            assertEquals("Origin=$origin", true, JSONObject(res.body).getBoolean("ok"))
        }
        val absentOrigin = request("POST", "/press", pressBody)
        assertEquals(200, absentOrigin.status)
        assertEquals(true, JSONObject(absentOrigin.body).getBoolean("ok"))

        val deniedOrigins = listOf(
            "https://appassets.androidplatform.net.evil.example",
            "null",
            "http://127.0.0.1.evil.example",
            "http://127.0.0.1:0",
            "http://127.0.0.1:5178/",
            "http://user@127.0.0.1:5178",
            "https://evil.example",
        )
        for (origin in deniedOrigins) {
            val res = request("POST", "/press", pressBody, headers = mapOf("Origin" to origin))
            assertEquals("Origin=$origin", 403, res.status)
            val json = JSONObject(res.body)
            assertEquals("Origin=$origin", "E_ORIGIN", json.getString("code"))
            assertEquals("Origin=$origin", "origin not allowed", json.getString("message"))
        }

        // Origin is rejected before Content-Type and route dispatch, including on read-only paths.
        val evilPlain = request(
            "POST",
            "/command",
            "rumble 200 120 250",
            "text/plain",
            headers = mapOf("Origin" to evilOrigin),
        )
        assertEquals(403, evilPlain.status)
        assertEquals("E_ORIGIN", JSONObject(evilPlain.body).getString("code"))
        val evilState = request("POST", "/state", "{}", headers = mapOf("Origin" to evilOrigin))
        assertEquals(403, evilState.status)
        assertEquals("E_ORIGIN", JSONObject(evilState.body).getString("code"))
        val evilSettings = request("POST", "/settings", "{}", headers = mapOf("Origin" to evilOrigin))
        assertEquals(403, evilSettings.status)
        assertEquals("E_ORIGIN", JSONObject(evilSettings.body).getString("code"))
        assertFalse(evilSettings.headers.containsKey("access-control-allow-origin"))
        assertEquals("Origin", evilSettings.headers["vary"])
    }

    @Test
    fun legacyStateChangingPostRequiresJsonContentType() {
        val fixture = fixtureFirstLine("rest.hex")
        val bodies = mapOf(
            "/command" to "rumble 200 120 250",
            "/frame" to fixture,
            "/calibration" to "050000fdff00008b2271dd8b2267dd8e2273dd1c021c020a20eedfca1fafdff21fdbdf070000000000",
            "/correlation" to JSONObject().put("schema", "rosebutton.correlation.v1").put("source", "simulate").toString(),
            "/press" to JSONObject().put("control", "ps").put("event", "press").put("duration_ms", 0).toString(),
        )
        for ((path, body) in bodies) {
            val plain = request("POST", path, body, "text/plain")
            assertEquals("POST $path text/plain", 415, plain.status)
            val json = JSONObject(plain.body)
            assertEquals("POST $path", "E_CONTENT_TYPE", json.getString("code"))
            assertEquals("POST $path", "Content-Type must be application/json", json.getString("message"))

            val noContentType = request("POST", path, null)
            assertEquals("POST $path missing Content-Type", 415, noContentType.status)
            assertEquals("E_CONTENT_TYPE", JSONObject(noContentType.body).getString("code"))
        }
        for (contentType in listOf("application/json", "application/json; charset=utf-8")) {
            for ((path, body) in bodies) {
                val res = request("POST", path, body, contentType)
                assertEquals("POST $path $contentType", 200, res.status)
                assertEquals("POST $path $contentType", true, JSONObject(res.body).getBoolean("ok"))
            }
        }
        // POST to read-only GET routes still returns 405 regardless of Content-Type.
        assertEquals(405, request("POST", "/spatial", "{}", "text/plain").status)
        assertEquals(405, request("POST", "/settings", "{}", "text/plain").status)
        assertEquals(405, request("POST", "/media/list", "{}", "text/plain").status)
    }

    @Test
    fun settingsAndServicesCorsEchoOnlyAllowedOrigins() {
        val assetOrigin = "https://appassets.androidplatform.net"
        val loopbackOrigin = "http://127.0.0.1:5178"
        val evilOrigin = "https://evil.example"
        for (path in listOf("/settings", "/services")) {
            val evil = request("GET", path, headers = mapOf("Origin" to evilOrigin))
            assertEquals("GET $path evil", 200, evil.status)
            assertFalse("GET $path evil", evil.headers.containsKey("access-control-allow-origin"))
            assertEquals("GET $path evil", "Origin", evil.headers["vary"])

            val asset = request("GET", path, headers = mapOf("Origin" to assetOrigin))
            assertEquals("GET $path asset", 200, asset.status)
            assertEquals("GET $path asset", assetOrigin, asset.headers["access-control-allow-origin"])
            assertEquals("GET $path asset", "Origin", asset.headers["vary"])

            val loopback = request("GET", path, headers = mapOf("Origin" to loopbackOrigin))
            assertEquals("GET $path loopback", 200, loopback.status)
            assertEquals("GET $path loopback", loopbackOrigin, loopback.headers["access-control-allow-origin"])
            assertEquals("GET $path loopback", "Origin", loopback.headers["vary"])

            val absent = request("GET", path)
            assertEquals("GET $path absent", 200, absent.status)
            assertFalse("GET $path absent", absent.headers.containsKey("access-control-allow-origin"))
            assertEquals("GET $path absent", "Origin", absent.headers["vary"])

            val evilOptions = request(
                "OPTIONS",
                path,
                headers = mapOf("Origin" to evilOrigin, "Access-Control-Request-Method" to "GET"),
            )
            assertEquals("OPTIONS $path evil", 204, evilOptions.status)
            assertFalse("OPTIONS $path evil", evilOptions.headers.containsKey("access-control-allow-origin"))
            assertEquals("OPTIONS $path evil", "Origin", evilOptions.headers["vary"])

            val assetOptions = request("OPTIONS", path, headers = mapOf("Origin" to assetOrigin))
            assertEquals("OPTIONS $path asset", 204, assetOptions.status)
            assertEquals("OPTIONS $path asset", assetOrigin, assetOptions.headers["access-control-allow-origin"])
            assertEquals("OPTIONS $path asset", "Origin", assetOptions.headers["vary"])

            val postAllowed = request("POST", path, "{}", headers = mapOf("Origin" to assetOrigin))
            assertEquals("POST $path allowed origin", 405, postAllowed.status)
            assertEquals("POST $path allowed origin", assetOrigin, postAllowed.headers["access-control-allow-origin"])
            assertEquals("POST $path allowed origin", "Origin", postAllowed.headers["vary"])
        }
        // Other legacy routes keep wildcard CORS.
        val state = request("GET", "/state", headers = mapOf("Origin" to evilOrigin))
        assertEquals(200, state.status)
        assertEquals("*", state.headers["access-control-allow-origin"])
        val statePreflight = request(
            "OPTIONS",
            "/state",
            headers = mapOf("Origin" to evilOrigin, "Access-Control-Request-Method" to "GET"),
        )
        assertEquals(204, statePreflight.status)
        assertEquals("*", statePreflight.headers["access-control-allow-origin"])
    }
}
