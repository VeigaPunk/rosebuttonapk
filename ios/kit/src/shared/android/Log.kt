package android.util

object Log {
    fun i(tag: String, message: String) = println("$tag: $message")
    fun w(tag: String, message: String) = println("$tag: $message")
}
