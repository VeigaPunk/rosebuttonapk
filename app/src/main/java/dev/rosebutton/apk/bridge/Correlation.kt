package dev.rosebutton.apk.bridge

data class RumbleSchedule(
    val left: Int,
    val right: Int,
    val cycles: Int,
    val onMs: Int,
    val offMs: Int,
) {
    val cycleMs: Int get() = onMs + offMs
    val totalMs: Int get() = cycles * cycleMs
}

data class StereoPcm(
    val left: DoubleArray,
    val right: DoubleArray,
    val sampleRate: Int,
) {
    val frames: Int get() = Math.min(left.size, right.size)
}

object CorrelationEngine {
    const val HOP_MS = 20.0
    const val WINDOW_MS = 50.0
    const val LAG_MIN_MS = -100
    const val LAG_MAX_MS = 100
    const val LAG_STEP_MS = 5
    const val DRIVE_CONVENTION_NOTE =
        "drive envelope: time-weighted average of normalized motor level (left+right)/510 over each window"
    val MOTION_COMPONENTS = listOf(
        "accel_magnitude_g", "accel_variance_g2", "gyro_magnitude_dps", "pitch_deg", "roll_deg",
    )
    val AUDIO_COMPONENTS = listOf("left_rms", "right_rms", "mid_rms", "side_rms")

    fun pearson(x: DoubleArray, y: DoubleArray): Double {
        val n = Math.min(x.size, y.size)
        if (n < 2) return 0.0
        var sx = 0.0
        var sy = 0.0
        for (i in 0 until n) {
            sx += x[i]
            sy += y[i]
        }
        val mx = sx / n
        val my = sy / n
        var cov = 0.0
        var vx = 0.0
        var vy = 0.0
        for (i in 0 until n) {
            val dx = x[i] - mx
            val dy = y[i] - my
            cov += dx * dy
            vx += dx * dx
            vy += dy * dy
        }
        if (vx <= 0.0 || vy <= 0.0) return 0.0
        val r = cov / Math.sqrt(vx * vy)
        if (!r.isFinite()) return 0.0
        return r.coerceIn(-1.0, 1.0)
    }

    fun scheduleTotalMs(rumble: RumbleSchedule): Int = rumble.cycles * (rumble.onMs + rumble.offMs)

    fun driveAt(rumble: RumbleSchedule, tMs: Double): Double {
        if (rumble.left + rumble.right == 0) return 0.0
        val period = rumble.onMs + rumble.offMs
        if (period <= 0) return 0.0
        val phase = ((tMs % period) + period) % period
        return if (phase < rumble.onMs) 1.0 else 0.0
    }

    /** Time-weighted average of the schedule drive over [t0Ms, t1Ms] clipped to the schedule. */
    fun driveWindowAverage(rumble: RumbleSchedule, t0Ms: Double, t1Ms: Double): Double {
        val totalMs = scheduleTotalMs(rumble).toDouble()
        val a = Math.max(0.0, t0Ms)
        val b = Math.min(totalMs, t1Ms)
        if (!(b > a)) return 0.0
        val level = (rumble.left + rumble.right) / 510.0
        if (level == 0.0) return 0.0
        val period = (rumble.onMs + rumble.offMs).toDouble()
        if (period <= 0.0) return 0.0
        var onMs = 0.0
        val first = Math.max(0, Math.floor(a / period).toInt())
        val last = Math.min(rumble.cycles - 1, Math.floor((b - 1e-9) / period).toInt())
        var c = first
        while (c <= last) {
            val start = c * period
            val end = start + rumble.onMs
            val lo = Math.max(a, start)
            val hi = Math.min(b, end)
            if (hi > lo) onMs += hi - lo
            c++
        }
        return (onMs / (b - a)) * level
    }

    private fun gridCount(totalMs: Double, hopMs: Double): Int =
        Math.max(1, Math.floor(totalMs / hopMs).toInt())

    private fun makeTimes(k: Int, hopMs: Double): DoubleArray = DoubleArray(k) { i -> i * hopMs + hopMs / 2.0 }

    fun driveEnvelope(schedule: RumbleSchedule, hopMs: Double = HOP_MS, windowMs: Double = WINDOW_MS): DoubleArray {
        val totalMs = schedule.totalMs.toDouble()
        val k = gridCount(totalMs, hopMs)
        return DoubleArray(k) { i ->
            driveWindowAverage(schedule, i * hopMs, Math.min(i * hopMs + windowMs, totalMs))
        }
    }

    /** Windowed motion metrics on the hop grid (50 ms window, 20 ms hop). */
    fun motionEnvelopes(
        samples: List<MotionSample>,
        totalMs: Double,
        hopMs: Double = HOP_MS,
        windowMs: Double = WINDOW_MS,
    ): Map<String, DoubleArray> {
        val k = gridCount(totalMs, hopMs)
        val accelMag = DoubleArray(k)
        val accelVar = DoubleArray(k)
        val gyroMag = DoubleArray(k)
        val pitch = DoubleArray(k)
        val roll = DoubleArray(k)
        if (samples.isNotEmpty()) {
            val sorted = samples.sortedBy { it.timeMs }
            var startIdx = 0
            for (i in 0 until k) {
                val t0 = i * hopMs
                val t1 = Math.min(t0 + windowMs, totalMs)
                if (t1 <= t0) continue
                while (startIdx < sorted.size && sorted[startIdx].timeMs < t0) startIdx++
                val windowSamples = ArrayList<MotionSample>()
                var j = startIdx
                while (j < sorted.size && sorted[j].timeMs < t1) {
                    windowSamples.add(sorted[j])
                    j++
                }
                if (windowSamples.isEmpty()) continue
                val stats = Physics.windowStats(windowSamples)
                val pose = Physics.pitchRollDeg(stats.accelMeanG)
                accelMag[i] = stats.accelMagnitudeG
                accelVar[i] = stats.accelVarianceG2
                gyroMag[i] = stats.gyroMagnitudeDps
                pitch[i] = pose.pitchDeg
                roll[i] = pose.rollDeg
            }
        }
        return linkedMapOf(
            "accel_magnitude_g" to accelMag,
            "accel_variance_g2" to accelVar,
            "gyro_magnitude_dps" to gyroMag,
            "pitch_deg" to pitch,
            "roll_deg" to roll,
        )
    }

    /** Stereo RMS envelopes: 50 ms windows at 20 ms hop for left/right/mid/side. */
    fun audioEnvelopes(
        pcm: StereoPcm,
        totalMs: Double,
        hopMs: Double = HOP_MS,
        windowMs: Double = WINDOW_MS,
    ): Map<String, DoubleArray> {
        val k = gridCount(totalMs, hopMs)
        val left = DoubleArray(k)
        val right = DoubleArray(k)
        val mid = DoubleArray(k)
        val side = DoubleArray(k)
        if (pcm.frames > 0 && pcm.sampleRate > 0) {
            val winFrames = Math.max(1, Math.round((windowMs / 1000.0) * pcm.sampleRate).toInt())
            val hopFrames = (hopMs / 1000.0) * pcm.sampleRate
            for (i in 0 until k) {
                val start = Math.round(i * hopFrames).toInt()
                val windowEndMs = Math.min(i * hopMs + windowMs, totalMs)
                val endBySchedule = Math.round((windowEndMs / 1000.0) * pcm.sampleRate).toInt()
                val end = Math.max(start, Math.min(pcm.frames, Math.min(start + winFrames, endBySchedule)))
                val count = end - start
                if (count <= 0) continue
                var sumL = 0.0
                var sumR = 0.0
                var sumM = 0.0
                var sumS = 0.0
                for (j in start until end) {
                    val l = pcm.left[j]
                    val r = pcm.right[j]
                    val m = (l + r) / 2.0
                    val s = (l - r) / 2.0
                    sumL += l * l
                    sumR += r * r
                    sumM += m * m
                    sumS += s * s
                }
                left[i] = Math.sqrt(sumL / count)
                right[i] = Math.sqrt(sumR / count)
                mid[i] = Math.sqrt(sumM / count)
                side[i] = Math.sqrt(sumS / count)
            }
        }
        return linkedMapOf(
            "left_rms" to left,
            "right_rms" to right,
            "mid_rms" to mid,
            "side_rms" to side,
        )
    }

    private fun interpolateAt(times: DoubleArray, values: DoubleArray, t: Double, hopMs: Double): Double? {
        val n = times.size
        if (n == 0) return null
        if (t < times[0] - 1e-9 || t > times[n - 1] + 1e-9) return null
        val pos = (t - times[0]) / hopMs
        val idx = Math.floor(pos + 1e-9).toInt()
        if (idx >= n - 1) return values[n - 1]
        val frac = pos - idx
        return values[idx] + (values[idx + 1] - values[idx]) * frac
    }

    private fun lagOrder(): List<Int> {
        val out = ArrayList<Int>()
        out.add(0)
        var d = LAG_STEP_MS
        while (d <= Math.max(Math.abs(LAG_MIN_MS), Math.abs(LAG_MAX_MS))) {
            if (-d >= LAG_MIN_MS) out.add(-d)
            if (d <= LAG_MAX_MS) out.add(d)
            d += LAG_STEP_MS
        }
        return out
    }

    data class LagResult(val r: Double, val lagMs: Int)

    fun correlationAtLag(drive: DoubleArray, comp: DoubleArray, times: DoubleArray, lagMs: Int, hopMs: Double = HOP_MS): Double {
        val xs = ArrayList<Double>()
        val ys = ArrayList<Double>()
        for (k in drive.indices) {
            val shifted = if (lagMs == 0) comp.getOrNull(k) else interpolateAt(times, comp, times[k] + lagMs, hopMs)
            if (shifted == null) continue
            xs.add(drive[k])
            ys.add(shifted)
        }
        return pearson(xs.toDoubleArray(), ys.toDoubleArray())
    }

    /** Scan lags -100..+100 ms step 5 ms; choose maximum |r| (ties prefer smaller |lag|, negative first). */
    fun lagScan(drive: DoubleArray, comp: DoubleArray, totalMs: Double, hopMs: Double = HOP_MS): LagResult {
        val k = gridCount(totalMs, hopMs)
        val times = makeTimes(k, hopMs)
        var bestR = 0.0
        var bestLag = 0
        var bestAbs = -1.0
        for (lag in lagOrder()) {
            val r = correlationAtLag(drive, comp, times, lag, hopMs)
            val absR = Math.abs(r)
            if (absR > bestAbs + 1e-12) {
                bestAbs = absR
                bestR = r
                bestLag = lag
            }
        }
        return LagResult(bestR, bestLag)
    }

    private fun pulseBaselineMeans(values: DoubleArray, drive: DoubleArray): Pair<Double, Double> {
        var pulseSum = 0.0
        var pulseN = 0
        var baseSum = 0.0
        var baseN = 0
        for (k in drive.indices) {
            val v = values.getOrElse(k) { 0.0 }
            if (drive[k] != 0.0) {
                pulseSum += v
                pulseN++
            } else {
                baseSum += v
                baseN++
            }
        }
        return Pair(if (pulseN > 0) pulseSum / pulseN else 0.0, if (baseN > 0) baseSum / baseN else 0.0)
    }

    fun componentStats(drive: DoubleArray, values: DoubleArray, totalMs: Double, hopMs: Double = HOP_MS): LinkedHashMap<String, Any?> {
        val best = lagScan(drive, values, totalMs, hopMs)
        val means = pulseBaselineMeans(values, drive)
        return Json.obj(
            "r" to best.r,
            "lag_ms" to best.lagMs,
            "pulse_mean" to means.first,
            "baseline_mean" to means.second,
        )
    }

    fun stereoBalance(left: DoubleArray, right: DoubleArray): Double {
        var sumL = 0.0
        var sumR = 0.0
        val n = Math.max(1, left.size)
        for (i in left.indices) {
            sumL += left[i] * left[i]
            if (i < right.size) sumR += right[i] * right[i]
        }
        val l = Math.sqrt(sumL / n)
        val r = Math.sqrt(sumR / Math.max(1, right.size))
        if (l + r == 0.0) return 0.0
        return (r - l) / (r + l)
    }

    fun buildReport(
        source: String,
        schedule: RumbleSchedule,
        motionSamples: List<MotionSample>,
        pcm: StereoPcm?,
        audioMedia: String?,
        audioVia: String,
        notes: List<String>,
    ): LinkedHashMap<String, Any?> {
        val totalMs = schedule.totalMs.toDouble()
        val hop = HOP_MS
        val k = gridCount(totalMs, hop)
        val drive = driveEnvelope(schedule, hop)
        val motionEnvs = motionEnvelopes(motionSamples, totalMs, hop, WINDOW_MS)
        val motionComponents = LinkedHashMap<String, Any?>()
        for (name in MOTION_COMPONENTS) {
            motionComponents[name] = componentStats(drive, motionEnvs[name] ?: DoubleArray(k), totalMs, hop)
        }
        var audioEnv: Map<String, DoubleArray>? = null
        val audioComponents = LinkedHashMap<String, Any?>()
        for (name in AUDIO_COMPONENTS) {
            audioComponents[name] = Json.obj("r" to 0.0, "lag_ms" to 0, "pulse_mean" to 0.0, "baseline_mean" to 0.0)
        }
        var stereoBalance = 0.0
        val audioSection: LinkedHashMap<String, Any?>
        if (pcm != null) {
            audioEnv = audioEnvelopes(pcm, totalMs, hop, WINDOW_MS)
            for (name in AUDIO_COMPONENTS) {
                audioComponents[name] = componentStats(drive, audioEnv[name] ?: DoubleArray(k), totalMs, hop)
            }
            stereoBalance = stereoBalance(pcm.left, pcm.right)
            audioSection = Json.obj(
                "via" to audioVia,
                "media" to audioMedia,
                "sample_rate" to pcm.sampleRate,
                "frames" to pcm.frames,
                "components" to audioComponents,
                "stereo_balance" to stereoBalance,
            )
        } else {
            audioSection = Json.obj(
                "via" to "none",
                "media" to audioMedia,
                "sample_rate" to 0,
                "frames" to 0,
                "components" to audioComponents,
                "stereo_balance" to 0,
            )
        }
        val derived = LinkedHashMap<String, Any?>()
        if (audioEnv != null) {
            for (audioName in AUDIO_COMPONENTS) {
                val audioValues = audioEnv[audioName] ?: DoubleArray(k)
                val audioStats = audioComponents[audioName] as Map<*, *>
                val axis = LinkedHashMap<String, Any?>()
                axis["vs_rumble"] = Json.obj("r" to audioStats["r"], "lag_ms" to audioStats["lag_ms"])
                if (motionSamples.isNotEmpty()) {
                    for (motionName in MOTION_COMPONENTS) {
                        val motionValues = motionEnvs[motionName] ?: DoubleArray(k)
                        val best = lagScan(motionValues, audioValues, totalMs, hop)
                        axis["vs_$motionName"] = Json.obj("r" to best.r, "lag_ms" to best.lagMs)
                    }
                }
                derived[audioName] = axis
            }
        }
        val motion = Json.obj(
            "samples" to motionSamples.size,
            "components" to motionComponents,
        )
        val rumble = Json.obj(
            "left" to schedule.left,
            "right" to schedule.right,
            "cycles" to schedule.cycles,
            "on_ms" to schedule.onMs,
            "off_ms" to schedule.offMs,
        )
        return Json.obj(
            "schema" to "rosebutton.correlation.v1",
            "source" to source,
            "rumble" to rumble,
            "motion" to motion,
            "audio" to audioSection,
            "derived_axes" to derived,
            "notes" to (notes + DRIVE_CONVENTION_NOTE),
        )
    }

    // ── deterministic simulation (mulberry32 / Box-Muller, mirrors the host bridge) ──

    private class Mulberry32(seed: Int) {
        private var a: Int = seed
        fun next(): Double {
            a += 0x6D2B79F5
            var t = a
            t = (t xor (t ushr 15)) * (t or 1)
            t = t xor (t + (t xor (t ushr 7)) * (t or 61))
            return ((t xor (t ushr 14)).toLong() and 0xFFFFFFFFL).toDouble() / 4294967296.0
        }
    }

    private fun gaussian(rand: Mulberry32): Double {
        val u1 = Math.max(1e-12, rand.next())
        val u2 = rand.next()
        return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2)
    }

    fun simulateMotionSamples(schedule: RumbleSchedule, seed: Int = 0x5EED1234.toInt(), rateHz: Int = 250): List<MotionSample> {
        val rand = Mulberry32(seed)
        val totalMs = schedule.totalMs.toDouble()
        val dt = 1000.0 / rateHz
        val count = Math.max(1, Math.ceil(totalMs / dt).toInt())
        val baseTicks = 0x100000L
        val driveStrength = (schedule.left + schedule.right) / 510.0
        val amp = 0.18 + 0.14 * driveStrength
        val vibHz = rateHz / 13.0
        val samples = ArrayList<MotionSample>(count)
        for (i in 0 until count) {
            val t = i * dt
            val on = if (driveAt(schedule, t) != 0.0) 1.0 else 0.0
            val ts = t / 1000.0
            val ax = on * amp * Math.sin(2.0 * Math.PI * vibHz * ts)
            val ay = 1.0 + on * 0.12 + 0.02 * gaussian(rand)
            val az = on * amp * Math.cos(2.0 * Math.PI * vibHz * ts)
            val gx = on * 12.0 + 1.5 * gaussian(rand)
            val gy = 0.8 * gaussian(rand)
            val gz = 0.8 * gaussian(rand)
            samples.add(
                MotionSample(
                    sensorTicks = baseTicks + Math.round(t * 3000.0),
                    gyroDps = doubleArrayOf(gx, gy, gz),
                    accelG = doubleArrayOf(ax, ay, az),
                    timeMs = t,
                ),
            )
        }
        return samples
    }

    fun simulateAudio(schedule: RumbleSchedule, sampleRate: Int = 48000, seed: Int = 0x5EED5678.toInt()): StereoPcm {
        val rand = Mulberry32(seed)
        val totalMs = schedule.totalMs.toDouble()
        val frames = Math.round((totalMs / 1000.0) * sampleRate).toInt()
        val left = DoubleArray(frames)
        val right = DoubleArray(frames)
        val ampL = 0.35 * (schedule.left / 255.0)
        val ampR = 0.35 * (schedule.right / 255.0)
        for (i in 0 until frames) {
            val tMs = (i.toDouble() / sampleRate) * 1000.0
            val on = if (driveAt(schedule, tMs) != 0.0) 1.0 else 0.0
            val ts = i.toDouble() / sampleRate
            left[i] = on * ampL * Math.sin(2.0 * Math.PI * 120.0 * ts) + 0.002 * (rand.next() * 2.0 - 1.0)
            right[i] = on * ampR * Math.sin(2.0 * Math.PI * 160.0 * ts) + 0.002 * (rand.next() * 2.0 - 1.0)
        }
        return StereoPcm(left, right, sampleRate)
    }

    /** Deterministic simulated correlation report used by RosebuttonNative.measureDemo(). */
    fun measureDemo(): LinkedHashMap<String, Any?> {
        val schedule = RumbleSchedule(left = 200, right = 120, cycles = 2, onMs = 300, offMs = 300)
        val samples = simulateMotionSamples(schedule)
        val pcm = simulateAudio(schedule)
        val notes = listOf("deterministic synthetic simulation model (seed 0x5eed1234 / 0x5eed5678)")
        return buildReport("simulate", schedule, samples, pcm, null, "none", notes)
    }
}
