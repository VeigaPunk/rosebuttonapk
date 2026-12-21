package dev.rosebutton.apk.bridge

/** Hex helpers shared by the bridge core. */
object Hex {
    fun encode(bytes: ByteArray): String {
        val out = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xff
            out.append("0123456789abcdef"[v ushr 4])
            out.append("0123456789abcdef"[v and 0x0f])
        }
        return out.toString()
    }

    fun parse(text: String): ByteArray? {
        val cleaned = StringBuilder()
        for (ch in text) {
            if (ch.isWhitespace()) continue
            if (ch == ':' || ch == ',' || ch == '-') continue
            if (!isHex(ch)) return null
            cleaned.append(ch)
        }
        if (cleaned.length % 2 != 0) return null
        val out = ByteArray(cleaned.length / 2)
        for (i in out.indices) {
            out[i] = ((hexValue(cleaned[i * 2]) shl 4) or hexValue(cleaned[i * 2 + 1])).toByte()
        }
        return out
    }

    fun isHex(ch: Char): Boolean = ch in '0'..'9' || ch in 'a'..'f' || ch in 'A'..'F'

    private fun hexValue(ch: Char): Int = when (ch) {
        in '0'..'9' -> ch - '0'
        in 'a'..'f' -> ch - 'a' + 10
        in 'A'..'F' -> ch - 'A' + 10
        else -> 0
    }
}

data class ImuCalibration(
    val gyroPitchBias: Int,
    val gyroYawBias: Int,
    val gyroRollBias: Int,
    val gyroPitchPlus: Int,
    val gyroPitchMinus: Int,
    val gyroYawPlus: Int,
    val gyroYawMinus: Int,
    val gyroRollPlus: Int,
    val gyroRollMinus: Int,
    val gyroSpeedPlus: Int,
    val gyroSpeedMinus: Int,
    val accXPlus: Int,
    val accXMinus: Int,
    val accYPlus: Int,
    val accYMinus: Int,
    val accZPlus: Int,
    val accZMinus: Int,
) {
    companion object {
        /** All-zero calibration: kernel/SDL degenerate branches reduce to the documented fallbacks. */
        val ZERO = ImuCalibration(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
    }
}

data class CalibratedImu(
    val gyroKernelDps: DoubleArray,
    val gyroSdlDps: Array<Double?>,
    val accelG: DoubleArray,
)

data class TouchPoint(
    val active: Boolean,
    val id: Int,
    val x: Int,
    val y: Int,
)

data class DpadState(
    val up: Boolean,
    val down: Boolean,
    val left: Boolean,
    val right: Boolean,
)

data class DecodedInput(
    val decoder: String,
    val model: String,
    val transport: String,
    val seq: Int,
    val timestampTicks: Long,
    val timestampUs: Double,
    val lx: Double,
    val ly: Double,
    val rx: Double,
    val ry: Double,
    val l2: Double,
    val r2: Double,
    val dpad: DpadState,
    val buttons: List<String>,
    val touch: List<TouchPointView>,
    val touchpadClick: Boolean,
    val batteryPercent: Int,
    val batteryStatus: String,
    val headphone: Boolean,
    val mic: Boolean,
    val muted: Boolean,
    val gyroRaw: IntArray,
    val accelRaw: IntArray,
    val sensorTimestamp: Long,
    val fields: LinkedHashMap<String, Any?>,
    val controls: LinkedHashMap<String, Any>,
    val crcOk: Boolean?,
    val audioVariant: Boolean,
    val touchSlots: List<TouchPoint>,
) {
    val lyUp: Double get() = -ly
    val ryUp: Double get() = -ry

    fun calibrated(calibration: ImuCalibration?): CalibratedImu =
        InputDecoder.calibrateImu(gyroRaw, accelRaw, calibration ?: ImuCalibration.ZERO)

    fun toJson(): LinkedHashMap<String, Any?> {
        val sticks = Json.obj(
            "lx" to lx, "ly" to ly, "rx" to rx, "ry" to ry,
            "ly_up" to lyUp, "ry_up" to ryUp,
        )
        val triggers = Json.obj("l2" to l2, "r2" to r2)
        val dpadMap = Json.obj(
            "up" to dpad.up, "down" to dpad.down, "left" to dpad.left, "right" to dpad.right,
        )
        val touchList = touch.map {
            Json.obj(
                "slot" to it.slot, "active" to it.active, "id" to it.id,
                "x" to it.x, "y" to it.y, "nx" to it.nx, "ny" to it.ny,
            )
        }
        val statusMap = Json.obj(
            "battery_percent" to batteryPercent,
            "battery_status" to batteryStatus,
            "headphone" to headphone,
            "mic" to mic,
            "muted" to muted,
        )
        val rawMap = Json.obj(
            "gyro" to gyroRaw.toList(),
            "accel" to accelRaw.toList(),
            "sensor_timestamp" to sensorTimestamp,
        )
        val out = Json.obj(
            "decoder" to decoder,
            "model" to model,
            "transport" to transport,
        )
        if (audioVariant) out["audio_variant"] = true
        out["seq"] = seq
        out["timestamp_ticks"] = timestampTicks
        out["timestamp_us"] = timestampUs
        out["sticks"] = sticks
        out["triggers"] = triggers
        out["dpad"] = dpadMap
        out["buttons"] = buttons
        out["touch"] = touchList
        out["touchpad_click"] = touchpadClick
        out["status"] = statusMap
        out["raw"] = rawMap
        out["fields"] = fields
        out["controls"] = controls
        if (decoder == "dualsense-bt-simple-0x01") out["simple"] = true
        return out
    }
}

data class TouchPointView(
    val slot: Int,
    val active: Boolean,
    val id: Int,
    val x: Int,
    val y: Int,
    val nx: Double,
    val ny: Double,
)

object InputDecoder {
    const val SONY_VENDOR_ID = 0x054C
    const val PID_DUALSENSE = 0x0CE6
    const val PID_DUALSENSE_EDGE = 0x0DF2

    private const val GYRO_FALLBACK_DPS = 2048.0 / 32767.0
    private const val ACC_FALLBACK_G = 4.0 / 32767.0

    private val HAT_NAMES = arrayOf("N", "NE", "E", "SE", "S", "SW", "W", "NW")
    private val CHARGING_STATES = mapOf(
        0x0 to "discharging",
        0x1 to "charging",
        0x2 to "full",
        0xA to "voltage-or-temperature-out-of-range",
        0xB to "temperature-error",
        0xF to "charging-error",
    )
    private val BUTTON_ORDER = listOf(
        "cross", "circle", "square", "triangle",
        "l1", "r1", "l2", "r2", "create", "options", "l3", "r3",
        "ps", "touchpad", "mute", "fn1", "fn2", "paddle-left", "paddle-right",
        "dpad-up", "dpad-down", "dpad-left", "dpad-right",
    )

    // Map keys written on every report, prebuilt so the per-frame path does no string formatting.
    private val BUTTONS1_FIELDS = arrayOf("l1", "r1", "l2_digital", "r2_digital", "create", "options", "l3", "r3")
        .map { "buttons1.$it" }
    private val GYRO_CONTROLS = listOf("imu.gyro.x", "imu.gyro.y", "imu.gyro.z")
    private val ACCEL_CONTROLS = listOf("imu.accel.x", "imu.accel.y", "imu.accel.z")

    fun normalizeStick(v: Int): Double = if (v >= 128) (v - 128) / 127.0 else (v - 128) / 128.0
    fun normalizeTrigger(v: Int): Double = v / 255.0

    fun hatToDpad(hat: Int): DpadState {
        val h = hat and 0x0f
        if (h > 7) return DpadState(false, false, false, false)
        return DpadState(
            up = h == 7 || h == 0 || h == 1,
            down = h in 3..5,
            left = h in 5..7,
            right = h in 1..3,
        )
    }

    fun decodeTouchPoint(data: ByteArray, offset: Int): TouchPoint {
        val contact = data[offset].toInt() and 0xff
        val xy = data[offset + 2].toInt() and 0xff
        return TouchPoint(
            active = (contact and 0x80) == 0,
            id = contact and 0x7f,
            x = (data[offset + 1].toInt() and 0xff) or ((xy and 0x0f) shl 8),
            y = (xy ushr 4) or ((data[offset + 3].toInt() and 0xff) shl 4),
        )
    }

    fun encodeTouchPoint(p: TouchPoint): ByteArray {
        val x = p.x and 0x0fff
        val y = p.y and 0x0fff
        return byteArrayOf(
            ((if (p.active) 0 else 0x80) or (p.id and 0x7f)).toByte(),
            (x and 0xff).toByte(),
            ((x ushr 8) or ((y and 0x0f) shl 4)).toByte(),
            ((y ushr 4) and 0xff).toByte(),
        )
    }

    /** Parse DualSense feature report 0x05: exactly 41 B with id 0x05 or 40 B without id. */
    fun parseCalibration(feature: ByteArray): ImuCalibration? {
        val base: Int
        if (feature.size == 41) {
            if ((feature[0].toInt() and 0xff) != 0x05) return null
            base = 1
        } else if (feature.size == 40) {
            base = 0
        } else {
            return null
        }
        // Bluetooth feature reports carry a 4-byte CRC at base+36..base+39 (seed 0xA3 over
        // [0x05, 36 payload bytes]); USB reports leave those bytes zero and have no CRC.
        var tailNonZero = false
        for (i in 36 until 40) {
            if (feature[base + i].toInt() != 0) {
                tailNonZero = true
                break
            }
        }
        if (tailNonZero) {
            val stored = Crc32.u32le(feature, base + 36)
            val computed = Crc32.crc32Seeded(
                Crc32.SEED_FEATURE,
                byteArrayOf(0x05),
                feature.copyOfRange(base, base + 36),
            )
            if (stored != computed) return null
        }
        fun s(i: Int): Int = Crc32.s16le(feature, base + i * 2)
        return ImuCalibration(
            gyroPitchBias = s(0),
            gyroYawBias = s(1),
            gyroRollBias = s(2),
            gyroPitchPlus = s(3),
            gyroPitchMinus = s(4),
            gyroYawPlus = s(5),
            gyroYawMinus = s(6),
            gyroRollPlus = s(7),
            gyroRollMinus = s(8),
            gyroSpeedPlus = s(9),
            gyroSpeedMinus = s(10),
            accXPlus = s(11),
            accXMinus = s(12),
            accYPlus = s(13),
            accYMinus = s(14),
            accZPlus = s(15),
            accZMinus = s(16),
        )
    }

    fun calibrateImu(gyro: IntArray, accel: IntArray, c: ImuCalibration): CalibratedImu {
        val speed2x = c.gyroSpeedPlus + c.gyroSpeedMinus
        val gyroAxes = arrayOf(
            Triple(c.gyroPitchBias, c.gyroPitchPlus, c.gyroPitchMinus),
            Triple(c.gyroYawBias, c.gyroYawPlus, c.gyroYawMinus),
            Triple(c.gyroRollBias, c.gyroRollPlus, c.gyroRollMinus),
        )
        val kernel = DoubleArray(3)
        val sdl = arrayOfNulls<Double>(3)
        for (i in 0..2) {
            val (bias, plus, minus) = gyroAxes[i]
            val denom = Math.abs(plus - bias) + Math.abs(minus - bias)
            kernel[i] = if (denom == 0) gyro[i] * GYRO_FALLBACK_DPS else (gyro[i].toDouble() * speed2x) / denom.toDouble()
            val sdlDenom = plus - minus
            sdl[i] = if (sdlDenom == 0) null else ((gyro[i] - bias).toDouble() * speed2x) / sdlDenom.toDouble()
        }
        val accAxes = arrayOf(
            Pair(c.accXPlus, c.accXMinus),
            Pair(c.accYPlus, c.accYMinus),
            Pair(c.accZPlus, c.accZMinus),
        )
        val accelG = DoubleArray(3)
        for (i in 0..2) {
            val (plus, minus) = accAxes[i]
            val range = plus - minus
            accelG[i] = if (range == 0) {
                accel[i] * ACC_FALLBACK_G
            } else {
                val bias = plus - (range / 2)
                ((accel[i] - bias).toDouble() * 2.0) / range
            }
        }
        return CalibratedImu(kernel, sdl, accelG)
    }

    fun batteryKernel(status0: Int): Pair<Int, String> {
        val capacity = status0 and 0x0f
        return when (status0 ushr 4) {
            0x0 -> Math.min(capacity * 10 + 5, 100) to "discharging"
            0x1 -> Math.min(capacity * 10 + 5, 100) to "charging"
            0x2 -> 100 to "full"
            0xA, 0xB -> 0 to "not-charging"
            else -> 0 to "unknown"
        }
    }

    fun batteryDs4Windows(status0: Int, status1: Int): Map<String, Any> = mapOf(
        "percent" to Math.min(((status0 and 0x0f) * 100) / 8.0, 100.0),
        "full" to (((status0 ushr 5) and 1) == 1),
        "charging" to (((status1 ushr 3) and 1) == 1),
    )

    fun modelFor(productId: Int): String = if (productId == PID_DUALSENSE_EDGE) "dualsense-edge" else "dualsense"

    /**
     * Decode one wire input report (report id is byte 0): 64 B USB 0x01, 78 B BT 0x31, 10 B BT simple 0x01.
     * Returns null when the framing is not recognized.
     */
    fun decodeWire(wire: ByteArray, productId: Int = PID_DUALSENSE, calibration: ImuCalibration? = null): DecodedInput? {
        if (wire.isEmpty()) return null
        val reportId = wire[0].toInt() and 0xff
        if (reportId == 0x01 && wire.size == 64) {
            val data = wire.copyOfRange(1, 64)
            return decodeUsb(data, productId, calibration)
        }
        if (reportId == 0x01 && wire.size == 10) {
            val data = wire.copyOfRange(1, 10)
            return decodeSimple(data, productId)
        }
        if (reportId == 0x31 && wire.size == 78) {
            val data = wire.copyOfRange(1, 78)
            return decodeBt(data, productId, calibration)
        }
        return null
    }

    fun decodeUsb(data: ByteArray, productId: Int = PID_DUALSENSE, calibration: ImuCalibration? = null): DecodedInput? {
        if (data.size < 63) return null
        return decodeCommon("dualsense-usb-0x01", "usb", data, 0, productId, calibration, null, false, emptyMap())
    }

    fun decodeBt(data: ByteArray, productId: Int = PID_DUALSENSE, calibration: ImuCalibration? = null): DecodedInput? {
        if (data.size < 77) return null
        val header = data[0].toInt() and 0xff
        val crc = Crc32.checkBtInputCrc(0x31, data.copyOfRange(0, 77)) ?: return null
        val audioVariant = ((header ushr 1) and 1) == 1
        val extraFields = linkedMapOf<String, Any?>(
            "bt_header" to header,
            "bt_header.seq_nibble" to (header ushr 4),
            "bt_header.low_nibble" to (header and 0x0f),
            "bt_header.audio_variant_community" to audioVariant,
            "crc32" to crc.stored,
            "crc32.computed" to crc.computed,
            "crc32.ok" to crc.ok,
            "bt_extra_9" to Hex.encode(data.copyOfRange(64, 73)),
        )
        if (audioVariant) {
            val fields = linkedMapOf<String, Any?>()
            fields.putAll(extraFields)
            fields["audio_frame"] = Hex.encode(data.copyOfRange(1, 73))
            return DecodedInput(
                decoder = "dualsense-bt-0x31",
                model = modelFor(productId),
                transport = "bt",
                seq = 0,
                timestampTicks = 0,
                timestampUs = 0.0,
                lx = 0.0, ly = 0.0, rx = 0.0, ry = 0.0, l2 = 0.0, r2 = 0.0,
                dpad = DpadState(false, false, false, false),
                buttons = emptyList(),
                touch = emptyList(),
                touchpadClick = false,
                batteryPercent = 0,
                batteryStatus = "unknown",
                headphone = false, mic = false, muted = false,
                gyroRaw = intArrayOf(0, 0, 0),
                accelRaw = intArrayOf(0, 0, 0),
                sensorTimestamp = 0,
                fields = fields,
                controls = LinkedHashMap(),
                crcOk = crc.ok,
                audioVariant = true,
                touchSlots = listOf(TouchPoint(false, 0, 0, 0), TouchPoint(false, 0, 0, 0)),
            )
        }
        return decodeCommon("dualsense-bt-0x31", "bt", data, 1, productId, calibration, crc.ok, false, extraFields)
    }

    fun decodeSimple(data: ByteArray, productId: Int = PID_DUALSENSE): DecodedInput? {
        if (data.size < 9) return null
        val lx = data[0].toInt() and 0xff
        val ly = data[1].toInt() and 0xff
        val rx = data[2].toInt() and 0xff
        val ry = data[3].toInt() and 0xff
        val b0 = data[4].toInt() and 0xff
        val b1 = data[5].toInt() and 0xff
        val b2 = data[6].toInt() and 0xff
        val l2 = data[7].toInt() and 0xff
        val r2 = data[8].toInt() and 0xff
        val fields = linkedMapOf<String, Any?>(
            "left_stick_x" to lx, "left_stick_y" to ly,
            "right_stick_x" to rx, "right_stick_y" to ry,
            "buttons0" to b0, "buttons1" to b1, "buttons2" to b2,
            "left_trigger" to l2, "right_trigger" to r2,
        )
        val controls = LinkedHashMap<String, Any>()
        val hat = b0 and 0x0f
        val dpad = hatToDpad(hat)
        addButtons(b0, b1, b2, fields, controls, dpad, simple = true)
        fields["buttons2.high_bits_unknown"] = b2 ushr 2
        fields["buttons2.edge_bits_reported_by_kernel"] = productId == PID_DUALSENSE_EDGE
        addSticks(lx, ly, rx, ry, l2, r2, controls)
        val buttons = collectButtons(b0, b1, b2, dpad, simple = true)
        val touchpadClick = ((b2 ushr 1) and 1) == 1
        return DecodedInput(
            decoder = "dualsense-bt-simple-0x01",
            model = modelFor(productId),
            transport = "bt",
            seq = 0,
            timestampTicks = 0,
            timestampUs = 0.0,
            lx = normalizeStick(lx), ly = normalizeStick(ly),
            rx = normalizeStick(rx), ry = normalizeStick(ry),
            l2 = normalizeTrigger(l2), r2 = normalizeTrigger(r2),
            dpad = dpad,
            buttons = buttons,
            touch = emptyList(),
            touchpadClick = touchpadClick,
            batteryPercent = 0,
            batteryStatus = "unknown",
            headphone = false, mic = false, muted = false,
            gyroRaw = intArrayOf(0, 0, 0),
            accelRaw = intArrayOf(0, 0, 0),
            sensorTimestamp = 0,
            fields = fields,
            controls = controls,
            crcOk = null,
            audioVariant = false,
            touchSlots = listOf(TouchPoint(false, 0, 0, 0), TouchPoint(false, 0, 0, 0)),
        )
    }

    private fun decodeCommon(
        decoder: String,
        transport: String,
        data: ByteArray,
        base: Int,
        productId: Int,
        calibration: ImuCalibration?,
        crcOk: Boolean?,
        audioVariant: Boolean,
        extraFields: Map<String, Any?>,
    ): DecodedInput {
        fun u8(p: Int): Int = data[base + p].toInt() and 0xff
        fun u32(p: Int): Long = Crc32.u32le(data, base + p)
        fun s16(p: Int): Int = Crc32.s16le(data, base + p)

        val lxRaw = u8(0)
        val lyRaw = u8(1)
        val rxRaw = u8(2)
        val ryRaw = u8(3)
        val l2Raw = u8(4)
        val r2Raw = u8(5)
        val seq = u8(6)
        val b0 = u8(7)
        val b1 = u8(8)
        val b2 = u8(9)
        val b3 = u8(10)
        val packetSeq = u32(11)
        val gyro = intArrayOf(s16(15), s16(17), s16(19))
        val accel = intArrayOf(s16(21), s16(23), s16(25))
        val sensorTs = u32(27)
        val sensorTemp = u8(31)
        val touch0 = decodeTouchPoint(data, base + 32)
        val touch1 = decodeTouchPoint(data, base + 36)
        val touchCounter = u8(40)
        val r2TriggerStatus = u8(41)
        val l2TriggerStatus = u8(42)
        val triggerReserved = Hex.encode(data.copyOfRange(base + 43, base + 47))
        val triggerPair = u8(47)
        val timer2 = u32(48)
        val status0 = u8(52)
        val status1 = u8(53)
        val status2 = u8(54)
        val reserved4 = Hex.encode(data.copyOfRange(base + 55, base + 63))

        val fields = LinkedHashMap<String, Any?>()
        fields["left_stick_x"] = lxRaw
        fields["left_stick_y"] = lyRaw
        fields["right_stick_x"] = rxRaw
        fields["right_stick_y"] = ryRaw
        fields["left_trigger"] = l2Raw
        fields["right_trigger"] = r2Raw
        fields["seq_number"] = seq
        fields["buttons0"] = b0
        fields["buttons1"] = b1
        fields["buttons2"] = b2
        fields["buttons3"] = b3
        fields["packet_sequence"] = packetSeq
        fields["gyro_x"] = gyro[0]
        fields["gyro_y"] = gyro[1]
        fields["gyro_z"] = gyro[2]
        fields["accel_x"] = accel[0]
        fields["accel_y"] = accel[1]
        fields["accel_z"] = accel[2]
        fields["sensor_timestamp"] = sensorTs
        fields["sensor_temp"] = sensorTemp
        fields["touch0"] = Hex.encode(data.copyOfRange(base + 32, base + 36))
        fields["touch1"] = Hex.encode(data.copyOfRange(base + 36, base + 40))
        fields["touch_packet_counter"] = touchCounter
        fields["r2_trigger_status"] = r2TriggerStatus
        fields["l2_trigger_status"] = l2TriggerStatus
        fields["trigger_reserved"] = triggerReserved
        fields["trigger_effect_type_pair"] = triggerPair
        fields["timer2"] = timer2
        fields["status0"] = status0
        fields["status1"] = status1
        fields["status2"] = status2
        fields["reserved4"] = reserved4
        fields["calibration_applied"] = calibration != null
        fields.putAll(extraFields)

        val controls = LinkedHashMap<String, Any>()
        val hat = b0 and 0x0f
        val dpad = hatToDpad(hat)
        addButtons(b0, b1, b2, fields, controls, dpad, simple = false)
        fields["buttons2.mic_mute"] = ((b2 ushr 2) and 1) == 1
        fields["buttons2.b3_unknown"] = ((b2 ushr 3) and 1) == 1
        fields["buttons2.edge_fn1"] = ((b2 ushr 4) and 1) == 1
        fields["buttons2.edge_fn2"] = ((b2 ushr 5) and 1) == 1
        fields["buttons2.edge_left_paddle"] = ((b2 ushr 6) and 1) == 1
        fields["buttons2.edge_right_paddle"] = ((b2 ushr 7) and 1) == 1
        fields["buttons2.edge_bits_reported_by_kernel"] = productId == PID_DUALSENSE_EDGE
        controls["mute"] = if (((b2 ushr 2) and 1) == 1) 1 else 0
        controls["edge.fn1"] = if (((b2 ushr 4) and 1) == 1) 1 else 0
        controls["edge.fn2"] = if (((b2 ushr 5) and 1) == 1) 1 else 0
        controls["edge.paddle.left"] = if (((b2 ushr 6) and 1) == 1) 1 else 0
        controls["edge.paddle.right"] = if (((b2 ushr 7) and 1) == 1) 1 else 0

        addSticks(lxRaw, lyRaw, rxRaw, ryRaw, l2Raw, r2Raw, controls)

        // IMU fields + calibrated controls.
        for (i in 0..2) {
            controls[GYRO_CONTROLS[i]] = gyro[i]
            controls[ACCEL_CONTROLS[i]] = accel[i]
        }
        if (calibration != null) {
            val gyroCal = calibrateImu(gyro, accel, calibration)
            val axes = arrayOf("x", "y", "z")
            for (i in 0..2) {
                fields["gyro_${axes[i]}.calibrated_kernel_dps"] = gyroCal.gyroKernelDps[i]
                fields["gyro_${axes[i]}.calibrated_sdl_dps"] = gyroCal.gyroSdlDps[i]
                fields["accel_${axes[i]}.calibrated_g"] = gyroCal.accelG[i]
                controls["imu.gyro.${axes[i]}.calibrated"] = gyroCal.gyroKernelDps[i]
                controls["imu.accel.${axes[i]}.calibrated"] = gyroCal.accelG[i]
            }
        }
        fields["sensor_timestamp.us"] = sensorTs / 3.0
        fields["timer2.ticks_after_sensor_timestamp"] = ((timer2 - sensorTs) and 0xFFFFFFFFL)

        addTouch("touch0", 0, touch0, fields, controls)
        addTouch("touch1", 1, touch1, fields, controls)

        for (side in arrayOf("r2", "l2")) {
            val v = if (side == "r2") r2TriggerStatus else l2TriggerStatus
            fields["${side}_trigger_status.state_nibble"] = v and 0x0f
            fields["${side}_trigger_status.active"] = ((v ushr 4) and 1) == 1
            fields["${side}_trigger_status.high_bits_unknown"] = v ushr 5
        }
        fields["trigger_effect_type_pair.r2_nibble_unverified"] = triggerPair and 0x0f
        fields["trigger_effect_type_pair.l2_nibble_unverified"] = triggerPair ushr 4

        val state = status0 ushr 4
        val kernel = batteryKernel(status0)
        fields["status0.capacity"] = status0 and 0x0f
        fields["status0.charging_state"] = state
        fields["status0.charging_state_name"] = CHARGING_STATES[state] ?: "unknown"
        fields["status0.battery_kernel"] = Json.obj("percent" to kernel.first, "status" to kernel.second)
        fields["status0.battery_ds4windows"] = batteryDs4Windows(status0, status1)
        fields["status1.headphone"] = ((status1 and 1) == 1)
        fields["status1.mic"] = ((status1 ushr 1) and 1) == 1
        fields["status1.mic_muted"] = ((status1 ushr 2) and 1) == 1
        fields["status1.charging_community"] = ((status1 ushr 3) and 1) == 1
        fields["status1.high_bits_unknown"] = status1 ushr 4

        controls["status.battery"] = kernel.first
        controls["status.charging"] = state
        controls["status.headphone"] = if ((status1 and 1) == 1) 1 else 0
        controls["status.mic"] = if (((status1 ushr 1) and 1) == 1) 1 else 0
        controls["status.mic_muted"] = if (((status1 ushr 2) and 1) == 1) 1 else 0

        val touchViews = ArrayList<TouchPointView>()
        for ((slot, tp) in listOf(touch0, touch1).withIndex()) {
            if (tp.active) {
                touchViews.add(
                    TouchPointView(
                        slot = slot, active = true, id = tp.id, x = tp.x, y = tp.y,
                        nx = tp.x / 1920.0, ny = tp.y / 1080.0,
                    ),
                )
            }
        }
        val buttons = collectButtons(b0, b1, b2, dpad, simple = false)
        val touchpadClick = ((b2 ushr 1) and 1) == 1
        return DecodedInput(
            decoder = decoder,
            model = modelFor(productId),
            transport = transport,
            seq = seq,
            timestampTicks = sensorTs,
            timestampUs = sensorTs / 3.0,
            lx = normalizeStick(lxRaw), ly = normalizeStick(lyRaw),
            rx = normalizeStick(rxRaw), ry = normalizeStick(ryRaw),
            l2 = normalizeTrigger(l2Raw), r2 = normalizeTrigger(r2Raw),
            dpad = dpad,
            buttons = buttons,
            touch = touchViews,
            touchpadClick = touchpadClick,
            batteryPercent = kernel.first,
            batteryStatus = kernel.second,
            headphone = (status1 and 1) == 1,
            mic = ((status1 ushr 1) and 1) == 1,
            muted = ((status1 ushr 2) and 1) == 1,
            gyroRaw = gyro,
            accelRaw = accel,
            sensorTimestamp = sensorTs,
            fields = fields,
            controls = controls,
            crcOk = crcOk,
            audioVariant = audioVariant,
            touchSlots = listOf(touch0, touch1),
        )
    }

    private fun addButtons(
        b0: Int,
        b1: Int,
        b2: Int,
        fields: LinkedHashMap<String, Any?>,
        controls: LinkedHashMap<String, Any>,
        dpad: DpadState,
        simple: Boolean,
    ) {
        val hat = b0 and 0x0f
        fields["buttons0.hat"] = hat
        fields["buttons0.hat_direction"] = if (hat <= 7) HAT_NAMES[hat] else "released"
        fields["buttons0.square"] = ((b0 ushr 4) and 1) == 1
        fields["buttons0.cross"] = ((b0 ushr 5) and 1) == 1
        fields["buttons0.circle"] = ((b0 ushr 6) and 1) == 1
        fields["buttons0.triangle"] = ((b0 ushr 7) and 1) == 1
        for (i in BUTTONS1_FIELDS.indices) fields[BUTTONS1_FIELDS[i]] = ((b1 ushr i) and 1) == 1
        fields["buttons2.ps_home"] = (b2 and 1) == 1
        fields["buttons2.touchpad_click"] = ((b2 ushr 1) and 1) == 1
        controls["face.bottom"] = if (((b0 ushr 5) and 1) == 1) 1 else 0
        controls["face.right"] = if (((b0 ushr 6) and 1) == 1) 1 else 0
        controls["face.left"] = if (((b0 ushr 4) and 1) == 1) 1 else 0
        controls["face.top"] = if (((b0 ushr 7) and 1) == 1) 1 else 0
        controls["shoulder.l1"] = if ((b1 and 1) == 1) 1 else 0
        controls["shoulder.r1"] = if (((b1 ushr 1) and 1) == 1) 1 else 0
        controls["trigger.l2"] = if (((b1 ushr 2) and 1) == 1) 1 else 0
        controls["trigger.r2"] = if (((b1 ushr 3) and 1) == 1) 1 else 0
        controls["meta.create"] = if (((b1 ushr 4) and 1) == 1) 1 else 0
        controls["meta.options"] = if (((b1 ushr 5) and 1) == 1) 1 else 0
        controls["stick.l3"] = if (((b1 ushr 6) and 1) == 1) 1 else 0
        controls["stick.r3"] = if (((b1 ushr 7) and 1) == 1) 1 else 0
        controls["dpad.up"] = if (dpad.up) 1 else 0
        controls["dpad.down"] = if (dpad.down) 1 else 0
        controls["dpad.left"] = if (dpad.left) 1 else 0
        controls["dpad.right"] = if (dpad.right) 1 else 0
        controls["meta.ps"] = if ((b2 and 1) == 1) 1 else 0
        controls["touchpad.click"] = if (((b2 ushr 1) and 1) == 1) 1 else 0
        if (simple) {
            fields["buttons2.high_bits_unknown"] = b2 ushr 2
        }
    }

    private fun addSticks(lx: Int, ly: Int, rx: Int, ry: Int, l2: Int, r2: Int, controls: LinkedHashMap<String, Any>) {
        controls["axis.lx"] = normalizeStick(lx)
        controls["axis.ly"] = normalizeStick(ly)
        controls["axis.rx"] = normalizeStick(rx)
        controls["axis.ry"] = normalizeStick(ry)
        controls["trigger.l2.value"] = normalizeTrigger(l2)
        controls["trigger.r2.value"] = normalizeTrigger(r2)
    }

    private fun addTouch(
        prefix: String,
        slot: Int,
        p: TouchPoint,
        fields: LinkedHashMap<String, Any?>,
        controls: LinkedHashMap<String, Any>,
    ) {
        fields["$prefix.active"] = p.active
        fields["$prefix.id"] = p.id
        fields["$prefix.x"] = p.x
        fields["$prefix.y"] = p.y
        controls["touch.$slot.active"] = if (p.active) 1 else 0
        controls["touch.$slot.id"] = p.id
        controls["touch.$slot.x"] = p.x
        controls["touch.$slot.y"] = p.y
    }

    private fun collectButtons(b0: Int, b1: Int, b2: Int, dpad: DpadState, simple: Boolean): List<String> {
        val pressed = HashSet<String>()
        if (((b0 ushr 5) and 1) == 1) pressed.add("cross")
        if (((b0 ushr 6) and 1) == 1) pressed.add("circle")
        if (((b0 ushr 4) and 1) == 1) pressed.add("square")
        if (((b0 ushr 7) and 1) == 1) pressed.add("triangle")
        if ((b1 and 1) == 1) pressed.add("l1")
        if (((b1 ushr 1) and 1) == 1) pressed.add("r1")
        if (((b1 ushr 2) and 1) == 1) pressed.add("l2")
        if (((b1 ushr 3) and 1) == 1) pressed.add("r2")
        if (((b1 ushr 4) and 1) == 1) pressed.add("create")
        if (((b1 ushr 5) and 1) == 1) pressed.add("options")
        if (((b1 ushr 6) and 1) == 1) pressed.add("l3")
        if (((b1 ushr 7) and 1) == 1) pressed.add("r3")
        if ((b2 and 1) == 1) pressed.add("ps")
        if (((b2 ushr 1) and 1) == 1) pressed.add("touchpad")
        if (!simple) {
            if (((b2 ushr 2) and 1) == 1) pressed.add("mute")
            if (((b2 ushr 4) and 1) == 1) pressed.add("fn1")
            if (((b2 ushr 5) and 1) == 1) pressed.add("fn2")
            if (((b2 ushr 6) and 1) == 1) pressed.add("paddle-left")
            if (((b2 ushr 7) and 1) == 1) pressed.add("paddle-right")
        }
        if (dpad.up) pressed.add("dpad-up")
        if (dpad.down) pressed.add("dpad-down")
        if (dpad.left) pressed.add("dpad-left")
        if (dpad.right) pressed.add("dpad-right")
        return BUTTON_ORDER.filter { it in pressed }
    }
}
