package dev.rosebutton.apk

/**
 * Pause after a failed USB read. A read that waited out its own timeout already paced the loop; one that
 * failed at once (a stalled or closing endpoint) would otherwise spin a core until the device goes away.
 */
class ReadBackoff {
    private var next = FIRST_MS

    fun succeeded() {
        next = FIRST_MS
    }

    /** Milliseconds to sleep after a read that failed in [elapsedMs]. */
    fun failed(elapsedMs: Long): Long {
        if (elapsedMs >= INSTANT_MS) return 0
        return next.also { next = minOf(next * 2, MAX_MS) }
    }

    private companion object {
        const val FIRST_MS = 4L
        const val MAX_MS = 250L
        const val INSTANT_MS = 50L
    }
}
