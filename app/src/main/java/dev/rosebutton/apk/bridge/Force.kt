package dev.rosebutton.apk.bridge

data class TriggerEffect(
    val mode: String,
    val mask: Int? = null,
    val strength: Int? = null,
    val amplitude: Int? = null,
    val frequency: Int? = null,
    val start: Int? = null,
    val end: Int? = null,
    val position: Int? = null,
    val zones: List<Int>? = null,
    val raw: ByteArray? = null,
) {
    companion object {
        val OFF = TriggerEffect("off")
    }
}

object TriggerEffectCodec {
    const val MODE_OFF = 0x05
    const val MODE_FEEDBACK = 0x21
    const val MODE_WEAPON = 0x25
    const val MODE_VIBRATION = 0x26
    const val MODE_SIMPLE_FEEDBACK = 0x01
    const val MODE_SIMPLE_WEAPON = 0x02

    fun encode(effect: TriggerEffect): ByteArray {
        val out = ByteArray(11)
        when (effect.mode) {
            "off" -> out[0] = MODE_OFF.toByte()
            "feedback" -> {
                out[0] = MODE_FEEDBACK.toByte()
                putMask(out, effect.mask ?: 0)
                val zones = effect.zones
                if (zones != null) packZoneValues(out, 3, zones) else packZones(out, 3, effect.mask ?: 0, effect.strength ?: 0)
            }
            "vibration" -> {
                out[0] = MODE_VIBRATION.toByte()
                putMask(out, effect.mask ?: 0)
                val zones = effect.zones
                if (zones != null) packZoneValues(out, 3, zones) else packZones(out, 3, effect.mask ?: 0, effect.amplitude ?: 0)
                out[9] = ((effect.frequency ?: 0) and 0xff).toByte()
            }
            "weapon" -> {
                out[0] = MODE_WEAPON.toByte()
                out[1] = ((effect.start ?: 0) and 0xff).toByte()
                out[2] = ((effect.end ?: 0) and 0xff).toByte()
                out[3] = (((effect.strength ?: 1) - 1) and 0x07).toByte()
            }
            "simple-feedback" -> {
                out[0] = MODE_SIMPLE_FEEDBACK.toByte()
                out[1] = ((effect.position ?: 0) and 0xff).toByte()
                out[2] = ((effect.strength ?: 0) and 0x07).toByte()
            }
            "simple-weapon" -> {
                out[0] = MODE_SIMPLE_WEAPON.toByte()
                out[1] = ((effect.start ?: 0) and 0xff).toByte()
                out[2] = ((effect.end ?: 0) and 0xff).toByte()
                out[3] = ((effect.strength ?: 0) and 0x07).toByte()
            }
            else -> error("unknown trigger effect mode: ${effect.mode}")
        }
        return out
    }

    private fun putMask(out: ByteArray, mask: Int) {
        out[1] = (mask and 0xff).toByte()
        out[2] = ((mask ushr 8) and 0x03).toByte()
    }

    private fun packZones(out: ByteArray, startByte: Int, mask: Int, strength: Int) {
        for (zone in 0 until 10) {
            val value = if (((mask ushr zone) and 1) == 1) (strength and 0x07) else 0
            val bitPos = 3 * zone
            for (b in 0 until 3) {
                if (((value ushr b) and 1) == 1) {
                    val idx = startByte + (bitPos + b) / 8
                    val bit = (bitPos + b) % 8
                    out[idx] = (out[idx].toInt() or (1 shl bit)).toByte()
                }
            }
        }
    }

    private fun packZoneValues(out: ByteArray, startByte: Int, zones: List<Int>) {
        for (zone in 0 until 10) {
            val value = zones.getOrElse(zone) { 0 } and 0x07
            val bitPos = 3 * zone
            for (b in 0 until 3) {
                if (((value ushr b) and 1) == 1) {
                    val idx = startByte + (bitPos + b) / 8
                    val bit = (bitPos + b) % 8
                    out[idx] = (out[idx].toInt() or (1 shl bit)).toByte()
                }
            }
        }
    }

    fun unpackZones(block: ByteArray, startByte: Int): IntArray {
        val zones = IntArray(10)
        for (zone in 0 until 10) {
            var value = 0
            val bitPos = 3 * zone
            for (b in 0 until 3) {
                val idx = startByte + (bitPos + b) / 8
                val bit = (bitPos + b) % 8
                if (idx < block.size && (((block[idx].toInt() ushr bit) and 1) == 1)) value = value or (1 shl b)
            }
            zones[zone] = value and 0x07
        }
        return zones
    }

    fun decode(block: ByteArray): TriggerEffect {
        require(block.size >= 11) { "trigger effect block must be 11 bytes" }
        val mode = block[0].toInt() and 0xff
        return when (mode) {
            MODE_OFF -> TriggerEffect("off")
            MODE_FEEDBACK -> {
                val mask = (block[1].toInt() and 0xff) or ((block[2].toInt() and 0x03) shl 8)
                val zones = unpackZones(block, 3)
                TriggerEffect("feedback", mask = mask, zones = zones.toList())
            }
            MODE_VIBRATION -> {
                val mask = (block[1].toInt() and 0xff) or ((block[2].toInt() and 0x03) shl 8)
                val zones = unpackZones(block, 3)
                val frequency = block[9].toInt() and 0xff
                TriggerEffect("vibration", mask = mask, frequency = frequency, zones = zones.toList())
            }
            MODE_WEAPON -> TriggerEffect(
                "weapon",
                start = block[1].toInt() and 0xff,
                end = block[2].toInt() and 0xff,
                strength = ((block[3].toInt() and 0x07) + 1),
            )
            MODE_SIMPLE_FEEDBACK -> TriggerEffect(
                "simple-feedback",
                position = block[1].toInt() and 0xff,
                strength = block[2].toInt() and 0x07,
            )
            MODE_SIMPLE_WEAPON -> TriggerEffect(
                "simple-weapon",
                start = block[1].toInt() and 0xff,
                end = block[2].toInt() and 0xff,
                strength = block[3].toInt() and 0x07,
            )
            else -> TriggerEffect("unknown", raw = block.copyOfRange(0, 11))
        }
    }

    fun toJson(effect: TriggerEffect): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["mode"] = effect.mode
        when (effect.mode) {
            "feedback" -> {
                out["mask"] = effect.mask ?: 0
                val zones = effect.zones ?: unpackZones(encode(effect), 3).toList()
                out["strengths"] = zones
                out["zones"] = zones
            }
            "vibration" -> {
                out["mask"] = effect.mask ?: 0
                val zones = effect.zones ?: unpackZones(encode(effect), 3).toList()
                out["amplitudes"] = zones
                out["frequency"] = effect.frequency ?: 0
                out["zones"] = zones
            }
            "weapon" -> {
                out["start"] = effect.start ?: 0
                out["end"] = effect.end ?: 0
                out["strength"] = effect.strength ?: 1
            }
            "simple-feedback" -> {
                out["position"] = effect.position ?: 0
                out["strength"] = effect.strength ?: 0
            }
            "simple-weapon" -> {
                out["start"] = effect.start ?: 0
                out["end"] = effect.end ?: 0
                out["strength"] = effect.strength ?: 0
            }
            "unknown" -> out["raw_hex"] = Hex.encode(effect.raw ?: ByteArray(11))
        }
        return out
    }
}

/** Mutable 47-byte DualSense output common block plus valid-flag accumulation and frame builders. */
class OutputState {
    val common = ByteArray(47)
    /** Counts output changes, so the runtime can tell when there is a new frame to send. */
    var revision: Long = 0
        private set
    /** Requested length of the newest rumble, and the revision that started it. */
    var rumbleMs: Int = 0
        private set
    var rumbleRevision: Long = 0
        private set

    fun changed() {
        revision++
    }

    fun rumbleStarted(durationMs: Int) {
        rumbleMs = durationMs
        rumbleRevision = revision
    }

    /** Zeroes the motors, keeping their valid flags so the controller applies the zeroes. */
    fun endRumble() {
        common[2] = 0
        common[3] = 0
        changed()
    }

    var seq: Int = 0
    var lastBuiltSeq: Int = 0
    var lastCommand: LinkedHashMap<String, Any?>? = null
    val history = ArrayDeque<LinkedHashMap<String, Any?>>()

    fun flag0(): Int = common[0].toInt() and 0xff
    fun flag1(): Int = common[1].toInt() and 0xff
    fun flag2(): Int = common[38].toInt() and 0xff
    fun setFlag0(v: Int) { common[0] = (v and 0xff).toByte() }
    fun setFlag1(v: Int) { common[1] = (v and 0xff).toByte() }
    fun setFlag2(v: Int) { common[38] = (v and 0xff).toByte() }
    fun orFlag0(bits: Int) = setFlag0(flag0() or bits)
    fun orFlag1(bits: Int) = setFlag1(flag1() or bits)
    fun orFlag2(bits: Int) = setFlag2(flag2() or bits)
    fun andFlag0(bits: Int) = setFlag0(flag0() and bits.inv())
    fun andFlag2(bits: Int) = setFlag2(flag2() and bits.inv())

    fun validFlagsJson(): LinkedHashMap<String, Any?> =
        Json.obj("flag0" to flag0(), "flag1" to flag1(), "flag2" to flag2())

    fun frameUsb(): ByteArray {
        val out = ByteArray(48)
        out[0] = 0x02
        common.copyInto(out, 1)
        return out
    }

    fun frameBt(seqValue: Int = seq): ByteArray {
        val out = ByteArray(78)
        out[0] = 0x31
        out[1] = (((seqValue and 0x0f) shl 4) and 0xff).toByte()
        out[2] = 0x10
        common.copyInto(out, 3)
        val crc = Crc32.crc32Seeded(Crc32.SEED_OUTPUT, out.copyOfRange(0, 74))
        Crc32.putU32le(out, 74, crc)
        return out
    }

    /** Build the next USB/BT frame pair, consuming one BT sequence nibble. */
    fun buildFrames(): Pair<ByteArray, ByteArray> {
        val usb = frameUsb()
        val bt = frameBt(seq)
        lastBuiltSeq = seq
        seq = (seq + 1) and 0x0f
        return usb to bt
    }

    fun applyRumble(left: Int, right: Int, version: String) {
        common[3] = (left and 0xff).toByte()
        common[2] = (right and 0xff).toByte()
        orFlag0(0x02)
        if (version == "v1") orFlag0(0x01) else orFlag2(0x04)
    }

    fun applyTrigger(side: String, effect: TriggerEffect) {
        val block = TriggerEffectCodec.encode(effect)
        val offset = if (side == "r2") 10 else 21
        block.copyInto(common, offset)
        if (side == "r2") orFlag0(0x04) else orFlag0(0x08)
    }

    fun applyLightbar(r: Int, g: Int, b: Int) {
        orFlag1(0x04)
        orFlag2(0x02)
        common[41] = 0x02
        common[44] = (r and 0xff).toByte()
        common[45] = (g and 0xff).toByte()
        common[46] = (b and 0xff).toByte()
    }

    fun applyPlayerLeds(mask: Int, instant: Boolean) {
        orFlag1(0x10)
        if (instant) orFlag1(0x20)
        common[43] = ((mask and 0x1f) or (if (instant) 0x20 else 0)).toByte()
    }

    fun applyHapticPower(level: Int) {
        orFlag1(0x40)
        common[36] = (level and 0x07).toByte()
    }

    fun applyAudioPath(path: String) {
        orFlag0(0x80)
        val bits = if (path == "speaker") 0x30 else 0x00
        common[7] = ((common[7].toInt() and 0x30.inv()) or bits).toByte()
    }

    fun applySpeakerVolume(volume: Int) {
        orFlag0(0x20)
        common[5] = (volume and 0xff).toByte()
    }

    fun applyHeadphoneVolume(volume: Int) {
        orFlag0(0x80)
        common[4] = (volume and 0x7f).toByte()
    }

    fun applyPreamp(gain: Int) {
        orFlag1(0x80)
        common[37] = ((common[37].toInt() and 0x07.inv()) or (gain and 0x07)).toByte()
    }

    fun applyStopAll() {
        common[2] = 0
        common[3] = 0
        TriggerEffectCodec.encode(TriggerEffect.OFF).copyInto(common, 10)
        TriggerEffectCodec.encode(TriggerEffect.OFF).copyInto(common, 21)
        andFlag0(0x0f)
        andFlag2(0x04)
    }

    fun micMuted(): Boolean = ((common[9].toInt() ushr 4) and 1) == 1

    fun micVolume(): Int = common[6].toInt() and 0xff

    /**
     * Apply `mic toggle|mute|unmute`: power_save_control bit4 = mic mute, mic_volume 0/64,
     * valid_flag1 bit1 (power save enable) and valid_flag0 bit6 (mic volume enable).
     * Returns the resulting muted state.
     */
    fun applyMic(action: String): Boolean {
        val muted = when (action) {
            "mute" -> true
            "unmute" -> false
            else -> !micMuted()
        }
        common[9] = ((common[9].toInt() and 0x10.inv()) or (if (muted) 0x10 else 0)).toByte()
        common[6] = (if (muted) 0 else 64).toByte()
        orFlag1(0x02)
        orFlag0(0x40)
        return muted
    }

    /**
     * Toggle the mic mute via the strict `mic toggle` command path so frames, history,
     * lastCommand and the `kind: "mic"` interpretation match bridge commands.
     */
    fun toggleMicMute(): Boolean {
        ForceController.execute(this, "mic toggle", System.currentTimeMillis())
        return micMuted()
    }

    fun recordCommand(line: String, wireHex: String, nowMs: Long, result: LinkedHashMap<String, Any?>) {
        lastCommand = result
        history.addLast(
            Json.obj("command" to line, "wire_hex" to wireHex, "timestamp_ms" to nowMs),
        )
        while (history.size > 64) history.removeFirst()
    }

    fun audioPath(): String = if (((common[7].toInt() ushr 4) and 0x03) == 3) "speaker" else "headphones"

    fun toView(): LinkedHashMap<String, Any?> {
        val triggers = Json.obj(
            "l2" to TriggerEffectCodec.toJson(TriggerEffectCodec.decode(common.copyOfRange(21, 32))),
            "r2" to TriggerEffectCodec.toJson(TriggerEffectCodec.decode(common.copyOfRange(10, 21))),
        )
        val audio = Json.obj(
            "path" to audioPath(),
            "speaker_volume" to (common[5].toInt() and 0xff),
            "headphone_volume" to (common[4].toInt() and 0x7f),
            "preamp_gain" to (common[37].toInt() and 0x07),
        )
        val mic = Json.obj(
            "muted" to micMuted(),
            "mic_volume" to micVolume(),
            "power_save_control" to (common[9].toInt() and 0xff),
        )
        val playerLeds = Json.obj(
            "mask" to (common[43].toInt() and 0x1f),
            "instant" to (((common[43].toInt() ushr 5) and 1) == 1),
        )
        return Json.obj(
            "valid_flags" to validFlagsJson(),
            "motors" to Json.obj(
                "left" to (common[3].toInt() and 0xff),
                "right" to (common[2].toInt() and 0xff),
            ),
            "triggers" to triggers,
            "lightbar" to Json.obj(
                "red" to (common[44].toInt() and 0xff),
                "green" to (common[45].toInt() and 0xff),
                "blue" to (common[46].toInt() and 0xff),
            ),
            "player_leds" to playerLeds,
            "haptic_power_level" to (common[36].toInt() and 0x07),
            "audio" to audio,
            "mic" to mic,
            "frame_usb" to Hex.encode(frameUsb()),
            "frame_bt" to Hex.encode(frameBt(lastBuiltSeq)),
            "last_command" to lastCommand,
            "history" to history.toList(),
        )
    }
}

object OutputInterpreter {
    /** Interpret a DualSense output frame (48..63 B USB 0x02 or 78 B BT 0x31). Returns null if not recognized. */
    fun interpret(bytes: ByteArray): LinkedHashMap<String, Any?>? {
        if (bytes.isEmpty()) return null
        val id = bytes[0].toInt() and 0xff
        if (id == 0x02 && bytes.size in 48..63) {
            val common = bytes.copyOfRange(1, 48)
            return buildView("usb", common, null, bytes.size, null, null)
        }
        if (id == 0x31 && bytes.size == 78) {
            val data = bytes.copyOfRange(1, 78)
            val crc = Crc32.checkBtInputCrc(0x31, data, Crc32.SEED_OUTPUT)
            // Kernel/SDL header is [seq_tag (high nibble), 0x10]; DS4Windows header is [0x02].
            val dwFraming = (bytes[1].toInt() and 0xff) == 0x02
            val kernelFraming = !dwFraming
            val base = if (dwFraming) 2 else 3
            val common = bytes.copyOfRange(base, base + 47)
            return buildView(
                "bt",
                common,
                crc?.ok,
                bytes.size,
                bytes[1].toInt() and 0xff,
                if (kernelFraming) "kernel-sdl" else if (dwFraming) "ds4windows" else "kernel-sdl",
            )
        }
        return null
    }

    private fun buildView(
        transport: String,
        common: ByteArray,
        crcOk: Boolean?,
        frameBytes: Int,
        header: Int?,
        framing: String?,
    ): LinkedHashMap<String, Any?> {
        val flag0 = common[0].toInt() and 0xff
        val flag1 = common[1].toInt() and 0xff
        val flag2 = common[38].toInt() and 0xff
        val audioControl = common[7].toInt() and 0xff
        val audioControl2 = common[37].toInt() and 0xff
        val l2 = TriggerEffectCodec.decode(common.copyOfRange(21, 32))
        val r2 = TriggerEffectCodec.decode(common.copyOfRange(10, 21))
        return Json.obj(
            "transport" to transport,
            "framing" to framing,
            "bytes" to frameBytes,
            "crc_ok" to crcOk,
            "bt_header" to header,
            "valid_flags" to Json.obj("flag0" to flag0, "flag1" to flag1, "flag2" to flag2),
            "motors" to Json.obj("left" to (common[3].toInt() and 0xff), "right" to (common[2].toInt() and 0xff)),
            "triggers" to Json.obj(
                "l2" to TriggerEffectCodec.toJson(l2),
                "r2" to TriggerEffectCodec.toJson(r2),
            ),
            "lightbar" to Json.obj(
                "red" to (common[44].toInt() and 0xff),
                "green" to (common[45].toInt() and 0xff),
                "blue" to (common[46].toInt() and 0xff),
            ),
            "player_leds" to Json.obj(
                "mask" to (common[43].toInt() and 0x1f),
                "instant" to (((common[43].toInt() ushr 5) and 1) == 1),
            ),
            "haptic_power_level" to (common[36].toInt() and 0x07),
            "audio" to Json.obj(
                "path" to if (((audioControl ushr 4) and 0x03) == 3) "speaker" else "headphones",
                "speaker_volume" to (common[5].toInt() and 0xff),
                "headphone_volume" to (common[4].toInt() and 0x7f),
                "preamp_gain" to (audioControl2 and 0x07),
            ),
            "mic_volume" to (common[6].toInt() and 0xff),
            "audio_control" to audioControl,
            "audio_control2" to audioControl2,
            "mute_button_led" to (common[8].toInt() and 0xff),
            "power_save_control" to (common[9].toInt() and 0xff),
            "mic_muted" to (((common[9].toInt() ushr 4) and 1) == 1),
            "lightbar_setup" to (common[41].toInt() and 0xff),
            "led_brightness" to (common[42].toInt() and 0xff),
        )
    }
}
