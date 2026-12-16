package dev.rosebutton.apk.bridge

/** omegag Linux touchpad cursor algorithm: speed EMA, 0.35x..1.6x gain, fractional carry, click suppression. */
class TouchpadPointer(
    var enabled: Boolean = true,
    var sensitivity: Double = 1.0,
    var acceleration: Boolean = true,
) {
    private var hasPrev = false
    private var prevSlot = -1
    private var prevX = 0
    private var prevY = 0
    private var suppressionFrames = 0
    private var accelX = 0.0
    private var accelY = 0.0
    private var touchSpeed = 0.0
    private var touchLastMs: Double? = null

    fun configure(enabled: Boolean, sensitivity: Double, acceleration: Boolean) {
        this.enabled = enabled
        this.sensitivity = sensitivity
        this.acceleration = acceleration
        reset()
    }

    fun reset() {
        resetMotion()
        suppressionFrames = 0
    }

    private fun resetMotion() {
        hasPrev = false
        prevSlot = -1
        prevX = 0
        prevY = 0
        accelX = 0.0
        accelY = 0.0
        touchSpeed = 0.0
        touchLastMs = null
    }

    fun update(slots: List<TouchPoint>, click: Boolean, nowMs: Double): IntArray {
        if (!enabled) {
            resetMotion()
            suppressionFrames = 0
            return intArrayOf(0, 0)
        }
        if (click) suppressionFrames = 3 else suppressionFrames = Math.max(0, suppressionFrames - 1)

        val slot: Int
        if (hasPrev && prevSlot in slots.indices && slots[prevSlot].active) {
            slot = prevSlot
        } else {
            slot = slots.indexOfFirst { it.active }
            if (slot < 0) {
                resetMotion()
                return intArrayOf(0, 0)
            }
        }
        if (!hasPrev || prevSlot != slot) resetMotion()

        var dx = 0
        var dy = 0
        val point = slots[slot]
        if (hasPrev && prevSlot == slot && suppressionFrames == 0) {
            val rawDx = point.x - prevX
            val rawDy = point.y - prevY
            if (acceleration) {
                val last = touchLastMs
                val dt = if (last != null) (nowMs - last) / 1000.0 else 0.0
                if (dt > 0.0) {
                    val distance = Math.hypot(rawDx.toDouble(), rawDy.toDouble())
                    val speed = distance / dt
                    touchSpeed = if (touchSpeed == 0.0) speed else 0.5 * speed + 0.5 * touchSpeed
                }
                val t = clamp((touchSpeed - 300.0) / (4000.0 - 300.0), 0.0, 1.0)
                val smoothstep = t * t * (3.0 - 2.0 * t)
                val gain = sensitivity * (0.35 + 1.25 * smoothstep)
                accelX += rawDx * gain
                accelY += rawDy * gain
                dx = trunc(accelX)
                dy = trunc(accelY)
                accelX -= dx
                accelY -= dy
            } else {
                dx = trunc(rawDx * sensitivity)
                dy = trunc(rawDy * sensitivity)
            }
        }
        prevSlot = slot
        prevX = point.x
        prevY = point.y
        hasPrev = true
        touchLastMs = nowMs
        return intArrayOf(dx, dy)
    }

    private fun trunc(v: Double): Int = if (v >= 0) Math.floor(v).toInt() else Math.ceil(v).toInt()
    private fun clamp(v: Double, lo: Double, hi: Double): Double = Math.max(lo, Math.min(hi, v))
}

/** omegag left-stick cursor: per-axis dead zone, normalized deflection^1.7, fractional f32-style carry. */
class StickMousePointer(
    var enabled: Boolean = true,
    var sensitivity: Double = 7.0,
    var deadZone: Int = 6,
) {
    private var accX = 0.0
    private var accY = 0.0

    fun configure(enabled: Boolean, sensitivity: Double, deadZone: Int) {
        this.enabled = enabled
        this.sensitivity = sensitivity
        this.deadZone = deadZone
        accX = 0.0
        accY = 0.0
    }

    fun update(lx: Int, ly: Int): IntArray {
        if (!enabled) return intArrayOf(0, 0)
        var dxRaw = lx - 128
        var dyRaw = ly - 128
        if (Math.abs(dxRaw) < deadZone) dxRaw = 0
        if (Math.abs(dyRaw) < deadZone) dyRaw = 0
        if (dxRaw == 0 && dyRaw == 0) {
            accX = 0.0
            accY = 0.0
            return intArrayOf(0, 0)
        }
        val nx = clamp(dxRaw / 127.0, -1.0, 1.0)
        val ny = clamp(dyRaw / 127.0, -1.0, 1.0)
        accX += curve(nx) * sensitivity
        accY += curve(ny) * sensitivity
        val dx = trunc(accX)
        val dy = trunc(accY)
        if (dx != 0 || dy != 0) {
            accX -= dx
            accY -= dy
            return intArrayOf(dx, dy)
        }
        return intArrayOf(0, 0)
    }

    private fun curve(n: Double): Double {
        val clamped = clamp(n, -1.0, 1.0)
        val magnitude = Math.pow(Math.abs(clamped), 1.7)
        return if (clamped < 0) -magnitude else magnitude
    }

    private fun trunc(v: Double): Int = if (v >= 0) Math.floor(v).toInt() else Math.ceil(v).toInt()
    private fun clamp(v: Double, lo: Double, hi: Double): Double = Math.max(lo, Math.min(hi, v))
}

/** omegag right-stick scroll: per-axis dead zone, 200..30 ms interval gate, 120-unit wheel notches. */
class ScrollPointer(
    var deadZone: Int = 20,
    var sensitivity: Double = 1.0,
    var horizontal: Boolean = true,
) {
    private var lastScrollAtMs: Double? = null

    fun configure(deadZone: Int, sensitivity: Double, horizontal: Boolean) {
        this.deadZone = deadZone
        this.sensitivity = sensitivity
        this.horizontal = horizontal
        lastScrollAtMs = null
    }

    fun update(rx: Int, ry: Int, nowMs: Double): IntArray {
        var dx = rx - 128
        var dy = ry - 128
        if (Math.abs(dx) < deadZone) dx = 0
        if (Math.abs(dy) < deadZone) dy = 0
        if (!horizontal) dx = 0
        if (dx == 0 && dy == 0) {
            lastScrollAtMs = null
            return intArrayOf(0, 0)
        }
        val maxDeflection = Math.min(Math.max(Math.abs(dx), Math.abs(dy)) / 127.0, 1.0)
        val intervalMs = 200L - Math.floor(170.0 * maxDeflection).toLong()
        val last = lastScrollAtMs
        if (last != null && Math.floor(nowMs - last) < intervalMs) return intArrayOf(0, 0)
        val vertical = if (dy == 0) 0 else trunc(clamp(dy / -127.0, -1.0, 1.0) * sensitivity * 120.0)
        val horizontalOut = if (dx == 0) 0 else trunc(clamp(dx / 127.0, -1.0, 1.0) * sensitivity * 120.0)
        if (vertical != 0 || horizontalOut != 0) {
            lastScrollAtMs = nowMs
            return intArrayOf(horizontalOut, vertical)
        }
        return intArrayOf(0, 0)
    }

    private fun trunc(v: Double): Int = if (v >= 0) Math.floor(v).toInt() else Math.ceil(v).toInt()
    private fun clamp(v: Double, lo: Double, hi: Double): Double = Math.max(lo, Math.min(hi, v))
}

/** omegag gyro cursor: [pitch, yaw, roll] deg/s, per-axis dead zone, activation control, fractional carry. */
class GyroPointer(
    var enabled: Boolean = false,
    var sensitivity: Double = 12.0,
    var deadZone: Double = 1.5,
    var invertX: Boolean = false,
    var invertY: Boolean = false,
) {
    private var lastMs: Double? = null
    private var accX = 0.0
    private var accY = 0.0

    fun configure(enabled: Boolean, sensitivity: Double, deadZone: Double, invertX: Boolean, invertY: Boolean) {
        this.enabled = enabled
        this.sensitivity = sensitivity
        this.deadZone = deadZone
        this.invertX = invertX
        this.invertY = invertY
        lastMs = null
        accX = 0.0
        accY = 0.0
    }

    fun update(pitch: Double, yaw: Double, roll: Double, activateDown: Boolean, nowMs: Double): IntArray {
        val active = enabled &&
            ((pitch != 0.0 && Math.abs(pitch) >= deadZone) || (yaw != 0.0 && Math.abs(yaw) >= deadZone)) &&
            activateDown
        if (!active) {
            lastMs = null
            accX = 0.0
            accY = 0.0
            return intArrayOf(0, 0)
        }
        val previous = lastMs
        lastMs = nowMs
        if (previous == null) return intArrayOf(0, 0)
        val dt = (nowMs - previous) / 1000.0
        val yawEff = if (Math.abs(yaw) < deadZone) 0.0 else yaw
        val pitchEff = if (Math.abs(pitch) < deadZone) 0.0 else pitch
        val signX = if (invertX) 1.0 else -1.0
        val signY = if (invertY) -1.0 else 1.0
        accX += yawEff * dt * sensitivity * signX
        accY += pitchEff * dt * sensitivity * signY
        val dx = trunc(accX)
        val dy = trunc(accY)
        if (dx != 0 || dy != 0) {
            accX -= dx
            accY -= dy
            return intArrayOf(dx, dy)
        }
        return intArrayOf(0, 0)
    }

    private fun trunc(v: Double): Int = if (v >= 0) Math.floor(v).toInt() else Math.ceil(v).toInt()
}

/** l2_full/r2_full hysteresis: arm at raw >= 250, re-arm below 230. */
class Hysteresis {
    var down: Boolean = false
        private set

    fun update(raw: Int): Boolean {
        if (raw >= 250) down = true else if (raw < 230) down = false
        return down
    }

    fun reset() {
        down = false
    }
}
