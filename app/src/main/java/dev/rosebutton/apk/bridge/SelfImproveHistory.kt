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
 * (`{schema:"rosebutton.selfimprove.v1",entries:[...]}`). Secret-like keys/values are rejected,
 * entry schema/coherence is enforced, and the persisted document is capped at 64 KiB with at
 * most 64 newest entries. Corrupt persisted history fails closed without touching the backend.
 */
class SelfImproveHistoryStore(private val backend: HistoryBackend) {
    companion object {
        const val SCHEMA = "rosebutton.selfimprove.v1"
        const val MAX_ENTRIES = 64
        const val MAX_BYTES = 64 * 1024
        private const val CORRUPT_MESSAGE = "history is corrupt"
        private const val NOISE_MARGIN = 0.05
        private val TARGETS = setOf("color", "pixel", "cover", "palette")
        private val REASONS = setOf("kept", "no_improvement", "guard_failed")
        private val ENTRY_KEYS = setOf(
            "round",
            "target",
            "candidate",
            "baseline_ms",
            "best_ms",
            "candidate_ms",
            "guard_pass",
            "guard_errors",
            "kept",
            "reason",
            "timestamp",
        )
        private val SECRET_KEY = Regex(
            "^(?:authorization|proxy-authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|" +
                "id[_-]?token|token|bearer|secret|client[_-]?secret|password|passwd|pwd|credential|" +
                "private[_-]?key|key|signed[_-]?url|signature|cookie|session)$",
            RegexOption.IGNORE_CASE,
        )
        private val SECRET_KEY_PART = Regex(
            "(?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|bearer|" +
                "secret|password|passwd|pwd|credential|private[_-]?key|cookie|session)",
            RegexOption.IGNORE_CASE,
        )
        private val SECRET_VALUE = Regex(
            listOf(
                "\\bbearer\\s+\\S+",
                "\\bsk-[A-Za-z0-9_-]{4,}",
                "\\bgh[pous]_[A-Za-z0-9]{4,}",
                "\\bgithub_pat_[A-Za-z0-9_]{4,}",
                "\\bAKIA[0-9A-Z]{6,}\\b",
                "\\bxox[a-z]?-[A-Za-z0-9-]{4,}",
                "\\bop://",
                "https?://[^\\s]+\\?[^\\s]+",
                "-----BEGIN [A-Z ]*PRIVATE KEY-----",
                "(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|passwd|pwd|secret|authorization)\\s*[:=]\\s*\\S+",
            ).joinToString("|"),
            RegexOption.IGNORE_CASE,
        )
    }

    private sealed class LoadResult {
        class Ok(val entries: List<LinkedHashMap<String, Any?>>) : LoadResult()
        object Corrupt : LoadResult()
    }

    /** Sanitized response shape expected by studio.js and the contract: `{ok:true,history:[...]}`. */
    fun response(): LinkedHashMap<String, Any?> = when (val result = loadResult()) {
        is LoadResult.Ok -> Json.obj("ok" to true, "history" to result.entries)
        LoadResult.Corrupt -> Json.obj(
            "ok" to false,
            "code" to OpenDesignCodes.jsCode(OpenDesignCodes.STORAGE_ERROR),
            "message" to CORRUPT_MESSAGE,
        )
    }

    fun responseJson(): String = Json.stringify(response())

    fun save(json: String?): LinkedHashMap<String, Any?> = try {
        val entries = parseEntries(json)
        val document = Json.stringify(Json.obj("schema" to SCHEMA, "entries" to entries))
        if (document.toByteArray(Charsets.UTF_8).size > MAX_BYTES) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "history exceeds 64 KiB")
        }
        try {
            backend.write(document)
        } catch (_: Exception) {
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

    /**
     * Best-effort read for legacy callers: validated newest entries, or empty when the persisted
     * document is corrupt. [response]/[responseJson] fail closed instead of returning empty.
     */
    fun loadEntries(): List<LinkedHashMap<String, Any?>> = when (val result = loadResult()) {
        is LoadResult.Ok -> result.entries
        LoadResult.Corrupt -> emptyList()
    }

    private fun loadResult(): LoadResult {
        val raw = try {
            backend.read()
        } catch (_: Exception) {
            return LoadResult.Corrupt
        } ?: return LoadResult.Ok(emptyList())
        return try {
            LoadResult.Ok(parseEntries(raw))
        } catch (_: OpenDesignException) {
            LoadResult.Corrupt
        } catch (_: Throwable) {
            LoadResult.Corrupt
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
        for (key in map.keys) {
            if (key !in ENTRY_KEYS) invalid("history[$index] contains an unknown field")
        }
        try {
            OpenDesignSidecar.assertSafeProvenance(map)
        } catch (_: OpenDesignException) {
            invalid("history[$index] contains unsafe fields")
        }
        try {
            assertSafeHistoryValue(map)
        } catch (_: OpenDesignException) {
            invalid("history[$index] contains unsafe fields")
        }
        val round = OpenDesignParse.asLong(map["round"])?.takeIf { it >= 1L }
            ?: invalid("history[$index].round must be a positive integer")
        val target = map["target"] as? String ?: invalid("history[$index].target invalid")
        if (target !in TARGETS) invalid("history[$index].target invalid")
        val candidate = map["candidate"] as? String
        if (candidate == null || candidate.isBlank()) invalid("history[$index].candidate invalid")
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
        if (guardPass != guardErrors.isEmpty()) {
            invalid("history[$index].guard_pass inconsistent with guard_errors")
        }
        val kept = map["kept"] as? Boolean ?: invalid("history[$index].kept must be boolean")
        val reason = map["reason"] as? String ?: invalid("history[$index].reason must be a string")
        if (reason !in REASONS) invalid("history[$index].reason must be kept, no_improvement or guard_failed")
        if (guardPass != (reason != "guard_failed")) {
            invalid("history[$index].guard_pass must match reason $reason")
        }
        if (kept != (reason == "kept")) {
            invalid("history[$index].kept must match reason $reason")
        }
        val timestamp = map["timestamp"] as? Number ?: invalid("history[$index].timestamp must be a number")
        val timestampDouble = timestamp.toDouble()
        if (!timestampDouble.isFinite() || timestampDouble < 0.0 || isNegativeZero(timestamp)) {
            invalid("history[$index].timestamp must be a finite non-negative number")
        }
        val threshold = baselineMs.toDouble() * (1.0 - NOISE_MARGIN)
        when (reason) {
            "kept" -> {
                if (!hasCandidateMs) invalid("history[$index].candidate_ms is required when kept")
                val candidateDouble = candidateMs!!.toDouble()
                if (bestMs.toDouble() != candidateDouble) {
                    invalid("history[$index].best_ms must equal candidate_ms when kept")
                }
                if (!(candidateDouble < threshold)) {
                    invalid("history[$index].kept violates the 5% keep rule")
                }
            }
            "no_improvement" -> {
                if (!hasCandidateMs) invalid("history[$index].candidate_ms is required for no_improvement")
                if (bestMs.toDouble() != baselineMs.toDouble()) {
                    invalid("history[$index].best_ms must equal baseline_ms for no_improvement")
                }
                if (!(candidateMs!!.toDouble() >= threshold)) {
                    invalid("history[$index].no_improvement violates the 5% keep rule")
                }
            }
            "guard_failed" -> {
                if (bestMs.toDouble() != baselineMs.toDouble()) {
                    invalid("history[$index].best_ms must equal baseline_ms when guard_failed")
                }
            }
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

    private fun assertSafeHistoryValue(value: Any?) {
        when (value) {
            is String -> if (SECRET_VALUE.containsMatchIn(value)) invalid("unsafe history value")
            is Iterable<*> -> for (item in value) assertSafeHistoryValue(item)
            is Array<*> -> for (item in value) assertSafeHistoryValue(item)
            is Map<*, *> -> {
                for ((k, v) in value) {
                    val key = k?.toString() ?: ""
                    if (SECRET_KEY.matches(key) || SECRET_KEY_PART.containsMatchIn(key)) {
                        invalid("unsafe history field")
                    }
                    assertSafeHistoryValue(v)
                }
            }
        }
    }

    private fun metric(label: String, value: Any?): Number {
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
