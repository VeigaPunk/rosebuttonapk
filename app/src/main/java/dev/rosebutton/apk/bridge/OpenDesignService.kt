package dev.rosebutton.apk.bridge

import java.io.ByteArrayOutputStream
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
    )

    // ------------------------------------------------------------------ settings

    fun settingsJson(): String = runJson { settingsStore.response() }

    internal fun settingsValues(): SettingsValues = settingsStore.load()

    fun saveSettingsJson(json: String?): String = runJson {
        val result = settingsStore.save(json)
        if (result["ok"] == false && result["code"] == "E_STORAGE") {
            errorResult("E_SECRET_STORE", "could not persist settings")
        } else {
            result
        }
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
            "route" to prepared.fullRoute,
            "body" to prepared.body,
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
        val transport = transportFactory(values.openDesignBaseUrl, key)
        val client = OpenDesignClient(
            transport = transport,
            baseUrl = values.openDesignBaseUrl,
            apiKey = key,
            sleeper = pollSleeper,
            now = { safeNowIso() },
        )
        val result = client.submit(prepared)
        val record = TaskRecord(
            taskId = result.taskId,
            status = result.status,
            model = prepared.model,
            prompt = request.prompt,
            body = prepared.body,
            submittedAt = result.submittedAt,
            imageIds = emptyList(),
        )
        runCatching { saveTaskRecord(record) }
        Json.obj(
            "ok" to true,
            "task_id" to result.taskId,
            "status" to result.status,
            "submitted_at" to result.submittedAt,
        )
    }

    fun openDesignTaskStatusJson(taskId: String?): String = runJson {
        val id = safeTaskId(taskId)
        val values = settingsStore.load()
        val key = values.openDesignApiKey
        if (key.isEmpty()) {
            throw OpenDesignException(OpenDesignCodes.NO_CREDENTIAL, "API key is not configured")
        }
        if (!networkEnabled) {
            throw OpenDesignException(OpenDesignCodes.NETWORK_ERROR, "network unavailable")
        }
        val transport = transportFactory(values.openDesignBaseUrl, key)
        val client = OpenDesignClient(
            transport = transport,
            baseUrl = values.openDesignBaseUrl,
            apiKey = key,
            sleeper = pollSleeper,
            now = { safeNowIso() },
        )
        val task = client.pollTask(id)
        val status = task.status
        when (status) {
            "queued", "running" -> {
                updateTaskStatus(id, status)
                Json.obj(
                    "ok" to true,
                    "task_id" to (task.taskId ?: id),
                    "status" to status,
                    "assets" to emptyList<Any?>(),
                )
            }
            "succeeded" -> succeededTaskResponse(id, task, client)
            else -> {
                updateTaskStatus(id, "failed")
                val terminal = OpenDesignWire.terminalError(task)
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
        val images = generatedStore.list().map { generatedStore.metaMap(it) }
        Json.obj("ok" to true, "images" to images)
    }

    fun openDesignImageMetaJson(id: String?): String = runJson {
        if (id == null || !GeneratedImageRoute.isValidId(id)) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "invalid image id")
        }
        val stored = generatedStore.find(id)
            ?: throw CodedFailure("E_NOT_FOUND", "generated image not found")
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
            ?: throw CodedFailure("E_NOT_FOUND", "generated image not found")
        val ops = exportOps ?: throw CodedFailure("E_UNAVAILABLE", "export is unavailable")
        val result = if (act == "save") {
            ops.save(id, stored.file, stored.sidecarFile, stored.mime)
        } else {
            ops.share(id, stored.file, stored.sidecarFile, stored.mime)
        }
        sanitizeCallbackResult(result)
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
            "model" to record.model,
            "prompt" to record.prompt,
            "body" to record.body,
            "submitted_at" to record.submittedAt,
            "image_ids" to record.imageIds,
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
            TaskRecord(
                taskId = taskId,
                status = OpenDesignParse.asString(map["status"]) ?: "",
                model = OpenDesignParse.asString(map["model"]) ?: "",
                prompt = OpenDesignParse.asString(map["prompt"]) ?: "",
                body = body,
                submittedAt = OpenDesignParse.asString(map["submitted_at"]) ?: "",
                imageIds = OpenDesignParse.stringList(map["image_ids"]) ?: emptyList(),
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

    private fun succeededTaskResponse(taskId: String, task: OpenDesignTask, client: OpenDesignClient): LinkedHashMap<String, Any?> {
        val record = loadTaskRecord(taskId)
        if (record != null && record.status == "succeeded" && record.imageIds.isNotEmpty()) {
            val cached = record.imageIds.mapNotNull { generatedStore.find(it)?.let { generatedStore.assetMap(it) } }
            if (cached.size == record.imageIds.size) {
                return Json.obj(
                    "ok" to true,
                    "task_id" to taskId,
                    "status" to "succeeded",
                    "assets" to cached,
                )
            }
        }
        if (task.assets.isEmpty()) {
            throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "task succeeded without assets")
        }
        val saved = ArrayList<LinkedHashMap<String, Any?>>()
        val imageIds = ArrayList<String>()
        for (asset in task.assets) {
            val generationId = OpenDesignWire.safeGenerationId()
            val stored = downloadAndStore(taskId, asset, record, client, generationId)
            saved.add(generatedStore.assetMap(stored))
            imageIds.add(stored.id)
        }
        val completed = TaskRecord(
            taskId = taskId,
            status = "succeeded",
            model = record?.model ?: "",
            prompt = record?.prompt ?: "",
            body = record?.body ?: LinkedHashMap(),
            submittedAt = record?.submittedAt ?: safeNowIso(),
            imageIds = imageIds,
        )
        runCatching { saveTaskRecord(completed) }
        return Json.obj(
            "ok" to true,
            "task_id" to taskId,
            "status" to "succeeded",
            "assets" to saved,
        )
    }

    private fun downloadAndStore(
        taskId: String,
        asset: OpenDesignTaskAsset,
        record: TaskRecord?,
        client: OpenDesignClient,
        generationId: String,
    ): GeneratedImageStore.StoredImage {
        val dir = generatedStore.ensureGenerationDir(generationId)
        val pending = File(dir, ".pending.download")
        try {
            val result = client.downloadAsset(asset.url, pending)
            if (result.bytes <= 0L) assetInvalid()
            if (!pending.isFile || pending.length() != result.bytes) assetInvalid()
            val prefix = readPrefix(pending, OpenDesignImages.PREFIX_BYTES) ?: assetInvalid()
            val mime = OpenDesignImages.sniffMime(prefix) ?: assetInvalid()
            val ext = GeneratedImageStore.extensionForMime(mime) ?: assetInvalid()
            val dims = OpenDesignImages.dimensions(mime, prefix) ?: assetInvalid()
            if (dims.width <= 0 || dims.height <= 0) assetInvalid()
            val actualSha = sha256File(pending)
            if (actualSha != result.sha256) assetInvalid()
            val finalFile = File(dir, "image.$ext")
            if (finalFile.exists()) assetInvalid()
            try {
                Files.move(pending.toPath(), finalFile.toPath())
            } catch (_: IOException) {
                throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "cannot store image")
            }
            val sidecarRecord = buildSidecarRecord(taskId, record, finalFile.name, result, dims)
            generatedStore.writeSidecar(finalFile, sidecarRecord)
            return generatedStore.find(generationId)
                ?: throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "could not verify stored image")
        } catch (t: Throwable) {
            runCatching { Files.deleteIfExists(pending.toPath()) }
            runCatching { if (dir.isDirectory) dir.deleteRecursively() }
            throw t
        }
    }

    private fun buildSidecarRecord(
        taskId: String,
        record: TaskRecord?,
        outputName: String,
        result: OpenDesignDownloadResult,
        dims: OpenDesignImages.ImageDimensions,
    ): LinkedHashMap<String, Any?> {
        val modelRaw = record?.model ?: ""
        val model = if (OpenDesignSchema.isValidModelId(modelRaw)) modelRaw else "unknown-model"
        val promptRaw = record?.prompt ?: ""
        val prompt = if (promptRaw.isBlank()) "generated image" else promptRaw
        val body = record?.body ?: LinkedHashMap()
        val outputMap = OpenDesignParse.asMap(body["output"])
        val aspect = OpenDesignParse.asString(outputMap?.get("aspect_ratio"))
        val resolution = OpenDesignParse.asString(outputMap?.get("resolution"))
            ?: OpenDesignParse.asString(body["size"])
        val known = setOf(
            "model", "prompt", "output", "size", "quality", "output_format", "background", "seed",
            "negative_prompt", "images", "mask_asset_id", "markup_asset_id",
        )
        val params = LinkedHashMap<String, Any?>()
        for ((key, value) in body) if (key !in known) params[key] = value
        val seed = (body["seed"] as? Number)?.let { number ->
            val d = number.toDouble()
            if (d.isFinite() && d == Math.rint(d) && d >= Long.MIN_VALUE && d <= Long.MAX_VALUE) d.toLong() else null
        }
        val startedAt = safeSidecarTimestamp(record?.submittedAt)
        val finishedAt = safeNowIso()
        val output = OpenDesignSidecarOutput(
            name = outputName,
            sha256 = result.sha256,
            bytes = result.bytes,
            width = dims.width,
            height = dims.height,
        )
        val input = OpenDesignSidecarInput(
            model = model,
            prompt = prompt,
            output = output,
            role = "cover",
            platform = null,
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
        )
        return try {
            OpenDesignSidecar.build(input)
        } catch (_: OpenDesignException) {
            OpenDesignSidecar.build(
                OpenDesignSidecarInput(
                    model = model,
                    prompt = "generated image (provenance redacted)",
                    output = output,
                    role = "cover",
                    platform = null,
                    references = emptyList(),
                    aspectRatio = aspect,
                    resolution = resolution,
                    providerTaskId = taskId,
                    startedAt = startedAt,
                    finishedAt = finishedAt,
                ),
            )
        }
    }

    private fun assetInvalid(): Nothing =
        throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "invalid or unsupported image asset")

    private fun readPrefix(file: File, maxBytes: Int): ByteArray? = try {
        FileInputStream(file).use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(64 * 1024)
            var remaining = maxBytes
            while (remaining > 0) {
                val n = input.read(buf, 0, minOf(buf.size, remaining))
                if (n <= 0) break
                out.write(buf, 0, n)
                remaining -= n
            }
            out.toByteArray()
        }
    } catch (_: IOException) {
        null
    }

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
