package dev.rosebutton.apk

/** iOS lets no app press keys or start others, so a profile's Android commands are resolved and shown but never run. */
object AndroidActionExecutor {
    val busy: Boolean get() = false
    fun enqueue(@Suppress("UNUSED_PARAMETER") command: String): Boolean = false
    fun isSuAvailable(): Boolean = false
}
