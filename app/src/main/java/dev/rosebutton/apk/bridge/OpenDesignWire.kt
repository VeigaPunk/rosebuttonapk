package dev.rosebutton.apk.bridge

import java.security.MessageDigest
import java.time.Instant
import java.time.OffsetDateTime
import java.time.temporal.ChronoUnit
import java.util.Locale
import java.util.UUID

/** One local reference or committed asset id, with an optional video frame role. */
data class OpenDesignReference(
    val source: String,
    val role: String? = null,
)

/** One local upload slot recorded while building a request; `path` locates its body field. */
data class OpenDesignUploadSlot(
    val source: String,
    val modality: String,
    val path: List<Any>,
)

/** Parsed media request from the JS bridge `requestJson` payload. */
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
    val kind: String = OpenDesignKinds.IMAGE,
    val role: String? = null,
    val platform: String? = null,
    val referenceRoles: List<String?> = emptyList(),
    val imageReferences: List<OpenDesignReference> = emptyList(),
    val videoReferences: List<String> = emptyList(),
    val audioReferences: List<String> = emptyList(),
    val durationSeconds: Any? = null,
    val generateAudio: Boolean? = null,
    val omniReferenceTaskType: String? = null,
    val watermark: Boolean? = null,
    val voice: String? = null,
    val musicLengthMs: Any? = null,
    val forceInstrumental: Boolean? = null,
    val loop: Boolean? = null,
    val promptInfluence: Any? = null,
    val enableLogging: Boolean? = null,
    val sampleRate: Any? = null,
    val speechRate: Any? = null,
    val loudnessRate: Any? = null,
    val pitchRate: Any? = null,
    val languageCode: String? = null,
    val voiceSettings: Map<String, Any?>? = null,
    val audioParams: Map<String, Any?>? = null,
    val audioConfig: Map<String, Any?>? = null,
    val dubbingConfig: Map<String, Any?>? = null,
    val referenceImage: String? = null,
    val referenceAudios: List<String> = emptyList(),
    val referenceSpeakers: List<String> = emptyList(),
    val referenceVideo: String? = null,
    val dubbingVideo: String? = null,
    val separateAudio: String? = null,
    val include: List<String> = emptyList(),
    val operation: String? = null,
    val imageAssetIds: List<String> = emptyList(),
    val parameters: Map<String, Any?>? = null,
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
    val kind: String = OpenDesignKinds.IMAGE,
    val uploadSlots: List<OpenDesignUploadSlot> = emptyList(),
    val limits: Map<String, Any?> = emptyMap(),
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
    val assetId: String? = null,
)

data class OpenDesignTask(
    val taskId: String?,
    val status: String,
    val assets: List<OpenDesignTaskAsset> = emptyList(),
    val error: String? = null,
    val artifacts: List<String> = emptyList(),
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
    val provider: String = "amr",
    val source: String? = null,
    val opdomp: Map<String, Any?> = linkedMapOf("tool" to "rosebuttonapk", "transport" to "native"),
    /** Store kind: one of image|video|audio|asset (3D/world use asset). */
    val kind: String = "image",
    val durationSeconds: Double? = null,
)

/** Request/response wire helpers and invocation-local sidecar provenance. */
object OpenDesignWire {
    const val GENERATIONS_ROUTE = "/images/generations"
    const val EDITS_ROUTE = "/images/edits"
    const val VIDEO_TASKS_ROUTE = "/videos/tasks"
    const val AUDIO_SPEECH_ROUTE = "/audio/speech"
    const val AUDIO_MUSIC_ROUTE = "/audio/music"
    const val AUDIO_SOUND_EFFECTS_ROUTE = "/audio/sound-effects"
    const val AUDIO_GENERATIONS_ROUTE = "/audio/generations"
    const val THREE_D_TASKS_ROUTE = "/3d/tasks"
    const val WORLD_TASKS_ROUTE = "/worlds/tasks"
    const val UPLOADS_ROUTE = "/uploads"
    const val MODELS_QUERY = "/models?expand=schema&include_audio=true"
    const val MAX_PROMPT_CHARS = 32_000
    const val MAX_REFERENCES = 64

    private val canonicalFields = setOf(
        "model", "prompt", "kind", "role", "platform", "aspectRatio", "aspect_ratio", "ratio",
        "resolution", "size", "quality", "outputFormat", "output_format", "background", "n", "seed",
        "references", "referenceRoles", "imageReferences", "image_references", "videoReferences",
        "video_references", "audioReferences", "audio_references", "images", "videos", "audios",
        "mask", "markup", "extra", "confirm", "output",
        "durationSeconds", "duration_seconds", "duration", "generateAudio", "generate_audio",
        "omniReferenceTaskType", "omni_reference_task_type", "watermark",
        "voice", "musicLengthMs", "music_length_ms", "forceInstrumental", "force_instrumental",
        "loop", "promptInfluence", "prompt_influence", "enableLogging", "enable_logging",
        "sampleRate", "sample_rate", "speechRate", "speech_rate", "loudnessRate", "loudness_rate",
        "pitchRate", "pitch_rate", "languageCode", "language_code", "voiceSettings", "voice_settings",
        "audioParams", "audio_params", "audioConfig", "audio_config", "dubbingConfig", "dubbing_config",
        "referenceImage", "reference_image", "reference_image_asset_id",
        "referenceAudios", "reference_audios", "reference_audio_asset_ids",
        "referenceSpeakers", "reference_speakers", "referenceVideo", "reference_video",
        "reference_video_asset_id", "dubbingVideo", "dubbing_video", "dubbing_video_asset_id",
        "separateAudio", "separate_audio", "separate_audio_asset_id", "include",
        "operation", "imageAssetIds", "image_asset_ids", "parameters",
    )
    private val reservedExtra = setOf(
        "model", "prompt", "output", "size", "images", "mask_asset_id", "markup_asset_id",
        "kind", "role", "platform", "ratio", "duration", "resolution", "generate_audio",
        "voice", "parameters", "operation", "image_asset_ids", "videos", "audios",
        "reference_image_asset_id", "reference_audio_asset_ids", "reference_speakers",
        "reference_video_asset_id", "dubbing_video_asset_id", "separate_audio_asset_id",
        "audio_config", "dubbing_config", "include",
    )
    private val allowedMethods = setOf("GET", "POST", "PUT", "DELETE")
    private val bodyCodeRegex = Regex("^[A-Za-z][A-Za-z0-9_.-]{0,79}$")
    private val sha256Regex = Regex("^[0-9a-f]{64}$")
    private val safeNameRegex = Regex("^[A-Za-z0-9._-]{1,80}$")
    private val safeIdRegex = Regex("^[A-Za-z0-9._-]{1,80}$")
    private val displayRateRegex = Regex("\\$([0-9]+(?:\\.[0-9]+)?)")
    private val upToRegex = Regex("^up\\s+to\\s+([0-9][0-9,_]*)$", RegexOption.IGNORE_CASE)
    private val kiloEdgeRegex = Regex("^([0-9]+(?:\\.[0-9]+)?)k$")
    private val fixedPriceRegex = Regex("^\\$([0-9]+(?:\\.[0-9]+)?)\\s*/")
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
        if (!OpenDesignSchema.isValidModelId(model)) invalid("invalid model id")

        val kind = if (root.containsKey("kind") && root["kind"] != null) {
            val rawKind = root["kind"] as? String ?: invalid("kind must be a string")
            OpenDesignKinds.normalize(rawKind) ?: invalid("unsupported kind")
        } else {
            OpenDesignKinds.IMAGE
        }

        fun firstPresent(vararg keys: String): Any? {
            for (key in keys) if (root.containsKey(key) && root[key] != null) return root[key]
            return null
        }

        fun hasAny(vararg keys: String): Boolean = keys.any { root.containsKey(it) && root[it] != null }

        fun optString(vararg keys: String): String? {
            var found: String? = null
            var seen = false
            for (key in keys) {
                if (!root.containsKey(key)) continue
                val value = root[key] ?: continue
                val s = value as? String ?: invalid("$key must be a string")
                if (seen && s != found) invalid("conflicting ${keys[0]} values")
                found = s
                seen = true
            }
            return found
        }

        fun optNumber(vararg keys: String): Any? {
            var found: Any? = null
            var seen = false
            for (key in keys) {
                if (!root.containsKey(key)) continue
                val value = root[key] ?: continue
                if (value !is Number) invalid("$key must be a number")
                val d = value.toDouble()
                if (!d.isFinite()) invalid("$key must be a finite number")
                if (seen && (found as? Number)?.toDouble() != d) invalid("conflicting ${keys[0]} values")
                found = value
                seen = true
            }
            return found
        }

        fun optBool(vararg keys: String): Boolean? {
            var found: Boolean? = null
            var seen = false
            for (key in keys) {
                if (!root.containsKey(key)) continue
                val value = root[key] ?: continue
                val b = value as? Boolean ?: invalid("$key must be a boolean")
                if (seen && found != b) invalid("conflicting ${keys[0]} values")
                found = b
                seen = true
            }
            return found
        }

        fun optMap(vararg keys: String): Map<String, Any?>? {
            val value = firstPresent(*keys) ?: return null
            return OpenDesignParse.asMap(value) ?: invalid("${keys[0]} must be an object")
        }

        fun optStringList(vararg keys: String): List<String> {
            val value = firstPresent(*keys) ?: return emptyList()
            val list = OpenDesignParse.asList(value) ?: invalid("${keys[0]} must be a list")
            return list.map { item ->
                val s = item as? String ?: invalid("${keys[0]} must contain strings")
                if (s.isBlank() || s.length > 512 || s.any { it.isISOControl() }) invalid("${keys[0]} contains an invalid value")
                s
            }
        }

        fun parseRefs(value: Any?, field: String): List<OpenDesignReference> {
            if (value == null) return emptyList()
            val list = OpenDesignParse.asList(value) ?: invalid("$field must be a list")
            if (list.size > MAX_REFERENCES) invalid("too many references")
            return list.map { item ->
                when (item) {
                    is String -> {
                        validateReferenceString(item)
                        OpenDesignReference(item, null)
                    }
                    is Map<*, *> -> {
                        val map = OpenDesignParse.asMap(item) ?: invalid("$field entries must be strings or objects")
                        val source = OpenDesignParse.asString(map["source"] ?: map["file"] ?: map["asset_id"] ?: map["path"])
                            ?: invalid("$field entries require a source")
                        validateReferenceString(source)
                        val roleRaw = map["role"]
                        val role = if (roleRaw == null) null else {
                            val r = roleRaw as? String ?: invalid("reference role must be a string")
                            if (r.isBlank() || r.length > 64 || r.any { it.isISOControl() || it.isWhitespace() }) {
                                invalid("reference role is invalid")
                            }
                            r
                        }
                        OpenDesignReference(source, role)
                    }
                    else -> invalid("$field entries must be strings or objects")
                }
            }
        }

        val promptRaw = root["prompt"]
        val prompt = when (promptRaw) {
            null -> {
                if (kind == OpenDesignKinds.IMAGE) invalid("prompt is required")
                ""
            }
            is String -> promptRaw
            else -> invalid("prompt is required")
        }
        if (kind == OpenDesignKinds.IMAGE) {
            if (prompt.isBlank()) invalid("prompt must not be empty")
        }
        if (OpenDesignStrings.codePointLength(prompt) > MAX_PROMPT_CHARS) invalid("prompt is too long")

        val references = parseRefs(root["references"], "references")
        val imageRefsExtra = parseRefs(
            firstPresent("imageReferences", "image_references", "images"),
            "imageReferences",
        )
        if (kind != OpenDesignKinds.VIDEO && hasAny("images")) invalid("use references for image inputs")
        if (kind != OpenDesignKinds.VIDEO && hasAny("videos", "audios")) invalid("video/audio references apply to video requests")
        val videoRefsParsed = parseRefs(firstPresent("videoReferences", "video_references", "videos"), "videoReferences")
        if (videoRefsParsed.any { it.role != null }) invalid("video references do not take a role")
        val audioRefsParsed = parseRefs(firstPresent("audioReferences", "audio_references", "audios"), "audioReferences")
        if (audioRefsParsed.any { it.role != null }) invalid("audio references do not take a role")
        val videoRefs = videoRefsParsed.map { it.source }
        val audioRefs = audioRefsParsed.map { it.source }

        val allReferences = references + imageRefsExtra
        val referenceRoles = allReferences.map { it.role }
        val referenceSources = allReferences.map { it.source }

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

        var aspectRatio = optString("aspectRatio", "aspect_ratio", "ratio")
        var resolution = optString("resolution")
        if (root.containsKey("output") && root["output"] != null) {
            val outputValue = root["output"]
            val map = OpenDesignParse.asMap(outputValue) ?: invalid("output must be an object")
            for (key in map.keys) {
                if (key != "aspect_ratio" && key != "resolution") invalid("unknown output field $key")
            }
            map["aspect_ratio"]?.let { value ->
                val aspect = value as? String ?: invalid("output.aspect_ratio must be a string")
                if (aspectRatio != null && aspectRatio != aspect) invalid("conflicting aspect_ratio")
                aspectRatio = aspect
            }
            map["resolution"]?.let { value ->
                val res = value as? String ?: invalid("output.resolution must be a string")
                if (resolution != null && resolution != res) invalid("conflicting resolution")
                resolution = res
            }
        }

        val role = optString("role")?.also {
            if (it.isBlank() || it.length > 64 || it.any { c -> c.isISOControl() }) invalid("role is invalid")
        }
        val platform = optString("platform")?.also {
            if (it.isBlank() || it.length > 64 || !Regex("^[A-Za-z0-9._-]+$").matches(it)) invalid("platform is invalid")
        }

        val direct = LinkedHashMap<String, Any?>()
        for ((key, value) in root) {
            if (key in canonicalFields) continue
            direct[key] = value
        }
        val mask = optString("mask")?.also { validateAssetIdLike(it, "mask") }
        val markup = optString("markup")?.also { validateAssetIdLike(it, "markup") }

        val request = OpenDesignRequest(
            model = model,
            prompt = prompt,
            aspectRatio = aspectRatio,
            resolution = resolution,
            size = optString("size"),
            quality = optString("quality"),
            outputFormat = optString("outputFormat", "output_format"),
            background = optString("background"),
            n = optNumber("n"),
            seed = optNumber("seed"),
            references = referenceSources,
            mask = mask,
            markup = markup,
            extra = extra,
            directOptions = direct,
            confirm = confirm,
            kind = kind,
            role = role,
            platform = platform,
            referenceRoles = referenceRoles,
            imageReferences = imageRefsExtra,
            videoReferences = videoRefs,
            audioReferences = audioRefs,
            durationSeconds = optNumber("durationSeconds", "duration_seconds", "duration"),
            generateAudio = optBool("generateAudio", "generate_audio"),
            omniReferenceTaskType = optString("omniReferenceTaskType", "omni_reference_task_type"),
            watermark = optBool("watermark"),
            voice = optString("voice"),
            musicLengthMs = optNumber("musicLengthMs", "music_length_ms"),
            forceInstrumental = optBool("forceInstrumental", "force_instrumental"),
            loop = optBool("loop"),
            promptInfluence = optNumber("promptInfluence", "prompt_influence"),
            enableLogging = optBool("enableLogging", "enable_logging"),
            sampleRate = optNumber("sampleRate", "sample_rate"),
            speechRate = optNumber("speechRate", "speech_rate"),
            loudnessRate = optNumber("loudnessRate", "loudness_rate"),
            pitchRate = optNumber("pitchRate", "pitch_rate"),
            languageCode = optString("languageCode", "language_code"),
            voiceSettings = optMap("voiceSettings", "voice_settings"),
            audioParams = optMap("audioParams", "audio_params"),
            audioConfig = optMap("audioConfig", "audio_config"),
            dubbingConfig = optMap("dubbingConfig", "dubbing_config"),
            referenceImage = optString("referenceImage", "reference_image", "reference_image_asset_id"),
            referenceAudios = optStringList("referenceAudios", "reference_audios", "reference_audio_asset_ids"),
            referenceSpeakers = optStringList("referenceSpeakers", "reference_speakers"),
            referenceVideo = optString("referenceVideo", "reference_video", "reference_video_asset_id"),
            dubbingVideo = optString("dubbingVideo", "dubbing_video", "dubbing_video_asset_id"),
            separateAudio = optString("separateAudio", "separate_audio", "separate_audio_asset_id"),
            include = optStringList("include"),
            operation = optString("operation"),
            imageAssetIds = optStringList("imageAssetIds", "image_asset_ids"),
            parameters = optMap("parameters"),
        )
        OpenDesignSidecar.assertRequestProvenance(
            model = request.model,
            prompt = request.prompt,
            outputName = null,
            references = request.references + request.videoReferences + request.audioReferences +
                listOfNotNull(request.referenceImage, request.referenceVideo, request.dubbingVideo, request.separateAudio),
        )
        return request
    }

    private fun validateReferenceString(raw: String) = validateLocalPath(raw, "reference", 512)

    private fun validateLocalPath(raw: String, name: String, maxLength: Int) {
        if (raw.isBlank()) invalid("$name must not be empty")
        if (raw.length > maxLength) invalid("$name is too long")
        if (raw.any { it.isISOControl() || it.isWhitespace() }) invalid("$name contains invalid characters")
        val segments = raw.replace('\\', '/').split('/')
        if (segments.any { it == ".." }) invalid("$name must not traverse directories")
    }

    // --------------------------------------------------------------------- build / dry-run

    fun dryRun(catalog: OpenDesignCatalog, requestJson: String?): LinkedHashMap<String, Any?> {
        val prepared = build(catalog, parseRequest(requestJson))
        return Json.obj(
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

    fun dryRunJson(catalog: OpenDesignCatalog, requestJson: String?): String = Json.stringify(dryRun(catalog, requestJson))

    fun buildForSubmit(catalog: OpenDesignCatalog, requestJson: String?): OpenDesignPrepared {
        val request = parseRequest(requestJson)
        if (!request.confirm) invalid("confirm:true is required for paid submission")
        val kind = OpenDesignKinds.normalize(request.kind) ?: invalid("unsupported kind")
        catalog.requireSubmittableModel(request.model, kind)
        return build(catalog, request)
    }

    fun build(catalog: OpenDesignCatalog, request: OpenDesignRequest): OpenDesignPrepared {
        val kind = OpenDesignKinds.normalize(request.kind) ?: invalid("unsupported kind")
        val model = catalog.requireModel(request.model, kind)
        return when (kind) {
            OpenDesignKinds.IMAGE -> buildImage(model, request)
            OpenDesignKinds.VIDEO -> buildVideo(model, request)
            OpenDesignKinds.AUDIO_SPEECH, OpenDesignKinds.AUDIO_MUSIC, OpenDesignKinds.AUDIO_SOUND_EFFECTS ->
                buildAudio(model, kind, request)
            OpenDesignKinds.AUDIO_GENERATIONS -> buildAudioGeneration(model, request)
            OpenDesignKinds.THREE_D, OpenDesignKinds.WORLD -> buildSpatial(kind, model, request)
            else -> invalid("unsupported kind")
        }
    }

    fun applyUploads(prepared: OpenDesignPrepared, assetIds: List<String>) {
        if (assetIds.size != prepared.uploadSlots.size) invalid("upload count does not match the request")
        for ((index, slot) in prepared.uploadSlots.withIndex()) {
            setPath(prepared.body, slot.path, assetIds[index])
        }
    }

    private fun setPath(target: Any?, path: List<Any>, value: Any?) {
        if (path.isEmpty()) invalid("invalid upload path")
        var cursor: Any? = target
        for (i in 0 until path.size - 1) {
            val key = path[i]
            cursor = when (cursor) {
                is MutableMap<*, *> -> (cursor as MutableMap<Any?, Any?>)[key]
                is MutableList<*> -> {
                    val idx = (key as? Number)?.toInt() ?: invalid("invalid upload path")
                    (cursor as MutableList<Any?>)[idx]
                }
                else -> invalid("invalid upload path")
            }
        }
        val last = path.last()
        when (cursor) {
            is MutableMap<*, *> -> (cursor as MutableMap<Any?, Any?>)[last] = value
            is MutableList<*> -> {
                val idx = (last as? Number)?.toInt() ?: invalid("invalid upload path")
                (cursor as MutableList<Any?>)[idx] = value
            }
            else -> invalid("invalid upload path")
        }
    }

    private fun attachUpload(
        container: MutableMap<String, Any?>,
        path: List<Any>,
        source: String,
        modality: String,
        uploads: ArrayList<String>,
        slots: ArrayList<OpenDesignUploadSlot>,
        slotPath: List<Any> = path,
    ) {
        if (OpenDesignStrings.isAssetId(source)) {
            setPath(container, path, source)
            return
        }
        uploads.add(source)
        slots.add(OpenDesignUploadSlot(source, modality, slotPath))
        setPath(container, path, "\$upload:${slots.size - 1}")
    }

    private fun rejectFields(kind: String, vararg present: Boolean) {
        if (present.any { it }) invalid("request contains fields that do not apply to $kind")
    }

    private fun buildImage(model: OpenDesignModel, request: OpenDesignRequest): OpenDesignPrepared {
        rejectFields(
            OpenDesignKinds.IMAGE,
            request.voice != null, request.musicLengthMs != null, request.forceInstrumental != null,
            request.loop != null, request.promptInfluence != null, request.enableLogging != null,
            request.sampleRate != null, request.speechRate != null, request.loudnessRate != null,
            request.pitchRate != null, request.languageCode != null, request.voiceSettings != null,
            request.audioParams != null, request.audioConfig != null, request.dubbingConfig != null,
            request.referenceImage != null, request.referenceAudios.isNotEmpty(), request.referenceSpeakers.isNotEmpty(),
            request.referenceVideo != null, request.dubbingVideo != null, request.separateAudio != null,
            request.include.isNotEmpty(), request.operation != null, request.imageAssetIds.isNotEmpty(),
            request.durationSeconds != null, request.generateAudio != null, request.omniReferenceTaskType != null,
            request.videoReferences.isNotEmpty(), request.audioReferences.isNotEmpty(),
            request.parameters != null,
        )
        val references = if (request.imageReferences.isEmpty()) request.references
        else (request.references + request.imageReferences.map { it.source }).distinct()
        val edits = references.isNotEmpty() || request.mask != null || request.markup != null
        if (edits && references.isEmpty() && (request.mask != null || request.markup != null)) {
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
        val slots = ArrayList<OpenDesignUploadSlot>()

        if (edits) {
            val maxImages = endpoint.maxInputImages ?: model.maxInputImages
            if (maxImages != null && references.size > maxImages) invalid("too many image references")
            if (references.isEmpty()) invalid("at least one reference image is required")
            body["images"] = references.toMutableList()
            for ((index, ref) in references.withIndex()) {
                if (!OpenDesignStrings.isAssetId(ref)) {
                    uploads.add(ref)
                    slots.add(OpenDesignUploadSlot(ref, "image", listOf("images", index)))
                }
            }
            if (request.mask != null) {
                if (!endpoint.maskMarkupSupported) invalid("model does not publish mask_asset_id")
                validateAssetIdLike(request.mask, "mask")
                body["mask_asset_id"] = request.mask
                if (!OpenDesignStrings.isAssetId(request.mask)) {
                    uploads.add(request.mask)
                    slots.add(OpenDesignUploadSlot(request.mask, "image", listOf("mask_asset_id")))
                }
            }
            if (request.markup != null) {
                if (!endpoint.maskMarkupSupported) invalid("model does not publish markup_asset_id")
                validateAssetIdLike(request.markup, "markup")
                body["markup_asset_id"] = request.markup
                if (!OpenDesignStrings.isAssetId(request.markup)) {
                    uploads.add(request.markup)
                    slots.add(OpenDesignUploadSlot(request.markup, "image", listOf("markup_asset_id")))
                }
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
            if (wireName == "output_format" || wireName == "outputFormat") {
                rejectUnsupportedImageOutputFormat(value)
            }
            options[wireName] = value
        }
        addOption("quality", request.quality)
        addOption("output_format", request.outputFormat)
        addOption("background", request.background)
        addOption("n", request.n)
        addOption("seed", request.seed)
        addOption("watermark", request.watermark)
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
        val estimated = estimateUsd(model, endpoint, body, OpenDesignKinds.IMAGE)
        return OpenDesignPrepared(
            model = model.id,
            edits = edits,
            route = endpoint.route,
            fullRoute = "POST " + endpoint.fullPath,
            body = body,
            estimatedUsd = estimated,
            price = model.price,
            uploads = uploads,
            kind = OpenDesignKinds.IMAGE,
            uploadSlots = slots,
            limits = modelLimits(model),
        )
    }

    private fun modelLimits(model: OpenDesignModel): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        model.maxFileBytes?.let { out["max_file_bytes"] = it }
        out["allowed_mime_types"] = model.allowedMimeTypes
        if (model.byModalityLimits.isNotEmpty()) out["by_modality"] = model.byModalityLimits
        return out
    }

    private fun buildVideo(model: OpenDesignModel, request: OpenDesignRequest): OpenDesignPrepared {
        val endpoint = model.requireEndpoint(false)
        rejectFields(
            OpenDesignKinds.VIDEO,
            request.mask != null, request.markup != null, request.voice != null, request.musicLengthMs != null,
            request.forceInstrumental != null, request.loop != null, request.promptInfluence != null,
            request.enableLogging != null, request.sampleRate != null, request.speechRate != null,
            request.loudnessRate != null, request.pitchRate != null, request.languageCode != null,
            request.voiceSettings != null, request.audioParams != null, request.audioConfig != null,
            request.dubbingConfig != null, request.referenceImage != null, request.referenceAudios.isNotEmpty(),
            request.referenceSpeakers.isNotEmpty(), request.referenceVideo != null, request.dubbingVideo != null,
            request.separateAudio != null, request.include.isNotEmpty(), request.operation != null,
            request.imageAssetIds.isNotEmpty(), request.parameters != null,
        )
        if (request.prompt.isBlank()) invalid("prompt must not be empty")
        val promptLength = OpenDesignStrings.codePointLength(request.prompt)
        if (promptLength < endpoint.promptMinLength.coerceAtLeast(1)) invalid("prompt must not be empty")
        if (endpoint.promptMaxLength != null && promptLength > endpoint.promptMaxLength) invalid("prompt exceeds the model prompt limit")

        val body = LinkedHashMap<String, Any?>()
        body["model"] = model.id
        body["prompt"] = request.prompt
        val uploads = ArrayList<String>()
        val slots = ArrayList<OpenDesignUploadSlot>()

        val parsedRefs = request.references.mapIndexed { index, source ->
            OpenDesignReference(source, request.referenceRoles.getOrNull(index))
        }
        val imageRefs = if (request.imageReferences.isEmpty()) parsedRefs else {
            val merged = ArrayList<OpenDesignReference>(parsedRefs)
            for (ref in request.imageReferences) {
                if (merged.none { it.source == ref.source && it.role == ref.role }) merged.add(ref)
            }
            merged
        }
        if (imageRefs.isNotEmpty()) {
            val maxImages = endpoint.maxInputImages ?: model.maxInputImages
            if (maxImages != null && imageRefs.size > maxImages) invalid("too many image references")
            val allowedRoles = schemaRoleEnum(endpoint.rawSchema)
            val list = ArrayList<Any?>()
            for ((index, ref) in imageRefs.withIndex()) {
                val role = ref.role ?: "reference"
                if (allowedRoles.isNotEmpty() && role !in allowedRoles) {
                    if (ref.role == null) {
                        invalid("model does not publish image role reference; pass { file, role } with a published role: ${allowedRoles.joinToString(", ")}")
                    }
                    invalid("model does not publish image role $role")
                }
                val item = LinkedHashMap<String, Any?>()
                item["role"] = role
                list.add(item)
                attachUpload(
                    item, listOf("asset_id"), ref.source, "image", uploads, slots,
                    slotPath = listOf("images", index, "asset_id"),
                )
            }
            body["images"] = list
        }
        if (request.videoReferences.isNotEmpty()) {
            val maxVideos = endpoint.maxInputVideos
            if (maxVideos != null && request.videoReferences.size > maxVideos) invalid("too many video references")
            val list = ArrayList<Any?>()
            for ((index, ref) in request.videoReferences.withIndex()) {
                val item = LinkedHashMap<String, Any?>()
                list.add(item)
                attachUpload(
                    item, listOf("asset_id"), ref, "video", uploads, slots,
                    slotPath = listOf("videos", index, "asset_id"),
                )
            }
            body["videos"] = list
        }
        if (request.audioReferences.isNotEmpty()) {
            val maxAudios = endpoint.maxInputAudios
            if (maxAudios != null && request.audioReferences.size > maxAudios) invalid("too many audio references")
            val list = ArrayList<Any?>()
            for ((index, ref) in request.audioReferences.withIndex()) {
                val item = LinkedHashMap<String, Any?>()
                list.add(item)
                attachUpload(
                    item, listOf("asset_id"), ref, "audio", uploads, slots,
                    slotPath = listOf("audios", index, "asset_id"),
                )
            }
            body["audios"] = list
        }
        val total = endpoint.maxTotalInputs
        if (total != null && imageRefs.size + request.videoReferences.size + request.audioReferences.size > total) {
            invalid("too many reference inputs")
        }

        request.aspectRatio?.let { body["ratio"] = it }
        request.durationSeconds?.let { body["duration"] = longNumber(it, "durationSeconds") }
        request.resolution?.let { body["resolution"] = it }
        request.generateAudio?.let { body["generate_audio"] = it }
        request.omniReferenceTaskType?.let { body["omni_reference_task_type"] = it }
        request.watermark?.let { body["watermark"] = it }
        request.outputFormat?.let { body["output_format"] = it }
        request.seed?.let { value ->
            if (OpenDesignSchema.publishedProperties(endpoint.rawSchema).containsKey("seed")) body["seed"] = value
            else invalid("model does not publish seed")
        }
        if (request.parameters != null) invalid("model does not publish parameters")
        checkCapValue(model.durations, body["duration"], "duration")
        checkCapValue(model.resolutions, body["resolution"], "resolution")
        checkCapValue(model.ratios, body["ratio"], "ratio")
        mergeTopLevelOptions(
            body = body,
            request = request,
            endpoint = endpoint,
            reserved = setOf(
                "model", "prompt", "images", "videos", "audios", "ratio", "duration", "resolution",
                "generate_audio", "omni_reference_task_type", "watermark", "output_format", "seed",
            ),
        )
        validateBody(endpoint, body)
        return OpenDesignPrepared(
            model = model.id,
            edits = false,
            route = endpoint.route,
            fullRoute = "POST " + endpoint.fullPath,
            body = body,
            estimatedUsd = estimateUsd(model, endpoint, body, OpenDesignKinds.VIDEO),
            price = model.price,
            uploads = uploads,
            kind = OpenDesignKinds.VIDEO,
            uploadSlots = slots,
            limits = modelLimits(model),
        )
    }

    private fun buildAudio(model: OpenDesignModel, kind: String, request: OpenDesignRequest): OpenDesignPrepared {
        val endpoint = model.requireEndpoint(false)
        rejectFields(
            kind,
            request.mask != null, request.markup != null, request.aspectRatio != null, request.resolution != null,
            request.size != null, request.quality != null, request.background != null, request.n != null,
            request.generateAudio != null, request.omniReferenceTaskType != null, request.watermark != null,
            request.audioConfig != null, request.dubbingConfig != null, request.referenceImage != null,
            request.referenceAudios.isNotEmpty(), request.referenceSpeakers.isNotEmpty(), request.referenceVideo != null,
            request.dubbingVideo != null, request.separateAudio != null, request.include.isNotEmpty(),
            request.operation != null, request.imageAssetIds.isNotEmpty(), request.references.isNotEmpty(),
            request.videoReferences.isNotEmpty(), request.audioReferences.isNotEmpty(),
        )
        if (request.prompt.isBlank()) invalid("prompt must not be empty")
        val promptLength = OpenDesignStrings.codePointLength(request.prompt)
        if (promptLength < endpoint.promptMinLength.coerceAtLeast(1)) invalid("prompt must not be empty")
        if (endpoint.promptMaxLength != null && promptLength > endpoint.promptMaxLength) invalid("prompt exceeds the model prompt limit")
        val body = LinkedHashMap<String, Any?>()
        body["model"] = model.id
        val parameters = LinkedHashMap<String, Any?>()
        val inputName = if (kind == OpenDesignKinds.AUDIO_MUSIC) "prompt" else "text"
        request.parameters?.let { map ->
            for ((key, value) in map) {
                if (key == inputName) invalid("duplicate option $inputName")
                parameters[key] = value
            }
        }
        parameters[inputName] = request.prompt

        val paramProps = OpenDesignParse.asMap(endpoint.parametersSchema?.get("properties")) ?: emptyMap()
        val hasAudioParams = paramProps.containsKey("audio_params")
        val audioParams = LinkedHashMap<String, Any?>()
        OpenDesignParse.asMap(parameters["audio_params"])?.let {
            audioParams.putAll(it)
            parameters.remove("audio_params")
        }
        if (request.audioParams != null) {
            for ((key, value) in request.audioParams) audioParams[key] = value
        }
        fun putAudioParam(key: String, value: Any?) {
            if (value == null) return
            val existing = audioParams[key]
            if (existing != null && !jsonEquals(existing, value)) invalid("conflicting $key")
            audioParams[key] = value
        }
        fun putParameter(key: String, value: Any?) {
            if (value == null) return
            val existing = parameters[key]
            if (existing != null && !jsonEquals(existing, value)) invalid("conflicting $key")
            parameters[key] = value
        }
        request.outputFormat?.let { format ->
            if (hasAudioParams) putAudioParam("format", format) else putParameter("output_format", format)
        }
        request.sampleRate?.let { if (hasAudioParams) putAudioParam("sample_rate", it) else putParameter("sample_rate", it) }
        request.speechRate?.let { if (hasAudioParams) putAudioParam("speech_rate", it) else putParameter("speech_rate", it) }
        request.loudnessRate?.let { if (hasAudioParams) putAudioParam("loudness_rate", it) else putParameter("loudness_rate", it) }
        request.pitchRate?.let { if (hasAudioParams) putAudioParam("pitch_rate", it) else putParameter("pitch_rate", it) }
        request.musicLengthMs?.let { putParameter("music_length_ms", it) }
        request.forceInstrumental?.let { putParameter("force_instrumental", it) }
        request.loop?.let { putParameter("loop", it) }
        request.promptInfluence?.let { putParameter("prompt_influence", it) }
        request.enableLogging?.let { putParameter("enable_logging", it) }
        request.durationSeconds?.let { putParameter("duration_seconds", it) }
        request.languageCode?.let { putParameter("language_code", it) }
        request.voiceSettings?.let { putParameter("voice_settings", it) }
        request.seed?.let { putParameter("seed", it) }
        if (audioParams.isNotEmpty()) {
            if (!hasAudioParams) invalid("model does not publish audio_params")
            parameters["audio_params"] = audioParams
        }
        val reserved = setOf("model", "prompt", "voice", "parameters", inputName)
        val incoming = LinkedHashMap<String, Any?>()
        for ((key, value) in request.directOptions) {
            if (key in reserved) invalid("use the dedicated request field for $key")
            if (value == null) {
                val published = OpenDesignSchema.publishedProperties(endpoint.parametersSchema)
                if (!published.containsKey(key)) invalid("model does not publish parameters.$key")
                continue
            }
            incoming[key] = value
        }
        for ((key, value) in request.extra) {
            if (key in reserved) invalid("use the dedicated request field for $key")
            if (incoming.containsKey(key)) invalid("duplicate option $key")
            incoming[key] = value
        }
        for ((key, value) in incoming) {
            if (parameters.containsKey(key)) invalid("duplicate option $key")
            parameters[key] = value
        }
        if (request.voice != null) {
            if (model.voices.isNotEmpty() && request.voice !in model.voices) invalid("unsupported voice")
            body["voice"] = request.voice
        } else if ("voice" in endpoint.required || (endpoint.voiceValues.isNotEmpty() && kind == OpenDesignKinds.AUDIO_SPEECH && model.voices.isNotEmpty())) {
            invalid("voice is required")
        }
        body["parameters"] = parameters
        validateBody(endpoint, body)
        return OpenDesignPrepared(
            model = model.id,
            edits = false,
            route = endpoint.route,
            fullRoute = "POST " + endpoint.fullPath,
            body = body,
            estimatedUsd = estimateUsd(model, endpoint, body, kind),
            price = model.price,
            uploads = emptyList(),
            kind = kind,
            uploadSlots = emptyList(),
            limits = modelLimits(model),
        )
    }

    private fun buildAudioGeneration(model: OpenDesignModel, request: OpenDesignRequest): OpenDesignPrepared {
        val endpoint = model.requireEndpoint(false)
        rejectFields(
            OpenDesignKinds.AUDIO_GENERATIONS,
            request.mask != null, request.markup != null, request.aspectRatio != null, request.resolution != null,
            request.size != null, request.quality != null, request.background != null, request.n != null,
            request.seed != null, request.generateAudio != null, request.omniReferenceTaskType != null,
            request.watermark != null, request.voice != null, request.musicLengthMs != null,
            request.forceInstrumental != null, request.loop != null, request.promptInfluence != null,
            request.enableLogging != null, request.sampleRate != null, request.speechRate != null,
            request.loudnessRate != null, request.pitchRate != null, request.languageCode != null,
            request.voiceSettings != null, request.audioParams != null, request.durationSeconds != null,
            request.references.isNotEmpty(), request.videoReferences.isNotEmpty(), request.audioReferences.isNotEmpty(),
            request.operation != null, request.imageAssetIds.isNotEmpty(),
        )
        val body = LinkedHashMap<String, Any?>()
        body["model"] = model.id
        val uploads = ArrayList<String>()
        val slots = ArrayList<OpenDesignUploadSlot>()
        val prompt = request.prompt
        val dubbing = request.dubbingVideo
        val separate = request.separateAudio
        val referenceImage = request.referenceImage
        val referenceAudios = request.referenceAudios
        val referenceSpeakers = request.referenceSpeakers
        val referenceVideo = request.referenceVideo
        val outputFormat = request.outputFormat
        val include = request.include
        val audioConfig = request.audioConfig
        val dubbingConfig = request.dubbingConfig
        val params = request.parameters

        if (dubbing != null && prompt.isNotBlank()) invalid("dubbingVideo does not accept a prompt")
        if (dubbing == null && prompt.isBlank()) invalid("prompt is required unless dubbingVideo is set")
        if (prompt.isNotBlank()) {
            val len = OpenDesignStrings.codePointLength(prompt)
            if (len < 1) invalid("prompt must not be empty")
            if (endpoint.promptMaxLength != null && len > endpoint.promptMaxLength) invalid("prompt exceeds the model prompt limit")
        }
        val rates = listOf("speech_rate", "loudness_rate", "pitch_rate").filter { audioConfig?.containsKey(it) == true }
        if (dubbing != null) {
            val conflicts = listOfNotNull(
                referenceImage?.let { "referenceImage" },
                referenceAudios.takeIf { it.isNotEmpty() }?.let { "referenceAudios" },
                referenceSpeakers.takeIf { it.isNotEmpty() }?.let { "referenceSpeakers" },
                referenceVideo?.let { "referenceVideo" },
                separate?.let { "separateAudio" },
            )
            if (conflicts.isNotEmpty()) invalid("dubbingVideo cannot be combined with ${conflicts.joinToString(", ")}")
            val target = OpenDesignParse.asString(dubbingConfig?.get("target_language"))
            if (target == null) invalid("dubbingVideo requires dubbing_config.target_language")
            if (rates.isNotEmpty()) invalid("dubbingVideo does not accept audio_config.${rates.joinToString(", audio_config.")}")
        } else {
            if (separate != null) {
                val conflicts = listOfNotNull(
                    referenceImage?.let { "referenceImage" },
                    referenceAudios.takeIf { it.isNotEmpty() }?.let { "referenceAudios" },
                    referenceSpeakers.takeIf { it.isNotEmpty() }?.let { "referenceSpeakers" },
                    referenceVideo?.let { "referenceVideo" },
                )
                if (conflicts.isNotEmpty()) invalid("separateAudio cannot be combined with ${conflicts.joinToString(", ")}")
                if (rates.isNotEmpty()) invalid("separateAudio does not accept audio_config.${rates.joinToString(", audio_config.")}")
            }
            if (referenceImage != null) {
                val conflicts = listOfNotNull(
                    referenceAudios.takeIf { it.isNotEmpty() }?.let { "referenceAudios" },
                    referenceSpeakers.takeIf { it.isNotEmpty() }?.let { "referenceSpeakers" },
                    referenceVideo?.let { "referenceVideo" },
                )
                if (conflicts.isNotEmpty()) invalid("referenceImage cannot be combined with ${conflicts.joinToString(", ")}")
            }
        }
        val maxVoiceRefs = OpenDesignParse.asInt(model.capabilities["max_voice_references"])
        if (maxVoiceRefs != null && referenceAudios.size + referenceSpeakers.size > maxVoiceRefs) {
            invalid("referenceAudios plus referenceSpeakers exceed the model's $maxVoiceRefs voice references")
        }
        if (dubbingConfig?.containsKey("glossaries") == true && dubbingConfig.containsKey("custom_subtitle")) {
            invalid("dubbing_config.glossaries and dubbing_config.custom_subtitle are mutually exclusive")
        }
        val sampleRate = audioConfig?.get("sample_rate")
        if (outputFormat == "ogg_opus" && sampleRate != null && OpenDesignParse.asLong(sampleRate) != 48000L) {
            invalid("outputFormat ogg_opus requires audio_config.sample_rate 48000")
        }
        val wireFields = setOf(
            "model", "prompt", "reference_image_asset_id", "reference_audio_asset_ids", "reference_speakers",
            "reference_video_asset_id", "dubbing_video_asset_id", "separate_audio_asset_id", "output_format",
            "include", "audio_config", "dubbing_config", "parameters",
        )
        val extra = LinkedHashMap<String, Any?>()
        for ((key, value) in request.directOptions) {
            if (key in wireFields) invalid("extra.$key conflicts with the named parameter; use $key")
            if (value == null) {
                val published = OpenDesignSchema.publishedProperties(endpoint.rawSchema)
                if (!published.containsKey(key)) invalid("model does not publish $key")
                continue
            }
            extra[key] = value
        }
        for ((key, value) in request.extra) {
            if (key in wireFields) invalid("extra.$key conflicts with the named parameter; use $key")
            if (extra.containsKey(key)) invalid("duplicate option $key")
            extra[key] = value
        }
        for ((key, value) in extra) body[key] = value
        if (prompt.isNotBlank()) body["prompt"] = prompt
        if (referenceImage != null) {
            body["reference_image_asset_id"] = ""
            attachUpload(body, listOf("reference_image_asset_id"), referenceImage, "image", uploads, slots)
        }
        if (referenceAudios.isNotEmpty()) {
            val arr = ArrayList<Any?>()
            body["reference_audio_asset_ids"] = arr
            for ((index, ref) in referenceAudios.withIndex()) {
                arr.add("")
                attachUploadArray(arr, index, ref, "audio", uploads, slots)
            }
        }
        if (referenceSpeakers.isNotEmpty()) body["reference_speakers"] = referenceSpeakers.toList()
        if (referenceVideo != null) {
            body["reference_video_asset_id"] = ""
            attachUpload(body, listOf("reference_video_asset_id"), referenceVideo, "video", uploads, slots)
        }
        if (dubbing != null) {
            body["dubbing_video_asset_id"] = ""
            attachUpload(body, listOf("dubbing_video_asset_id"), dubbing, "video", uploads, slots)
        }
        if (separate != null) {
            body["separate_audio_asset_id"] = ""
            attachUpload(body, listOf("separate_audio_asset_id"), separate, "audio", uploads, slots)
        }
        if (outputFormat != null) body["output_format"] = outputFormat
        if (include.isNotEmpty()) body["include"] = include.toList()
        if (audioConfig != null) body["audio_config"] = audioConfig
        if (dubbingConfig != null) body["dubbing_config"] = dubbingConfig
        if (params != null) body["parameters"] = params
        validateBody(endpoint, body)
        return OpenDesignPrepared(
            model = model.id,
            edits = false,
            route = endpoint.route,
            fullRoute = "POST " + endpoint.fullPath,
            body = body,
            estimatedUsd = estimateUsd(model, endpoint, body, OpenDesignKinds.AUDIO_GENERATIONS),
            price = model.price,
            uploads = uploads,
            kind = OpenDesignKinds.AUDIO_GENERATIONS,
            uploadSlots = slots,
            limits = modelLimits(model),
        )
    }

    private fun attachUploadArray(
        arr: ArrayList<Any?>,
        index: Int,
        source: String,
        modality: String,
        uploads: ArrayList<String>,
        slots: ArrayList<OpenDesignUploadSlot>,
    ) {
        if (OpenDesignStrings.isAssetId(source)) {
            arr[index] = source
            return
        }
        uploads.add(source)
        slots.add(OpenDesignUploadSlot(source, modality, listOf("reference_audio_asset_ids", index)))
        arr[index] = "\$upload:${slots.size - 1}"
    }

    private fun buildSpatial(kind: String, model: OpenDesignModel, request: OpenDesignRequest): OpenDesignPrepared {
        val endpoint = model.requireEndpoint(false)
        rejectFields(
            kind,
            request.mask != null, request.markup != null, request.aspectRatio != null, request.resolution != null,
            request.size != null, request.quality != null, request.background != null, request.n != null,
            request.seed != null, request.generateAudio != null, request.omniReferenceTaskType != null,
            request.watermark != null, request.voice != null, request.musicLengthMs != null,
            request.forceInstrumental != null, request.loop != null, request.promptInfluence != null,
            request.enableLogging != null, request.sampleRate != null, request.speechRate != null,
            request.loudnessRate != null, request.pitchRate != null, request.languageCode != null,
            request.voiceSettings != null, request.audioParams != null, request.audioConfig != null,
            request.dubbingConfig != null, request.referenceImage != null, request.referenceAudios.isNotEmpty(),
            request.referenceSpeakers.isNotEmpty(), request.referenceVideo != null, request.dubbingVideo != null,
            request.separateAudio != null, request.include.isNotEmpty(), request.outputFormat != null,
            request.durationSeconds != null, request.videoReferences.isNotEmpty(), request.audioReferences.isNotEmpty(),
        )
        val operation = request.operation ?: invalid("operation is required")
        if (operation.isBlank() || operation.length > 256 || operation.any { it.isISOControl() || it.isWhitespace() }) {
            invalid("operation is invalid")
        }
        val nativePath = operation.startsWith("/")
        if (nativePath && operation.split('/').any { it == ".." }) invalid("operation is invalid")
        val body = LinkedHashMap<String, Any?>()
        body["model"] = model.id
        body["operation"] = operation
        val uploads = ArrayList<String>()
        val slots = ArrayList<OpenDesignUploadSlot>()
        if (request.prompt.isNotBlank()) {
            val len = OpenDesignStrings.codePointLength(request.prompt)
            if (endpoint.promptMaxLength != null && len > endpoint.promptMaxLength) invalid("prompt exceeds the model prompt limit")
            body["prompt"] = request.prompt
        }
        val imageIds = (request.imageAssetIds + request.references).distinct()
        if (imageIds.isNotEmpty()) {
            val maxImages = endpoint.maxInputImages ?: model.maxInputImages
            if (maxImages != null && imageIds.size > maxImages) invalid("too many image references")
            val list = ArrayList<Any?>()
            for (ref in imageIds) {
                val index = list.size
                list.add("")
                if (OpenDesignStrings.isAssetId(ref)) {
                    list[index] = ref
                } else {
                    uploads.add(ref)
                    slots.add(OpenDesignUploadSlot(ref, "image", listOf("image_asset_ids", index)))
                    list[index] = "\$upload:${slots.size - 1}"
                }
            }
            body["image_asset_ids"] = list
        }
        val reserved = setOf("model", "operation", "prompt", "image_asset_ids", "parameters")
        val incoming = LinkedHashMap<String, Any?>()
        for ((key, value) in request.directOptions) {
            if (key in reserved) invalid("use the dedicated request field for $key")
            if (value == null) {
                val published = OpenDesignSchema.publishedProperties(endpoint.rawSchema)
                if (!published.containsKey(key)) invalid("model does not publish $key")
                continue
            }
            incoming[key] = value
        }
        for ((key, value) in request.extra) {
            if (key in reserved) invalid("use the dedicated request field for $key")
            if (incoming.containsKey(key)) invalid("duplicate option $key")
            incoming[key] = value
        }
        for ((key, value) in incoming) {
            if (body.containsKey(key)) invalid("duplicate option $key")
            body[key] = value
        }
        if (request.parameters != null) body["parameters"] = request.parameters
        validateBody(endpoint, body, nativeOperation = nativePath)
        return OpenDesignPrepared(
            model = model.id,
            edits = false,
            route = endpoint.route,
            fullRoute = "POST " + endpoint.fullPath,
            body = body,
            estimatedUsd = estimateUsd(model, endpoint, body, kind),
            price = model.price,
            uploads = uploads,
            kind = kind,
            uploadSlots = slots,
            limits = modelLimits(model),
        )
    }

    private fun mergeTopLevelOptions(
        body: LinkedHashMap<String, Any?>,
        request: OpenDesignRequest,
        endpoint: OpenDesignEndpointSchema,
        reserved: Set<String>,
    ) {
        val incoming = LinkedHashMap<String, Any?>()
        request.quality?.let { incoming["quality"] = it }
        request.background?.let { incoming["background"] = it }
        request.n?.let { incoming["n"] = it }
        if (request.size != null) incoming["size"] = request.size
        for ((key, value) in request.directOptions) {
            if (key in reserved) invalid("use the dedicated request field for $key")
            if (value == null) {
                val published = OpenDesignSchema.publishedProperties(endpoint.rawSchema)
                if (!published.containsKey(key)) invalid("model does not publish $key")
                continue
            }
            if (incoming.containsKey(key)) invalid("duplicate option $key")
            incoming[key] = value
        }
        for ((key, value) in request.extra) {
            if (key in reserved) invalid("use the dedicated request field for $key")
            if (incoming.containsKey(key)) invalid("duplicate option $key")
            incoming[key] = value
        }
        for ((key, value) in incoming) {
            if (body.containsKey(key)) invalid("duplicate option $key")
            body[key] = value
        }
    }

    private fun validateBody(endpoint: OpenDesignEndpointSchema, body: Map<String, Any?>, nativeOperation: Boolean = false) {
        val schema = endpoint.rawSchema ?: return
        OpenDesignSchema.assertPublished(schema, body)
        val effective = if (nativeOperation) schemaWithoutOperationEnum(schema) else schema
        if (!OpenDesignSchema.matches(effective, body)) {
            invalid("request does not satisfy the selected model's input schema")
        }
        OpenDesignSidecar.assertSafeProvenance(body)
    }

    private fun schemaWithoutOperationEnum(schema: Map<String, Any?>): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>(schema)
        val props = LinkedHashMap<String, Any?>()
        OpenDesignParse.asMap(schema["properties"])?.let { props.putAll(it) }
        val operation = LinkedHashMap<String, Any?>()
        OpenDesignParse.asMap(props["operation"])?.let { operation.putAll(it) }
        operation.remove("enum")
        operation.remove("const")
        props["operation"] = operation
        out["properties"] = props
        return out
    }

    private fun schemaRoleEnum(schema: Map<String, Any?>?): List<String> {
        val props = OpenDesignParse.asMap(schema?.get("properties")) ?: return emptyList()
        val images = OpenDesignParse.asMap(props["images"]) ?: return emptyList()
        val items = OpenDesignParse.asMap(images["items"]) ?: return emptyList()
        val itemProps = OpenDesignParse.asMap(items["properties"]) ?: return emptyList()
        val role = OpenDesignParse.asMap(itemProps["role"]) ?: return emptyList()
        return OpenDesignParse.stringList(role["enum"]) ?: emptyList()
    }

    private fun checkCapValue(allowed: List<Any?>, value: Any?, name: String) {
        if (value == null || allowed.isEmpty()) return
        if (allowed.none { jsonEquals(it, value) }) invalid("unsupported model $name")
    }

    private fun longNumber(value: Any, field: String): Long {
        val n = OpenDesignParse.asLong(value) ?: invalid("$field must be an integer")
        return n
    }

    private fun validateAssetIdLike(raw: String, name: String) = validateLocalPath(raw, name, 180)

    private fun rejectUnsupportedImageOutputFormat(value: Any?) {
        val text = value as? String ?: return
        val normalized = text.trim().lowercase(Locale.ROOT)
        if (normalized == "gif" || normalized == "svg") {
            invalid("unsupported output_format (png, jpeg or webp required)")
        }
    }

    private fun parseRateFromDisplay(display: String?): Double? {
        val match = displayRateRegex.find(display ?: return null) ?: return null
        return match.groupValues[1].toDoubleOrNull()
    }

    private data class ImagePixelTiers(
        val upTo: List<Pair<Long, Double>>,
        val above: Double?,
    )

    private val imageResolutionPixels = mapOf(
        "1k" to 1024L * 1024L,
        "1.5k" to 1536L * 1536L,
        "2k" to 2048L * 2048L,
        "3k" to 3072L * 3072L,
        "4k" to 4096L * 4096L,
        "8k" to 8192L * 8192L,
    )

    private fun effectiveImageCount(body: Map<String, Any?>, endpoint: OpenDesignEndpointSchema): Double {
        val raw = body["n"] ?: endpoint.options["n"]?.takeIf { it.hasDefault }?.defaultValue
        val number = (raw as? Number)?.toDouble() ?: return 1.0
        if (!number.isFinite()) return 1.0
        return number.toLong().coerceAtLeast(1L).toDouble()
    }

    private fun parsePixelTiers(tiers: List<OpenDesignPriceTier>): ImagePixelTiers? {
        val upTo = ArrayList<Pair<Long, Double>>()
        var above: Double? = null
        var matched = false
        for (tier in tiers) {
            val label = tier.label.trim()
            val match = upToRegex.matchEntire(label)
            if (match != null) {
                val limit = match.groupValues[1].replace(",", "").replace("_", "").toLongOrNull() ?: continue
                upTo.add(limit to tier.usd)
                matched = true
            } else if (label.equals("above", ignoreCase = true)) {
                above = tier.usd
                matched = true
            }
        }
        if (!matched) return null
        return ImagePixelTiers(upTo.sortedBy { it.first }, above)
    }

    private fun outputPixels(resolution: String?): Long? {
        val res = resolution?.trim()?.lowercase(Locale.ROOT) ?: return null
        val known = imageResolutionPixels[res]
        if (known != null) return known
        val match = kiloEdgeRegex.matchEntire(res) ?: return null
        val edge = match.groupValues[1].toDoubleOrNull()?.times(1024.0) ?: return null
        if (!edge.isFinite() || edge <= 0.0) return null
        return (edge * edge).toLong()
    }

    private fun selectPixelTier(tiers: ImagePixelTiers, pixels: Long): Double? {
        tiers.upTo.firstOrNull { it.first >= pixels }?.let { return it.second }
        return tiers.above
    }

    private fun estimateImageUsd(
        model: OpenDesignModel,
        endpoint: OpenDesignEndpointSchema,
        body: Map<String, Any?>,
    ): Double? {
        val n = effectiveImageCount(body, endpoint)
        if (model.priceTiers.isNotEmpty()) {
            val quality = (body["quality"] as? String)
                ?: (endpoint.options["quality"]?.takeIf { it.hasDefault }?.defaultValue as? String)
            if (quality != null) {
                model.priceTiers.firstOrNull { it.label.equals(quality, ignoreCase = true) }
                    ?.let { return it.usd * n }
            }
            val output = OpenDesignParse.asMap(body["output"])
            val resolution = (output?.get("resolution") as? String)
                ?: (body["size"] as? String)
                ?: model.defaultPairFor(false)?.resolution
            if (resolution != null) {
                model.priceTiers.firstOrNull { it.label.equals(resolution, ignoreCase = true) }
                    ?.let { return it.usd * n }
            }
            val pixelTiers = parsePixelTiers(model.priceTiers)
            if (pixelTiers != null) {
                val pixels = outputPixels(resolution)
                if (pixels != null) {
                    selectPixelTier(pixelTiers, pixels)?.let { return it * n }
                }
            }
            if (model.priceTiers.size == 1) return model.priceTiers[0].usd * n
        }
        val display = model.price ?: return null
        val fixed = fixedPriceRegex.find(display.trim()) ?: return null
        return fixed.groupValues[1].toDoubleOrNull()?.times(n)
    }

    private fun estimateUsd(
        model: OpenDesignModel,
        endpoint: OpenDesignEndpointSchema,
        body: Map<String, Any?>,
        kind: String,
    ): Double? {
        if (kind == OpenDesignKinds.IMAGE) return estimateImageUsd(model, endpoint, body)
        val unit = model.priceUnit?.lowercase(Locale.ROOT) ?: ""
        val display = model.price
        if (kind == OpenDesignKinds.VIDEO) {
            val perSecond = unit == "per_second" || display?.contains("/ second") == true
            if (!perSecond) return null
            val resolution = (body["resolution"] as? String) ?: model.resolutions.firstOrNull()
            val rate = model.priceTiers.firstOrNull { it.label.equals(resolution, ignoreCase = true) }?.usd
                ?: model.priceTiers.singleOrNull()?.usd
                ?: return null
            val duration = (body["duration"] as? Number)?.toDouble()
                ?: (endpoint.options["duration"]?.defaultValue as? Number)?.toDouble()
                ?: return null
            return rate * duration
        }
        if (kind == OpenDesignKinds.AUDIO_SPEECH) {
            val perKChar = unit == "per_1000_characters" || display?.contains("1K char") == true
            if (!perKChar) return null
            val rate = parseRateFromDisplay(display) ?: return null
            val parameters = OpenDesignParse.asMap(body["parameters"])
            val text = (parameters?.get("text") as? String) ?: (body["prompt"] as? String) ?: return null
            val chars = OpenDesignStrings.codePointLength(text)
            if (chars <= 0) return null
            return rate * chars / 1000.0
        }
        if (kind == OpenDesignKinds.AUDIO_MUSIC) {
            val perMinute = unit == "per_audio_minute" || display?.contains("/ minute") == true
            if (!perMinute) return null
            val rate = parseRateFromDisplay(display) ?: return null
            val parameters = OpenDesignParse.asMap(body["parameters"])
            val lengthMs = (parameters?.get("music_length_ms") as? Number)?.toDouble() ?: return null
            return rate * lengthMs / 60_000.0
        }
        if (kind == OpenDesignKinds.AUDIO_GENERATIONS) {
            val perMinute = unit == "per_audio_minute" || display?.contains("/ minute") == true
            if (!perMinute) return null
            val mode = when {
                body.containsKey("dubbing_video_asset_id") -> "dubbing_video"
                body.containsKey("reference_video_asset_id") -> "reference_video"
                body.containsKey("separate_audio_asset_id") -> "separate_audio"
                else -> "default"
            }
            val rate = model.priceTiers.firstOrNull { it.label.equals(mode, ignoreCase = true) }?.usd
                ?: model.priceTiers.firstOrNull { it.label.equals("default", ignoreCase = true) }?.usd
                ?: model.priceTiers.firstOrNull()?.usd
                ?: parseRateFromDisplay(display)
                ?: return null
            // Seed Audio publishes per-minute pricing without a duration parameter; estimate one
            // minute so budget checks are fail-closed on a real number instead of null.
            return rate
        }
        if (kind == OpenDesignKinds.THREE_D || kind == OpenDesignKinds.WORLD) {
            val perTask = unit == "per_task" || display?.contains("/ task") == true
            if (!perTask) return null
            return parseRateFromDisplay(display)
        }
        return null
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
            val url = OpenDesignParse.asString(asset["url"]) ?: ""
            if (containsSecret(url, apiKey)) invalid("input contains the active credential")
            val assetId = OpenDesignParse.asString(asset["asset_id"])?.also { id ->
                if (!Regex("^[A-Za-z0-9_-]{1,180}$").matches(id)) return@forEach
                if (containsSecret(id, apiKey)) invalid("input contains the active credential")
            }
            if (url.isEmpty() && assetId == null) return@forEach
            assets.add(
                OpenDesignTaskAsset(
                    url = url,
                    mimeType = OpenDesignParse.asString(asset["mime_type"]),
                    expiresInSeconds = OpenDesignParse.asInt(asset["url_expires_in_seconds"]),
                    assetId = assetId,
                ),
            )
        }
        val artifacts = ArrayList<String>()
        OpenDesignParse.asList(root["artifacts"])?.forEach { entry ->
            val name = when (entry) {
                is String -> entry
                is Map<*, *> -> OpenDesignParse.asString(OpenDesignParse.asMap(entry)?.get("name"))
                else -> null
            } ?: return@forEach
            if (!safeNameRegex.matches(name) || name.contains("..")) return@forEach
            if (containsSecret(name, apiKey)) invalid("input contains the active credential")
            if (name !in artifacts) artifacts.add(name)
        }
        return OpenDesignTask(
            taskId = expectedTaskId ?: (echo as? String),
            status = status,
            assets = assets,
            error = error,
            artifacts = artifacts,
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

    /** One file of a finished task always gets the same id, so a retry finds what was stored before a download failed. */
    fun taskGenerationId(taskId: String, index: Int): String =
        OpenDesignHashes.sha256Hex("$taskId#$index".toByteArray(Charsets.UTF_8))
            .let { "${it.substring(0, 8)}-${it.substring(8, 12)}-${it.substring(12, 16)}-${it.substring(16, 20)}-${it.substring(20, 32)}" }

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
            "mp4", "video/mp4" -> "mp4"
            "mov", "video/quicktime" -> "mov"
            "webm", "video/webm" -> "webm"
            "wav", "audio/wav", "audio/x-wav", "audio/wave" -> "wav"
            "mp3", "audio/mpeg", "audio/mp3" -> "mp3"
            "ogg", "opus", "audio/ogg", "audio/opus" -> "ogg"
            "pcm", "audio/pcm", "audio/l16" -> "pcm"
            "aac", "audio/aac" -> "aac"
            "flac", "audio/flac" -> "flac"
            "glb", "model/gltf-binary" -> "glb"
            "gltf", "model/gltf+json" -> "gltf"
            "obj", "model/obj" -> "obj"
            "fbx", "model/fbx" -> "fbx"
            "stl", "model/stl" -> "stl"
            "usdz", "model/vnd.usdz+zip" -> "usdz"
            "zip", "application/zip" -> "zip"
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
    private val safeTokenRegex = Regex("^[a-z][a-z0-9_]{0,31}$")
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
        if (input.kind !in setOf("image", "video", "audio", "asset")) invalid("invalid provenance kind")
        if (input.prompt.isBlank() && input.kind == "image" && input.role != "last_frame") invalid("invalid provenance prompt")
        if (input.role.isBlank() || input.role.length > 64) invalid("invalid provenance role")
        if (input.platform != null && (input.platform.isBlank() || input.platform.length > 64 || !Regex("^[A-Za-z0-9._-]+$").matches(input.platform))) {
            invalid("invalid provenance platform")
        }
        if (input.durationSeconds != null && (!input.durationSeconds.isFinite() || input.durationSeconds <= 0.0)) {
            invalid("invalid provenance duration")
        }
        if (!safeTokenRegex.matches(input.provider)) invalid("invalid provenance provider")
        if (input.source != null && !safeTokenRegex.matches(input.source)) invalid("invalid provenance source")
        val outputName = OpenDesignWire.validateOutputName(input.output.name)
        val sha = input.output.sha256
        if (!sha256Regex.matches(sha)) invalid("invalid provenance sha256")
        if (input.output.bytes <= 0L) invalid("invalid provenance bytes")
        if (input.output.width != null && input.output.width <= 0) invalid("invalid provenance width")
        if (input.output.height != null && input.output.height <= 0) invalid("invalid provenance height")
        if (input.output.durationSeconds != null && (!input.output.durationSeconds.isFinite() || input.output.durationSeconds <= 0.0)) {
            invalid("invalid provenance duration")
        }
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
        request["duration_seconds"] = input.durationSeconds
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
            "kind" to input.kind,
            "role" to input.role,
            "platform" to input.platform,
            "provider" to input.provider,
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
        if (input.source != null) record["source"] = input.source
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
