package dev.rosebutton.apk.bridge

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpatialTest {
    private val calibration: ImuCalibration = Fixtures.calibration()

    private fun decodeFixture(name: String): Pair<DecodedInput, List<MotionSample>> {
        val file = if (name.endsWith(".hex")) name else "$name.hex"
        val inputs = Fixtures.lines(file).map { wire ->
            InputDecoder.decodeWire(wire, InputDecoder.PID_DUALSENSE, calibration)
                ?: error("failed to decode $name")
        }
        val samples = inputs.mapIndexed { index, input ->
            val cal = input.calibrated(calibration)
            MotionSample(input.sensorTimestamp, cal.gyroKernelDps, cal.accelG, index * 4.0)
        }
        return inputs.last() to samples
    }

    private fun fixtureInput(lx: Double = 0.0, ly: Double = 0.0, rx: Double = 0.0, ry: Double = 0.0): DecodedInput {
        val (base, _) = decodeFixture("rest.hex")
        return base.copy(
            lx = lx,
            ly = ly,
            rx = rx,
            ry = ry,
            dpad = DpadState(false, false, false, false),
            touchSlots = listOf(TouchPoint(false, 0, 0, 0), TouchPoint(false, 0, 0, 0)),
        )
    }

    private fun assertMatchesJson(actual: Any?, expected: Any?, path: String) {
        when (expected) {
            is JSONObject -> {
                assertTrue("$path expected object, got $actual", actual is Map<*, *>)
                val map = actual as Map<*, *>
                val expectedKeys = expected.keys().asSequence().sorted().toList()
                val actualKeys = map.keys.map { it.toString() }.filter { it != "extensions" }.sorted()
                assertEquals("$path keys", expectedKeys, actualKeys)
                for (key in expectedKeys) assertMatchesJson(map[key], expected.opt(key), "$path.$key")
            }
            is JSONArray -> {
                assertTrue("$path expected array, got $actual", actual is List<*>)
                val list = actual as List<*>
                assertEquals("$path size", expected.length(), list.size)
                for (i in 0 until expected.length()) {
                    assertMatchesJson(list[i], expected.opt(i), "$path[$i]")
                }
            }
            is Number -> {
                assertTrue("$path expected number, got $actual", actual is Number)
                val a = (actual as Number).toDouble()
                val e = expected.toDouble()
                if (expected is Int || expected is Long) {
                    assertEquals("$path exact integer", e, a, 0.0)
                } else {
                    assertEquals("$path float", e, a, 1e-9)
                }
            }
            is String, is Boolean -> assertEquals(path, expected, actual)
            else -> assertEquals(path, expected, actual)
        }
    }

    @Test
    fun all39FixturesMatchGoldenTextAndFields() {
        val expected = JSONObject(Fixtures.read("spatial/expected.json"))
        val names = expected.keys().asSequence().toList()
        assertEquals(39, names.size)
        assertTrue(names.containsAll(listOf("rest", "touch-two", "upside-down", "nose-up-135")))
        var mismatches = 0
        for (name in names) {
            val (input, samples) = decodeFixture(name)
            val snapshot = SpatialComputer.snapshot(input, samples)
            assertNotNull("$name snapshot", snapshot)
            val golden = expected.getJSONObject(name)
            val text = SpatialComputer.formatText(snapshot!!)
            assertEquals(name, golden.getString("text"), text)
            assertMatchesJson(snapshot, golden.getJSONObject("details"), name)
            assertEquals(
                listOf(
                    "window_ms", "transport", "rate_hz", "reports", "pose", "nav",
                    "sticks", "dpad", "touches", "extensions",
                ),
                snapshot.keys.toList(),
            )
            val extensions = snapshot["extensions"] as Map<*, *>
            assertEquals(
                listOf(
                    "tilt_from_flat_deg", "yaw_delta_deg", "orientation_quaternion",
                    "motion_magnitude_g", "rotation_magnitude_dps",
                ),
                extensions.keys.toList(),
            )
            assertTrue("$name text length ${text.length}", text.length <= SpatialComputer.MAX_TEXT_CHARS)
            assertEquals(200, snapshot["window_ms"])
            assertEquals("usb", snapshot["transport"])
            assertEquals(50, snapshot["reports"])
            assertEquals(249.66499034458863, snapshot["rate_hz"] as Double, 1e-9)
            mismatches += if (golden.getString("text") == text) 0 else 1
        }
        assertEquals(0, mismatches)
    }

    @Test
    fun liveCaptureFixtureMatchesGolden() {
        val golden = JSONObject(Fixtures.read("spatial/live-50.expected.json"))
        val (input, samples) = decodeFixture("spatial/live-50.hex")
        assertTrue(input.sensorTimestamp != 0L)
        val snapshot = SpatialComputer.snapshot(input, samples)!!
        assertEquals(golden.getString("text"), SpatialComputer.formatText(snapshot))
        assertMatchesJson(snapshot, golden.getJSONObject("details"), "live-50")
        assertEquals(50, snapshot["reports"])
    }

    @Test
    fun responseEnvelopeIsStableAndTextHasNoExtensionSuffix() {
        val (input, samples) = decodeFixture("touch-two.hex")
        val snapshot = SpatialComputer.snapshot(input, samples)!!
        val response = SpatialComputer.response(snapshot)
        assertEquals(listOf("ok", "text", "spatial"), response.keys.toList())
        assertEquals(true, response["ok"])
        assertEquals(SpatialComputer.formatText(snapshot), response["text"])
        assertTrue(response["spatial"] === snapshot)
        val text = response["text"] as String
        assertFalse(text.contains("extensions"))
        assertFalse(text.contains("quaternion"))
        assertFalse(text.contains("yaw_delta"))
        assertTrue(text.endsWith("bottom-right"))
    }

    @Test
    fun snapshotReturnsNullWithoutUsableInputOrSamples() {
        val (input, samples) = decodeFixture("rest.hex")
        assertNull(SpatialComputer.snapshot(null, samples))
        assertNull(SpatialComputer.snapshot(input, emptyList()))
        assertNull(SpatialComputer.snapshot(input.copy(decoder = "dualsense-bt-simple-0x01"), samples))
        assertNull(SpatialComputer.snapshot(input.copy(audioVariant = true), samples))
        assertNull(SpatialComputer.snapshot(input.copy(sensorTimestamp = 0L), samples))
        assertNull(SpatialComputer.snapshot(null, emptyList()))
    }

    @Test
    fun clampWindowMatchesJsAndNeverOverflows() {
        assertEquals(200, SpatialComputer.clampWindow(null))
        assertEquals(200, SpatialComputer.clampWindow(Double.NaN))
        assertEquals(200, SpatialComputer.clampWindow(Double.POSITIVE_INFINITY))
        assertEquals(200, SpatialComputer.clampWindow(Double.NEGATIVE_INFINITY))
        for (value in listOf(1.0, 19.4, 19.5, 19.6, 20.0, 20.4, -5.0, 0.0, -0.5)) {
            assertEquals("clamp $value", 20, SpatialComputer.clampWindow(value))
        }
        assertEquals(21, SpatialComputer.clampWindow(20.5))
        assertEquals(2000, SpatialComputer.clampWindow(5000.0))
        assertEquals(2000, SpatialComputer.clampWindow(1e20))
        assertEquals(20, SpatialComputer.clampWindow(-1e20))

        val (input, samples) = decodeFixture("rest.hex")
        assertEquals(200, SpatialComputer.snapshot(input, samples)!!["window_ms"])
        assertEquals(200, SpatialComputer.snapshot(input, samples, null)!!["window_ms"])
        assertEquals(2000, SpatialComputer.snapshot(input, samples, 1e20)!!["window_ms"])
        assertEquals(2000, SpatialComputer.snapshot(input, samples, 5000)!!["window_ms"])
        assertEquals(20, SpatialComputer.snapshot(input, samples, 1)!!["window_ms"])
        assertEquals(200, SpatialComputer.snapshot(input, samples, Double.NaN)!!["window_ms"])
        assertEquals(200, SpatialComputer.snapshot(input, samples, Double.POSITIVE_INFINITY)!!["window_ms"])
    }

    @Test
    fun directionSectorsDeadzoneAndStickClipping() {
        assertEquals("none", SpatialComputer.directionOf(0.2, 0.0))
        assertEquals("none", SpatialComputer.directionOf(0.0, -0.2))
        assertEquals("right", SpatialComputer.directionOf(0.2000000001, 0.0))
        assertEquals("none", SpatialComputer.directionOf(Double.NaN, 0.0))
        assertEquals("none", SpatialComputer.directionOf(0.5, 0.5, Double.POSITIVE_INFINITY))

        val centers = listOf(
            0.0 to "right",
            45.0 to "up-right",
            90.0 to "up",
            135.0 to "up-left",
            180.0 to "left",
            -135.0 to "down-left",
            -90.0 to "down",
            -45.0 to "down-right",
        )
        for ((deg, expected) in centers) {
            val rad = Math.toRadians(deg)
            assertEquals("center $deg", expected, SpatialComputer.directionOf(Math.cos(rad), Math.sin(rad)))
        }
        assertEquals("up-right", SpatialComputer.directionOf(Math.cos(Math.toRadians(22.5)), Math.sin(Math.toRadians(22.5))))
        assertEquals("right", SpatialComputer.directionOf(Math.cos(Math.toRadians(-22.5)), Math.sin(Math.toRadians(-22.5))))
        assertEquals("up", SpatialComputer.directionOf(Math.cos(Math.toRadians(67.5)), Math.sin(Math.toRadians(67.5))))
        assertEquals("down-right", SpatialComputer.directionOf(Math.cos(Math.toRadians(-67.5)), Math.sin(Math.toRadians(-67.5))))
        assertEquals("right", SpatialComputer.directionOf(Math.cos(Math.toRadians(22.4)), Math.sin(Math.toRadians(22.4))))
        assertEquals("up-right", SpatialComputer.directionOf(Math.cos(Math.toRadians(22.6)), Math.sin(Math.toRadians(22.6))))

        val diagonal = SpatialComputer.stickState(1.0, 1.0)
        assertEquals("up-right", diagonal["dir"])
        assertEquals(1.0, diagonal["magnitude"])
        assertEquals(1.0, diagonal["x"])
        assertEquals(1.0, diagonal["y"])

        val nan = SpatialComputer.stickState(Double.NaN, 0.5)
        assertEquals("none", nan["dir"])
        assertEquals(0.0, nan["magnitude"])
        assertEquals(0.0, nan["x"])
        assertEquals(0.0, nan["y"])

        val huge = SpatialComputer.stickState(Double.MAX_VALUE, Double.MAX_VALUE)
        assertEquals("none", huge["dir"])
        assertEquals(1.0, huge["magnitude"])
    }

    @Test
    fun dpadAndNavPriority() {
        assertEquals("none", SpatialComputer.dpadDirection(DpadState(false, false, false, false)))
        assertEquals("up", SpatialComputer.dpadDirection(DpadState(true, false, false, false)))
        assertEquals("down", SpatialComputer.dpadDirection(DpadState(false, true, false, false)))
        assertEquals("left", SpatialComputer.dpadDirection(DpadState(false, false, true, false)))
        assertEquals("right", SpatialComputer.dpadDirection(DpadState(false, false, false, true)))
        assertEquals("up-right", SpatialComputer.dpadDirection(DpadState(true, false, false, true)))
        assertEquals("up-left", SpatialComputer.dpadDirection(DpadState(true, false, true, false)))
        assertEquals("down-right", SpatialComputer.dpadDirection(DpadState(false, true, false, true)))
        assertEquals("down-left", SpatialComputer.dpadDirection(DpadState(false, true, true, false)))
        assertEquals("up-right", SpatialComputer.dpadDirection(DpadState(true, true, true, true)))

        assertEquals("left", SpatialComputer.navDirection("none", "left", "right"))
        assertEquals("right", SpatialComputer.navDirection("none", "none", "right"))
        assertEquals("none", SpatialComputer.navDirection("none", "none", "none"))
        assertEquals("down", SpatialComputer.navDirection("down", "left", "right"))
    }

    @Test
    fun touchGridBoundariesZonesAndOutOfPanel() {
        val b640 = SpatialComputer.touchInfo(0, 2, 640, 360)
        assertEquals(1, b640["cell_x"])
        assertEquals(1, b640["cell_y"])
        assertEquals("center", b640["zone"])
        assertEquals(640.0 / 1920.0, b640["norm_x"])
        assertEquals(360.0 / 1080.0, b640["norm_y"])

        val b1280 = SpatialComputer.touchInfo(0, 2, 1280, 720)
        assertEquals(2, b1280["cell_x"])
        assertEquals(2, b1280["cell_y"])
        assertEquals("bottom-right", b1280["zone"])

        assertEquals(0, SpatialComputer.touchInfo(0, 1, 639, 359)["cell_x"])
        assertEquals(0, SpatialComputer.touchInfo(0, 1, 639, 359)["cell_y"])
        assertEquals(1, SpatialComputer.touchInfo(0, 1, 1279, 719)["cell_x"])
        assertEquals(1, SpatialComputer.touchInfo(0, 1, 1279, 719)["cell_y"])
        assertEquals(2, SpatialComputer.touchInfo(0, 1, 1919, 1079)["cell_x"])
        assertEquals(2, SpatialComputer.touchInfo(0, 1, 1919, 1079)["cell_y"])

        val negative = SpatialComputer.touchInfo(0, 1, -100, -100)
        assertEquals(0, negative["cell_x"])
        assertEquals(0, negative["cell_y"])
        assertEquals("top-left", negative["zone"])
        assertEquals(-100.0 / 1920.0, negative["norm_x"])
        assertEquals(-100.0 / 1080.0, negative["norm_y"])

        val high = SpatialComputer.touchInfo(1, 127, 4095, 4095)
        assertEquals(2, high["cell_x"])
        assertEquals(2, high["cell_y"])
        assertEquals("bottom-right", high["zone"])
        assertEquals(4095.0 / 1920.0, high["norm_x"])
        assertEquals(listOf("slot", "id", "raw_x", "raw_y", "norm_x", "norm_y", "cell_x", "cell_y", "zone"), high.keys.toList())

        val zones = arrayOf(
            arrayOf("top-left", "top", "top-right"),
            arrayOf("left", "center", "right"),
            arrayOf("bottom-left", "bottom", "bottom-right"),
        )
        for (cy in 0..2) {
            for (cx in 0..2) {
                val info = SpatialComputer.touchInfo(0, 1, cx * 640 + 10, cy * 360 + 10)
                assertEquals(cx, info["cell_x"])
                assertEquals(cy, info["cell_y"])
                assertEquals(zones[cy][cx], info["zone"])
            }
        }
    }

    @Test
    fun fixedMatchesJsFormattingQuirks() {
        assertEquals("0.00", SpatialComputer.fixed(-0.001, 2))
        assertEquals("0.00", SpatialComputer.fixed(-0.004, 2))
        assertEquals("-0.01", SpatialComputer.fixed(-0.005, 2))
        assertEquals("1.00", SpatialComputer.fixed(1.005, 2))
        assertEquals("2.67", SpatialComputer.fixed(2.675, 2))
        assertEquals("0.13", SpatialComputer.fixed(0.125, 2))
        assertEquals("-0.13", SpatialComputer.fixed(-0.125, 2))
        assertEquals("-0.938", SpatialComputer.fixed(-0.9375, 3))
        assertEquals("0.00", SpatialComputer.fixed(-0.0, 2))
        assertEquals("0.000", SpatialComputer.fixed(0.0, 3))
        assertEquals("1.23", SpatialComputer.fixed(1.234, 2))
        assertEquals("NaN", SpatialComputer.fixed(Double.NaN, 2))
        assertEquals("Infinity", SpatialComputer.fixed(Double.POSITIVE_INFINITY, 2))
        assertEquals("-Infinity", SpatialComputer.fixed(Double.NEGATIVE_INFINITY, 2))
    }

    @Test
    fun formatTextHandlesNonFiniteSnapshotValuesAndCapsLength() {
        fun baseSnapshot(rate: Double, pitch: Double, roll: Double, touches: List<Any?> = emptyList()): LinkedHashMap<String, Any?> =
            Json.obj(
                "window_ms" to 200,
                "transport" to "usb",
                "rate_hz" to rate,
                "reports" to 1,
                "pose" to Json.obj("pitch_deg" to pitch, "roll_deg" to roll, "tilt" to "flat face up"),
                "nav" to "none",
                "sticks" to Json.obj(
                    "left" to Json.obj("dir" to "none", "magnitude" to 0.0, "x" to 0.0, "y" to 0.0),
                    "right" to Json.obj("dir" to "none", "magnitude" to 0.0, "x" to 0.0, "y" to 0.0),
                ),
                "dpad" to "none",
                "touches" to touches,
            )

        val text = SpatialComputer.formatText(
            baseSnapshot(Double.NaN, Double.NaN, Double.POSITIVE_INFINITY),
        )
        assertTrue(text.startsWith("space NaN Hz, 1 reports"))
        assertTrue(text.contains("pose pitch NaN roll Infinity deg"))
        assertTrue(text.endsWith("| touch none"))

        val manyTouches = (0 until 20).map { SpatialComputer.touchInfo(0, it, 100 + it, 200 + it) }
        val longText = SpatialComputer.formatText(
            baseSnapshot(250.0, 0.0, 0.0, manyTouches),
        )
        assertEquals(SpatialComputer.MAX_TEXT_CHARS, longText.length)
        assertTrue(longText.endsWith("\u2026"))
    }

    @Test
    fun extensionsAreDeterministicAndPhysicsDerived() {
        val (input, samples) = decodeFixture("rest.hex")
        val snapshot = SpatialComputer.snapshot(input, samples)!!
        val ext = snapshot["extensions"] as Map<*, *>
        val stats = Physics.windowStats(samples)
        assertEquals(stats.accelMagnitudeG, ext["motion_magnitude_g"] as Double, 0.0)
        assertEquals(stats.gyroMagnitudeDps, ext["rotation_magnitude_dps"] as Double, 0.0)
        assertEquals(-0.0632641118644068, ext["yaw_delta_deg"] as Double, 1e-9)
        val expectedTilt = Math.toDegrees(Math.acos(stats.accelMeanG[1] / stats.accelMagnitudeG))
        assertEquals(expectedTilt, ext["tilt_from_flat_deg"] as Double, 1e-12)
        assertTrue(expectedTilt > 9.0 && expectedTilt < 11.0)
        val quaternion = ext["orientation_quaternion"] as List<*>
        assertEquals(4, quaternion.size)
        val norm = Math.sqrt(quaternion.sumOf { (it as Double) * (it as Double) })
        assertEquals(1.0, norm, 1e-12)
        assertEquals(0.9963021113565105, quaternion[0] as Double, 1e-9)

        // One sample has no yaw interval.
        assertEquals(0.0, SpatialComputer.yawDeltaDeg(samples.take(1)), 0.0)
        assertEquals(0.0, SpatialComputer.yawDeltaDeg(emptyList()), 0.0)

        // Trapezoidal yaw sign and timestamp wrap: gyroY = +90 dps over 12 ms -> +0.36 deg.
        val tickStart = 0xFFFFF000L
        val synthetic = listOf(
            MotionSample(tickStart, doubleArrayOf(0.0, 90.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0)),
            MotionSample((tickStart + 12000L) and 0xFFFFFFFFL, doubleArrayOf(0.0, 90.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0)),
        )
        val oneInterval = SpatialComputer.yawDeltaDeg(synthetic)
        assertEquals(90.0 * (12000.0 / 3_000_000.0), oneInterval, 1e-12)
        val three = listOf(
            MotionSample(1000L, doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0)),
            MotionSample(13000L, doubleArrayOf(0.0, 90.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0)),
            MotionSample(25000L, doubleArrayOf(0.0, 90.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0)),
            MotionSample(37000L, doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0)),
        )
        assertEquals(0.72, SpatialComputer.yawDeltaDeg(three), 1e-12)
    }

    @Test
    fun quaternionAndTiltFromFlatFormulas() {
        val zero = SpatialComputer.orientationQuaternion(0.0, 0.0)
        assertListEquals(listOf(1.0, 0.0, 0.0, 0.0), zero, 1e-12)
        val purePitch = SpatialComputer.orientationQuaternion(60.0, 0.0)
        assertListEquals(listOf(Math.cos(Math.toRadians(30.0)), Math.sin(Math.toRadians(30.0)), 0.0, 0.0), purePitch, 1e-12)
        val pureRoll = SpatialComputer.orientationQuaternion(0.0, 45.0)
        assertListEquals(listOf(Math.cos(Math.toRadians(22.5)), 0.0, 0.0, Math.sin(Math.toRadians(22.5))), pureRoll, 1e-12)
        val combined = SpatialComputer.orientationQuaternion(30.0, 45.0)
        val norm = Math.sqrt(combined.sumOf { it * it })
        assertEquals(1.0, norm, 1e-12)
        // R = R_x(pitch) * R_z(roll) check via quaternion formula.
        val hp = Math.toRadians(30.0) / 2.0
        val hr = Math.toRadians(45.0) / 2.0
        assertListEquals(
            listOf(
                Math.cos(hp) * Math.cos(hr),
                Math.sin(hp) * Math.cos(hr),
                -Math.sin(hp) * Math.sin(hr),
                Math.cos(hp) * Math.sin(hr),
            ),
            combined,
            1e-12,
        )
        val weird = SpatialComputer.orientationQuaternion(Double.NaN, 0.0)
        assertListEquals(listOf(1.0, 0.0, 0.0, 0.0), weird, 0.0)
    }

    private fun assertListEquals(expected: List<Double>, actual: List<Double>, delta: Double) {
        assertEquals(expected.size, actual.size)
        for (i in expected.indices) assertEquals("index $i", expected[i], actual[i], delta)
    }

    @Test
    fun syntheticSnapshotCombinesSticksDpadTouchesAndZeroAccelExtensions() {
        val base = fixtureInput()
        val custom = base.copy(
            lx = 1.0,
            ly = 0.0,
            rx = 0.0,
            ry = -1.0,
            dpad = DpadState(true, false, true, false),
            touchSlots = listOf(
                TouchPoint(true, 127, 640, 360),
                TouchPoint(false, 9, 100, 100),
            ),
        )
        val samples = List(4) { index ->
            MotionSample(
                sensorTicks = 1_000_000L + index * 12000L,
                gyroDps = doubleArrayOf(0.0, 45.0, 0.0),
                accelG = doubleArrayOf(0.0, 1.0, 0.0),
            )
        }
        val snapshot = SpatialComputer.snapshot(custom, samples, 250)!!
        assertEquals(250, snapshot["window_ms"])
        assertEquals(4, snapshot["reports"])
        assertEquals("up-left", snapshot["dpad"])
        assertEquals("up-left", snapshot["nav"])
        val sticks = snapshot["sticks"] as Map<*, *>
        val left = sticks["left"] as Map<*, *>
        val right = sticks["right"] as Map<*, *>
        assertEquals("right", left["dir"])
        assertEquals(1.0, left["magnitude"])
        assertEquals("up", right["dir"])
        assertEquals(1.0, right["magnitude"])
        val touches = snapshot["touches"] as List<*>
        assertEquals(1, touches.size)
        val touch = touches[0] as Map<*, *>
        assertEquals(0, touch["slot"])
        assertEquals(127, touch["id"])
        assertEquals("center", touch["zone"])
        val ext = snapshot["extensions"] as Map<*, *>
        assertEquals(0.0, ext["tilt_from_flat_deg"])
        assertEquals(3 * 45.0 * (12000.0 / 3_000_000.0), ext["yaw_delta_deg"] as Double, 1e-12)
        assertEquals(1.0, ext["motion_magnitude_g"])
        assertEquals(45.0, ext["rotation_magnitude_dps"])
        val orientation = (ext["orientation_quaternion"] as List<*>).map { (it as Number).toDouble() }
        assertListEquals(listOf(1.0, 0.0, 0.0, 0.0), orientation, 1e-12)

        // Zero accel magnitude: tilt_from_flat is 0 and pose is still finite.
        val zeroAccel = List(2) { index ->
            MotionSample(2_000_000L + index * 12000L, doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 0.0, 0.0))
        }
        val zeroSnapshot = SpatialComputer.snapshot(base, zeroAccel, 200)!!
        val zeroExt = zeroSnapshot["extensions"] as Map<*, *>
        assertEquals(0.0, zeroExt["tilt_from_flat_deg"])
        assertEquals(0.0, zeroExt["motion_magnitude_g"])
        assertEquals(0.0, zeroExt["yaw_delta_deg"])
    }

    @Test
    fun yawDeltaSkipsGapsRegressionsAndDuplicates() {
        fun sample(ticks: Long, yawDps: Double = 90.0) =
            MotionSample(ticks, doubleArrayOf(0.0, yawDps, 0.0), doubleArrayOf(0.0, 1.0, 0.0))

        // Duplicate timestamp: 0 ticks contributes 0.
        assertEquals(0.0, SpatialComputer.yawDeltaDeg(listOf(sample(1000L), sample(1000L))), 0.0)
        // 1-tick regression wraps to 0xFFFFFFFF ticks (past max dt) and must be skipped.
        assertEquals(0.0, SpatialComputer.yawDeltaDeg(listOf(sample(2000L), sample(1999L))), 0.0)
        // 100 ms gap (300000 ticks) exceeds 0.05 s max dt: skipped rather than 9 deg.
        assertEquals(0.0, SpatialComputer.yawDeltaDeg(listOf(sample(0L), sample(300_000L))), 0.0)
        // Exact 0.05 s boundary still integrates: 90 dps * 0.05 s = 4.5 deg.
        assertEquals(4.5, SpatialComputer.yawDeltaDeg(listOf(sample(0L), sample(150_000L))), 1e-12)
        // Forward wrap within max dt still integrates: 90 dps * 4 ms = 0.36 deg.
        val wrapStart = 0xFFFFFF00L
        assertEquals(
            90.0 * (12_000.0 / 3_000_000.0),
            SpatialComputer.yawDeltaDeg(listOf(sample(wrapStart), sample((wrapStart + 12_000L) and 0xFFFFFFFFL))),
            1e-12,
        )
        // Mixed valid / gap / duplicate / regression / valid steps only integrate the valid ones.
        val mixed = listOf(
            sample(0L),
            sample(12_000L), // +0.36
            sample(312_000L), // 100 ms gap -> skip
            sample(312_000L), // duplicate -> skip
            sample(311_999L), // 1-tick regression -> skip
            sample(323_999L), // +0.36
        )
        assertEquals(0.72, SpatialComputer.yawDeltaDeg(mixed), 1e-12)
    }

    @Test
    fun snapshotStalenessUsesNewestSampleTimeAndInjectableClock() {
        val (input, baseSamples) = decodeFixture("rest.hex")
        val samples = baseSamples.map { it.copy(timeMs = 5_000.0) }

        assertEquals(999.0, SpatialComputer.sampleAgeMs(samples, 5_999.0)!!, 0.0)
        assertEquals(1000.0, SpatialComputer.sampleAgeMs(samples, 6_000.0)!!, 0.0)
        assertEquals(1001.0, SpatialComputer.sampleAgeMs(samples, 6_001.0)!!, 0.0)
        assertFalse(SpatialComputer.isStale(samples, 5_999.0))
        assertFalse(SpatialComputer.isStale(samples, 6_000.0))
        assertTrue(SpatialComputer.isStale(samples, 6_001.0))

        assertNotNull(SpatialComputer.snapshot(input, samples, 200, 5_999.0))
        assertNotNull(SpatialComputer.snapshot(input, samples, 200, 6_000.0))
        assertNull(SpatialComputer.snapshot(input, samples, 200, 6_001.0))
        assertNotNull(SpatialComputer.snapshot(input, samples, 200.0, 6_000.0))
        assertNull(SpatialComputer.snapshot(input, samples, 200.0, 6_001.0))

        // Null clock bypasses the staleness guard (goldens/JS parity); no age/stale keys added.
        val fresh = SpatialComputer.snapshot(input, samples, 200, 6_001.0, 5_000.0)!!
        assertFalse(fresh.containsKey("age_ms"))
        assertFalse(fresh.containsKey("stale"))
        assertNotNull(SpatialComputer.snapshot(input, samples, 200, null))
        assertNotNull(SpatialComputer.snapshot(input, samples))
        assertNotNull(SpatialComputer.snapshot(input, samples, null))

        // Negative/skewed age (clock behind newest sample) is never stale.
        assertEquals(-1.0, SpatialComputer.sampleAgeMs(samples, 4_999.0)!!, 0.0)
        assertFalse(SpatialComputer.isStale(samples, 4_999.0))
        assertNotNull(SpatialComputer.snapshot(input, samples, 200, 4_999.0))
        assertNotNull(SpatialComputer.snapshot(input, samples, 200.0, 4_999.0))

        // Custom maxAgeMs and newest-by-maxOf selection across uneven sample timestamps.
        assertNull(SpatialComputer.snapshot(input, samples, 200, 5_500.0, 400.0))
        assertNotNull(SpatialComputer.snapshot(input, samples, 200, 5_400.0, 400.0))
        val withNewer = samples + MotionSample(
            samples.last().sensorTicks,
            samples.last().gyroDps,
            samples.last().accelG,
            7_000.0,
        )
        assertEquals(1000.0, SpatialComputer.sampleAgeMs(withNewer, 8_000.0)!!, 0.0)
        assertNotNull(SpatialComputer.snapshot(input, withNewer, 200, 8_000.0))
        assertNull(SpatialComputer.snapshot(input, withNewer, 200, 8_001.0))

        // Empty/non-finite inputs are not stale and yield null age. Non-finite per-sample
        // timestamps are ignored (matches JS sampleAgeMs); all non-finite yields null.
        assertNull(SpatialComputer.sampleAgeMs(emptyList(), 1_000.0))
        assertNull(SpatialComputer.sampleAgeMs(samples, Double.NaN))
        assertNull(SpatialComputer.sampleAgeMs(samples, Double.POSITIVE_INFINITY))
        assertNull(SpatialComputer.sampleAgeMs(listOf(MotionSample(1L, doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0), Double.NaN)), 1_000.0))
        val mixedTimes = samples + MotionSample(1L, doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0), Double.NaN)
        assertEquals(1_000.0, SpatialComputer.sampleAgeMs(mixedTimes, 6_000.0)!!, 0.0)
        assertFalse(SpatialComputer.isStale(emptyList(), 1_000.0))
        assertFalse(SpatialComputer.isStale(samples, Double.NaN))
    }
}
