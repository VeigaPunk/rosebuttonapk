package dev.rosebutton.apk.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaPolicyTest {
    private val catalog = MediaFixtures.jsonObject("platforms.json")

    private fun platform(id: String): Map<String, Any?> =
        MediaPolicy.findPlatform(catalog, id) ?: error("missing platform $id")

    @Test
    fun targetsMatchContractForAllPlatforms() {
        val youtubeCover = MediaPolicy.targetFor(catalog, "youtube", "cover")!!
        assertEquals("image", youtubeCover.kind)
        assertEquals(3840, youtubeCover.width)
        assertEquals(2160, youtubeCover.height)
        assertEquals(listOf("jpg", "png"), youtubeCover.formats)
        assertEquals(52_428_800L, youtubeCover.maxBytes)
        assertEquals("generated", youtubeCover.source)

        val youtubeClip = MediaPolicy.targetFor(catalog, "youtube", "clip")!!
        assertEquals("video", youtubeClip.kind)
        assertEquals(1920, youtubeClip.width)
        assertEquals(1080, youtubeClip.height)
        assertEquals("16:9", youtubeClip.aspect)
        assertEquals(43_200.0, youtubeClip.maxSeconds!!, 0.0)

        val tiktokCover = MediaPolicy.targetFor(catalog, "tiktok", "cover")!!
        assertEquals(1080, tiktokCover.width)
        assertEquals(1920, tiktokCover.height)
        assertEquals(listOf("jpg"), tiktokCover.formats)
        assertNull(tiktokCover.maxBytes)
        val tiktokClip = MediaPolicy.targetFor(catalog, "tiktok", "clip")!!
        assertEquals(1080, tiktokClip.width)
        assertEquals(1920, tiktokClip.height)
        assertEquals(600.0, tiktokClip.maxSeconds!!, 0.0)

        val xCover = MediaPolicy.targetFor(catalog, "x", "cover")!!
        assertEquals(1080, xCover.width)
        assertEquals(1920, xCover.height)
        assertEquals(5_000_000L, xCover.maxBytes)
        val xMusicCover = MediaPolicy.targetFor(catalog, "x", "music_cover")!!
        assertEquals(1280, xMusicCover.width)
        assertEquals(720, xMusicCover.height)
        val xMusicWrap = MediaPolicy.targetFor(catalog, "x", "music_wrap")!!
        assertEquals(1920, xMusicWrap.width)
        assertEquals(1080, xMusicWrap.height)
        assertEquals(listOf("mp4"), xMusicWrap.formats)

        val pornhubCover = MediaPolicy.targetFor(catalog, "pornhub", "cover")!!
        assertEquals(640, pornhubCover.width)
        assertEquals(360, pornhubCover.height)
        assertTrue(pornhubCover.formats.isEmpty())
        assertNull(pornhubCover.maxBytes)
        assertEquals("clip_frame", pornhubCover.source)
        val pornhubClip = MediaPolicy.targetFor(catalog, "pornhub", "clip")!!
        assertEquals(1920, pornhubClip.width)
        assertEquals(1080, pornhubClip.height)
        assertNull(MediaPolicy.targetFor(catalog, "pornhub", "music_cover"))
        assertNull(MediaPolicy.targetFor(catalog, "pornhub", "music_wrap"))
        assertNull(MediaPolicy.targetFor(catalog, "pornhub", "audio"))

        val spotifyCover = MediaPolicy.targetFor(catalog, "spotify", "cover")!!
        assertEquals(3000, spotifyCover.width)
        assertEquals(3000, spotifyCover.height)
        assertFalse(spotifyCover.allowUpscale)
        assertNull(MediaPolicy.targetFor(catalog, "spotify", "clip"))
        assertNull(MediaPolicy.targetFor(catalog, "spotify", "music_wrap"))
        val spotifyAudio = MediaPolicy.targetFor(catalog, "spotify", "audio")!!
        assertEquals("audio", spotifyAudio.kind)
        assertEquals(44_100, spotifyAudio.sampleRate)
        assertEquals(24, spotifyAudio.bitDepth)
        assertEquals(2, spotifyAudio.channels)
        assertEquals(listOf("wav", "flac"), spotifyAudio.acceptedContainers)
        assertTrue(spotifyAudio.audioCodecs.contains("pcm_s24le"))
        assertTrue(spotifyAudio.audioCodecs.contains("flac"))

        val vimeoCover = MediaPolicy.targetFor(catalog, "vimeo", "cover")!!
        assertEquals(1920, vimeoCover.width)
        assertEquals(1080, vimeoCover.height)
        assertEquals(86_400.0, MediaPolicy.targetFor(catalog, "vimeo", "clip")!!.maxSeconds!!, 0.0)
    }

    @Test
    fun coverSourceRules() {
        assertEquals("clip_frame", MediaPolicy.coverSource("pornhub"))
        assertEquals("no_clip", MediaPolicy.coverSource("spotify"))
        assertEquals("generated", MediaPolicy.coverSource("youtube"))
        assertEquals("generated", MediaPolicy.coverSource("tiktok"))
        assertEquals("clip_frame", MediaPolicy.coverSource(platform("pornhub")))
        assertEquals("no_clip", MediaPolicy.coverSource(platform("spotify")))
    }

    @Test
    fun targetForAcceptsCatalogKeyedMapAndExplicitFields() {
        val keyed = mapOf("youtube" to platform("youtube"))
        val fromKeyed = MediaPolicy.targetFor(keyed, "youtube", "cover")!!
        assertEquals(3840, fromKeyed.width)
        val fromPlatformMap = MediaPolicy.targetFor(platform("tiktok"), "clip")!!
        assertEquals(1080, fromPlatformMap.width)
        assertEquals(1920, fromPlatformMap.height)

        val explicit = MediaPolicy.targetFor(
            platform = "x",
            role = "cover",
            width = 1080,
            height = 1920,
            formats = listOf("jpg"),
            maxBytes = 5_000_000L,
        )!!
        assertEquals("image", explicit.kind)
        assertEquals("x", explicit.platform)
        assertEquals(5_000_000L, explicit.maxBytes)

        val explicitAudio = MediaPolicy.targetFor(
            platform = "spotify",
            role = "audio",
            sampleRate = 44_100,
            channels = 2,
            formats = listOf("wav", "flac"),
        )!!
        assertEquals("audio", explicitAudio.kind)
        assertEquals(44_100, explicitAudio.sampleRate)

        assertNull(MediaPolicy.targetFor("youtube", "bogus", width = 10, height = 10))
        assertNull(MediaPolicy.targetFor("youtube", "cover", width = 0, height = 10))
    }

    @Test
    fun disclosureCasesMatchPlatformProfiles() {
        val cases = MediaFixtures.cases("disclosure-cases.json")
        for (case in cases) {
            val platformId = case["platform"] as String
            val expect = case["expect"] as Map<*, *>
            val disclosure = MediaPolicy.disclosureFor(catalog, platformId)
            assertEquals("surface for $platformId", expect["surface"], disclosure["surface"])
            assertEquals("field for $platformId", expect["field"], disclosure["field"])
            if (expect.containsKey("value")) {
                assertEquals("value for $platformId", expect["value"], disclosure["value"])
            }
            if (expect.containsKey("operator_required")) {
                assertNull("operator_required for $platformId", disclosure["operator_required"])
            }
            if (expect["operator_required_non_null"] == true) {
                assertNotNull("operator_required for $platformId", disclosure["operator_required"])
                assertTrue((disclosure["operator_required"] as String).isNotEmpty())
            }
        }
        val spotifyNone = MediaPolicy.disclosureFor("spotify", "none")
        assertEquals("none", spotifyNone["surface"])
        assertNotNull(spotifyNone["operator_required"])
        val spotifyApi = MediaPolicy.disclosureFor("spotify", "api")
        assertEquals("api", spotifyApi["surface"])
        assertNull(spotifyApi["operator_required"])
    }

    @Test
    fun normalizePlanCasesMatchGeometry() {
        val cases = MediaFixtures.cases("normalize-cases.json")
        for (case in cases) {
            val name = case["name"] as String
            val src = (case["src"] as List<*>).map { (it as Number).toInt() }
            val target = (case["target"] as List<*>).map { (it as Number).toInt() }
            val focal = (case["focal"] as List<*>).map { (it as Number).toDouble() }
            val fit = case["fit"] as String
            val allowUpscale = case["allow_upscale"] as Boolean
            val plan = MediaPolicy.normalizePlan(
                src[0], src[1], target[0], target[1], fit, allowUpscale, focal[0], focal[1],
            )
            val expect = case["expect"] as Map<*, *>
            assertEquals("$name scale_x", (expect["scale_x"] as Number).toDouble(), plan.scaleX, 1e-9)
            val expectedScaleY = (expect["scale_y"] as? Number)?.toDouble() ?: (expect["scale_x"] as Number).toDouble()
            assertEquals("$name scale_y", expectedScaleY, plan.scaleY, 1e-9)
            val crop = expect["crop"] as List<*>
            assertEquals("$name crop.x", (crop[0] as Number).toInt(), plan.cropX)
            assertEquals("$name crop.y", (crop[1] as Number).toInt(), plan.cropY)
            assertEquals("$name crop.w", (crop[2] as Number).toInt(), plan.cropW)
            assertEquals("$name crop.h", (crop[3] as Number).toInt(), plan.cropH)
            val dst = expect["dst"] as List<*>
            assertEquals("$name dst.x", (dst[0] as Number).toInt(), plan.dstX)
            assertEquals("$name dst.y", (dst[1] as Number).toInt(), plan.dstY)
            assertEquals("$name dst.w", (dst[2] as Number).toInt(), plan.dstW)
            assertEquals("$name dst.h", (dst[3] as Number).toInt(), plan.dstH)
            assertEquals("$name pad", expect["pad"], plan.pad)
            assertEquals("$name upscaled", expect["upscaled"], plan.upscaled)
            assertEquals("$name needs_upscale", expect["needs_upscale"], plan.needsUpscale)
        }
    }

    @Test
    fun normalizePlanRejectsInvalidArguments() {
        assertThrows(IllegalArgumentException::class.java) {
            MediaPolicy.normalizePlan(0, 100, 100, 100, "contain", true)
        }
        assertThrows(IllegalArgumentException::class.java) {
            MediaPolicy.normalizePlan(100, 100, 100, 100, "zoom", true)
        }
        val clamped = MediaPolicy.normalizePlan(4000, 4000, 1080, 1920, "cover", true, -1.0, 2.0)
        assertEquals(0.0, clamped.focalX, 0.0)
        assertEquals(1.0, clamped.focalY, 0.0)
    }

    @Test
    fun portableCheckCasesMatchExpectedStatuses() {
        val cases = MediaFixtures.cases("verify-cases.json")
        for (case in cases) {
            val name = case["name"] as String
            val platformId = case["platform"] as String
            val role = case["role"] as String
            val probe = case["probe"] as Map<String, Any?>
            val checks = MediaPolicy.portableChecks(probe, catalog, platformId, role)
            assertTrue("$name should emit checks", checks.isNotEmpty())
            val byName = checks.associateBy { it["name"] as String }
            for (c in checks) {
                assertEquals("$name check keys", listOf("name", "status", "detail"), c.keys.toList())
                val status = c["status"] as String
                assertTrue("$name invalid status $status", status == "pass" || status == "fail" || status == "skipped")
                assertTrue("$name missing detail", (c["detail"] as? String)?.isNotEmpty() == true)
            }
            val expectOk = case["expect_ok"] as Boolean
            assertEquals("$name verdict", expectOk, MediaPolicy.verifyVerdict(checks))
            val expectedChecks = case["expect_checks"] as Map<*, *>
            for ((checkName, expectedStatus) in expectedChecks) {
                val actual = byName[checkName as String]
                assertNotNull("$name missing check $checkName", actual)
                assertEquals("$name check $checkName", expectedStatus, actual!!["status"])
            }
        }
    }

    @Test
    fun verifyVerdictTreatsSkippedAsOkAndFailAsFailure() {
        assertTrue(MediaPolicy.verifyVerdict(emptyList()))
        assertTrue(
            MediaPolicy.verifyVerdict(
                listOf(
                    linkedMapOf("name" to "a", "status" to "pass", "detail" to ""),
                    linkedMapOf("name" to "b", "status" to "skipped", "detail" to ""),
                ),
            ),
        )
        assertFalse(
            MediaPolicy.verifyVerdict(
                listOf(
                    linkedMapOf("name" to "a", "status" to "pass", "detail" to ""),
                    linkedMapOf("name" to "b", "status" to "fail", "detail" to ""),
                ),
            ),
        )
    }

    @Test
    fun portableChecksRejectUnknownRoleAndMissingTarget() {
        assertThrows(IllegalArgumentException::class.java) {
            MediaPolicy.portableChecks(mapOf("bytes" to 1), platform("youtube"), "bogus")
        }
        assertThrows(IllegalArgumentException::class.java) {
            MediaPolicy.portableChecks(mapOf("bytes" to 1), platform("pornhub"), "audio")
        }
        assertThrows(IllegalArgumentException::class.java) {
            MediaPolicy.portableChecks(mapOf("bytes" to 1), platform("spotify"), "clip")
        }
    }

    @Test
    fun compactCatalogWithoutDeliveryFieldsUsesFrozenFallbackConstraints() {
        val tiktok = platform("tiktok").toMutableMap()
        for (key in listOf("accepted_containers", "video_codecs", "audio_codecs", "max_bytes", "max_duration_seconds")) {
            tiktok.remove(key)
        }
        val overBytes = mapOf(
            "container" to "mp4", "bytes" to 4_000_000_001L, "duration" to 601.0,
            "video_codec" to "h264", "width" to 1080, "height" to 1920, "pix_fmt" to "yuv420p",
        )
        val checks = MediaPolicy.portableChecks(overBytes, tiktok, "clip")
        val byName = checks.associateBy { it["name"] as String }
        assertEquals("fail", byName["max_bytes"]!!["status"])
        assertEquals("fail", byName["max_duration_seconds"]!!["status"])
        assertEquals("pass", byName["container"]!!["status"])
        assertEquals("pass", byName["video_codec"]!!["status"])
        assertEquals("skipped", byName["audio_codec"]!!["status"])
        // Unknown pid still honours clip.max_seconds when the delivery cap is absent.
        val custom = mapOf(
            "id" to "custom",
            "clip" to mapOf("width" to 1080, "height" to 1920, "max_seconds" to 5.0),
            "music" to mapOf("role" to "wrap_video", "wrap" to mapOf("frame" to "portrait", "container" to "mp4")),
            "profiles" to mapOf("portrait" to mapOf("width" to 1080, "height" to 1920)),
            "video_codecs" to listOf("h264"),
        )
        val clipChecks = MediaPolicy.portableChecks(
            mapOf(
                "container" to "mp4", "bytes" to 1000, "duration" to 6.0,
                "video_codec" to "h264", "width" to 1080, "height" to 1920,
            ),
            custom,
            "clip",
        )
        val clipByName = clipChecks.associateBy { it["name"] as String }
        assertEquals("fail", clipByName["max_duration_seconds"]!!["status"])
    }

    @Test
    fun platformLookupNormalizesCaseAndWhitespace() {
        val target = MediaPolicy.targetFor(catalog, " YouTube ", "cover")!!
        assertEquals("youtube", target.platform)
        assertEquals(3840, target.width)
        val map = MediaVerify.verify(
            mapOf("format" to "jpg", "width" to 3840, "height" to 2160, "bytes" to 1000),
            catalog,
            " Youtube ",
            "cover",
        )
        assertEquals(true, map["ok"])
        assertEquals("youtube", map["platform"])
    }
}
