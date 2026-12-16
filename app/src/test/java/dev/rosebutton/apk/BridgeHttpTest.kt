package dev.rosebutton.apk

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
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

    private data class Response(val status: Int, val body: String)

    @Before
    fun setUp() {
        server = BridgeHttpServer(BridgeRuntime, 0)
        server.start()
        port = server.boundPort
        assertTrue(port > 0)
    }

    @After
    fun tearDown() {
        server.stop()
    }

    private fun request(method: String, path: String, body: String? = null, contentType: String = "application/json"): Response {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 3000
            val out: OutputStream = socket.getOutputStream()
            val payload = body?.toByteArray(Charsets.UTF_8) ?: ByteArray(0)
            val head = buildString {
                append("$method $path HTTP/1.1\r\n")
                append("Host: 127.0.0.1:$port\r\n")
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
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                if (line.lowercase().startsWith("content-length:")) {
                    contentLength = line.substringAfter(':').trim().toInt()
                }
            }
            val chars = CharArray(contentLength)
            var read = 0
            while (read < contentLength) {
                val n = reader.read(chars, read, contentLength - read)
                if (n < 0) break
                read += n
            }
            return Response(status, String(chars, 0, read))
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
        val command = request("POST", "/command", "rumble 200 120 250", "text/plain")
        assertEquals(200, command.status)
        val commandJson = JSONObject(command.body)
        assertEquals(true, commandJson.getBoolean("ok"))
        assertEquals(48 * 2, commandJson.getString("wire_hex").length)
        assertEquals(78 * 2, commandJson.getString("wire_bt_hex").length)

        val commandViaJson = request("POST", "/command", JSONObject().put("command", "lightbar 1 2 3").toString())
        assertEquals(true, JSONObject(commandViaJson.body).getBoolean("ok"))

        val invalidCommand = request("POST", "/command", "rumble 999 0 10", "text/plain")
        val invalidJson = JSONObject(invalidCommand.body)
        assertEquals(false, invalidJson.getBoolean("ok"))
        assertEquals("E_RANGE", invalidJson.getString("code"))

        val fixture = javaClass.classLoader!!.getResourceAsStream("rest.hex")!!.bufferedReader().use { it.readLine().trim() }
        val frame = request("POST", "/frame", fixture, "text/plain")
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

        val calib = request("POST", "/calibration", "050000fdff00008b2271dd8b2267dd8e2273dd1c021c020a20eedfca1fafdff21fdbdf070000000000", "text/plain")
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
}
