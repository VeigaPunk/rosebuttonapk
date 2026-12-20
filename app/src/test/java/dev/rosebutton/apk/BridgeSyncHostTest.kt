package dev.rosebutton.apk

import dev.rosebutton.apk.bridge.Fixtures
import dev.rosebutton.apk.bridge.Hex
import dev.rosebutton.apk.bridge.InputDecoder
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.BufferedReader
import java.io.Closeable
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList

class BridgeSyncHostTest {
    private class StubHost(
        private val requiredAuthorization: String? = null,
        private val statusOverride: Int? = null,
        private val location: String? = null,
    ) : Closeable {
        private val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = server.localPort
        val requestLines = CopyOnWriteArrayList<String>()
        val authorizations = CopyOnWriteArrayList<String?>()
        private val thread = Thread {
            while (!server.isClosed) {
                try {
                    server.accept().use { socket ->
                        socket.soTimeout = 5000
                        val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.US_ASCII))
                        val requestLine = reader.readLine()
                        if (requestLine != null) {
                            var auth: String? = null
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                                if (line.startsWith("Authorization:", ignoreCase = true)) {
                                    auth = line.substringAfter(':').trim()
                                }
                            }
                            requestLines.add(requestLine)
                            authorizations.add(auth)
                            val status = statusOverride
                                ?: if (requiredAuthorization == null || auth == requiredAuthorization) 200 else 401
                            val body = if (status in 200..299) {
                                """{"schema":"stub.host.v1","value":7}"""
                            } else {
                                """{"ok":false,"code":"E_UNAUTHORIZED"}"""
                            }
                            val bytes = body.toByteArray(Charsets.UTF_8)
                            val reason = when (status) {
                                200 -> "OK"
                                302 -> "Found"
                                else -> "Unauthorized"
                            }
                            val locationHeader = if (location != null) "Location: $location\r\n" else ""
                            val head = "HTTP/1.1 $status $reason\r\n" +
                                "Content-Type: application/json\r\n" +
                                "Content-Length: ${bytes.size}\r\n" +
                                locationHeader +
                                "Connection: close\r\n\r\n"
                            val out = socket.getOutputStream()
                            out.write(head.toByteArray(Charsets.US_ASCII))
                            out.write(bytes)
                            out.flush()
                        }
                    }
                } catch (_: Throwable) {
                    if (server.isClosed) break
                }
            }
        }.apply {
            isDaemon = true
            start()
        }

        override fun close() {
            runCatching { server.close() }
            thread.join(2000)
        }
    }

    @Before
    fun setUp() {
        BridgeRuntime.resetForTests()
    }

    private fun motionComponentAvailable(): Boolean {
        val components = JSONObject(BridgeRuntime.componentsJson()).getJSONArray("components")
        for (i in 0 until components.length()) {
            val component = components.getJSONObject(i)
            if (component.getString("id") == "motion") return component.getBoolean("available")
        }
        error("motion component missing")
    }

    private fun motionProbe(): JSONObject =
        JSONObject(BridgeRuntime.probeServicesJson()).getJSONObject("services").getJSONObject("motion")

    @Test
    fun statusReportsBridgeVersionAndNonEmptyAppVersion() {
        val status = JSONObject(BridgeRuntime.statusJson())
        assertEquals("0.1.0", status.getString("version"))
        assertTrue(status.getString("appVersion").isNotBlank())
    }

    @Test
    fun motionAvailabilityTracksImuFramesAndUsbDisconnect() {
        assertFalse(motionComponentAvailable())
        val idle = motionProbe()
        assertEquals(true, idle.getBoolean("configured"))
        assertEquals(false, idle.getBoolean("ok"))
        assertEquals(false, idle.getBoolean("available"))
        assertEquals(0, idle.getInt("status"))
        assertEquals(0L, idle.getLong("latency_ms"))
        assertEquals("E_NO_DEVICE", idle.getString("error"))

        for (line in Fixtures.lines("rest.hex").take(3)) {
            val result = JSONObject(BridgeRuntime.feedFrameJson(Hex.encode(line)))
            assertEquals(true, result.getBoolean("ok"))
        }
        assertTrue(motionComponentAvailable())
        val live = motionProbe()
        assertEquals(true, live.getBoolean("ok"))
        assertEquals(true, live.getBoolean("available"))
        assertEquals(200, live.getInt("status"))
        assertTrue(live.isNull("error"))

        BridgeRuntime.onUsbDisconnected()
        assertFalse(motionComponentAvailable())
        val cleared = motionProbe()
        assertEquals(false, cleared.getBoolean("ok"))
        assertEquals(false, cleared.getBoolean("available"))
        assertEquals(0, cleared.getInt("status"))
        assertEquals("E_NO_DEVICE", cleared.getString("error"))
    }

    @Test
    fun calibrationRebuildsStateInputFromReplayedFramesAndClearsOnDisconnect() {
        val wires = Fixtures.lines("rest.hex").take(6)
        for (wire in wires) {
            val result = JSONObject(BridgeRuntime.feedFrameJson(Hex.encode(wire)))
            assertEquals(true, result.getBoolean("ok"))
        }
        val before = JSONObject(BridgeRuntime.stateJson()).getJSONObject("input")
        assertFalse(before.getJSONObject("fields").has("gyro_x.calibrated_kernel_dps"))
        assertFalse(before.getJSONObject("controls").has("imu.gyro.x.calibrated"))

        val calHex = Fixtures.read("calibration.hex").trim()
        assertEquals(true, JSONObject(BridgeRuntime.calibrationJson(calHex)).getBoolean("ok"))
        val state = JSONObject(BridgeRuntime.stateJson())
        val after = state.getJSONObject("input")
        assertFalse(before.toString() == after.toString())
        assertEquals(before.getJSONObject("raw").toString(), after.getJSONObject("raw").toString())
        val calibration = InputDecoder.parseCalibration(Hex.parse(calHex)!!)!!
        val expected = InputDecoder.decodeWire(wires.last(), InputDecoder.PID_DUALSENSE, calibration)!!
        val expectedCal = expected.calibrated(calibration)
        val axes = listOf("x", "y", "z")
        val afterFields = after.getJSONObject("fields")
        val afterControls = after.getJSONObject("controls")
        for (i in 0..2) {
            val axis = axes[i]
            assertEquals(
                expectedCal.gyroKernelDps[i],
                afterFields.getDouble("gyro_$axis.calibrated_kernel_dps"),
                1e-12,
            )
            assertEquals(
                expectedCal.accelG[i],
                afterFields.getDouble("accel_$axis.calibrated_g"),
                1e-12,
            )
            assertEquals(
                expectedCal.gyroKernelDps[i],
                afterControls.getDouble("imu.gyro.$axis.calibrated"),
                1e-12,
            )
        }

        BridgeRuntime.onUsbDisconnected()
        val disconnected = JSONObject(BridgeRuntime.stateJson())
        assertTrue(disconnected.isNull("input"))
        assertTrue(disconnected.isNull("physics"))
        assertTrue(disconnected.isNull("spatial"))

        // Refreshing the ring and failing calibration must not expose calibrated input either.
        for (wire in wires) BridgeRuntime.feedFrameJson(Hex.encode(wire))
        assertEquals(true, JSONObject(BridgeRuntime.calibrationJson(calHex)).getBoolean("ok"))
        BridgeRuntime.noteCalibrationFailure("feature report 0x05 read failed")
        assertTrue(JSONObject(BridgeRuntime.stateJson()).isNull("input"))
    }

    @After
    fun tearDown() {
        BridgeRuntime.resetForTests()
    }

    @Test
    fun syncHostSendsBearerTokenConfiguredForMatchingHostRelayOrigin() {
        val token = "relay-canary-token-123456"
        StubHost("Bearer $token").use { stub ->
            val save = BridgeRuntime.saveSettingsJson(
                """{"hostRelay":{"url":"http://127.0.0.1:${stub.port}","token":"$token"}}""",
            )
            assertEquals(true, JSONObject(save).getBoolean("ok"))
            val raw = BridgeRuntime.syncHostJson("http://127.0.0.1:${stub.port}")
            assertFalse(raw.contains(token))
            assertEquals(true, JSONObject(raw).getBoolean("ok"))
            assertEquals(listOf("GET /state HTTP/1.1"), stub.requestLines)
            assertEquals(listOf("Bearer $token"), stub.authorizations)
            val state = JSONObject(BridgeRuntime.stateJson())
            assertEquals("stub.host.v1", state.getJSONObject("host_state").getString("schema"))
            assertEquals(7, state.getJSONObject("host_state").getInt("value"))
        }
    }

    @Test
    fun syncHostOmitsTokenForDifferentOriginAndWhenTokenCleared() {
        val token = "relay-canary-token-654321"
        StubHost().use { stub ->
            // Token stored for the default hostRelay.url (10.0.2.2:5189), not this loopback stub.
            val save = BridgeRuntime.saveSettingsJson("""{"hostRelay":{"token":"$token"}}""")
            assertEquals(true, JSONObject(save).getBoolean("ok"))
            assertEquals(true, JSONObject(BridgeRuntime.syncHostJson("http://127.0.0.1:${stub.port}")).getBoolean("ok"))
            assertEquals(listOf<String?>(null), stub.authorizations)

            // Origin matches, but the token is cleared: still no Authorization header.
            val cleared = BridgeRuntime.saveSettingsJson(
                """{"hostRelay":{"url":"http://127.0.0.1:${stub.port}","token":""}}""",
            )
            assertEquals(true, JSONObject(cleared).getBoolean("ok"))
            assertEquals(true, JSONObject(BridgeRuntime.syncHostJson("http://127.0.0.1:${stub.port}")).getBoolean("ok"))
            assertEquals(listOf<String?>(null, null), stub.authorizations)
        }
    }

    @Test
    fun syncHostWithWrongTokenReportsEHostWithoutEchoingToken() {
        val token = "relay-canary-wrong-123456"
        StubHost("Bearer expected-other-token").use { stub ->
            val save = BridgeRuntime.saveSettingsJson(
                """{"hostRelay":{"url":"http://127.0.0.1:${stub.port}","token":"$token"}}""",
            )
            assertEquals(true, JSONObject(save).getBoolean("ok"))
            val raw = BridgeRuntime.syncHostJson("http://127.0.0.1:${stub.port}")
            assertFalse(raw.contains(token))
            val json = JSONObject(raw)
            assertEquals(false, json.getBoolean("ok"))
            assertEquals("E_HOST", json.getString("code"))
            assertTrue(json.getString("message").contains("HTTP 401"))
            assertEquals(listOf("Bearer $token"), stub.authorizations)
        }
    }

    @Test
    fun syncHostDoesNotFollowRedirects() {
        val token = "relay-canary-redirect-123456"
        StubHost().use { target ->
            StubHost(statusOverride = 302, location = "http://127.0.0.1:${target.port}/state").use { origin ->
                val save = BridgeRuntime.saveSettingsJson(
                    """{"hostRelay":{"url":"http://127.0.0.1:${origin.port}","token":"$token"}}""",
                )
                assertEquals(true, JSONObject(save).getBoolean("ok"))
                val raw = BridgeRuntime.syncHostJson("")
                assertFalse(raw.contains(token))
                val json = JSONObject(raw)
                assertEquals(false, json.getBoolean("ok"))
                assertEquals("E_HOST", json.getString("code"))
                assertTrue(json.getString("message").contains("HTTP 302"))
                assertEquals(listOf("Bearer $token"), origin.authorizations)
                assertTrue(target.requestLines.isEmpty())
            }
        }
    }
}
