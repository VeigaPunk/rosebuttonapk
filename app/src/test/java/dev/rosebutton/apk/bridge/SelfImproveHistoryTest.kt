package dev.rosebutton.apk.bridge

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SelfImproveHistoryTest {
    private class TrackingBackend(var value: String?) : HistoryBackend {
        var reads = 0
        var writes = 0

        override fun read(): String? {
            reads++
            return value
        }

        override fun write(json: String?) {
            writes++
            value = json
        }
    }

    private fun entry(round: Int, reason: String = "kept"): LinkedHashMap<String, Any?> = Json.obj(
        "round" to round,
        "target" to "color",
        "candidate" to "color-memo-v1",
        "baseline_ms" to 1.5,
        "best_ms" to 1.1,
        "candidate_ms" to 1.1,
        "guard_pass" to true,
        "guard_errors" to emptyList<Any?>(),
        "kept" to true,
        "reason" to reason,
        "timestamp" to 1700000000000L,
    )

    private fun payload(mutate: LinkedHashMap<String, Any?>.() -> Unit): String =
        Json.stringify(listOf(entry(1).apply(mutate)))

    @Test
    fun defaultResponseIsEmptyAndPersistsArrayOrDocument() {
        val backend = InMemoryHistoryBackend()
        val store = SelfImproveHistoryStore(backend)
        val initial = JSONObject(store.responseJson())
        assertEquals(true, initial.getBoolean("ok"))
        assertEquals(setOf("ok", "history"), initial.keys().asSequence().toSet())
        assertEquals(0, initial.getJSONArray("history").length())

        val saved = JSONObject(store.save(Json.stringify(listOf(entry(1), entry(2)))))
        assertEquals(true, saved.getBoolean("ok"))
        assertEquals(2, saved.getJSONArray("history").length())
        assertEquals(2, JSONObject(store.responseJson()).getJSONArray("history").length())

        // Stored document uses schema + entries and stays bounded to the newest 64 entries.
        val many = (1..70).map { entry(it) }
        val trimmed = JSONObject(store.save(Json.stringify(many)))
        assertEquals(true, trimmed.getBoolean("ok"))
        assertEquals(64, trimmed.getJSONArray("history").length())
        assertEquals(7, trimmed.getJSONArray("history").getJSONObject(0).getInt("round"))
        assertEquals(70, trimmed.getJSONArray("history").getJSONObject(63).getInt("round"))
        val stored = JSONObject(backend.read()!!)
        assertEquals("rosebutton.selfimprove.v1", stored.getString("schema"))
        assertEquals(64, stored.getJSONArray("entries").length())

        val doc = """{"schema":"rosebutton.selfimprove.v1","entries":[${Json.stringify(entry(3))}]}"""
        val fromDoc = JSONObject(store.save(doc))
        assertEquals(true, fromDoc.getBoolean("ok"))
        assertEquals(1, fromDoc.getJSONArray("history").length())
    }

    @Test
    fun nullBackendReturnsOkEmptyHistory() {
        val store = SelfImproveHistoryStore(InMemoryHistoryBackend(null))
        val res = JSONObject(store.responseJson())
        assertEquals(true, res.getBoolean("ok"))
        assertEquals(setOf("ok", "history"), res.keys().asSequence().toSet())
        assertEquals(0, res.getJSONArray("history").length())
        assertTrue(store.loadEntries().isEmpty())
    }

    @Test
    fun acceptsCoverAndPaletteTargetsFromRound3Strategies() {
        val backend = InMemoryHistoryBackend()
        val store = SelfImproveHistoryStore(backend)
        val entries = listOf(
            entry(1).apply {
                put("target", "cover")
                put("candidate", "cover-grid-v1")
            },
            entry(2).apply {
                put("target", "palette")
                put("candidate", "palette-extract-v1")
            },
        )
        val saved = JSONObject(store.save(Json.stringify(entries)))
        assertEquals(true, saved.getBoolean("ok"))
        val history = saved.getJSONArray("history")
        assertEquals(2, history.length())
        assertEquals("cover", history.getJSONObject(0).getString("target"))
        assertEquals("palette", history.getJSONObject(1).getString("target"))
        assertEquals(2, JSONObject(store.responseJson()).getJSONArray("history").length())
    }

    @Test
    fun acceptsCoherentNonKeptEntriesAndNormalizesNumbers() {
        val backend = InMemoryHistoryBackend()
        val store = SelfImproveHistoryStore(backend)

        // guard_failed allows omitted or null candidate_ms; no_improvement requires candidate_ms
        // at or above the 5% threshold and best_ms == baseline_ms (L4 engine coherence).
        val guardFailedMissing = entry(1).apply {
            put("kept", false)
            put("guard_pass", false)
            put("guard_errors", listOf("timed block output fingerprint mismatch"))
            put("reason", "guard_failed")
            put("best_ms", 1.5)
            remove("candidate_ms")
        }
        val guardFailedNull = entry(2).apply {
            put("kept", false)
            put("guard_pass", false)
            put("guard_errors", listOf("guard failed"))
            put("reason", "guard_failed")
            put("best_ms", 1.5)
            put("candidate_ms", null)
        }
        val noImprovement = entry(3).apply {
            put("kept", false)
            put("guard_pass", true)
            put("guard_errors", emptyList<Any?>())
            put("reason", "no_improvement")
            put("best_ms", 1.5)
            put("candidate_ms", 1.5)
        }
        val equalBest = entry(4).apply {
            put("kept", false)
            put("guard_pass", true)
            put("guard_errors", emptyList<Any?>())
            put("reason", "no_improvement")
            put("baseline_ms", 2)
            put("best_ms", 2)
            put("candidate_ms", 2)
            put("timestamp", 0)
        }
        val saved = JSONObject(store.save(Json.stringify(listOf(guardFailedMissing, guardFailedNull, noImprovement, equalBest))))
        assertEquals(true, saved.getBoolean("ok"))
        val history = saved.getJSONArray("history")
        assertEquals(4, history.length())
        assertFalse(history.getJSONObject(0).has("candidate_ms"))
        assertTrue(history.getJSONObject(1).isNull("candidate_ms"))
        assertEquals(1, history.getJSONObject(0).getJSONArray("guard_errors").length())
        assertEquals(false, history.getJSONObject(0).getBoolean("guard_pass"))
        assertEquals("no_improvement", history.getJSONObject(2).getString("reason"))
        assertEquals(0, history.getJSONObject(3).getInt("timestamp"))
        // Integer metrics stay integers in the canonical document.
        val stored = backend.read()!!
        assertTrue(stored.contains("\"baseline_ms\":2,\"best_ms\":2,\"candidate_ms\":2"))
    }

    @Test
    fun rejectsInvalidSchemaEntriesCoherenceAndOversize() {
        val backend = InMemoryHistoryBackend()
        val store = SelfImproveHistoryStore(backend)
        store.save(Json.stringify(listOf(entry(1))))
        val before = backend.read()

        fun assertRejected(label: String, raw: String) {
            val res = JSONObject(store.save(raw))
            assertFalse("payload should fail: $label", res.getBoolean("ok"))
            assertEquals("payload should be E_ARGUMENT: $label", "E_ARGUMENT", res.getString("code"))
            assertFalse("failed save must not include history: $label", res.has("history"))
            assertTrue("failed save must include message: $label", res.getString("message").isNotEmpty())
            assertEquals("failed save must not mutate backend: $label", before, backend.read())
        }

        val badPayloads = listOf(
            "not json" to "not json",
            "empty object" to "{}",
            "wrong schema" to """{"schema":"other.v1","entries":[]}""",
            "entries not array" to """{"schema":"rosebutton.selfimprove.v1","entries":{}}""",
            "unknown document field" to """{"schema":"rosebutton.selfimprove.v1","entries":[],"extra":1}""",
            "non-object entry" to "[1]",
            "round zero" to payload { put("round", 0) },
            "round fractional" to payload { put("round", 1.5) },
            "missing guard_errors" to payload { remove("guard_errors") },
            "baseline zero" to payload { put("baseline_ms", 0.0) },
            "baseline negative" to payload { put("baseline_ms", -1.0) },
            "candidate_ms zero" to payload { put("candidate_ms", 0.0) },
            "target unknown" to payload { put("target", "spatial") },
            "candidate empty" to payload { put("candidate", "") },
            "candidate blank" to payload { put("candidate", "   ") },
            "kept non-boolean" to payload { put("kept", "yes") },
            "guard_pass non-boolean" to payload { put("guard_pass", "yes") },
            "guard_errors non-string" to payload { put("guard_errors", listOf(1)) },
            "reason non-string" to payload { put("reason", 5) },
            "timestamp negative" to payload { put("timestamp", -1) },
            "timestamp negative zero" to payload { put("timestamp", -0.0) },
            "unknown entry field" to payload { put("extra", 1) },
            // Coherence negatives.
            "guard_pass true with guard_errors" to payload { put("guard_errors", listOf("guard failed")) },
            "guard_pass false without guard_errors" to payload { put("guard_pass", false) },
            "kept true with guard_pass false" to payload {
                put("guard_pass", false)
                put("guard_errors", listOf("guard failed"))
            },
            "kept true without candidate_ms" to payload { remove("candidate_ms") },
            "kept true with null candidate_ms" to payload { put("candidate_ms", null) },
            "kept true best_ms above baseline_ms" to payload { put("best_ms", 1.6) },
            "unknown reason" to payload { put("reason", "regressed") },
            "kept false with reason kept" to payload { put("kept", false) },
            "guard_pass false with reason kept" to payload {
                put("guard_pass", false)
                put("guard_errors", listOf("guard failed"))
            },
            "kept violates 5% rule" to payload {
                put("candidate_ms", 1.45)
                put("best_ms", 1.45)
            },
            "kept best_ms differs from candidate_ms" to payload { put("best_ms", 1.0) },
            "no_improvement below threshold" to payload {
                put("kept", false)
                put("reason", "no_improvement")
                put("best_ms", 1.5)
                put("candidate_ms", 1.4)
            },
            "no_improvement best differs from baseline" to payload {
                put("kept", false)
                put("reason", "no_improvement")
                put("best_ms", 1.4)
                put("candidate_ms", 1.5)
            },
            "guard_failed best differs from baseline" to payload {
                put("kept", false)
                put("guard_pass", false)
                put("guard_errors", listOf("guard failed"))
                put("reason", "guard_failed")
                put("best_ms", 1.4)
            },
            "impossible kept metrics" to payload {
                put("baseline_ms", 10.0)
                put("best_ms", 8.0)
                put("candidate_ms", 20.0)
            },
        )
        for ((label, raw) in badPayloads) assertRejected(label, raw)

        val huge = Json.stringify((1..64).map { entry(it, "x".repeat(1100)) })
        assertRejected("oversize entries", huge)
        assertRejected("oversize raw whitespace", Json.stringify(listOf(entry(1))) + " ".repeat(SelfImproveHistoryStore.MAX_BYTES))

        // A valid document near (but under) the 64 KiB cap is accepted.
        val nearLimit = (1..64).map { round ->
            entry(round).apply { put("candidate", "candidate-" + "x".repeat(650)) }
        }
        val saved = JSONObject(store.save(Json.stringify(nearLimit)))
        assertEquals(true, saved.getBoolean("ok"))
        assertEquals(64, saved.getJSONArray("history").length())
        assertTrue(backend.read()!!.toByteArray(Charsets.UTF_8).size <= SelfImproveHistoryStore.MAX_BYTES)

        val failing = SelfImproveHistoryStore(object : HistoryBackend {
            override fun read(): String? = null
            override fun write(json: String?) {
                throw IllegalStateException("disk full")
            }
        })
        val failure = JSONObject(failing.save(Json.stringify(listOf(entry(1)))))
        assertEquals(false, failure.getBoolean("ok"))
        assertEquals("E_STORAGE", failure.getString("code"))
    }

    @Test
    fun rejectsSecretLookingStringsAndKeysWithoutEcho() {
        val backend = TrackingBackend(null)
        val store = SelfImproveHistoryStore(backend)
        store.save(Json.stringify(listOf(entry(1))))
        val before = backend.value
        val writesBefore = backend.writes

        val secrets = listOf(
            "Bearer abc123secret",
            "sk-1234567890abcdef123456",
            "ghp_1234567890abcdef1234567890abcdef1234",
            "gho_1234567890abcdef1234567890abcdef1234",
            "ghs_1234567890abcdef1234567890abcdef1234",
            "ghu_1234567890abcdef1234567890abcdef1234",
            "github_pat_11ABCDEFG0abcdefghijklmnopqrstuvwxyz",
            "AKIAIOSFODNN7EXAMPLE",
            "xoxb-1234567890-1234567890-abcdefghijkl",
            "xoxp-1234567890-abcdefghijkl",
            "op://vault/item/credential",
            "https://example.com/x?token=abc",
            "-----BEGIN PRIVATE KEY-----",
            "api_key=private-value",
            "password=hunter2",
        )
        fun assertSecretRejected(label: String, secret: String, raw: String) {
            val res = JSONObject(store.save(raw))
            assertFalse("secret should fail: $label", res.getBoolean("ok"))
            assertEquals("secret code: $label", "E_ARGUMENT", res.getString("code"))
            val message = res.getString("message")
            assertTrue("secret message must be non-empty: $label", message.isNotEmpty())
            assertFalse("secret value must not be echoed: $label", message.contains(secret))
            assertFalse("raw secret tail must not be echoed: $label", message.contains("abc123secret"))
            assertEquals("secret save must not mutate backend: $label", before, backend.value)
            assertEquals("secret save must not write: $label", writesBefore, backend.writes)
        }
        for (secret in secrets) {
            assertSecretRejected("reason $secret", secret, payload { put("reason", "note $secret") })
            assertSecretRejected("candidate $secret", secret, payload { put("candidate", secret) })
            assertSecretRejected("guard_errors $secret", secret, payload {
                put("guard_pass", false)
                put("guard_errors", listOf(secret))
            })
        }

        val secretKeys = listOf(
            "apiKey" to "sk-1234567890abcdef123456",
            "token" to "abc123secret",
            "password" to "hunter2",
            "authorization" to "Bearer abc123secret",
            "secret" to "abc123secret",
            "access_token" to "abc123secret",
        )
        for ((key, value) in secretKeys) {
            val res = JSONObject(store.save(payload { put(key, value) }))
            assertFalse("secret key should fail: $key", res.getBoolean("ok"))
            assertEquals("secret key code: $key", "E_ARGUMENT", res.getString("code"))
            assertFalse("secret key value must not be echoed: $key", res.getString("message").contains(value))
            assertEquals(before, backend.value)
            assertEquals(writesBefore, backend.writes)
        }
    }

    @Test
    fun corruptPersistedHistoryFailsClosedAndPreservesBackend() {
        val corruptCases = listOf(
            "invalid json" to "not json",
            "wrong schema" to """{"schema":"wrong","entries":[]}""",
            "entries not array" to """{"schema":"rosebutton.selfimprove.v1","entries":{}}""",
            "unknown document field" to """{"schema":"rosebutton.selfimprove.v1","entries":[],"extra":1}""",
            "non-object entry" to "[1]",
            "secret in entry" to payload { put("reason", "Bearer secret-token") },
            "secret-shaped key" to payload { put("apiKey", "value") },
            "guard mismatch" to payload { put("guard_errors", listOf("guard failed")) },
            "kept without candidate_ms" to payload { remove("candidate_ms") },
            "kept best_ms above baseline_ms" to payload { put("best_ms", 9.0) },
            "unknown reason" to payload { put("reason", "regressed") },
            "incoherent kept metrics" to payload {
                put("baseline_ms", 10.0)
                put("best_ms", 8.0)
                put("candidate_ms", 20.0)
            },
            "inline credential assignment" to payload { put("candidate", "api_key=private-value") },
            "unknown entry field" to payload { put("extra", 1) },
            "oversize trailing whitespace" to
                (Json.stringify(listOf(entry(1))) + " ".repeat(SelfImproveHistoryStore.MAX_BYTES)),
            "oversize reason" to Json.stringify(listOf(entry(1, "x".repeat(SelfImproveHistoryStore.MAX_BYTES)))),
        )
        for ((label, raw) in corruptCases) {
            val backend = TrackingBackend(raw)
            val store = SelfImproveHistoryStore(backend)
            val res = JSONObject(store.responseJson())
            assertFalse("corrupt should fail closed: $label", res.getBoolean("ok"))
            assertEquals("corrupt code: $label", "E_STORAGE", res.getString("code"))
            assertEquals("corrupt message: $label", "history is corrupt", res.getString("message"))
            assertEquals("corrupt keys: $label", setOf("ok", "code", "message"), res.keys().asSequence().toSet())
            assertEquals("corrupt bytes must be preserved: $label", raw, backend.value)
            assertEquals("corrupt read must not write: $label", 0, backend.writes)

            val direct = store.response()
            assertEquals(false, direct["ok"])
            assertEquals("E_STORAGE", direct["code"])
            assertEquals("history is corrupt", direct["message"])
            assertFalse(direct.containsKey("history"))
            assertTrue("loadEntries stays safe on corrupt: $label", store.loadEntries().isEmpty())
            assertEquals("corrupt bytes preserved after response: $label", raw, backend.value)
            assertEquals("corrupt read must not write after loadEntries: $label", 0, backend.writes)
        }

        val throwing = SelfImproveHistoryStore(object : HistoryBackend {
            override fun read(): String? = throw IllegalStateException("io failure")
            override fun write(json: String?) = throw AssertionError("corrupt read must not write")
        })
        val err = JSONObject(throwing.responseJson())
        assertEquals(false, err.getBoolean("ok"))
        assertEquals("E_STORAGE", err.getString("code"))
        assertEquals("history is corrupt", err.getString("message"))
        assertTrue(throwing.loadEntries().isEmpty())
    }

    @Test
    fun saveOverwritesCorruptBackendOnlyWithValidPayload() {
        val corrupt = """{"schema":"wrong","entries":[]}"""
        val backend = TrackingBackend(corrupt)
        val store = SelfImproveHistoryStore(backend)
        assertFalse(JSONObject(store.responseJson()).getBoolean("ok"))

        val rejected = JSONObject(store.save(payload {
            put("guard_pass", false)
            put("guard_errors", listOf("guard failed"))
        }))
        assertEquals("E_ARGUMENT", rejected.getString("code"))
        assertEquals(corrupt, backend.value)
        assertEquals(0, backend.writes)

        val saved = JSONObject(store.save(Json.stringify(listOf(entry(2)))))
        assertEquals(true, saved.getBoolean("ok"))
        assertEquals(1, saved.getJSONArray("history").length())
        assertEquals(1, backend.writes)
        val stored = JSONObject(backend.value!!)
        assertEquals("rosebutton.selfimprove.v1", stored.getString("schema"))
        assertEquals(2, stored.getJSONArray("entries").getJSONObject(0).getInt("round"))

        val after = JSONObject(store.responseJson())
        assertEquals(true, after.getBoolean("ok"))
        assertEquals(1, after.getJSONArray("history").length())
    }

    @Test
    fun readEnforcesOversizeSchemaAndTrimToNewest64() {
        val many = (1..70).map { entry(it) }
        val rawDoc = Json.stringify(Json.obj("schema" to SelfImproveHistoryStore.SCHEMA, "entries" to many))
        val backend = TrackingBackend(rawDoc)
        val store = SelfImproveHistoryStore(backend)
        val res = JSONObject(store.responseJson())
        assertEquals(true, res.getBoolean("ok"))
        val history = res.getJSONArray("history")
        assertEquals(64, history.length())
        assertEquals(7, history.getJSONObject(0).getInt("round"))
        assertEquals(70, history.getJSONObject(63).getInt("round"))
        assertEquals(0, backend.writes)
        assertEquals(rawDoc, backend.value)

        val rawArray = Json.stringify(listOf(entry(1), entry(2)))
        val arrayStore = SelfImproveHistoryStore(InMemoryHistoryBackend(rawArray))
        val fromArray = JSONObject(arrayStore.responseJson())
        assertEquals(true, fromArray.getBoolean("ok"))
        assertEquals(2, fromArray.getJSONArray("history").length())
    }
}
