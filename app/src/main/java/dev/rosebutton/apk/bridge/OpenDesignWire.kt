package dev.rosebutton.apk.bridge

import java.security.MessageDigest
import java.time.Instant
import java.time.OffsetDateTime
import java.time.temporal.ChronoUnit
import java.util.Locale
import java.util.UUID

/** Parsed image request from the JS bridge `requestJson` payload. */
data class OpenDesignRequest(
    val model: String,
    val prompt: String,
    val aspectRatio: String? = null,
    val resolution: String? = null,
    val size: String? = null,
    val quality: String? = null,
    val outputFormat: String? = null,
    val background: String? = null,
    val n: Any? = null,
    val seed: Any? = null,
    val references: List<String> = emptyList(),
    val mask: String? = null,
    val markup: String? = null,
    val extra: Map<String, Any?> = emptyMap(),
    /** Any other top-level key; validated against published model options at build time. */
    val directOptions: Map<String, Any?> = emptyMap(),
    val confirm: Boolean = false,
)

data class OpenDesignPrepared(
    val model: String,
    val edits: Boolean,
    val route: String,
    val fullRoute: String,
    val body: LinkedHashMap<String, Any?>,
    val estimatedUsd: Double?,
    val price: String?,
    val uploads: List<String> = emptyList(),
)

data class OpenDesignSubmitResult(
    val taskId: String,
    val status: String,
    val submittedAt: String,
)

data class OpenDesignTaskAsset(
    val url: String,
    val mimeType: String? = null,
    val expiresInSeconds: Int? = null,
)

data class OpenDesignTask(
    val taskId: String?,
    val status: String,
    val assets: List<OpenDesignTaskAsset> = emptyList(),
    val error: String? = null,
)

data class OpenDesignSidecarReference(
    val name: String,
    val sha256: String,
)

data class OpenDesignSidecarOutput(
    val name: String,
    val sha256: String,
    val bytes: Long,
    val width: Int? = null,
    val height: Int? = null,
    val durationSeconds: Double? = null,
    val postprocess: List<String> = emptyList(),
)

data class OpenDesignSidecarInput(
    val model: String,
    val prompt: String,
    val output: OpenDesignSidecarOutput,
    val role: String = "cover",
    val platform: String? = null,
    val negativePrompt: String? = null,
    val seed: Long? = null,
    val references: List<OpenDesignSidecarReference> = emptyList(),
    val aspectRatio: String? = null,
    val resolution: String? = null,
    val quality: String? = null,
    val outputFormat: String? = null,
    val background: String? = null,
    val parameters: Map<String, Any?>? = null,
    val providerTaskId: String? = null,
    val startedAt: String,
    val finishedAt: String,
    val evidence: String = "empirically_tested",
    val opdomp: Map<String, Any?> = linkedMapOf("tool" to "rosebuttonapk", "transport" to "native"),
)

/** Request/response wire helpers and invocation-local sidecar provenance. */
object OpenDesignWire {
    const val GENERATIONS_ROUTE = "/images/generations"
    const val EDITS_ROUTE = "/images/edits"
    const val MODELS_QUERY = "/models?expand=schema&include_audio=false"
    const val MAX_PROMPT_CHARS = 32_000
    const val MAX_REFERENCES = 64

    private val canonicalFields = setOf(
        "model", "prompt", "aspectRatio", "resolution", "size", "quality", "outputFormat",
        "background", "n", "seed", "references", "mask", "markup", "extra", "confirm",
    )
    private val reservedExtra = setOf(
        "model", "prompt", "output", "size", "images", "mask_asset_id", "markup_asset_id",
    )
    private val allowedMethods = setOf("GET", "POST", "DELETE")
    private val bodyCodeRegex = Regex("^[A-Za-z][A-Za-z0-9_.-]{0,79}$")
    private val sha256Regex = Regex("^[0-9a-f]{64}$")
    private val safeNameRegex = Regex("^[A-Za-z0-9._-]{1,80}$")
    private val safeIdRegex = Regex("^[A-Za-z0-9._-]{1,80}$")
    private val modelIdRegex = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
    private val quotaBodyCodes = setOf(
        "tier_limit_exceeded", "insufficient_quota", "quota_exceeded", "insufficient_balance",
    )
    private val statusAliases = mapOf(
        "queued" to "queued", "pending" to "queued", "submitted" to "queued",
        "running" to "running", "processing" to "running", "in_progress" to "running",
        "succeeded" to "succeeded",
        "failed" to "failed", "error" to "failed",
        "cancelled" to "canceled", "canceled" to "canceled",
        "expired" to "expired",
    )

    // --------------------------------------------------------------------- request parsing

    fun parseRequest(raw: String?): OpenDesignRequest {
        if (raw == null) invalid("request must be a JSON object")
        val root = try {
            OpenDesignJson.parseObject(raw)
        } catch (_: OpenDesignJson.ParseException) {
            invalid("invalid request JSON")
        }
        val modelRaw = root["model"]
        val model = modelRaw as? String ?: invalid("model is required")
        if (!modelIdRegex.matches(model)) invalid("invalid model id")
        val promptRaw = root["prompt"]
        val prompt = promptRaw as? String ?: invalid("prompt is required")
        if (prompt.isBlank()) invalid("prompt must not be empty")
        if (OpenDesignStrings.codePointLength(prompt) > MAX_PROMPT_CHARS) invalid("prompt is too long")

        fun optString(key: String): String? {
            if (!root.containsKey(key)) return null
            val value = root[key] ?: return null
            return value as? String ?: invalid("$key must be a string")
        }

        fun optNumberOrNull(key: String): Any? {
            if (!root.containsKey(key)) return null
            val value = root[key] ?: return null
            if (value !is Number) invalid("$key must be a number")
            return value
        }

        val references: List<String> = if (!root.containsKey("references") || root["references"] == null) {
            emptyList()
        } else {
            val list = OpenDesignParse.asList(root["references"]) ?: invalid("references must be a list")
            if (list.size > MAX_REFERENCES) invalid("too many references")
            list.map { item ->
                val s = item as? String ?: invalid("references must contain strings")
                validateReferenceString(s)
                s
            }
        }

        val extra: Map<String, Any?> = if (!root.containsKey("extra") || root["extra"] == null) {
            emptyMap()
        } else {
            val map = OpenDesignParse.asMap(root["extra"]) ?: invalid("extra must be an object")
            val copy = LinkedHashMap<String, Any?>()
            for ((k, v) in map) {
                if (v == null) invalid("option $k must not be null")
                copy[k] = v
            }
            copy
        }

        val confirm = if (!root.containsKey("confirm") || root["confirm"] == null) false else {
            root["confirm"] as? Boolean ?: invalid("confirm must be a boolean")
        }

        val direct = LinkedHashMap<String, Any?>()
        for ((key, value) in root) {
            if (key in canonicalFields) continue
            direct[key] = value
        }

        val request = OpenDesignRequest(
            model = model,
            prompt = prompt,
            aspectRatio = optString("aspectRatio"),
            resolution = optString("resolution"),
            size = optString("size"),
            quality = optString("quality"),
            outputFormat = optString("outputFormat"),
            background = optString("background"),
            n = optNumberOrNull("n"),
            seed = optNumberOrNull("seed"),
            references = references,
            mask = optString("mask"),
            markup = optString("markup"),
            extra = extra,
            directOptions = direct,
            confirm = confirm,
        )
        OpenDesignSidecar.assertRequestProvenance(
            model = request.model,
            prompt = request.prompt,
            outputName = null,
            references = request.references,
        )
        return request
    }

    private fun validateReferenceString(raw: String) {
        if (raw.isBlank()) invalid("reference must not be empty")
        if (raw.length > 512) invalid("reference is too long")
        if (raw.any { it.isISOControl() }) invalid("reference contains control characters")
        if (raw.contains('/') && raw.split('/').any { it == ".." }) invalid("reference must not traverse directories")
    }

    // --------------------------------------------------------------------- build / dry-run

    fun dryRun(catalog: OpenDesignCatalog, requestJson: String?): LinkedHashMap<String, Any?> {
        val prepared = build(catalog, parseRequest(requestJson))
        return Json.obj(
            "ok" to true,
            "dryRun" to true,
            "route" to prepared.fullRoute,
            "body" to prepared.body,
            "estimated_usd" to prepared.estimatedUsd,
            "price" to prepared.price,
        )
    }

    fun dryRunJson(catalog: OpenDesignCatalog, requestJson: String?): String = Json.stringify(dryRun(catalog, requestJson))

    fun buildForSubmit(catalog: OpenDesignCatalog, requestJson: String?): OpenDesignPrepared {
        val request = parseRequest(requestJson)
        if (!request.confirm) invalid("confirm:true is required for paid submission")
        return build(catalog, request)
    }

    fun build(catalog: OpenDesignCatalog, request: OpenDesignRequest): OpenDesignPrepared {
        val model = catalog.requireModel(request.model)
        val edits = request.references.isNotEmpty() || request.mask != null || request.markup != null
        if (edits && request.references.isEmpty() && (request.mask != null || request.markup != null)) {
            invalid("mask and markup require at least one reference image")
        }
        val endpoint = model.requireEndpoint(edits)
        val promptLength = OpenDesignStrings.codePointLength(request.prompt)
        if (promptLength < endpoint.promptMinLength) invalid("prompt must not be empty")
        if (endpoint.promptMaxLength != null && promptLength > endpoint.promptMaxLength) invalid("prompt exceeds the model prompt limit")

        val body = LinkedHashMap<String, Any?>()
        body["model"] = model.id
        body["prompt"] = request.prompt
        val uploads = ArrayList<String>()

        if (edits) {
            val maxImages = endpoint.maxInputImages ?: model.maxInputImages
            if (maxImages != null && request.references.size > maxImages) invalid("too many image references")
            if (request.references.isEmpty()) invalid("at least one reference image is required")
            body["images"] = request.references.toList()
            for (ref in request.references) {
                if (!OpenDesignStrings.isAssetId(ref)) uploads.add(ref)
            }
            if (request.mask != null) {
                if (!endpoint.maskMarkupSupported) invalid("model does not publish mask_asset_id")
                validateAssetIdLike(request.mask, "mask")
                body["mask_asset_id"] = request.mask
            }
            if (request.markup != null) {
                if (!endpoint.maskMarkupSupported) invalid("model does not publish markup_asset_id")
                validateAssetIdLike(request.markup, "markup")
                body["markup_asset_id"] = request.markup
            }
        }

        val hasAspect = request.aspectRatio != null
        val hasResolution = request.resolution != null
        if (hasAspect || hasResolution) {
            if (!hasAspect || !hasResolution) invalid("aspect_ratio and resolution must be provided together")
            if (request.size != null) invalid("size and output cannot be combined")
            val pair = model.validateOutputPair(edits, request.aspectRatio!!, request.resolution!!)
            body["output"] = pair.toMap()
        } else if (request.size != null) {
            body["size"] = model.validateSize(edits, request.size)
        }

        val published = endpoint.options
        val options = LinkedHashMap<String, Any?>()
        fun addOption(wireName: String, value: Any?) {
            if (value == null) return
            if (wireName in reservedExtra) invalid("use the dedicated request field for $wireName")
            if (options.containsKey(wireName)) invalid("duplicate option $wireName")
            options[wireName] = value
        }
        addOption("quality", request.quality)
        addOption("output_format", request.outputFormat)
        addOption("background", request.background)
        addOption("n", request.n)
        addOption("seed", request.seed)
        for ((key, value) in request.directOptions) {
            if (value == null) {
                if (key in reservedExtra) invalid("use the dedicated request field for $key")
                if (!published.containsKey(key)) invalid("model does not publish $key")
                continue
            }
            addOption(key, value)
        }
        for ((key, value) in request.extra) addOption(key, value)

        for ((key, value) in options) {
            val spec = published[key] ?: invalid("model does not publish $key")
            spec.validate(value)
            body[key] = value
        }
        if (endpoint.rawSchema != null && !OpenDesignSchema.matches(endpoint.rawSchema, body)) {
            invalid("request does not satisfy the selected model's input schema")
        }

        OpenDesignSidecar.assertSafeProvenance(body)
        val estimated = estimateUsd(model, endpoint, body)
        return OpenDesignPrepared(
            model = model.id,
            edits = edits,
            route = endpoint.route,
            fullRoute = "POST " + endpoint.fullPath,
            body = body,
            estimatedUsd = estimated,
            price = model.price,
            uploads = uploads,
        )
    }

    private fun validateAssetIdLike(raw: String, name: String) {
        if (raw.isBlank()) invalid("$name must not be empty")
        if (raw.length > 180) invalid("$name is too long")
        if (raw.any { it.isISOControl() || it.isWhitespace() }) invalid("$name contains invalid characters")
    }

    private fun estimateUsd(model: OpenDesignModel, endpoint: OpenDesignEndpointSchema, body: Map<String, Any?>): Double? {
        if (model.priceTiers.isNotEmpty()) {
            val quality = (body["quality"] as? String)
                ?: (endpoint.options["quality"]?.takeIf { it.hasDefault }?.defaultValue as? String)
            if (quality != null) {
                model.priceTiers.firstOrNull { it.label.equals(quality, ignoreCase = true) }?.let { return it.usd }
            }
            val output = OpenDesignParse.asMap(body["output"])
            val resolution = (output?.get("resolution") as? String)
                ?: (body["size"] as? String)
                ?: model.defaultPairFor(false)?.resolution
            if (resolution != null) {
                model.priceTiers.firstOrNull { it.label.equals(resolution, ignoreCase = true) }?.let { return it.usd }
            }
            if (model.priceTiers.size == 1) return model.priceTiers[0].usd
        }
        val display = model.price ?: return null
        val fixed = Regex("^\\$([0-9]+(?:\\.[0-9]+)?)\\s*/").find(display.trim()) ?: return null
        return fixed.groupValues[1].toDoubleOrNull()
    }

    // --------------------------------------------------------------------- response parsing

    fun parseSubmitResponse(
        raw: String,
        apiKey: String? = null,
        submittedAt: String = OpenDesignSidecar.utcNow(),
    ): OpenDesignSubmitResult {
        val root = OpenDesignParse.parseObjectOrThrow(raw)
        val taskIdRaw = root["task_id"] as? String ?: apiError("invalid task id")
        if (!OpenDesignStrings.isValidTaskId(taskIdRaw)) apiError("invalid task id")
        if (containsSecret(taskIdRaw, apiKey)) invalid("input contains the active credential")
        val statusRaw = root["status"]
        val status = if (statusRaw == null) "queued" else {
            val s = statusRaw as? String ?: apiError("unrecognized task status")
            normalizeStatus(s) ?: apiError("unrecognized task status")
        }
        return OpenDesignSubmitResult(taskIdRaw, status, utcTimestampOrThrow(submittedAt))
    }

    private fun utcTimestampOrThrow(raw: String): String = OpenDesignSidecar.utcTimestamp(raw)

    fun parseTaskResponse(raw: String, expectedTaskId: String? = null, apiKey: String? = null): OpenDesignTask {
        val root = OpenDesignParse.parseObjectOrThrow(raw)
        val echo = root["task_id"]
        if (echo != null) {
            val id = echo as? String ?: apiError("invalid task id")
            if (expectedTaskId != null && id != expectedTaskId) apiError("task id mismatch")
            if (containsSecret(id, apiKey)) invalid("input contains the active credential")
        }
        val statusRaw = root["status"] as? String ?: apiError("unrecognized task status")
        val status = normalizeStatus(statusRaw) ?: apiError("unrecognized task status")
        val error = safeBodyCode(root["error"], apiKey)
        val assets = ArrayList<OpenDesignTaskAsset>()
        OpenDesignParse.asList(root["assets"])?.forEach { entry ->
            val asset = OpenDesignParse.asMap(entry) ?: return@forEach
            val url = OpenDesignParse.asString(asset["url"]) ?: return@forEach
            if (url.isEmpty()) return@forEach
            if (containsSecret(url, apiKey)) invalid("input contains the active credential")
            assets.add(
                OpenDesignTaskAsset(
                    url = url,
                    mimeType = OpenDesignParse.asString(asset["mime_type"]),
                    expiresInSeconds = OpenDesignParse.asInt(asset["url_expires_in_seconds"]),
                ),
            )
        }
        return OpenDesignTask(
            taskId = expectedTaskId ?: (echo as? String),
            status = status,
            assets = assets,
            error = error,
        )
    }

    fun normalizeStatus(raw: String): String? = statusAliases[raw.trim().lowercase(Locale.ROOT)]

    /** Returns the typed terminal error for a finished task, or null while queued/running/succeeded. */
    fun terminalError(task: OpenDesignTask): OpenDesignException? {
        if (task.status == "queued" || task.status == "running" || task.status == "succeeded") return null
        val bodyCode = task.error
        if (bodyCode == "audio_outcome_unknown" || bodyCode == "outcome_unknown") {
            return OpenDesignException(
                OpenDesignCodes.OUTCOME_UNKNOWN,
                "the provider could not confirm the outcome; check the original task and workspace usage before submitting again",
                bodyCode = bodyCode,
                taskStatus = task.status,
            )
        }
        if (bodyCode != null && bodyCode in quotaBodyCodes) {
            return OpenDesignException(
                OpenDesignCodes.QUOTA_EXCEEDED,
                "generation ${task.status}",
                bodyCode = bodyCode,
                taskStatus = task.status,
            )
        }
        if (bodyCode == "model_not_found") {
            return OpenDesignException(
                OpenDesignCodes.MODEL_NOT_FOUND,
                "generation ${task.status}",
                bodyCode = bodyCode,
                taskStatus = task.status,
            )
        }
        return OpenDesignException(
            OpenDesignCodes.JOB_FAILED,
            "generation ${task.status}",
            bodyCode = bodyCode,
            taskStatus = task.status,
        )
    }

    /** Safe task status summary with no signed asset URLs. */
    fun taskSummary(task: OpenDesignTask): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["ok"] = true
        if (task.taskId != null) out["task_id"] = task.taskId
        out["status"] = task.status
        if (task.error != null) out["error"] = task.error
        return out
    }

    fun mapHttpError(status: Int, body: String?, submit: Boolean, apiKey: String? = null): OpenDesignException {
        val bodyCode = extractBodyCode(body, apiKey)
        val code: String
        if (bodyCode == "audio_outcome_unknown") {
            code = OpenDesignCodes.OUTCOME_UNKNOWN
        } else if (bodyCode != null && bodyCode in quotaBodyCodes) {
            code = OpenDesignCodes.QUOTA_EXCEEDED
        } else if (bodyCode == "model_not_found" || (status == 404 && submit)) {
            code = OpenDesignCodes.MODEL_NOT_FOUND
        } else if (status == 401 || status == 403) {
            code = OpenDesignCodes.AUTH_FAILED
        } else if (status == 402) {
            code = OpenDesignCodes.QUOTA_EXCEEDED
        } else if (status == 429) {
            code = OpenDesignCodes.RATE_LIMITED
        } else {
            code = OpenDesignCodes.API_ERROR
        }
        val retryable = !submit && (code == OpenDesignCodes.RATE_LIMITED || (code == OpenDesignCodes.API_ERROR && status >= 500))
        val message = when (code) {
            OpenDesignCodes.OUTCOME_UNKNOWN ->
                "the provider could not confirm the outcome; check the original task and workspace usage before submitting again"
            OpenDesignCodes.QUOTA_EXCEEDED -> "quota or plan limit exceeded"
            OpenDesignCodes.AUTH_FAILED -> "authentication failed"
            OpenDesignCodes.MODEL_NOT_FOUND -> "model unavailable in this workspace"
            OpenDesignCodes.RATE_LIMITED -> "rate limited"
            else -> if (submit) "submission failed" else "request failed"
        }
        return OpenDesignException(code, message, status = status, bodyCode = bodyCode, retryable = retryable)
    }

    fun mapNetworkError(timedOut: Boolean, submit: Boolean): OpenDesignException =
        OpenDesignException(
            if (timedOut) OpenDesignCodes.TIMEOUT else OpenDesignCodes.NETWORK_ERROR,
            "request interrupted",
            retryable = !submit,
        )

    /** Submit errors after a POST whose outcome cannot be safely retried. */
    fun mapSubmitOutcomeUnknown(cause: Throwable? = null): OpenDesignException =
        OpenDesignException(
            OpenDesignCodes.OUTCOME_UNKNOWN,
            "submission outcome unknown; check the original task before resubmitting",
            bodyCode = (cause as? OpenDesignException)?.bodyCode,
            retryable = false,
        )

    private fun apiError(detail: String): Nothing = throw OpenDesignException(OpenDesignCodes.API_ERROR, detail)

    private fun extractBodyCode(body: String?, apiKey: String?): String? {
        if (body.isNullOrBlank()) return null
        val root = OpenDesignParse.parseObjectOrNull(body) ?: return null
        return safeBodyCode(root["error"] ?: root["code"], apiKey)
    }

    private fun safeBodyCode(value: Any?, apiKey: String?): String? {
        val raw: String? = when (value) {
            is String -> value
            is Map<*, *> -> (value["code"] ?: value["type"]) as? String
            else -> null
        }
        if (raw == null || !bodyCodeRegex.matches(raw)) return null
        if (containsSecret(raw, apiKey)) return null
        return raw
    }

    fun containsSecret(text: String?, apiKey: String?): Boolean {
        if (text == null || apiKey.isNullOrEmpty()) return false
        return text.contains(apiKey)
    }

    // --------------------------------------------------------------------- safe names / ids

    fun validateTaskId(raw: String?): String {
        if (raw == null || !OpenDesignStrings.isValidTaskId(raw)) invalid("invalid task id")
        return raw
    }

    fun safeGenerationId(): String = UUID.randomUUID().toString()

    fun validateGenerationId(raw: String): String {
        if (!safeIdRegex.matches(raw) || raw == "." || raw == "..") invalid("invalid generation id")
        return raw
    }

    fun extensionFor(formatOrMime: String?): String {
        val v = formatOrMime?.trim()?.lowercase(Locale.ROOT) ?: return "bin"
        return when (v) {
            "png", "image/png" -> "png"
            "jpeg", "jpg", "image/jpeg" -> "jpg"
            "webp", "image/webp" -> "webp"
            "gif", "image/gif" -> "gif"
            "svg", "image/svg+xml" -> "svg"
            else -> "bin"
        }
    }

    fun safeOutputName(
        generationId: String,
        formatOrMime: String?,
        index: Int = 0,
        count: Int = 1,
        stem: String = "image",
    ): String {
        val id = validateGenerationId(generationId)
        if (count < 1 || index < 0 || index >= count) invalid("invalid output index")
        val cleanStem = stem.takeIf { Regex("^[A-Za-z0-9][A-Za-z0-9_-]{0,30}$").matches(it) } ?: "image"
        val ext = extensionFor(formatOrMime)
        val suffix = if (count > 1) "-${index + 1}" else ""
        val name = "$cleanStem-$id$suffix.$ext"
        if (!safeNameRegex.matches(name) || name.contains("..")) invalid("invalid output name")
        return name
    }

    fun validateOutputName(raw: String): String {
        if (!safeNameRegex.matches(raw) || raw == "." || raw == ".." || raw.contains("..")) invalid("invalid output filename")
        return raw
    }

    fun isSha256(raw: String): Boolean = sha256Regex.matches(raw)

    // --------------------------------------------------------------------- uploads/filenames helpers

    fun allowedMethod(method: String): Boolean = method in allowedMethods
}

object OpenDesignHashes {
    fun sha256Hex(bytes: ByteArray): String = sha256Hex(bytes, 0, bytes.size)

    fun sha256Hex(bytes: ByteArray, offset: Int, length: Int): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes.copyOfRange(offset, offset + length))
        return hex(digest)
    }

    fun hex(bytes: ByteArray): String {
        val out = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xFF
            out.append("0123456789abcdef"[v ushr 4])
            out.append("0123456789abcdef"[v and 0x0F])
        }
        return out.toString()
    }
}

/**
 * Provenance builder matching `<asset>.generation.json` schema v1 plus the secret/signed-URL
 * guard shared by pre-submit checks, sidecar writes and error/state sanitization.
 */
object OpenDesignSidecar {
    const val SCHEMA_VERSION = 1
    private val SECRET_KEY = Regex("^(?:authorization|proxy-authorization|api[_-]?key|access[_-]?token|token|bearer|secret|key|password|credential|signed[_-]?url|signature)$", RegexOption.IGNORE_CASE)
    private val SECRET_VALUE = Regex("(?:\\bbearer\\s+\\S+|\\bop://|\\bsk-[A-Za-z0-9_-]{16,}|https?://[^\\s]+\\?[^\\s]+)", RegexOption.IGNORE_CASE)
    private val sha256Regex = Regex("^[0-9a-f]{64}$")
    private val isoInstant = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?(?:Z|[+-]\\d{2}:\\d{2})$")

    /** Recursively rejects secret-shaped keys and bearer/sk-/signed-URL values. */
    fun assertSafeProvenance(value: Any?) {
        when (value) {
            is String -> if (SECRET_VALUE.containsMatchIn(value)) invalid("unsafe provenance field")
            is Iterable<*> -> for (item in value) assertSafeProvenance(item)
            is Array<*> -> for (item in value) assertSafeProvenance(item)
            is Map<*, *> -> {
                for ((k, v) in value) {
                    val key = k?.toString() ?: ""
                    if (SECRET_KEY.matches(key)) invalid("unsafe provenance field")
                    assertSafeProvenance(v)
                }
            }
        }
    }

    fun assertRequestProvenance(
        model: String,
        prompt: String,
        outputName: String?,
        references: List<String> = emptyList(),
    ) {
        for (reference in references) assertSafeProvenance(reference)
        assertSafeProvenance(
            mapOf(
                "model" to model,
                "prompt" to prompt,
                "output" to (outputName?.let { mapOf("name" to basename(it)) }),
                "request" to mapOf("references" to references.map { mapOf("name" to basename(it)) }),
            ),
        )
    }

    fun utcNow(): String = utcTimestamp(Instant.now().toString())

    fun utcTimestamp(raw: String): String {
        val trimmed = raw.trim()
        if (!isoInstant.matches(trimmed)) invalid("invalid provenance timestamp")
        val instant: Instant = try {
            Instant.parse(trimmed)
        } catch (_: Exception) {
            try {
                OffsetDateTime.parse(trimmed).toInstant()
            } catch (_: Exception) {
                invalid("invalid provenance timestamp")
            }
        }
        return instant.truncatedTo(ChronoUnit.SECONDS).toString()
    }

    fun build(input: OpenDesignSidecarInput): LinkedHashMap<String, Any?> {
        if (!OpenDesignSchema.isValidModelId(input.model)) invalid("invalid provenance model")
        if (input.prompt.isBlank()) invalid("invalid provenance prompt")
        if (input.role.isBlank() || input.role.length > 64) invalid("invalid provenance role")
        val outputName = OpenDesignWire.validateOutputName(input.output.name)
        val sha = input.output.sha256
        if (!sha256Regex.matches(sha)) invalid("invalid provenance sha256")
        if (input.output.bytes <= 0L) invalid("invalid provenance bytes")
        if (input.output.width != null && input.output.width <= 0) invalid("invalid provenance width")
        if (input.output.height != null && input.output.height <= 0) invalid("invalid provenance height")
        if (input.providerTaskId != null) {
            if (!OpenDesignStrings.isValidTaskId(input.providerTaskId)) invalid("invalid provenance task id")
        }
        val refs = input.references.map { ref ->
            val refName = basename(ref.name)
            if (refName.isBlank() || refName.length > 160) invalid("invalid provenance reference name")
            if (ref.sha256.isNotEmpty() && !sha256Regex.matches(ref.sha256)) invalid("invalid provenance reference sha256")
            Json.obj("name" to refName, "sha256" to ref.sha256)
        }
        if (input.parameters != null) assertSafeProvenance(input.parameters)

        val request = LinkedHashMap<String, Any?>()
        request["prompt"] = input.prompt
        request["negative_prompt"] = input.negativePrompt
        request["width"] = null
        request["height"] = null
        request["duration_seconds"] = null
        request["seed"] = input.seed
        request["references"] = refs
        if (input.aspectRatio != null) request["aspect_ratio"] = input.aspectRatio
        if (input.resolution != null) request["resolution"] = input.resolution
        if (input.quality != null) request["quality"] = input.quality
        if (input.outputFormat != null) request["output_format"] = input.outputFormat
        if (input.background != null) request["background"] = input.background
        if (input.parameters != null) request["parameters"] = input.parameters

        val output = Json.obj(
            "name" to outputName,
            "sha256" to sha,
            "bytes" to input.output.bytes,
            "width" to input.output.width,
            "height" to input.output.height,
            "duration_seconds" to input.output.durationSeconds,
            "postprocess" to input.output.postprocess.toList(),
        )
        val record = Json.obj(
            "schema_version" to SCHEMA_VERSION,
            "kind" to "image",
            "role" to input.role,
            "platform" to input.platform,
            "provider" to "amr",
            "model" to input.model,
            "request" to request,
            "provider_task_id" to input.providerTaskId,
            "output" to output,
            "synthetic" to true,
            "started_at" to utcTimestamp(input.startedAt),
            "finished_at" to utcTimestamp(input.finishedAt),
            "evidence" to input.evidence,
            "opdomp" to input.opdomp,
        )
        assertSafeProvenance(record)
        return record
    }

    /** Deterministic 2-space JSON with trailing newline, matching opdomp's sidecar bytes. */
    fun serialize(record: Map<String, Any?>): String {
        assertSafeProvenance(record)
        return OpenDesignJson.pretty(record) + "\n"
    }

    private fun basename(path: String): String {
        val normalized = path.replace('\\', '/')
        val trimmed = normalized.trimEnd('/')
        val slash = trimmed.lastIndexOf('/')
        return if (slash >= 0) trimmed.substring(slash + 1) else trimmed
    }
}
