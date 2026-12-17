package dev.rosebutton.apk.bridge

enum class SettingsSecret {
    OPEN_DESIGN_API_KEY,
    HOST_RELAY_TOKEN,
}

/**
 * Storage boundary for `rosebutton.settings.v1`. Public fields are plain strings; secrets MUST be
 * stored encrypted by the Android adapter (Keystore AES-256-GCM) and never in plain SharedPreferences.
 * Passing null to [writeSecret] clears the stored secret. Decrypt failures should return null
 * (fail closed) or throw; the store treats unreadable secrets as absent.
 */
interface SettingsBackend {
    fun read(key: String): String?
    fun write(key: String, value: String?)
    fun readSecret(secret: SettingsSecret): String?
    fun writeSecret(secret: SettingsSecret, value: String?)
}

/** Non-secret view plus in-memory secrets; never serialized as a whole and redacted in toString. */
class SettingsValues(
    val openDesignBaseUrl: String = Settings.DEFAULT_OPEN_DESIGN_BASE_URL,
    val openDesignModel: String = Settings.DEFAULT_OPEN_DESIGN_MODEL,
    val openDesignApiKey: String = "",
    val hostRelayUrl: String = Settings.DEFAULT_HOST_RELAY_URL,
    val hostRelayToken: String = "",
    val localModelUrl: String = Settings.DEFAULT_LOCAL_MODEL_URL,
    val probeTimeoutMs: Int = Settings.DEFAULT_PROBE_TIMEOUT_MS,
) {
    val hasApiKey: Boolean get() = openDesignApiKey.isNotEmpty()
    val hasRelayToken: Boolean get() = hostRelayToken.isNotEmpty()

    override fun toString(): String =
        "SettingsValues(openDesignBaseUrl=$openDesignBaseUrl, openDesignModel=$openDesignModel, " +
            "hostRelayUrl=$hostRelayUrl, localModelUrl=$localModelUrl, probeTimeoutMs=$probeTimeoutMs, " +
            "hasApiKey=$hasApiKey, hasRelayToken=$hasRelayToken)"
}

object Settings {
    const val SCHEMA = "rosebutton.settings.v1"
    const val DEFAULT_OPEN_DESIGN_BASE_URL = OpenDesignUrls.DEFAULT_MEDIA_BASE_URL
    const val DEFAULT_OPEN_DESIGN_MODEL = OpenDesignUrls.DEFAULT_OPEN_DESIGN_MODEL
    const val DEFAULT_HOST_RELAY_URL = OpenDesignUrls.DEFAULT_HOST_RELAY_URL
    const val DEFAULT_LOCAL_MODEL_URL = ""
    const val DEFAULT_PROBE_TIMEOUT_MS = 2000
    const val MIN_PROBE_TIMEOUT_MS = 500
    const val MAX_PROBE_TIMEOUT_MS = 5000

    const val KEY_OPEN_DESIGN_BASE_URL = "openDesign.baseUrl"
    const val KEY_OPEN_DESIGN_MODEL = "openDesign.model"
    const val KEY_HOST_RELAY_URL = "hostRelay.url"
    const val KEY_LOCAL_MODEL_URL = "localModel.url"
    const val KEY_PROBE_TIMEOUT_MS = "probeTimeoutMs"

    private val modelIdRegex = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

    fun clampProbeTimeout(value: Long): Int =
        value.coerceIn(MIN_PROBE_TIMEOUT_MS.toLong(), MAX_PROBE_TIMEOUT_MS.toLong()).toInt()

    fun validateModel(raw: String): String {
        if (!modelIdRegex.matches(raw)) invalid("openDesign.model is not a valid model id")
        return raw
    }

    fun validateSecret(raw: String, field: String): String {
        if (raw.isEmpty()) return raw
        if (raw.length > 4096) invalid("$field is too long")
        if (raw.any { it.isWhitespace() || it.isISOControl() }) invalid("$field contains invalid characters")
        return raw
    }

    /** Exact sanitized `rosebutton.settings.v1` response; secret values are never included. */
    fun sanitizeSettings(values: SettingsValues): LinkedHashMap<String, Any?> = sanitize(values)

    /** Exact sanitized `rosebutton.settings.v1` response; secret values are never included. */
    fun sanitize(values: SettingsValues): LinkedHashMap<String, Any?> = Json.obj(
        "ok" to true,
        "schema" to SCHEMA,
        "openDesign" to Json.obj(
            "baseUrl" to values.openDesignBaseUrl,
            "model" to values.openDesignModel,
            "hasApiKey" to values.hasApiKey,
        ),
        "hostRelay" to Json.obj(
            "url" to values.hostRelayUrl,
            "hasToken" to values.hasRelayToken,
        ),
        "localModel" to Json.obj(
            "url" to values.localModelUrl,
        ),
        "probeTimeoutMs" to values.probeTimeoutMs,
    )
}

class SettingsStore(private val backend: SettingsBackend) {
    @Synchronized
    fun load(): SettingsValues {
        val baseUrl = safePublic(Settings.KEY_OPEN_DESIGN_BASE_URL)?.let { stored ->
            runCatching { OpenDesignUrls.validateBaseUrl(stored, "openDesign.baseUrl") }.getOrNull()
        } ?: Settings.DEFAULT_OPEN_DESIGN_BASE_URL
        val model = safePublic(Settings.KEY_OPEN_DESIGN_MODEL)?.let { stored ->
            stored.takeIf { Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$").matches(it) }
        } ?: Settings.DEFAULT_OPEN_DESIGN_MODEL
        val relayUrl = safePublic(Settings.KEY_HOST_RELAY_URL)?.let { stored ->
            runCatching { OpenDesignUrls.validateBaseUrl(stored, "hostRelay.url") }.getOrNull()
        } ?: Settings.DEFAULT_HOST_RELAY_URL
        val localModelUrl = safePublic(Settings.KEY_LOCAL_MODEL_URL)?.let { stored ->
            if (stored.isEmpty()) "" else runCatching { OpenDesignUrls.validateBaseUrl(stored, "localModel.url") }.getOrNull()
        } ?: Settings.DEFAULT_LOCAL_MODEL_URL
        val probeTimeout = safePublic(Settings.KEY_PROBE_TIMEOUT_MS)?.toLongOrNull()?.let { Settings.clampProbeTimeout(it) }
            ?: Settings.DEFAULT_PROBE_TIMEOUT_MS
        val apiKey = safeSecret(SettingsSecret.OPEN_DESIGN_API_KEY)?.let {
            runCatching { Settings.validateSecret(it, "openDesign.apiKey") }.getOrNull()
        } ?: ""
        val relayToken = safeSecret(SettingsSecret.HOST_RELAY_TOKEN)?.let {
            runCatching { Settings.validateSecret(it, "hostRelay.token") }.getOrNull()
        } ?: ""
        return SettingsValues(
            openDesignBaseUrl = baseUrl,
            openDesignModel = model,
            openDesignApiKey = apiKey,
            hostRelayUrl = relayUrl,
            hostRelayToken = relayToken,
            localModelUrl = localModelUrl,
            probeTimeoutMs = probeTimeout,
        )
    }

    fun response(): LinkedHashMap<String, Any?> = Settings.sanitize(load())

    fun responseJson(): String = Json.stringify(response())

    /** Persists a validated partial save; returns the sanitized response or `{ok:false,code,message}`. */
    fun save(json: String?): LinkedHashMap<String, Any?> = try {
        val updated = saveOrThrow(json)
        Settings.sanitize(updated)
    } catch (e: OpenDesignException) {
        Json.obj(
            "ok" to false,
            "code" to OpenDesignCodes.jsCode(e.code),
            "message" to (e.message ?: "invalid settings"),
        )
    } catch (_: RuntimeException) {
        Json.obj(
            "ok" to false,
            "code" to "E_STORAGE",
            "message" to "could not persist settings",
        )
    }

    /**
     * Validates the full partial JSON before writing anything, then persists changed fields.
     * Omitted or null secrets keep the stored value; `""` clears the secret; non-empty replaces it.
     */
    @Synchronized
    fun saveOrThrow(json: String?): SettingsValues {
        if (json == null) invalid("settings must be a JSON object")
        val root = try {
            OpenDesignJson.parseObject(json)
        } catch (_: OpenDesignJson.ParseException) {
            invalid("invalid settings JSON")
        }
        val current = load()
        var baseUrl = current.openDesignBaseUrl
        var model = current.openDesignModel
        var apiKey = current.openDesignApiKey
        var relayUrl = current.hostRelayUrl
        var relayToken = current.hostRelayToken
        var localModelUrl = current.localModelUrl
        var probeTimeoutMs = current.probeTimeoutMs

        var apiKeyChanged = false
        var relayTokenChanged = false

        for (key in root.keys) {
            when (key) {
                "openDesign", "hostRelay", "localModel", "probeTimeoutMs", "ok", "schema" -> Unit
                else -> invalid("unknown settings field")
            }
        }
        root["schema"]?.let { schema ->
            if (schema !is String || schema != Settings.SCHEMA) invalid("unsupported settings schema")
        }

        root["openDesign"]?.let { value ->
            val map = OpenDesignParse.asMap(value) ?: invalid("openDesign must be an object")
            for (key in map.keys) {
                when (key) {
                    "baseUrl", "model", "apiKey", "hasApiKey" -> Unit
                    else -> invalid("unknown openDesign settings field")
                }
            }
            map["baseUrl"]?.let { v ->
                val s = v as? String ?: invalid("openDesign.baseUrl must be a string")
                baseUrl = OpenDesignUrls.validateBaseUrl(s, "openDesign.baseUrl")
            }
            map["model"]?.let { v ->
                val s = v as? String ?: invalid("openDesign.model must be a string")
                model = Settings.validateModel(s)
            }
            if (map.containsKey("apiKey")) {
                val v = map["apiKey"]
                if (v != null) {
                    val s = v as? String ?: invalid("openDesign.apiKey must be a string")
                    if (s.isEmpty()) {
                        // Explicit clear must reach the backend even when the prior read failed
                        // (unreadable secret is treated as empty), so stale ciphertext is removed.
                        apiKey = ""
                        apiKeyChanged = true
                    } else {
                        val validated = Settings.validateSecret(s, "openDesign.apiKey")
                        if (validated != apiKey) {
                            apiKey = validated
                            apiKeyChanged = true
                        }
                    }
                }
            }
        }

        root["hostRelay"]?.let { value ->
            val map = OpenDesignParse.asMap(value) ?: invalid("hostRelay must be an object")
            for (key in map.keys) {
                when (key) {
                    "url", "token", "hasToken" -> Unit
                    else -> invalid("unknown hostRelay settings field")
                }
            }
            map["url"]?.let { v ->
                val s = v as? String ?: invalid("hostRelay.url must be a string")
                relayUrl = OpenDesignUrls.validateBaseUrl(s, "hostRelay.url")
            }
            if (map.containsKey("token")) {
                val v = map["token"]
                if (v != null) {
                    val s = v as? String ?: invalid("hostRelay.token must be a string")
                    if (s.isEmpty()) {
                        relayToken = ""
                        relayTokenChanged = true
                    } else {
                        val validated = Settings.validateSecret(s, "hostRelay.token")
                        if (validated != relayToken) {
                            relayToken = validated
                            relayTokenChanged = true
                        }
                    }
                }
            }
        }

        root["localModel"]?.let { value ->
            val map = OpenDesignParse.asMap(value) ?: invalid("localModel must be an object")
            for (key in map.keys) {
                if (key != "url") invalid("unknown localModel settings field")
            }
            map["url"]?.let { v ->
                val s = v as? String ?: invalid("localModel.url must be a string")
                localModelUrl = if (s.isEmpty()) "" else OpenDesignUrls.validateBaseUrl(s, "localModel.url")
            }
        }

        if (root.containsKey("probeTimeoutMs")) {
            val v = root["probeTimeoutMs"]
            if (v != null) {
                val n = OpenDesignParse.asLong(v) ?: invalid("probeTimeoutMs must be an integer")
                probeTimeoutMs = Settings.clampProbeTimeout(n)
            }
        }

        val forbiddenSecrets = listOf(apiKey, relayToken, current.openDesignApiKey, current.hostRelayToken)
            .filter { it.isNotEmpty() }
            .distinct()
        if (forbiddenSecrets.isNotEmpty()) {
            for ((name, value) in listOf(
                "openDesign.baseUrl" to baseUrl,
                "openDesign.model" to model,
                "hostRelay.url" to relayUrl,
                "localModel.url" to localModelUrl,
            )) {
                if (forbiddenSecrets.any { value.contains(it) }) invalid("$name must not contain the active credential")
            }
        }

        val updated = SettingsValues(
            openDesignBaseUrl = baseUrl,
            openDesignModel = model,
            openDesignApiKey = apiKey,
            hostRelayUrl = relayUrl,
            hostRelayToken = relayToken,
            localModelUrl = localModelUrl,
            probeTimeoutMs = probeTimeoutMs,
        )

        var wroteApiKey = false
        var wroteRelayToken = false
        var wroteBaseUrl = false
        var wroteModel = false
        var wroteRelayUrl = false
        var wroteLocalModelUrl = false
        var wroteProbeTimeout = false
        try {
            if (apiKeyChanged) {
                backend.writeSecret(SettingsSecret.OPEN_DESIGN_API_KEY, apiKey.ifEmpty { null })
                wroteApiKey = true
            }
            if (relayTokenChanged) {
                backend.writeSecret(SettingsSecret.HOST_RELAY_TOKEN, relayToken.ifEmpty { null })
                wroteRelayToken = true
            }
            if (baseUrl != current.openDesignBaseUrl) {
                backend.write(Settings.KEY_OPEN_DESIGN_BASE_URL, baseUrl)
                wroteBaseUrl = true
            }
            if (model != current.openDesignModel) {
                backend.write(Settings.KEY_OPEN_DESIGN_MODEL, model)
                wroteModel = true
            }
            if (relayUrl != current.hostRelayUrl) {
                backend.write(Settings.KEY_HOST_RELAY_URL, relayUrl)
                wroteRelayUrl = true
            }
            if (localModelUrl != current.localModelUrl) {
                backend.write(Settings.KEY_LOCAL_MODEL_URL, localModelUrl)
                wroteLocalModelUrl = true
            }
            if (probeTimeoutMs != current.probeTimeoutMs) {
                backend.write(Settings.KEY_PROBE_TIMEOUT_MS, probeTimeoutMs.toString())
                wroteProbeTimeout = true
            }
        } catch (_: RuntimeException) {
            // Best-effort rollback so a partially applied save never pairs a new credential with
            // the old origin (or leaves an old credential behind for a new origin).
            if (wroteProbeTimeout) runCatching { backend.write(Settings.KEY_PROBE_TIMEOUT_MS, current.probeTimeoutMs.toString()) }
            if (wroteLocalModelUrl) runCatching { backend.write(Settings.KEY_LOCAL_MODEL_URL, current.localModelUrl) }
            if (wroteRelayUrl) runCatching { backend.write(Settings.KEY_HOST_RELAY_URL, current.hostRelayUrl) }
            if (wroteModel) runCatching { backend.write(Settings.KEY_OPEN_DESIGN_MODEL, current.openDesignModel) }
            if (wroteBaseUrl) runCatching { backend.write(Settings.KEY_OPEN_DESIGN_BASE_URL, current.openDesignBaseUrl) }
            if (wroteRelayToken) runCatching { backend.writeSecret(SettingsSecret.HOST_RELAY_TOKEN, current.hostRelayToken.ifEmpty { null }) }
            if (wroteApiKey) runCatching { backend.writeSecret(SettingsSecret.OPEN_DESIGN_API_KEY, current.openDesignApiKey.ifEmpty { null }) }
            throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "could not persist settings")
        }
        return updated
    }

    private fun safePublic(key: String): String? = try {
        backend.read(key)
    } catch (_: RuntimeException) {
        null
    }

    private fun safeSecret(secret: SettingsSecret): String? = try {
        backend.readSecret(secret)
    } catch (_: RuntimeException) {
        null
    }
}
