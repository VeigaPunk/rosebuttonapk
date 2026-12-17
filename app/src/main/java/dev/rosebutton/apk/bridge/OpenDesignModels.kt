package dev.rosebutton.apk.bridge

import java.util.Locale

/**
 * Typed error shared by the pure-JVM OpenDesign core (catalog, wire, transport, settings).
 * Messages are fixed safe strings and never carry credentials, request bodies, signed URLs,
 * or raw provider responses.
 */
class OpenDesignException(
    val code: String,
    message: String,
    val status: Int = 0,
    val bodyCode: String? = null,
    val retryable: Boolean = false,
    val taskStatus: String? = null,
) : RuntimeException(message) {
    /** JSON-safe error envelope for the native bridge layer. */
    fun toMap(): LinkedHashMap<String, Any?> = Json.obj(
        "code" to code,
        "js_code" to OpenDesignCodes.jsCode(code),
        "detail" to (message ?: code),
        "status" to status,
        "bodyCode" to bodyCode,
        "retryable" to retryable,
        "taskStatus" to taskStatus,
    )

    override fun toString(): String = "OpenDesignException(code=$code, status=$status, bodyCode=$bodyCode, retryable=$retryable, taskStatus=$taskStatus)"
}

object OpenDesignCodes {
    const val INVALID_ARGUMENTS = "invalid_arguments"
    const val AUTH_FAILED = "auth_failed"
    const val QUOTA_EXCEEDED = "quota_exceeded"
    const val RATE_LIMITED = "rate_limited"
    const val MODEL_NOT_FOUND = "model_not_found"
    const val API_ERROR = "api_error"
    const val TIMEOUT = "timeout"
    const val NETWORK_ERROR = "network_error"
    const val ASSET_ERROR = "asset_error"
    const val JOB_FAILED = "job_failed"
    const val OUTCOME_UNKNOWN = "outcome_unknown"
    const val NO_CREDENTIAL = "no_credential"
    const val STORAGE_ERROR = "storage_error"

    /** Maps core wire codes onto the JS bridge error codes listed in CONTRACT-ROUND2 §2. */
    fun jsCode(code: String): String = when (code) {
        INVALID_ARGUMENTS -> "E_ARGUMENT"
        AUTH_FAILED -> "E_AUTH"
        QUOTA_EXCEEDED -> "E_QUOTA"
        MODEL_NOT_FOUND -> "E_MODEL"
        OUTCOME_UNKNOWN -> "E_OUTCOME_UNKNOWN"
        NO_CREDENTIAL -> "E_NO_CREDENTIAL"
        STORAGE_ERROR -> "E_STORAGE"
        TIMEOUT, NETWORK_ERROR, RATE_LIMITED, API_ERROR, ASSET_ERROR, JOB_FAILED -> "E_NETWORK"
        else -> "E_NETWORK"
    }
}

/** Strict, dependency-free JSON reader/writer used by the pure-JVM core. */
object OpenDesignJson {
    class ParseException(message: String) : RuntimeException(message)

    private const val MAX_DEPTH = 64

    fun parse(raw: String): Any? {
        if (raw.length > 64 * 1024 * 1024) throw ParseException("JSON document too large")
        val parser = Parser(raw)
        val value = parser.parseValue(0)
        parser.skipWhitespace()
        if (!parser.atEnd()) throw ParseException("trailing JSON content")
        return value
    }

    @Suppress("UNCHECKED_CAST")
    fun parseObject(raw: String): LinkedHashMap<String, Any?> {
        val value = parse(raw)
        return value as? LinkedHashMap<String, Any?> ?: throw ParseException("expected JSON object")
    }

    /** Serializes with the same compact deterministic rules as [Json.stringify]. */
    fun stringify(value: Any?): String = Json.stringify(value)

    /** 2-space pretty JSON with the same layout as JavaScript `JSON.stringify(value, null, 2)`. */
    fun pretty(value: Any?, indent: String = "  "): String = StringBuilder().also { writePretty(it, value, "", indent) }.toString()

    private fun writePretty(sb: StringBuilder, value: Any?, prefix: String, indent: String) {
        when (value) {
            null -> sb.append("null")
            is Boolean -> sb.append(if (value) "true" else "false")
            is Int, is Long, is Short, is Byte -> sb.append(value.toString())
            is Double, is Float -> writeNumber(sb, (value as Number).toDouble())
            is String -> writeString(sb, value)
            is Map<*, *> -> {
                if (value.isEmpty()) {
                    sb.append("{}")
                    return
                }
                sb.append("{\n")
                val next = prefix + indent
                var first = true
                for ((k, v) in value) {
                    if (!first) sb.append(",\n")
                    first = false
                    sb.append(next)
                    writeString(sb, k.toString())
                    sb.append(": ")
                    writePretty(sb, v, next, indent)
                }
                sb.append('\n').append(prefix).append('}')
            }
            is Iterable<*> -> {
                val items = value.toList()
                if (items.isEmpty()) {
                    sb.append("[]")
                    return
                }
                sb.append("[\n")
                val next = prefix + indent
                for ((index, item) in items.withIndex()) {
                    if (index > 0) sb.append(",\n")
                    sb.append(next)
                    writePretty(sb, item, next, indent)
                }
                sb.append('\n').append(prefix).append(']')
            }
            is Array<*> -> writePretty(sb, value.asList(), prefix, indent)
            is IntArray -> writePretty(sb, value.toList(), prefix, indent)
            is DoubleArray -> writePretty(sb, value.toList(), prefix, indent)
            is BooleanArray -> writePretty(sb, value.toList(), prefix, indent)
            else -> writeString(sb, value.toString())
        }
    }

    private fun writeNumber(sb: StringBuilder, v: Double) {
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

    private class Parser(private val s: String) {
        private var i = 0

        fun atEnd(): Boolean = i >= s.length

        fun skipWhitespace() {
            while (i < s.length && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) i++
        }

        fun parseValue(depth: Int): Any? {
            if (depth > MAX_DEPTH) throw ParseException("JSON nesting too deep")
            skipWhitespace()
            if (i >= s.length) throw ParseException("unexpected end of JSON")
            return when (val c = s[i]) {
                '{' -> parseObject(depth)
                '[' -> parseArray(depth)
                '"' -> parseString()
                't' -> { expectLiteral("true"); true }
                'f' -> { expectLiteral("false"); false }
                'n' -> { expectLiteral("null"); null }
                '-', in '0'..'9' -> parseNumber()
                else -> throw ParseException("unexpected JSON character at $i: $c")
            }
        }

        private fun expectLiteral(lit: String) {
            if (!s.startsWith(lit, i)) throw ParseException("invalid JSON literal at $i")
            i += lit.length
        }

        private fun parseObject(depth: Int): LinkedHashMap<String, Any?> {
            val map = LinkedHashMap<String, Any?>()
            i++ // {
            skipWhitespace()
            if (i < s.length && s[i] == '}') {
                i++
                return map
            }
            while (true) {
                skipWhitespace()
                if (i >= s.length || s[i] != '"') throw ParseException("expected JSON object key at $i")
                val key = parseString()
                skipWhitespace()
                if (i >= s.length || s[i] != ':') throw ParseException("expected ':' at $i")
                i++
                map[key] = parseValue(depth + 1)
                skipWhitespace()
                if (i >= s.length) throw ParseException("unterminated JSON object")
                when (s[i]) {
                    ',' -> { i++; continue }
                    '}' -> { i++; return map }
                    else -> throw ParseException("expected ',' or '}' at $i")
                }
            }
        }

        private fun parseArray(depth: Int): ArrayList<Any?> {
            val list = ArrayList<Any?>()
            i++ // [
            skipWhitespace()
            if (i < s.length && s[i] == ']') {
                i++
                return list
            }
            while (true) {
                list.add(parseValue(depth + 1))
                skipWhitespace()
                if (i >= s.length) throw ParseException("unterminated JSON array")
                when (s[i]) {
                    ',' -> { i++; continue }
                    ']' -> { i++; return list }
                    else -> throw ParseException("expected ',' or ']' at $i")
                }
            }
        }

        private fun parseString(): String {
            i++ // opening quote
            val sb = StringBuilder()
            while (i < s.length) {
                val c = s[i++]
                when (c) {
                    '"' -> return sb.toString()
                    '\\' -> {
                        if (i >= s.length) throw ParseException("unterminated JSON escape")
                        when (val e = s[i++]) {
                            '"' -> sb.append('"')
                            '\\' -> sb.append('\\')
                            '/' -> sb.append('/')
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (i + 4 > s.length) throw ParseException("invalid unicode escape")
                                val hex = s.substring(i, i + 4)
                                val code = hex.toIntOrNull(16) ?: throw ParseException("invalid unicode escape")
                                sb.append(code.toChar())
                                i += 4
                            }
                            else -> throw ParseException("invalid JSON escape: $e")
                        }
                    }
                    else -> {
                        if (c.code < 0x20) throw ParseException("unescaped control character in JSON string")
                        sb.append(c)
                    }
                }
            }
            throw ParseException("unterminated JSON string")
        }

        private fun parseNumber(): Any {
            val start = i
            if (s[i] == '-') i++
            if (i >= s.length) throw ParseException("invalid JSON number")
            if (s[i] == '0') {
                i++
            } else if (s[i] in '1'..'9') {
                while (i < s.length && s[i] in '0'..'9') i++
            } else {
                throw ParseException("invalid JSON number at $start")
            }
            var integral = true
            if (i < s.length && s[i] == '.') {
                integral = false
                i++
                if (i >= s.length || s[i] !in '0'..'9') throw ParseException("invalid JSON number at $start")
                while (i < s.length && s[i] in '0'..'9') i++
            }
            if (i < s.length && (s[i] == 'e' || s[i] == 'E')) {
                integral = false
                i++
                if (i < s.length && (s[i] == '+' || s[i] == '-')) i++
                if (i >= s.length || s[i] !in '0'..'9') throw ParseException("invalid JSON exponent at $start")
                while (i < s.length && s[i] in '0'..'9') i++
            }
            val raw = s.substring(start, i)
            if (integral) {
                raw.toLongOrNull()?.let { return it }
            }
            val d = raw.toDoubleOrNull()
            if (d == null || !d.isFinite()) throw ParseException("invalid JSON number at $start")
            return d
        }
    }
}

internal object OpenDesignParse {
    fun asMap(value: Any?): Map<String, Any?>? = when (value) {
        is Map<*, *> -> {
            val out = LinkedHashMap<String, Any?>()
            for ((k, v) in value) out[k.toString()] = v
            out
        }
        else -> null
    }

    fun asList(value: Any?): List<Any?>? = value as? List<Any?>

    fun asString(value: Any?): String? = value as? String

    fun asLong(value: Any?): Long? = when (value) {
        is Long -> value
        is Int -> value.toLong()
        is Short -> value.toLong()
        is Byte -> value.toLong()
        is Double -> if (value.isFinite() && value == Math.rint(value) && value >= Long.MIN_VALUE && value <= Long.MAX_VALUE) value.toLong() else null
        is Float -> asLong(value.toDouble())
        else -> null
    }

    fun asInt(value: Any?): Int? = asLong(value)?.let { if (it in Int.MIN_VALUE..Int.MAX_VALUE) it.toInt() else null }

    fun asDouble(value: Any?): Double? = when (value) {
        is Number -> value.toDouble().takeIf { it.isFinite() }
        else -> null
    }

    fun asBoolean(value: Any?): Boolean? = value as? Boolean

    fun stringList(value: Any?): List<String>? {
        val list = asList(value) ?: return null
        val out = ArrayList<String>(list.size)
        for (item in list) out.add(asString(item) ?: return null)
        return out
    }

    fun failParse(cause: Throwable?): Nothing =
        throw OpenDesignException(OpenDesignCodes.API_ERROR, "invalid API response", bodyCode = null)

    fun failCatalog(): Nothing =
        throw OpenDesignException(OpenDesignCodes.API_ERROR, "invalid media catalog")

    fun parseObjectOrThrow(raw: String): LinkedHashMap<String, Any?> = try {
        OpenDesignJson.parseObject(raw)
    } catch (e: OpenDesignJson.ParseException) {
        failParse(e)
    }

    fun parseObjectOrNull(raw: String): LinkedHashMap<String, Any?>? = try {
        OpenDesignJson.parseObject(raw)
    } catch (_: OpenDesignJson.ParseException) {
        null
    }
}

data class OpenDesignOutputPair(val aspectRatio: String, val resolution: String) {
    /** Format used by compact metadata's `editPairsOmitted` (resolution/aspect). */
    val label: String get() = "$resolution/$aspectRatio"
    /** Format used by compact metadata's `defaultPair` (aspect@resolution). */
    val displayLabel: String get() = "$aspectRatio@$resolution"

    fun toMap(): LinkedHashMap<String, Any?> = Json.obj("aspect_ratio" to aspectRatio, "resolution" to resolution)
}

data class OpenDesignPriceTier(val label: String, val usd: Double) {
    fun toMap(): LinkedHashMap<String, Any?> = Json.obj("label" to label, "usd" to usd)
}

data class OpenDesignOptionSpec(
    val name: String,
    val type: String,
    val enumValues: List<Any?> = emptyList(),
    val hasConst: Boolean = false,
    val constValue: Any? = null,
    val defaultValue: Any? = null,
    val hasDefault: Boolean = false,
    val minimum: Double? = null,
    val maximum: Double? = null,
    val minLength: Int? = null,
    val maxLength: Int? = null,
    val minItems: Int? = null,
    val maxItems: Int? = null,
    /** Raw published JSON Schema for live models; enables full recursive validation. */
    val rawSchema: Map<String, Any?>? = null,
) {
    fun validate(value: Any?) {
        if (rawSchema != null) {
            if (!OpenDesignSchema.matches(rawSchema, value)) invalid("option $name does not satisfy the model schema")
            return
        }
        if (hasConst && !jsonEquals(constValue, value)) invalid("invalid value for $name")
        if (enumValues.isNotEmpty() && enumValues.none { jsonEquals(it, value) }) invalid("invalid value for $name")
        if (type == "enum") return
        when (type) {
            "integer" -> {
                val n = OpenDesignParse.asLong(value) ?: invalid("$name must be an integer")
                if (minimum != null && n.toDouble() < minimum) invalid("$name is out of range")
                if (maximum != null && n.toDouble() > maximum) invalid("$name is out of range")
            }
            "number" -> {
                val n = OpenDesignParse.asDouble(value) ?: invalid("$name must be a number")
                if (minimum != null && n < minimum) invalid("$name is out of range")
                if (maximum != null && n > maximum) invalid("$name is out of range")
            }
            "boolean" -> if (value !is Boolean) invalid("$name must be a boolean")
            "string" -> {
                if (value !is String) invalid("$name must be a string")
                val len = OpenDesignStrings.codePointLength(value)
                if (minLength != null && len < minLength) invalid("$name is too short")
                if (maxLength != null && len > maxLength) invalid("$name is too long")
            }
            else -> {
                if (value == null) invalid("$name must not be null")
            }
        }
    }

    fun toMap(): LinkedHashMap<String, Any?> {
        val raw = rawSchema
        if (raw != null) {
            val out = LinkedHashMap<String, Any?>()
            for (key in listOf("type", "const", "enum", "default", "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems")) {
                if (raw.containsKey(key)) out[key] = raw[key]
            }
            return out
        }
        val out = LinkedHashMap<String, Any?>()
        if (type != "enum") out["type"] = type
        if (hasConst) out["const"] = constValue
        if (enumValues.isNotEmpty()) out["enum"] = enumValues
        if (hasDefault) out["default"] = defaultValue
        if (minimum != null) out["min"] = if (type == "integer") minimum.toLong() else minimum
        if (maximum != null) out["max"] = if (type == "integer") maximum.toLong() else maximum
        if (minLength != null) out["minLength"] = minLength
        if (maxLength != null) out["maxLength"] = maxLength
        if (minItems != null) out["minItems"] = minItems
        if (maxItems != null) out["maxItems"] = maxItems
        return out
    }
}

internal fun jsonEquals(a: Any?, b: Any?): Boolean {
    if (a == null || b == null) return a == null && b == null
    if (a is Number && b is Number) return a.toDouble() == b.toDouble()
    return a == b
}

internal fun invalid(detail: String): Nothing =
    throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, detail)

data class OpenDesignEndpointSchema(
    /** Relative route from the media base, e.g. `/images/generations`. */
    val route: String,
    /** Absolute provider path published by the catalog, e.g. `/api/v1/media/images/generations`. */
    val fullPath: String,
    val method: String = "POST",
    val pairs: List<OpenDesignOutputPair>,
    val sizes: List<String>,
    val options: LinkedHashMap<String, OpenDesignOptionSpec>,
    val maskMarkupSupported: Boolean,
    val maxInputImages: Int?,
    val promptMinLength: Int,
    val promptMaxLength: Int?,
    val required: List<String>,
    val allowsOutput: Boolean,
    val allowsSize: Boolean,
    val defaultPair: OpenDesignOutputPair? = null,
    val rawSchema: Map<String, Any?>? = null,
)

data class OpenDesignModel(
    val id: String,
    val name: String,
    val kind: String = "image",
    /** Bundled metadata states entitlement explicitly; live public catalog leaves it null. */
    val entitled: Boolean? = null,
    val enabled: Boolean = true,
    val price: String? = null,
    val priceTiers: List<OpenDesignPriceTier> = emptyList(),
    val maxFileBytes: Long? = null,
    val allowedMimeTypes: List<String> = defaultMimeTypes(),
    val maxInputImages: Int? = null,
    val sizes: List<String> = emptyList(),
    val defaultPair: OpenDesignOutputPair? = null,
    val pairs: LinkedHashMap<String, List<String>> = LinkedHashMap(),
    val editPairs: LinkedHashMap<String, List<String>> = LinkedHashMap(),
    val editPairsOmitted: List<String> = emptyList(),
    val options: LinkedHashMap<String, OpenDesignOptionSpec> = LinkedHashMap(),
    val editExtraOptions: LinkedHashMap<String, OpenDesignOptionSpec> = LinkedHashMap(),
    val generationEndpoint: OpenDesignEndpointSchema? = null,
    val editsEndpoint: OpenDesignEndpointSchema? = null,
    val description: String? = null,
) {
    fun isUsable(): Boolean = enabled && entitled != false

    fun endpoint(edits: Boolean): OpenDesignEndpointSchema? = if (edits) editsEndpoint else generationEndpoint

    fun requireEndpoint(edits: Boolean): OpenDesignEndpointSchema {
        val ep = endpoint(edits) ?: invalid(if (edits) "model does not publish image edits" else "model does not publish image generations")
        if (maxInputImages != null && ep.maxInputImages != null && ep.maxInputImages > maxInputImages) {
            return ep.copy(maxInputImages = maxInputImages)
        }
        return ep
    }

    fun optionsFor(edits: Boolean): LinkedHashMap<String, OpenDesignOptionSpec> {
        endpoint(edits)?.let { return it.options }
        if (!edits) return options
        val merged = LinkedHashMap<String, OpenDesignOptionSpec>()
        merged.putAll(options)
        merged.putAll(editExtraOptions)
        return merged
    }

    fun pairsFor(edits: Boolean): LinkedHashMap<String, List<String>> = if (edits) editPairs else pairs

    fun pairsFlat(edits: Boolean): List<OpenDesignOutputPair> {
        val ep = endpoint(edits) ?: return emptyList()
        return ep.pairs
    }

    fun sizesFor(edits: Boolean): List<String> = endpoint(edits)?.sizes ?: sizes

    fun defaultPairFor(edits: Boolean): OpenDesignOutputPair? {
        val ep = endpoint(edits)
        val preferred = ep?.defaultPair ?: if (edits) null else defaultPair
        if (preferred != null && ep != null && ep.pairs.contains(preferred)) return preferred
        return ep?.pairs?.firstOrNull()
    }

    fun validateOutputPair(edits: Boolean, aspectRatio: String, resolution: String): OpenDesignOutputPair {
        val ep = requireEndpoint(edits)
        if (!ep.allowsOutput) invalid("model does not publish image output profiles")
        val candidate = OpenDesignOutputPair(aspectRatio, resolution)
        if (ep.pairs.none { it.aspectRatio == aspectRatio && it.resolution == resolution }) {
            invalid("unsupported image aspect ratio and resolution pair")
        }
        return candidate
    }

    fun validateSize(edits: Boolean, size: String): String {
        val ep = requireEndpoint(edits)
        if (!ep.allowsSize) invalid("model does not publish size")
        if (ep.sizes.none { it == size }) invalid("unsupported image size")
        return size
    }

    fun toMap(): LinkedHashMap<String, Any?> = Json.obj(
        "id" to id,
        "name" to name,
        "kind" to kind,
        "entitled" to entitled,
        "enabled" to enabled,
        "price" to price,
        "priceTiers" to priceTiers.map { it.toMap() },
        "maxFileBytes" to maxFileBytes,
        "maxInputImages" to maxInputImages,
        "sizes" to sizes,
        "defaultPair" to defaultPair?.displayLabel,
        "pairs" to pairs.mapValues { it.value.toList() },
        "editPairsOmitted" to editPairsOmitted,
        "options" to LinkedHashMap<String, Any?>().also { out -> options.forEach { (k, v) -> out[k] = v.toMap() } },
        "editExtraOptions" to LinkedHashMap<String, Any?>().also { out -> editExtraOptions.forEach { (k, v) -> out[k] = v.toMap() } },
    )

    companion object {
        private fun defaultMimeTypes(): List<String> = listOf("image/webp", "image/jpeg", "image/png")
    }
}

data class OpenDesignCatalog(
    val source: String,
    val catalogVersion: String?,
    val generatedAt: String?,
    val defaultModel: String?,
    val defaultOptions: Map<String, Any?>?,
    val models: List<OpenDesignModel>,
    val warnings: List<String> = emptyList(),
) {
    /** Image models only, preserving catalog order. */
    fun imageModels(): List<OpenDesignModel> = models.filter { it.kind == "image" }

    fun usableModels(): List<OpenDesignModel> = imageModels().filter { it.isUsable() }

    fun findModel(id: String): OpenDesignModel? = models.firstOrNull { it.id == id }

    fun requireModel(id: String): OpenDesignModel {
        val model = findModel(id)
        if (model == null || model.kind != "image" || !model.isUsable()) {
            throw OpenDesignException(OpenDesignCodes.MODEL_NOT_FOUND, "model unavailable for image generation in this catalog")
        }
        return model
    }

    /** Catalog envelope matching the JS `openDesignCatalog` response shape. */
    fun responseMap(
        sourceOverride: String? = null,
        offline: Boolean = false,
        warning: String? = null,
        defaultModelOverride: String? = null,
    ): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["ok"] = true
        out["source"] = sourceOverride ?: source
        out["catalog_version"] = catalogVersion
        out["generated_at"] = generatedAt
        out["defaultModel"] = defaultModelOverride ?: defaultModel ?: models.firstOrNull { it.isUsable() }?.id
        out["models"] = imageModels().map { it.toMap() }
        if (offline) out["offline"] = true
        if (warning != null) out["warning"] = warning
        return out
    }

    companion object {
        fun parse(raw: String, source: String? = null): OpenDesignCatalog {
            val root = OpenDesignParse.parseObjectOrThrow(raw)
            return if (root.containsKey("schemaVersion") || root.containsKey("models") && root["models"] is List<*> &&
                (root["models"] as? List<*>)?.firstOrNull() is Map<*, *> &&
                ((root["models"] as? List<*>)?.firstOrNull() as? Map<*, *>)?.containsKey("pairs") == true
            ) {
                parseBundledObject(root)
            } else {
                parseLiveObject(root, source ?: "public")
            }
        }

        fun parseBundled(raw: String): OpenDesignCatalog = parseBundledObject(OpenDesignParse.parseObjectOrThrow(raw))

        fun parseLive(raw: String, source: String = "public"): OpenDesignCatalog =
            parseLiveObject(OpenDesignParse.parseObjectOrThrow(raw), source)

        private fun parseBundledObject(root: Map<String, Any?>): OpenDesignCatalog {
            val version = OpenDesignParse.asInt(root["schemaVersion"]) ?: 1
            if (version != 1) OpenDesignParse.failCatalog()
            val sourceMeta = OpenDesignParse.asMap(root["source"])
            val modelsRaw = OpenDesignParse.asList(root["models"]) ?: OpenDesignParse.failCatalog()
            val models = ArrayList<OpenDesignModel>(modelsRaw.size)
            for (entry in modelsRaw) {
                val row = OpenDesignParse.asMap(entry) ?: OpenDesignParse.failCatalog()
                models.add(parseBundledModel(row))
            }
            val defaultOptions = OpenDesignParse.asMap(root["defaultOptions"])
            return OpenDesignCatalog(
                source = "bundled",
                catalogVersion = OpenDesignParse.asString(sourceMeta?.get("catalogVersion")),
                generatedAt = OpenDesignParse.asString(sourceMeta?.get("generatedAt")),
                defaultModel = OpenDesignParse.asString(root["defaultModel"]),
                defaultOptions = defaultOptions,
                models = models,
            )
        }

        private fun parseBundledModel(row: Map<String, Any?>): OpenDesignModel {
            val id = OpenDesignParse.asString(row["id"]) ?: OpenDesignParse.failCatalog()
            if (!OpenDesignSchema.isValidModelId(id)) OpenDesignParse.failCatalog()
            val name = OpenDesignParse.asString(row["name"]) ?: id
            val entitled = OpenDesignParse.asBoolean(row["entitled"])
            val enabled = OpenDesignParse.asBoolean(row["enabled"]) ?: true
            val price = OpenDesignParse.asString(row["price"])
            val tiers = ArrayList<OpenDesignPriceTier>()
            OpenDesignParse.asList(row["priceTiers"])?.forEach { entry ->
                val tier = OpenDesignParse.asMap(entry) ?: return@forEach
                val label = OpenDesignParse.asString(tier["label"]) ?: return@forEach
                val usd = OpenDesignParse.asDouble(tier["usd"]) ?: return@forEach
                tiers.add(OpenDesignPriceTier(label, usd))
            }
            val maxFileBytes = OpenDesignParse.asLong(row["maxFileBytes"])
            val maxInputImages = OpenDesignParse.asInt(row["maxInputImages"])
            val allowedMimes = OpenDesignParse.stringList(row["allowedMimeTypes"])
                ?: listOf("image/webp", "image/jpeg", "image/png")

            val pairsRaw = OpenDesignParse.asMap(row["pairs"]) ?: emptyMap()
            val genPairsByRes = LinkedHashMap<String, List<String>>()
            for ((res, aspectsRaw) in pairsRaw) {
                val aspects = OpenDesignParse.stringList(aspectsRaw) ?: OpenDesignParse.failCatalog()
                genPairsByRes[res] = aspects
            }
            val declaredSizes = OpenDesignParse.stringList(row["sizes"])
            val sizes = if (declaredSizes != null) declaredSizes else genPairsByRes.keys.toList()
            val defaultPairRaw = OpenDesignParse.asString(row["defaultPair"])
            val defaultPair = defaultPairRaw?.let { parsePairLabel(it) }
            val omitted = OpenDesignParse.stringList(row["editPairsOmitted"]) ?: emptyList()
            val options = parseBundledOptions(OpenDesignParse.asMap(row["options"]))
            val editExtra = parseBundledOptions(OpenDesignParse.asMap(row["editExtraOptions"]))

            val genPairs = flattenPairs(genPairsByRes, sizes)
            val omittedPairs = omitted.toSet()
            val editPairsByRes = LinkedHashMap<String, List<String>>()
            for (res in sizes) {
                val aspects = genPairsByRes[res] ?: emptyList()
                val kept = aspects.filter { "$res/$it" !in omittedPairs }
                if (kept.isNotEmpty()) editPairsByRes[res] = kept
            }
            val editPairs = flattenPairs(editPairsByRes, editPairsByRes.keys.toList())
            val editSizes = editPairsByRes.keys.toList()
            val editOptions = LinkedHashMap<String, OpenDesignOptionSpec>()
            editOptions.putAll(options)
            for ((k, v) in editExtra) editOptions[k] = v

            val genEndpoint = if (genPairs.isNotEmpty()) {
                OpenDesignEndpointSchema(
                    route = "/images/generations",
                    fullPath = "/api/v1/media/images/generations",
                    pairs = genPairs,
                    sizes = sizes,
                    options = options,
                    maskMarkupSupported = false,
                    maxInputImages = maxInputImages,
                    promptMinLength = 1,
                    promptMaxLength = null,
                    required = listOf("model", "prompt"),
                    allowsOutput = true,
                    allowsSize = sizes.isNotEmpty(),
                    defaultPair = defaultPair ?: genPairs.first(),
                )
            } else null
            val editsEndpoint = if (editPairs.isNotEmpty()) {
                OpenDesignEndpointSchema(
                    route = "/images/edits",
                    fullPath = "/api/v1/media/images/edits",
                    pairs = editPairs,
                    sizes = editSizes,
                    options = editOptions,
                    maskMarkupSupported = editExtra.containsKey("mask_asset_id") || editExtra.containsKey("markup_asset_id"),
                    maxInputImages = maxInputImages,
                    promptMinLength = 1,
                    promptMaxLength = null,
                    required = listOf("model", "prompt", "images"),
                    allowsOutput = true,
                    allowsSize = editSizes.isNotEmpty(),
                    defaultPair = defaultPair?.takeIf { editPairs.contains(it) } ?: editPairs.first(),
                )
            } else null

            return OpenDesignModel(
                id = id,
                name = name,
                kind = OpenDesignParse.asString(row["kind"]) ?: "image",
                entitled = entitled,
                enabled = enabled,
                price = price,
                priceTiers = tiers,
                maxFileBytes = maxFileBytes,
                allowedMimeTypes = allowedMimes,
                maxInputImages = maxInputImages,
                sizes = sizes,
                defaultPair = defaultPair ?: genPairs.firstOrNull(),
                pairs = genPairsByRes,
                editPairs = editPairsByRes,
                editPairsOmitted = omitted,
                options = options,
                editExtraOptions = editExtra,
                generationEndpoint = genEndpoint,
                editsEndpoint = editsEndpoint,
                description = OpenDesignParse.asString(row["description"]),
            )
        }

        private fun parseBundledOptions(raw: Map<String, Any?>?): LinkedHashMap<String, OpenDesignOptionSpec> {
            val out = LinkedHashMap<String, OpenDesignOptionSpec>()
            if (raw == null) return out
            for ((name, value) in raw) {
                val spec = OpenDesignParse.asMap(value) ?: continue
                out[name] = parseOptionSpec(name, spec)
            }
            return out
        }

        private fun parseOptionSpec(name: String, spec: Map<String, Any?>): OpenDesignOptionSpec {
            val enumRaw = OpenDesignParse.asList(spec["enum"])
            val constPresent = spec.containsKey("const")
            val typeRaw = OpenDesignParse.asString(spec["type"])
            val type = when {
                typeRaw != null -> typeRaw
                enumRaw != null -> "enum"
                constPresent -> "enum"
                else -> "string"
            }
            val defaultPresent = spec.containsKey("default")
            val minimum = OpenDesignParse.asDouble(spec["minimum"] ?: spec["min"])
            val maximum = OpenDesignParse.asDouble(spec["maximum"] ?: spec["max"])
            val minLength = OpenDesignParse.asInt(spec["minLength"])
            val maxLength = OpenDesignParse.asInt(spec["maxLength"])
            val minItems = OpenDesignParse.asInt(spec["minItems"])
            val maxItems = OpenDesignParse.asInt(spec["maxItems"])
            return OpenDesignOptionSpec(
                name = name,
                type = type,
                enumValues = enumRaw ?: emptyList(),
                hasConst = constPresent,
                constValue = spec["const"],
                defaultValue = spec["default"],
                hasDefault = defaultPresent,
                minimum = minimum,
                maximum = maximum,
                minLength = minLength,
                maxLength = maxLength,
                minItems = minItems,
                maxItems = maxItems,
                rawSchema = spec.takeIf {
                    it.containsKey("properties") || it.containsKey("items") || it.containsKey("oneOf") ||
                        it.containsKey("anyOf") || it.containsKey("allOf") || it["type"] is List<*>
                },
            )
        }

        private fun parseLiveObject(root: Map<String, Any?>, source: String): OpenDesignCatalog {
            val modelsRaw = OpenDesignParse.asList(root["models"]) ?: OpenDesignParse.failCatalog()
            val catalogVersion = OpenDesignParse.asString(root["catalog_version"] ?: root["catalogVersion"])
            val generatedAt = OpenDesignParse.asString(root["generated_at"] ?: root["generatedAt"])
            val models = ArrayList<OpenDesignModel>()
            val warnings = ArrayList<String>()
            for (entry in modelsRaw) {
                val row = OpenDesignParse.asMap(entry) ?: OpenDesignParse.failCatalog()
                val kind = OpenDesignParse.asString(row["kind"]) ?: continue
                if (kind != "image") continue
                val id = OpenDesignParse.asString(row["model"] ?: row["id"]) ?: continue
                if (!OpenDesignSchema.isValidModelId(id)) {
                    warnings.add("skipped image model with invalid id")
                    continue
                }
                models.add(parseLiveImageRow(row, id, source))
            }
            val parsedSource = when (source.lowercase(Locale.ROOT)) {
                "entitled" -> "entitled"
                "bundled" -> "bundled"
                else -> "public"
            }
            val defaultModelRaw = OpenDesignParse.asString(root["defaultModel"])
            val defaultModel = defaultModelRaw ?: models.firstOrNull { it.id == "gpt-image-2.6-flare" }?.id
                ?: models.firstOrNull { it.isUsable() }?.id
            return OpenDesignCatalog(
                source = parsedSource,
                catalogVersion = catalogVersion,
                generatedAt = generatedAt,
                defaultModel = defaultModel,
                defaultOptions = OpenDesignParse.asMap(root["defaultOptions"]),
                models = models,
                warnings = warnings,
            )
        }

        private fun parseLiveImageRow(row: Map<String, Any?>, id: String, source: String): OpenDesignModel {
            val enabled = row["enabled"] != false
            val name = OpenDesignParse.asString(row["name"] ?: row["display_name"]) ?: id
            val description = OpenDesignParse.asString(row["description"])
            val limits = OpenDesignParse.asMap(row["limits"]) ?: emptyMap()
            val maxFileBytes = OpenDesignParse.asLong(limits["max_file_bytes"])
            val maxPromptLength = OpenDesignParse.asInt(limits["max_prompt_length"])
            val allowedMimes = OpenDesignParse.stringList(limits["allowed_mime_types"])
                ?: listOf("image/webp", "image/jpeg", "image/png")
            val pricing = OpenDesignParse.asMap(row["pricing"]) ?: emptyMap()
            val price = OpenDesignParse.asString(pricing["display"])
            val tiers = ArrayList<OpenDesignPriceTier>()
            OpenDesignParse.asList(pricing["tiers"])?.forEach { entry ->
                val tier = OpenDesignParse.asMap(entry) ?: return@forEach
                val label = OpenDesignParse.asString(tier["label"]) ?: return@forEach
                val usd = OpenDesignParse.asDouble(tier["rate_usd"] ?: tier["usd"]) ?: return@forEach
                tiers.add(OpenDesignPriceTier(label, usd))
            }
            val caps = OpenDesignParse.asMap(row["capabilities"]) ?: emptyMap()
            val capsMaxImages = OpenDesignParse.asInt(caps["max_input_images"])
            val capsEdits = OpenDesignParse.asBoolean(caps["edits"])
            val rootSchema = OpenDesignParse.asMap(row["input_schema"])
            val endpoints = OpenDesignParse.asList(row["endpoints"]) ?: emptyList()

            var genEndpoint: OpenDesignEndpointSchema? = null
            var editsEndpoint: OpenDesignEndpointSchema? = null
            var endpointPaths = 0
            for (entry in endpoints) {
                val ep = OpenDesignParse.asMap(entry) ?: continue
                val path = OpenDesignParse.asString(ep["path"]) ?: continue
                val method = (OpenDesignParse.asString(ep["method"]) ?: "POST").uppercase(Locale.ROOT)
                if (method != "POST") continue
                val edits = when {
                    path.endsWith("/images/edits") -> true
                    path.endsWith("/images/generations") -> false
                    else -> continue
                }
                endpointPaths++
                val schema = OpenDesignParse.asMap(ep["input_schema"]) ?: rootSchema ?: continue
                val built = buildLiveEndpoint(
                    row = row,
                    route = if (edits) "/images/edits" else "/images/generations",
                    fullPath = path,
                    schema = schema,
                    caps = caps,
                    capsMaxImages = capsMaxImages,
                    maxPromptLength = maxPromptLength,
                    edits = edits,
                )
                if (edits) editsEndpoint = built else genEndpoint = built
            }
            if (endpointPaths == 0) {
                // Older/minimal catalog rows omit endpoints; derive from row-level schema.
                val schema = rootSchema
                if (schema != null) {
                    val hasImages = schemaPublishes(schema, "images")
                    if (capsEdits != false && hasImages) {
                        editsEndpoint = buildLiveEndpoint(
                            row, "/images/edits", "/api/v1/media/images/edits", schema, caps,
                            capsMaxImages, maxPromptLength, edits = true,
                        )
                    }
                genEndpoint = buildLiveEndpoint(
                    row, "/images/generations", "/api/v1/media/images/generations", schema, caps,
                    capsMaxImages, maxPromptLength, edits = false,
                )
                }
            }
            val primary = genEndpoint ?: editsEndpoint
            val pairs = primary?.pairs ?: emptyList()
            val grouped = groupPairsByResolution(pairs)
            val editGrouped = groupPairsByResolution(editsEndpoint?.pairs ?: pairs)
            val editLabels = (editsEndpoint?.pairs ?: emptyList()).map { it.label }.toSet()
            val omitted = if (editsEndpoint == null) emptyList() else pairs.filter { it.label !in editLabels }.map { it.label }
            val genOptions = genEndpoint?.options ?: emptyOptionsMap()
            val editOptions = editsEndpoint?.options ?: emptyOptionsMap()
            val extraOptions = LinkedHashMap<String, OpenDesignOptionSpec>()
            for ((k, v) in editOptions) {
                val base = genOptions[k]
                if (base == null || base.toMap() != v.toMap()) extraOptions[k] = v
            }
            val maxInputImages = listOfNotNull(capsMaxImages, editsEndpoint?.maxInputImages, genEndpoint?.maxInputImages).minOrNull()
            return OpenDesignModel(
                id = id,
                name = name,
                kind = "image",
                entitled = if (row.containsKey("entitled")) OpenDesignParse.asBoolean(row["entitled"])
                else if (source.lowercase(Locale.ROOT) == "entitled") true else null,
                enabled = enabled,
                price = price,
                priceTiers = tiers,
                maxFileBytes = maxFileBytes,
                allowedMimeTypes = allowedMimes,
                maxInputImages = maxInputImages,
                sizes = primary?.sizes ?: emptyList(),
                defaultPair = primary?.defaultPair,
                pairs = grouped,
                editPairs = editGrouped,
                editPairsOmitted = omitted,
                options = genOptions,
                editExtraOptions = extraOptions,
                generationEndpoint = genEndpoint,
                editsEndpoint = editsEndpoint,
                description = description,
            )
        }

        private fun emptyOptionsMap(): LinkedHashMap<String, OpenDesignOptionSpec> = LinkedHashMap()

        private fun buildLiveEndpoint(
            row: Map<String, Any?>,
            route: String,
            fullPath: String,
            schema: Map<String, Any?>,
            caps: Map<String, Any?>,
            capsMaxImages: Int?,
            maxPromptLength: Int?,
            edits: Boolean,
        ): OpenDesignEndpointSchema {
            val props = OpenDesignParse.asMap(schema["properties"]) ?: emptyMap()
            val op = if (edits) "edits" else "generations"
            val groups = OpenDesignParse.asMap(caps["profiles"])
            val group = OpenDesignParse.asMap(groups?.get(op))
            val profiles = parseProfiles(group?.get("profiles"))
            val schemaPairs = parseSchemaPairs(OpenDesignParse.asMap(props["output"]))
            val pairs = if (profiles.isNotEmpty()) profiles else schemaPairs
            val groupDefault = parsePairMap(group?.get("default"))
            val defaultPair = groupDefault?.takeIf { p -> pairs.any { it.aspectRatio == p.aspectRatio && it.resolution == p.resolution } }
                ?: pairs.firstOrNull()
            val sizeEnum = OpenDesignParse.stringList(OpenDesignParse.asMap(props["size"])?.get("enum"))
            val capsSizes = parseCapValues(caps["sizes"])
            val sizes = sizeEnum ?: capsSizes ?: pairs.map { it.resolution }.distinct()
            val options = LinkedHashMap<String, OpenDesignOptionSpec>()
            for ((name, rawProp) in props) {
                if (name in reservedProps) continue
                val propMap = OpenDesignParse.asMap(rawProp) ?: continue
                options[name] = parseOptionSpec(name, propMap)
            }
            val promptProp = OpenDesignParse.asMap(props["prompt"])
            val promptMin = OpenDesignParse.asInt(promptProp?.get("minLength"))?.coerceAtLeast(1) ?: 1
            val promptMax = OpenDesignParse.asInt(promptProp?.get("maxLength")) ?: maxPromptLength
            val imagesProp = OpenDesignParse.asMap(props["images"])
            val schemaMaxImages = OpenDesignParse.asInt(imagesProp?.get("maxItems"))
            val maxImages = listOfNotNull(capsMaxImages, schemaMaxImages).minOrNull()
            val required = OpenDesignParse.stringList(schema["required"]) ?: if (edits) listOf("model", "prompt", "images") else listOf("model", "prompt")
            return OpenDesignEndpointSchema(
                route = route,
                fullPath = fullPath,
                method = "POST",
                pairs = pairs,
                sizes = sizes,
                options = options,
                maskMarkupSupported = props.containsKey("mask_asset_id") || props.containsKey("markup_asset_id"),
                maxInputImages = maxImages,
                promptMinLength = promptMin,
                promptMaxLength = promptMax,
                required = required,
                allowsOutput = props.containsKey("output") || pairs.isNotEmpty(),
                allowsSize = props.containsKey("size"),
                defaultPair = defaultPair,
                rawSchema = schema,
            )
        }

        private val reservedProps = setOf(
            "model", "prompt", "output", "size", "images", "mask_asset_id", "markup_asset_id",
        )

        private fun schemaPublishes(schema: Map<String, Any?>, name: String): Boolean =
            OpenDesignParse.asMap(schema["properties"])?.containsKey(name) == true

        private fun parseProfiles(value: Any?): List<OpenDesignOutputPair> {
            val list = OpenDesignParse.asList(value) ?: return emptyList()
            val out = ArrayList<OpenDesignOutputPair>()
            for (entry in list) {
                parsePairMap(entry)?.let { out.add(it) }
            }
            return out
        }

        private fun parsePairMap(value: Any?): OpenDesignOutputPair? {
            val map = OpenDesignParse.asMap(value) ?: return null
            val aspect = OpenDesignParse.asString(map["aspect_ratio"] ?: map["aspectRatio"]) ?: return null
            val resolution = OpenDesignParse.asString(map["resolution"]) ?: return null
            return OpenDesignOutputPair(aspect, resolution)
        }

        private fun parseSchemaPairs(output: Map<String, Any?>?): List<OpenDesignOutputPair> {
            if (output == null) return emptyList()
            val branches = OpenDesignParse.asList(output["oneOf"]) ?: OpenDesignParse.asList(output["anyOf"]) ?: return emptyList()
            val out = ArrayList<OpenDesignOutputPair>()
            for (branch in branches) {
                val props = OpenDesignParse.asMap(OpenDesignParse.asMap(branch)?.get("properties")) ?: continue
                val aspect = OpenDesignParse.asString(OpenDesignParse.asMap(props["aspect_ratio"])?.get("const"))
                val resolution = OpenDesignParse.asString(OpenDesignParse.asMap(props["resolution"])?.get("const"))
                if (aspect != null && resolution != null) {
                    val pair = OpenDesignOutputPair(aspect, resolution)
                    if (pair !in out) out.add(pair)
                }
            }
            return out
        }

        private fun parseCapValues(value: Any?): List<String>? {
            val list = OpenDesignParse.asList(value) ?: OpenDesignParse.asMap(value)?.get("values")?.let { OpenDesignParse.asList(it) }
            if (list == null) return null
            val strings = OpenDesignParse.stringList(list) ?: return null
            return strings.ifEmpty { null }
        }

        private fun parsePairLabel(label: String): OpenDesignOutputPair? {
            val at = label.lastIndexOf('@')
            if (at <= 0 || at >= label.length - 1) return null
            return OpenDesignOutputPair(label.substring(0, at), label.substring(at + 1))
        }

        private fun flattenPairs(byResolution: Map<String, List<String>>, sizes: List<String>): List<OpenDesignOutputPair> {
            val out = ArrayList<OpenDesignOutputPair>()
            val seen = HashSet<String>()
            val order = ArrayList<String>()
            order.addAll(sizes)
            for (key in byResolution.keys) if (key !in order) order.add(key)
            for (res in order) {
                for (aspect in byResolution[res] ?: emptyList()) {
                    if (seen.add("$res/$aspect")) out.add(OpenDesignOutputPair(aspect, res))
                }
            }
            return out
        }

        private fun groupPairsByResolution(pairs: List<OpenDesignOutputPair>): LinkedHashMap<String, List<String>> {
            val grouped = LinkedHashMap<String, MutableList<String>>()
            for (pair in pairs) {
                grouped.getOrPut(pair.resolution) { ArrayList() }.add(pair.aspectRatio)
            }
            val out = LinkedHashMap<String, List<String>>()
            for ((k, v) in grouped) out[k] = v
            return out
        }
    }
}

/** JSON Schema subset used by the live expanded catalog (mirrors opdomp schema.matches). */
object OpenDesignSchema {
    private val modelId = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

    fun isValidModelId(id: String): Boolean = modelId.matches(id)

    fun matches(schema: Any?, value: Any?): Boolean {
        val map = OpenDesignParse.asMap(schema) ?: return schema != false
        if (map.containsKey("const") && !jsonEquals(map["const"], value)) return false
        val enumValues = OpenDesignParse.asList(map["enum"])
        if (enumValues != null && enumValues.none { jsonEquals(it, value) }) return false
        if (map.containsKey("type")) {
            val types = OpenDesignParse.stringList(if (map["type"] is List<*>) map["type"] else listOf(map["type"]))
                ?: listOfNotNull(OpenDesignParse.asString(map["type"]))
            if (types.isNotEmpty() && types.none { jsonTypeMatches(it, value) }) return false
        }
        if (value is Number) {
            val d = value.toDouble()
            if (!d.isFinite()) return false
            OpenDesignParse.asDouble(map["minimum"])?.let { if (d < it) return false }
            OpenDesignParse.asDouble(map["maximum"])?.let { if (d > it) return false }
        }
        if (value is String) {
            val len = OpenDesignStrings.codePointLength(value)
            OpenDesignParse.asInt(map["minLength"])?.let { if (len < it) return false }
            OpenDesignParse.asInt(map["maxLength"])?.let { if (len > it) return false }
        }
        if (value is List<*>) {
            OpenDesignParse.asInt(map["minItems"])?.let { if (value.size < it) return false }
            OpenDesignParse.asInt(map["maxItems"])?.let { if (value.size > it) return false }
            val items = map["items"]
            if (items != null && value.any { !matches(items, it) }) return false
            val contains = map["contains"]
            if (contains != null && value.none { matches(contains, it) }) return false
        }
        if (value is Map<*, *>) {
            val req = OpenDesignParse.stringList(map["required"])
            if (req != null && req.any { !value.containsKey(it) }) return false
            val props = OpenDesignParse.asMap(map["properties"]) ?: emptyMap()
            for ((k, v) in value) {
                val key = k.toString()
                if (props.containsKey(key)) {
                    if (!matches(props[key], v)) return false
                } else if (map["additionalProperties"] == false) {
                    return false
                }
            }
        }
        if (map["not"] != null && matches(map["not"], value)) return false
        if (map["if"] != null && matches(map["if"], value) && !matches(map["then"], value)) return false
        val allOf = OpenDesignParse.asList(map["allOf"])
        if (allOf != null && allOf.any { !matches(it, value) }) return false
        val anyOf = OpenDesignParse.asList(map["anyOf"])
        if (anyOf != null && anyOf.none { matches(it, value) }) return false
        val oneOf = OpenDesignParse.asList(map["oneOf"])
        if (oneOf != null) {
            var found = 0
            for (candidate in oneOf) if (matches(candidate, value)) found++
            if (found != 1) return false
        }
        return true
    }

    private fun jsonTypeMatches(type: String, value: Any?): Boolean = when (type) {
        "null" -> value == null
        "boolean" -> value is Boolean
        "string" -> value is String
        "array" -> value is List<*>
        "object" -> value is Map<*, *>
        "integer" -> OpenDesignParse.asLong(value) != null
        "number" -> value is Number && value.toDouble().isFinite()
        else -> false
    }
}

object OpenDesignStrings {
    /** Length in Unicode code points, matching the unit used by `minLength`/`maxLength`. */
    fun codePointLength(value: String): Int = value.codePointCount(0, value.length)

    fun isValidTaskId(value: String): Boolean = Regex("^[A-Za-z0-9._-]{1,128}$").matches(value)

    fun isAssetId(value: String): Boolean = Regex("^ma_[A-Za-z0-9_-]+$").matches(value)
}
