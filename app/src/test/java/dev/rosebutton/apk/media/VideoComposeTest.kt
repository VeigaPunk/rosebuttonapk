package dev.rosebutton.apk.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class VideoComposeTest {
    private val catalog = MediaFixtures.jsonObject("platforms.json")

    private fun platform(id: String): Map<String, Any?> =
        MediaPolicy.findPlatform(catalog, id) ?: error("missing platform $id")

    @Test
    fun codecContainerAndBitDepthMappings() {
        assertEquals("h264", VideoCompose.mapVideoCodec("video/avc"))
        assertEquals("hevc", VideoCompose.mapVideoCodec("video/hevc"))
        assertEquals("vp8", VideoCompose.mapVideoCodec("video/x-vnd.on2.vp8"))
        assertEquals("vp9", VideoCompose.mapVideoCodec("video/x-vnd.on2.vp9"))
        assertEquals("mpeg4", VideoCompose.mapVideoCodec("video/mp4v-es"))
        assertEquals("mpeg2video", VideoCompose.mapVideoCodec("video/mpeg2"))

        assertEquals("aac", VideoCompose.mapAudioCodec("audio/mp4a-latm"))
        assertEquals("opus", VideoCompose.mapAudioCodec("audio/opus"))
        assertEquals("ac3", VideoCompose.mapAudioCodec("audio/ac3"))
        assertEquals("flac", VideoCompose.mapAudioCodec("audio/flac"))
        assertEquals("pcm_s16le", VideoCompose.mapAudioCodec("audio/raw", 2))
        assertEquals("pcm_s24le", VideoCompose.mapAudioCodec("audio/raw", 21))
        assertEquals("pcm_s32le", VideoCompose.mapAudioCodec("audio/raw", 22))
        assertEquals("pcm_f32le", VideoCompose.mapAudioCodec("audio/raw", 4))
        assertEquals("pcm_u8", VideoCompose.mapAudioCodec("audio/raw", 3))
        assertEquals("pcm_s16le", VideoCompose.mapAudioCodec("audio/raw", null))

        assertEquals("mp4", VideoCompose.containerFromMimeAndName("video/quicktime", "clip.mp4"))
        assertEquals("mov", VideoCompose.containerFromMimeAndName("video/mp4", "clip.mov"))
        assertEquals("webm", VideoCompose.containerFromMimeAndName(null, "clip.webm"))
        assertEquals("wav", VideoCompose.containerFromMimeAndName("audio/wav", "song.bin"))
        assertEquals("flac", VideoCompose.containerFromMimeAndName("audio/flac", null))
        assertNull(VideoCompose.containerFromMimeAndName(null, null))

        assertEquals(16, VideoCompose.bitDepthForPcm(2))
        assertEquals(24, VideoCompose.bitDepthForPcm(21))
        assertEquals(32, VideoCompose.bitDepthForPcm(22))
        assertEquals(24, VideoCompose.bitDepthForPcm(null, "pcm_s24le"))
        assertNull(VideoCompose.bitDepthForPcm(null, "aac"))
    }

    @Test
    fun pcmConversionHelpers() {
        val pcm24 = byteArrayOf(
            0x00, 0x00, 0x00, // 0
            0xFF.toByte(), 0xFF.toByte(), 0x7F, // +8388607
            0x00, 0x00, 0x80.toByte(), // -8388608
            0x00, 0x00, 0x01, // +65536
        )
        val out24 = VideoCompose.pcm24To16(pcm24)
        assertEquals(8, out24.size)
        assertEquals(0, out24[0].toInt())
        assertEquals(0, out24[1].toInt())
        assertEquals(0xFF.toByte(), out24[2])
        assertEquals(0x7F.toByte(), out24[3])
        assertEquals(0x00.toByte(), out24[4])
        assertEquals(0x80.toByte(), out24[5])
        assertEquals(0x00.toByte(), out24[6])
        assertEquals(0x01.toByte(), out24[7])

        val pcm32 = byteArrayOf(
            0x00, 0x00, 0x01, 0x00, // 65536 -> 1
            0x00, 0x00, 0x00, 0x80.toByte(), // negative high word
        )
        val out32 = VideoCompose.pcm32To16(pcm32)
        assertEquals(4, out32.size)
        assertEquals(0x01.toByte(), out32[0])
        assertEquals(0x00.toByte(), out32[1])
        assertEquals(0x00.toByte(), out32[2])
        assertEquals(0x80.toByte(), out32[3])

        val floatBuf = java.nio.ByteBuffer.allocate(12).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            .putFloat(1.0f).putFloat(-1.0f).putFloat(0.0f).array()
        val outFloat = VideoCompose.pcmFloatTo16(floatBuf)
        assertEquals(6, outFloat.size)
        assertEquals(0xFF.toByte(), outFloat[0])
        assertEquals(0x7F.toByte(), outFloat[1])
        assertEquals(0x00.toByte(), outFloat[2])
        assertEquals(0x80.toByte(), outFloat[3])
        assertEquals(0x00.toByte(), outFloat[4])
        assertEquals(0x00.toByte(), outFloat[5])

        val out8 = VideoCompose.pcm8To16(byteArrayOf(0x80.toByte(), 0xFF.toByte(), 0x00))
        assertEquals(6, out8.size)
        assertEquals(0x00.toByte(), out8[0])
        assertEquals(0x00.toByte(), out8[1])
        assertEquals(0x00.toByte(), out8[2])
        assertEquals(0x7F.toByte(), out8[3])
        assertEquals(0x00.toByte(), out8[4])
        assertEquals(0x80.toByte(), out8[5])

        assertEquals(1, VideoCompose.pcmBytesPerSample(3))
        assertEquals(2, VideoCompose.pcmBytesPerSample(2))
        assertEquals(3, VideoCompose.pcmBytesPerSample(21))
        assertEquals(4, VideoCompose.pcmBytesPerSample(22))
        assertEquals(2, VideoCompose.convertPcmTo16(byteArrayOf(1, 2), 2, 2).size)
    }

    @Test
    fun composePolicyCasesMatchExpectations() {
        val cases = MediaFixtures.cases("compose-cases.json")
        for (case in cases) {
            val name = case["name"] as String
            val platformId = case["platform"] as String
            val role = case["role"] as String
            val probe = case["probe"] as Map<String, Any?>
            @Suppress("UNCHECKED_CAST")
            val options = case["options"] as? Map<String, Any?>
            val expect = case["expect"] as Map<*, *>
            val decision = VideoCompose.plan(probe, platform(platformId), role, options)
            for ((key, expected) in expect) {
                assertEquals("$name $key", expected, decision[key as String])
            }
            if (decision["needs_host_render"] == true) {
                val reasons = decision["reasons"] as List<*>
                assertTrue("$name should explain host render", reasons.isNotEmpty())
            }
            if (expect["ok"] == false) {
                assertNotNull("$name should carry message", decision["message"])
            }
        }
    }

    @Test
    fun planAcceptsYtchanStyleProbeShape() {
        val probe = mapOf(
            "streams" to listOf(
                mapOf("codec_type" to "video", "codec_name" to "h264", "width" to 1080, "height" to 1920, "pix_fmt" to "yuv420p"),
                mapOf("codec_type" to "audio", "codec_name" to "aac", "sample_rate" to 48000, "channels" to 2),
            ),
            "format" to mapOf("container" to "mp4", "duration" to 12.5, "size" to 1_000_000),
        )
        val decision = VideoCompose.plan(probe, platform("tiktok"), "clip")
        assertEquals(true, decision["ok"])
        assertEquals("remux", decision["action"])
        assertEquals(false, decision["needs_host_render"])
    }

    @Test
    fun androidCallsAreGuardedForMissingAndInvalidFiles() {
        val missing = File("build/media-test/missing-${System.nanoTime()}.mp4")
        val probe = VideoCompose.probe(missing)
        assertEquals(false, probe["ok"])
        assertEquals("E_NOT_FOUND", probe["code"], probe["code"])

        val remux = VideoCompose.remux(missing, File("build/media-test/out.mp4"))
        assertEquals(false, remux["ok"])
        assertEquals("E_NOT_FOUND", remux["code"])

        val mux = VideoCompose.muxAudio(missing, missing, File("build/media-test/out.mp4"))
        assertEquals(false, mux["ok"])
        assertEquals("E_NOT_FOUND", mux["code"])

        val frame = VideoCompose.extractFrame(missing, 0, File("build/media-test/frame.jpg"), 640, 360)
        assertEquals(false, frame["ok"])
        assertEquals("E_NOT_FOUND", frame["code"])
    }

    @Test
    fun invalidArgumentsAreRejectedBeforeAndroidApis() {
        val dir = File("build/media-test")
        dir.mkdirs()
        val dummy = File(dir, "dummy-${System.nanoTime()}.mp4")
        try {
            dummy.writeBytes(byteArrayOf(1, 2, 3))
            val samePath = VideoCompose.remux(dummy, dummy)
            assertEquals(false, samePath["ok"])
            assertEquals("E_ARGUMENT", samePath["code"])

            val negativeFrame = VideoCompose.extractFrame(
                dummy, -1L, File(dir, "frame.jpg"), 640, 360,
            )
            assertEquals(false, negativeFrame["ok"])
            assertEquals("E_ARGUMENT", negativeFrame["code"])

            val zeroFrame = VideoCompose.extractFrame(
                dummy, 0L, File(dir, "frame.jpg"), 0, 360,
            )
            assertEquals(false, zeroFrame["ok"])
            assertEquals("E_ARGUMENT", zeroFrame["code"])

            val sameOut = VideoCompose.muxAudio(dummy, dummy, dummy)
            assertEquals(false, sameOut["ok"])
            assertEquals("E_ARGUMENT", sameOut["code"])
        } finally {
            dummy.delete()
        }
    }
}
