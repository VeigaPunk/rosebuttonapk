package dev.rosebutton.apk.bridge

data class LauncherConfig(val text: String = "", val enter: Boolean = false)
data class LightbarConfig(val r: Int = 255, val g: Int = 140, val b: Int = 0)
data class RumbleConfig(val onProfileSwitch: Boolean = false)
data class TouchpadConfig(val enabled: Boolean = true, val sensitivity: Double = 1.0, val acceleration: Boolean = true)
data class StickMouseConfig(val enabled: Boolean = true, val sensitivity: Double = 7.0, val deadZone: Int = 6)
data class ScrollConfig(val deadZone: Int = 20, val sensitivity: Double = 1.0, val horizontal: Boolean = true)
data class GyroConfig(
    val enabled: Boolean = false,
    val sensitivity: Double = 12.0,
    val deadZone: Double = 1.5,
    val activate: String = "",
    val invertX: Boolean = false,
    val invertY: Boolean = false,
)

data class ProfileConfig(
    val profiles: Int = 2,
    val longPressMs: Int = 750,
    val profileLightbar: List<IntArray> = emptyList(),
    val buttons: List<LinkedHashMap<String, String>> = List(5) { LinkedHashMap() },
    val launchers: LinkedHashMap<String, LauncherConfig> = LinkedHashMap(),
    val lightbar: LightbarConfig = LightbarConfig(),
    val rumble: RumbleConfig = RumbleConfig(),
    val touchpad: TouchpadConfig = TouchpadConfig(),
    val stickMouse: StickMouseConfig = StickMouseConfig(),
    val scroll: ScrollConfig = ScrollConfig(),
    val gyro: GyroConfig = GyroConfig(),
    val warnings: List<String> = emptyList(),
) {
    fun summaryJson(active: Int): LinkedHashMap<String, Any?> {
        val launchersJson = LinkedHashMap<String, Any?>()
        for ((name, l) in launchers) launchersJson[name] = Json.obj("text" to l.text, "enter" to l.enter)
        return Json.obj(
            "name" to "android",
            "profiles" to profiles,
            "active" to active,
            "buttons" to ProfileParser.CONTROL_KEYS.size,
            "long_press_ms" to longPressMs,
            "profile_lightbar" to profileLightbar.map { it.toList() },
            "lightbar" to Json.obj("r" to lightbar.r, "g" to lightbar.g, "b" to lightbar.b),
            "rumble" to Json.obj("on_profile_switch" to rumble.onProfileSwitch),
            "touchpad" to Json.obj(
                "enabled" to touchpad.enabled,
                "sensitivity" to touchpad.sensitivity,
                "acceleration" to touchpad.acceleration,
            ),
            "stick_mouse" to Json.obj(
                "enabled" to stickMouse.enabled,
                "sensitivity" to stickMouse.sensitivity,
                "dead_zone" to stickMouse.deadZone,
            ),
            "scroll" to Json.obj(
                "dead_zone" to scroll.deadZone,
                "sensitivity" to scroll.sensitivity,
                "horizontal" to scroll.horizontal,
            ),
            "gyro" to Json.obj(
                "enabled" to gyro.enabled,
                "sensitivity" to gyro.sensitivity,
                "dead_zone" to gyro.deadZone,
                "activate" to gyro.activate,
                "invert_x" to gyro.invertX,
                "invert_y" to gyro.invertY,
            ),
            "launchers" to launchersJson,
        )
    }
}

class ProfileParseException(message: String) : Exception(message)

object ProfileParser {
    val CONTROL_KEYS = listOf(
        "l1", "r1", "l2", "r2", "l2_full", "r2_full", "square", "share", "options", "cross",
        "circle", "triangle", "l3", "r3", "ps", "touchpad", "mute", "dpad_up", "dpad_down",
        "dpad_left", "dpad_right",
    )
    val ALL_BUTTON_KEYS: List<String> = CONTROL_KEYS.flatMap { listOf(it, "${it}_long") }
    private val BUTTON_KEY_SET = ALL_BUTTON_KEYS.toSet()

    private val TABLE_BUTTONS = "buttons"
    private val TABLE_PROFILES = listOf("profile_1", "profile_2", "profile_3", "profile_4")
    private val KNOWN_TABLES = setOf(
        "buttons", "profile_1", "profile_2", "profile_3", "profile_4",
        "lightbar", "rumble", "touchpad", "stick_mouse", "scroll", "gyro",
    )

    fun parse(text: String): ProfileConfig {
        val warnings = ArrayList<String>()
        var profiles = 2
        var longPressMs = 750
        var profileLightbar: List<IntArray> = emptyList()
        val buttonTables = List(5) { LinkedHashMap<String, String>() }
        val launchers = LinkedHashMap<String, LauncherConfig>()
        var lightbar = LightbarConfig()
        var rumble = RumbleConfig()
        var touchpad = TouchpadConfig()
        var stickMouse = StickMouseConfig()
        var scroll = ScrollConfig()
        var gyro = GyroConfig()

        var currentTable: String? = null
        var ignoreTable = false
        val seenKeys = HashMap<String, MutableSet<String>>()
        val seenTables = HashSet<String>()

        val lines = text.split('\n')
        for ((index, rawLine) in lines.withIndex()) {
            val lineNo = index + 1
            val line = stripComment(rawLine).trim()
            if (line.isEmpty()) continue
            if (line.startsWith("[")) {
                if (!line.endsWith("]")) throw ProfileParseException("line $lineNo: malformed table header")
                val header = line.substring(1, line.length - 1).trim()
                if (header.isEmpty()) throw ProfileParseException("line $lineNo: empty table name")
                if (!seenTables.add(header)) throw ProfileParseException("line $lineNo: duplicate table [$header]")
                currentTable = header
                ignoreTable = !(header in KNOWN_TABLES || header == "launchers" || header.startsWith("launchers."))
                if (ignoreTable) warnings.add("line $lineNo: ignoring unknown table [$header]")
                continue
            }
            val eq = findEqualsOutsideQuotes(line)
                ?: throw ProfileParseException("line $lineNo: expected key = value")
            val key = line.substring(0, eq).trim()
            val valueText = line.substring(eq + 1).trim()
            if (key.isEmpty()) throw ProfileParseException("line $lineNo: empty key")
            if (valueText.isEmpty()) throw ProfileParseException("line $lineNo: missing value for $key")
            val value = parseValue(valueText, lineNo)
            val table = currentTable
            val scope = table ?: ""
            val seen = seenKeys.getOrPut(scope) { HashSet() }
            if (!seen.add(key)) throw ProfileParseException("line $lineNo: duplicate key \"$key\"")
            if (table == null) {
                when (key) {
                    "profiles" -> {
                        val v = asInt(value, key, lineNo)
                        profiles = if (v < 1 || v > 5) {
                            warnings.add("profiles must be 1..5; clamping $v")
                            v.coerceIn(1, 5)
                        } else v
                    }
                    "long_press_ms" -> {
                        val v = asInt(value, key, lineNo)
                        if (v < 0) throw ProfileParseException("line $lineNo: long_press_ms must be >= 0")
                        longPressMs = v
                    }
                    "profile_lightbar" -> profileLightbar = parseRgbList(value, lineNo)
                    else -> warnings.add("line $lineNo: ignoring unknown top-level key \"$key\"")
                }
            } else if (ignoreTable) {
                continue
            } else if (table == TABLE_BUTTONS || table in TABLE_PROFILES) {
                val slot = if (table == TABLE_BUTTONS) 0 else TABLE_PROFILES.indexOf(table) + 1
                if (key !in BUTTON_KEY_SET) {
                    warnings.add("line $lineNo: ignoring unknown button key \"$key\"")
                } else {
                    if (value !is String) throw ProfileParseException("line $lineNo: $key must be a string")
                    buttonTables[slot][key] = value
                }
            } else if (table == "launchers" || table.startsWith("launchers.")) {
                val name = if (table == "launchers") key else table.removePrefix("launchers.")
                if (name.isEmpty()) throw ProfileParseException("line $lineNo: empty launcher name")
                if (table == "launchers") {
                    warnings.add("line $lineNo: use [launchers.<name>] tables, ignoring launchers.$key")
                    continue
                }
                val existing = launchers[name] ?: LauncherConfig()
                when (key) {
                    "text" -> {
                        if (value !is String) throw ProfileParseException("line $lineNo: launcher text must be a string")
                        launchers[name] = existing.copy(text = value)
                    }
                    "enter" -> {
                        if (value !is Boolean) throw ProfileParseException("line $lineNo: launcher enter must be a boolean")
                        launchers[name] = existing.copy(enter = value)
                    }
                    else -> warnings.add("line $lineNo: ignoring unknown launcher key \"$key\"")
                }
            } else if (table == "lightbar") {
                val cur = lightbar
                when (key) {
                    "r" -> lightbar = cur.copy(r = asU8(value, key, lineNo))
                    "g" -> lightbar = cur.copy(g = asU8(value, key, lineNo))
                    "b" -> lightbar = cur.copy(b = asU8(value, key, lineNo))
                    else -> warnings.add("line $lineNo: ignoring unknown lightbar key \"$key\"")
                }
            } else if (table == "rumble") {
                when (key) {
                    "on_profile_switch" -> {
                        if (value !is Boolean) throw ProfileParseException("line $lineNo: on_profile_switch must be a boolean")
                        rumble = RumbleConfig(value)
                    }
                    else -> warnings.add("line $lineNo: ignoring unknown rumble key \"$key\"")
                }
            } else if (table == "touchpad") {
                val cur = touchpad
                when (key) {
                    "enabled" -> touchpad = cur.copy(enabled = asBool(value, key, lineNo))
                    "sensitivity" -> touchpad = cur.copy(sensitivity = asNonNegativeDouble(value, key, lineNo))
                    "acceleration" -> touchpad = cur.copy(acceleration = asBool(value, key, lineNo))
                    else -> warnings.add("line $lineNo: ignoring unknown touchpad key \"$key\"")
                }
            } else if (table == "stick_mouse") {
                val cur = stickMouse
                when (key) {
                    "enabled" -> stickMouse = cur.copy(enabled = asBool(value, key, lineNo))
                    "sensitivity" -> stickMouse = cur.copy(sensitivity = asNonNegativeDouble(value, key, lineNo))
                    "dead_zone" -> stickMouse = cur.copy(deadZone = asRange(value, key, lineNo, 0, 127))
                    else -> warnings.add("line $lineNo: ignoring unknown stick_mouse key \"$key\"")
                }
            } else if (table == "scroll") {
                val cur = scroll
                when (key) {
                    "dead_zone" -> scroll = cur.copy(deadZone = asRange(value, key, lineNo, 0, 127))
                    "sensitivity" -> scroll = cur.copy(sensitivity = asNonNegativeDouble(value, key, lineNo))
                    "horizontal" -> scroll = cur.copy(horizontal = asBool(value, key, lineNo))
                    else -> warnings.add("line $lineNo: ignoring unknown scroll key \"$key\"")
                }
            } else if (table == "gyro") {
                val cur = gyro
                when (key) {
                    "enabled" -> gyro = cur.copy(enabled = asBool(value, key, lineNo))
                    "sensitivity" -> gyro = cur.copy(sensitivity = asNonNegativeDouble(value, key, lineNo))
                    "dead_zone" -> gyro = cur.copy(deadZone = asNonNegativeDouble(value, key, lineNo))
                    "activate" -> {
                        if (value !is String) throw ProfileParseException("line $lineNo: activate must be a string")
                        if (value.isNotEmpty() && value.lowercase() !in CONTROL_KEYS) {
                            throw ProfileParseException("line $lineNo: unknown gyro activation control \"$value\"")
                        }
                        gyro = cur.copy(activate = value.lowercase())
                    }
                    "invert_x" -> gyro = cur.copy(invertX = asBool(value, key, lineNo))
                    "invert_y" -> gyro = cur.copy(invertY = asBool(value, key, lineNo))
                    else -> warnings.add("line $lineNo: ignoring unknown gyro key \"$key\"")
                }
            }
        }

        // Fill button tables: missing keys default to "" except PS defaults to profile:next when absent.
        val filledTables = List(5) { slot ->
            val table = buttonTables[slot]
            val out = LinkedHashMap<String, String>()
            for (control in CONTROL_KEYS) {
                for (suffix in listOf("", "_long")) {
                    val key = control + suffix
                    out[key] = when {
                        table.containsKey(key) -> table[key]!!
                        key == "ps" -> "profile:next"
                        else -> ""
                    }
                }
            }
            out
        }

        // Launchers with missing text default to ""; keep them (resolution rejects empty text).
        return ProfileConfig(
            profiles = profiles,
            longPressMs = longPressMs,
            profileLightbar = profileLightbar,
            buttons = filledTables,
            launchers = launchers,
            lightbar = lightbar,
            rumble = rumble,
            touchpad = touchpad,
            stickMouse = stickMouse,
            scroll = scroll,
            gyro = gyro,
            warnings = warnings,
        )
    }

    private fun stripComment(line: String): String {
        var inBasic = false
        var inLiteral = false
        var escaped = false
        for (i in line.indices) {
            val ch = line[i]
            if (inBasic) {
                if (escaped) escaped = false
                else if (ch == '\\') escaped = true
                else if (ch == '"') inBasic = false
            } else if (inLiteral) {
                if (ch == '\'') inLiteral = false
            } else {
                when (ch) {
                    '"' -> inBasic = true
                    '\'' -> inLiteral = true
                    '#' -> return line.substring(0, i)
                }
            }
        }
        return line
    }

    private fun findEqualsOutsideQuotes(line: String): Int? {
        var inBasic = false
        var inLiteral = false
        var escaped = false
        for (i in line.indices) {
            val ch = line[i]
            if (inBasic) {
                if (escaped) escaped = false
                else if (ch == '\\') escaped = true
                else if (ch == '"') inBasic = false
            } else if (inLiteral) {
                if (ch == '\'') inLiteral = false
            } else {
                when (ch) {
                    '"' -> inBasic = true
                    '\'' -> inLiteral = true
                    '=' -> return i
                }
            }
        }
        return null
    }

    private fun parseValue(text: String, lineNo: Int): Any {
        if (text.startsWith("\"")) {
            if (text.length < 2 || !text.endsWith("\"")) throw ProfileParseException("line $lineNo: unterminated string")
            val sb = StringBuilder()
            var i = 1
            while (i < text.length - 1) {
                val ch = text[i]
                if (ch == '\\') {
                    if (i + 1 >= text.length - 1) throw ProfileParseException("line $lineNo: dangling escape")
                    when (val next = text[i + 1]) {
                        '"' -> sb.append('"')
                        '\\' -> sb.append('\\')
                        'n' -> sb.append('\n')
                        't' -> sb.append('\t')
                        else -> throw ProfileParseException("line $lineNo: unsupported escape \\$next")
                    }
                    i += 2
                } else if (ch == '"') {
                    throw ProfileParseException("line $lineNo: unescaped quote in string")
                } else {
                    sb.append(ch)
                    i++
                }
            }
            return sb.toString()
        }
        if (text.startsWith("'")) {
            if (text.length < 2 || !text.endsWith("'")) throw ProfileParseException("line $lineNo: unterminated literal string")
            val inner = text.substring(1, text.length - 1)
            if (inner.contains('\'')) throw ProfileParseException("line $lineNo: unescaped quote in literal string")
            return inner
        }
        if (text == "true") return true
        if (text == "false") return false
        if (text.startsWith("[")) {
            val parser = ArrayValueParser(text, lineNo)
            val value = parser.parseValue()
            parser.skipWs()
            if (!parser.atEnd()) throw ProfileParseException("line $lineNo: trailing characters after array")
            return value
        }
        if (text.matches(Regex("^-?[0-9]+$"))) {
            return text.toLongOrNull() ?: throw ProfileParseException("line $lineNo: integer out of range")
        }
        if (text.matches(Regex("^-?[0-9]+\\.[0-9]+([eE][+-]?[0-9]+)?$")) || text.matches(Regex("^-?[0-9]+[eE][+-]?[0-9]+$"))) {
            return text.toDoubleOrNull() ?: throw ProfileParseException("line $lineNo: invalid number $text")
        }
        throw ProfileParseException("line $lineNo: unsupported value \"$text\"")
    }

    private class ArrayValueParser(val text: String, val lineNo: Int) {
        var pos = 0
        fun atEnd(): Boolean = pos >= text.length
        fun skipWs() { while (pos < text.length && text[pos].isWhitespace()) pos++ }
        fun parseValue(): Any {
            skipWs()
            if (pos >= text.length) throw ProfileParseException("line $lineNo: unexpected end of array")
            if (text[pos] == '[') {
                pos++
                val list = ArrayList<Any>()
                skipWs()
                if (pos < text.length && text[pos] == ']') {
                    pos++
                    return list
                }
                while (true) {
                    list.add(parseValue())
                    skipWs()
                    if (pos >= text.length) throw ProfileParseException("line $lineNo: unterminated array")
                    when (text[pos]) {
                        ',' -> { pos++; continue }
                        ']' -> { pos++; return list }
                        else -> throw ProfileParseException("line $lineNo: expected ',' or ']' in array")
                    }
                }
            }
            val start = pos
            if (text[pos] == '-') pos++
            while (pos < text.length && text[pos].isDigit()) pos++
            if (pos == start || (pos == start + 1 && text[start] == '-')) {
                throw ProfileParseException("line $lineNo: arrays may only contain integers")
            }
            val token = text.substring(start, pos)
            return token.toLongOrNull() ?: throw ProfileParseException("line $lineNo: integer out of range")
        }
    }

    private fun parseRgbList(value: Any, lineNo: Int): List<IntArray> {
        if (value !is List<*>) throw ProfileParseException("line $lineNo: profile_lightbar must be an array of [r,g,b]")
        val out = ArrayList<IntArray>()
        for (item in value.take(5)) {
            if (item !is List<*> || item.size != 3) {
                throw ProfileParseException("line $lineNo: profile_lightbar entries must be [r,g,b]")
            }
            val rgb = IntArray(3)
            for (i in 0..2) {
                val v = item[i] as? Long ?: throw ProfileParseException("line $lineNo: profile_lightbar entries must be integers")
                if (v < 0 || v > 255) throw ProfileParseException("line $lineNo: profile_lightbar values must be 0..255")
                rgb[i] = v.toInt()
            }
            out.add(rgb)
        }
        return out
    }

    private fun asInt(value: Any, key: String, lineNo: Int): Int {
        val v = value as? Long ?: throw ProfileParseException("line $lineNo: $key must be an integer")
        if (v < Int.MIN_VALUE || v > Int.MAX_VALUE) throw ProfileParseException("line $lineNo: $key out of range")
        return v.toInt()
    }

    private fun asRange(value: Any, key: String, lineNo: Int, min: Int, max: Int): Int {
        val v = asInt(value, key, lineNo)
        if (v < min || v > max) throw ProfileParseException("line $lineNo: $key must be $min..$max")
        return v
    }

    private fun asU8(value: Any, key: String, lineNo: Int): Int = asRange(value, key, lineNo, 0, 255)

    private fun asBool(value: Any, key: String, lineNo: Int): Boolean =
        value as? Boolean ?: throw ProfileParseException("line $lineNo: $key must be a boolean")

    private fun asNonNegativeDouble(value: Any, key: String, lineNo: Int): Double {
        val d = when (value) {
            is Long -> value.toDouble()
            is Double -> value
            else -> throw ProfileParseException("line $lineNo: $key must be a number")
        }
        if (!d.isFinite() || d < 0) throw ProfileParseException("line $lineNo: $key must be >= 0")
        return d
    }
}
