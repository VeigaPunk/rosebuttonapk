package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CorrelationTest {
    @Test
    fun pearsonBasics() {
        assertEquals(1.0, CorrelationEngine.pearson(doubleArrayOf(1.0, 2.0, 3.0), doubleArrayOf(2.0, 4.0, 6.0)), 1e-12)
        assertEquals(-1.0, CorrelationEngine.pearson(doubleArrayOf(1.0, 2.0, 3.0), doubleArrayOf(3.0, 2.0, 1.0)), 1e-12)
        assertEquals(0.0, CorrelationEngine.pearson(doubleArrayOf(1.0, 1.0, 1.0), doubleArrayOf(1.0, 2.0, 3.0)), 1e-12)
        assertEquals(0.0, CorrelationEngine.pearson(doubleArrayOf(1.0), doubleArrayOf(1.0)), 1e-12)
    }

    @Test
    fun lagScanFindsShiftedSignal() {
        val n = 30
        val x = DoubleArray(n) { i -> if (i % 10 < 5) 1.0 else 0.0 }
        val delayed = DoubleArray(n) { i -> if (i >= 2) x[i - 2] else 0.0 }
        val result = CorrelationEngine.lagScan(x, delayed, n * 20.0, 20.0)
        assertEquals(40, result.lagMs)
        assertTrue(result.r > 0.99)
        val advanced = DoubleArray(n) { i -> if (i + 2 < n) x[i + 2] else 0.0 }
        val advResult = CorrelationEngine.lagScan(x, advanced, n * 20.0, 20.0)
        assertEquals(-40, advResult.lagMs)
        assertTrue(advResult.r > 0.99)
    }

    @Test
    fun motionAndAudioEnvelopesComputeMetrics() {
        val schedule = RumbleSchedule(200, 120, 2, 300, 300)
        val drive = CorrelationEngine.driveEnvelope(schedule)
        val level = (200 + 120) / 510.0
        assertEquals(60, drive.size) // 1200 ms / 20 ms hop
        assertEquals(level, drive[0], 1e-12)
        assertEquals(0.0, drive[15], 1e-12)
        assertEquals(level, drive[30], 1e-12)
        assertEquals(32, drive.count { it != 0.0 })
        // Zero motors short-circuit and short-pulse windows are time-weighted.
        assertEquals(0.0, CorrelationEngine.driveAt(RumbleSchedule(0, 0, 1, 100, 100), 0.0), 0.0)
        val short = RumbleSchedule(200, 120, 10, 5, 15)
        assertEquals((15.0 / 50.0) * level, CorrelationEngine.driveWindowAverage(short, 0.0, 50.0), 1e-12)

        val samples = ArrayList<MotionSample>()
        for (i in 0..300) {
            val t = i * 4.0
            val pulse = if ((t % 600) < 300) 0.1 else 0.0
            samples.add(MotionSample((t * 3000).toLong(), doubleArrayOf(pulse * 20.0, 0.0, 0.0), doubleArrayOf(0.0, 1.0 + pulse, 0.0), t))
        }
        val envs = CorrelationEngine.motionEnvelopes(samples, 1200.0)
        assertEquals(60, envs.getValue("accel_magnitude_g").size)
        assertTrue(envs.getValue("accel_magnitude_g")[0] > envs.getValue("accel_magnitude_g")[15])
        assertTrue(envs.getValue("gyro_magnitude_dps")[0] > 1.0)
        assertTrue(envs.getValue("accel_variance_g2")[0] >= 0.0)

        val rate = 48000
        val frames = 57600
        val left = DoubleArray(frames) { i ->
            val t = i * 1000.0 / rate
            if ((t % 600.0) < 300.0) 0.2 * Math.sin(2 * Math.PI * 50.0 * t / 1000.0) else 0.0
        }
        val right = DoubleArray(frames) { i ->
            val t = i * 1000.0 / rate
            if ((t % 600.0) < 300.0) 0.1 * Math.sin(2 * Math.PI * 50.0 * t / 1000.0) else 0.0
        }
        val pcm = StereoPcm(left, right, rate)
        val audio = CorrelationEngine.audioEnvelopes(pcm, 1200.0)
        assertTrue(audio.getValue("left_rms")[0] > audio.getValue("left_rms")[15])
        assertTrue(audio.getValue("mid_rms")[0] > audio.getValue("side_rms")[0])
        val stats = CorrelationEngine.componentStats(drive, audio.getValue("left_rms"), 1200.0)
        assertTrue((stats["r"] as Number).toDouble() > 0.9)
        assertTrue((stats["lag_ms"] as Int) in -20..20 && (stats["lag_ms"] as Int) % 5 == 0)
        assertTrue((stats["pulse_mean"] as Number).toDouble() > (stats["baseline_mean"] as Number).toDouble())
        // right-positive whole-track balance
        assertEquals(-1.0 / 3.0, CorrelationEngine.stereoBalance(left, right), 1e-9)
    }

    @Test
    fun measureDemoIsDeterministicAndMatchesHostModel() {
        val a = CorrelationEngine.measureDemo()
        val b = CorrelationEngine.measureDemo()
        assertEquals(Json.stringify(a), Json.stringify(b))
        assertEquals("rosebutton.correlation.v1", a["schema"])
        assertEquals("simulate", a["source"])
        val rumble = a["rumble"] as Map<*, *>
        assertEquals(200, rumble["left"])
        assertEquals(120, rumble["right"])
        assertEquals(2, rumble["cycles"])
        assertEquals(300, rumble["on_ms"])
        assertEquals(300, rumble["off_ms"])

        val motion = a["motion"] as Map<*, *>
        assertEquals(300, motion["samples"])
        val motionComponents = motion["components"] as Map<*, *>
        assertEquals(
            setOf("accel_magnitude_g", "accel_variance_g2", "gyro_magnitude_dps", "pitch_deg", "roll_deg"),
            motionComponents.keys,
        )
        for (axis in listOf("accel_magnitude_g", "accel_variance_g2", "gyro_magnitude_dps")) {
            val c = motionComponents[axis] as Map<*, *>
            val r = (c["r"] as Number).toDouble()
            assertTrue("$axis r=$r", r > 0.8)
            val lag = c["lag_ms"] as Int
            assertTrue(lag in -100..100 && lag % 5 == 0)
            assertTrue((c["pulse_mean"] as Number).toDouble() > (c["baseline_mean"] as Number).toDouble())
        }
        for (axis in listOf("pitch_deg", "roll_deg")) {
            val c = motionComponents[axis] as Map<*, *>
            assertTrue("$axis r", Math.abs((c["r"] as Number).toDouble()) < 0.3)
        }

        val audio = a["audio"] as Map<*, *>
        assertEquals("none", audio["via"])
        assertNull(audio["media"])
        assertEquals(48000, audio["sample_rate"])
        assertEquals(57600, audio["frames"])
        assertTrue(Math.abs((audio["stereo_balance"] as Number).toDouble() - (-0.25)) < 0.02)
        val audioComponents = audio["components"] as Map<*, *>
        assertEquals(setOf("left_rms", "right_rms", "mid_rms", "side_rms"), audioComponents.keys)
        val derived = a["derived_axes"] as Map<*, *>
        for (axis in CorrelationEngine.AUDIO_COMPONENTS) {
            val c = audioComponents[axis] as Map<*, *>
            assertTrue("$axis r > 0.8", (c["r"] as Number).toDouble() > 0.8)
            assertTrue((c["pulse_mean"] as Number).toDouble() > (c["baseline_mean"] as Number).toDouble())
            val d = derived[axis] as Map<*, *>
            val vsRumble = d["vs_rumble"] as Map<*, *>
            assertEquals((c["r"] as Number).toDouble(), (vsRumble["r"] as Number).toDouble(), 1e-12)
            assertEquals(c["lag_ms"], vsRumble["lag_ms"])
            for (motionAxis in CorrelationEngine.MOTION_COMPONENTS) {
                val vs = d["vs_$motionAxis"] as Map<*, *>
                assertTrue((vs["r"] as Number).toDouble().isFinite())
                assertTrue((vs["lag_ms"] as Int) in -100..100)
            }
        }
        val notes = a["notes"] as List<*>
        assertTrue(notes.isNotEmpty())
        assertTrue(notes.contains(CorrelationEngine.DRIVE_CONVENTION_NOTE))
    }

    @Test
    fun buildReportWithoutAudioOmitsAudioDerivedAxes() {
        val schedule = RumbleSchedule(100, 100, 1, 100, 100)
        val samples = listOf(
            MotionSample(0, doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0), 0.0),
            MotionSample(3000, doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 1.0, 0.0), 4.0),
        )
        val report = CorrelationEngine.buildReport("live", schedule, samples, null, null, "none", emptyList())
        val audio = report["audio"] as Map<*, *>
        assertEquals("none", audio["via"])
        assertEquals(0, audio["sample_rate"])
        assertEquals(0, audio["frames"])
        assertEquals(0.0, (audio["stereo_balance"] as Number).toDouble(), 1e-12)
        val audioComponents = audio["components"] as Map<*, *>
        assertEquals(CorrelationEngine.AUDIO_COMPONENTS.toSet(), audioComponents.keys)
        for (axis in CorrelationEngine.AUDIO_COMPONENTS) {
            val c = audioComponents[axis] as Map<*, *>
            assertEquals(0.0, (c["r"] as Number).toDouble(), 0.0)
            assertEquals(0, c["lag_ms"])
            assertEquals(0.0, (c["pulse_mean"] as Number).toDouble(), 0.0)
            assertEquals(0.0, (c["baseline_mean"] as Number).toDouble(), 0.0)
        }
        assertTrue((report["derived_axes"] as Map<*, *>).isEmpty())
        assertNull(audio["media"])
        val motion = report["motion"] as Map<*, *>
        assertEquals(2, motion["samples"])
        assertNotNull((motion["components"] as Map<*, *>)["accel_magnitude_g"])
    }
}
