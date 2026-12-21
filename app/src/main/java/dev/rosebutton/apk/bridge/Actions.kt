package dev.rosebutton.apk.bridge

import java.util.Locale

data class ResolvedAction(
    val raw: String,
    val type: String,
    val kind: String,
    val fields: LinkedHashMap<String, Any?> = LinkedHashMap(),
    val androidCommand: String? = null,
    val bridgeCommand: String? = null,
    val pointer: LinkedHashMap<String, Any?>? = null,
    val profileChange: String? = null,
    val profileTarget: Int? = null,
    val inner: ResolvedAction? = null,
    val steps: List<ResolvedAction>? = null,
    val macroSteps: List<Map<String, Any?>>? = null,
) {
    fun toJson(): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["raw"] = raw
        out["type"] = type
        out["kind"] = kind
        for ((k, v) in fields) out[k] = v
        return out
    }

    val isHold: Boolean get() = type == "hold" || kind == "hold"
    val isRepeat: Boolean get() = type == "repeat"
    val isProfileSwitch: Boolean get() = type == "profile"

    /** True when this action (recursively through seq:) may be used as a `_long` action. */
    val isLongAllowed: Boolean
        get() = when {
            isHold || isRepeat || isProfileSwitch -> false
            type == "seq" -> steps?.all { it.isLongAllowed } ?: true
            else -> true
        }
}

object ActionResolver {
    val KEYCODES: LinkedHashMap<String, Int> = linkedMapOf(
        "back" to 4,
        "home" to 3,
        "recents" to 187,
        "app-switch" to 187,
        "enter" to 66,
        "escape" to 111,
        "del" to 67,
        "tab" to 61,
        "space" to 62,
        "up" to 19,
        "down" to 20,
        "left" to 21,
        "right" to 22,
        "volume-up" to 24,
        "volume-down" to 25,
        "volume-mute" to 164,
        "power" to 26,
        "menu" to 82,
        "search" to 84,
        "media-play" to 126,
        "media-next" to 87,
        "media-prev" to 85,
        "media-pause" to 127,
    )

    /** Macro key aliases accepted in addition to the canonical Android key names. */
    private val MACRO_KEYCODES: LinkedHashMap<String, Int> = LinkedHashMap<String, Int>().apply {
        putAll(KEYCODES)
        put("contextmenu", 82)
        put("apps", 82)
        put("return", 66)
        put("esc", 111)
        put("delete", 67)
        put("backspace", 67)
        put("ctrl", 113)
        put("control", 113)
        put("shift", 59)
        put("alt", 57)
        put("super", 117)
        put("meta", 117)
        put("win", 117)
    }

    private val WHITESPACE_RE = Regex("\\s+")
    private val DIGITS_RE = Regex("^[0-9]+$")
    private val AM_TOKEN_RE = Regex("^[A-Za-z0-9_.$-]+$")
    private val SIMPLE_SHELL_ARG_RE = Regex("^[A-Za-z0-9_%.,:/@+=-]+$")

    fun keycodeForName(name: String): Int? {
        KEYCODES[name]?.let { return it }
        if (name.length == 1) {
            val ch = name[0]
            if (ch in 'a'..'z') return 29 + (ch - 'a')
            if (ch in 'A'..'Z') return 29 + (ch - 'A')
            if (ch in '0'..'9') return 7 + (ch - '0')
        }
        return null
    }

    private fun macroKeycode(name: String): Int? {
        val lower = name.lowercase(Locale.ROOT)
        MACRO_KEYCODES[lower]?.let { return it }
        if (lower.length == 1) {
            val ch = lower[0]
            if (ch in 'a'..'z') return 29 + (ch - 'a')
            if (ch in '0'..'9') return 7 + (ch - '0')
        }
        return null
    }

    /** POSIX single-quote an argument only when it contains shell-special characters. */
    fun shellQuoteArg(value: String): String {
        if (SIMPLE_SHELL_ARG_RE.matches(value)) return value
        return "'" + value.replace("'", "'\\''") + "'"
    }

    fun escapeAndroidText(text: String): String = text.replace(" ", "%s")

    fun androidTextCommand(text: String, enter: Boolean): String {
        val base = "input text ${shellQuoteArg(escapeAndroidText(text))}"
        return if (enter) "$base; sleep 0.016; input keyevent 66" else base
    }

    private fun hasLineBreakOrNul(value: String): Boolean =
        value.any { it == '\r' || it == '\n' || it == '\u0000' }

    fun resolve(raw: String, launchers: Map<String, LauncherConfig>): ResolvedAction? {
        if (raw.isEmpty()) return null
        if (hasLineBreakOrNul(raw)) return null
        if (raw.startsWith("android:")) return resolveAndroid(raw, raw.removePrefix("android:"))
        if (raw.startsWith("bridge:")) {
            val cmd = raw.removePrefix("bridge:").trim()
            if (cmd.isEmpty()) return null
            if (CommandParser.parse(cmd) !is CommandParseResult.Ok) return null
            return ResolvedAction(
                raw = raw, type = "bridge", kind = "command",
                fields = linkedMapOf("command" to cmd),
                bridgeCommand = cmd,
            )
        }
        if (raw.startsWith("rumble:")) return resolveRumble(raw, raw.removePrefix("rumble:"))
        if (raw.startsWith("profile:")) return resolveProfile(raw, raw.removePrefix("profile:"))
        if (raw.startsWith("launcher:")) {
            val name = raw.removePrefix("launcher:")
            val launcher = launchers[name] ?: return null
            if (launcher.text.isEmpty()) return null
            if (hasLineBreakOrNul(launcher.text)) return null
            return ResolvedAction(
                raw = raw, type = "android", kind = "launcher",
                fields = linkedMapOf("name" to name, "text" to launcher.text, "enter" to launcher.enter),
                androidCommand = androidTextCommand(launcher.text, launcher.enter),
            )
        }
        if (raw.startsWith("text:")) {
            val literal = raw.removePrefix("text:")
            if (literal.isEmpty() || hasLineBreakOrNul(literal)) return null
            return ResolvedAction(
                raw = raw, type = "android", kind = "text",
                fields = linkedMapOf("text" to literal),
                androidCommand = androidTextCommand(literal, false),
            )
        }
        if (raw.startsWith("line:")) {
            val literal = raw.removePrefix("line:")
            if (literal.isEmpty() || hasLineBreakOrNul(literal)) return null
            return ResolvedAction(
                raw = raw, type = "android", kind = "line",
                fields = linkedMapOf("text" to literal, "enter" to true),
                androidCommand = androidTextCommand(literal, true),
            )
        }
        if (raw.startsWith("hold:")) {
            val rest = raw.removePrefix("hold:")
            if (!rest.startsWith("mouse:")) return null
            val button = rest.removePrefix("mouse:")
            if (button != "left" && button != "right" && button != "middle") return null
            return ResolvedAction(
                raw = raw, type = "mouse", kind = "hold",
                fields = linkedMapOf("button" to button),
                pointer = linkedMapOf("dx" to 0, "dy" to 0, "button" to button),
            )
        }
        if (raw.startsWith("mouse:")) {
            val button = raw.removePrefix("mouse:")
            if (button != "left" && button != "right" && button != "middle") return null
            return ResolvedAction(
                raw = raw, type = "mouse", kind = "click",
                fields = linkedMapOf("button" to button),
                pointer = linkedMapOf("dx" to 0, "dy" to 0, "button" to button),
            )
        }
        if (raw.startsWith("repeat:")) {
            val rest = raw.removePrefix("repeat:")
            val inner = resolve(rest, launchers) ?: return null
            if (inner.type != "android" || inner.androidCommand == null) return null
            return ResolvedAction(
                raw = raw, type = "repeat", kind = "repeat",
                fields = linkedMapOf(
                    "delay_ms" to 300,
                    "interval_ms" to 100,
                    "inner" to inner.toJson(),
                ),
                androidCommand = inner.androidCommand,
                inner = inner,
            )
        }
        if (raw.startsWith("seq:")) {
            val rest = raw.removePrefix("seq:").trim()
            if (rest.isEmpty()) return null
            val tokens = rest.split(WHITESPACE_RE)
            if (tokens.size < 2) return null
            val actions = ArrayList<ResolvedAction>()
            for (tok in tokens) {
                if (tok.startsWith("seq:")) return null
                val a = resolve(tok, launchers) ?: return null
                actions.add(a)
            }
            val allAndroid = actions.all { it.androidCommand != null }
            val allBridge = actions.all { it.bridgeCommand != null }
            return ResolvedAction(
                raw = raw, type = "seq", kind = "seq",
                fields = linkedMapOf("actions" to actions.map { it.toJson() }),
                androidCommand = if (allAndroid) actions.joinToString("; ") { it.androidCommand!! } else null,
                bridgeCommand = if (allBridge) actions.joinToString("; ") { it.bridgeCommand!! } else null,
                steps = actions,
            )
        }
        if (raw.startsWith("macro:")) return resolveMacro(raw, raw.removePrefix("macro:"))
        if (raw == "mic:toggle") {
            return ResolvedAction(
                raw = raw, type = "bridge", kind = "mic-toggle",
                fields = linkedMapOf("command" to "mic toggle"),
                bridgeCommand = "mic toggle",
            )
        }
        if (raw in KEYCODES) {
            val code = KEYCODES[raw]!!
            return ResolvedAction(
                raw = raw, type = "android", kind = "key",
                fields = linkedMapOf("keycode" to code, "name" to raw),
                androidCommand = "input keyevent $code",
            )
        }
        return null
    }

    private fun resolveAndroid(raw: String, rest: String): ResolvedAction? {
        if (rest.startsWith("key:")) {
            val name = rest.removePrefix("key:")
            val code = KEYCODES[name] ?: return null
            return ResolvedAction(
                raw = raw, type = "android", kind = "key",
                fields = linkedMapOf("keycode" to code, "name" to name),
                androidCommand = "input keyevent $code",
            )
        }
        if (rest.startsWith("keycode:")) {
            val token = rest.removePrefix("keycode:")
            if (!token.matches(Regex("^(?:0|[1-9][0-9]*)$"))) return null
            val code = token.toIntOrNull() ?: return null
            if (code !in 0..360) return null
            return ResolvedAction(
                raw = raw, type = "android", kind = "key",
                fields = linkedMapOf("keycode" to code, "name" to null),
                androidCommand = "input keyevent $code",
            )
        }
        if (rest.startsWith("text:")) {
            val literal = rest.removePrefix("text:")
            if (literal.isEmpty() || hasLineBreakOrNul(literal)) return null
            return ResolvedAction(
                raw = raw, type = "android", kind = "text",
                fields = linkedMapOf("text" to literal),
                androidCommand = androidTextCommand(literal, false),
            )
        }
        if (rest.startsWith("tap:")) {
            val parts = rest.removePrefix("tap:").split(",")
            if (parts.size != 2) return null
            val x = parseCoord(parts[0]) ?: return null
            val y = parseCoord(parts[1]) ?: return null
            return ResolvedAction(
                raw = raw, type = "android", kind = "tap",
                fields = linkedMapOf("x" to x, "y" to y),
                androidCommand = "input tap $x $y",
            )
        }
        if (rest.startsWith("swipe:")) {
            val parts = rest.removePrefix("swipe:").split(",")
            if (parts.size != 5) return null
            val x1 = parseCoord(parts[0]) ?: return null
            val y1 = parseCoord(parts[1]) ?: return null
            val x2 = parseCoord(parts[2]) ?: return null
            val y2 = parseCoord(parts[3]) ?: return null
            val ms = parts[4].takeIf { it.matches(DIGITS_RE) }?.toIntOrNull() ?: return null
            if (ms !in 1..60000) return null
            return ResolvedAction(
                raw = raw, type = "android", kind = "swipe",
                fields = linkedMapOf("x1" to x1, "y1" to y1, "x2" to x2, "y2" to y2, "ms" to ms),
                androidCommand = "input swipe $x1 $y1 $x2 $y2 $ms",
            )
        }
        if (rest.startsWith("am:")) {
            val am = rest.removePrefix("am:")
            if (am.isEmpty() || am != am.trim()) return null
            val tokens = am.split(WHITESPACE_RE)
            if (tokens.isEmpty()) return null
            when (tokens[0]) {
                "start" -> {
                    if (tokens.size != 3 || tokens[1] != "-n") return null
                    val component = tokens[2]
                    val slash = component.indexOf('/')
                    if (slash <= 0 || slash != component.lastIndexOf('/') || slash == component.length - 1) return null
                    val pkg = component.substring(0, slash)
                    val activity = component.substring(slash + 1)
                    if (!AM_TOKEN_RE.matches(pkg) || !AM_TOKEN_RE.matches(activity)) return null
                    return ResolvedAction(
                        raw = raw, type = "android", kind = "am-start",
                        fields = linkedMapOf("package" to pkg, "activity" to activity),
                        androidCommand = "am start -n ${shellQuoteArg(pkg)}/${shellQuoteArg(activity)}",
                    )
                }
                "broadcast" -> {
                    if (tokens.size != 2) return null
                    val action = tokens[1]
                    if (!AM_TOKEN_RE.matches(action)) return null
                    return ResolvedAction(
                        raw = raw, type = "android", kind = "am-broadcast",
                        fields = linkedMapOf("action" to action),
                        androidCommand = "am broadcast -a ${shellQuoteArg(action)}",
                    )
                }
                else -> return null
            }
        }
        return null
    }

    private fun parseCoord(token: String): Int? {
        if (!token.matches(DIGITS_RE)) return null
        val v = token.toIntOrNull() ?: return null
        if (v > 100000) return null
        return v
    }

    private fun resolveRumble(raw: String, rest: String): ResolvedAction? {
        val parts = rest.split(",")
        if (parts.size != 3) return null
        if (!parts.all { it.matches(DIGITS_RE) }) return null
        val left = parts[0].toIntOrNull() ?: return null
        val right = parts[1].toIntOrNull() ?: return null
        val ms = parts[2].toIntOrNull() ?: return null
        if (left !in 0..255 || right !in 0..255 || ms !in 0..65535) return null
        val bridge = if (ms == 0) "rumble stop" else "rumble $left $right $ms"
        return ResolvedAction(
            raw = raw, type = "bridge", kind = "rumble",
            fields = linkedMapOf("left" to left, "right" to right, "ms" to ms),
            bridgeCommand = bridge,
        )
    }

    private fun resolveProfile(raw: String, rest: String): ResolvedAction? {
        if (rest == "next" || rest == "prev") {
            return ResolvedAction(
                raw = raw, type = "profile", kind = rest,
                profileChange = rest,
            )
        }
        if (!rest.matches(DIGITS_RE)) return null
        val n = rest.toIntOrNull() ?: return null
        if (n !in 1..5) return null
        return ResolvedAction(
            raw = raw, type = "profile", kind = "select",
            fields = linkedMapOf("profile" to n),
            profileChange = "select",
            profileTarget = n,
        )
    }

    private fun resolveMacro(raw: String, rest: String): ResolvedAction? {
        if (rest.isEmpty()) return null
        val steps = ArrayList<Map<String, Any?>>()
        val codes = ArrayList<Int>()
        var i = 0
        while (i < rest.length) {
            while (i < rest.length && rest[i].isWhitespace()) i++
            if (i >= rest.length) break
            if (rest[i] == '"') {
                val sb = StringBuilder()
                i++
                var closed = false
                while (i < rest.length) {
                    val ch = rest[i]
                    if (ch == '"') {
                        closed = true
                        i++
                        break
                    }
                    if (ch == '\\') {
                        if (i + 1 >= rest.length) return null
                        val next = rest[i + 1]
                        if (next != '"' && next != '\\') return null
                        sb.append(next)
                        i += 2
                    } else {
                        sb.append(ch)
                        i++
                    }
                }
                if (!closed) return null
                if (i < rest.length && !rest[i].isWhitespace()) return null
                val text = sb.toString()
                if (text.isEmpty()) return null
                steps.add(linkedMapOf("type" to "text", "text" to text))
                codes.add(-1)
                continue
            }
            val start = i
            while (i < rest.length && !rest[i].isWhitespace()) i++
            val token = rest.substring(start, i)
            when {
                token.startsWith("+") || token.startsWith("-") -> {
                    val keyName = token.substring(1)
                    val code = macroKeycode(keyName) ?: return null
                    steps.add(
                        linkedMapOf(
                            "type" to if (token[0] == '+') "down" else "up",
                            "key" to keyName,
                        ),
                    )
                    codes.add(code)
                }
                token.startsWith("~") -> {
                    val msToken = token.substring(1)
                    if (!msToken.matches(DIGITS_RE)) return null
                    val ms = msToken.toIntOrNull() ?: return null
                    if (ms !in 0..5000) return null
                    steps.add(linkedMapOf("type" to "wait", "ms" to ms))
                    codes.add(-1)
                }
                else -> return null
            }
        }
        if (steps.isEmpty()) return null
        val commands = ArrayList<String>()
        for ((index, step) in steps.withIndex()) {
            when (step["type"]) {
                "down", "up" -> commands.add("input keyevent ${codes[index]}")
                "wait" -> {
                    val ms = step["ms"] as Int
                    if (ms > 0) commands.add("sleep " + String.format(Locale.ROOT, "%.3f", ms / 1000.0))
                }
                "text" -> {
                    val text = step["text"] as String
                    commands.add("input text ${shellQuoteArg(escapeAndroidText(text))}")
                }
            }
        }
        return ResolvedAction(
            raw = raw, type = "macro", kind = "macro",
            fields = linkedMapOf("steps" to steps),
            androidCommand = commands.joinToString("; "),
            macroSteps = steps,
        )
    }
}
