package dev.rosebutton.apk.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ImageNormalizeTest {
    @Test
    fun chooseInSampleSizeKeepsDecodedDimsAtLeastTarget() {
        assertEquals(4, ImageNormalize.chooseInSampleSize(4096, 4096, 640, 360))
        assertEquals(2, ImageNormalize.chooseInSampleSize(1920, 1080, 640, 360))
        assertEquals(2, ImageNormalize.chooseInSampleSize(8192, 8192, 3000, 3000))
        assertEquals(1, ImageNormalize.chooseInSampleSize(4096, 4096, 3840, 2160))
        assertEquals(1, ImageNormalize.chooseInSampleSize(1024, 1024, 3000, 3000))
        assertEquals(1, ImageNormalize.chooseInSampleSize(4096, 100, 1080, 1920))
        assertEquals(8, ImageNormalize.chooseInSampleSize(8192, 8192, 640, 360))
    }

    @Test
    fun memoryEstimateGuardsLargeBitmaps() {
        assertEquals(36_000_000L, ImageNormalize.estimateBitmapBytes(3000, 3000))
        val estimate = ImageNormalize.memoryEstimateBytes(8192, 8192, 3000, 3000)
        assertEquals(107_303_168L, estimate)
        assertTrue(ImageNormalize.memoryBudgetExceeded(8192, 8192, 3000, 3000, 80_000_000L))
        assertFalse(ImageNormalize.memoryBudgetExceeded(8192, 8192, 3000, 3000, 150_000_000L))
        assertTrue(ImageNormalize.memoryBudgetExceeded(100, 100, 100, 100, 0L))
        // 4096x4096 -> 3840x2160 stays under a 128 MB heap budget.
        assertFalse(ImageNormalize.memoryBudgetExceeded(4096, 4096, 3840, 2160, 128L * 1024 * 1024))
    }

    @Test
    fun chooseFormatHonorsTargetListAndAlpha() {
        assertEquals("jpeg", ImageNormalize.chooseFormat(listOf("jpg", "png"), null, false))
        assertEquals("png", ImageNormalize.chooseFormat(listOf("jpg", "png"), null, true))
        assertEquals("jpeg", ImageNormalize.chooseFormat(listOf("jpg"), null, true))
        assertEquals("png", ImageNormalize.chooseFormat(listOf("png"), null, false))
        assertEquals("jpeg", ImageNormalize.chooseFormat(emptyList(), null, false))
        assertEquals("png", ImageNormalize.chooseFormat(emptyList(), "png", false))
        assertNull(ImageNormalize.chooseFormat(listOf("jpg"), "png", false))
        assertEquals("jpeg", ImageNormalize.chooseFormat(listOf("jpg"), "jpeg", false))
        assertNull(ImageNormalize.chooseFormat(listOf("jpg", "png"), "webp", false))
        assertNull(ImageNormalize.chooseFormat(listOf("gif"), null, false))
    }

    @Test
    fun qualityLoopStepsMeetByteCap() {
        assertEquals(listOf(92), ImageNormalize.qualitySteps("jpeg", null))
        val loop = ImageNormalize.qualitySteps("jpeg", 5_000_000L)
        assertEquals(92, loop.first())
        assertEquals(15, loop.last())
        assertTrue(loop.zipWithNext().all { (a, b) -> a > b })
        assertEquals(listOf(100), ImageNormalize.qualitySteps("png", 5_000_000L))
        assertTrue(ImageNormalize.fitsMaxBytes(5_000_000L, 5_000_000L))
        assertFalse(ImageNormalize.fitsMaxBytes(5_000_001L, 5_000_000L))
        assertFalse(ImageNormalize.fitsMaxBytes(0L, null))
        assertTrue(ImageNormalize.fitsMaxBytes(1L, null))
    }

    @Test
    fun extensionAndMimeMapping() {
        assertEquals("jpg", ImageNormalize.extensionFor("jpeg"))
        assertEquals("image/jpeg", ImageNormalize.mimeFor("jpeg"))
        assertEquals("png", ImageNormalize.extensionFor("png"))
        assertEquals("image/png", ImageNormalize.mimeFor("png"))
    }

    @Test
    fun missingInputAndInvalidArgumentsReturnHonestFailureCodes() {
        val missing = File("build/media-test/missing-${System.nanoTime()}.jpg")
        val result = ImageNormalize.normalize(missing, File("build/media-test/out.jpg"), 640, 360)
        assertEquals(false, result["ok"])
        assertEquals("E_NOT_FOUND", result["code"])

        val dir = File("build/media-test")
        dir.mkdirs()
        val dummy = File(dir, "dummy-${System.nanoTime()}.bin")
        try {
            dummy.writeBytes(byteArrayOf(1, 2, 3))
            val badTarget = ImageNormalize.normalize(dummy, File(dir, "out.jpg"), 0, 360)
            assertEquals(false, badTarget["ok"])
            assertEquals("E_ARGUMENT", badTarget["code"])

            val badFit = ImageNormalize.normalize(dummy, File(dir, "out.jpg"), 640, 360, fit = "zoom")
            assertEquals(false, badFit["ok"])
            assertEquals("E_ARGUMENT", badFit["code"])

            val badFormat = ImageNormalize.normalize(
                dummy, File(dir, "out.jpg"), 640, 360,
                targetFormats = listOf("jpg"), requestedFormat = "png",
            )
            assertEquals(false, badFormat["ok"])
            assertEquals("E_FORMAT", badFormat["code"])

            val badMaxBytes = ImageNormalize.normalize(dummy, File(dir, "out.jpg"), 640, 360, maxBytes = 0)
            assertEquals(false, badMaxBytes["ok"])
            assertEquals("E_ARGUMENT", badMaxBytes["code"])

            // Empty dummy is not a decodable image: on JVM stubs bounds stay invalid -> E_DECODE.
            val notImage = ImageNormalize.normalize(dummy, File(dir, "out.jpg"), 640, 360)
            assertEquals(false, notImage["ok"])
            assertEquals("E_DECODE", notImage["code"])
        } finally {
            dummy.delete()
        }
    }
}
