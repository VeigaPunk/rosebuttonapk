package dev.rosebutton.apk

import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Runs commands one at a time, in order, on its own thread, so callers never wait for a slow one. */
class SerialCommandQueue(name: String, capacity: Int, private val run: (String) -> Unit) {
    private val unfinished = AtomicInteger()
    private val worker = ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, LinkedBlockingQueue(capacity)) { r ->
        Thread(r, name).apply { isDaemon = true }
    }

    /** True while a command runs or waits; held-button repeats are skipped then instead of piling up. */
    val busy: Boolean get() = unfinished.get() > 0

    /** Queues [command]; false when the backlog is full and the command was dropped. */
    fun offer(command: String): Boolean {
        unfinished.incrementAndGet()
        return try {
            worker.execute {
                try {
                    run(command)
                } finally {
                    unfinished.decrementAndGet()
                }
            }
            true
        } catch (_: RejectedExecutionException) {
            unfinished.decrementAndGet()
            false
        }
    }
}
