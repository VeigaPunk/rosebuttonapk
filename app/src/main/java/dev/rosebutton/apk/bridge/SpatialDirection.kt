package dev.rosebutton.apk.bridge

import java.util.Locale

/**
 * Pure-JVM deterministic `rb_spatial` -> focal/crop/zoom/nav direction mapping.
 *
 * Mirrors `tools/dualsense-bridge/src/spatial-direction.mjs` byte-for-byte: fixed key order,
 * IEEE-754 double arithmetic (`sqrt(x*x + y*y)` instead of `hypot`), and 2-decimal rounding via
 * `floor(v * 100 + 0.5) / 100`. Integral numeric outputs are stored as Int so `Json.stringify`
 * matches JavaScript `JSON.stringify` (`1`, not `1.0`).
 *
 * No `android.*` imports; callable from BridgeRuntime/RosebuttonNative and JUnit tests.
 */
object SpatialDirection {
    const val PAN_DEADZONE_DEG = 15.0
    const val PAN_MAX_DEG = 90.0
    const val PAN_GAIN = 0.25
    const val STICK_DEADZONE = 0.2
    const val DEFAULT_FOCAL = 0.5

    val NAV_VALUES = listOf("next", "prev", "up", "down", "select", "none")
    val MODES = listOf("auto", "touch", "dualsense", "cell", "norm", "continuous")

    private val NAV_SET = NAV_VALUES.toSet()
    private val MODE_SET = MODES.toSet()

    private fun invalid(message: String): OpenDesignException =
        OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, message)

    private fun cleanZero(v: Double): Double = if (v == 0.0) 0.0 else v

    private fun asMap(value: Any?): Map<*, *>? = value as? Map<*, *>

    @Suppress("UNCHECKED_CAST")
    private fun asStringMap(value: Any?): Map<String, Any?>? = value as? Map<String, Any?>

    private fun finite(value: Any?): Double? = when (value) {
        is Number -> value.toDouble().takeIf { it.isFinite() }
        else -> null
    }

    private fun sqrtMag(x: Double, y: Double): Double = Math.sqrt(x * x + y * y)

    fun clamp01(v: Double): Double {
        if (!v.isFinite()) return 0.0
        return Math.max(0.0, Math.min(1.0, cleanZero(v)))
    }

    fun clampUnit(v: Double): Double {
        if (!v.isFinite()) return 0.0
        return Math.max(-1.0, Math.min(1.0, cleanZero(v)))
    }

    /** Signed tilt normalization: 15 deg deadzone, 90 deg saturation, clamped -1..1. */
    fun tiltNorm(deg: Double): Double {
        if (!deg.isFinite()) return 0.0
        val mag = Math.min(1.0, Math.max(0.0, (Math.abs(deg) - PAN_DEADZONE_DEG) / (PAN_MAX_DEG - PAN_DEADZONE_DEG)))
        return if (deg < 0.0) cleanZero(-mag) else cleanZero(mag)
    }

    /** Focal offset from pose: roll right -> x+, nose up -> y-, upside down -> zero. */
    fun panOffset(pitchDeg: Double, rollDeg: Double, upsideDown: Boolean = false): Pair<Double, Double> {
        if (upsideDown) return 0.0 to 0.0
        return cleanZero(tiltNorm(rollDeg) * PAN_GAIN) to cleanZero(-tiltNorm(pitchDeg) * PAN_GAIN)
    }

    private fun round2(v: Double): Double = cleanZero(Math.floor(v * 100.0 + 0.5) / 100.0)

    private fun roundInt(v: Double): Int = Math.floor(v + 0.5).toInt()

    /** ECMAScript `String.prototype.trim`: strips WhiteSpace + LineTerminator, not U+001C..U+001F. */
    private fun jsTrim(s: String): String =
        s.trim { ch -> (ch.isWhitespace() && ch.code !in 0x1C..0x1F) || ch == '\uFEFF' }

    private fun mapNav(raw: Any?): String? {
        val s = (raw as? String)?.let { jsTrim(it).lowercase(Locale.ROOT) } ?: return null
        if (s in NAV_SET) return s
        return when (s) {
            "right", "up-right", "down-right" -> "next"
            "left", "up-left", "down-left" -> "prev"
            "up" -> "up"
            "down" -> "down"
            else -> null
        }
    }

    private fun dpadObjectDirection(dpad: Map<*, *>): String {
        val up = dpad["up"] == true
        val down = dpad["down"] == true
        val left = dpad["left"] == true
        val right = dpad["right"] == true
        if (up && right) return "up-right"
        if (up && left) return "up-left"
        if (down && right) return "down-right"
        if (down && left) return "down-left"
        if (up) return "up"
        if (down) return "down"
        if (left) return "left"
        if (right) return "right"
        return "none"
    }

    fun resolveNav(snapshot: Map<String, Any?>?): String {
        val snap: Map<String, Any?> = snapshot ?: emptyMap()
        val nav = snap["nav"]
        if (nav is String) {
            mapNav(nav)?.let { return it }
        }
        val dpad = snap["dpad"]
        if (dpad is String) {
            mapNav(dpad)?.let { return it }
        } else if (dpad is Map<*, *>) {
            mapNav(dpadObjectDirection(dpad))?.let { return it }
        }
        return "none"
    }

    private fun isNonEmptyMap(value: Any?): Boolean {
        val map = asMap(value) ?: return false
        return map.isNotEmpty()
    }

    fun hasSamples(snapshot: Map<String, Any?>?): Boolean {
        if (snapshot == null || snapshot.isEmpty()) return false
        val reports = finite(snapshot["reports"])
        if (reports != null && reports > 0.0) return true
        if (isNonEmptyMap(snapshot["pose"])) return true
        val touches = snapshot["touches"] as? List<*>
        if (touches != null && touches.isNotEmpty()) return true
        if (isNonEmptyMap(snapshot["sticks"])) return true
        val nav = snapshot["nav"]
        if (nav is String) {
            val mapped = mapNav(nav)
            if (mapped != null && mapped != "none") return true
        }
        val dpad = snapshot["dpad"]
        if (dpad is String) {
            val mapped = mapNav(dpad)
            if (mapped != null && mapped != "none") return true
        } else if (dpad is Map<*, *>) {
            val mapped = mapNav(dpadObjectDirection(dpad))
            if (mapped != null && mapped != "none") return true
        }
        return false
    }

    private fun firstTouch(touches: List<*>?): Map<*, *>? {
        if (touches == null) return null
        var best: Map<*, *>? = null
        var bestSlot = Double.POSITIVE_INFINITY
        for (i in touches.indices) {
            val t = asMap(touches[i]) ?: continue
            val slot = finite(t["slot"]) ?: i.toDouble()
            if (slot < bestSlot) {
                best = t
                bestSlot = slot
            }
        }
        return best
    }

    private fun cellFromNorm(nx: Double, ny: Double): Pair<Int, Int> {
        val col = Math.min(2, Math.max(0, Math.floor(clamp01(nx) * 3.0).toInt()))
        val row = Math.min(2, Math.max(0, Math.floor(clamp01(ny) * 3.0).toInt()))
        return col to row
    }

    private fun cellFromTouch(touch: Map<*, *>): Pair<Int, Int> {
        val cellX = finite(touch["cell_x"])
        val cellY = finite(touch["cell_y"])
        val nx = finite(touch["norm_x"])
        val ny = finite(touch["norm_y"])
        val derived = cellFromNorm(nx ?: 0.0, ny ?: 0.0)
        val col = if (cellX == null) derived.first else Math.min(2, Math.max(0, Math.floor(cellX).toInt()))
        val row = if (cellY == null) derived.second else Math.min(2, Math.max(0, Math.floor(cellY).toInt()))
        return col to row
    }

    private fun cellCenter(cell: Pair<Int, Int>): Pair<Double, Double> =
        cleanZero((cell.first + 0.5) / 3.0) to cleanZero((cell.second + 0.5) / 3.0)

    private fun stickMap(snapshot: Map<String, Any?>?, side: String): Map<*, *>? {
        val sticks = asMap(snapshot?.get("sticks")) ?: return null
        return asMap(sticks[side])
    }

    private fun poseUpsideDown(pitchDeg: Double, rollDeg: Double): Boolean {
        val yNeg = Math.abs(pitchDeg) > 90.0 || Math.abs(rollDeg) > 90.0
        if (!yNeg) return false
        val pitchRad = pitchDeg * (Math.PI / 180.0)
        val rollRad = rollDeg * (Math.PI / 180.0)
        val tanP = Math.tan(pitchRad)
        val tanR = Math.tan(rollRad)
        val cosTilt = 1.0 / Math.sqrt(1.0 + tanP * tanP + tanR * tanR)
        return cosTilt >= 0.7
    }

    private fun isUpsideDown(pose: Map<*, *>?, extensions: Map<*, *>?): Boolean {
        if (pose?.get("tilt") == "upside down") return true
        val extTilt = finite(extensions?.get("tilt_from_flat_deg"))
        if (extTilt != null && extTilt >= 134.42700400080568) return true
        val pitch = finite(pose?.get("pitch_deg")) ?: 0.0
        val roll = finite(pose?.get("roll_deg")) ?: 0.0
        return poseUpsideDown(pitch, roll)
    }

    private fun rightStickZoom(stick: Map<*, *>?): Double {
        if (stick == null) return 0.0
        val x = finite(stick["x"])
        val y = finite(stick["y"])
        var mag = if (x != null || y != null) {
            sqrtMag(x ?: 0.0, y ?: 0.0)
        } else {
            val m = finite(stick["magnitude"])
            if (m == null) 0.0 else Math.abs(m)
        }
        mag = clamp01(mag)
        return if (mag <= STICK_DEADZONE) 0.0 else mag
    }

    private fun normalizeMode(mode: String?): String {
        if (mode == null) return "auto"
        val m = jsTrim(mode).lowercase(Locale.ROOT)
        if (m.isEmpty()) return "auto"
        if (m !in MODE_SET) throw invalid("unknown mode \"$mode\"")
        return m
    }

    private fun numOut(v: Double): Any {
        val c = cleanZero(v)
        if (c.isFinite() && c == Math.floor(c) && Math.abs(c) <= 9_007_199_254_740_992.0) {
            return if (c >= Int.MIN_VALUE.toDouble() && c <= Int.MAX_VALUE.toDouble()) c.toInt() else c.toLong()
        }
        return c
    }

    /**
     * ECMAScript-compatible JSON number text (`Number::toString` / `JSON.stringify` rules):
     * decimal notation down to 1e-6, lowercase `e` outside that range, no `1.0`. Java's
     * `Double.toString` switches to uppercase `E` below 1e-3, so [Json.stringify] alone is not
     * byte-identical to JS for small focal values.
     */
    private fun jsNumber(value: Double): String {
        if (!value.isFinite()) return "null"
        if (value == 0.0) return "0"
        val negative = value < 0.0
        val abs = Math.abs(value)
        val decimal = if (abs < java.lang.Double.MIN_NORMAL) {
            val exact = java.math.BigDecimal(abs)
            var shortest: java.math.BigDecimal? = null
            for (p in 1..17) {
                val rounded = exact.round(java.math.MathContext(p, java.math.RoundingMode.HALF_EVEN))
                if (rounded.toDouble() == abs) {
                    shortest = rounded
                    break
                }
            }
            (shortest ?: java.math.BigDecimal(java.lang.Double.toString(abs))).stripTrailingZeros()
        } else {
            java.math.BigDecimal(java.lang.Double.toString(abs)).stripTrailingZeros()
        }
        val digits = decimal.unscaledValue().abs().toString()
        val n = digits.length - decimal.scale()
        val body = when {
            n in digits.length..21 -> digits + "0".repeat(n - digits.length)
            n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
            n in -5..0 -> "0." + "0".repeat(-n) + digits
            else -> {
                val exp = n - 1
                val mantissa = if (digits.length == 1) digits else digits.substring(0, 1) + "." + digits.substring(1)
                mantissa + "e" + (if (exp >= 0) "+" else "-") + Math.abs(exp)
            }
        }
        return if (negative) "-$body" else body
    }

    private fun writeJsonString(sb: StringBuilder, s: String) {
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

    private fun writeJson(sb: StringBuilder, value: Any?) {
        when (value) {
            null -> sb.append("null")
            is Boolean -> sb.append(if (value) "true" else "false")
            is Int, is Short, is Byte -> sb.append(value.toString())
            is Long -> {
                if (value >= -9_007_199_254_740_992L && value <= 9_007_199_254_740_992L) {
                    sb.append(value.toString())
                } else {
                    sb.append(jsNumber(value.toDouble()))
                }
            }
            is Double -> sb.append(jsNumber(value))
            is Float -> sb.append(jsNumber(value.toDouble()))
            is String -> writeJsonString(sb, value)
            is Map<*, *> -> {
                sb.append('{')
                var first = true
                for ((k, v) in value) {
                    if (!first) sb.append(',')
                    first = false
                    writeJsonString(sb, k.toString())
                    sb.append(':')
                    writeJson(sb, v)
                }
                sb.append('}')
            }
            is Iterable<*> -> {
                sb.append('[')
                var first = true
                for (v in value) {
                    if (!first) sb.append(',')
                    first = false
                    writeJson(sb, v)
                }
                sb.append(']')
            }
            is Array<*> -> writeJson(sb, value.asList())
            is IntArray -> writeJson(sb, value.toList())
            is DoubleArray -> writeJson(sb, value.toList())
            is BooleanArray -> writeJson(sb, value.toList())
            else -> writeJsonString(sb, value.toString())
        }
    }

    /** Compact JSON matching JavaScript `JSON.stringify` for direction output and snapshots. */
    fun stringify(value: Any?): String = StringBuilder().also { writeJson(it, value) }.toString()

    /**
     * §1.7 deterministic direction mapping.
     *
     * Output key order: ok, source, focal{x,y}, crop{x,y,w,h}, zoom, nav, pan{dx,dy},
     * grid{col,row}|null, target{width,height}.
     */
    fun direction(
        snapshot: Map<String, Any?>?,
        targetWidth: Int,
        targetHeight: Int,
        touch: Map<String, Any?>? = null,
        mode: String? = null,
    ): LinkedHashMap<String, Any?> {
        if (targetWidth <= 0) throw invalid("targetWidth must be a positive integer")
        if (targetHeight <= 0) throw invalid("targetHeight must be a positive integer")
        val m = normalizeMode(mode)
        val snap: Map<String, Any?> = snapshot ?: emptyMap()
        if (m == "touch" && touch == null) throw invalid("mode touch requires an explicit touch object")
        if (touch != null) {
            if (finite(touch["norm_x"]) == null || finite(touch["norm_y"]) == null) {
                throw invalid("touch norm_x and norm_y must be finite numbers")
            }
        }

        val samples = hasSamples(snap)
        val snapTouches = snap["touches"] as? List<*>
        val snapTouch = firstTouch(snapTouches)
        val useExplicit = m != "dualsense" && touch != null

        val source: String
        var baseX = DEFAULT_FOCAL
        var baseY = DEFAULT_FOCAL
        var grid: LinkedHashMap<String, Any?>? = null
        if (useExplicit) {
            source = "touch"
            val nx = clamp01(finite(touch!!["norm_x"])!!)
            val ny = clamp01(finite(touch["norm_y"])!!)
            val cell = cellFromNorm(nx, ny)
            grid = Json.obj("col" to cell.first, "row" to cell.second)
            if (m == "cell") {
                val center = cellCenter(cell)
                baseX = center.first
                baseY = center.second
            } else {
                baseX = nx
                baseY = ny
            }
        } else if (samples && snapTouch != null) {
            source = "dualsense"
            val cell = cellFromTouch(snapTouch)
            grid = Json.obj("col" to cell.first, "row" to cell.second)
            if (m == "norm" || m == "continuous") {
                val nx = finite(snapTouch["norm_x"])
                val ny = finite(snapTouch["norm_y"])
                if (nx != null && ny != null) {
                    baseX = clamp01(nx)
                    baseY = clamp01(ny)
                } else {
                    val center = cellCenter(cell)
                    baseX = center.first
                    baseY = center.second
                }
            } else {
                val center = cellCenter(cell)
                baseX = center.first
                baseY = center.second
            }
        } else if (samples) {
            source = "dualsense"
        } else {
            source = "default"
        }

        val pose = asMap(snap["pose"])
        val pitch = finite(pose?.get("pitch_deg")) ?: 0.0
        val roll = finite(pose?.get("roll_deg")) ?: 0.0
        val upsideDown = isUpsideDown(pose, asMap(snap["extensions"]))
        val tiltPan = panOffset(pitch, roll, upsideDown)
        val focalX = clamp01(baseX + tiltPan.first)
        val focalY = clamp01(baseY + tiltPan.second)

        val rightZoom = rightStickZoom(stickMap(snap, "right"))
        val tp = tiltNorm(pitch)
        val tr = tiltNorm(roll)
        val tiltMag = Math.min(1.0, sqrtMag(tp, tr))
        val zoomMag = Math.max(rightZoom, tiltMag)
        val zoom = round2(Math.max(1.0, Math.min(2.0, 1.0 + zoomMag)))

        val left = stickMap(snap, "left")
        val lx = finite(left?.get("x")) ?: 0.0
        val ly = finite(left?.get("y")) ?: 0.0
        val panDx = round2(clampUnit(lx))
        val panDy = round2(clampUnit(ly))
        val nav = resolveNav(snap)

        val cropW = Math.max(1, Math.min(targetWidth, roundInt(targetWidth.toDouble() / zoom)))
        val cropH = Math.max(1, Math.min(targetHeight, roundInt(targetHeight.toDouble() / zoom)))
        val cropX = Math.max(0, Math.min(targetWidth - cropW, roundInt(focalX * targetWidth - cropW / 2.0)))
        val cropY = Math.max(0, Math.min(targetHeight - cropH, roundInt(focalY * targetHeight - cropH / 2.0)))

        return Json.obj(
            "ok" to true,
            "source" to source,
            "focal" to Json.obj("x" to numOut(focalX), "y" to numOut(focalY)),
            "crop" to Json.obj("x" to cropX, "y" to cropY, "w" to cropW, "h" to cropH),
            "zoom" to numOut(zoom),
            "nav" to nav,
            "pan" to Json.obj("dx" to numOut(panDx), "dy" to numOut(panDy)),
            "grid" to grid,
            "target" to Json.obj("width" to targetWidth, "height" to targetHeight),
        )
    }

    private data class ParsedInput(
        val snapshot: Map<String, Any?>,
        val targetWidth: Int,
        val targetHeight: Int,
        val touch: Map<String, Any?>?,
        val mode: String?,
    )

    private fun parseInputRoot(inputJson: String): Map<String, Any?> {
        val parsed = try {
            OpenDesignJson.parse(inputJson)
        } catch (e: OpenDesignJson.ParseException) {
            throw invalid("invalid direction input JSON: ${e.message}")
        }
        return asStringMap(parsed) ?: throw invalid("direction input must be a JSON object")
    }

    private fun requireTargetInt(value: Any?, name: String): Int {
        val d = finite(value) ?: throw invalid("$name must be a positive integer")
        if (d != Math.floor(d) || d < 1.0 || d > Int.MAX_VALUE.toDouble()) {
            throw invalid("$name must be a positive integer")
        }
        return d.toInt()
    }

    private fun parseInput(inputJson: String): ParsedInput {
        val root = parseInputRoot(inputJson)
        val target = asMap(root["target"]) ?: throw invalid("input.target must be an object with width and height")
        val width = requireTargetInt(target["width"], "target.width")
        val height = requireTargetInt(target["height"], "target.height")
        val snapshotRaw = root["snapshot"]
        val snapshot: Map<String, Any?> = if (snapshotRaw == null) {
            emptyMap()
        } else {
            asStringMap(snapshotRaw) ?: throw invalid("snapshot must be an object")
        }
        val touchRaw = root["touch"]
        val touch = if (touchRaw == null) null else (asStringMap(touchRaw) ?: throw invalid("touch must be an object"))
        val modeRaw = root["mode"]
        val mode = if (modeRaw == null) null else (modeRaw as? String ?: throw invalid("mode must be a string"))
        return ParsedInput(snapshot, width, height, touch, mode)
    }

    /** Parse §1.7 input JSON `{snapshot, target:{width,height}, touch?, mode?}` into direction output. */
    fun fromJson(inputJson: String): LinkedHashMap<String, Any?> {
        val parsed = parseInput(inputJson)
        return direction(parsed.snapshot, parsed.targetWidth, parsed.targetHeight, parsed.touch, parsed.mode)
    }

    /** §1.3 directionSpatial response envelope `{ok, spatial:{focal,crop,zoom,nav,pan,grid,source}, snapshot}`. */
    fun responseMap(inputJson: String): LinkedHashMap<String, Any?> {
        val parsed = parseInput(inputJson)
        val result = direction(parsed.snapshot, parsed.targetWidth, parsed.targetHeight, parsed.touch, parsed.mode)
        return responseMap(result, parsed.snapshot)
    }

    /**
     * Byte-identical JSON for the §1.3 response envelope. Use this (not `Json.stringify`) when
     * comparing against the JS module or serving `directionSpatial`, because small non-integral
     * values (e.g. touch norm 1/1920) use ECMAScript decimal formatting rather than Java `E-4`.
     */
    fun responseJson(inputJson: String): String = stringify(responseMap(inputJson))

    /** Wrap an existing direction result map with the original snapshot. */
    fun responseMap(result: Map<String, Any?>, snapshot: Map<String, Any?>? = null): LinkedHashMap<String, Any?> {
        val spatial = Json.obj(
            "focal" to result["focal"],
            "crop" to result["crop"],
            "zoom" to result["zoom"],
            "nav" to result["nav"],
            "pan" to result["pan"],
            "grid" to result["grid"],
            "source" to result["source"],
        )
        return Json.obj(
            "ok" to true,
            "spatial" to spatial,
            "snapshot" to (snapshot ?: emptyMap<String, Any?>()),
        )
    }
}
