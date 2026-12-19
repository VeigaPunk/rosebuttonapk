package dev.rosebutton.apk.bridge

/** Minimal persistence boundary for the self-improvement history JSON document. */
interface HistoryBackend {
    fun read(): String?
    fun write(json: String?)
}

/** Process-local fallback used before BridgeRuntime.init(context) or in JVM unit tests. */
class InMemoryHistoryBackend(var value: String? = null) : HistoryBackend {
    @Synchronized
    override fun read(): String? = value

    @Synchronized
    override fun write(json: String?) {
        value = json
    }
}

/**
 * Validates, bounds and persists the guarded self-improvement history document
 * (`{schema:"rosebutton.selfimprove.v1",entries:[...]}`). Secret-like keys/values are rejected
 * and the persisted document is capped at 64 KiB with at most 64 newest entries.
 */
class SelfImproveHistoryStore(private val backend: HistoryBackend) {
    companion object {
        const val SCHEMA = "rosebutton.selfimprove.v1"
        const val MAX_ENTRIES = 64
        const val MAX_BYTES = 64 * 1024
        private val TARGETS = setOf("color", "pixel", "cover", "palette")
    }

    /** Sanitized response shape expected by studio.js and the contract: `{ok:true,history:[...]}`. */
    fun response(): LinkedHashMap<String, Any?> =
        Json.obj("ok" to true, "history" to loadEntries())

    fun responseJson(): String = Json.stringify(response())

    fun save(json: String?): LinkedHashMap<String, Any?> = try {
        val entries = parseEntries(json)
        val document = Json.stringify(Json.obj("schema" to SCHEMA, "entries" to entries))
        if (document.toByteArray(Charsets.UTF_8).size > MAX_BYTES) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "history exceeds 64 KiB")
        }
        try {
            backend.write(document)
        } catch (_: RuntimeException) {
            throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "could not persist history")
        }
        response()
    } catch (e: OpenDesignException) {
        Json.obj(
            "ok" to false,
            "code" to OpenDesignCodes.jsCode(e.code),
            "message" to (e.message ?: "invalid history"),
        )
    } catch (_: Throwable) {
        Json.obj("ok" to false, "code" to "E_INTERNAL", "message" to "internal error")
    }

    fun loadEntries(): List<LinkedHashMap<String, Any?>> {
        val raw = try {
            backend.read()
        } catch (_: RuntimeException) {
            null
        } ?: return emptyList()
        return try {
            parseEntries(raw)
        } catch (_: OpenDesignException) {
            emptyList()
        } catch (_: Throwable) {
            emptyList()
        }
    }

    private fun parseEntries(raw: String?): List<LinkedHashMap<String, Any?>> {
        if (raw == null) invalid("history must be a JSON array or object")
        if (raw.toByteArray(Charsets.UTF_8).size > MAX_BYTES) invalid("history exceeds 64 KiB")
        val parsed = try {
            OpenDesignJson.parse(raw)
        } catch (_: OpenDesignJson.ParseException) {
            invalid("invalid history JSON")
        }
        val entriesRaw: List<Any?> = when (parsed) {
            is List<*> -> parsed
            is Map<*, *> -> {
                val map = OpenDesignParse.asMap(parsed) ?: invalid("invalid history document")
                for (key in map.keys) {
                    if (key != "schema" && key != "entries") invalid("unknown history field")
                }
                val schema = map["schema"] as? String ?: invalid("unsupported history schema")
                if (schema != SCHEMA) invalid("unsupported history schema")
                OpenDesignParse.asList(map["entries"]) ?: invalid("history entries must be an array")
            }
            else -> invalid("history must be a JSON array or object")
        }
        val entries = ArrayList<LinkedHashMap<String, Any?>>(entriesRaw.size)
        for (index in entriesRaw.indices) entries.add(sanitizeEntry(index, entriesRaw[index]))
        return if (entries.size > MAX_ENTRIES) entries.takeLast(MAX_ENTRIES) else entries
    }

    private fun sanitizeEntry(index: Int, raw: Any?): LinkedHashMap<String, Any?> {
        val map = OpenDesignParse.asMap(raw) ?: invalid("history[$index] must be an object")
        try {
            OpenDesignSidecar.assertSafeProvenance(map)
        } catch (_: OpenDesignException) {
            invalid("history[$index] contains unsafe fields")
        }
        val round = OpenDesignParse.asLong(map["round"])?.takeIf { it >= 1L }
            ?: invalid("history[$index].round must be a positive integer")
        val target = map["target"] as? String ?: invalid("history[$index].target invalid")
        if (target !in TARGETS) invalid("history[$index].target invalid")
        val candidate = map["candidate"] as? String
        if (candidate == null || candidate.isEmpty()) invalid("history[$index].candidate invalid")
        val baselineMs = metric("history[$index].baseline_ms", map["baseline_ms"])
        val bestMs = metric("history[$index].best_ms", map["best_ms"])
        val hasCandidateMs = map.containsKey("candidate_ms") && map["candidate_ms"] != null
        val candidateMs = if (hasCandidateMs) metric("history[$index].candidate_ms", map["candidate_ms"]) else null
        val guardPass = map["guard_pass"] as? Boolean ?: invalid("history[$index].guard_pass must be boolean")
        val guardErrorsRaw = OpenDesignParse.asList(map["guard_errors"])
            ?: invalid("history[$index].guard_errors must be an array of strings")
        val guardErrors = ArrayList<String>(guardErrorsRaw.size)
        for (error in guardErrorsRaw) {
            guardErrors.add(error as? String ?: invalid("history[$index].guard_errors must be an array of strings"))
        }
        val kept = map["kept"] as? Boolean ?: invalid("history[$index].kept must be boolean")
        val reason = map["reason"] as? String ?: invalid("history[$index].reason must be a string")
        val timestamp = map["timestamp"] as? Number ?: invalid("history[$index].timestamp must be a number")
        val timestampDouble = timestamp.toDouble()
        if (!timestampDouble.isFinite() || timestampDouble < 0.0 || isNegativeZero(timestamp)) {
            invalid("history[$index].timestamp must be a finite non-negative number")
        }
        val out = Json.obj(
            "round" to round,
            "target" to target,
            "candidate" to candidate,
            "baseline_ms" to baselineMs,
            "best_ms" to bestMs,
        )
        if (map.containsKey("candidate_ms")) out["candidate_ms"] = candidateMs
        out["guard_pass"] = guardPass
        out["guard_errors"] = guardErrors
        out["kept"] = kept
        out["reason"] = reason
        out["timestamp"] = normalizeNumber(timestamp)
        return out
    }

    private fun metric(label: String, value: Any?): Any {
        val number = value as? Number ?: invalid("$label must be a positive finite number")
        val d = number.toDouble()
        if (!d.isFinite() || d <= 0.0 || isNegativeZero(number)) invalid("$label must be a positive finite number")
        return normalizeNumber(number)
    }

    private fun isNegativeZero(number: Number): Boolean {
        val d = number.toDouble()
        return d == 0.0 && ((number is Double && number == -0.0) || (number is Float && number == -0.0f) || 1.0 / d == Double.NEGATIVE_INFINITY)
    }

    private fun normalizeNumber(number: Number): Number = when (number) {
        is Double, is Float -> number.toDouble().let { if (it == 0.0) 0.0 else it }
        is Long, is Int, is Short, is Byte -> number.toLong()
        else -> number.toDouble()
    }
}
