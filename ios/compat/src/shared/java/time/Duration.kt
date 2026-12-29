package java.time

class Duration private constructor(private val millis: Long) {
    fun toMillis() = millis
    fun toMinutes() = millis / 60_000
    val seconds: Long get() = millis / 1000

    companion object {
        fun ofMillis(count: Long) = Duration(count)
        fun ofSeconds(count: Long) = Duration(count * 1000)
        fun ofMinutes(count: Long) = Duration(count * 60_000)
    }
}
