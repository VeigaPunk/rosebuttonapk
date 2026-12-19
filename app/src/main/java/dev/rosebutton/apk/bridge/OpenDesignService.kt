package dev.rosebutton.apk.bridge

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.URI
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

/** Android/UI callbacks for exporting generated images and opening allowlisted external links. */
interface ImageExportOps {
    fun save(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?>
    fun share(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?>
}

interface ExternalOpenOps {
    fun open(url: String): LinkedHashMap<String, Any?>
}

/** Pure-JVM allowlist for the `openDesignOpenExternal` ids. */
object ExternalLinks {
    val ALLOWED_IDS = setOf("docs", "catalog", "studio", "daemon")
    const val DOCS_URL = "https://open-design.ai/help/cloud-api/"
    const val STUDIO_URL = "https://open-design.ai/"
    const val DEFAULT_DAEMON_URL = "http://127.0.0.1:7456/"

    fun resolve(id: String?, values: SettingsValues): String? = when (id) {
        "docs" -> DOCS_URL
        "catalog" -> OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL
        "studio" -> STUDIO_URL
        "daemon" -> daemonUrl(values)
        else -> null
    }

    private fun daemonUrl(values: SettingsValues): String {
        return try {
            val uri = URI(values.hostRelayUrl)
            val scheme = if (uri.scheme.equals("https", ignoreCase = true)) "https" else "http"
            val host = OpenDesignUrls.normalizeHost(uri.host) ?: return DEFAULT_DAEMON_URL
            if (!OpenDesignUrls.isCleartextHost(host) && scheme == "http") return DEFAULT_DAEMON_URL
            val hostPart = if (host.contains(':')) "[$host]" else host
            "$scheme://$hostPart:7456/"
        } catch (_: Throwable) {
            DEFAULT_DAEMON_URL
        }
    }
}

/** In-memory settings backend used before BridgeRuntime.init(context) and by JVM tests. */
class InMemorySettingsBackend : SettingsBackend {
    private val publicValues = LinkedHashMap<String, String>()
    private val secretValues = LinkedHashMap<SettingsSecret, String>()

    @Synchronized
    override fun read(key: String): String? = publicValues[key]

    @Synchronized
    override fun write(key: String, value: String?) {
        if (value == null) publicValues.remove(key) else publicValues[key] = value
    }

    @Synchronized
    override fun readSecret(secret: SettingsSecret): String? = secretValues[secret]

    @Synchronized
    override fun writeSecret(secret: SettingsSecret, value: String?) {
        if (value == null) secretValues.remove(secret) else secretValues[secret] = value
    }
}

/**
 * Pure-JVM native service behind `window.RosebuttonNative` and the loopback GET endpoints.
 * Network transports and Android-only operations (Keystore prefs, MediaStore, intents) are
 * injected so every branch is testable with fake transports and no real network.
 */
class OpenDesignService(
    private val settingsStore: SettingsStore,
    private val bundledCatalogLoader: () -> String?,
    private val generatedRoot: File,
    private val taskDir: File,
    private val transportFactory: (String, String?) -> OpenDesignTransport,
    private val networkEnabled: Boolean,
    private val exportOps: ImageExportOps? = null,
    private val externalOps: ExternalOpenOps? = null,
    private val loopbackProbe: () -> LinkedHashMap<String, Any?> = {
        Json.obj("configured" to true, "ok" to false, "latency_ms" to 0L, "error" to "E_OFFLINE")
    },
    private val nowIso: () -> String = { OpenDesignSidecar.utcNow() },
    private val pollSleeper: (Long) -> Unit = { ms -> if (ms > 0) Thread.sleep(ms) },
    private val probeClockMs: () -> Long = { System.nanoTime() / 1_000_000L },
) {
    private val generatedStore = GeneratedImageStore(generatedRoot)
    private val budget = GenerationBudget(File(taskDir, "budget-ledger.json"))

    @Volatile
    private var bundledCache: OpenDesignCatalog? = null

    @Volatile
    private var currentCatalog: OpenDesignCatalog? = null

    private class CodedFailure(val code: String, message: String) : RuntimeException(message)

    private data class TaskRecord(
        val taskId: String,
        val status: String,
        val model: String,
        val prompt: String,
        val body: LinkedHashMap<String, Any?>,
        val submittedAt: String,
        val imageIds: List<String>,
        val kind: String = OpenDesignKinds.IMAGE,
        val family: String = "images",
        val role: String? = null,
        val platform: String? = null,
        val durationSeconds: Double? = null,
        val include: List<String> = emptyList(),
        val artifacts: List<String> = emptyList(),
    )

    // ------------------------------------------------------------------ settings

    fun settingsJson(): String = runJson { settingsResponse() }

    internal fun settingsValues(): SettingsValues = settingsStore.load()

    fun saveSettingsJson(json: String?): String = runJson {
        if (json == null) invalid("settings must be a JSON object")
        val root = try {
            OpenDesignJson.parseObject(json)
        } catch (_: OpenDesignJson.ParseException) {
            invalid("invalid settings JSON")
        }
        var budgetValue: Double? = null
        val od = OpenDesignParse.asMap(root["openDesign"])
        if (od != null && od.containsKey("budgetUsd")) {
            val raw = od["budgetUsd"]
            val num = OpenDesignParse.asDouble(raw) ?: invalid("openDesign.budgetUsd must be a number")
            if (!num.isFinite() || num < 0.0) invalid("openDesign.budgetUsd must be a non-negative number")
            budgetValue = num
            val stripped = LinkedHashMap<String, Any?>(od)
            stripped.remove("budgetUsd")
            root["openDesign"] = stripped
        }
        val result = settingsStore.save(Json.stringify(root))
        if (result["ok"] == false && result["code"] == "E_STORAGE") {
            errorResult("E_SECRET_STORE", "could not persist settings")
        } else {
            if (result["ok"] != false && budgetValue != null) budget.setBudgetUsd(budgetValue)
            if (result["ok"] == false) result else settingsResponse()
        }
    }

    private fun settingsResponse(): LinkedHashMap<String, Any?> {
        val response = settingsStore.response()
        val out = LinkedHashMap<String, Any?>(response)
        val od = LinkedHashMap<String, Any?>()
        OpenDesignParse.asMap(response["openDesign"])?.let { od.putAll(it) }
        if (!od.containsKey("budgetUsd")) od["budgetUsd"] = budget.budgetUsd()
        out["openDesign"] = od
        return out
    }

    /** Host relay URL and bearer token for syncHost; the token is never logged or echoed. */
    fun hostRelayConfig(): Pair<String, String> {
        val values = settingsStore.load()
        return values.hostRelayUrl to values.hostRelayToken
    }

    // ------------------------------------------------------------------ catalog / dry-run / submit / task

    fun openDesignCatalogJson(refresh: Boolean): String = runJson {
        val bundled = bundledCatalog()
        if (!refresh) {
            bundled.responseMap()
        } else if (!networkEnabled) {
            bundled.responseMap(offline = true, warning = "catalog refresh unavailable offline")
        } else {
            try {
                val transport = transportFactory(OpenDesignUrls.DEFAULT_MEDIA_BASE_URL, null)
                val client = OpenDesignClient(
                    transport = transport,
                    baseUrl = OpenDesignUrls.DEFAULT_MEDIA_BASE_URL,
                    apiKey = null,
                    publicCatalogUrl = OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL,
                    sleeper = pollSleeper,
                    now = { safeNowIso() },
                )
                val live = client.fetchPublicCatalog()
                currentCatalog = live
                live.responseMap()
            } catch (e: OpenDesignException) {
                bundled.responseMap(offline = true, warning = "catalog refresh failed: ${OpenDesignCodes.jsCode(e.code)}")
            } catch (_: Throwable) {
                bundled.responseMap(offline = true, warning = "catalog refresh failed: E_NETWORK")
            }
        }
    }

    fun openDesignDryRunJson(requestJson: String?): String = runJson {
        val request = parseServiceRequest(requestJson, requireConfirm = false)
        val catalog = catalogForRequest()
        val prepared = OpenDesignWire.build(catalog, request)
        Json.obj(
            "ok" to true,
            "dryRun" to true,
            "kind" to prepared.kind,
            "model" to prepared.model,
            "route" to prepared.fullRoute,
            "body" to prepared.body,
            "uploads" to prepared.uploads,
            "estimated_usd" to prepared.estimatedUsd,
            "price" to prepared.price,
        )
    }

    fun openDesignSubmitJson(requestJson: String?): String = runJson {
        val request = parseServiceRequest(requestJson, requireConfirm = true)
        val catalog = catalogForRequest()
        val prepared = OpenDesignWire.build(catalog, request)
        val values = settingsStore.load()
        val key = values.openDesignApiKey
        if (key.isEmpty()) {
            throw OpenDesignException(OpenDesignCodes.NO_CREDENTIAL, "API key is not configured")
        }
        if (!networkEnabled) {
            throw OpenDesignException(OpenDesignCodes.NETWORK_ERROR, "network unavailable")
        }
        budget.assertNoOutcomeUnknown()
        budget.checkSubmit(prepared.kind, prepared.estimatedUsd)
        val transport = transportFactory(values.openDesignBaseUrl, key)
        val client = OpenDesignClient(
            transport = transport,
            baseUrl = values.openDesignBaseUrl,
            apiKey = key,
            sleeper = pollSleeper,
            now = { safeNowIso() },
        )
        val idempotencyKey = UUID.randomUUID().toString()
        budget.beginSubmit(prepared.kind, prepared.model, prepared.estimatedUsd, idempotencyKey)
        val result = try {
            client.submit(prepared, idempotencyKey)
        } catch (e: OpenDesignException) {
            budget.markFailed(idempotencyKey, e.code == OpenDesignCodes.OUTCOME_UNKNOWN)
            throw e
        } catch (e: Throwable) {
            budget.markFailed(idempotencyKey, false)
            throw e
        }
        budget.markSubmitted(idempotencyKey, result.taskId)
        val record = TaskRecord(
            taskId = result.taskId,
            status = result.status,
            model = prepared.model,
            prompt = request.prompt,
            body = prepared.body,
            submittedAt = result.submittedAt,
            imageIds = emptyList(),
            kind = prepared.kind,
            family = OpenDesignKinds.family(prepared.kind),
            role = request.role,
            platform = request.platform,
            durationSeconds = durationAsDouble(request.durationSeconds)
                ?: ((request.musicLengthMs as? Number)?.toDouble()?.div(1000.0)),
            include = request.include,
        )
        runCatching { saveTaskRecord(record) }
        Json.obj(
            "ok" to true,
            "task_id" to result.taskId,
            "status" to result.status,
            "kind" to prepared.kind,
            "submitted_at" to result.submittedAt,
        )
    }

    fun openDesignTaskStatusJson(taskId: String?, kind: String? = null): String = runJson {
        val id = safeTaskId(taskId)
        val values = settingsStore.load()
        val key = values.openDesignApiKey
        if (key.isEmpty()) {
            throw OpenDesignException(OpenDesignCodes.NO_CREDENTIAL, "API key is not configured")
        }
        if (!networkEnabled) {
            throw OpenDesignException(OpenDesignCodes.NETWORK_ERROR, "network unavailable")
        }
        val record = loadTaskRecord(id)
        val requestedKind = if (kind != null) (OpenDesignKinds.normalize(kind) ?: invalid("unsupported kind")) else null
        val effectiveKind = record?.kind ?: requestedKind ?: OpenDesignKinds.IMAGE
        val transport = transportFactory(values.openDesignBaseUrl, key)
        val client = OpenDesignClient(
            transport = transport,
            baseUrl = values.openDesignBaseUrl,
            apiKey = key,
            sleeper = pollSleeper,
            now = { safeNowIso() },
        )
        val task = client.pollTask(id, effectiveKind)
        val status = task.status
        when (status) {
            "queued", "running" -> {
                updateTaskStatus(id, status)
                Json.obj(
                    "ok" to true,
                    "task_id" to (task.taskId ?: id),
                    "status" to status,
                    "kind" to effectiveKind,
                    "assets" to emptyList<Any?>(),
                )
            }
            "succeeded" -> succeededTaskResponse(id, task, client, record, effectiveKind)
            else -> {
                updateTaskStatus(id, "failed")
                val terminal = OpenDesignWire.terminalError(task)
                if (terminal?.code == OpenDesignCodes.OUTCOME_UNKNOWN) budget.markOutcomeUnknownByTask(id)
                val error = if (terminal != null) {
                    val message = safeMessage(terminal)
                    Json.obj("code" to OpenDesignCodes.jsCode(terminal.code), "message" to message)
                } else {
                    Json.obj("code" to "E_NETWORK", "message" to "generation $status")
                }
                Json.obj(
                    "ok" to true,
                    "task_id" to id,
                    "status" to "failed",
                    "assets" to emptyList<Any?>(),
                    "error" to error,
                )
            }
        }
    }

    // ------------------------------------------------------------------ stored images / export / external

    fun openDesignImageListJson(): String = runJson {
        val images = generatedStore.list().filter { it.kind == "image" }.map { generatedStore.metaMap(it) }
        Json.obj("ok" to true, "images" to images)
    }

    fun openDesignImageMetaJson(id: String?): String = runJson {
        if (id == null || !GeneratedImageRoute.isValidId(id)) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "invalid image id")
        }
        val stored = generatedStore.find(id)
        if (stored == null || stored.kind != "image") throw CodedFailure("E_NOT_FOUND", "generated image not found")
        Json.obj("ok" to true, "image" to generatedStore.metaMap(stored), "sidecar" to stored.sidecar)
    }

    fun openDesignExportImageJson(id: String?, action: String?): String = runJson {
        if (id == null || !GeneratedImageRoute.isValidId(id)) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "invalid image id")
        }
        val act = action?.lowercase(Locale.ROOT)
        if (act != "save" && act != "share") {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "action must be save or share")
        }
        val stored = generatedStore.find(id)
        if (stored == null || stored.kind != "image") throw CodedFailure("E_NOT_FOUND", "generated image not found")
        val ops = exportOps ?: throw CodedFailure("E_UNAVAILABLE", "export is unavailable")
        val result = if (act == "save") {
            ops.save(id, stored.file, stored.sidecarFile, stored.mime)
        } else {
            ops.share(id, stored.file, stored.sidecarFile, stored.mime)
        }
        sanitizeCallbackResult(result)
    }

    fun openDesignMediaListJson(): String = runJson {
        val media = generatedStore.list().map { generatedStore.metaMap(it) }
        Json.obj("ok" to true, "media" to media)
    }

    fun openDesignMediaMetaJson(id: String?): String = runJson {
        if (id == null || !GeneratedMediaRoute.isValidId(id)) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "invalid media id")
        }
        val stored = generatedStore.find(id)
            ?: throw CodedFailure("E_NOT_FOUND", "generated media not found")
        Json.obj("ok" to true, "media" to generatedStore.metaMap(stored), "sidecar" to stored.sidecar)
    }

    fun openDesignExportMediaJson(id: String?, action: String?): String = runJson {
        if (id == null || !GeneratedMediaRoute.isValidId(id)) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "invalid media id")
        }
        val act = action?.lowercase(Locale.ROOT)
        if (act != "save" && act != "share") {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "action must be save or share")
        }
        val stored = generatedStore.find(id)
            ?: throw CodedFailure("E_NOT_FOUND", "generated media not found")
        val ops = exportOps ?: throw CodedFailure("E_UNAVAILABLE", "export is unavailable")
        val result = if (act == "save") {
            ops.save(id, stored.file, stored.sidecarFile, stored.mime)
        } else {
            ops.share(id, stored.file, stored.sidecarFile, stored.mime)
        }
        sanitizeCallbackResult(result)
    }

    fun openDesignBudgetJson(): String = runJson { budget.stateMap() }

    fun openDesignSaveBudgetJson(json: String?): String = runJson {
        if (json == null) invalid("budget JSON is required")
        val root = try {
            OpenDesignJson.parseObject(json)
        } catch (_: OpenDesignJson.ParseException) {
            invalid("invalid budget JSON")
        }
        val od = OpenDesignParse.asMap(root["openDesign"])
        val raw = when {
            root.containsKey("budget_usd") -> root["budget_usd"]
            root.containsKey("budgetUsd") -> root["budgetUsd"]
            od?.containsKey("budgetUsd") == true -> od["budgetUsd"]
            od?.containsKey("budget_usd") == true -> od["budget_usd"]
            else -> invalid("budget_usd is required")
        }
        val value = OpenDesignParse.asDouble(raw) ?: invalid("budget_usd must be a number")
        if (!value.isFinite() || value < 0.0) invalid("budget_usd must be a non-negative number")
        budget.setBudgetUsd(value)
        budget.stateMap()
    }

    fun openDesignOpenExternalJson(id: String?): String = runJson {
        if (id == null || id !in ExternalLinks.ALLOWED_IDS) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "unknown external link id")
        }
        val url = ExternalLinks.resolve(id, settingsStore.load())
            ?: throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "unknown external link id")
        val ops = externalOps ?: throw CodedFailure("E_UNAVAILABLE", "external links unavailable")
        val result = sanitizeCallbackResult(ops.open(url))
        if (result["ok"] == true) Json.obj("ok" to true, "id" to id) else result
    }

    // ------------------------------------------------------------------ services probe

    fun probeServicesJson(): String = runJson {
        val values = settingsStore.load()
        val timeout = values.probeTimeoutMs.coerceIn(Settings.MIN_PROBE_TIMEOUT_MS, Settings.MAX_PROBE_TIMEOUT_MS)
        val deadlineMs = probeClockMs() + PROBE_TOTAL_BUDGET_MS
        val services = LinkedHashMap<String, Any?>()

        fun remainingBudgetMs(): Long = deadlineMs - probeClockMs()
        fun probeOrTimeout(
            configured: Boolean,
            authenticate: Boolean,
            url: String,
            baseUrl: String,
            apiKey: String?,
            expectJson: Boolean,
        ): LinkedHashMap<String, Any?> {
            if (!configured || !networkEnabled) return noProbe(configured = configured)
            val remaining = remainingBudgetMs()
            if (remaining <= 0L) return probeBudgetExhausted()
            // Connect and read can each consume a full timeout; half the remaining budget per phase
            // keeps the sequential probes (1-4 HTTP requests) inside PROBE_TOTAL_BUDGET_MS.
            val phaseTimeout = minOf(timeout.toLong(), maxOf(1L, remaining / 2L)).toInt()
            return probeHttp(
                url = url,
                authenticate = authenticate,
                baseUrl = baseUrl,
                apiKey = apiKey,
                timeoutMs = phaseTimeout,
                expectJson = expectJson,
                deadlineMs = deadlineMs,
            )
        }

        services["openDesign"] = probeOrTimeout(
            configured = values.hasApiKey,
            authenticate = true,
            url = values.openDesignBaseUrl + OpenDesignWire.MODELS_QUERY,
            baseUrl = values.openDesignBaseUrl,
            apiKey = values.openDesignApiKey,
            expectJson = false,
        )

        services["publicCatalog"] = probeOrTimeout(
            configured = true,
            authenticate = false,
            url = OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL,
            baseUrl = OpenDesignUrls.DEFAULT_MEDIA_BASE_URL,
            apiKey = null,
            expectJson = false,
        )

        services["hostRelay"] = probeOrTimeout(
            configured = values.hostRelayUrl.isNotEmpty(),
            authenticate = values.hasRelayToken,
            url = values.hostRelayUrl.trimEnd('/') + "/health",
            baseUrl = values.hostRelayUrl,
            apiKey = values.hostRelayToken.ifEmpty { null },
            expectJson = true,
        )

        services["localModel"] = probeOrTimeout(
            configured = values.localModelUrl.isNotEmpty(),
            authenticate = false,
            url = values.localModelUrl.trimEnd('/') + "/health",
            baseUrl = values.localModelUrl,
            apiKey = null,
            expectJson = false,
        )

        services["loopbackBridge"] = try {
            sanitizeServiceEntry(loopbackProbe())
        } catch (_: Throwable) {
            Json.obj("configured" to true, "ok" to false, "latency_ms" to 0L, "error" to "E_NETWORK")
        }

        Json.obj("ok" to true, "checked_at" to safeNowIso(), "services" to services)
    }

    // ------------------------------------------------------------------ helpers: request parsing

    private fun normalizeRequest(requestJson: String?): String {
        if (requestJson == null) invalid("request must be a JSON object")
        val root = try {
            OpenDesignJson.parseObject(requestJson)
        } catch (_: OpenDesignJson.ParseException) {
            invalid("invalid request JSON")
        }
        fun rejectUnsupportedFormat(value: Any?) {
            val text = value as? String ?: return
            val normalized = text.trim().lowercase(Locale.ROOT)
            if (normalized == "gif" || normalized == "svg") {
                invalid("unsupported output_format (png, jpeg or webp required)")
            }
        }
        rejectUnsupportedFormat(root["outputFormat"])
        rejectUnsupportedFormat(root["output_format"])
        OpenDesignParse.asMap(root["extra"])?.let { extra ->
            rejectUnsupportedFormat(extra["outputFormat"])
            rejectUnsupportedFormat(extra["output_format"])
        }
        val out = LinkedHashMap<String, Any?>(root)
        if (out.containsKey("output")) {
            val outputValue = out.remove("output")
            if (outputValue != null) {
                val map = OpenDesignParse.asMap(outputValue) ?: invalid("output must be an object")
                for (key in map.keys) {
                    if (key != "aspect_ratio" && key != "resolution") invalid("unknown output field $key")
                }
                map["aspect_ratio"]?.let { value ->
                    val aspect = value as? String ?: invalid("output.aspect_ratio must be a string")
                    val existing = out["aspectRatio"]
                    if (existing != null && existing != aspect) invalid("conflicting aspect_ratio")
                    out["aspectRatio"] = aspect
                }
                map["resolution"]?.let { value ->
                    val resolution = value as? String ?: invalid("output.resolution must be a string")
                    val existing = out["resolution"]
                    if (existing != null && existing != resolution) invalid("conflicting resolution")
                    out["resolution"] = resolution
                }
            }
        }
        return OpenDesignJson.stringify(out)
    }

    private fun parseServiceRequest(requestJson: String?, requireConfirm: Boolean): OpenDesignRequest {
        val normalized = normalizeRequest(requestJson)
        val request = OpenDesignWire.parseRequest(normalized)
        if (requireConfirm && !request.confirm) {
            invalid("confirm:true is required for paid submission")
        }
        return request
    }

    // ------------------------------------------------------------------ helpers: catalogs

    private fun bundledCatalog(): OpenDesignCatalog {
        bundledCache?.let { return it }
        val raw = try {
            bundledCatalogLoader()
        } catch (_: Throwable) {
            null
        } ?: throw OpenDesignException(OpenDesignCodes.API_ERROR, "bundled catalog unavailable")
        val parsed = try {
            OpenDesignCatalog.parseBundled(raw)
        } catch (_: OpenDesignException) {
            throw OpenDesignException(OpenDesignCodes.API_ERROR, "bundled catalog unavailable")
        }
        bundledCache = parsed
        return parsed
    }

    private fun catalogForRequest(): OpenDesignCatalog = currentCatalog ?: bundledCatalog()

    // ------------------------------------------------------------------ helpers: task metadata

    private fun safeTaskId(raw: String?): String {
        if (raw == null || raw == "." || raw == ".." || !OpenDesignStrings.isValidTaskId(raw)) {
            invalid("invalid task id")
        }
        return raw
    }

    private fun taskFile(taskId: String): File =
        File(taskDir, OpenDesignHashes.sha256Hex(taskId.toByteArray(Charsets.UTF_8)) + ".json")

    private fun saveTaskRecord(record: TaskRecord) {
        val map = Json.obj(
            "schema" to "rosebutton.opendesign.task.v1",
            "task_id" to record.taskId,
            "status" to record.status,
            "kind" to record.kind,
            "family" to record.family,
            "role" to record.role,
            "platform" to record.platform,
            "duration_seconds" to record.durationSeconds,
            "model" to record.model,
            "prompt" to record.prompt,
            "body" to record.body,
            "submitted_at" to record.submittedAt,
            "image_ids" to record.imageIds,
            "include" to record.include,
            "artifacts" to record.artifacts,
        )
        writeAtomic(taskFile(record.taskId), Json.stringify(map))
    }

    private fun loadTaskRecord(taskId: String): TaskRecord? {
        val file = taskFile(taskId)
        if (!file.isFile) return null
        return try {
            val map = OpenDesignJson.parseObject(file.readText(Charsets.UTF_8))
            if (OpenDesignParse.asString(map["task_id"]) != taskId) return null
            val body = OpenDesignParse.asMap(map["body"])?.let { LinkedHashMap(it) } ?: LinkedHashMap()
            val kind = OpenDesignKinds.normalize(OpenDesignParse.asString(map["kind"])) ?: OpenDesignKinds.IMAGE
            TaskRecord(
                taskId = taskId,
                status = OpenDesignParse.asString(map["status"]) ?: "",
                model = OpenDesignParse.asString(map["model"]) ?: "",
                prompt = OpenDesignParse.asString(map["prompt"]) ?: "",
                body = body,
                submittedAt = OpenDesignParse.asString(map["submitted_at"]) ?: "",
                imageIds = OpenDesignParse.stringList(map["image_ids"])
                    ?: OpenDesignParse.stringList(map["media_ids"])
                    ?: emptyList(),
                kind = kind,
                family = OpenDesignParse.asString(map["family"]) ?: OpenDesignKinds.family(kind),
                role = OpenDesignParse.asString(map["role"]),
                platform = OpenDesignParse.asString(map["platform"]),
                durationSeconds = OpenDesignParse.asDouble(map["duration_seconds"]),
                include = OpenDesignParse.stringList(map["include"]) ?: emptyList(),
                artifacts = OpenDesignParse.stringList(map["artifacts"]) ?: emptyList(),
            )
        } catch (_: Throwable) {
            null
        }
    }

    private fun updateTaskStatus(taskId: String, status: String) {
        val record = loadTaskRecord(taskId) ?: return
        if (record.status == status) return
        runCatching { saveTaskRecord(record.copy(status = status)) }
    }

    // ------------------------------------------------------------------ helpers: succeeded download/store

    private fun succeededTaskResponse(
        taskId: String,
        task: OpenDesignTask,
        client: OpenDesignClient,
        record: TaskRecord?,
        kindOverride: String? = null,
    ): LinkedHashMap<String, Any?> {
        val kind = record?.kind ?: kindOverride ?: OpenDesignKinds.IMAGE
        val effectiveRecord = record ?: TaskRecord(
            taskId = taskId,
            status = task.status,
            model = "",
            prompt = "",
            body = LinkedHashMap(),
            submittedAt = safeNowIso(),
            imageIds = emptyList(),
            kind = kind,
            family = OpenDesignKinds.family(kind),
        )
        if (record != null && record.status == "succeeded" && record.imageIds.isNotEmpty()) {
            val cached = record.imageIds.mapNotNull { generatedStore.find(it)?.let { stored -> generatedStore.assetMap(stored) } }
            if (cached.size == record.imageIds.size) {
                return Json.obj(
                    "ok" to true,
                    "task_id" to taskId,
                    "status" to "succeeded",
                    "kind" to kind,
                    "assets" to cached,
                )
            }
        }
        val saved = ArrayList<LinkedHashMap<String, Any?>>()
        val mediaIds = ArrayList<String>()
        val subtitles = ArrayList<String>()
        when (kind) {
            OpenDesignKinds.IMAGE -> {
                if (task.assets.isEmpty()) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "task succeeded without assets")
                for (asset in task.assets) {
                    val generationId = OpenDesignWire.safeGenerationId()
                    val stored = downloadSignedAndStore(taskId, asset, effectiveRecord, client, generationId, "image")
                    saved.add(generatedStore.assetMap(stored))
                    mediaIds.add(stored.id)
                }
            }
            OpenDesignKinds.VIDEO -> {
                val generationId = OpenDesignWire.safeGenerationId()
                val stored = downloadContentAndStore(kind, taskId, effectiveRecord, client, generationId, null)
                saved.add(generatedStore.assetMap(stored))
                mediaIds.add(stored.id)
            }
            OpenDesignKinds.AUDIO_SPEECH, OpenDesignKinds.AUDIO_MUSIC, OpenDesignKinds.AUDIO_SOUND_EFFECTS -> {
                if (task.assets.isEmpty()) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "task succeeded without assets")
                for (asset in task.assets) {
                    val generationId = OpenDesignWire.safeGenerationId()
                    val stored = downloadSignedAndStore(taskId, asset, effectiveRecord, client, generationId, "audio")
                    saved.add(generatedStore.assetMap(stored))
                    mediaIds.add(stored.id)
                }
            }
            OpenDesignKinds.AUDIO_GENERATIONS -> {
                if (task.assets.isEmpty()) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "task succeeded without assets")
                for (asset in task.assets) {
                    val generationId = OpenDesignWire.safeGenerationId()
                    val stored = if (asset.url.isNotEmpty()) {
                        downloadSignedAndStore(taskId, asset, effectiveRecord, client, generationId, "audio")
                    } else if (asset.assetId != null) {
                        downloadAssetContentAndStore(taskId, asset.assetId!!, effectiveRecord, client, generationId)
                    } else {
                        throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "invalid or unsupported audio asset")
                    }
                    saved.add(generatedStore.assetMap(stored))
                    mediaIds.add(stored.id)
                }
                val requested = record?.include ?: emptyList()
                for (file in requested) {
                    if (file !in subtitleFiles) continue
                    val text = try {
                        client.fetchSubtitle(taskId, file)
                    } catch (_: Throwable) {
                        null
                    } ?: continue
                    val dir = File(taskDir, "subtitles")
                    dir.mkdirs()
                    val target = File(dir, OpenDesignHashes.sha256Hex(taskId.toByteArray(Charsets.UTF_8)) + "-" + file)
                    runCatching { target.writeText(text, Charsets.UTF_8) }
                    subtitles.add(file)
                }
            }
            OpenDesignKinds.THREE_D, OpenDesignKinds.WORLD -> {
                val artifacts: List<String?> = if (task.artifacts.isNotEmpty()) task.artifacts else listOf<String?>(null)
                for (artifact in artifacts) {
                    val generationId = OpenDesignWire.safeGenerationId()
                    val stored = downloadContentAndStore(kind, taskId, effectiveRecord, client, generationId, artifact)
                    saved.add(generatedStore.assetMap(stored))
                    mediaIds.add(stored.id)
                }
            }
            else -> throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "task succeeded without assets")
        }
        val completed = TaskRecord(
            taskId = taskId,
            status = "succeeded",
            model = effectiveRecord.model,
            prompt = effectiveRecord.prompt,
            body = effectiveRecord.body,
            submittedAt = effectiveRecord.submittedAt,
            imageIds = mediaIds,
            kind = kind,
            family = effectiveRecord.family,
            role = effectiveRecord.role,
            platform = effectiveRecord.platform,
            durationSeconds = effectiveRecord.durationSeconds,
            include = effectiveRecord.include,
            artifacts = task.artifacts,
        )
        runCatching { saveTaskRecord(completed) }
        val out = Json.obj(
            "ok" to true,
            "task_id" to taskId,
            "status" to "succeeded",
            "kind" to kind,
            "assets" to saved,
        )
        if (subtitles.isNotEmpty()) out["subtitles"] = subtitles
        return out
    }

    private fun downloadSignedAndStore(
        taskId: String,
        asset: OpenDesignTaskAsset,
        record: TaskRecord?,
        client: OpenDesignClient,
        generationId: String,
        storeKind: String,
    ): GeneratedImageStore.StoredImage {
        if (asset.url.isEmpty()) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "missing asset URL")
        val dir = generatedStore.ensureGenerationDir(generationId)
        val pending = File(dir, ".pending.download")
        try {
            val limit = when (storeKind) {
                "image" -> OpenDesignTransport.MAX_IMAGE_BYTES
                "video" -> OpenDesignTransport.MAX_VIDEO_BYTES
                "audio" -> OpenDesignTransport.MAX_AUDIO_BYTES
                else -> OpenDesignTransport.MAX_ASSET_BYTES
            }
            val result = client.downloadAsset(asset.url, pending, limit, storeKind)
            return finishStoredMedia(taskId, record, generationId, dir, pending, result, storeKind)
        } catch (t: Throwable) {
            runCatching { Files.deleteIfExists(pending.toPath()) }
            runCatching { if (dir.isDirectory) dir.deleteRecursively() }
            throw t
        }
    }

    private fun downloadContentAndStore(
        kind: String,
        taskId: String,
        record: TaskRecord?,
        client: OpenDesignClient,
        generationId: String,
        artifact: String?,
    ): GeneratedImageStore.StoredImage {
        val storeKind = OpenDesignKinds.storeKind(kind)
        val dir = generatedStore.ensureGenerationDir(generationId)
        val pending = File(dir, ".pending.download")
        try {
            val result = client.downloadContent(kind, taskId, pending, artifact, OpenDesignKinds.maxBytes(kind))
            return finishStoredMedia(taskId, record, generationId, dir, pending, result, storeKind)
        } catch (t: Throwable) {
            runCatching { Files.deleteIfExists(pending.toPath()) }
            runCatching { if (dir.isDirectory) dir.deleteRecursively() }
            throw t
        }
    }

    private fun downloadAssetContentAndStore(
        taskId: String,
        assetId: String,
        record: TaskRecord?,
        client: OpenDesignClient,
        generationId: String,
    ): GeneratedImageStore.StoredImage {
        val dir = generatedStore.ensureGenerationDir(generationId)
        val pending = File(dir, ".pending.download")
        try {
            val result = client.downloadAssetContent(assetId, pending, OpenDesignTransport.MAX_AUDIO_BYTES)
            return finishStoredMedia(taskId, record, generationId, dir, pending, result, "audio")
        } catch (t: Throwable) {
            runCatching { Files.deleteIfExists(pending.toPath()) }
            runCatching { if (dir.isDirectory) dir.deleteRecursively() }
            throw t
        }
    }

    private fun finishStoredMedia(
        taskId: String,
        record: TaskRecord?,
        generationId: String,
        dir: File,
        pending: File,
        result: OpenDesignDownloadResult,
        storeKind: String,
    ): GeneratedImageStore.StoredImage {
        if (result.bytes <= 0L) assetInvalid(storeKind)
        if (!pending.isFile || pending.length() != result.bytes) assetInvalid(storeKind)
        val info = OpenDesignMedia.probeFile(pending, storeKind) ?: assetInvalid(storeKind)
        if (storeKind == "image" && (info.width == null || info.height == null)) assetInvalid(storeKind)
        val ext = GeneratedImageStore.extensionForMime(info.mime) ?: assetInvalid(storeKind)
        val actualSha = sha256File(pending)
        if (actualSha != result.sha256) assetInvalid(storeKind)
        val finalFile = File(dir, "$storeKind.$ext")
        if (finalFile.exists()) assetInvalid(storeKind)
        try {
            Files.move(pending.toPath(), finalFile.toPath())
        } catch (_: IOException) {
            throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "cannot store media")
        }
        val sidecarRecord = buildSidecarRecord(taskId, record, finalFile.name, result, info, storeKind)
        generatedStore.writeSidecar(finalFile, sidecarRecord)
        return generatedStore.find(generationId)
            ?: throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "could not verify stored media")
    }

    private fun buildSidecarRecord(
        taskId: String,
        record: TaskRecord?,
        outputName: String,
        result: OpenDesignDownloadResult,
        info: OpenDesignMedia.MediaInfo,
        storeKind: String,
    ): LinkedHashMap<String, Any?> {
        val modelRaw = record?.model ?: ""
        val model = if (OpenDesignSchema.isValidModelId(modelRaw)) modelRaw else "unknown-model"
        val promptRaw = record?.prompt ?: ""
        val prompt = when {
            promptRaw.isNotBlank() -> promptRaw
            storeKind == "image" -> "generated image"
            else -> ""
        }
        val body = record?.body ?: LinkedHashMap()
        val outputMap = OpenDesignParse.asMap(body["output"])
        val aspect = OpenDesignParse.asString(outputMap?.get("aspect_ratio"))
            ?: OpenDesignParse.asString(body["ratio"])
        val resolution = OpenDesignParse.asString(outputMap?.get("resolution"))
            ?: OpenDesignParse.asString(body["resolution"])
            ?: OpenDesignParse.asString(body["size"])
        val known = setOf(
            "model", "prompt", "output", "size", "quality", "output_format", "background", "seed",
            "negative_prompt", "images", "mask_asset_id", "markup_asset_id", "ratio", "duration",
            "resolution", "generate_audio", "omni_reference_task_type", "watermark", "voice",
            "parameters", "operation", "image_asset_ids", "videos", "audios",
        )
        val params = LinkedHashMap<String, Any?>()
        for ((key, value) in body) if (key !in known) params[key] = value
        val seed = (body["seed"] as? Number)?.let { number ->
            val d = number.toDouble()
            if (d.isFinite() && d == Math.rint(d) && d >= Long.MIN_VALUE && d <= Long.MAX_VALUE) d.toLong() else null
        }
        val startedAt = safeSidecarTimestamp(record?.submittedAt)
        val finishedAt = safeNowIso()
        val role = record?.role ?: defaultRole(record?.kind ?: OpenDesignKinds.IMAGE)
        val requestDuration = record?.durationSeconds ?: (body["duration"] as? Number)?.toDouble()
        val output = OpenDesignSidecarOutput(
            name = outputName,
            sha256 = result.sha256,
            bytes = result.bytes,
            width = info.width,
            height = info.height,
            durationSeconds = info.durationSeconds,
            postprocess = emptyList(),
        )
        val input = OpenDesignSidecarInput(
            model = model,
            prompt = prompt,
            output = output,
            role = role,
            platform = record?.platform,
            negativePrompt = body["negative_prompt"] as? String,
            seed = seed,
            references = emptyList(),
            aspectRatio = aspect,
            resolution = resolution,
            quality = body["quality"] as? String,
            outputFormat = body["output_format"] as? String,
            background = body["background"] as? String,
            parameters = if (params.isEmpty()) null else params,
            providerTaskId = taskId,
            startedAt = startedAt,
            finishedAt = finishedAt,
            kind = storeKind,
            durationSeconds = requestDuration,
        )
        return try {
            OpenDesignSidecar.build(input)
        } catch (_: OpenDesignException) {
            OpenDesignSidecar.build(
                OpenDesignSidecarInput(
                    model = model,
                    prompt = if (storeKind == "image") "generated image (provenance redacted)" else "",
                    output = output,
                    role = role,
                    platform = record?.platform,
                    references = emptyList(),
                    aspectRatio = aspect,
                    resolution = resolution,
                    providerTaskId = taskId,
                    startedAt = startedAt,
                    finishedAt = finishedAt,
                    kind = storeKind,
                    durationSeconds = requestDuration,
                ),
            )
        }
    }

    private fun defaultRole(kind: String): String = when (kind) {
        OpenDesignKinds.IMAGE -> "cover"
        OpenDesignKinds.VIDEO -> "clip"
        OpenDesignKinds.AUDIO_SPEECH, OpenDesignKinds.AUDIO_MUSIC, OpenDesignKinds.AUDIO_SOUND_EFFECTS,
        OpenDesignKinds.AUDIO_GENERATIONS -> "audio"
        OpenDesignKinds.THREE_D -> "3d"
        OpenDesignKinds.WORLD -> "world"
        else -> "cover"
    }

    private fun assetInvalid(storeKind: String = "image"): Nothing =
        throw OpenDesignException(
            OpenDesignCodes.ASSET_ERROR,
            if (storeKind == "image") "invalid or unsupported image asset" else "invalid or unsupported $storeKind asset",
        )

    private fun sha256File(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
            }
        }
        return OpenDesignHashes.hex(digest.digest())
    }

    private fun writeAtomic(target: File, text: String) {
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, ".${target.name}.${UUID.randomUUID()}.tmp")
        try {
            FileOutputStream(tmp).use { out ->
                out.write(text.toByteArray(Charsets.UTF_8))
                out.flush()
                out.fd.sync()
            }
            try {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            } catch (_: java.nio.file.AtomicMoveNotSupportedException) {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        } catch (_: IOException) {
            throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "could not write metadata")
        } finally {
            runCatching { Files.deleteIfExists(tmp.toPath()) }
        }
    }

    // ------------------------------------------------------------------ helpers: probes

    private fun noProbe(configured: Boolean): LinkedHashMap<String, Any?> =
        Json.obj("configured" to configured, "ok" to false, "latency_ms" to 0L, "error" to "E_OFFLINE")

    private fun probeBudgetExhausted(): LinkedHashMap<String, Any?> =
        Json.obj("configured" to true, "ok" to false, "latency_ms" to 0L, "error" to "E_TIMEOUT")

    private fun probeHttp(
        url: String,
        authenticate: Boolean,
        baseUrl: String,
        apiKey: String?,
        timeoutMs: Int,
        expectJson: Boolean,
        deadlineMs: Long,
    ): LinkedHashMap<String, Any?> {
        val started = System.nanoTime()
        fun latency(): Long = ((System.nanoTime() - started) / 1_000_000L).coerceAtLeast(0L)
        return try {
            val transport = transportFactory(baseUrl, apiKey)
            val request = OpenDesignHttpRequest(
                method = "GET",
                url = url,
                headers = mapOf("Accept" to "application/json"),
                authenticate = authenticate,
                connectTimeoutMs = timeoutMs,
                readTimeoutMs = timeoutMs,
                maxDurationMs = maxOf(1L, deadlineMs - probeClockMs()),
                maxResponseBytes = PROBE_MAX_BYTES,
            )
            val response = transport.execute(request)
            val elapsed = latency()
            if (probeClockMs() > deadlineMs) {
                return Json.obj("configured" to true, "ok" to false, "latency_ms" to elapsed, "error" to "E_TIMEOUT")
            }
            if (response.status in 200..299) {
                if (expectJson) {
                    val body = try {
                        OpenDesignJson.parseObject(response.bodyText())
                    } catch (_: Throwable) {
                        null
                    }
                    if (body == null || body["ok"] == false) {
                        Json.obj("configured" to true, "ok" to false, "status" to response.status, "latency_ms" to elapsed, "error" to "E_HEALTH")
                    } else {
                        Json.obj("configured" to true, "ok" to true, "status" to response.status, "latency_ms" to elapsed)
                    }
                } else {
                    Json.obj("configured" to true, "ok" to true, "status" to response.status, "latency_ms" to elapsed)
                }
            } else {
                val error = when (response.status) {
                    401, 403 -> "E_AUTH"
                    402 -> "E_QUOTA"
                    429 -> "E_RATE_LIMITED"
                    else -> "E_HTTP"
                }
                Json.obj("configured" to true, "ok" to false, "status" to response.status, "latency_ms" to elapsed, "error" to error)
            }
        } catch (e: OpenDesignException) {
            val code = when (e.code) {
                OpenDesignCodes.TIMEOUT -> "E_TIMEOUT"
                else -> OpenDesignCodes.jsCode(e.code)
            }
            Json.obj("configured" to true, "ok" to false, "latency_ms" to latency(), "error" to code)
        } catch (_: Throwable) {
            Json.obj("configured" to true, "ok" to false, "latency_ms" to latency(), "error" to "E_NETWORK")
        }
    }

    private fun sanitizeServiceEntry(raw: Map<String, Any?>): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["configured"] = raw["configured"] == true
        out["ok"] = raw["ok"] == true
        val status = raw["status"]
        if (status is Number || status is String) out["status"] = status
        val latency = raw["latency_ms"]
        if (latency is Number && latency.toDouble().isFinite() && latency.toDouble() >= 0.0) {
            out["latency_ms"] = latency.toLong().coerceAtLeast(0L)
        }
        val error = raw["error"]
        if (error is String) out["error"] = error
        return out
    }

    // ------------------------------------------------------------------ helpers: results / errors

    private fun errorResult(code: String, message: String): LinkedHashMap<String, Any?> =
        Json.obj("ok" to false, "code" to code, "message" to message)

    private fun sanitizeCallbackResult(result: Map<String, Any?>): LinkedHashMap<String, Any?> {
        if (result["ok"] == true) {
            val out = LinkedHashMap<String, Any?>()
            out["ok"] = true
            for (key in listOf("uri", "sidecar_uri", "shared")) {
                val value = result[key]
                if (value is String || value is Boolean) out[key] = value
            }
            return out
        }
        val code = result["code"] as? String ?: "E_INTERNAL"
        val message = result["message"] as? String ?: "operation failed"
        return errorResult(
            if (Regex("^E_[A-Z0-9_]{1,32}$").matches(code)) code else "E_INTERNAL",
            message.take(160),
        )
    }

    private fun safeMessage(e: OpenDesignException): String {
        val message = e.message ?: "request failed"
        val key = try {
            settingsStore.load().openDesignApiKey
        } catch (_: Throwable) {
            ""
        }
        return if (key.isNotEmpty() && message.contains(key)) "request failed" else message
    }

    private fun failFrom(e: OpenDesignException): LinkedHashMap<String, Any?> =
        errorResult(OpenDesignCodes.jsCode(e.code), safeMessage(e))

    private fun runJson(block: () -> LinkedHashMap<String, Any?>): String = try {
        Json.stringify(block())
    } catch (e: OpenDesignException) {
        Json.stringify(failFrom(e))
    } catch (e: CodedFailure) {
        Json.stringify(errorResult(e.code, e.message ?: "request failed"))
    } catch (_: Throwable) {
        Json.stringify(errorResult("E_INTERNAL", "internal error"))
    }

    private fun durationAsDouble(value: Any?): Double? {
        val d = when (value) {
            is Number -> value.toDouble()
            else -> null
        }
        if (d == null || !d.isFinite() || d <= 0.0) return null
        return d
    }

    private fun safeNowIso(): String = try {
        OpenDesignSidecar.utcTimestamp(nowIso())
    } catch (_: Throwable) {
        runCatching { OpenDesignSidecar.utcNow() }.getOrDefault("1970-01-01T00:00:00Z")
    }

    private fun safeSidecarTimestamp(raw: String?): String {
        if (raw != null) {
            try {
                return OpenDesignSidecar.utcTimestamp(raw)
            } catch (_: Throwable) {
            }
        }
        return safeNowIso()
    }

    companion object {
        private const val PROBE_MAX_BYTES = 4L * 1024 * 1024
        private val subtitleFiles = setOf(
            "subtitles.srt", "subtitles.jsonl", "subtitles_source.srt", "subtitles_source.jsonl",
        )
        const val PROBE_TOTAL_BUDGET_MS = 20_000L

        fun classpathBundledCatalog(): String? = try {
            OpenDesignService::class.java.classLoader?.getResourceAsStream("opendesign/models.json")
                ?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
        } catch (_: Throwable) {
            null
        }

        fun inMemory(loopbackProbe: () -> LinkedHashMap<String, Any?>): OpenDesignService = OpenDesignService(
            settingsStore = SettingsStore(InMemorySettingsBackend()),
            bundledCatalogLoader = { classpathBundledCatalog() },
            generatedRoot = File("build/rosebutton-generated"),
            taskDir = File("build/rosebutton-opendesign-tasks"),
            transportFactory = { base, key -> HttpUrlConnectionTransport(base, key) },
            networkEnabled = false,
            loopbackProbe = loopbackProbe,
        )
    }
}
