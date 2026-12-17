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
