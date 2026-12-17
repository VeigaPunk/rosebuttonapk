package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class SettingsTest {
    private class FakeBackend : SettingsBackend {
        val public = LinkedHashMap<String, String>()
        val secrets = LinkedHashMap<SettingsSecret, String>()
        var failSecretWrite = false
        var failSecretRead = false
        var failPublicWrite = false
        var secretWriteCount = 0
        var publicWriteCount = 0

        override fun read(key: String): String? = public[key]

        override fun write(key: String, value: String?) {
            if (failPublicWrite) throw IllegalStateException("disk full")
            publicWriteCount++
            if (value == null) public.remove(key) else public[key] = value
        }

        override fun readSecret(secret: SettingsSecret): String? {
            if (failSecretRead) throw IllegalStateException("keystore unavailable")
            return secrets[secret]
        }

        override fun writeSecret(secret: SettingsSecret, value: String?) {
            if (failSecretWrite) throw IllegalStateException("keystore unavailable")
            secretWriteCount++
            if (value == null) secrets.remove(secret) else secrets[secret] = value
        }
    }

    @Test
    fun defaultsMatchContractSanitizedShape() {
        val store = SettingsStore(FakeBackend())
        val response = store.response()
        assertEquals(
            setOf("ok", "schema", "openDesign", "hostRelay", "localModel", "probeTimeoutMs"),
            response.keys.toSet(),
        )
        assertEquals(true, response["ok"])
        assertEquals("rosebutton.settings.v1", response["schema"])
        assertEquals(
            mapOf("baseUrl" to "https://amr-link.open-design.ai/api/v1/media", "model" to "gpt-image-2.6-flare", "hasApiKey" to false),
            response["openDesign"],
        )
        assertEquals(mapOf("url" to "http://10.0.2.2:5189", "hasToken" to false), response["hostRelay"])
        assertEquals(mapOf("url" to ""), response["localModel"])
        assertEquals(2000, response["probeTimeoutMs"])
        val json = store.responseJson()
        assertEquals(OpenDesignJson.parseObject(Json.stringify(response)), OpenDesignJson.parseObject(json))
        assertFalse(json.contains("apiKey"))
        assertFalse(json.contains("token"))
        assertEquals(response, Settings.sanitizeSettings(store.load()))
        val loaded = store.load()
        assertEquals("", loaded.openDesignApiKey)
        assertEquals("", loaded.hostRelayToken)
        assertFalse(loaded.hasApiKey)
        assertFalse(loaded.hasRelayToken)
    }

    @Test
    fun savePartialPersistsAndNeverReturnsOrLeaksSecrets() {
        val backend = FakeBackend()
        val store = SettingsStore(backend)
        val apiKey = "sk-canary-api-key-123456"
        val relayToken = "relay-canary-token-987654"
        val result = store.save(
            """
            {"openDesign":{"baseUrl":"http://127.0.0.1:9000/api/v1/media/","model":"nano-banana-3","apiKey":"$apiKey"},
             "hostRelay":{"url":"http://10.0.2.2:5189/","token":"$relayToken"},
             "localModel":{"url":"http://10.0.2.2:8080"},
             "probeTimeoutMs":5000}
            """.trimIndent(),
        )
        assertEquals(true, result["ok"])
        @Suppress("UNCHECKED_CAST")
        val od = result["openDesign"] as Map<String, Any?>
        assertEquals("http://127.0.0.1:9000/api/v1/media", od["baseUrl"])
        assertEquals("nano-banana-3", od["model"])
        assertEquals(true, od["hasApiKey"])
        @Suppress("UNCHECKED_CAST")
        val relay = result["hostRelay"] as Map<String, Any?>
        assertEquals("http://10.0.2.2:5189", relay["url"])
        assertEquals(true, relay["hasToken"])
        @Suppress("UNCHECKED_CAST")
        val local = result["localModel"] as Map<String, Any?>
        assertEquals("http://10.0.2.2:8080", local["url"])
        assertEquals(5000, result["probeTimeoutMs"])

        val text = Json.stringify(result)
        assertFalse(text.contains(apiKey))
        assertFalse(text.contains(relayToken))
        assertFalse(store.responseJson().contains(apiKey))
        assertFalse(store.responseJson().contains(relayToken))
        assertFalse(store.load().toString().contains(apiKey))
        assertFalse(store.load().toString().contains(relayToken))
        assertFalse(store.load().toString().contains("sk-canary"))

        // Public storage never contains secret material.
        assertFalse(backend.public.values.any { it.contains(apiKey) || it.contains(relayToken) })
        assertEquals(apiKey, backend.secrets[SettingsSecret.OPEN_DESIGN_API_KEY])
        assertEquals(relayToken, backend.secrets[SettingsSecret.HOST_RELAY_TOKEN])

        val reloaded = SettingsStore(backend).load()
        assertEquals("http://127.0.0.1:9000/api/v1/media", reloaded.openDesignBaseUrl)
        assertEquals("nano-banana-3", reloaded.openDesignModel)
        assertEquals(apiKey, reloaded.openDesignApiKey)
        assertEquals(relayToken, reloaded.hostRelayToken)
        assertEquals("http://10.0.2.2:8080", reloaded.localModelUrl)
        assertEquals(5000, reloaded.probeTimeoutMs)
        assertTrue(reloaded.hasApiKey)
        assertTrue(reloaded.hasRelayToken)
    }

    @Test
    fun omittedAndNullSecretsKeepAndEmptySecretClears() {
        val backend = FakeBackend()
        val store = SettingsStore(backend)
        val apiKey = "sk-keep-secret-123456"
        val token = "relay-keep-token-123456"
        assertEquals(true, store.save("""{"openDesign":{"apiKey":"$apiKey"},"hostRelay":{"token":"$token"}}""")["ok"])
        val afterFirst = backend.secretWriteCount
        assertEquals(2, afterFirst)

        // Omitted secrets keep; null also keeps.
        assertEquals(true, store.save("""{"openDesign":{"model":"gpt-image-2"}}""")["ok"])
        assertEquals(true, store.save("""{"openDesign":{"apiKey":null},"hostRelay":{"token":null}}""")["ok"])
        assertEquals(apiKey, store.load().openDesignApiKey)
        assertEquals(token, store.load().hostRelayToken)
        assertTrue(store.response().let { (it["openDesign"] as Map<*, *>)["hasApiKey"] as Boolean })
        assertEquals(afterFirst, backend.secretWriteCount)

        // Empty string clears the stored secret.
        assertEquals(true, store.save("""{"openDesign":{"apiKey":""}}""")["ok"])
        assertEquals(false, (store.response()["openDesign"] as Map<*, *>)["hasApiKey"])
        assertNull(backend.secrets[SettingsSecret.OPEN_DESIGN_API_KEY])
        assertEquals(token, store.load().hostRelayToken)
        assertEquals(true, store.save("""{"hostRelay":{"token":""}}""")["ok"])
        assertEquals(false, (store.response()["hostRelay"] as Map<*, *>)["hasToken"])
        assertNull(backend.secrets[SettingsSecret.HOST_RELAY_TOKEN])
        assertEquals("", store.load().openDesignApiKey)
    }

    @Test
    fun roundTrippingSanitizedSettingsKeepsSecrets() {
        val store = SettingsStore(FakeBackend())
        val apiKey = "sk-roundtrip-secret-123456"
        store.save("""{"openDesign":{"apiKey":"$apiKey","baseUrl":"http://127.0.0.1:9000/api/v1/media"}}""")
        val sanitized = store.responseJson()
        val back = store.save(sanitized)
        assertEquals(true, back["ok"])
        assertEquals(apiKey, store.load().openDesignApiKey)
        assertEquals("http://127.0.0.1:9000/api/v1/media", store.load().openDesignBaseUrl)
    }

    @Test
    fun probeTimeoutClampsToRangeAndRejectsNonIntegers() {
        val backend = FakeBackend()
        val store = SettingsStore(backend)
        assertEquals(500, store.save("""{"probeTimeoutMs":1}""")["probeTimeoutMs"])
        assertEquals(500, store.save("""{"probeTimeoutMs":-20}""")["probeTimeoutMs"])
        assertEquals(5000, store.save("""{"probeTimeoutMs":999999}""")["probeTimeoutMs"])
        assertEquals(2000, store.save("""{"probeTimeoutMs":2000.0}""")["probeTimeoutMs"])
        val before = backend.publicWriteCount
        val badString = store.save("""{"probeTimeoutMs":"2000"}""")
        assertEquals(false, badString["ok"])
        assertEquals("E_ARGUMENT", badString["code"])
        val badFraction = store.save("""{"probeTimeoutMs":2000.5}""")
        assertEquals(false, badFraction["ok"])
        assertEquals(before, backend.publicWriteCount)
        // null keeps the current value.
        assertEquals(2000, store.save("""{"probeTimeoutMs":null}""")["probeTimeoutMs"])
    }

    @Test
    fun invalidSettingsAreRejectedWithoutPartialWritesOrSecretEcho() {
        val backend = FakeBackend()
        val store = SettingsStore(backend)
        val apiKey = "sk-existing-secret-123456"
        store.save("""{"openDesign":{"baseUrl":"http://127.0.0.1:9000/api/v1/media","model":"gpt-image-2","apiKey":"$apiKey"}}""")
        val beforePublic = LinkedHashMap(backend.public)
        val beforeSecrets = LinkedHashMap(backend.secrets)

        val badPayloads = listOf(
            """{"openDesign":{"baseUrl":"http://evil.example/api"},"hostRelay":{"url":"http://127.0.0.1:1"}}""",
            """{"openDesign":{"baseUrl":"https://user:pass@example.com/api"}}""",
            """{"openDesign":{"baseUrl":"https://example.com/api?x=1"}}""",
            """{"openDesign":{"baseUrl":"https://example.com/api#frag"}}""",
            """{"openDesign":{"baseUrl":"https://example.com/a/../b"}}""",
            """{"openDesign":{"baseUrl":""}}""",
            """{"openDesign":{"baseUrl":123}}""",
            """{"openDesign":{"model":"../bad"}}""",
            """{"openDesign":{"model":""}}""",
            """{"openDesign":{"apiKey":"has space"}}""",
            """{"openDesign":{"apiKey":"line\nbreak"}}""",
            """{"openDesign":{"apiKey":123}}""",
            """{"hostRelay":{"url":"ftp://example.com"}}""",
            """{"localModel":{"url":"http://remote.example:8080"}}""",
            """{"localModel":{"url":"http://127.0.0.1:8080?x=1"}}""",
            """{"unknown":true}""",
            """{"openDesign":{"nope":1}}""",
            """{"hostRelay":{"nope":1}}""",
            """{"localModel":{"nope":1}}""",
            """{"schema":"other.schema.v1"}""",
            """{"openDesign":{"baseUrl":"http://127.0.0.1:9000/api/v1/media/sk-existing-secret-123456"}}""",
            """{not json}""",
            """[]""",
        )
        for (payload in badPayloads) {
            val result = store.save(payload)
            assertEquals("payload should fail: $payload", false, result["ok"])
            assertEquals("E_ARGUMENT", result["code"])
            val message = result["message"] as String
            assertFalse(message.contains(apiKey))
            assertFalse(message.contains("line\nbreak"))
            assertEquals(beforePublic, backend.public)
            assertEquals(beforeSecrets, backend.secrets)
        }
        val nullResult = store.save(null)
        assertEquals(false, nullResult["ok"])
        assertEquals("E_ARGUMENT", nullResult["code"])
        assertEquals(apiKey, store.load().openDesignApiKey)
        assertEquals("gpt-image-2", store.load().openDesignModel)
    }

    @Test
    fun urlValidationMatrixThroughSettings() {
        for (ok in listOf(
            "https://relay.example.com/api/v1/media",
            "http://127.0.0.1:9000/api/v1/media",
            "http://localhost:9000",
            "http://10.0.2.2:5189",
            "http://[::1]:9000",
        )) {
            val store = SettingsStore(FakeBackend())
            val result = store.save(Json.stringify(Json.obj("openDesign" to Json.obj("baseUrl" to ok))))
            assertEquals("should accept $ok", true, result["ok"])
            @Suppress("UNCHECKED_CAST")
            val od = result["openDesign"] as Map<String, Any?>
            assertEquals(ok.trimEnd('/'), od["baseUrl"])
        }
        // localModel.url may be cleared with "".
        val store = SettingsStore(FakeBackend())
        store.save("""{"localModel":{"url":"http://10.0.2.2:8080"}}""")
        val cleared = store.save("""{"localModel":{"url":""}}""")
        assertEquals(true, cleared["ok"])
        assertEquals(mapOf("url" to ""), cleared["localModel"])
    }

    @Test
    fun storageFailuresFailClosedWithoutLeakingSecrets() {
        val backend = FakeBackend()
        val store = SettingsStore(backend)
        val apiKey = "sk-storage-failure-secret"
        backend.failSecretWrite = true
        val failed = store.save("""{"openDesign":{"apiKey":"$apiKey"}}""")
        assertEquals(false, failed["ok"])
        assertEquals("E_STORAGE", failed["code"])
        assertEquals("could not persist settings", failed["message"])
        assertFalse(Json.stringify(failed).contains(apiKey))
        assertEquals("", store.load().openDesignApiKey)
        assertEquals(emptyMap<String, String>(), backend.public)

        backend.failSecretWrite = false
        store.save("""{"openDesign":{"apiKey":"$apiKey"}}""")
        assertEquals(apiKey, store.load().openDesignApiKey)
        backend.failSecretRead = true
        // Fail closed: unreadable secret is treated as absent and never leaks an exception detail.
        assertEquals("", store.load().openDesignApiKey)
        assertEquals(false, (store.response()["openDesign"] as Map<*, *>)["hasApiKey"])
        backend.failSecretRead = false

        backend.failPublicWrite = true
        val failedPublic = store.save("""{"openDesign":{"model":"gpt-image-2"}}""")
        assertEquals(false, failedPublic["ok"])
        assertEquals("E_STORAGE", failedPublic["code"])
    }

    @Test
    fun combinedSaveFailureRollsBackSecretsAndKeepsOldPair() {
        val backend = FakeBackend()
        val store = SettingsStore(backend)
        val oldKey = "sk-old-key-123456"
        val oldToken = "relay-old-token-123456"
        val initial = store.save(
            """{"openDesign":{"baseUrl":"http://127.0.0.1:9000/api/v1/media","apiKey":"$oldKey"},"hostRelay":{"url":"http://127.0.0.1:9001","token":"$oldToken"}}""",
        )
        assertEquals(true, initial["ok"])
        backend.failPublicWrite = true
        val failed = store.save(
            """{"openDesign":{"baseUrl":"http://127.0.0.1:9100/api/v1/media","apiKey":"sk-new-key-123456"},"hostRelay":{"url":"http://127.0.0.1:9101","token":"relay-new-token-123456"}}""",
        )
        assertEquals(false, failed["ok"])
        assertEquals("E_STORAGE", failed["code"])
        val loaded = store.load()
        assertEquals("http://127.0.0.1:9000/api/v1/media", loaded.openDesignBaseUrl)
        assertEquals("http://127.0.0.1:9001", loaded.hostRelayUrl)
        assertEquals(oldKey, loaded.openDesignApiKey)
        assertEquals(oldToken, loaded.hostRelayToken)
        assertEquals(oldKey, backend.secrets[SettingsSecret.OPEN_DESIGN_API_KEY])
        assertEquals(oldToken, backend.secrets[SettingsSecret.HOST_RELAY_TOKEN])
    }

    @Test
    fun explicitClearRemovesSecretEvenWhenPriorReadFailed() {
        val backend = FakeBackend()
        val store = SettingsStore(backend)
        val apiKey = "sk-unreadable-clear-123456"
        val token = "relay-unreadable-clear-123456"
        assertEquals(true, store.save("""{"openDesign":{"apiKey":"$apiKey"},"hostRelay":{"token":"$token"}}""")["ok"])
        backend.failSecretRead = true
        assertEquals("", store.load().openDesignApiKey)
        assertEquals(false, (store.response()["openDesign"] as Map<*, *>)["hasApiKey"])
        val cleared = store.save("""{"openDesign":{"apiKey":""},"hostRelay":{"token":""}}""")
        assertEquals(true, cleared["ok"])
        assertNull(backend.secrets[SettingsSecret.OPEN_DESIGN_API_KEY])
        assertNull(backend.secrets[SettingsSecret.HOST_RELAY_TOKEN])
        backend.failSecretRead = false
        assertEquals("", store.load().openDesignApiKey)
        assertEquals("", store.load().hostRelayToken)
        assertEquals(false, (store.response()["openDesign"] as Map<*, *>)["hasApiKey"])
        assertEquals(false, (store.response()["hostRelay"] as Map<*, *>)["hasToken"])
        // Omitted or null secrets still keep the stored secret.
        assertEquals(true, store.save("""{"openDesign":{"apiKey":"$apiKey"}}""")["ok"])
        backend.failSecretRead = true
        assertEquals(true, store.save("""{"openDesign":{"apiKey":null}}""")["ok"])
        backend.failSecretRead = false
        assertEquals(apiKey, store.load().openDesignApiKey)
    }

    @Test
    fun clearingSecretCannotMoveOldCredentialIntoUrl() {
        val backend = FakeBackend()
        val store = SettingsStore(backend)
        val oldKey = "sk-old-credential-123456"
        assertEquals(true, store.save("""{"openDesign":{"apiKey":"$oldKey"}}""")["ok"])
        val rejected = store.save(
            """{"openDesign":{"apiKey":"","baseUrl":"http://127.0.0.1:9000/$oldKey"}}""",
        )
        assertEquals(false, rejected["ok"])
        assertEquals("E_ARGUMENT", rejected["code"])
        assertFalse(Json.stringify(rejected).contains(oldKey))
        assertEquals(oldKey, store.load().openDesignApiKey)
        val relayToken = "relay-old-credential-123456"
        assertEquals(true, store.save("""{"hostRelay":{"token":"$relayToken"}}""")["ok"])
        val rejectedRelay = store.save(
            """{"hostRelay":{"token":"","url":"http://127.0.0.1:9001/$relayToken"}}""",
        )
        assertEquals(false, rejectedRelay["ok"])
        assertEquals("E_ARGUMENT", rejectedRelay["code"])
        assertFalse(Json.stringify(rejectedRelay).contains(relayToken))
        assertEquals(relayToken, store.load().hostRelayToken)
    }

    @Test
    fun corruptStoredPublicValuesFallBackToDefaults() {
        val backend = FakeBackend()
        backend.public[Settings.KEY_OPEN_DESIGN_BASE_URL] = "http://evil.example/api"
        backend.public[Settings.KEY_OPEN_DESIGN_MODEL] = "../bad"
        backend.public[Settings.KEY_HOST_RELAY_URL] = "http://remote.example"
        backend.public[Settings.KEY_LOCAL_MODEL_URL] = "not a url"
        backend.public[Settings.KEY_PROBE_TIMEOUT_MS] = "garbage"
        backend.secrets[SettingsSecret.OPEN_DESIGN_API_KEY] = "bad secret with spaces"
        val loaded = SettingsStore(backend).load()
        assertEquals(Settings.DEFAULT_OPEN_DESIGN_BASE_URL, loaded.openDesignBaseUrl)
        assertEquals(Settings.DEFAULT_OPEN_DESIGN_MODEL, loaded.openDesignModel)
        assertEquals(Settings.DEFAULT_HOST_RELAY_URL, loaded.hostRelayUrl)
        assertEquals("", loaded.localModelUrl)
        assertEquals(2000, loaded.probeTimeoutMs)
        assertEquals("", loaded.openDesignApiKey)
    }
}
