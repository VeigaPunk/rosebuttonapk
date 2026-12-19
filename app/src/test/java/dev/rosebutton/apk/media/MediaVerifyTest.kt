package dev.rosebutton.apk.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaVerifyTest {
    private val catalog = MediaFixtures.jsonObject("platforms.json")

    @Test
    fun verdictShapeMatchesContract() {
        val probe = mapOf(
            "container" to "mp4",
            "bytes" to 1_000_000,
            "duration" to 10.0,
            "video_codec" to "h264",
            "width" to 1080,
            "height" to 1920,
            "pix_fmt" to "yuv420p",
        )
        val result = MediaVerify.verify(probe, catalog, "tiktok", "clip")
        assertEquals(
            listOf("ok", "platform", "role", "checks", "portable", "host_authoritative"),
            result.keys.toList(),
        )
        assertEquals(true, result["ok"])
        assertEquals("tiktok", result["platform"])
        assertEquals("clip", result["role"])
        assertEquals(true, result["portable"])
        assertEquals(true, result["host_authoritative"])
        @Suppress("UNCHECKED_CAST")
        val checks = result["checks"] as List<Map<String, Any?>>
        assertTrue(checks.any { it["name"] == "dimensions" && it["status"] == "pass" })
    }

    @Test
    fun allFixtureCasesMatchExpectedVerdict() {
        val cases = MediaFixtures.cases("verify-cases.json")
        for (case in cases) {
            val name = case["name"] as String
            val platform = case["platform"] as String
            val role = case["role"] as String
            val probe = case["probe"] as Map<String, Any?>
            val expectOk = case["expect_ok"] as Boolean
            val result = MediaVerify.verify(probe, catalog, platform, role)
            assertEquals("$name ok", expectOk, result["ok"])
            assertEquals("$name platform", platform, result["platform"])
            assertEquals("$name role", role, result["role"])
            assertEquals("$name portable", true, result["portable"])
            assertEquals("$name host_authoritative", true, result["host_authoritative"])
            @Suppress("UNCHECKED_CAST")
            val checks = result["checks"] as List<Map<String, Any?>>
            val expectedChecks = case["expect_checks"] as Map<*, *>
            val byName = checks.associateBy { it["name"] as String }
            for ((checkName, expectedStatus) in expectedChecks) {
                assertEquals("$name check $checkName", expectedStatus, byName[checkName as String]?.get("status"))
            }
        }
    }

    @Test
    fun platformMapOverloadMatchesCatalogOverload() {
        val platform = MediaPolicy.findPlatform(catalog, "spotify")!!
        val probe = mapOf(
            "container" to "wav",
            "bytes" to 30_000_000,
            "duration" to 180.0,
            "audio_codec" to "pcm_s24le",
            "sample_rate" to 44_100,
            "channels" to 2,
        )
        val fromMap = MediaVerify.verify(probe, platform, "audio")
        val fromCatalog = MediaVerify.verify(probe, catalog, "spotify", "audio")
        assertEquals(fromCatalog, fromMap)
        assertEquals(true, fromMap["ok"])
    }

    @Test
    fun unknownPlatformRoleAndSpotifyClipReturnArgumentError() {
        val unknownPlatform = MediaVerify.verify(mapOf("bytes" to 1), catalog, "myspace", "clip")
        assertFalse(unknownPlatform["ok"] as Boolean)
        assertEquals("E_ARGUMENT", unknownPlatform["code"])
        assertEquals(true, unknownPlatform["portable"])
        assertEquals(true, unknownPlatform["host_authoritative"])
        assertEquals(emptyList<Any>(), unknownPlatform["checks"])

        val unknownRole = MediaVerify.verify(
            mapOf("bytes" to 1),
            MediaPolicy.findPlatform(catalog, "youtube")!!,
            "bogus",
        )
        assertFalse(unknownRole["ok"] as Boolean)
        assertEquals("E_ARGUMENT", unknownRole["code"])

        val spotifyClip = MediaVerify.verify(
            mapOf("bytes" to 1),
            catalog,
            "spotify",
            "clip",
        )
        assertFalse(spotifyClip["ok"] as Boolean)
        assertEquals("E_ARGUMENT", spotifyClip["code"])
        assertTrue((spotifyClip["message"] as String).contains("clip"))
    }

    @Test
    fun unknownConstraintsAreSkippedNeverFailed() {
        val probe = mapOf(
            "container" to "mp4",
            "bytes" to 1_000_000,
            "duration" to 10.0,
            "video_codec" to "h264",
            "width" to 1080,
            "height" to 1920,
            "pix_fmt" to "yuv420p",
        )
        val result = MediaVerify.verify(probe, catalog, "x", "clip")
        assertEquals(true, result["ok"])
        @Suppress("UNCHECKED_CAST")
        val checks = result["checks"] as List<Map<String, Any?>>
        val byName = checks.associateBy { it["name"] as String }
        assertEquals("skipped", byName["max_bytes"]!!["status"])
        assertEquals("skipped", byName["max_duration_seconds"]!!["status"])
        assertEquals("skipped", byName["sample_rate"]!!["status"])
        assertEquals("skipped", byName["channels"]!!["status"])
    }
}
