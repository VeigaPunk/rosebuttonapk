/** `org.json` as Android has it: values keep the kind they were read as, and the getters convert. */
package org.json

class JSONException(message: String, cause: Throwable? = null) : Exception(message, cause)

class JSONObject() {
    private val kept = LinkedHashMap<String, Any>()

    constructor(text: String) : this() {
        val read = JSONTokener(text).nextValue() as? JSONObject ?: throw JSONException("Value $text cannot be converted to JSONObject")
        kept.putAll(read.kept)
    }

    constructor(from: Map<*, *>) : this() {
        for ((name, value) in from) kept[name.toString()] = wrap(value)
    }

    fun length(): Int = kept.size
    fun keys(): MutableIterator<String> = kept.keys.iterator()
    fun keySet(): Set<String> = kept.keys
    fun has(name: String): Boolean = name in kept
    fun isNull(name: String): Boolean = kept[name].let { it == null || it === NULL }
    fun opt(name: String?): Any? = kept[name]
    fun get(name: String): Any = kept[name] ?: throw JSONException("No value for $name")
    fun remove(name: String): Any? = kept.remove(name)

    fun put(name: String, value: Any?): JSONObject = apply {
        if (value == null) kept.remove(name) else kept[name] = checked(value)
    }

    fun optString(name: String?, fallback: String = ""): String = text(opt(name)) ?: fallback
    fun optInt(name: String, fallback: Int = 0): Int = number(opt(name))?.toInt() ?: fallback
    fun optLong(name: String, fallback: Long = 0): Long = whole(opt(name)) ?: fallback
    fun optDouble(name: String, fallback: Double = Double.NaN): Double = number(opt(name)) ?: fallback
    fun optBoolean(name: String, fallback: Boolean = false): Boolean = truth(opt(name)) ?: fallback
    fun optJSONObject(name: String?): JSONObject? = opt(name) as? JSONObject
    fun optJSONArray(name: String?): JSONArray? = opt(name) as? JSONArray

    fun getString(name: String): String = text(get(name)) ?: wrong(name, "String")
    fun getInt(name: String): Int = number(get(name))?.toInt() ?: wrong(name, "int")
    fun getLong(name: String): Long = whole(get(name)) ?: wrong(name, "long")
    fun getDouble(name: String): Double = number(get(name)) ?: wrong(name, "double")
    fun getBoolean(name: String): Boolean = truth(get(name)) ?: wrong(name, "boolean")
    fun getJSONObject(name: String): JSONObject = get(name) as? JSONObject ?: wrong(name, "JSONObject")
    fun getJSONArray(name: String): JSONArray = get(name) as? JSONArray ?: wrong(name, "JSONArray")

    private fun wrong(name: String, kind: String): Nothing = throw JSONException("Value ${kept[name]} at $name cannot be converted to $kind")

    override fun toString(): String = StringBuilder().also { write(it, this, 0, 0) }.toString()
    fun toString(indent: Int): String = StringBuilder().also { write(it, this, indent, 0) }.toString()

    companion object {
        val NULL: Any = object {
            override fun equals(other: Any?) = other == null || other === this
            override fun hashCode() = 0
            override fun toString() = "null"
        }

        fun quote(text: String?): String = StringBuilder().also { quoted(it, text.orEmpty()) }.toString()

        fun wrap(value: Any?): Any = when (value) {
            null -> NULL
            is Map<*, *> -> JSONObject(value)
            is Collection<*> -> JSONArray(value)
            is Array<*> -> JSONArray(value.toList())
            else -> value
        }
    }
}

class JSONArray() {
    internal val kept = ArrayList<Any?>()

    constructor(text: String) : this() {
        val read = JSONTokener(text).nextValue() as? JSONArray ?: throw JSONException("Value $text cannot be converted to JSONArray")
        kept.addAll(read.kept)
    }

    constructor(from: Collection<*>) : this() {
        from.mapTo(kept, JSONObject::wrap)
    }

    fun length(): Int = kept.size
    fun put(value: Any?): JSONArray = apply { kept.add(value?.let(::checked)) }
    fun isNull(at: Int): Boolean = opt(at).let { it == null || it === JSONObject.NULL }
    fun opt(at: Int): Any? = kept.getOrNull(at)
    fun get(at: Int): Any = opt(at) ?: throw JSONException("Value at $at is null.")
    fun optString(at: Int, fallback: String = ""): String = text(opt(at)) ?: fallback
    fun optJSONObject(at: Int): JSONObject? = opt(at) as? JSONObject
    fun optJSONArray(at: Int): JSONArray? = opt(at) as? JSONArray
    fun getString(at: Int): String = text(get(at)) ?: wrong(at, "String")
    fun getInt(at: Int): Int = number(get(at))?.toInt() ?: wrong(at, "int")
    fun getLong(at: Int): Long = whole(get(at)) ?: wrong(at, "long")
    fun getDouble(at: Int): Double = number(get(at)) ?: wrong(at, "double")
    fun getBoolean(at: Int): Boolean = truth(get(at)) ?: wrong(at, "boolean")
    fun getJSONObject(at: Int): JSONObject = get(at) as? JSONObject ?: wrong(at, "JSONObject")
    fun getJSONArray(at: Int): JSONArray = get(at) as? JSONArray ?: wrong(at, "JSONArray")

    private fun wrong(at: Int, kind: String): Nothing = throw JSONException("Value ${kept[at]} at $at cannot be converted to $kind")

    override fun toString(): String = StringBuilder().also { write(it, this, 0, 0) }.toString()
    fun toString(indent: Int): String = StringBuilder().also { write(it, this, indent, 0) }.toString()
}

private fun checked(value: Any): Any {
    if (value is Double && !value.isFinite() || value is Float && !value.isFinite()) throw JSONException("Forbidden numeric value: $value")
    return value
}

private fun text(value: Any?): String? = when (value) {
    null -> null
    is String -> value
    is Double, is Float -> number(value as Number)
    else -> value.toString()
}

private fun number(value: Any?): Double? = (value as? Number)?.toDouble() ?: (value as? String)?.toDoubleOrNull()
private fun whole(value: Any?): Long? = when (value) {
    is Double, is Float -> (value as Number).toDouble().toLong()
    is Number -> value.toLong()
    is String -> value.toDoubleOrNull()?.toLong()
    else -> null
}
private fun truth(value: Any?): Boolean? = value as? Boolean ?: (value as? String)?.lowercase()?.toBooleanStrictOrNull()

/** A whole number has no fraction, however it is kept. */
private fun number(value: Number): String {
    val double = value.toDouble()
    return if (double == 0.0 && 1 / double < 0) "-0" else if (value is Double || value is Float) {
        if (double == double.toLong().toDouble()) double.toLong().toString() else value.toString()
    } else value.toString()
}

private fun quoted(out: StringBuilder, text: String) {
    out.append('"')
    for (char in text) when (char) {
        '"', '\\', '/' -> out.append('\\').append(char)
        '\t' -> out.append("\\t")
        '\b' -> out.append("\\b")
        '\n' -> out.append("\\n")
        '\r' -> out.append("\\r")
        '\u000C' -> out.append("\\f")
        else -> if (char.code <= 0x1F) out.append("\\u").append(char.code.toString(16).padStart(4, '0')) else out.append(char)
    }
    out.append('"')
}

private fun write(out: StringBuilder, value: Any?, indent: Int, depth: Int) {
    fun line(at: Int) {
        if (indent > 0) out.append('\n').append(" ".repeat(indent * at))
    }
    when (value) {
        null, JSONObject.NULL -> out.append("null")
        is JSONObject -> {
            out.append('{')
            var first = true
            for (name in value.keys()) {
                if (!first) out.append(',')
                first = false
                line(depth + 1)
                quoted(out, name)
                out.append(if (indent > 0) ": " else ":")
                write(out, value.opt(name), indent, depth + 1)
            }
            if (!first) line(depth)
            out.append('}')
        }
        is JSONArray -> {
            out.append('[')
            value.kept.forEachIndexed { at, entry ->
                if (at > 0) out.append(',')
                line(depth + 1)
                write(out, entry, indent, depth + 1)
            }
            if (value.length() > 0) line(depth)
            out.append(']')
        }
        is Boolean -> out.append(value)
        is Number -> out.append(number(value))
        else -> quoted(out, value.toString())
    }
}

/** Reads as leniently as Android does where that matters: words without quotes and other separators are fine. */
class JSONTokener(private val text: String) {
    private var at = if (text.startsWith('\uFEFF')) 1 else 0

    fun nextValue(): Any = value(0)

    private fun fail(message: String): Nothing = throw JSONException("$message at character $at of $text")

    private fun next(): Char? {
        while (at < text.length) {
            val char = text[at++]
            when (char) {
                '\t', ' ', '\n', '\r' -> Unit
                '#' -> skipLine()
                '/' -> when (text.getOrNull(at)) {
                    '*' -> {
                        at = text.indexOf("*/", at + 1)
                        if (at < 0) fail("Unterminated comment")
                        at += 2
                    }
                    '/' -> skipLine()
                    else -> return char
                }
                else -> return char
            }
        }
        return null
    }

    private fun skipLine() {
        while (at < text.length && text[at] != '\n' && text[at] != '\r') at++
    }

    private fun value(depth: Int): Any {
        if (depth > 512) fail("Nested too deeply")
        return when (val char = next()) {
            null -> fail("End of input")
            '{' -> obj(depth)
            '[' -> array(depth)
            '\'', '"' -> string(char)
            else -> {
                at--
                word()
            }
        }
    }

    private fun obj(depth: Int): JSONObject {
        val made = JSONObject()
        var char = next()
        if (char == '}') return made
        if (char != null) at--
        while (true) {
            val name = value(depth + 1)
            if (name === JSONObject.NULL || name is JSONObject || name is JSONArray) fail("Names must be strings")
            val between = next()
            if (between != ':' && between != '=') fail("Expected ':' after $name")
            if (text.getOrNull(at) == '>') at++
            made.put(name.toString(), value(depth + 1))
            char = next()
            when (char) {
                '}' -> return made
                ',', ';' -> Unit
                else -> fail("Unterminated object")
            }
        }
    }

    private fun array(depth: Int): JSONArray {
        val made = JSONArray()
        var trailing = false
        while (true) {
            when (next()) {
                null -> fail("Unterminated array")
                ']' -> {
                    if (trailing) made.put(null)
                    return made
                }
                ',', ';' -> {
                    made.put(null)
                    trailing = true
                    continue
                }
                else -> at--
            }
            made.put(value(depth + 1))
            when (next()) {
                ']' -> return made
                ',', ';' -> trailing = true
                else -> fail("Unterminated array")
            }
        }
    }

    private fun string(quote: Char): String {
        val out = StringBuilder()
        while (at < text.length) {
            val char = text[at++]
            if (char == quote) return out.toString()
            if (char != '\\') {
                out.append(char)
                continue
            }
            when (val escape = text.getOrNull(at++) ?: fail("Unterminated escape sequence")) {
                'u' -> {
                    if (at + 4 > text.length) fail("Unterminated escape sequence")
                    out.append((text.substring(at, at + 4).toIntOrNull(16) ?: fail("Invalid escape sequence")).toChar())
                    at += 4
                }
                't' -> out.append('\t')
                'b' -> out.append('\b')
                'n' -> out.append('\n')
                'r' -> out.append('\r')
                'f' -> out.append('\u000C')
                else -> out.append(escape)
            }
        }
        fail("Unterminated string")
    }

    private fun word(): Any {
        val start = at
        while (at < text.length && text[at] !in "{}[]/\\:,=;# \t\u000C\r\n") at++
        val word = text.substring(start, at)
        if (word.isEmpty()) fail("Expected literal value")
        if (word.equals("null", ignoreCase = true)) return JSONObject.NULL
        if (word.equals("true", ignoreCase = true)) return true
        if (word.equals("false", ignoreCase = true)) return false
        if ('.' !in word) {
            val hex = word.startsWith("0x") || word.startsWith("0X")
            (if (hex) word.drop(2).toLongOrNull(16) else word.toLongOrNull())?.let { return if (it in Int.MIN_VALUE..Int.MAX_VALUE) it.toInt() else it }
        }
        return word.toDoubleOrNull()?.takeIf { it.isFinite() } ?: word
    }
}
