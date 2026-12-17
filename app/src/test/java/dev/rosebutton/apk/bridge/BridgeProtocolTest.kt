package dev.rosebutton.apk.bridge

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BridgeProtocolTest {
    private val device = TapDeviceInfo("apk://usb/dualsense", "DualSense (usb)", "054c", "0ce6")

    private fun decode(name: String, line: Int = 0): DecodedInput =
        InputDecoder.decodeWire(Fixtures.lines(name)[line], InputDecoder.PID_DUALSENSE)!!

    @Suppress("UNCHECKED_CAST")
    private fun dataOf(observation: Map<String, Any?>): Map<String, Any?> =
        observation["data"] as Map<String, Any?>

    @Test
    fun protocolHelpersMatchHostBridgeClientShapes() {
        val clock = JSONObject(Json.stringify(BridgeProtocol.clockMap(123456789L, 1700000000000000L)))
        assertEquals(123456789L, clock.getLong("monoUs"))
        assertEquals(1700000000000000L, clock.getLong("realtimeUs"))
        assertEquals("mono", clock.getString("evdevClock"))
        assertTrue(clock.getString("monotonicSource").isNotEmpty())
        assertTrue(clock.getString("realtimeSource").isNotEmpty())

        val dictionary = JSONObject(Json.stringify(BridgeProtocol.tmuxDictionaryMap()))
        val sections = dictionary.getJSONObject("sections")
        for (field in listOf("version", "prefix", "prefix2", "listKeys", "listCommands")) {
            assertTrue("missing section $field", sections.has(field))
            assertNotNull(sections.getString(field))
        }
        assertTrue(sections.getString("listKeys").trim().isNotEmpty())
        assertTrue(dictionary.getJSONArray("errors").length() == 1)
        assertEquals(false, dictionary.getBoolean("usedProbe"))
        assertTrue(dictionary.isNull("probeSocket"))

        assertEquals("rb-test_1", BridgeProtocol.validSession("rb-test_1"))
        assertNull(BridgeProtocol.validSession(null))
        assertNull(BridgeProtocol.validSession(""))
        assertNull(BridgeProtocol.validSession("a".repeat(129)))
        assertNull(BridgeProtocol.validSession("bad session"))
        assertNull(BridgeProtocol.validSession("bad%20session"))
    }

    @Test
    fun encoderEmitsButtonEdgesFromFixturesAndIgnoresUnchangedReports() {
        val encoder = TapObservationEncoder()
        val rest = decode("rest.hex")
        val cross = decode("cross-pressed.hex")

        assertTrue(encoder.encode(rest, 1_000_000L, device).isEmpty())
        assertTrue(encoder.encode(rest, 1_004_000L, device).isEmpty())

        val pressed = encoder.encode(cross, 1_008_000L, device)
        assertEquals(1, pressed.size)
        val event = pressed.single()
        assertEquals("rosebutton.observation/1", event["schema"])
        assertEquals("native-tap", event["channel"])
        assertEquals("unknown", event["stage"])
        assertEquals("event", event["kind"])
        assertEquals("054c:0ce6", event["deviceKey"])
        val t = event["t"] as Map<*, *>
        assertEquals("mono", t["domain"])
        assertEquals(1_008_000L, t["value"])
        assertEquals("us", t["unit"])
        val data = dataOf(event)
        assertEquals("face.bottom", data["control"])
        assertEquals(1, data["value"])
        assertEquals("EV_KEY", data["typeName"])
        assertEquals(1, data["type"])
        assertEquals(304, data["code"])
        assertEquals("BTN_SOUTH", data["codeName"])
        assertEquals("mono", data["clockDomain"])
        assertEquals(1_008_000L, data["timeUs"])
        assertEquals("DualSense (usb)", data["deviceName"])
        assertEquals("apk://usb/dualsense", data["devicePath"])
        assertEquals("054c", data["vendorId"])
        assertEquals("0ce6", data["productId"])
        assertEquals(2L, data["packet"])
        assertEquals(2L, event["seq"])

        assertTrue(encoder.encode(cross, 1_012_000L, device).isEmpty())
        val released = encoder.encode(rest, 1_016_000L, device)
        assertEquals(1, released.size)
        val releaseData = dataOf(released.single())
        assertEquals("face.bottom", releaseData["control"])
        assertEquals(0, releaseData["value"])
        assertEquals(4L, releaseData["packet"])
        assertTrue(event["obsId"] != released.single()["obsId"])
    }

    @Test
    fun encoderReleasesControlsMissingFromAnotherDecoderVariant() {
        val encoder = TapObservationEncoder()
        val rest = decode("rest.hex")
        val cross = decode("cross-pressed.hex")
        encoder.encode(rest, 1_000_000L, device)
        assertEquals(1, encoder.encode(cross, 1_004_000L, device).size)

        val without = cross.copy(controls = LinkedHashMap(cross.controls).apply { remove("face.bottom") })
        val released = encoder.encode(without, 1_008_000L, device)
        assertEquals(1, released.size)
        val data = dataOf(released.single())
        assertEquals("face.bottom", data["control"])
        assertEquals(0, data["value"])
        assertEquals("EV_KEY", data["typeName"])
    }

    @Test
    fun encoderEmitsDpadTouchAndAudioVariantRules() {
        val encoder = TapObservationEncoder()
        val rest = decode("rest.hex")
        encoder.encode(rest, 1_000_000L, device)

        val audio = rest.copy(audioVariant = true)
        assertTrue(encoder.encode(audio, 1_001_000L, device).isEmpty())
        val cross = decode("cross-pressed.hex")
        val afterAudio = encoder.encode(cross, 1_002_000L, device)
        assertEquals(1, afterAudio.size)
        assertEquals("face.bottom", dataOf(afterAudio.single())["control"])

        val dpad = decode("dpad-up-right.hex")
        val dpadControls = encoder.encode(dpad, 1_020_000L, device).map { dataOf(it)["control"] as String }.toSet()
        assertTrue(dpadControls.containsAll(setOf("dpad.up", "dpad.right")))

        val touch = decode("touch-two.hex")
        val touchEvents = encoder.encode(touch, 1_040_000L, device)
        val touchControls = touchEvents.map { dataOf(it)["control"] as String }.toSet()
        assertTrue(touchControls.any { it.startsWith("touch.") && it.endsWith(".active") })
        val touchEvent = touchEvents.first { (dataOf(it)["control"] as String).startsWith("touch.") }
        assertEquals("EV_KEY", dataOf(touchEvent)["typeName"])
        assertEquals(1, dataOf(touchEvent)["value"])
    }

    @Test
    fun encoderThrottlesAxisSamplesWithDeadband() {
        val encoder = TapObservationEncoder()
        val rest = decode("rest.hex")
        encoder.encode(rest, 1_000_000L, device)

        fun withLx(value: Double): DecodedInput =
            rest.copy(controls = LinkedHashMap(rest.controls).apply { put("axis.lx", value) })

        val first = encoder.encode(withLx(0.5), 1_001_000L, device)
        assertEquals(1, first.size)
        val firstData = dataOf(first.single())
        assertEquals("axis.lx", firstData["control"])
        assertEquals(0.5, firstData["value"])
        assertEquals("EV_ABS", firstData["typeName"])
        assertEquals("sample", first.single()["kind"])
        assertEquals(3, firstData["type"])

        assertTrue(encoder.encode(withLx(0.7), 1_010_000L, device).isEmpty())
        val later = encoder.encode(withLx(0.8), 1_040_000L, device)
        assertEquals(1, later.size)
        assertEquals(0.8, dataOf(later.single())["value"])
        // A value skipped by the 33 ms throttle is retried, not absorbed into the baseline.
        assertTrue(encoder.encode(withLx(0.9), 1_050_000L, device).isEmpty())
        val retried = encoder.encode(withLx(0.9), 1_090_000L, device)
        assertEquals(1, retried.size)
        assertEquals(0.9, dataOf(retried.single())["value"])
        assertTrue(encoder.encode(withLx(0.901), 1_100_000L, device).isEmpty())
    }

    @Test
    fun encoderKeepsObsIdsUniqueAcrossDeviceReconnect() {
        val encoder = TapObservationEncoder()
        val rest = decode("rest.hex")
        val cross = decode("cross-pressed.hex")
        encoder.encode(rest, 1_000_000L, device)
        val press = encoder.encode(cross, 1_004_000L, device).single()
        assertEquals(1, press["epoch"])

        encoder.deviceReconnected()
        assertTrue(encoder.encode(cross, 1_008_000L, device).isEmpty())
        val release = encoder.encode(rest, 1_012_000L, device).single()
        val pressAgain = encoder.encode(cross, 1_016_000L, device).single()
        assertEquals(2, release["epoch"])
        assertEquals(2, pressAgain["epoch"])
        assertEquals("face.bottom", dataOf(release)["control"])
        assertEquals(0, dataOf(release)["value"])
        assertEquals("face.bottom", dataOf(pressAgain)["control"])
        assertEquals(1, dataOf(pressAgain)["value"])
        assertEquals(3, setOf(press["obsId"], release["obsId"], pressAgain["obsId"]).size)
        assertTrue((release["seq"] as Long) > (press["seq"] as Long))
        assertTrue((pressAgain["seq"] as Long) > (release["seq"] as Long))
    }
}
