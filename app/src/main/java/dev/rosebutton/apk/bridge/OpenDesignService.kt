package dev.rosebutton.apk.bridge

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.URI
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.security.MessageDigest
import java.util.Base64
import java.util.Locale
import java.util.UUID
import dev.rosebutton.apk.media.ImageNormalize
import dev.rosebutton.apk.media.MediaPolicy
import dev.rosebutton.apk.media.MediaVerify
import dev.rosebutton.apk.media.VideoCompose

/** Android/UI callbacks for exporting generated images and opening allowlisted external links. */
interface ImageExportOps {
    fun save(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?>
    fun share(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?>
}

interface ExternalOpenOps {
    fun open(url: String): LinkedHashMap<String, Any?>
}

/**
 * Device media operations used by the shell verify/normalize methods. Production defaults
 * delegate to the S3 framework implementations; JVM tests inject deterministic doubles.
 */
interface MediaComposeOps {
    fun normalizeImage(
        input: File,
        output: File,
        targetWidth: Int,
        targetHeight: Int,
        fit: String,
        allowUpscale: Boolean,
        focalX: Double,
        focalY: Double,
        targetFormats: List<String>,
        maxBytes: Long?,
        requestedFormat: String?,
    ): LinkedHashMap<String, Any?>

    fun probeMedia(file: File, kind: String): LinkedHashMap<String, Any?>

    fun extractFrame(
        video: File,
        atMs: Long,
        out: File,
        width: Int,
        height: Int,
        fit: String,
        maxBytes: Long?,
    ): LinkedHashMap<String, Any?>

    fun remux(input: File, out: File): LinkedHashMap<String, Any?>

    fun muxAudio(videoIn: File, audioIn: File, out: File): LinkedHashMap<String, Any?>
}

object DefaultMediaComposeOps : MediaComposeOps {
    override fun normalizeImage(
        input: File,
        output: File,
        targetWidth: Int,
        targetHeight: Int,
        fit: String,
        allowUpscale: Boolean,
        focalX: Double,
        focalY: Double,
        targetFormats: List<String>,
        maxBytes: Long?,
        requestedFormat: String?,
    ): LinkedHashMap<String, Any?> = ImageNormalize.normalize(
        input, output, targetWidth, targetHeight, fit, allowUpscale, focalX, focalY,
        targetFormats, maxBytes, requestedFormat,
    )

    override fun probeMedia(file: File, kind: String): LinkedHashMap<String, Any?> {
        if (kind == "image") {
            val info = OpenDesignMedia.probeFile(file, "image")
                ?: return LinkedHashMap(Json.obj("ok" to false, "code" to "E_PROBE", "message" to "image probe failed"))
            val format = when (info.mime) {
                "image/png" -> "png"
                "image/jpeg" -> "jpg"
                "image/webp" -> "webp"
                else -> file.extension.lowercase(Locale.ROOT)
            }
            return LinkedHashMap(
                Json.obj(
                    "ok" to true,
                    "file" to file.name,
                    "format" to format,
                    "width" to info.width,
                    "height" to info.height,
                    "bytes" to file.length(),
                ),
            )
        }
        if (kind == "asset") {
            val info = OpenDesignMedia.probeFile(file, "asset")
                ?: return LinkedHashMap(Json.obj("ok" to false, "code" to "E_PROBE", "message" to "asset probe failed"))
            return LinkedHashMap(
                Json.obj(
                    "ok" to true,
                    "file" to file.name,
                    "container" to VideoCompose.containerFromMimeAndName(info.mime, file.name),
                    "bytes" to file.length(),
                    "size" to file.length(),
                    "has_video" to false,
                    "has_audio" to false,
                ),
            )
        }
        val framework = try {
            VideoCompose.probe(file)
        } catch (_: Throwable) {
            null
        }
        if (framework != null && framework["ok"] == true) {
            framework["bytes"] = file.length()
            framework["size"] = file.length()
            return framework
        }
        val info = OpenDesignMedia.probeFile(file, kind)
            ?: return framework ?: LinkedHashMap(
                Json.obj("ok" to false, "code" to "E_PROBE", "message" to "media probe failed"),
            )
        val probe = LinkedHashMap<String, Any?>()
        probe["ok"] = true
        probe["file"] = file.name
        probe["container"] = VideoCompose.containerFromMimeAndName(info.mime, file.name)
        probe["duration"] = info.durationSeconds
        probe["bytes"] = file.length()
        probe["size"] = file.length()
        if (kind == "video") {
            probe["has_video"] = true
            probe["has_audio"] = false
            probe["width"] = info.width
            probe["height"] = info.height
            probe["video"] = LinkedHashMap<String, Any?>().apply {
                put("present", true)
                put("codec", null)
                put("width", info.width)
                put("height", info.height)
            }
        } else {
            probe["has_video"] = false
            probe["has_audio"] = true
            probe["audio"] = LinkedHashMap<String, Any?>().apply {
                put("present", true)
                put("codec", null)
            }
        }
        return probe
    }

    override fun extractFrame(
        video: File,
        atMs: Long,
        out: File,
        width: Int,
        height: Int,
        fit: String,
        maxBytes: Long?,
    ): LinkedHashMap<String, Any?> = VideoCompose.extractFrame(video, atMs, out, width, height, fit, maxBytes)

    override fun remux(input: File, out: File): LinkedHashMap<String, Any?> = VideoCompose.remux(input, out)

    override fun muxAudio(videoIn: File, audioIn: File, out: File): LinkedHashMap<String, Any?> =
        VideoCompose.muxAudio(videoIn, audioIn, out)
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
    private val directionCatalogLoader: () -> String? = { null },
    private val mediaOps: MediaComposeOps = DefaultMediaComposeOps,
    private val stagedReferencesRoot: File? = null,
    private val motionProbe: () -> LinkedHashMap<String, Any?> = {
        Json.obj("configured" to true, "ok" to false, "latency_ms" to 0L, "available" to false, "error" to "E_NO_DEVICE")
    },
) {
    private val generatedStore = GeneratedImageStore(generatedRoot)
    private val budget = GenerationBudget(File(taskDir, "budget-ledger.json"))
    private val stagedReferencesDir: File =
        stagedReferencesRoot ?: File(generatedRoot.parentFile ?: generatedRoot, "staged-references")

    @Volatile
    private var bundledCache: OpenDesignCatalog? = null

    @Volatile
    private var directionCatalogCache: DirectionCatalog? = null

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
        /** Captured at submit time: "loopback" for local mocks, "amr" for the live service. */
        val provenance: String? = null,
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
        } else if (result["ok"] == false) {
            result
        } else {
            if (budgetValue != null) budget.setBudgetUsd(budgetValue)
            val response = settingsResponse()
            if (result.containsKey("secretCleared")) response["secretCleared"] = result["secretCleared"]
            response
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

    // ------------------------------------------------------------------ staged references

    fun openDesignStageReferenceJson(base64: String?, name: String?, mime: String?): String = runJson {
        val normalizedMime = normalizeStagedMime(mime)
            ?: throw CodedFailure("E_UNSUPPORTED", "mime must be image/png, image/jpeg or image/webp")
        if (base64 == null || base64.isBlank()) throw CodedFailure("E_ARGUMENT", "base64 is required")
        validateStagedName(name, normalizedMime)
        val encoded = base64.trim()
        if (encoded.length.toLong() > STAGE_MAX_BASE64_CHARS) {
            throw CodedFailure("E_TOO_LARGE", "reference exceeds 15 MiB")
        }
        val bytes = try {
            Base64.getDecoder().decode(encoded)
        } catch (_: IllegalArgumentException) {
            throw CodedFailure("E_ARGUMENT", "invalid base64")
        }
        if (bytes.size.toLong() > STAGE_MAX_BYTES) throw CodedFailure("E_TOO_LARGE", "reference exceeds 15 MiB")
        if (OpenDesignImages.sniffMime(bytes) != normalizedMime) {
            throw CodedFailure("E_UNSUPPORTED", "reference content does not match declared mime")
        }
        val ext = when (normalizedMime) {
            "image/png" -> "png"
            "image/jpeg" -> "jpg"
            else -> "webp"
        }
        try {
            if (!stagedReferencesDir.isDirectory && !stagedReferencesDir.mkdirs() && !stagedReferencesDir.isDirectory) {
                throw CodedFailure("E_ARGUMENT", "could not stage reference")
            }
        } catch (_: SecurityException) {
            throw CodedFailure("E_ARGUMENT", "could not stage reference")
        }
        var stored: File? = null
        var id: String? = null
        for (attempt in 0 until 8) {
            val candidateId = "ref_" + UUID.randomUUID().toString().replace("-", "")
            val candidate = File(stagedReferencesDir, "$candidateId.$ext")
            try {
                Files.write(candidate.toPath(), bytes, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)
                stored = candidate
                id = candidateId
                break
            } catch (_: FileAlreadyExistsException) {
                continue
            } catch (_: IOException) {
                throw CodedFailure("E_ARGUMENT", "could not stage reference")
            }
        }
        val file = stored ?: throw CodedFailure("E_ARGUMENT", "could not stage reference")
        Json.obj(
            "ok" to true,
            "id" to id!!,
            "path" to file.absolutePath,
            "bytes" to bytes.size.toLong(),
            "mime" to normalizedMime,
            "sha256" to OpenDesignHashes.sha256Hex(bytes),
        )
    }

    private fun normalizeStagedMime(raw: String?): String? {
        val cleaned = raw?.trim()?.lowercase(Locale.ROOT) ?: return null
        return when (cleaned) {
            "image/png" -> "image/png"
            "image/jpeg" -> "image/jpeg"
            "image/webp" -> "image/webp"
            else -> null
        }
    }

    private fun validateStagedName(name: String?, mime: String) {
        if (name == null) return
        if (name.isBlank() || name.length > STAGE_MAX_NAME) throw CodedFailure("E_ARGUMENT", "invalid name")
        if (name.any { it.isISOControl() }) throw CodedFailure("E_ARGUMENT", "invalid name")
        // The stored path uses a generated id and the extension derived from the validated mime;
        // the client basename is validated for traversal/control characters and extension agreement,
        // but is never trusted as a path.
        if (name == "." || name == ".." || name.contains("..") || name.contains('/') || name.contains('\\')) {
            throw CodedFailure("E_ARGUMENT", "invalid name")
        }
        val dot = name.lastIndexOf('.')
        if (dot >= 0) {
            val ext = name.substring(dot + 1).lowercase(Locale.ROOT)
            val matches = ext == when (mime) {
                "image/png" -> "png"
                "image/jpeg" -> "jpg"
                else -> "webp"
            } || (mime == "image/jpeg" && ext == "jpeg")
            if (!matches) throw CodedFailure("E_ARGUMENT", "name extension does not match mime")
        }
    }

    // ------------------------------------------------------------------ catalog / dry-run / submit / task

    fun openDesignCatalogJson(refresh: Boolean): String = runJson {
        val bundled = bundledCatalog()
        val configured = configuredModel()
        if (!refresh) {
            bundled.responseMap(defaultModelOverride = defaultModelOverride(bundled, configured))
        } else if (!networkEnabled) {
            bundled.responseMap(
                offline = true,
                warning = "catalog refresh unavailable offline",
                defaultModelOverride = defaultModelOverride(bundled, configured),
            )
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
                // Browsing catalog only: it is anonymous and never becomes validation authority.
                live.responseMap(defaultModelOverride = defaultModelOverride(live, configured))
            } catch (e: OpenDesignException) {
                bundled.responseMap(
                    offline = true,
                    warning = "catalog refresh failed: ${OpenDesignCodes.jsCode(e.code)}",
                    defaultModelOverride = defaultModelOverride(bundled, configured),
                )
            } catch (_: Throwable) {
                bundled.responseMap(
                    offline = true,
                    warning = "catalog refresh failed: E_NETWORK",
                    defaultModelOverride = defaultModelOverride(bundled, configured),
                )
            }
        }
    }

    fun openDesignDryRunJson(requestJson: String?): String = runJson {
        val catalog = catalogForRequest()
        val settings = settingsStore.load()
        val request = parseServiceRequest(requestJson, requireConfirm = false, catalog = catalog, settings = settings)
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
        val values = settingsStore.load()
        val key = values.openDesignApiKey
        val initialCatalog = catalogForRequest()
        val initialRequest = parseServiceRequest(
            requestJson,
            requireConfirm = true,
            catalog = initialCatalog,
            settings = values,
        )
        if (key.isEmpty()) {
            throw OpenDesignException(OpenDesignCodes.NO_CREDENTIAL, "API key is not configured")
        }
        if (!networkEnabled) {
            throw OpenDesignException(OpenDesignCodes.NETWORK_ERROR, "network unavailable")
        }
        budget.assertNoOutcomeUnknown()
        // Best-effort early estimate keeps budget refusals request-free; a live-only model or
        // option must not be rejected against the bundled snapshot before the entitled catalog
        // is consulted. The keyed entitled catalog is the sole validation authority for submit.
        val initialModel = initialCatalog.findModel(initialRequest.model, initialRequest.kind)
        if (initialModel != null && initialModel.isSubmittable()) {
            val early = try {
                OpenDesignWire.build(initialCatalog, initialRequest)
            } catch (_: OpenDesignException) {
                null
            }
            if (early != null) budget.checkSubmit(early.kind, early.estimatedUsd)
        }
        val transport = transportFactory(values.openDesignBaseUrl, key)
        val client = OpenDesignClient(
            transport = transport,
            baseUrl = values.openDesignBaseUrl,
            apiKey = key,
            sleeper = pollSleeper,
            now = { safeNowIso() },
        )
        // Fail closed: an entitled catalog is required for paid submission; never fall back to a
        // stale bundled snapshot or an anonymous public catalog when the keyed fetch fails.
        val catalog = client.fetchEntitledCatalog()
        val request = parseServiceRequest(
            requestJson,
            requireConfirm = true,
            catalog = catalog,
            settings = values,
        )
        catalog.requireSubmittableModel(request.model, request.kind)
        val prepared = OpenDesignWire.build(catalog, request)
        budget.assertNoOutcomeUnknown()
        budget.checkSubmit(prepared.kind, prepared.estimatedUsd)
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
            provenance = provenanceToken(values.openDesignBaseUrl),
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
            "succeeded" -> synchronized(lockOf(id)) {
                // A look that waited here sees what the one before it stored.
                succeededTaskResponse(id, task, client, loadTaskRecord(id) ?: record, effectiveKind)
            }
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
        Json.obj(
            "ok" to true,
            "media" to whitelistMediaMeta(generatedStore.metaMap(stored)),
            "sidecar" to whitelistSidecarMeta(stored.sidecar),
        )
    }

    private fun whitelistMediaMeta(raw: Map<String, Any?>): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for (key in MEDIA_META_KEYS) {
            if (!raw.containsKey(key)) continue
            val value = raw[key]
            when (value) {
                null -> out[key] = null
                is String -> if (value.length <= 512 && !UNSAFE_PROVENANCE.containsMatchIn(value)) out[key] = value
                is Number -> if (value.toDouble().isFinite()) out[key] = value
                is Boolean -> out[key] = value
            }
        }
        return out
    }

    private fun whitelistSidecarMeta(raw: Map<String, Any?>): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for (key in SIDECAR_META_KEYS) {
            if (!raw.containsKey(key)) continue
            val value = raw[key]
            when (key) {
                "schema_version" -> OpenDesignParse.asInt(value)?.let { out[key] = it }
                "synthetic" -> if (value is Boolean) out[key] = value
                "output" -> {
                    val output = OpenDesignParse.asMap(value) ?: continue
                    out[key] = whitelistSidecarOutput(output)
                }
                "opdomp" -> {
                    val opdomp = OpenDesignParse.asMap(value) ?: continue
                    out[key] = sanitizeSidecarOpdomp(opdomp)
                }
                else -> when (value) {
                    null -> if (key in SIDECAR_NULLABLE_KEYS) out[key] = null
                    is String -> if (value.length <= 256 && !UNSAFE_PROVENANCE.containsMatchIn(value)) out[key] = value
                }
            }
        }
        return out
    }

    private fun whitelistSidecarOutput(raw: Map<String, Any?>): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for (key in SIDECAR_OUTPUT_KEYS) {
            if (!raw.containsKey(key)) continue
            val value = raw[key]
            when (key) {
                "name" -> if (value is String && SAFE_OUTPUT_NAME.matches(value)) out[key] = value
                "sha256" -> if (value is String && SHA256_HEX.matches(value)) out[key] = value
                "postprocess" -> {
                    val list = value as? List<*> ?: continue
                    if (list.size > 16) continue
                    val items = ArrayList<String>(list.size)
                    var valid = true
                    for (item in list) {
                        val text = item as? String
                        if (text == null || !SAFE_POSTPROCESS.matches(text)) {
                            valid = false
                            break
                        }
                        items.add(text)
                    }
                    if (valid) out[key] = items
                }
                else -> when (value) {
                    null -> out[key] = null
                    is Number -> if (value.toDouble().isFinite()) out[key] = value
                }
            }
        }
        return out
    }

    private fun sanitizeSidecarOpdomp(value: Map<*, *>): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for ((rawKey, rawValue) in value) {
            val key = rawKey as? String ?: continue
            if (key !in OPDOMP_META_KEYS) continue
            if (rawValue is String && SAFE_PROVENANCE_TOKEN.matches(rawValue)) out[key] = rawValue
        }
        return out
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

    // ------------------------------------------------------------------ media verify / normalize

    @Synchronized
    fun openDesignMediaVerifyJson(id: String?, platform: String?): String = runJson {
        if (id == null || !GeneratedMediaRoute.isValidId(id)) invalid("invalid media id")
        val platformId = platform?.trim()?.lowercase(Locale.ROOT)
        if (platformId.isNullOrEmpty()) invalid("platform is required")
        val stored = generatedStore.find(id) ?: throw CodedFailure("E_NOT_FOUND", "generated media not found")
        val catalog = directionCatalogMap()
        val role = mediaRole(stored)
            ?: throw CodedFailure("E_ARGUMENT", "no portable verify role for ${stored.kind}")
        val probe = probeMediaFor(stored)
        MediaVerify.verify(probe, catalog, platformId, role)
    }

    @Synchronized
    fun openDesignNormalizeMediaJson(
        id: String?,
        platform: String?,
        role: String?,
        optionsJson: String?,
    ): String = runJson {
        if (id == null || !GeneratedMediaRoute.isValidId(id)) invalid("invalid media id")
        val platformId = platform?.trim()?.lowercase(Locale.ROOT)
        if (platformId.isNullOrEmpty()) invalid("platform is required")
        val roleId = role?.trim()?.lowercase(Locale.ROOT)
        if (roleId.isNullOrEmpty()) invalid("role is required")
        if (roleId !in MediaPolicy.ROLES) invalid("unknown role")
        val options = parseNormalizeOptions(optionsJson)
        val stored = generatedStore.find(id) ?: throw CodedFailure("E_NOT_FOUND", "generated media not found")
        val catalog = directionCatalogMap()
        val platformMap = MediaPolicy.findPlatform(catalog, platformId)
            ?: invalid("unknown platform")
        val target = MediaPolicy.targetFor(platformMap, roleId)
            ?: invalid("no $roleId target for platform $platformId")
        val requestedFormat = optionString(options, "format", "requestedFormat", "requested_format")
        val fit = (optionString(options, "fit") ?: "cover").trim().lowercase(Locale.ROOT)
        if (fit !in MediaPolicy.FITS) invalid("fit must be contain, cover or stretch")
        val focal = optionMap(options, "focal")
        val focalX = optionNumber(options, "focalX", "focal_x") ?: optionNumber(focal, "x") ?: 0.5
        val focalY = optionNumber(options, "focalY", "focal_y") ?: optionNumber(focal, "y") ?: 0.5
        if (!focalX.isFinite() || !focalY.isFinite()) invalid("focal coordinates must be finite numbers")
        val allowUpscale = target.allowUpscale && (optionBoolean(options, "allowUpscale", "allow_upscale") ?: true)
        val atMs = optionNumber(options, "atMs", "at_ms")?.let {
            if (!it.isFinite() || it < 0.0) invalid("at_ms must be a non-negative number")
            it.toLong()
        } ?: 0L

        if (target.kind == "image") {
            return@runJson when (stored.kind) {
                "image" -> normalizeStoredImage(
                    stored, target, platformId, roleId, fit, allowUpscale, focalX, focalY, requestedFormat,
                )
                "video" -> {
                    if (target.source != "clip_frame") invalid("role $roleId requires image media")
                    extractStoredCover(stored, target, platformId, roleId, fit, requestedFormat, atMs)
                }
                else -> invalid("role $roleId requires image media")
            }
        }
        if (stored.kind != "video" && stored.kind != "audio") {
            invalid("role $roleId requires video or audio media")
        }

        val probe = probeMediaFor(stored)
        val plan = VideoCompose.plan(probe, platformMap, roleId, options)
        if (plan["ok"] != true) {
            val code = (plan["code"] as? String)?.takeIf { ERROR_CODE.matches(it) } ?: "E_ARGUMENT"
            throw CodedFailure(code, plan["message"] as? String ?: "media compose plan failed")
        }
        if (plan["needs_host_render"] == true || plan["action"] == "needs_host_render") {
            val reasons = (OpenDesignParse.asList(plan["reasons"]) ?: emptyList()).mapNotNull { it as? String }
            return@runJson LinkedHashMap<String, Any?>().apply {
                put("ok", false)
                put("code", "E_HOST_RENDER")
                put("message", reasons.joinToString("; ").ifBlank { "requires host render" })
                put("id", stored.id)
                put("kind", stored.kind)
                put("platform", platformId)
                put("role", roleId)
                put("width", stored.width)
                put("height", stored.height)
                put("bytes", stored.bytes)
                put("sha256", stored.sha256)
                put("action", "needs_host_render")
                put("needs_host_render", true)
                put("reasons", reasons)
                put("postprocess", emptyList<String>())
            }
        }
        if (stored.kind != "video") invalid("role $roleId requires video media")
        when (plan["action"]) {
            "remux" -> remuxStoredVideo(stored, platformId, roleId)
            "mux_audio" -> muxStoredAudio(stored, platformId, roleId)
            "image_normalize" -> invalid("role $roleId requires image media")
            else -> throw CodedFailure("E_ARGUMENT", "unsupported compose action")
        }
    }

    private fun directionCatalogMap(): Map<String, Any?> {
        directionCatalogCache?.let { return DirectionPlan.responseMap(it) }
        synchronized(this) {
            directionCatalogCache?.let { return DirectionPlan.responseMap(it) }
            val raw = try {
                directionCatalogLoader()
            } catch (_: Throwable) {
                null
            } ?: throw CodedFailure("E_UNAVAILABLE", "direction catalog unavailable")
            val catalog = try {
                DirectionPlan.parse(raw)
            } catch (e: OpenDesignException) {
                throw CodedFailure("E_UNAVAILABLE", e.message ?: "direction catalog unavailable")
            }
            directionCatalogCache = catalog
            return DirectionPlan.responseMap(catalog)
        }
    }

    private fun mediaRole(stored: GeneratedImageStore.StoredImage): String? {
        val role = (stored.sidecar["role"] as? String)?.trim()?.lowercase(Locale.ROOT)
        val allowed = when (stored.kind) {
            "image" -> setOf(MediaPolicy.ROLE_COVER, MediaPolicy.ROLE_MUSIC_COVER)
            "video" -> setOf(MediaPolicy.ROLE_CLIP, MediaPolicy.ROLE_MUSIC_WRAP)
            "audio" -> setOf(MediaPolicy.ROLE_AUDIO)
            else -> emptySet()
        }
        if (role != null && role in allowed) return role
        return when (stored.kind) {
            "image" -> MediaPolicy.ROLE_COVER
            "video" -> MediaPolicy.ROLE_CLIP
            "audio" -> MediaPolicy.ROLE_AUDIO
            else -> null
        }
    }

    private fun probeMediaFor(stored: GeneratedImageStore.StoredImage): LinkedHashMap<String, Any?> {
        val probe = try {
            mediaOps.probeMedia(stored.file, stored.kind)
        } catch (_: Throwable) {
            throw CodedFailure("E_PROBE", "media probe failed")
        }
        if (probe["ok"] == false) {
            val code = (probe["code"] as? String)?.takeIf { ERROR_CODE.matches(it) } ?: "E_PROBE"
            throw CodedFailure(code, (probe["message"] as? String)?.take(200) ?: "media probe failed")
        }
        if (!probe.containsKey("bytes")) probe["bytes"] = stored.bytes
        return probe
    }

    private fun parseNormalizeOptions(raw: String?): Map<String, Any?> {
        if (raw == null || raw.isBlank()) return emptyMap()
        return try {
            OpenDesignJson.parseObject(raw)
        } catch (_: OpenDesignJson.ParseException) {
            invalid("invalid options JSON")
        }
    }

    private fun optionString(map: Map<String, Any?>?, vararg keys: String): String? {
        if (map == null) return null
        for (key in keys) {
            val value = map[key] ?: continue
            return value as? String ?: invalid("$key must be a string")
        }
        return null
    }

    private fun optionNumber(map: Map<String, Any?>?, vararg keys: String): Double? {
        if (map == null) return null
        for (key in keys) {
            val value = map[key] ?: continue
            val number = value as? Number ?: invalid("$key must be a number")
            val d = number.toDouble()
            if (!d.isFinite()) invalid("$key must be a finite number")
            return d
        }
        return null
    }

    private fun optionBoolean(map: Map<String, Any?>?, vararg keys: String): Boolean? {
        if (map == null) return null
        for (key in keys) {
            val value = map[key] ?: continue
            return value as? Boolean ?: invalid("$key must be a boolean")
        }
        return null
    }

    private fun optionMap(map: Map<String, Any?>?, key: String): Map<String, Any?>? {
        val value = map?.get(key) ?: return null
        return OpenDesignParse.asMap(value) ?: invalid("$key must be an object")
    }

    private fun normalizeStoredImage(
        stored: GeneratedImageStore.StoredImage,
        target: MediaPolicy.Target,
        platformId: String,
        roleId: String,
        fit: String,
        allowUpscale: Boolean,
        focalX: Double,
        focalY: Double,
        requestedFormat: String?,
    ): LinkedHashMap<String, Any?> {
        val targetWidth = target.width ?: invalid("target has no width")
        val targetHeight = target.height ?: invalid("target has no height")
        val dir = stored.file.parentFile ?: throw CodedFailure("E_STORAGE", "media directory unavailable")
        val temp = File(dir, ".normalize-image.tmp")
        runCatching { Files.deleteIfExists(temp.toPath()) }
        val result = try {
            mediaOps.normalizeImage(
                stored.file, temp, targetWidth, targetHeight, fit, allowUpscale,
                focalX, focalY, target.formats, target.maxBytes, requestedFormat,
            )
        } catch (_: Throwable) {
            runCatching { Files.deleteIfExists(temp.toPath()) }
            throw CodedFailure("E_ENCODE", "image normalization failed")
        }
        if (result["ok"] != true) {
            runCatching { Files.deleteIfExists(temp.toPath()) }
            val code = (result["code"] as? String)?.takeIf { ERROR_CODE.matches(it) } ?: "E_ENCODE"
            throw CodedFailure(code, (result["message"] as? String)?.take(200) ?: "image normalization failed")
        }
        val info = OpenDesignMedia.probeFile(temp, "image")
            ?: run {
                runCatching { Files.deleteIfExists(temp.toPath()) }
                throw CodedFailure("E_ENCODE", "normalized image failed validation")
            }
        if (info.width != targetWidth || info.height != targetHeight) {
            runCatching { Files.deleteIfExists(temp.toPath()) }
            throw CodedFailure("E_ENCODE", "normalized image dimensions mismatch")
        }
        val ext = when (info.mime) {
            "image/png" -> "png"
            "image/jpeg" -> "jpg"
            else -> {
                runCatching { Files.deleteIfExists(temp.toPath()) }
                throw CodedFailure("E_ENCODE", "normalized image format unsupported")
            }
        }
        val finalFile = File(dir, "image.$ext")
        val postprocess = (result["postprocess"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
        val updated = updatedSidecar(
            stored.sidecar, finalFile.name, sha256File(temp), temp.length(),
            targetWidth, targetHeight, null, postprocess, roleId, platformId,
        )
        return commitNormalizedMedia(stored, temp, finalFile, updated, postprocess)
    }

    private fun extractStoredCover(
        stored: GeneratedImageStore.StoredImage,
        target: MediaPolicy.Target,
        platformId: String,
        roleId: String,
        fit: String,
        requestedFormat: String?,
        atMs: Long,
    ): LinkedHashMap<String, Any?> {
        val targetWidth = target.width ?: invalid("target has no width")
        val targetHeight = target.height ?: invalid("target has no height")
        val format = ImageNormalize.chooseFormat(target.formats, requestedFormat, hasAlpha = false)
            ?: throw CodedFailure("E_FORMAT", "no supported image format for $platformId $roleId")
        val ext = ImageNormalize.extensionFor(format)
        val newId = OpenDesignWire.safeGenerationId()
        val dir = generatedStore.ensureGenerationDir(newId)
        val out = File(dir, "image.$ext")
        try {
            val result = try {
                mediaOps.extractFrame(stored.file, atMs, out, targetWidth, targetHeight, fit, target.maxBytes)
            } catch (_: Throwable) {
                throw CodedFailure("E_DECODE", "frame extraction failed")
            }
            if (result["ok"] != true) {
                val code = (result["code"] as? String)?.takeIf { ERROR_CODE.matches(it) } ?: "E_DECODE"
                throw CodedFailure(code, (result["message"] as? String)?.take(200) ?: "frame extraction failed")
            }
            val info = OpenDesignMedia.probeFile(out, "image")
                ?: throw CodedFailure("E_ENCODE", "extracted cover failed validation")
            if (info.width != targetWidth || info.height != targetHeight) {
                throw CodedFailure("E_ENCODE", "extracted cover dimensions mismatch")
            }
            val postprocess = (result["postprocess"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
            val sha = sha256File(out)
            val source = stored.sidecar
            val sourceRequest = OpenDesignParse.asMap(source["request"])
            val rawModel = OpenDesignParse.asString(source["model"]) ?: "unknown-model"
            val model = if (OpenDesignSchema.isValidModelId(rawModel)) rawModel else "unknown-model"
            val sourcePrompt = OpenDesignParse.asString(sourceRequest?.get("prompt")) ?: ""
            val startedAt = safeSidecarTimestamp(OpenDesignParse.asString(source["started_at"]))
            val finishedAt = safeNowIso()
            val providerTaskId = OpenDesignParse.asString(source["provider_task_id"])
                ?.takeIf { OpenDesignStrings.isValidTaskId(it) }
            val output = OpenDesignSidecarOutput(
                name = out.name,
                sha256 = sha,
                bytes = out.length(),
                width = info.width,
                height = info.height,
                postprocess = postprocess,
            )
            val provenance = sidecarProvenance()
            val provider = existingProvenance(source, "provider", provenance.provider)
            val evidence = existingProvenance(source, "evidence", provenance.evidence)
            val sourceName = existingProvenance(source, "source", provenance.source)
            val input = OpenDesignSidecarInput(
                model = model,
                prompt = sourcePrompt.ifBlank { "generated cover from clip" },
                output = output,
                role = roleId,
                platform = platformId,
                providerTaskId = providerTaskId,
                startedAt = startedAt,
                finishedAt = finishedAt,
                provider = provider,
                evidence = evidence,
                source = sourceName,
                kind = "image",
            )
            val record = try {
                OpenDesignSidecar.build(input)
            } catch (_: OpenDesignException) {
                OpenDesignSidecar.build(
                    input.copy(prompt = "generated cover from clip", providerTaskId = null),
                )
            }
            generatedStore.writeSidecar(out, record)
            val found = generatedStore.find(newId)
                ?: throw CodedFailure("E_STORAGE", "extracted cover failed store validation")
            return normalizeResponse(found, postprocess)
        } catch (t: Throwable) {
            runCatching { dir.deleteRecursively() }
            throw t
        }
    }

    private fun remuxStoredVideo(
        stored: GeneratedImageStore.StoredImage,
        platformId: String,
        roleId: String,
    ): LinkedHashMap<String, Any?> {
        val dir = stored.file.parentFile ?: throw CodedFailure("E_STORAGE", "media directory unavailable")
        val temp = File(dir, ".normalize-video.tmp")
        runCatching { Files.deleteIfExists(temp.toPath()) }
        val result = try {
            mediaOps.remux(stored.file, temp)
        } catch (_: Throwable) {
            runCatching { Files.deleteIfExists(temp.toPath()) }
            throw CodedFailure("E_MUX", "remux failed")
        }
        return finishComposedVideo(stored, temp, listOf("remux:track-copy"), result, platformId, roleId)
    }

    private fun muxStoredAudio(
        stored: GeneratedImageStore.StoredImage,
        platformId: String,
        roleId: String,
    ): LinkedHashMap<String, Any?> {
        val dir = stored.file.parentFile ?: throw CodedFailure("E_STORAGE", "media directory unavailable")
        val temp = File(dir, ".normalize-video.tmp")
        runCatching { Files.deleteIfExists(temp.toPath()) }
        val result = try {
            mediaOps.muxAudio(stored.file, stored.file, temp)
        } catch (_: Throwable) {
            runCatching { Files.deleteIfExists(temp.toPath()) }
            throw CodedFailure("E_MUX", "audio mux failed")
        }
        return finishComposedVideo(stored, temp, listOf("mux_audio:pcm->aac"), result, platformId, roleId)
    }

    private fun finishComposedVideo(
        stored: GeneratedImageStore.StoredImage,
        temp: File,
        postprocess: List<String>,
        result: LinkedHashMap<String, Any?>,
        platformId: String,
        roleId: String,
    ): LinkedHashMap<String, Any?> {
        if (result["ok"] != true) {
            runCatching { Files.deleteIfExists(temp.toPath()) }
            val code = (result["code"] as? String)?.takeIf { ERROR_CODE.matches(it) } ?: "E_MUX"
            throw CodedFailure(code, (result["message"] as? String)?.take(200) ?: "media compose failed")
        }
        val dir = stored.file.parentFile ?: throw CodedFailure("E_STORAGE", "media directory unavailable")
        val info = OpenDesignMedia.probeFile(temp, "video")
            ?: run {
                runCatching { Files.deleteIfExists(temp.toPath()) }
                throw CodedFailure("E_MUX", "composed video failed validation")
            }
        val finalFile = File(dir, "video.mp4")
        val updated = updatedSidecar(
            stored.sidecar, finalFile.name, sha256File(temp), temp.length(),
            info.width, info.height, info.durationSeconds, postprocess, roleId, platformId,
        )
        return commitNormalizedMedia(stored, temp, finalFile, updated, postprocess)
    }

    private fun commitNormalizedMedia(
        stored: GeneratedImageStore.StoredImage,
        temp: File,
        finalFile: File,
        updatedSidecar: Map<String, Any?>,
        postprocess: List<String>,
    ): LinkedHashMap<String, Any?> {
        val dir = stored.file.parentFile ?: throw CodedFailure("E_STORAGE", "media directory unavailable")
        val samePath = stored.file == finalFile
        val oldSidecar = stored.sidecarFile
        val oldSidecarBytes = try {
            if (oldSidecar.isFile) oldSidecar.readBytes() else null
        } catch (_: IOException) {
            null
        }
        val backup = File(dir, ".normalize-backup")
        val sidecarBackup = File(dir, ".normalize-sidecar-backup")
        runCatching { Files.deleteIfExists(backup.toPath()) }
        runCatching { Files.deleteIfExists(sidecarBackup.toPath()) }
        try {
            if (samePath) {
                Files.move(stored.file.toPath(), backup.toPath(), StandardCopyOption.REPLACE_EXISTING)
            } else if (oldSidecar.isFile) {
                Files.move(oldSidecar.toPath(), sidecarBackup.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
            Files.move(temp.toPath(), finalFile.toPath(), StandardCopyOption.REPLACE_EXISTING)
            generatedStore.writeSidecar(finalFile, updatedSidecar)
            val found = generatedStore.find(stored.id)
            if (found == null || found.file != finalFile) {
                throw CodedFailure("E_STORAGE", "normalized media failed store validation")
            }
            if (!samePath) {
                runCatching { Files.deleteIfExists(stored.file.toPath()) }
                runCatching { Files.deleteIfExists(sidecarBackup.toPath()) }
            } else {
                runCatching { Files.deleteIfExists(backup.toPath()) }
            }
            return normalizeResponse(found, postprocess)
        } catch (t: Throwable) {
            if (samePath) {
                runCatching { Files.deleteIfExists(finalFile.toPath()) }
                if (backup.isFile) {
                    runCatching { Files.move(backup.toPath(), finalFile.toPath(), StandardCopyOption.REPLACE_EXISTING) }
                }
                if (oldSidecarBytes != null) {
                    runCatching { oldSidecar.writeBytes(oldSidecarBytes) }
                } else {
                    runCatching { Files.deleteIfExists(oldSidecar.toPath()) }
                }
            } else {
                runCatching { Files.deleteIfExists(finalFile.toPath()) }
                runCatching { Files.deleteIfExists(File(dir, finalFile.name + ".generation.json").toPath()) }
                if (sidecarBackup.isFile) {
                    runCatching { Files.move(sidecarBackup.toPath(), oldSidecar.toPath(), StandardCopyOption.REPLACE_EXISTING) }
                }
            }
            runCatching { Files.deleteIfExists(temp.toPath()) }
            runCatching { Files.deleteIfExists(backup.toPath()) }
            runCatching { Files.deleteIfExists(sidecarBackup.toPath()) }
            throw t
        }
    }

    private fun updatedSidecar(
        sidecar: Map<String, Any?>,
        outputName: String,
        sha256: String,
        bytes: Long,
        width: Int?,
        height: Int?,
        durationSeconds: Double?,
        postprocess: List<String>,
        role: String,
        platform: String,
    ): LinkedHashMap<String, Any?> {
        val copy = LinkedHashMap<String, Any?>(sidecar)
        val output = LinkedHashMap<String, Any?>(OpenDesignParse.asMap(sidecar["output"]) ?: emptyMap())
        val merged = ArrayList<String>()
        for (item in OpenDesignParse.asList(output["postprocess"]) ?: emptyList()) {
            (item as? String)?.let { if (it !in merged) merged.add(it) }
        }
        for (item in postprocess) if (item !in merged) merged.add(item)
        output["name"] = outputName
        output["sha256"] = sha256
        output["bytes"] = bytes
        output["width"] = width
        output["height"] = height
        output["duration_seconds"] = durationSeconds
        output["postprocess"] = merged
        copy["output"] = output
        copy["role"] = role
        copy["platform"] = platform
        return copy
    }

    private fun normalizeResponse(
        stored: GeneratedImageStore.StoredImage,
        postprocess: List<String>,
    ): LinkedHashMap<String, Any?> = Json.obj(
        "ok" to true,
        "id" to stored.id,
        "kind" to stored.kind,
        "width" to stored.width,
        "height" to stored.height,
        "bytes" to stored.bytes,
        "sha256" to stored.sha256,
        "postprocess" to postprocess,
    )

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

        services["motion"] = try {
            sanitizeServiceEntry(motionProbe())
        } catch (_: Throwable) {
            Json.obj(
                "configured" to true,
                "ok" to false,
                "latency_ms" to 0L,
                "available" to false,
                "error" to "E_NO_DEVICE",
            )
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

    private fun parseServiceRequest(
        requestJson: String?,
        requireConfirm: Boolean,
        catalog: OpenDesignCatalog? = null,
        settings: SettingsValues? = null,
    ): OpenDesignRequest {
        val normalized = normalizeRequest(requestJson)
        val withDefaults = injectRequestDefaults(normalized, catalog, settings)
        val request = OpenDesignWire.parseRequest(withDefaults)
        if (requireConfirm && !request.confirm) {
            invalid("confirm:true is required for paid submission")
        }
        return request
    }

    private fun injectRequestDefaults(
        normalizedJson: String,
        catalog: OpenDesignCatalog?,
        settings: SettingsValues? = null,
    ): String {
        val out = try {
            OpenDesignJson.parseObject(normalizedJson)
        } catch (_: OpenDesignJson.ParseException) {
            return normalizedJson
        }
        var changed = false
        val rawModel = out["model"]
        val modelMissing = rawModel == null || (rawModel is String && rawModel.isBlank())
        if (modelMissing) {
            val configured = configuredModel(settings)
            if (configured != null) {
                out["model"] = configured
                changed = true
            }
        }
        val kindOmitted = !out.containsKey("kind") || out["kind"] == null
        if (kindOmitted && catalog != null) {
            val modelId = (out["model"] as? String)?.trim()
            if (!modelId.isNullOrEmpty()) {
                val kind = catalog.findModel(modelId)?.kind
                if (kind != null && kind != OpenDesignKinds.IMAGE) {
                    out["kind"] = kind
                    changed = true
                }
            }
        }
        return if (changed) OpenDesignJson.stringify(out) else normalizedJson
    }

    private fun configuredModel(settings: SettingsValues? = null): String? = try {
        (settings ?: settingsStore.load()).openDesignModel.takeIf { it.isNotBlank() }
    } catch (_: Throwable) {
        null
    }

    private fun defaultModelOverride(catalog: OpenDesignCatalog, configured: String?): String? {
        if (configured.isNullOrBlank()) return null
        val model = catalog.findModel(configured) ?: return null
        return if (model.isUsable()) configured else null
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

    private fun catalogForRequest(): OpenDesignCatalog = bundledCatalog()

    // ------------------------------------------------------------------ helpers: task metadata

    private fun safeTaskId(raw: String?): String {
        if (raw == null || raw == "." || raw == ".." || !OpenDesignStrings.isValidTaskId(raw)) {
            invalid("invalid task id")
        }
        return raw
    }

    /** Two looks at one finished task must not write the same files. */
    private val taskLocks = HashMap<String, Any>()

    private fun lockOf(taskId: String): Any = synchronized(taskLocks) { taskLocks.getOrPut(taskId) { Any() } }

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
            "provenance" to record.provenance,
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
                provenance = OpenDesignParse.asString(map["provenance"]),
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

        // Goes on where a failed download stopped: files stored by an earlier look are kept, not fetched again.
        fun keep(download: (String) -> GeneratedImageStore.StoredImage) {
            val generationId = OpenDesignWire.taskGenerationId(taskId, mediaIds.size)
            val stored = generatedStore.find(generationId) ?: download(generationId)
            saved.add(generatedStore.assetMap(stored))
            mediaIds.add(stored.id)
        }
        val subtitles = ArrayList<String>()
        when (kind) {
            OpenDesignKinds.IMAGE -> {
                if (task.assets.isEmpty()) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "task succeeded without assets")
                for (asset in task.assets) {
                    keep { generationId -> downloadSignedAndStore(taskId, asset, effectiveRecord, client, generationId, "image") }
                }
            }
            OpenDesignKinds.VIDEO -> {
                keep { generationId -> downloadContentAndStore(kind, taskId, effectiveRecord, client, generationId, null) }
            }
            OpenDesignKinds.AUDIO_SPEECH, OpenDesignKinds.AUDIO_MUSIC, OpenDesignKinds.AUDIO_SOUND_EFFECTS -> {
                if (task.assets.isEmpty()) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "task succeeded without assets")
                for (asset in task.assets) {
                    keep { generationId -> downloadSignedAndStore(taskId, asset, effectiveRecord, client, generationId, "audio") }
                }
            }
            OpenDesignKinds.AUDIO_GENERATIONS -> {
                if (task.assets.isEmpty()) throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "task succeeded without assets")
                for (asset in task.assets) {
                    keep { generationId ->
                        if (asset.url.isNotEmpty()) {
                            downloadSignedAndStore(taskId, asset, effectiveRecord, client, generationId, "audio")
                        } else if (asset.assetId != null) {
                            downloadAssetContentAndStore(taskId, asset.assetId!!, effectiveRecord, client, generationId)
                        } else {
                            throw OpenDesignException(OpenDesignCodes.ASSET_ERROR, "invalid or unsupported audio asset")
                        }
                    }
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
                    keep { generationId -> downloadContentAndStore(kind, taskId, effectiveRecord, client, generationId, artifact) }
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
            provenance = effectiveRecord.provenance,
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
            val provenance = sidecarProvenance(record?.provenance)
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
                provider = provenance.provider,
                evidence = provenance.evidence,
                source = provenance.source,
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
                        provider = provenance.provider,
                        evidence = provenance.evidence,
                        source = provenance.source,
                        kind = storeKind,
                        durationSeconds = requestDuration,
                    ),
                )
            }
        }

        private data class SidecarProvenance(val provider: String, val evidence: String, val source: String)

        private fun sidecarProvenance(recordProvenance: String? = null): SidecarProvenance {
            val source = recordProvenance ?: provenanceToken(
                try {
                    settingsStore.load().openDesignBaseUrl
                } catch (_: Throwable) {
                    ""
                },
            )
            return if (source == "loopback") SidecarProvenance("loopback", "loopback_mock", "loopback")
            else SidecarProvenance("amr", "empirically_tested", "amr")
        }

        private fun existingProvenance(
            raw: Map<String, Any?>,
            key: String,
            fallback: String,
        ): String {
            val value = (raw[key] as? String)?.trim()
            return if (value != null && PROVENANCE_TOKEN.matches(value)) value else fallback
        }

    private fun provenanceToken(baseUrl: String): String = try {
        val host = OpenDesignUrls.normalizeHost(URI(baseUrl).host) ?: ""
        if (OpenDesignUrls.isLoopbackHost(host)) "loopback" else "amr"
    } catch (_: Throwable) {
        "amr"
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
        val available = raw["available"]
        if (available is Boolean) out["available"] = available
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
            if (ERROR_CODE.matches(code)) code else "E_INTERNAL",
            message.take(160),
        )
    }

    private fun safeMessage(e: OpenDesignException): String {
        val message = e.message ?: "request failed"
        val values = try {
            settingsStore.load()
        } catch (_: Throwable) {
            null
        }
        val key = values?.openDesignApiKey ?: ""
        val token = values?.hostRelayToken ?: ""
        if ((key.isNotEmpty() && message.contains(key)) || (token.isNotEmpty() && message.contains(token))) {
            return "request failed"
        }
        return message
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
        private const val STAGE_MAX_BYTES = 15L * 1024 * 1024
        private const val STAGE_MAX_BASE64_CHARS = 4L * ((STAGE_MAX_BYTES + 2L) / 3L)
        private const val STAGE_MAX_NAME = 160
        private val MEDIA_META_KEYS = listOf(
            "id", "kind", "created_at", "model", "mime", "bytes", "sha256", "width", "height",
            "duration_seconds", "url",
        )
        private val SIDECAR_META_KEYS = listOf(
            "schema_version", "kind", "role", "platform", "provider", "source", "model",
            "provider_task_id", "output", "synthetic", "started_at", "finished_at", "evidence", "opdomp",
        )
        private val SIDECAR_OUTPUT_KEYS = listOf(
            "name", "sha256", "bytes", "width", "height", "duration_seconds", "postprocess",
        )
        private val SIDECAR_NULLABLE_KEYS = setOf("platform", "source", "provider_task_id", "role")
        private val OPDOMP_META_KEYS = setOf("tool", "transport", "source")
        private val ERROR_CODE = Regex("^E_[A-Z0-9_]{1,32}$")
        private val SAFE_OUTPUT_NAME = Regex("^[A-Za-z0-9._-]{1,80}$")
        private val SAFE_POSTPROCESS = Regex("^[A-Za-z0-9._:-]{1,80}$")
        private val SAFE_PROVENANCE_TOKEN = Regex("^[A-Za-z0-9._:-]{1,64}$")
        private val SHA256_HEX = Regex("^[0-9a-f]{64}$")
        private val PROVENANCE_TOKEN = Regex("^[a-z][a-z0-9_]{0,31}$")
        private val UNSAFE_PROVENANCE = Regex(
            "(?i)(signature=|token=|bearer\\s|sk-[A-Za-z0-9_-]{16,}|https?://[^\\s]+\\?)",
        )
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

        fun inMemory(
            loopbackProbe: () -> LinkedHashMap<String, Any?>,
            directionCatalogLoader: () -> String? = { null },
            motionProbe: () -> LinkedHashMap<String, Any?> = {
                Json.obj("configured" to true, "ok" to false, "latency_ms" to 0L, "available" to false, "error" to "E_NO_DEVICE")
            },
        ): OpenDesignService = OpenDesignService(
            settingsStore = SettingsStore(InMemorySettingsBackend()),
            bundledCatalogLoader = { classpathBundledCatalog() },
            generatedRoot = File("build/rosebutton-generated"),
            taskDir = File("build/rosebutton-opendesign-tasks"),
            transportFactory = { base, key -> HttpUrlConnectionTransport(base, key) },
            networkEnabled = false,
            loopbackProbe = loopbackProbe,
            directionCatalogLoader = directionCatalogLoader,
            motionProbe = motionProbe,
        )
    }
}
