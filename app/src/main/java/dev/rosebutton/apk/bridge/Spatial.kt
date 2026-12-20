package dev.rosebutton.apk.bridge

import java.math.BigDecimal
import java.math.RoundingMode

/**
 * Pure-JVM `rb_spatial` snapshot builder.
 *
 * The base snapshot fields and one-line text mirror rosebutton-agent `src/spatial/{index.ts,geometry.ts}`
 * and `src/pad/format.ts` exactly (all 39 committed fixtures). Additive motion-derived fields live only
 * under `extensions`; they never appear in the text line.
 */
object SpatialComputer {
    const val STICK_DEADZONE = 0.2
    const val TOUCH_PANEL_WIDTH = 1920
    const val TOUCH_PANEL_HEIGHT = 1080
    const val MAX_TEXT_CHARS = 600
    const val STALE_AFTER_MS = 1000.0
    const val MAX_INTEGRATION_DT_SECONDS = 0.05
    private const val MAX_INTEGRATION_DT_TICKS = 150_000L

    private val SECTOR_DIRECTIONS = arrayOf(
        "right", "up-right", "up", "up-left", "left", "down-left", "down", "down-right",
    )

    private val TOUCH_ZONES = arrayOf(
        arrayOf("top-left", "top", "top-right"),
        arrayOf("left", "center", "right"),
        arrayOf("bottom-left", "bottom", "bottom-right"),
    )

    /**
     * JS `Math.round` (ties toward +infinity) clamped to 20..2000 ms. Non-finite/null input defaults
     * to 200. Clamps in the Double domain before converting to Int so huge values cannot overflow.
     */
    fun clampWindow(windowMs: Double?): Int {
        if (windowMs == null || !windowMs.isFinite()) return Physics.DEFAULT_WINDOW_MS
        val rounded = Math.floor(windowMs + 0.5)
        if (rounded <= Physics.MIN_WINDOW_MS.toDouble()) return Physics.MIN_WINDOW_MS
        if (rounded >= Physics.MAX_WINDOW_MS.toDouble()) return Physics.MAX_WINDOW_MS
        return rounded.toInt()
    }

    /** Simple/audio-variant frames carry no IMU or zero timestamps and must not drive spatial output. */
    fun isUsableInput(input: DecodedInput?): Boolean {
        if (input == null) return false
        if (input.decoder == "dualsense-bt-simple-0x01") return false
        if (input.audioVariant) return false
        if (input.sensorTimestamp == 0L) return false
        return true
    }

    /** 8-way direction from x right / y up; deadzone 0.2 inclusive; 22.5-degree boundaries half-open. */
    fun directionOf(x: Double, y: Double, magnitude: Double = Math.hypot(x, y)): String {
        if (!x.isFinite() || !y.isFinite() || !magnitude.isFinite()) return "none"
        if (magnitude <= STICK_DEADZONE) return "none"
        val sector = Math.floor((Math.atan2(y, x) + Math.PI / 8.0) / (Math.PI / 4.0) + 1e-12).toInt()
        val idx = ((sector % 8) + 8) % 8
        return SECTOR_DIRECTIONS[idx]
    }

    fun stickState(xIn: Double, yIn: Double): LinkedHashMap<String, Any?> {
        val x = cleanZero(xIn)
        val y = cleanZero(yIn)
        if (!x.isFinite() || !y.isFinite()) {
            return Json.obj("dir" to "none", "magnitude" to 0.0, "x" to 0.0, "y" to 0.0)
        }
        val magnitude = Math.hypot(x, y)
        return Json.obj(
            "dir" to directionOf(x, y, magnitude),
            "magnitude" to Math.min(1.0, magnitude),
            "x" to x,
            "y" to y,
        )
    }

    fun dpadDirection(dpad: DpadState): String {
        if (dpad.up && dpad.right) return "up-right"
        if (dpad.up && dpad.left) return "up-left"
        if (dpad.down && dpad.right) return "down-right"
        if (dpad.down && dpad.left) return "down-left"
        if (dpad.up) return "up"
        if (dpad.down) return "down"
        if (dpad.left) return "left"
        if (dpad.right) return "right"
        return "none"
    }

    /** Nav priority: d-pad, then left stick, then right stick, then none. */
    fun navDirection(dpadDir: String, leftDir: String, rightDir: String): String {
        if (dpadDir != "none") return dpadDir
        if (leftDir != "none") return leftDir
        if (rightDir != "none") return rightDir
        return "none"
    }

    /** Touch coordinates on the 1920x1080 panel from the top-left; 3x3 grid clamped to 0..2. */
    fun touchInfo(slot: Int, id: Int, rawX: Int, rawY: Int): LinkedHashMap<String, Any?> {
        val normX = rawX.toDouble() / TOUCH_PANEL_WIDTH
        val normY = rawY.toDouble() / TOUCH_PANEL_HEIGHT
        val cellX = Math.floorDiv(rawX.toLong() * 3L, TOUCH_PANEL_WIDTH.toLong()).coerceIn(0L, 2L).toInt()
        val cellY = Math.floorDiv(rawY.toLong() * 3L, TOUCH_PANEL_HEIGHT.toLong()).coerceIn(0L, 2L).toInt()
        return Json.obj(
            "slot" to slot,
            "id" to id,
            "raw_x" to rawX,
            "raw_y" to rawY,
            "norm_x" to normX,
            "norm_y" to normY,
            "cell_x" to cellX,
            "cell_y" to cellY,
            "zone" to TOUCH_ZONES[cellY][cellX],
        )
    }

    /** JS-style fixed decimal formatting (exact binary double rounding, negative zero normalized). */
    fun fixed(value: Double, digits: Int): String {
        if (value.isNaN()) return "NaN"
        if (value == Double.POSITIVE_INFINITY) return "Infinity"
        if (value == Double.NEGATIVE_INFINITY) return "-Infinity"
        val rounded = BigDecimal(value).setScale(digits, RoundingMode.HALF_UP)
        if (rounded.signum() == 0) return BigDecimal.ZERO.setScale(digits).toPlainString()
        return rounded.toPlainString()
    }

    /**
     * Trapezoidal integral of calibrated gyro yaw rate (axis 1, deg/s) over sample timestamps.
     * Intervals that are non-forward (duplicate/regression, dtTicks <= 0) or longer than
     * [MAX_INTEGRATION_DT_SECONDS] (0.05 s = 150000 ticks) are skipped, matching JS
     * `sensorTimeStep` / `DEFAULT_MAX_INTEGRATION_DT_SECONDS`.
     */
    fun yawDeltaDeg(samples: List<MotionSample>): Double {
        if (samples.size < 2) return 0.0
        var yaw = 0.0
        for (i in 1 until samples.size) {
            val dtTicks = (samples[i].sensorTicks - samples[i - 1].sensorTicks) and 0xFFFFFFFFL
            if (dtTicks <= 0L || dtTicks > MAX_INTEGRATION_DT_TICKS) continue
            val dt = dtTicks.toDouble() / Physics.SENSOR_TICKS_PER_SECOND
            yaw += 0.5 * (samples[i - 1].gyroDps[1] + samples[i].gyroDps[1]) * dt
        }
        return cleanZero(yaw)
    }

    /**
     * Age of the newest sample (by [MotionSample.timeMs]) relative to [nowMs] in milliseconds.
     * Non-finite per-sample timestamps are ignored (matching JS `sampleAgeMs`); returns null when
     * [samples] is empty, [nowMs] is non-finite, or no sample has a finite timestamp.
     * Negative/skewed ages are returned as-is (and are not stale).
     */
    fun sampleAgeMs(samples: List<MotionSample>, nowMs: Double): Double? {
        if (samples.isEmpty() || !nowMs.isFinite()) return null
        var newest = Double.NEGATIVE_INFINITY
        for (sample in samples) {
            if (!sample.timeMs.isFinite()) continue
            if (sample.timeMs > newest) newest = sample.timeMs
        }
        if (!newest.isFinite()) return null
        return cleanZero(nowMs - newest)
    }

    /** True when the sample age exceeds [maxAgeMs] (`age > maxAgeMs`); empty/non-finite is not stale. */
    fun isStale(samples: List<MotionSample>, nowMs: Double, maxAgeMs: Double = STALE_AFTER_MS): Boolean {
        val age = sampleAgeMs(samples, nowMs)
        return age != null && age > maxAgeMs
    }

    /**
     * Orientation quaternion `[w, x, y, z]` from legacy pose pitch/roll with zero reference yaw.
     * Convention: `R = R_x(pitch) * R_z(roll)` (pitch about +X nose-up, roll about +Z right-side-up),
     * so `q = q_x(pitch) (x) q_z(roll)`, renormalized. Pure pitch shows up in x, pure roll in z.
     * Derived from the legacy pose projection (not gravity re-alignment for combined tilts); yaw
     * is not integrated into the quaternion.
     */
    fun orientationQuaternion(pitchDeg: Double, rollDeg: Double): List<Double> {
        val hp = Math.toRadians(pitchDeg) / 2.0
        val hr = Math.toRadians(rollDeg) / 2.0
        val cp = Math.cos(hp)
        val sp = Math.sin(hp)
        val cr = Math.cos(hr)
        val sr = Math.sin(hr)
        val w = cp * cr
        val x = sp * cr
        val y = -sp * sr
        val z = cp * sr
        val norm = Math.hypot(Math.hypot(w, x), Math.hypot(y, z))
        if (!norm.isFinite() || norm == 0.0) return listOf(1.0, 0.0, 0.0, 0.0)
        return listOf(cleanZero(w / norm), cleanZero(x / norm), cleanZero(y / norm), cleanZero(z / norm))
    }

    /**
     * Build the rb_spatial snapshot from the latest decoded input + motion window.
     * Returns null when the input is missing/unusable (simple BT, audio variant, zero timestamp),
     * when the sample window is empty, or when [nowMs] is supplied and the newest sample (by
     * [MotionSample.timeMs]) is older than [maxAgeMs] (staleness, which callers/route turn into
     * E_NO_DATA). BridgeRuntime must pass `nowMs().toDouble()` to enable the wall-clock guard;
     * the default null [nowMs] bypasses it for JS parity and goldens.
     */
    fun snapshot(
        input: DecodedInput?,
        samples: List<MotionSample>,
        windowMs: Int = Physics.DEFAULT_WINDOW_MS,
        nowMs: Double? = null,
        maxAgeMs: Double = STALE_AFTER_MS,
    ): LinkedHashMap<String, Any?>? {
        if (!isUsableInput(input) || samples.isEmpty()) return null
        if (nowMs != null && isStale(samples, nowMs, maxAgeMs)) return null
        return snapshotInternal(input!!, samples, clampWindow(windowMs.toDouble()))
    }

    /**
     * Nullable Double-window overload: clamps safely in the Double domain before Int conversion.
     * [nowMs]/[maxAgeMs] apply the same staleness guard (null snapshot -> E_NO_DATA) as above.
     */
    fun snapshot(
        input: DecodedInput?,
        samples: List<MotionSample>,
        windowMs: Double?,
        nowMs: Double? = null,
        maxAgeMs: Double = STALE_AFTER_MS,
    ): LinkedHashMap<String, Any?>? {
        if (!isUsableInput(input) || samples.isEmpty()) return null
        if (nowMs != null && isStale(samples, nowMs, maxAgeMs)) return null
        return snapshotInternal(input!!, samples, clampWindow(windowMs))
    }

    private fun snapshotInternal(
        input: DecodedInput,
        samples: List<MotionSample>,
        windowMs: Int,
    ): LinkedHashMap<String, Any?> {
        val stats = Physics.windowStats(samples)
        val pose = Physics.pitchRollDeg(stats.accelMeanG)
        val upY = if (stats.accelMagnitudeG == 0.0) 0.0 else stats.accelMeanG[1] / stats.accelMagnitudeG
        val left = stickState(input.lx, input.lyUp)
        val right = stickState(input.rx, input.ryUp)
        val dpad = dpadDirection(input.dpad)
        val nav = navDirection(dpad, left["dir"] as String, right["dir"] as String)
        val touches = ArrayList<LinkedHashMap<String, Any?>>()
        for ((slot, point) in input.touchSlots.withIndex()) {
            if (point.active) touches.add(touchInfo(slot, point.id, point.x, point.y))
        }
        val tiltFromFlat = if (stats.accelMagnitudeG == 0.0) {
            0.0
        } else {
            val ratio = stats.accelMeanG[1] / stats.accelMagnitudeG
            val clamped = if (ratio < -1.0) -1.0 else if (ratio > 1.0) 1.0 else ratio
            cleanZero(Math.toDegrees(Math.acos(clamped)))
        }
        val extensions = Json.obj(
            "tilt_from_flat_deg" to tiltFromFlat,
            "yaw_delta_deg" to yawDeltaDeg(samples),
            "orientation_quaternion" to orientationQuaternion(pose.pitchDeg, pose.rollDeg),
            "motion_magnitude_g" to stats.accelMagnitudeG,
            "rotation_magnitude_dps" to stats.gyroMagnitudeDps,
        )
        return Json.obj(
            "window_ms" to windowMs,
            "transport" to input.transport,
            "rate_hz" to stats.rateHz,
            "reports" to stats.count,
            "pose" to Json.obj(
                "pitch_deg" to pose.pitchDeg,
                "roll_deg" to pose.rollDeg,
                "tilt" to Physics.tiltWords(pose.pitchDeg, pose.rollDeg, upY),
            ),
            "nav" to nav,
            "sticks" to Json.obj("left" to left, "right" to right),
            "dpad" to dpad,
            "touches" to touches,
            "extensions" to extensions,
        )
    }

    /** Exact rb_spatial one-line text (extensions stay JSON-only). Capped to MAX_TEXT_CHARS code units. */
    fun formatText(snapshot: Map<String, Any?>): String {
        val pose = snapshot["pose"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val sticks = snapshot["sticks"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val left = sticks["left"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val right = sticks["right"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val touches = snapshot["touches"] as? List<*> ?: emptyList<Any?>()
        val touchText = if (touches.isEmpty()) {
            "touch none"
        } else {
            "touch " + touches.joinToString(";") { entry ->
                val t = entry as? Map<*, *> ?: emptyMap<String, Any?>()
                val normX = fixed(numberOf(t["norm_x"]), 3)
                val normY = fixed(numberOf(t["norm_y"]), 3)
                "${textOf(t["slot"])}:${textOf(t["id"])}@${textOf(t["raw_x"])},${textOf(t["raw_y"])} " +
                    "norm $normX,$normY cell ${textOf(t["cell_x"])},${textOf(t["cell_y"])} ${textOf(t["zone"])}"
            }
        }
        val line = listOf(
            "space ${jsRoundText(numberOf(snapshot["rate_hz"]))} Hz, ${textOf(snapshot["reports"])} reports",
            "pose pitch ${fixed(numberOf(pose["pitch_deg"]), 2)} roll ${fixed(numberOf(pose["roll_deg"]), 2)} deg",
            "tilt ${textOf(pose["tilt"])}",
            "nav ${textOf(snapshot["nav"])}",
            "sticks L ${textOf(left["dir"])} ${fixed(numberOf(left["magnitude"]), 2)} " +
                "(${fixed(numberOf(left["x"]), 2)},${fixed(numberOf(left["y"]), 2)}) " +
                "R ${textOf(right["dir"])} ${fixed(numberOf(right["magnitude"]), 2)} " +
                "(${fixed(numberOf(right["x"]), 2)},${fixed(numberOf(right["y"]), 2)})",
            "dpad ${textOf(snapshot["dpad"])}",
            touchText,
        ).joinToString(" | ")
        return capText(line)
    }

    /** {ok:true,text,spatial} response map. */
    fun response(snapshot: Map<String, Any?>): LinkedHashMap<String, Any?> =
        Json.obj("ok" to true, "text" to formatText(snapshot), "spatial" to snapshot)

    private fun cleanZero(v: Double): Double = if (v == 0.0) 0.0 else v

    private fun numberOf(value: Any?): Double = when (value) {
        is Number -> value.toDouble()
        else -> Double.NaN
    }

    private fun jsRoundText(value: Double): String {
        if (value.isNaN()) return "NaN"
        if (value == Double.POSITIVE_INFINITY) return "Infinity"
        if (value == Double.NEGATIVE_INFINITY) return "-Infinity"
        if (value >= 0.0 && value < 0.5) return "0"
        if (value < 0.0 && value >= -0.5) return "0"
        val rounded = Math.floor(value + 0.5)
        if (rounded == 0.0) return "0"
        if (Math.abs(rounded) < 1e21) return BigDecimal(rounded).toBigInteger().toString()
        return rounded.toString()
    }

    private fun textOf(value: Any?): String = when (value) {
        null -> "null"
        is Double -> {
            if (value.isNaN()) "NaN"
            else if (value == Double.POSITIVE_INFINITY) "Infinity"
            else if (value == Double.NEGATIVE_INFINITY) "-Infinity"
            else if (value == Math.floor(value) && Math.abs(value) < 1e21) BigDecimal(value).toBigInteger().toString()
            else value.toString()
        }
        is Float -> textOf(value.toDouble())
        else -> value.toString()
    }

    private fun capText(text: String): String {
        if (text.length <= MAX_TEXT_CHARS) return text
        val limit = MAX_TEXT_CHARS - 1
        val out = StringBuilder(MAX_TEXT_CHARS)
        var i = 0
        while (i < text.length) {
            val codePoint = text.codePointAt(i)
            val chars = Character.charCount(codePoint)
            if (out.length + chars > limit) break
            out.appendCodePoint(codePoint)
            i += chars
        }
        return out.append('\u2026').toString()
    }
}
