@file:OptIn(ExperimentalForeignApi::class)

package okhttp3

import java.io.IOException
import kotlinx.cinterop.ByteVar
import kotlinx.cinterop.CPointer
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.convert
import platform.posix.MSG_NOSIGNAL
import platform.posix.send

internal fun quieten(@Suppress("UNUSED_PARAMETER") socket: Int) = Unit
internal fun family(family: Int, @Suppress("UNUSED_PARAMETER") size: Int) = byteArrayOf(family.toByte(), 0)
internal fun sendQuietly(socket: Int, bytes: CPointer<ByteVar>, count: Int): Int = send(socket, bytes, count.convert(), MSG_NOSIGNAL).toInt()

internal class SecureTransport(@Suppress("UNUSED_PARAMETER") limits: Limits) {
    fun reset() = Unit
    fun exchange(@Suppress("UNUSED_PARAMETER") request: Request, @Suppress("UNUSED_PARAMETER") abort: Abort): Exchange = throw IOException("https is only there on iPhone")
}
