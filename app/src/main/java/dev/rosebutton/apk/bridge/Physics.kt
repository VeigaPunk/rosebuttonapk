package dev.rosebutton.apk.bridge

data class MotionSample(
    val sensorTicks: Long,
    val gyroDps: DoubleArray,
    val accelG: DoubleArray,
    val timeMs: Double = 0.0,
)

data class WindowStats(
    val count: Int,
    val rateHz: Double,
    val gyroMeanDps: DoubleArray,
    val gyroMagnitudeDps: Double,
    val accelMeanG: DoubleArray,
    val accelMagnitudeG: Double,
    val accelVarianceG2: Double,
    val still: Boolean,
)

data class PitchRoll(val pitchDeg: Double, val rollDeg: Double)

object Physics {
    const val SENSOR_TICKS_PER_SECOND = 3_000_000.0
    const val STILL_GYRO_DPS = 1.0
    const val STILL_ACCEL_VARIANCE_G2 = 0.001
    const val DEFAULT_WINDOW_MS = 200
    const val MIN_WINDOW_MS = 20
    const val MAX_WINDOW_MS = 2000
    private const val TILT_DEAD_ZONE_DEG = 15.0
    private const val TILT_ON_SIDE_DEG = 60.0
    private const val TILT_UPSIDE_DOWN_UP_Y = -0.7
    private const val TILT_TIE_EPSILON_DEG = 1e-6
    private const val SOUTH_POLE_EPSILON = 1e-9

    fun clampWindow(windowMs: Double?): Int {
        if (windowMs == null || windowMs.isNaN() || windowMs.isInfinite()) return DEFAULT_WINDOW_MS
        val clamped = Math.min(MAX_WINDOW_MS.toDouble(), Math.max(MIN_WINDOW_MS.toDouble(), windowMs))
        return Math.round(clamped).toInt()
    }

    fun windowStats(samples: List<MotionSample>): WindowStats {
        require(samples.isNotEmpty()) { "windowStats needs at least one sample" }
        val n = samples.size
        var gx = 0.0
        var gy = 0.0
        var gz = 0.0
        var ax = 0.0
        var ay = 0.0
        var az = 0.0
        var accelSquare = 0.0
        for (s in samples) {
            gx += s.gyroDps[0]
            gy += s.gyroDps[1]
            gz += s.gyroDps[2]
            ax += s.accelG[0]
            ay += s.accelG[1]
            az += s.accelG[2]
            accelSquare += s.accelG[0] * s.accelG[0] + s.accelG[1] * s.accelG[1] + s.accelG[2] * s.accelG[2]
        }
        val gyroMean = doubleArrayOf(gx / n, gy / n, gz / n)
        val accelMean = doubleArrayOf(ax / n, ay / n, az / n)
        val variance = Math.max(
            0.0,
            accelSquare / n - (accelMean[0] * accelMean[0] + accelMean[1] * accelMean[1] + accelMean[2] * accelMean[2]),
        )
        val first = samples.first().sensorTicks
        val last = samples.last().sensorTicks
        val spanTicks = (last - first) and 0xFFFFFFFFL
        val rateHz = if (n > 1 && spanTicks > 0) ((n - 1) * SENSOR_TICKS_PER_SECOND) / spanTicks else 0.0
        val gyroMag = Math.hypot(Math.hypot(gyroMean[0], gyroMean[1]), gyroMean[2])
        val accelMag = Math.hypot(Math.hypot(accelMean[0], accelMean[1]), accelMean[2])
        return WindowStats(
            count = n,
            rateHz = rateHz,
            gyroMeanDps = gyroMean,
            gyroMagnitudeDps = gyroMag,
            accelMeanG = accelMean,
            accelMagnitudeG = accelMag,
            accelVarianceG2 = variance,
            still = gyroMag < STILL_GYRO_DPS && variance < STILL_ACCEL_VARIANCE_G2,
        )
    }

    fun pitchRollDeg(accelG: DoubleArray): PitchRoll {
        val x = accelG[0]
        val y = accelG[1]
        val z = accelG[2]
        require(x.isFinite() && y.isFinite() && z.isFinite()) { "gravity vector components must be finite" }
        val r2d = 180.0 / Math.PI
        if (y >= 0) {
            return PitchRoll(
                pitchDeg = cleanZero(Math.atan2(-z, y) * r2d),
                rollDeg = cleanZero(Math.atan2(x, y) * r2d),
            )
        }
        val horizontal = Math.hypot(x, z)
        if (horizontal <= SOUTH_POLE_EPSILON * Math.max(1.0, Math.abs(y))) {
            return PitchRoll(-180.0, 180.0)
        }
        val foldedPitch = Math.atan2(-z, -y) * r2d
        val foldedRoll = Math.atan2(x, -y) * r2d
        val rollDominant = Math.abs(foldedRoll) + TILT_TIE_EPSILON_DEG >= Math.abs(foldedPitch)
        fun pastVertical(folded: Double): Double = if (folded >= 0) 180.0 - folded else -180.0 - folded
        val pf = cleanZero(foldedPitch)
        val rf = cleanZero(foldedRoll)
        return if (rollDominant) {
            PitchRoll(pitchDeg = pf, rollDeg = cleanZero(pastVertical(rf)))
        } else {
            PitchRoll(pitchDeg = cleanZero(pastVertical(pf)), rollDeg = rf)
        }
    }

    private fun cleanZero(v: Double): Double = if (v == 0.0) 0.0 else v

    fun tiltWords(pitchDeg: Double, rollDeg: Double, upY: Double): String {
        require(pitchDeg.isFinite() && rollDeg.isFinite() && upY.isFinite()) {
            "tilt classification needs finite pitch, roll and upY"
        }
        fun angle(v: Double): String = "${Math.round(Math.abs(v))} deg"
        if (upY <= TILT_UPSIDE_DOWN_UP_Y) return "upside down"
        val absPitch = Math.abs(pitchDeg)
        val absRoll = Math.abs(rollDeg)
        if (absPitch <= TILT_DEAD_ZONE_DEG && absRoll <= TILT_DEAD_ZONE_DEG) return "flat face up"
        if (absRoll + TILT_TIE_EPSILON_DEG >= absPitch) {
            if (absRoll + TILT_TIE_EPSILON_DEG >= TILT_ON_SIDE_DEG) return "on its side ${angle(rollDeg)}"
            return if (rollDeg >= 0) "tilted right ${angle(rollDeg)}" else "tilted left ${angle(rollDeg)}"
        }
        return if (pitchDeg > 0) "nose up ${angle(pitchDeg)}" else "nose down ${angle(pitchDeg)}"
    }

    /** Build the contract `physics` view from a non-empty sample window. */
    fun view(samples: List<MotionSample>, windowMs: Int = DEFAULT_WINDOW_MS): LinkedHashMap<String, Any?> {
        val clampedWindow = clampWindow(windowMs.toDouble())
        val stats = windowStats(samples)
        val pose = pitchRollDeg(stats.accelMeanG)
        val upY = if (stats.accelMagnitudeG == 0.0) 0.0 else stats.accelMeanG[1] / stats.accelMagnitudeG
        val tilt = tiltWords(pose.pitchDeg, pose.rollDeg, upY)
        val derived = Json.obj(
            "vertical_g" to stats.accelMeanG[1],
            "lateral_g" to stats.accelMeanG[0],
            "fore_aft_g" to stats.accelMeanG[2],
            "pitch_rate_dps" to stats.gyroMeanDps[0],
            "yaw_rate_dps" to stats.gyroMeanDps[1],
            "roll_rate_dps" to stats.gyroMeanDps[2],
            "motion_energy_g2" to stats.accelVarianceG2,
            "angular_energy_dps2" to stats.gyroMagnitudeDps * stats.gyroMagnitudeDps,
        )
        return Json.obj(
            "window_ms" to clampedWindow,
            "count" to stats.count,
            "rate_hz" to stats.rateHz,
            "still" to stats.still,
            "accel_g" to stats.accelMeanG.toList(),
            "accel_magnitude_g" to stats.accelMagnitudeG,
            "accel_variance_g2" to stats.accelVarianceG2,
            "gyro_dps" to stats.gyroMeanDps.toList(),
            "gyro_magnitude_dps" to stats.gyroMagnitudeDps,
            "pitch_deg" to pose.pitchDeg,
            "roll_deg" to pose.rollDeg,
            "tilt" to tilt,
            "derived_axes" to derived,
        )
    }
}

/** Rolling physics window keyed by the device sensor timestamp (3 MHz ticks, 32-bit wrap tolerant). */
class PhysicsWindow(windowMs: Int = Physics.DEFAULT_WINDOW_MS) {
    var windowMs: Int = Physics.clampWindow(windowMs.toDouble())
        set(value) {
            field = Physics.clampWindow(value.toDouble())
        }

    private val samples = ArrayDeque<MotionSample>()

    @Synchronized
    fun clear() = samples.clear()

    @Synchronized
    fun add(sample: MotionSample) {
        if (samples.isNotEmpty()) {
            val delta = (sample.sensorTicks - samples.last().sensorTicks) and 0xFFFFFFFFL
            if (delta > 0x80000000L) return
        }
        samples.addLast(sample)
        val newest = sample.sensorTicks
        val maxTicks = windowMs.toLong() * 3000L
        while (samples.size > 1) {
            val oldest = samples.first()
            val elapsed = (newest - oldest.sensorTicks) and 0xFFFFFFFFL
            if (elapsed > maxTicks) samples.removeFirst() else break
        }
        while (samples.size > MAX_SAMPLES) samples.removeFirst()
    }

    @Synchronized
    fun snapshot(): List<MotionSample> = samples.toList()

    @Synchronized
    fun count(): Int = samples.size

    @Synchronized
    fun view(): LinkedHashMap<String, Any?>? {
        if (samples.isEmpty()) return null
        return Physics.view(samples.toList(), windowMs)
    }

    companion object {
        const val MAX_SAMPLES = 4096
    }
}
