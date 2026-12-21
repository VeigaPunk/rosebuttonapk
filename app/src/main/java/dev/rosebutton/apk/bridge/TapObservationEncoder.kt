package dev.rosebutton.apk.bridge

import java.util.concurrent.CopyOnWriteArrayList

/** Fan-out hub from BridgeRuntime to loopback SSE subscribers. Listeners must never block. */
class BridgeEventHub {
    fun interface Listener {
        fun onObservations(observations: List<LinkedHashMap<String, Any?>>)
    }

    private val listeners = CopyOnWriteArrayList<Listener>()

    fun addListener(listener: Listener) {
        listeners.addIfAbsent(listener)
    }

    fun removeListener(listener: Listener) {
        listeners.remove(listener)
    }

    fun hasListeners(): Boolean = !listeners.isEmpty()

    fun clear() {
        listeners.clear()
    }

    fun publish(observations: List<LinkedHashMap<String, Any?>>) {
        if (observations.isEmpty() || listeners.isEmpty()) return
        for (listener in listeners) {
            try {
                listener.onObservations(observations)
            } catch (_: Throwable) {
            }
        }
    }
}

data class TapDeviceInfo(
    val devicePath: String,
    val deviceName: String,
    val vendorId: String,
    val productId: String,
) {
    val deviceKey: String get() = "$vendorId:$productId"
}

/**
 * Translates decoded DualSense controls into rosebutton `native-tap` observations for `/events`.
 * Buttons and touch contacts emit EV_KEY press/release edges; analog controls emit EV_ABS samples
 * with a small deadband against the last emitted value and the page correlator's ~30 Hz per-control
 * cadence so a 250 Hz USB stream cannot flood the rosebutton session. The first report after start
 * or device reconnect is only a silent baseline, like opening an evdev node (state already held
 * before connect emits no edge).
 *
 * Encoder state is shared by all SSE subscribers and advances on every input report (with
 * `collect = false` when nobody is listening), so a new subscriber never resets the baseline or
 * packet sequence for existing subscribers. `packet` is monotonic for the process lifetime and
 * `epoch` increments on device reconnect, keeping `obsId` unique across reconnects.
 *
 * Timestamps are `System.nanoTime` (CLOCK_MONOTONIC) at APK decode time, not kernel evdev reads;
 * `stage` is therefore "unknown" (rosebutton's client restamps native-tap to "kernel" itself).
 */
class TapObservationEncoder {
    private var previousControls: Map<String, Any?>? = null
    private var packet: Long = 0
    private var epoch: Int = 1
    private val lastAxisUs = HashMap<String, Long>()
    private val lastEmittedAxis = HashMap<String, Double>()

    /** Full reset for unit tests / a fresh process; a live page never needs this on reconnect. */
    fun reset() {
        previousControls = null
        packet = 0
        epoch = 1
        lastAxisUs.clear()
        lastEmittedAxis.clear()
    }

    /** USB detach/reattach: drop the held-control baseline and move to a new epoch. */
    fun deviceReconnected() {
        previousControls = null
        epoch += 1
        lastAxisUs.clear()
        lastEmittedAxis.clear()
    }

    fun encode(
        input: DecodedInput,
        timeUs: Long,
        device: TapDeviceInfo,
        collect: Boolean = true,
    ): List<LinkedHashMap<String, Any?>> {
        if (input.audioVariant) return emptyList()
        val controls = input.controls
        val previous = previousControls
        // Decoded controls are never mutated after decoding, so the reference is a safe baseline.
        previousControls = controls
        if (previous == null) {
            for ((control, raw) in controls) {
                if (AXIS.containsKey(control)) {
                    val value = (raw as? Number)?.toDouble()
                    if (value != null && value.isFinite()) lastEmittedAxis[control] = value
                }
            }
            packet += 1
            return emptyList()
        }
        val framePacket = packet
        val observations = if (collect) ArrayList<LinkedHashMap<String, Any?>>() else null
        for ((control, raw) in controls) {
            val digital = DIGITAL[control]
            if (digital != null) {
                val now = (raw as? Number)?.toInt() ?: 0
                val before = (previous[control] as? Number)?.toInt() ?: 0
                if (now != before && observations != null) {
                    observations.add(event(device, framePacket, timeUs, digital, control, now))
                }
                continue
            }
            val axis = AXIS[control] ?: continue
            val now = (raw as? Number)?.toDouble() ?: continue
            if (!now.isFinite()) continue
            val lastValue = lastEmittedAxis[control]
            if (lastValue != null && Math.abs(now - lastValue) < AXIS_DEADBAND) continue
            val lastTime = lastAxisUs[control]
            if (lastTime != null && timeUs - lastTime < AXIS_MIN_INTERVAL_US) continue
            // Only update the emitted reference on a real emission so a throttled move is retried
            // on the next report instead of being absorbed into the baseline.
            lastEmittedAxis[control] = now
            lastAxisUs[control] = timeUs
            if (observations != null) {
                observations.add(sample(device, framePacket, timeUs, axis, control, now))
            }
        }
        // Decoder variants differ in which digital controls exist (BT-only edge/paddle bits):
        // a held control that disappears releases instead of sticking in the page's state.
        for ((control, raw) in previous) {
            if (controls.containsKey(control)) continue
            val digital = DIGITAL[control] ?: continue
            val before = (raw as? Number)?.toInt() ?: 0
            if (before != 0 && observations != null) {
                observations.add(event(device, framePacket, timeUs, digital, control, 0))
            }
        }
        packet += 1
        return observations ?: emptyList()
    }

    private fun baseMap(
        device: TapDeviceInfo,
        packet: Long,
        timeUs: Long,
        mapping: Pair<Int, String>,
        control: String,
        value: Any,
    ): LinkedHashMap<String, Any?> {
        val type = if (value is Double) EV_ABS else EV_KEY
        val code = mapping.first
        val codeName = mapping.second
        val key = type == EV_KEY
        return Json.obj(
            "schema" to BridgeProtocol.OBSERVATION_SCHEMA,
            "kind" to if (key) "event" else "sample",
            "obsId" to "apk:${device.deviceKey}:$epoch:$packet:$type:$code",
            "channel" to "native-tap",
            "sessionId" to "native",
            "deviceKey" to device.deviceKey,
            "epoch" to epoch,
            "seq" to packet,
            "arrivalIndex" to 0,
            "t" to Json.obj("domain" to "mono", "value" to timeUs, "unit" to "us"),
            "stage" to "unknown",
            "data" to Json.obj(
                "devicePath" to device.devicePath,
                "deviceName" to device.deviceName,
                "vendorId" to device.vendorId,
                "productId" to device.productId,
                "type" to type,
                "typeName" to if (key) "EV_KEY" else "EV_ABS",
                "code" to code,
                "codeName" to codeName,
                "value" to value,
                "packet" to packet,
                "timeUs" to timeUs,
                "clockDomain" to "mono",
                "control" to control,
            ),
        )
    }

    private fun event(
        device: TapDeviceInfo,
        packet: Long,
        timeUs: Long,
        mapping: Pair<Int, String>,
        control: String,
        value: Int,
    ): LinkedHashMap<String, Any?> = baseMap(device, packet, timeUs, mapping, control, value)

    private fun sample(
        device: TapDeviceInfo,
        packet: Long,
        timeUs: Long,
        mapping: Pair<Int, String>,
        control: String,
        value: Double,
    ): LinkedHashMap<String, Any?> = baseMap(device, packet, timeUs, mapping, control, value)

    private companion object {
        const val EV_KEY = 1
        const val EV_ABS = 3
        const val AXIS_DEADBAND = 0.004
        const val AXIS_MIN_INTERVAL_US = 33_000L

        /** APK control id -> (Linux evdev code, codeName); controls use rosebutton's canonical ids. */
        val DIGITAL: Map<String, Pair<Int, String>> = mapOf(
            "face.bottom" to (304 to "BTN_SOUTH"),
            "face.right" to (305 to "BTN_EAST"),
            "face.top" to (307 to "BTN_NORTH"),
            "face.left" to (308 to "BTN_WEST"),
            "shoulder.l1" to (310 to "BTN_TL"),
            "shoulder.r1" to (311 to "BTN_TR"),
            "trigger.l2" to (312 to "BTN_TL2"),
            "trigger.r2" to (313 to "BTN_TR2"),
            "meta.create" to (314 to "BTN_SELECT"),
            "meta.options" to (315 to "BTN_START"),
            "meta.ps" to (316 to "BTN_MODE"),
            "stick.l3" to (317 to "BTN_THUMBL"),
            "stick.r3" to (318 to "BTN_THUMBR"),
            "touchpad.click" to (272 to "BTN_LEFT"),
            "mute" to (248 to "KEY_MICMUTE"),
            "dpad.up" to (544 to "BTN_DPAD_UP"),
            "dpad.down" to (545 to "BTN_DPAD_DOWN"),
            "dpad.left" to (546 to "BTN_DPAD_LEFT"),
            "dpad.right" to (547 to "BTN_DPAD_RIGHT"),
            "edge.fn1" to (704 to "BTN_TRIGGER_HAPPY1"),
            "edge.fn2" to (705 to "BTN_TRIGGER_HAPPY2"),
            "edge.paddle.left" to (706 to "BTN_TRIGGER_HAPPY3"),
            "edge.paddle.right" to (707 to "BTN_TRIGGER_HAPPY4"),
            "touch.0.active" to (330 to "BTN_TOUCH"),
            "touch.1.active" to (333 to "BTN_TOOL_DOUBLETAP"),
        )

        val AXIS: Map<String, Pair<Int, String>> = mapOf(
            "axis.lx" to (0 to "ABS_X"),
            "axis.ly" to (1 to "ABS_Y"),
            "trigger.l2.value" to (2 to "ABS_Z"),
            "axis.rx" to (3 to "ABS_RX"),
            "axis.ry" to (4 to "ABS_RY"),
            "trigger.r2.value" to (5 to "ABS_RZ"),
        )
    }
}
