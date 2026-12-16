package dev.rosebutton.apk.bridge

/**
 * Minimal deterministic JSON writer for the pure bridge core. Avoids any Android or third-party
 * dependency so every core type is JUnit-testable on a plain JVM.
 */
object Json {
    fun stringify(value: Any?): String = StringBuilder().also { write(it, value) }.toString()

    private fun write(sb: StringBuilder, value: Any?) {
        when (value) {
            null -> sb.append("null")
            is Boolean -> sb.append(if (value) "true" else "false")
            is Int, is Long, is Short, is Byte -> sb.append(value.toString())
            is Double -> writeDouble(sb, value)
            is Float -> writeDouble(sb, value.toDouble())
            is String -> writeString(sb, value)
            is Map<*, *> -> {
                sb.append('{')
                var first = true
                for ((k, v) in value) {
                    if (!first) sb.append(',')
                    first = false
                    writeString(sb, k.toString())
                    sb.append(':')
                    write(sb, v)
                }
                sb.append('}')
            }
            is Iterable<*> -> {
                sb.append('[')
                var first = true
                for (v in value) {
                    if (!first) sb.append(',')
                    first = false
                    write(sb, v)
                }
                sb.append(']')
            }
            is Array<*> -> write(sb, value.asList())
            is IntArray -> write(sb, value.toList())
            is DoubleArray -> write(sb, value.toList())
            is BooleanArray -> write(sb, value.toList())
            else -> writeString(sb, value.toString())
        }
    }

    private fun writeDouble(sb: StringBuilder, v: Double) {
        if (!v.isFinite()) {
            sb.append("null")
            return
        }
        val normalized = if (v == 0.0) 0.0 else v
        sb.append(normalized.toString())
    }

    private fun writeString(sb: StringBuilder, s: String) {
        sb.append('"')
        for (ch in s) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append("\\u")
                        sb.append(ch.code.toString(16).padStart(4, '0'))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
    }

    fun obj(vararg pairs: Pair<String, Any?>): LinkedHashMap<String, Any?> {
        val map = LinkedHashMap<String, Any?>()
        for ((k, v) in pairs) map[k] = v
        return map
    }

    fun mapOfPairs(pairs: List<Pair<String, Any?>>): LinkedHashMap<String, Any?> {
        val map = LinkedHashMap<String, Any?>()
        for ((k, v) in pairs) map[k] = v
        return map
    }
}
