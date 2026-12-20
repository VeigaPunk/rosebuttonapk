package dev.rosebutton.apk

import dev.rosebutton.apk.bridge.Hex
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.security.MessageDigest
import java.util.Base64

class DirectionShellTest {
    private val native = RosebuttonNative()

    @Before
    fun setUp() {
        BridgeRuntime.resetForTests()
    }

    @After
    fun tearDown() {
        BridgeRuntime.resetForTests()
    }

    @Test
    fun nativeDirectionMethodsExposeCatalogPlanAndSpatial() {
        val platforms = JSONObject(native.directionPlatforms())
        assertEquals(true, platforms.getBoolean("ok"))
        val catalog = platforms.getJSONObject("catalog")
        assertEquals("rosebutton.direction.platforms.v1", catalog.getString("schema"))
        assertEquals(6, catalog.getJSONArray("platforms").length())
        assertFalse(platforms.has("platforms"))

        val planText = native.directionPlan("tiktok", "cover")
        assertTrue(planText.startsWith("{\"ok\":true,\"platform\":\"tiktok\",\"role\":\"cover\""))
        val plan = JSONObject(planText)
        assertEquals("image", plan.getString("kind"))
        assertEquals(1080, plan.getInt("width"))
        assertEquals(1920, plan.getInt("height"))
        assertEquals("9:16", plan.getJSONObject("provider").getString("aspect_ratio"))
        assertTrue(plan.getJSONObject("provider").getString("model").isNotEmpty())

        val pornhubCover = JSONObject(native.directionPlan("pornhub", "cover"))
        assertEquals("clip_frame", pornhubCover.getString("source"))
        assertTrue(pornhubCover.isNull("provider"))
        val spotifyClip = JSONObject(native.directionPlan("spotify", "clip"))
        assertEquals(false, spotifyClip.getBoolean("ok"))
        assertEquals("E_ARGUMENT", spotifyClip.getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.directionPlan("myspace", "cover")).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.directionPlan("youtube", "poster")).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.directionPlan(null, "cover")).getString("code"))

        val spatial = JSONObject(native.directionSpatial("""{"target":{"width":1080,"height":1920}}"""))
        assertEquals(true, spatial.getBoolean("ok"))
        assertEquals("default", spatial.getJSONObject("spatial").getString("source"))
        assertEquals(0, spatial.getJSONObject("snapshot").length())
        assertEquals(
            "E_ARGUMENT",
            JSONObject(native.directionSpatial(null)).getString("code"),
        )
        assertEquals(
            "E_ARGUMENT",
            JSONObject(native.directionSpatial("not json")).getString("code"),
        )
    }

    @Test
    fun openDesignStageReferenceStagesValidPngAndRejectsInvalidInputs() {
        val pngBase64 =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        val pngBytes = Base64.getDecoder().decode(pngBase64)
        val staged = JSONObject(native.openDesignStageReference(pngBase64, "tiny.png", "image/png"))
        assertEquals(true, staged.getBoolean("ok"))
        val id = staged.getString("id")
        assertTrue(id.matches(Regex("ref_[0-9a-f]+")))
        val path = staged.getString("path").replace('\\', '/')
        assertTrue(path.contains("staged-references/"))
        assertFalse(path.contains(".."))
        assertEquals(pngBytes.size, staged.getInt("bytes"))
        assertEquals("image/png", staged.getString("mime"))
        assertEquals(
            Hex.encode(MessageDigest.getInstance("SHA-256").digest(pngBytes)),
            staged.getString("sha256"),
        )

        val contractCodes = setOf("E_ARGUMENT", "E_TOO_LARGE", "E_UNSUPPORTED")
        val cases: List<Triple<String?, String, String?>> = listOf(
            Triple(pngBase64, "tiny.png", "image/gif"),
            Triple(pngBase64, "tiny.jpg", "image/jpeg"),
            Triple("!!!not-base64!!!", "tiny.png", "image/png"),
            Triple(null, "tiny.png", "image/png"),
        )
        for ((base64, name, mime) in cases) {
            val failure = JSONObject(native.openDesignStageReference(base64, name, mime))
            assertEquals(false, failure.getBoolean("ok"))
            assertTrue(failure.getString("code") in contractCodes)
            assertTrue(failure.getString("message").isNotBlank())
        }
    }

    @Test
    fun missingDirectionCatalogFailsGracefullyWithoutBreakingSpatial() {
        BridgeRuntime.setDirectionCatalogLoaderForTests { null }
        val platforms = JSONObject(native.directionPlatforms())
        assertEquals(false, platforms.getBoolean("ok"))
        assertEquals("E_UNAVAILABLE", platforms.getString("code"))
        val plan = JSONObject(native.directionPlan("youtube", "cover"))
        assertEquals(false, plan.getBoolean("ok"))
        assertEquals("E_UNAVAILABLE", plan.getString("code"))
        // Spatial direction needs no catalog and keeps working.
        val spatial = JSONObject(native.directionSpatial("""{"target":{"width":1080,"height":1920}}"""))
        assertEquals(true, spatial.getBoolean("ok"))
        assertEquals("default", spatial.getJSONObject("spatial").getString("source"))

        BridgeRuntime.setDirectionCatalogLoaderForTests(null)
        val restored = JSONObject(native.directionPlatforms())
        assertEquals(true, restored.getBoolean("ok"))
        assertEquals(6, restored.getJSONObject("catalog").getJSONArray("platforms").length())
    }

    @Test
    fun nativeMediaAndBudgetMethodsUseErrorEnvelope() {
        val budget = JSONObject(native.openDesignBudget())
        assertEquals(true, budget.getBoolean("ok"))
        assertTrue(budget.has("budget_usd"))
        assertTrue(budget.has("spent_usd"))
        assertTrue(budget.has("ledger"))
        val saved = JSONObject(native.openDesignSaveBudget("""{"budget_usd":2.5}"""))
        assertEquals(true, saved.getBoolean("ok"))
        assertEquals(2.5, saved.getDouble("budget_usd"), 0.0)
        assertEquals(true, JSONObject(native.openDesignSaveBudget("""{"budget_usd":0}""")).getBoolean("ok"))
        assertEquals("E_ARGUMENT", JSONObject(native.openDesignSaveBudget(null)).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.openDesignSaveBudget("not json")).getString("code"))

        val list = JSONObject(native.openDesignMediaList())
        assertEquals(true, list.getBoolean("ok"))
        assertTrue(list.has("media"))

        val missingMeta = JSONObject(native.openDesignMediaMeta("missing-id"))
        assertEquals(false, missingMeta.getBoolean("ok"))
        assertEquals("E_NOT_FOUND", missingMeta.getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.openDesignMediaMeta(null)).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.openDesignMediaMeta("../bad")).getString("code"))

        assertEquals("E_ARGUMENT", JSONObject(native.openDesignExportMedia(null, "save")).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.openDesignExportMedia("missing-id", null)).getString("code"))
        assertEquals("E_NOT_FOUND", JSONObject(native.openDesignExportMedia("missing-id", "save")).getString("code"))

        assertEquals("E_ARGUMENT", JSONObject(native.openDesignMediaVerify(null, "youtube")).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.openDesignMediaVerify("missing-id", null)).getString("code"))
        assertEquals("E_NOT_FOUND", JSONObject(native.openDesignMediaVerify("missing-id", "youtube")).getString("code"))

        assertEquals("E_ARGUMENT", JSONObject(native.openDesignNormalizeMedia(null, "youtube", "cover", null)).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.openDesignNormalizeMedia("missing-id", "youtube", null, null)).getString("code"))
        assertEquals("E_NOT_FOUND", JSONObject(native.openDesignNormalizeMedia("missing-id", "youtube", "cover", null)).getString("code"))
        // Optional 4th argument: the 3-argument JS arity must dispatch too.
        assertEquals("E_NOT_FOUND", JSONObject(native.openDesignNormalizeMedia("missing-id", "youtube", "cover")).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.openDesignNormalizeMedia("missing-id", "youtube", null)).getString("code"))

        // Optional kind argument on openDesignTaskStatus (1-arg and 2-arg arities).
        val taskStatus = JSONObject(native.openDesignTaskStatus("task-1", "video"))
        assertEquals(false, taskStatus.getBoolean("ok"))
        assertEquals("E_NO_CREDENTIAL", taskStatus.getString("code"))
        assertEquals("E_NO_CREDENTIAL", JSONObject(native.openDesignTaskStatus("task-1")).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(native.openDesignTaskStatus(null, "video")).getString("code"))
    }

    @Test
    fun selfImproveHistoryAcceptsCoverAndPaletteTargetsThroughBridge() {
        val entries = listOf(
            mapOf(
                "round" to 1, "target" to "cover", "candidate" to "cover-grid-v1",
                "baseline_ms" to 2.0, "best_ms" to 1.5, "candidate_ms" to 1.5,
                "guard_pass" to true, "guard_errors" to emptyList<String>(), "kept" to true,
                "reason" to "kept", "timestamp" to 1700000000000L,
            ),
            mapOf(
                "round" to 2, "target" to "palette", "candidate" to "palette-extract-v1",
                "baseline_ms" to 3.0, "best_ms" to 3.0, "candidate_ms" to 2.9,
                "guard_pass" to true, "guard_errors" to emptyList<String>(), "kept" to false,
                "reason" to "no_improvement", "timestamp" to 1700000001000L,
            ),
        )
        val saved = JSONObject(BridgeRuntime.saveSelfImproveHistoryJson(dev.rosebutton.apk.bridge.Json.stringify(entries)))
        assertEquals(true, saved.getBoolean("ok"))
        val history = saved.getJSONArray("history")
        assertEquals(2, history.length())
        assertEquals("cover", history.getJSONObject(0).getString("target"))
        assertEquals("palette", history.getJSONObject(1).getString("target"))
    }
}
