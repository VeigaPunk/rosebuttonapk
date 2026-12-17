package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ForceCommandTest {
    @Test
    fun crc32StandardVectorAndSeeded() {
        assertEquals(0xCBF43926L, Crc32.crc32("123456789".toByteArray()))
        val data = byteArrayOf(1, 2, 3, 4)
        val crc = Crc32.crc32Seeded(0xA1, data)
        val check = Crc32.checkBtInputCrc(0x31, data + byteArrayOf(crc.toByte(), (crc shr 8).toByte(), (crc shr 16).toByte(), (crc shr 24).toByte()))
        assertNotNull(check)
        // checkBtInputCrc hashes seed + reportId + data; compute the matching value explicitly
        val expected = Crc32.crc32Seeded(0xA1, byteArrayOf(0x31), data)
        assertEquals(expected, check!!.computed)
        assertFalse(check.ok)
    }

    @Test
    fun triggerEffectBlocksEncodeExactBytes() {
        assertArrayEquals(byteArrayOf(0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), TriggerEffectCodec.encode(TriggerEffect.OFF))
        assertArrayEquals(
            byteArrayOf(0x21, 0xFF.toByte(), 0x03, 0xFF.toByte(), 0xFF.toByte(), 0xFF.toByte(), 0x3F, 0, 0, 0, 0),
            TriggerEffectCodec.encode(TriggerEffect("feedback", mask = 1023, strength = 7)),
        )
        assertArrayEquals(
            byteArrayOf(0x25, 2, 7, 7, 0, 0, 0, 0, 0, 0, 0),
            TriggerEffectCodec.encode(TriggerEffect("weapon", start = 2, end = 7, strength = 8)),
        )
        assertArrayEquals(
            byteArrayOf(0x01, 3, 5, 0, 0, 0, 0, 0, 0, 0, 0),
            TriggerEffectCodec.encode(TriggerEffect("simple-feedback", position = 3, strength = 5)),
        )
        assertArrayEquals(
            byteArrayOf(0x02, 1, 4, 6, 0, 0, 0, 0, 0, 0, 0),
            TriggerEffectCodec.encode(TriggerEffect("simple-weapon", start = 1, end = 4, strength = 6)),
        )
        val vibration = TriggerEffect("vibration", mask = 0x155, amplitude = 5, frequency = 120)
        val encoded = TriggerEffectCodec.encode(vibration)
        assertEquals(0x26, encoded[0].toInt() and 0xff)
        assertEquals(0x55, encoded[1].toInt() and 0xff)
        assertEquals(0x01, encoded[2].toInt() and 0xff)
        assertEquals(120, encoded[9].toInt() and 0xff)
        val decoded = TriggerEffectCodec.decode(encoded)
        assertEquals("vibration", decoded.mode)
        assertEquals(0x155, decoded.mask)
        assertEquals(120, decoded.frequency)
        val zones = TriggerEffectCodec.unpackZones(encoded, 3)
        assertEquals(listOf(5, 0, 5, 0, 5, 0, 5, 0, 5, 0), zones.toList())
        assertEquals(zones.toList(), decoded.zones)
        assertEquals(zones.toList(), TriggerEffectCodec.toJson(decoded)["amplitudes"])

        val feedbackDecoded = TriggerEffectCodec.decode(TriggerEffectCodec.encode(TriggerEffect("feedback", mask = 0b1010101010, strength = 4)))
        assertEquals("feedback", feedbackDecoded.mode)
        assertEquals(0b1010101010, feedbackDecoded.mask)
        val expectedZones = listOf(0, 4, 0, 4, 0, 4, 0, 4, 0, 4)
        assertEquals(expectedZones, feedbackDecoded.zones)
        val feedbackJson = TriggerEffectCodec.toJson(feedbackDecoded)
        assertEquals(expectedZones, feedbackJson["strengths"])
        assertEquals(expectedZones, feedbackJson["zones"])

        // Non-uniform zones survive decode -> JSON and re-encode.
        val nonUniform = byteArrayOf(0x21, 0xFF.toByte(), 0x03, 0xC1.toByte(), 0x01, 0x00, 0x00, 0, 0, 0, 0)
        val decodedNonUniform = TriggerEffectCodec.decode(nonUniform)
        assertEquals("feedback", decodedNonUniform.mode)
        assertEquals(listOf(1, 0, 7, 0, 0, 0, 0, 0, 0, 0), decodedNonUniform.zones)
        assertEquals(nonUniform.toList(), TriggerEffectCodec.encode(decodedNonUniform).toList())
        assertEquals(listOf(1, 0, 7, 0, 0, 0, 0, 0, 0, 0), TriggerEffectCodec.toJson(decodedNonUniform)["zones"])

        // Simple modes mask 3-bit strength fields.
        val simpleFeedback = TriggerEffectCodec.decode(byteArrayOf(0x01, 3, 0x0F, 0, 0, 0, 0, 0, 0, 0, 0))
        assertEquals(7, simpleFeedback.strength)
        val simpleWeapon = TriggerEffectCodec.decode(byteArrayOf(0x02, 1, 4, 0x0F, 0, 0, 0, 0, 0, 0, 0))
        assertEquals(7, simpleWeapon.strength)

        val unknown = TriggerEffectCodec.decode(byteArrayOf(0x7F.toByte(), 1, 2, 3, 4, 5, 6, 7, 8, 9, 10))
        assertEquals("unknown", unknown.mode)
        val unknownJson = TriggerEffectCodec.toJson(unknown)
        assertEquals("7f0102030405060708090a", unknownJson["raw_hex"])
    }

    private fun assertArrayEquals(expected: ByteArray, actual: ByteArray) {
        assertEquals(expected.toList(), actual.toList())
    }

    @Test
    fun rumbleFrameEncodingAndValidFlags() {
        val state = OutputState()
        val result = ForceController.execute(state, "rumble 200 120 250", 1000)
        assertEquals(true, result["ok"])
        assertEquals(0x02, (result["valid_flags"] as Map<*, *>)["flag0"])
        assertEquals(0x04, (result["valid_flags"] as Map<*, *>)["flag2"])
        val usb = Hex.parse(result["wire_hex"] as String)!!
        assertEquals(48, usb.size)
        assertEquals(0x02, usb[0].toInt() and 0xff)
        assertEquals(0x02, usb[1].toInt() and 0xff) // valid_flag0
        assertEquals(0x00, usb[2].toInt() and 0xff) // valid_flag1
        assertEquals(120, usb[3].toInt() and 0xff) // motor_right (weak)
        assertEquals(200, usb[4].toInt() and 0xff) // motor_left (strong)
        val bt = Hex.parse(result["wire_bt_hex"] as String)!!
        assertEquals(78, bt.size)
        assertEquals(0x31, bt[0].toInt() and 0xff)
        assertEquals(0x00, bt[1].toInt() and 0xff)
        assertEquals(0x10, bt[2].toInt() and 0xff)
        assertEquals(0x02, bt[3].toInt() and 0xff)
        assertEquals(120, bt[5].toInt() and 0xff)
        assertEquals(200, bt[6].toInt() and 0xff)
        for (i in 50 until 74) assertEquals("byte $i reserved", 0, bt[i].toInt())
        val crcCheck = Crc32.checkBtInputCrc(0x31, bt.copyOfRange(1, 78), Crc32.SEED_OUTPUT)!!
        assertTrue(crcCheck.ok)
        assertEquals(250, (result["command"] as Map<*, *>)["duration_ms"])
        assertEquals("rumble", (result["interpretation"] as Map<*, *>)["kind"])
        val view = state.toView()
        assertEquals(200, (view["motors"] as Map<*, *>)["left"])
        assertEquals(120, (view["motors"] as Map<*, *>)["right"])
        assertNotNull(view["last_command"])
        assertEquals(1, (view["history"] as List<*>).size)

        val second = ForceController.execute(state, "rumble 10 20 30 v1", 2000)
        val flags2 = second["valid_flags"] as Map<*, *>
        assertEquals(0x03, flags2["flag0"])
        assertEquals(0x04, flags2["flag2"]) // union only, previous v2 bit kept
        val bt2 = Hex.parse(second["wire_bt_hex"] as String)!!
        assertEquals(0x10, bt2[1].toInt() and 0xff) // seq incremented to 1
        assertEquals(10, bt2[6].toInt() and 0xff)
        assertEquals(20, bt2[5].toInt() and 0xff)
    }

    @Test
    fun allForceCommandsAccumulateFlagsAndFields() {
        val state = OutputState()
        ForceController.execute(state, "lightbar 255 140 0", 1)
        ForceController.execute(state, "player-leds 4", 2)
        ForceController.execute(state, "player-leds 31 instant", 3)
        ForceController.execute(state, "haptic-power 1", 4)
        ForceController.execute(state, "audio path speaker", 5)
        ForceController.execute(state, "audio speaker-volume 100", 6)
        ForceController.execute(state, "audio headphone-volume 64", 7)
        ForceController.execute(state, "audio preamp 2", 8)
        ForceController.execute(state, "trigger r2 feedback 1023 7", 9)
        ForceController.execute(state, "trigger l2 off", 10)
        val common = state.common
        assertEquals(0x04, common[0].toInt() and 0x04) // r2 trigger valid
        assertEquals(0x08, common[0].toInt() and 0x08) // l2 trigger valid
        assertEquals(0x80, common[0].toInt() and 0x80) // audio control enable
        assertEquals(0x20, common[0].toInt() and 0x20) // speaker volume enable
        assertEquals(0x04, common[1].toInt() and 0x04) // lightbar control
        assertEquals(0x10, common[1].toInt() and 0x10) // player indicator
        assertEquals(0x20, common[1].toInt() and 0x20) // instant
        assertEquals(0x40, common[1].toInt() and 0x40) // haptic power
        assertEquals(0x80, common[1].toInt() and 0x80) // audio control2
        assertEquals(0x02, common[38].toInt() and 0x02) // lightbar setup control
        assertEquals(0x02, common[41].toInt() and 0xff)
        assertEquals(0x3F, common[43].toInt() and 0xff)
        assertEquals(255, common[44].toInt() and 0xff)
        assertEquals(140, common[45].toInt() and 0xff)
        assertEquals(0, common[46].toInt() and 0xff)
        assertEquals(1, common[36].toInt() and 0xff)
        assertEquals(0x30, common[7].toInt() and 0x30)
        assertEquals(100, common[5].toInt() and 0xff)
        assertEquals(64, common[4].toInt() and 0xff)
        assertEquals(2, common[37].toInt() and 0x07)
        assertEquals(0x21, common[10].toInt() and 0xff)
        assertEquals(0x05, common[21].toInt() and 0xff)

        val view = state.toView()
        assertEquals("speaker", (view["audio"] as Map<*, *>)["path"])
        assertEquals(100, (view["audio"] as Map<*, *>)["speaker_volume"])
        assertEquals(64, (view["audio"] as Map<*, *>)["headphone_volume"])
        assertEquals(2, (view["audio"] as Map<*, *>)["preamp_gain"])
        assertEquals(1, view["haptic_power_level"])
        assertEquals(31, (view["player_leds"] as Map<*, *>)["mask"])
        assertEquals(true, (view["player_leds"] as Map<*, *>)["instant"])
        assertEquals("feedback", ((view["triggers"] as Map<*, *>)["r2"] as Map<*, *>)["mode"])
        assertEquals("off", ((view["triggers"] as Map<*, *>)["l2"] as Map<*, *>)["mode"])

        ForceController.execute(state, "stop-all", 11)
        assertEquals(0, common[2].toInt())
        assertEquals(0, common[3].toInt())
        assertEquals(0x05, common[10].toInt() and 0xff)
        assertEquals(0x05, common[21].toInt() and 0xff)
        assertEquals(0, common[0].toInt() and 0x0f)
        assertEquals(0, common[38].toInt() and 0x04)
        // Preserved lightbar/audio/flag1 fields
        assertEquals(255, common[44].toInt() and 0xff)
        assertEquals(100, common[5].toInt() and 0xff)
        assertEquals(0x30, common[7].toInt() and 0x30)
        assertEquals(0x04, common[1].toInt() and 0x04)
    }

    @Test
    fun rumbleStopAndMicToggle() {
        val state = OutputState()
        ForceController.execute(state, "rumble 50 60 100", 1)
        val stop = ForceController.execute(state, "rumble stop", 2)
        assertEquals(true, stop["ok"])
        assertEquals(0, state.common[2].toInt())
        assertEquals(0, state.common[3].toInt())
        assertEquals(0, (stop["command"] as Map<*, *>)["duration_ms"])
        assertEquals(true, state.toggleMicMute())
        assertEquals(0x10, state.common[9].toInt() and 0x10)
        assertEquals(0x02, state.common[1].toInt() and 0x02)
        assertEquals(0, state.common[6].toInt())
        assertEquals(0x40, state.common[0].toInt() and 0x40)
        assertEquals(false, state.toggleMicMute())
        assertEquals(0, state.common[9].toInt() and 0x10)
        assertEquals(64, state.common[6].toInt())
    }

    @Test
    fun micCommandGrammarFlagsWireAndRejections() {
        val state = OutputState()
        val mute = ForceController.execute(state, "mic toggle", 10)
        assertEquals(true, mute["ok"])
        assertEquals("mic", (mute["interpretation"] as Map<*, *>)["kind"])
        val command = mute["command"] as Map<*, *>
        assertEquals("mic", command["name"])
        assertEquals("toggle", (command["args"] as Map<*, *>)["action"])
        val detail = (mute["interpretation"] as Map<*, *>)["detail"] as Map<*, *>
        assertEquals(true, detail["muted"])
        assertEquals(0, detail["mic_volume"])
        val flags = mute["valid_flags"] as Map<*, *>
        assertEquals(0x40, (flags["flag0"] as Int) and 0x40)
        assertEquals(0x02, (flags["flag1"] as Int) and 0x02)
        val usb = Hex.parse(mute["wire_hex"] as String)!!
        assertEquals(48, usb.size)
        assertEquals(0x02, usb[0].toInt() and 0xff)
        assertEquals(0x40, usb[1].toInt() and 0x40) // valid_flag0 mic-volume enable
        assertEquals(0x02, usb[2].toInt() and 0x02) // valid_flag1 power-save enable
        assertEquals(0, usb[7].toInt() and 0xff) // common[6] mic_volume
        assertEquals(0x10, usb[10].toInt() and 0x10) // common[9] power_save_control bit4
        val bt = Hex.parse(mute["wire_bt_hex"] as String)!!
        assertEquals(78, bt.size)
        assertEquals(0x31, bt[0].toInt() and 0xff)
        assertEquals(0x10, bt[12].toInt() and 0x10) // common[9] at bt offset 3+9
        assertTrue(Crc32.checkBtInputCrc(0x31, bt.copyOfRange(1, 78), Crc32.SEED_OUTPUT)!!.ok)
        val view = state.toView()
        val micView = view["mic"] as Map<*, *>
        assertEquals(true, micView["muted"])
        assertEquals(0, micView["mic_volume"])
        assertEquals(0x10, micView["power_save_control"])

        val unmute = ForceController.execute(state, "mic toggle", 20)
        assertEquals(false, ((unmute["interpretation"] as Map<*, *>)["detail"] as Map<*, *>)["muted"])
        assertEquals(64, state.common[6].toInt() and 0xff)
        assertEquals(0, state.common[9].toInt() and 0x10)
        assertEquals(0x40, state.common[0].toInt() and 0x40)
        assertEquals(0x02, state.common[1].toInt() and 0x02)
        assertEquals(64, (state.toView()["mic"] as Map<*, *>)["mic_volume"])

        // explicit mute/unmute are idempotent
        val explicitMute = ForceController.execute(state, "mic mute", 30)
        assertEquals(true, ((explicitMute["interpretation"] as Map<*, *>)["detail"] as Map<*, *>)["muted"])
        val again = ForceController.execute(state, "mic mute", 31)
        assertEquals(true, ((again["interpretation"] as Map<*, *>)["detail"] as Map<*, *>)["muted"])
        val explicitUnmute = ForceController.execute(state, "mic unmute", 32)
        assertEquals(false, ((explicitUnmute["interpretation"] as Map<*, *>)["detail"] as Map<*, *>)["muted"])
        assertEquals(64, state.common[6].toInt() and 0xff)

        // invalid mic forms rejected with structured errors
        val missing = ForceController.execute(state, "mic", 40)
        assertEquals(false, missing["ok"])
        assertEquals("E_SYNTAX", missing["code"])
        val badAction = ForceController.execute(state, "mic hold", 41)
        assertEquals(false, badAction["ok"])
        assertEquals("E_ARGUMENT", badAction["code"])
        val extra = ForceController.execute(state, "mic toggle extra", 42)
        assertEquals(false, extra["ok"])
        assertEquals("E_SYNTAX", extra["code"])
        val legacy = ForceController.execute(state, "mic:toggle", 43)
        assertEquals(false, legacy["ok"])
        assertEquals("E_UNKNOWN", legacy["code"])
    }

    @Test
    fun outputInterpreterAcceptsUsbBtAndDwFraming() {
        val state = OutputState()
        ForceController.execute(state, "rumble 200 120 250", 1)
        ForceController.execute(state, "lightbar 1 2 3", 2)
        ForceController.execute(state, "trigger r2 simple-weapon 1 4 6", 3)
        val usb = state.frameUsb()
        val parsed = OutputInterpreter.interpret(usb)!!
        assertEquals("usb", parsed["transport"])
        assertEquals(48, parsed["bytes"])
        assertNull(parsed["crc_ok"])
        val flags = parsed["valid_flags"] as Map<*, *>
        assertEquals(state.flag0(), flags["flag0"])
        assertEquals(state.flag1(), flags["flag1"])
        assertEquals(state.flag2(), flags["flag2"])
        assertEquals(200, (parsed["motors"] as Map<*, *>)["left"])
        assertEquals(120, (parsed["motors"] as Map<*, *>)["right"])
        assertEquals(1, (parsed["lightbar"] as Map<*, *>)["red"])
        assertEquals(2, (parsed["lightbar"] as Map<*, *>)["green"])
        assertEquals(3, (parsed["lightbar"] as Map<*, *>)["blue"])
        val r2 = (parsed["triggers"] as Map<*, *>)["r2"] as Map<*, *>
        assertEquals("simple-weapon", r2["mode"])
        assertEquals(1, r2["start"])
        assertEquals(4, r2["end"])
        assertEquals(6, r2["strength"])

        // 48..63 byte USB frames are accepted
        val padded = usb + ByteArray(15)
        assertEquals("usb", OutputInterpreter.interpret(padded)!!["transport"])

        val bt = state.frameBt(3)
        val parsedBt = OutputInterpreter.interpret(bt)!!
        assertEquals("bt", parsedBt["transport"])
        assertEquals("kernel-sdl", parsedBt["framing"])
        assertEquals(true, parsedBt["crc_ok"])
        assertEquals(0x30, parsedBt["bt_header"])

        // DS4Windows-style BT framing: [0x31, 0x02, common[0..46], reserved 25 B, CRC]
        val dw = ByteArray(78)
        dw[0] = 0x31
        dw[1] = 0x02
        state.common.copyInto(dw, 2)
        dw[2] = 0x10 // valid_flag0 0x10 must not be mistaken for the kernel header's 0x10 byte
        val dwCrc = Crc32.crc32Seeded(Crc32.SEED_OUTPUT, dw.copyOfRange(0, 74))
        Crc32.putU32le(dw, 74, dwCrc)
        val parsedDw = OutputInterpreter.interpret(dw)!!
        assertEquals("ds4windows", parsedDw["framing"])
        assertEquals(true, parsedDw["crc_ok"])
        assertEquals(0x10, (parsedDw["valid_flags"] as Map<*, *>)["flag0"])
        assertEquals(200, (parsedDw["motors"] as Map<*, *>)["left"])

        assertNull(OutputInterpreter.interpret(ByteArray(10)))
        assertNull(OutputInterpreter.interpret(ByteArray(48)))
    }

    @Test
    fun commandGrammarAcceptsValidLines() {
        val valid = listOf(
            "rumble 0 0 1",
            "rumble 255 255 65535 v1",
            "rumble 10 20 30 v2",
            "rumble stop",
            "trigger l2 off",
            "trigger r2 feedback 0 0",
            "trigger r2 feedback 1023 7",
            "trigger l2 weapon 0 9 1",
            "trigger l2 weapon 9 9 8",
            "trigger r2 vibration 1023 7 255",
            "trigger l2 simple-feedback 0 0",
            "trigger l2 simple-feedback 9 7",
            "trigger r2 simple-weapon 0 9 7",
            "lightbar 0 0 0",
            "lightbar 255 255 255",
            "player-leds 0",
            "player-leds 31 instant",
            "haptic-power 0",
            "haptic-power 7",
            "audio path headphones",
            "audio path speaker",
            "audio speaker-volume 0",
            "audio speaker-volume 255",
            "audio headphone-volume 0",
            "audio headphone-volume 127",
            "audio preamp 0",
            "audio preamp 7",
            "stop-all",
            "  lightbar 1 2 3  ",
        )
        for (line in valid) {
            val parsed = CommandParser.parse(line)
            assertTrue("expected ok for: $line", parsed is CommandParseResult.Ok)
        }
    }

    @Test
    fun commandGrammarRejectsInvalidLinesWithCodes() {
        val cases = listOf(
            "" to "E_EMPTY",
            "   " to "E_EMPTY",
            "RUMBLE 1 2 3" to "E_UNKNOWN",
            "foo 1 2" to "E_UNKNOWN",
            "rumble" to "E_SYNTAX",
            "rumble 0 0" to "E_SYNTAX",
            "rumble 0 0 10 v3" to "E_ARGUMENT",
            "rumble 0 0 10 v1 extra" to "E_SYNTAX",
            "rumble stop 1" to "E_SYNTAX",
            "rumble 256 0 10" to "E_RANGE",
            "rumble 0 256 10" to "E_RANGE",
            "rumble 0 0 0" to "E_RANGE",
            "rumble 0 0 65536" to "E_RANGE",
            "rumble -1 0 10" to "E_RANGE",
            "rumble abc 0 10" to "E_SYNTAX",
            "rumble 1.5 0 10" to "E_SYNTAX",
            "trigger l2" to "E_SYNTAX",
            "trigger l3 off" to "E_ARGUMENT",
            "trigger l2 bogus" to "E_UNKNOWN",
            "trigger l2 off 1" to "E_SYNTAX",
            "trigger l2 feedback 1024 0" to "E_RANGE",
            "trigger l2 feedback 0 8" to "E_RANGE",
            "trigger l2 feedback 0" to "E_SYNTAX",
            "trigger r2 weapon 0 9 9" to "E_RANGE",
            "trigger r2 weapon 0 9 0" to "E_RANGE",
            "trigger r2 weapon 10 9 1" to "E_RANGE",
            "trigger r2 vibration 0 8 0" to "E_RANGE",
            "trigger r2 vibration 0 0 256" to "E_RANGE",
            "trigger l2 simple-feedback 10 0" to "E_RANGE",
            "trigger l2 simple-weapon 0 10 0" to "E_RANGE",
            "lightbar 1 2" to "E_SYNTAX",
            "lightbar 256 0 0" to "E_RANGE",
            "player-leds 32" to "E_RANGE",
            "player-leds 4 now" to "E_ARGUMENT",
            "player-leds" to "E_SYNTAX",
            "haptic-power 8" to "E_RANGE",
            "haptic-power" to "E_SYNTAX",
            "audio" to "E_SYNTAX",
            "audio path tv" to "E_ARGUMENT",
            "audio path" to "E_SYNTAX",
            "audio speaker-volume 256" to "E_RANGE",
            "audio headphone-volume 128" to "E_RANGE",
            "audio preamp 8" to "E_RANGE",
            "audio bogus 1" to "E_UNKNOWN",
            "stop-all x" to "E_SYNTAX",
        )
        for ((line, code) in cases) {
            val parsed = CommandParser.parse(line)
            assertTrue("expected error for: $line", parsed is CommandParseResult.Err)
            assertEquals("line: $line", code, (parsed as CommandParseResult.Err).code)
            val result = ForceController.execute(OutputState(), line, 0)
            assertEquals(false, result["ok"])
            assertEquals(code, result["code"])
        }
    }
}
