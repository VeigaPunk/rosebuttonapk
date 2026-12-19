package dev.rosebutton.apk.bridge

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SelfImproveHistoryTest {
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
    fun rejectsInvalidSchemaEntriesSecretsAndOversize() {
        val backend = InMemoryHistoryBackend()
        val store = SelfImproveHistoryStore(backend)
        store.save(Json.stringify(listOf(entry(1))))
        val before = backend.read()

        val badPayloads = listOf(
            "not json",
            "{}",
            """{"schema":"other.v1","entries":[]}""",
            """{"schema":"rosebutton.selfimprove.v1","entries":{}}""",
            """{"schema":"rosebutton.selfimprove.v1","entries":[],"extra":1}""",
            Json.stringify(listOf(Json.obj("round" to 0))),
            Json.stringify(listOf(entry(1).apply { remove("guard_errors") })),
            Json.stringify(listOf(entry(1).apply { put("baseline_ms", 0.0) })),
            Json.stringify(listOf(entry(1).apply { put("baseline_ms", -1.0) })),
            Json.stringify(listOf(entry(1).apply { put("target", "spatial") })),
            Json.stringify(listOf(entry(1).apply { put("kept", "yes") })),
            Json.stringify(listOf(entry(1).apply { put("guard_errors", listOf(1)) })),
            Json.stringify(listOf(entry(1).apply { put("reason", "Bearer secret-token") })),
            Json.stringify(listOf(entry(1).apply { put("reason", "sk-1234567890abcdef123456") })),
            Json.stringify(listOf(entry(1).apply { put("apiKey", "sk-1234567890abcdef123456") })),
            Json.stringify(listOf(entry(1).apply { put("reason", "https://example.com/x?token=abc") })),
        )
        for (payload in badPayloads) {
            val res = JSONObject(store.save(payload))
            assertEquals("payload should fail: $payload", false, res.getBoolean("ok"))
            assertFalse(res.has("history"))
            assertTrue(res.getString("message").isNotEmpty())
            assertEquals(before, backend.read())
        }
        val huge = Json.stringify((1..64).map { entry(it, "x".repeat(1100)) })
        val oversize = JSONObject(store.save(huge))
        assertEquals(false, oversize.getBoolean("ok"))
        assertEquals("E_ARGUMENT", oversize.getString("code"))
        assertEquals(before, backend.read())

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
    fun corruptPersistedHistoryFailsOpenToEmpty() {
        val backend = InMemoryHistoryBackend("""{"schema":"wrong","entries":[]}""")
        val store = SelfImproveHistoryStore(backend)
        val res = JSONObject(store.responseJson())
        assertEquals(true, res.getBoolean("ok"))
        assertEquals(0, res.getJSONArray("history").length())
    }
}
