package dev.rosebutton.apk

import dev.rosebutton.apk.bridge.Fixtures
import dev.rosebutton.apk.bridge.Hex
import dev.rosebutton.apk.bridge.Physics
import dev.rosebutton.apk.bridge.PhysicsWindow
import dev.rosebutton.apk.bridge.MotionSample
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class RuntimeSpatialTest {
    @Before
    fun setUp() {
        BridgeRuntime.resetForTests()
    }

    @After
    fun tearDown() {
        BridgeRuntime.resetForTests()
    }

    private fun feedRest(count: Int) {
        val lines = Fixtures.lines("rest.hex").take(count)
        for (line in lines) {
            val result = JSONObject(BridgeRuntime.feedFrameJson(Hex.encode(line)))
            assertEquals(true, result.getBoolean("ok"))
        }
    }

    @Test
    fun ingestedFramesRenderTheSameStateViewsAsFedFrames() {
        fun views(): List<String> = JSONObject(BridgeRuntime.stateJson()).let {
            listOf(it.get("input").toString(), it.get("physics").toString())
        }
        val frames = Fixtures.lines("rest.hex").take(10)
        val fed = frames.map { frame ->
            val response = BridgeRuntime.feedFrameBytes(frame)
            assertEquals(listOf("ok", "input", "physics"), response.keys.toList())
            views()
        }
        BridgeRuntime.resetForTests()
        assertTrue(JSONObject(BridgeRuntime.stateJson()).isNull("input"))
        assertTrue(JSONObject(BridgeRuntime.stateJson()).isNull("physics"))
        // Reading between frames must never serve the previous frame's cached view.
        val ingested = frames.map { frame ->
            assertEquals(null, BridgeRuntime.ingestFrame(frame))
            views()
        }
        assertEquals(fed, ingested)
        assertEquals("E_FRAME", BridgeRuntime.ingestFrame(byteArrayOf(1, 2, 3))?.get("code"))
        assertEquals(fed.last(), views())
    }

    @Test
    fun clampWindowUsesDoubleDomainAndPhysicsWindowBoundsSamples() {
        for (value in listOf(4294967296.0, 1e20, Double.MAX_VALUE, 5000.0)) {
            assertEquals("clamp $value", 2000, Physics.clampWindow(value))
        }
        assertEquals(20, Physics.clampWindow(-1e20))
        assertEquals(20, Physics.clampWindow(1.0))
        assertEquals(200, Physics.clampWindow(Double.NaN))
        assertEquals(200, Physics.clampWindow(Double.POSITIVE_INFINITY))
        assertEquals(200, Physics.clampWindow(null))
        assertEquals(2000, PhysicsWindow(5000).windowMs)
        assertEquals(20, PhysicsWindow(-5).windowMs)
        val window = PhysicsWindow(200)
        val sample = MotionSample(1000L, doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0))
        repeat(5000) { window.add(sample) }
        assertEquals(PhysicsWindow.MAX_SAMPLES, window.count())
        assertEquals(4096, PhysicsWindow.MAX_SAMPLES)
        assertEquals(20, Physics.view(listOf(sample), 5)["window_ms"])
        assertEquals(2000, Physics.view(listOf(sample), 5000)["window_ms"])
        assertEquals(200, Physics.view(listOf(sample), 200)["window_ms"])
    }

    @Test
    fun spatialEmptyStateAndParityAfterFrames() {
        val empty = JSONObject(BridgeRuntime.spatialJson())
        assertEquals(false, empty.getBoolean("ok"))
        assertEquals("E_NO_DATA", empty.getString("code"))
        val stateEmpty = JSONObject(BridgeRuntime.stateJson())
        assertTrue(stateEmpty.has("spatial"))
        assertTrue(stateEmpty.isNull("spatial"))
        assertEquals("rosebutton.bridge.v1", stateEmpty.getString("schema"))
        assertEquals(6, stateEmpty.getJSONArray("components").length())

        feedRest(10)
        val spatialText = BridgeRuntime.spatialJson()
        val spatial = JSONObject(spatialText)
        assertEquals(true, spatial.getBoolean("ok"))
        val spatialLine = spatial.getString("text")
        assertTrue(spatialLine.startsWith("space "))
        assertTrue(spatialLine.contains(", 10 reports | pose pitch "))
        val snapshot = spatial.getJSONObject("spatial")
        assertEquals(200, snapshot.getInt("window_ms"))
        assertEquals(10, snapshot.getInt("reports"))
        assertEquals("usb", snapshot.getString("transport"))
        assertTrue(snapshot.getJSONObject("pose").getString("tilt").startsWith("flat face up"))
        val state = JSONObject(BridgeRuntime.stateJson())
        assertFalse(state.isNull("spatial"))
        assertEquals(state.getJSONObject("spatial").toString(), snapshot.toString())

        val windowed = JSONObject(BridgeRuntime.spatialWindowJson(20.0))
        assertEquals(true, windowed.getBoolean("ok"))
        assertEquals(20, windowed.getJSONObject("spatial").getInt("window_ms"))
        assertTrue(windowed.getJSONObject("spatial").getInt("reports") < 10)
        val clamped = JSONObject(BridgeRuntime.spatialWindowJson(1e20))
        assertEquals(2000, clamped.getJSONObject("spatial").getInt("window_ms"))
    }

    @Test
    fun spatialWindowWidensPastDefaultPhysicsWindow() {
        val baseWire = Fixtures.lines("rest.hex").first()
        for (i in 0 until 100) {
            val wire = baseWire.copyOf()
            val ticks = 12000L * (i + 1)
            wire[28] = (ticks and 0xff).toByte()
            wire[29] = ((ticks ushr 8) and 0xff).toByte()
            wire[30] = ((ticks ushr 16) and 0xff).toByte()
            wire[31] = ((ticks ushr 24) and 0xff).toByte()
            val result = JSONObject(BridgeRuntime.feedFrameJson(Hex.encode(wire)))
            assertEquals(true, result.getBoolean("ok"))
        }
        val defaultSpatial = JSONObject(BridgeRuntime.spatialJson())
        assertEquals(true, defaultSpatial.getBoolean("ok"))
        assertEquals(51, defaultSpatial.getJSONObject("spatial").getInt("reports"))
        val state = JSONObject(BridgeRuntime.stateJson())
        assertEquals(51, state.getJSONObject("spatial").getInt("reports"))

        val expanded = JSONObject(BridgeRuntime.spatialWindowJson(400.0))
        assertEquals(true, expanded.getBoolean("ok"))
        assertEquals(400, expanded.getJSONObject("spatial").getInt("window_ms"))
        assertEquals(100, expanded.getJSONObject("spatial").getInt("reports"))
        assertEquals(250.0, expanded.getJSONObject("spatial").getDouble("rate_hz"), 1e-9)

        val clamped = JSONObject(BridgeRuntime.spatialWindowJson(5000.0))
        assertEquals(2000, clamped.getJSONObject("spatial").getInt("window_ms"))
        assertEquals(100, clamped.getJSONObject("spatial").getInt("reports"))

        val narrow = JSONObject(BridgeRuntime.spatialWindowJson(20.0))
        assertEquals(20, narrow.getJSONObject("spatial").getInt("window_ms"))
        assertEquals(6, narrow.getJSONObject("spatial").getInt("reports"))
    }

    @Test
    fun simpleFramesDoNotPollutePhysicsOrSpatialInput() {
        feedRest(5)
        val before = JSONObject(BridgeRuntime.stateJson())
        val beforeCount = before.getJSONObject("physics").getInt("count")
        val beforeReports = before.getJSONObject("spatial").getInt("reports")
        val simple = JSONObject(BridgeRuntime.feedFrameJson("017d7e8382280001ff00"))
        assertEquals(true, simple.getBoolean("ok"))
        val state = JSONObject(BridgeRuntime.stateJson())
        assertEquals("dualsense-bt-simple-0x01", state.getJSONObject("input").getString("decoder"))
        assertEquals(beforeCount, state.getJSONObject("physics").getInt("count"))
        assertEquals(beforeReports, state.getJSONObject("spatial").getInt("reports"))
        assertEquals("usb", state.getJSONObject("spatial").getString("transport"))
        assertTrue(state.getJSONObject("spatial").getJSONObject("pose").getString("tilt").startsWith("flat face up"))
        val inputJson = state.getJSONObject("input")
        assertEquals(true, inputJson.getBoolean("simple"))
        assertFalse(inputJson.getJSONObject("controls").has("mute"))
    }

    @Test
    fun outOfOrderFrameDoesNotCollapseSpatialWindow() {
        feedRest(50)
        val before = JSONObject(BridgeRuntime.spatialJson())
        assertEquals(true, before.getBoolean("ok"))
        assertEquals(50, before.getJSONObject("spatial").getInt("reports"))

        // First rest line carries an older sensor_timestamp than the 50 already fed.
        val older = Fixtures.lines("rest.hex").first()
        val result = JSONObject(BridgeRuntime.feedFrameJson(Hex.encode(older)))
        assertEquals(true, result.getBoolean("ok"))

        val after = JSONObject(BridgeRuntime.spatialJson())
        assertEquals(true, after.getBoolean("ok"))
        assertEquals(50, after.getJSONObject("spatial").getInt("reports"))
    }

    @Test
    fun directionSpatialUsesLatestSnapshotOrInputJsonWithByteIdenticalParity() {
        val target = """{"target":{"width":1080,"height":1920}}"""
        val defaultRes = JSONObject(BridgeRuntime.directionSpatialJson(target))
        assertEquals(true, defaultRes.getBoolean("ok"))
        assertEquals("default", defaultRes.getJSONObject("spatial").getString("source"))
        assertEquals(0, defaultRes.getJSONObject("snapshot").length())

        feedRest(3)
        val latestRes = JSONObject(BridgeRuntime.directionSpatialJson(target))
        assertEquals(true, latestRes.getBoolean("ok"))
        assertEquals("dualsense", latestRes.getJSONObject("spatial").getString("source"))
        assertEquals(3, latestRes.getJSONObject("snapshot").getInt("reports"))
        assertEquals("usb", latestRes.getJSONObject("snapshot").getString("transport"))
        assertTrue(latestRes.getJSONObject("snapshot").getJSONObject("pose").getString("tilt").startsWith("flat face up"))

        // An explicit input snapshot wins over the runtime's latest IMU snapshot, and tiny focal
        // values stay byte-identical to the JS implementation (fixture 15: 1/1920 touch).
        val fixture = Fixtures.read("spatial-direction/15-touch-subpixel-focal-1x1.json")
        val root = JSONObject(fixture)
        val input = root.getJSONObject("input").toString()
        val expectedResponseJson = root.getString("expected_response_json")
        assertEquals(expectedResponseJson, BridgeRuntime.directionSpatialJson(input))

        // Invalid input envelopes return E_ARGUMENT without throwing.
        for (bad in listOf("not json", "{}", """{"target":{"width":0,"height":10}}""")) {
            val res = JSONObject(BridgeRuntime.directionSpatialJson(bad))
            assertEquals(false, res.getBoolean("ok"))
            assertEquals("E_ARGUMENT", res.getString("code"))
        }
    }

    @Test
    fun calibrationChangeRebuildsWindowAndUsbDisconnectClearsState() {
        feedRest(12)
        val calHex = Fixtures.read("calibration.hex").trim()
        val calResult = JSONObject(BridgeRuntime.calibrationJson(calHex))
        assertEquals(true, calResult.getBoolean("ok"))
        val state = JSONObject(BridgeRuntime.stateJson())
        assertEquals(12, state.getJSONObject("physics").getInt("count"))
        assertEquals(12, state.getJSONObject("spatial").getInt("reports"))
        val status = JSONObject(BridgeRuntime.statusJson())
        assertEquals("hex", status.getJSONObject("hardware").getJSONObject("calibration").getString("source"))
        // The rebuilt physics window uses the new calibration rather than mixing units.
        val physics = state.getJSONObject("physics")
        assertEquals(-9.85, physics.getDouble("pitch_deg"), 0.5)
        assertTrue(physics.getString("tilt").startsWith("flat face up"))

        BridgeRuntime.onUsbDisconnected()
        val cleared = JSONObject(BridgeRuntime.stateJson())
        assertTrue(cleared.isNull("physics"))
        assertTrue(cleared.isNull("spatial"))
        val spatial = JSONObject(BridgeRuntime.spatialJson())
        assertEquals(false, spatial.getBoolean("ok"))
        assertEquals("E_NO_DATA", spatial.getString("code"))

        // Device-sourced calibration is cleared on disconnect as well.
        val raw = Hex.parse(calHex)!!
        assertTrue(BridgeRuntime.applyCalibrationBytes(raw))
        val applied = JSONObject(BridgeRuntime.statusJson())
        assertEquals("device", applied.getJSONObject("hardware").getJSONObject("calibration").getString("source"))
        assertEquals(true, applied.getJSONObject("hardware").getJSONObject("calibration").getBoolean("available"))
        BridgeRuntime.onUsbDisconnected()
        val after = JSONObject(BridgeRuntime.statusJson())
        assertEquals("none", after.getJSONObject("hardware").getJSONObject("calibration").getString("source"))
        assertEquals(false, after.getJSONObject("hardware").getJSONObject("calibration").getBoolean("available"))
    }
}
