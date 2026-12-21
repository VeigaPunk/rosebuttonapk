package dev.rosebutton.apk

import java.util.concurrent.Callable
import java.util.concurrent.Future
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Writes 48-byte USB output frames in submission order on its own thread, so a slow controller never
 * holds the bridge lock. Every frame carries the full output state, so an optional frame is skipped
 * when a newer one is already queued behind it.
 */
class UsbOutputSender(private val send: (ByteArray) -> Boolean) {
    private val worker = ScheduledThreadPoolExecutor(1) { r ->
        Thread(r, "rosebutton-usb-write").apply { isDaemon = true }
    }
    @Volatile private var newest = 0L
    private var lastSent: ByteArray? = null

    /** Call with frames in state order (the runtime submits under its lock). */
    fun submit(frame: ByteArray, required: Boolean): Future<Boolean> {
        val ticket = ++newest
        return worker.submit(Callable { if (!required && ticket != newest) true else write(frame) })
    }

    fun schedule(delayMs: Long, task: () -> Unit) {
        worker.schedule(task, delayMs, TimeUnit.MILLISECONDS)
    }

    private fun write(frame: ByteArray): Boolean {
        // The controller ignores a field whose valid flag is clear. `stop-all` zeroes motors and
        // triggers and drops their flags in one frame, so first send the zeroes with the flags set.
        lastSent?.let { release(it, frame) }?.let { if (!send(it)) return false }
        if (!send(frame)) return false
        lastSent = frame
        return true
    }

    companion object {
        private const val FLAG0 = 1
        private const val FLAG2 = 39
        private const val FORCE_FLAG0 = 0x0f
        private const val FORCE_FLAG2 = 0x04

        /** [next] with the force flags [previous] had and [next] dropped, or null when none were dropped. */
        internal fun release(previous: ByteArray, next: ByteArray): ByteArray? {
            val drop0 = previous[FLAG0].toInt() and next[FLAG0].toInt().inv() and FORCE_FLAG0
            val drop2 = previous[FLAG2].toInt() and next[FLAG2].toInt().inv() and FORCE_FLAG2
            if (drop0 == 0 && drop2 == 0) return null
            return next.copyOf().also {
                it[FLAG0] = (it[FLAG0].toInt() or drop0).toByte()
                it[FLAG2] = (it[FLAG2].toInt() or drop2).toByte()
            }
        }
    }
}
