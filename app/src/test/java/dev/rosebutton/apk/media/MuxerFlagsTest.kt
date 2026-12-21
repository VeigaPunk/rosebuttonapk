package dev.rosebutton.apk.media

import android.media.MediaCodec
import android.media.MediaExtractor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class MuxerFlagsTest {
    @Test
    fun extractorFlagsKeepTheirMeaning() {
        assertEquals(0, VideoCompose.muxerFlags(0))
        assertEquals(MediaCodec.BUFFER_FLAG_KEY_FRAME, VideoCompose.muxerFlags(MediaExtractor.SAMPLE_FLAG_SYNC))
        assertEquals(
            MediaCodec.BUFFER_FLAG_KEY_FRAME or MediaCodec.BUFFER_FLAG_PARTIAL_FRAME,
            VideoCompose.muxerFlags(MediaExtractor.SAMPLE_FLAG_SYNC or MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME),
        )
        assertThrows(IllegalStateException::class.java) {
            VideoCompose.muxerFlags(MediaExtractor.SAMPLE_FLAG_ENCRYPTED)
        }
    }
}
