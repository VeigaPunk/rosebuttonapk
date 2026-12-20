package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader

object Fixtures {
    fun read(name: String): String {
        val stream = Fixtures::class.java.classLoader.getResourceAsStream(name)
            ?: error("fixture $name not found on test classpath")
        return BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
    }

    fun lines(name: String): List<ByteArray> =
        read(name).split('\n').map { it.trim() }.filter { it.isNotEmpty() }.map { Hex.parse(it) ?: error("bad hex in $name") }

    fun calibration(): ImuCalibration {
        val bytes = Hex.parse(read("calibration.hex").trim())!!
        return InputDecoder.parseCalibration(bytes) ?: error("calibration.hex did not parse")
    }

    fun samples(name: String, calibration: ImuCalibration? = calibration()): List<MotionSample> =
        lines(name).mapIndexed { index, wire ->
            val input = InputDecoder.decodeWire(wire, InputDecoder.PID_DUALSENSE, calibration)!!
            val cal = input.calibrated(calibration)
            MotionSample(input.sensorTimestamp, cal.gyroKernelDps, cal.accelG, index * 4.0)
        }
}

class FixturesTest {
    @Test
    fun calibrationFeatureParsesWithAndWithoutReportId() {
        val raw = Hex.parse(Fixtures.read("calibration.hex").trim())!!
        assertEquals(41, raw.size)
        assertEquals(0x05, raw[0].toInt() and 0xff)
        val withId = InputDecoder.parseCalibration(raw)!!
        assertEquals(0, withId.gyroPitchBias)
        assertEquals(-3, withId.gyroYawBias)
        assertEquals(0, withId.gyroRollBias)
        assertEquals(8843, withId.gyroPitchPlus)
        assertEquals(-8847, withId.gyroPitchMinus)
        assertEquals(8843, withId.gyroYawPlus)
        assertEquals(-8857, withId.gyroYawMinus)
        assertEquals(8846, withId.gyroRollPlus)
        assertEquals(-8845, withId.gyroRollMinus)
        assertEquals(540, withId.gyroSpeedPlus)
        assertEquals(540, withId.gyroSpeedMinus)
        assertEquals(8202, withId.accXPlus)
        assertEquals(-8210, withId.accXMinus)
        assertEquals(8138, withId.accYPlus)
        assertEquals(-8273, withId.accYMinus)
        assertEquals(8178, withId.accZPlus)
        assertEquals(-8229, withId.accZMinus)
        val withoutId = InputDecoder.parseCalibration(raw.copyOfRange(1, 41))!!
        assertEquals(withId, withoutId)
        assertNull(InputDecoder.parseCalibration(ByteArray(39)))
        assertNull(InputDecoder.parseCalibration(ByteArray(42)))
        val wrongId = raw.copyOf()
        wrongId[0] = 0x06
        assertNull(InputDecoder.parseCalibration(wrongId))
        // 40-byte no-id payload whose first byte happens to be 0x05 must be read from base 0.
        val noIdStartsWith05 = ByteArray(40)
        noIdStartsWith05[0] = 0x05
        noIdStartsWith05[1] = 0x00
        val parsedNoId = InputDecoder.parseCalibration(noIdStartsWith05)!!
        assertEquals(5, parsedNoId.gyroPitchBias)
    }

    @Test
    fun calibrationFeatureCrcValidation() {
        val raw = Hex.parse(Fixtures.read("calibration.hex").trim())!!
        assertEquals(41, raw.size)
        // Committed fixture has an all-zero tail (USB padding) and stays accepted with/without id.
        assertEquals(0, raw.copyOfRange(37, 41).sumOf { it.toInt() })
        val expected = InputDecoder.parseCalibration(raw)!!
        assertNotNull(InputDecoder.parseCalibration(raw.copyOfRange(1, 41)))

        // 37-byte [0x05 + 36 bytes] + valid CRC at 37..40 is accepted.
        val body = raw.copyOfRange(0, 37)
        val withCrc = ByteArray(41)
        body.copyInto(withCrc, 0)
        Crc32.putU32le(withCrc, 37, Crc32.crc32Seeded(Crc32.SEED_FEATURE, body))
        assertEquals(expected, InputDecoder.parseCalibration(withCrc))
        // Corrupt payload byte or CRC byte -> null.
        val badPayload = withCrc.copyOf()
        badPayload[5] = (badPayload[5].toInt() xor 0x01).toByte()
        assertNull(InputDecoder.parseCalibration(badPayload))
        val badCrc = withCrc.copyOf()
        badCrc[40] = (badCrc[40].toInt() xor 0x01).toByte()
        assertNull(InputDecoder.parseCalibration(badCrc))

        // 40-byte payload without id: 36 bytes + CRC over [seed 0x05 + 36 bytes].
        val noIdPayload = ByteArray(40)
        raw.copyOfRange(1, 37).copyInto(noIdPayload, 0)
        Crc32.putU32le(
            noIdPayload,
            36,
            Crc32.crc32Seeded(Crc32.SEED_FEATURE, byteArrayOf(0x05), raw.copyOfRange(1, 37)),
        )
        assertEquals(expected, InputDecoder.parseCalibration(noIdPayload))
        val badNoIdPayload = noIdPayload.copyOf()
        badNoIdPayload[0] = (badNoIdPayload[0].toInt() xor 0x01).toByte()
        assertNull(InputDecoder.parseCalibration(badNoIdPayload))
        val badNoIdCrc = noIdPayload.copyOf()
        badNoIdCrc[39] = (badNoIdCrc[39].toInt() xor 0x80).toByte()
        assertNull(InputDecoder.parseCalibration(badNoIdCrc))
    }

    @Test
    fun calibrationDoesNotOverflowIntMultiplication() {
        val cal = ImuCalibration(
            gyroPitchBias = -32768, gyroYawBias = 0, gyroRollBias = 0,
            gyroPitchPlus = 32767, gyroPitchMinus = -32768,
            gyroYawPlus = 0, gyroYawMinus = 0,
            gyroRollPlus = 0, gyroRollMinus = 0,
            gyroSpeedPlus = 32767, gyroSpeedMinus = 32767,
            accXPlus = 0, accXMinus = 0, accYPlus = 0, accYMinus = 0, accZPlus = 0, accZMinus = 0,
        )
        val out = InputDecoder.calibrateImu(intArrayOf(32767, 0, 0), intArrayOf(0, 0, 0), cal)
        assertEquals(32767.0 * 65534.0 / 65535.0, out.gyroKernelDps[0], 1e-9)
        assertEquals(65535.0 * 65534.0 / 65535.0, out.gyroSdlDps[0]!!, 1e-9)
    }

    @Test
    fun calibrationMathKernelSdlAndAccel() {
        val cal = ImuCalibration(
            gyroPitchBias = 10, gyroYawBias = 0, gyroRollBias = 0,
            gyroPitchPlus = 110, gyroPitchMinus = -90,
            gyroYawPlus = 100, gyroYawMinus = -100,
            gyroRollPlus = 50, gyroRollMinus = 50,
            gyroSpeedPlus = 100, gyroSpeedMinus = 100,
            accXPlus = 8192, accXMinus = -8192,
            accYPlus = 1000, accYMinus = 0,
            accZPlus = 0, accZMinus = 0,
        )
        val out = InputDecoder.calibrateImu(intArrayOf(20, 30, 40), intArrayOf(0, 500, 1000), cal)
        // pitch: denom = |110-10| + |-90-10| = 200, speed2x = 200 -> raw * 1 = 20
        assertEquals(20.0, out.gyroKernelDps[0], 1e-12)
        // sdl: (20 - 10) * 200 / (110 - (-90)) = 10
        assertEquals(10.0, out.gyroSdlDps[0]!!, 1e-12)
        // roll: denom = |50-0| + |50-0| = 100, speed2x=200 -> 40 * 200 / 100 = 80
        assertEquals(80.0, out.gyroKernelDps[2], 1e-12)
        // sdl roll denom = 50-50 = 0 -> null
        assertNull(out.gyroSdlDps[2])
        // accel X: range 16384, bias = 8192 - 8192 = 0 -> 0
        assertEquals(0.0, out.accelG[0], 1e-12)
        // accel Y: range 1000, bias = 1000 - 500 = 500 -> ((500-500)*2)/1000 = 0
        assertEquals(0.0, out.accelG[1], 1e-12)
        // accel Z: degenerate range -> raw * 4/32767
        assertEquals(1000.0 * 4.0 / 32767.0, out.accelG[2], 1e-12)
        // degenerate gyro fallback
        val zero = InputDecoder.calibrateImu(intArrayOf(1000, 0, 0), intArrayOf(0, 0, 0), ImuCalibration.ZERO)
        assertEquals(1000.0 * 2048.0 / 32767.0, zero.gyroKernelDps[0], 1e-12)
        assertNull(zero.gyroSdlDps[0])
    }

    @Test
    fun restFixtureDecodesAndPhysicsMatchesGoldens() {
        val cal = Fixtures.calibration()
        val wires = Fixtures.lines("rest.hex")
        assertEquals(50, wires.size)
        assertTrue(wires.all { it.size == 64 })
        val first = InputDecoder.decodeWire(wires[0], InputDecoder.PID_DUALSENSE, cal)!!
        assertEquals("dualsense-usb-0x01", first.decoder)
        assertEquals("dualsense", first.model)
        assertEquals("usb", first.transport)
        assertEquals(0xf7, first.seq)
        assertEquals("usb", first.transport)
        assertEquals(0.0, first.lx, 1e-12)
        assertEquals(0.0, first.ly, 1e-12)
        assertEquals(-0.015625, first.rx, 1e-12)
        assertEquals(-0.0234375, first.ry, 1e-12)
        assertTrue(first.buttons.isEmpty())
        assertFalse(first.touchpadClick)
        assertTrue(first.touch.isEmpty())
        assertEquals(100, first.batteryPercent)
        assertEquals("full", first.batteryStatus)
        assertEquals(0x29, first.fields["status0"])
        assertEquals(0x08, first.fields["status1"])
        assertEquals("flat face up", Physics.tiltWords(
            Physics.pitchRollDeg(first.calibrated(cal).accelG).pitchDeg,
            Physics.pitchRollDeg(first.calibrated(cal).accelG).rollDeg,
            first.calibrated(cal).accelG[1],
        ))
        assertEquals(true, first.fields["calibration_applied"])
        val uncalibrated = InputDecoder.decodeWire(wires[0], InputDecoder.PID_DUALSENSE, null)!!
        assertEquals(false, uncalibrated.fields["calibration_applied"])
        val json = first.toJson()
        assertEquals("dualsense-usb-0x01", json["decoder"])
        assertTrue(json.containsKey("controls"))
        assertFalse(json.containsKey("simple"))
        assertFalse(json.containsKey("audio_variant"))
        @Suppress("UNCHECKED_CAST")
        val controls = json["controls"] as Map<String, Any>
        assertEquals(0, (controls["face.bottom"] as Number).toInt())
        assertEquals(0.0, (controls["axis.lx"] as Number).toDouble(), 1e-12)
        assertEquals(0.0, (controls["trigger.l2.value"] as Number).toDouble(), 1e-12)

        val samples = Fixtures.samples("rest.hex", cal)
        val stats = Physics.windowStats(samples)
        assertEquals(50, stats.count)
        assertEquals(249.66499034458863, stats.rateHz, 1e-6)
        assertEquals(0.15629169022046346, stats.gyroMeanDps[0], 1e-9)
        assertEquals(-0.32216949152542357, stats.gyroMeanDps[1], 1e-9)
        assertEquals(0.19291164999152108, stats.gyroMeanDps[2], 1e-9)
        assertEquals(0.9975093035694937, stats.accelMagnitudeG, 1e-9)
        assertEquals(0.000002639449379948644, stats.accelVarianceG2, 1e-12)
        assertTrue(stats.still)
        val pose = Physics.pitchRollDeg(stats.accelMeanG)
        assertEquals(-9.85400256278401, pose.pitchDeg, 1e-9)
        assertEquals(-0.2726688296851035, pose.rollDeg, 1e-9)
        val upY = stats.accelMeanG[1] / stats.accelMagnitudeG
        assertEquals("flat face up", Physics.tiltWords(pose.pitchDeg, pose.rollDeg, upY))
        val view = Physics.view(samples, 200)
        assertEquals("flat face up", view["tilt"])
        @Suppress("UNCHECKED_CAST")
        val derived = view["derived_axes"] as Map<String, Any>
        assertEquals(stats.accelMeanG[1], (derived["vertical_g"] as Number).toDouble(), 1e-12)
        assertEquals(stats.gyroMeanDps[0], (derived["pitch_rate_dps"] as Number).toDouble(), 1e-12)
        assertEquals(stats.accelVarianceG2, (derived["motion_energy_g2"] as Number).toDouble(), 1e-12)
        assertEquals(stats.gyroMagnitudeDps * stats.gyroMagnitudeDps, (derived["angular_energy_dps2"] as Number).toDouble(), 1e-12)
    }

    @Test
    fun physicsWindowKeepsTwoHundredMilliseconds() {
        val window = PhysicsWindow(200)
        for (s in Fixtures.samples("rest.hex")) window.add(s)
        assertEquals(50, window.count())
        val view = window.view()!!
        assertEquals(200, view["window_ms"])
        assertEquals(50, view["count"])
    }

    @Test
    fun usbFeaturePaddingIsNotMistakenForBtCrc() {
        // A BT-style 41-byte feature report with nonzero CRC tail is validated by
        // InputDecoder.parseCalibration; USB padding is zeroed by DualSenseUsb before parsing.
        val raw = Hex.parse(Fixtures.read("calibration.hex").trim())!!
        val padded = raw.copyOf()
        for (i in 37..40) padded[i] = 0x5A.toByte()
        assertNull(InputDecoder.parseCalibration(padded))
        for (i in 37..40) padded[i] = 0
        assertNotNull(InputDecoder.parseCalibration(padded))
        val body = ByteArray(37)
        body[0] = 0x05
        val bt = body.copyOf(41)
        Crc32.putU32le(bt, 37, Crc32.crc32Seeded(Crc32.SEED_FEATURE, body))
        assertNotNull(InputDecoder.parseCalibration(bt))
        bt[37] = (bt[37].toInt() xor 0x01).toByte()
        assertNull(InputDecoder.parseCalibration(bt))
    }

    @Test
    fun physicsWindowIgnoresOutOfOrderSamples() {
        val window = PhysicsWindow(200)
        for (i in 0 until 600) {
            val ticks = 12_000L * (i + 1)
            window.add(
                MotionSample(
                    sensorTicks = ticks,
                    gyroDps = doubleArrayOf(0.0, 0.0, 0.0),
                    accelG = doubleArrayOf(0.0, 1.0, 0.0),
                    timeMs = i * 4.0,
                ),
            )
        }
        val beforeCount = window.count()
        val newest = window.snapshot().last().sensorTicks
        assertEquals(7_200_000L, newest)
        assertTrue(beforeCount > 1)

        window.add(
            MotionSample(
                sensorTicks = 1000L,
                gyroDps = doubleArrayOf(0.0, 90.0, 0.0),
                accelG = doubleArrayOf(0.0, 1.0, 0.0),
                timeMs = 9999.0,
            ),
        )
        assertEquals(beforeCount, window.count())
        assertEquals(newest, window.snapshot().last().sensorTicks)
        assertFalse(window.snapshot().any { it.sensorTicks == 1000L })
    }

    @Test
    fun pitchRoll30And45Fixture() {
        val cal = Fixtures.calibration()
        val samples = Fixtures.samples("pitch-roll-30-45.hex", cal)
        val stats = Physics.windowStats(samples)
        val pose = Physics.pitchRollDeg(stats.accelMeanG)
        assertEquals(30.001842768639488, pose.pitchDeg, 1e-6)
        assertEquals(44.998254401502166, pose.rollDeg, 1e-6)
        val upY = stats.accelMeanG[1] / stats.accelMagnitudeG
        assertEquals("tilted right 45 deg", Physics.tiltWords(pose.pitchDeg, pose.rollDeg, upY))
    }

    @Test
    fun touchTwoFixture() {
        val cal = Fixtures.calibration()
        val wires = Fixtures.lines("touch-two.hex")
        val last = InputDecoder.decodeWire(wires.last(), InputDecoder.PID_DUALSENSE, cal)!!
        assertEquals(2, last.touch.size)
        val t0 = last.touch[0]
        assertEquals(0, t0.slot)
        assertTrue(t0.active)
        assertEquals(3, t0.id)
        assertEquals(100, t0.x)
        assertEquals(200, t0.y)
        assertEquals(100.0 / 1920.0, t0.nx, 1e-12)
        assertEquals(200.0 / 1080.0, t0.ny, 1e-12)
        val t1 = last.touch[1]
        assertEquals(1, t1.slot)
        assertEquals(7, t1.id)
        assertEquals(1800, t1.x)
        assertEquals(1000, t1.y)
        assertEquals(1800.0 / 1920.0, t1.nx, 1e-12)
        assertEquals(1000.0 / 1080.0, t1.ny, 1e-12)
        assertEquals(1, (last.controls["touch.0.active"] as Number).toInt())
        assertEquals(3, (last.controls["touch.0.id"] as Number).toInt())
        assertEquals(1, (last.controls["touch.1.active"] as Number).toInt())
        assertEquals(1800, (last.controls["touch.1.x"] as Number).toInt())
        assertEquals(true, last.fields["touch0.active"])
        assertEquals(7, last.fields["touch1.id"])
        assertEquals("0364800c", last.fields["touch0"])
        assertEquals("0708873e", last.fields["touch1"])
        assertEquals("0708873e", Hex.encode(InputDecoder.encodeTouchPoint(TouchPoint(true, 7, 1800, 1000))))
    }

    @Test
    fun otherPoseFixturesClassifyAsExpected() {
        val cal = Fixtures.calibration()
        val cases = mapOf(
            "upside-down.hex" to "upside down",
            "nose-up-135.hex" to "upside down",
            "nose-up-120.hex" to "nose up 120 deg",
            "roll-right-120.hex" to "on its side 120 deg",
            "roll-left-120.hex" to "on its side 120 deg",
            "roll-right-45.hex" to "tilted right 45 deg",
            "roll-left-45.hex" to "tilted left 45 deg",
            "tilt-60-60.hex" to "on its side 60 deg",
            "flat-14-5.hex" to "flat face up",
            "nose-up-16.hex" to "nose up 16 deg",
            "nose-down-60.hex" to "nose down 60 deg",
        )
        for ((name, expected) in cases) {
            val stats = Physics.windowStats(Fixtures.samples(name, cal))
            val pose = Physics.pitchRollDeg(stats.accelMeanG)
            val upY = if (stats.accelMagnitudeG == 0.0) 0.0 else stats.accelMeanG[1] / stats.accelMagnitudeG
            assertEquals(name, expected, Physics.tiltWords(pose.pitchDeg, pose.rollDeg, upY))
        }
    }

    @Test
    fun simpleButtonAndStickFixturesDecode() {
        val cal = Fixtures.calibration()
        val cross = InputDecoder.decodeWire(Fixtures.lines("cross-pressed.hex").first(), InputDecoder.PID_DUALSENSE, cal)!!
        assertTrue(cross.buttons.contains("cross"))
        assertEquals(1, (cross.controls["face.bottom"] as Number).toInt())
        val dpad = InputDecoder.decodeWire(Fixtures.lines("dpad-up-right.hex").first(), InputDecoder.PID_DUALSENSE, cal)!!
        assertTrue(dpad.dpad.up && dpad.dpad.right)
        assertTrue(dpad.buttons.containsAll(listOf("dpad-up", "dpad-right")))
        assertEquals(1, dpad.fields["buttons0.hat"])
        val stick = InputDecoder.decodeWire(Fixtures.lines("left-stick-up.hex").first(), InputDecoder.PID_DUALSENSE, cal)!!
        assertEquals(1.0, stick.lyUp, 1e-12)
        assertEquals(0.0, stick.lx, 1e-12)
        val r2 = InputDecoder.decodeWire(Fixtures.lines("r2-half.hex").first(), InputDecoder.PID_DUALSENSE, cal)!!
        assertEquals(128.0 / 255.0, r2.r2, 1e-12)
        assertEquals(0.0, r2.l2, 1e-12)
        val stickUpRight = InputDecoder.decodeWire(Fixtures.lines("stick-up-right.hex").first(), InputDecoder.PID_DUALSENSE, cal)!!
        assertEquals(1.0, stickUpRight.lx, 1e-12)
        assertEquals(1.0, stickUpRight.lyUp, 1e-12)
    }

    @Test
    fun btFullFrameDecodesWithCrc() {
        val cal = Fixtures.calibration()
        val usb = Fixtures.lines("rest.hex").first()
        val payload = usb.copyOfRange(1, 64)
        val data = ByteArray(77)
        data[0] = 0x10
        payload.copyInto(data, 1)
        for (i in 0 until 9) data[64 + i] = (i + 1).toByte()
        val crc = Crc32.crc32Seeded(Crc32.SEED_INPUT, byteArrayOf(0x31), data.copyOfRange(0, 73))
        Crc32.putU32le(data, 73, crc)
        val wire = ByteArray(78)
        wire[0] = 0x31
        data.copyInto(wire, 1)
        val decoded = InputDecoder.decodeWire(wire, InputDecoder.PID_DUALSENSE, cal)!!
        assertEquals("dualsense-bt-0x31", decoded.decoder)
        assertEquals("bt", decoded.transport)
        assertEquals(true, decoded.crcOk)
        assertEquals(0xf7, decoded.seq)
        assertEquals(decoded.fields["left_stick_x"], 128)
        assertEquals(100, decoded.batteryPercent)
        assertEquals("010203040506070809", decoded.fields["bt_extra_9"])
        val usbDecoded = InputDecoder.decodeWire(usb, InputDecoder.PID_DUALSENSE, cal)!!
        assertEquals(usbDecoded.sensorTimestamp, decoded.sensorTimestamp)
        assertEquals(usbDecoded.lx, decoded.lx, 1e-12)
        assertEquals(usbDecoded.accelRaw.toList(), decoded.accelRaw.toList())

        val corrupt = wire.copyOf()
        corrupt[20] = (corrupt[20].toInt() xor 0x01).toByte()
        val bad = InputDecoder.decodeWire(corrupt, InputDecoder.PID_DUALSENSE, cal)!!
        assertEquals(false, bad.crcOk)
    }

    @Test
    fun btSimpleFrameDecodes() {
        val wire = Hex.parse("017d7e8382280001ff00")!!
        assertEquals(10, wire.size)
        val decoded = InputDecoder.decodeWire(wire, InputDecoder.PID_DUALSENSE, null)!!
        assertEquals("dualsense-bt-simple-0x01", decoded.decoder)
        assertEquals("bt", decoded.transport)
        assertEquals((125 - 128) / 128.0, decoded.lx, 1e-12)
        assertEquals((126 - 128) / 128.0, decoded.ly, 1e-12)
        assertEquals((131 - 128) / 127.0, decoded.rx, 1e-12)
        assertEquals((130 - 128) / 127.0, decoded.ry, 1e-12)
        assertTrue(decoded.buttons.contains("cross"))
        assertTrue(decoded.buttons.contains("ps"))
        assertEquals(1.0, decoded.l2, 1e-12)
        assertEquals(0.0, decoded.r2, 1e-12)
        assertTrue(decoded.touch.isEmpty())
        assertEquals("dualsense", decoded.model)
        assertFalse(decoded.controls.containsKey("mute"))
        assertEquals(false, decoded.fields["buttons2.edge_bits_reported_by_kernel"])
        assertFalse(decoded.fields.containsKey("calibration_applied"))
        val simpleJson = decoded.toJson()
        assertEquals(true, simpleJson["simple"])
        assertFalse(simpleJson.containsKey("audio_variant"))
        val edge = InputDecoder.decodeWire(wire, InputDecoder.PID_DUALSENSE_EDGE, null)!!
        assertEquals("dualsense-edge", edge.model)
        assertEquals(true, edge.fields["buttons2.edge_bits_reported_by_kernel"])
        assertFalse(edge.controls.containsKey("mute"))
        assertNull(InputDecoder.decodeWire(Hex.parse("02" + "00".repeat(47))!!, InputDecoder.PID_DUALSENSE, null))
        // simple report high buttons2 bits are unknown: never surface phantom Edge buttons or mute
        val highBits = wire.copyOf()
        highBits[7] = 0xF1.toByte()
        val highDecoded = InputDecoder.decodeWire(highBits, InputDecoder.PID_DUALSENSE_EDGE, null)!!
        assertFalse(highDecoded.buttons.any { it in listOf("fn1", "fn2", "paddle-left", "paddle-right", "mute") })
        assertFalse(highDecoded.controls.containsKey("mute"))
        assertEquals(true, highDecoded.fields["buttons2.edge_bits_reported_by_kernel"])
    }

    @Test
    fun btAudioVariantDoesNotDecodeState() {
        val usb = Fixtures.lines("rest.hex").first()
        val data = ByteArray(77)
        data[0] = 0x02 // header bit1 set -> audio variant
        usb.copyOfRange(1, 64).copyInto(data, 1)
        val crc = Crc32.crc32Seeded(Crc32.SEED_INPUT, byteArrayOf(0x31), data.copyOfRange(0, 73))
        Crc32.putU32le(data, 73, crc)
        val wire = ByteArray(78)
        wire[0] = 0x31
        data.copyInto(wire, 1)
        val decoded = InputDecoder.decodeWire(wire, InputDecoder.PID_DUALSENSE, null)!!
        assertTrue(decoded.audioVariant)
        assertTrue(decoded.controls.isEmpty())
        assertNotNull(decoded.fields["audio_frame"])
        assertEquals(true, decoded.crcOk)
        val audioJson = decoded.toJson()
        assertEquals(true, audioJson["audio_variant"])
        assertFalse(audioJson.containsKey("simple"))
    }

    @Test
    fun normalizationAndBattery() {
        assertEquals(-1.0, InputDecoder.normalizeStick(0), 1e-12)
        assertEquals(0.0, InputDecoder.normalizeStick(128), 1e-12)
        assertEquals(1.0, InputDecoder.normalizeStick(255), 1e-12)
        assertEquals((127 - 128) / 128.0, InputDecoder.normalizeStick(127), 1e-12)
        assertEquals((129 - 128) / 127.0, InputDecoder.normalizeStick(129), 1e-12)
        assertEquals(0.5, InputDecoder.normalizeTrigger(127) + 1.0 / 510.0, 1e-12)
        assertEquals(1.0, InputDecoder.normalizeTrigger(255), 1e-12)
        assertEquals(100 to "full", InputDecoder.batteryKernel(0x29))
        assertEquals(55 to "discharging", InputDecoder.batteryKernel(0x05))
        assertEquals(45 to "charging", InputDecoder.batteryKernel(0x14))
        assertEquals(100 to "full", InputDecoder.batteryKernel(0x2f))
        assertEquals(0 to "not-charging", InputDecoder.batteryKernel(0xa5))
        assertEquals(0 to "not-charging", InputDecoder.batteryKernel(0xb5))
        assertEquals(0 to "unknown", InputDecoder.batteryKernel(0xf0))
        val ds4 = InputDecoder.batteryDs4Windows(0x29, 0x08)
        assertEquals(100.0, (ds4["percent"] as Number).toDouble(), 1e-12)
        assertEquals(true, ds4["full"])
        assertEquals(true, ds4["charging"])
    }

    @Test
    fun physicsPitchRollAndTiltBoundaries() {
        assertEquals(PitchRoll(-180.0, 180.0), Physics.pitchRollDeg(doubleArrayOf(0.0, -1.0, 0.0)))
        val tie = Physics.pitchRollDeg(doubleArrayOf(1.0, -1.0, -1.0))
        assertTrue(Physics.tiltWords(tie.pitchDeg, tie.rollDeg, -1.0 / Math.sqrt(3.0)).startsWith("on its side"))
        assertEquals("flat face up", Physics.tiltWords(15.0, 0.0, 0.9))
        assertEquals("nose up 16 deg", Physics.tiltWords(16.0, 0.0, 0.9))
        assertEquals("upside down", Physics.tiltWords(134.4, 0.0, -0.7))
        assertEquals("nose up 134 deg", Physics.tiltWords(134.4, 0.0, -0.6999999))
        assertEquals("on its side 60 deg", Physics.tiltWords(60.0, 60.0, 0.38))
        assertEquals("on its side 90 deg", Physics.tiltWords(0.0, 90.0, 0.0))
        assertEquals("on its side 90 deg", Physics.tiltWords(0.0, -90.0, 0.0))
        assertEquals("tilted right 45 deg", Physics.tiltWords(45.0 - 1e-7, 45.0 + 1e-7, 0.7))
        assertEquals("tilted left 45 deg", Physics.tiltWords(0.0, -45.0, 0.7))
        val back = Physics.pitchRollDeg(doubleArrayOf(0.0, Math.cos(Math.toRadians(120.0)), -Math.sin(Math.toRadians(120.0))))
        assertEquals(120.0, back.pitchDeg, 1e-9)
        assertEquals(0.0, back.rollDeg, 1e-9)
    }
}
