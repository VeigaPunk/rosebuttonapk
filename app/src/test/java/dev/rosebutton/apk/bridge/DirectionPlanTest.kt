package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class DirectionPlanTest {
    private fun catalogText(): String = Fixtures.read("direction/platforms.json")

    private fun catalog(): DirectionCatalog = DirectionPlan.parse(catalogText())

    private fun casesDoc(): LinkedHashMap<String, Any?> =
        OpenDesignJson.parseObject(Fixtures.read("direction/plan-cases.json"))

    private fun checkByName(plan: Map<String, Any?>, name: String): Map<String, Any?> {
        @Suppress("UNCHECKED_CAST")
        val checks = plan["checks"] as List<Map<String, Any?>>
        return checks.firstOrNull { it["name"] == name }
            ?: error("missing check $name in ${Json.stringify(plan["checks"])}")
    }

    @Test
    fun parsesProjectionAndRejectsBadCatalogs() {
        val catalog = catalog()
        assertEquals("rosebutton.direction.platforms.v1", catalog.schema)
        assertEquals("trndsttr-media", catalog.source["repo"])
        assertTrue(Regex("^[0-9a-f]{40}$").matches(catalog.source["revision"] as String))
        assertTrue(Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$").matches(catalog.source["generated_at"] as String))
        assertEquals(listOf("pornhub", "spotify", "tiktok", "vimeo", "x", "youtube"), catalog.platforms.map { it.id })

        val youtube = catalog.platforms.first { it.id == "youtube" }
        assertEquals("landscape", youtube.defaultFrame)
        assertEquals(3840, youtube.cover.width)
        assertEquals(2160, youtube.cover.height)
        assertEquals(listOf("jpg", "png"), youtube.cover.formats)
        assertEquals(52428800L, youtube.cover.maxBytes)
        assertEquals("thumbnails.set", youtube.cover.apiField)
        assertEquals("documented", youtube.cover.evidence)
        assertEquals("generated", youtube.cover.source)
        assertFalse(youtube.cover.noUpscale)
        assertNotNull(youtube.clip)
        assertEquals(1920, youtube.clip!!.width)
        assertEquals(1080, youtube.clip!!.height)
        assertEquals("16:9", youtube.clip!!.aspect)
        assertEquals(43200L, youtube.clip!!.maxSeconds)
        assertEquals("landscape", youtube.clip!!.frame)
        assertEquals("wrap_video", youtube.music.role)
        assertEquals(48000L, youtube.music.sampleRate)
        assertNull(youtube.music.channels)
        assertEquals(-14L, youtube.music.loudnessLufs)
        assertEquals(-1L, youtube.music.truePeakDbtp)
        assertEquals("landscape", youtube.music.wrap!!.frame)
        assertEquals("mp4", youtube.music.wrap!!.container)
        assertEquals("api", youtube.disclosure.surface)
        assertEquals("status.containsSyntheticMedia", youtube.disclosure.field)

        val spotify = catalog.platforms.first { it.id == "spotify" }
        assertNull(spotify.clip)
        assertNull(spotify.music.wrap)
        assertEquals("distributor", spotify.music.role)
        assertEquals(3000, spotify.music.cover!!.width)
        assertTrue(spotify.music.cover!!.noUpscale)
        assertTrue(spotify.cover.noUpscale)
        assertEquals("none", spotify.disclosure.surface)
        assertNull(spotify.disclosure.field)
        assertNull(spotify.disclosure.value)

        val pornhub = catalog.platforms.first { it.id == "pornhub" }
        assertEquals("clip_frame", pornhub.cover.source)
        assertEquals(emptyList<String>(), pornhub.cover.formats)
        assertNull(pornhub.cover.maxBytes)
        assertEquals("unsupported", pornhub.music.role)
        assertNull(pornhub.music.cover)
        assertNull(pornhub.music.wrap)

        val x = catalog.platforms.first { it.id == "x" }
        assertEquals(5000000L, x.cover.maxBytes)
        assertEquals(1280, x.music.cover!!.width)
        assertEquals(720, x.music.cover!!.height)
        assertEquals("landscape", x.music.wrap!!.frame)

        assertInvalid("{\"schema\":\"rosebutton.direction.platforms.v2\",\"source\":{},\"platforms\":[]}")
        assertInvalid("not json")
        assertInvalid("{\"schema\":\"rosebutton.direction.platforms.v1\",\"source\":{},\"platforms\":[]}")
        assertInvalid(
            "{\"schema\":\"rosebutton.direction.platforms.v1\"," +
                "\"source\":{\"repo\":\"trndsttr-media\",\"revision\":\"x\",\"generated_at\":\"y\"}," +
                "\"platforms\":[{\"id\":\"bad\"}]}",
        )
    }

    private fun assertInvalid(json: String) {
        try {
            DirectionPlan.parse(json)
            fail("expected invalid direction catalog: $json")
        } catch (error: OpenDesignException) {
            assertEquals(OpenDesignCodes.INVALID_ARGUMENTS, error.code)
            assertEquals("E_ARGUMENT", OpenDesignCodes.jsCode(error.code))
        }
    }

    @Test
    fun responseMapKeepsContractShapeAndKeyOrder() {
        val catalog = catalog()
        val actual = DirectionPlan.responseMap(catalog)
        assertEquals(listOf("ok", "schema", "source", "platforms"), actual.keys.toList())
        assertEquals(true, actual["ok"])
        assertEquals("rosebutton.direction.platforms.v1", actual["schema"])

        @Suppress("UNCHECKED_CAST")
        val platforms = actual["platforms"] as List<Map<String, Any?>>
        assertEquals(6, platforms.size)
        assertEquals(
            listOf("pornhub", "spotify", "tiktok", "vimeo", "x", "youtube"),
            platforms.map { it["id"] },
        )
        for (platform in platforms) {
            assertEquals(
                listOf("id", "default_frame", "profiles", "cover", "clip", "music", "disclosure"),
                platform.keys.toList(),
            )
            @Suppress("UNCHECKED_CAST")
            val cover = platform["cover"] as Map<String, Any?>
            val expectedCover = if (platform["id"] == "pornhub") {
                listOf("width", "height", "formats", "max_bytes", "api_field", "evidence", "source")
            } else if (platform["id"] == "spotify") {
                listOf("width", "height", "formats", "max_bytes", "api_field", "evidence", "no_upscale")
            } else {
                listOf("width", "height", "formats", "max_bytes", "api_field", "evidence")
            }
            assertEquals(expectedCover, cover.keys.toList())
            @Suppress("UNCHECKED_CAST")
            val clip = platform["clip"] as Map<String, Any?>?
            if (clip != null) {
                assertEquals(
                    listOf("width", "height", "aspect", "max_seconds", "frame", "evidence"),
                    clip.keys.toList(),
                )
            }
            @Suppress("UNCHECKED_CAST")
            val music = platform["music"] as Map<String, Any?>
            assertEquals(
                listOf(
                    "role", "ingestion", "accepted_containers", "audio_codecs", "sample_rate",
                    "bit_depth", "channels", "loudness_lufs", "true_peak_dbtp", "cover", "wrap",
                ),
                music.keys.toList(),
            )
            @Suppress("UNCHECKED_CAST")
            val disclosure = platform["disclosure"] as Map<String, Any?>
            assertEquals(listOf("surface", "field", "value", "evidence"), disclosure.keys.toList())
        }

        // Round-trip: parse -> responseMap reproduces every platform byte-for-byte in order.
        val parsedFixture = OpenDesignJson.parseObject(catalogText())
        val expected = LinkedHashMap<String, Any?>()
        expected["ok"] = true
        for ((key, value) in parsedFixture) expected[key] = value
        assertEquals(Json.stringify(expected), Json.stringify(actual))
    }

    @Test
    fun goldenPlanCasesMatchKotlinImplementation() {
        val catalog = catalog()
        val casesDocument = casesDoc()
        assertEquals("rosebutton.direction.plan-cases.v1", casesDocument["schema"])
        assertEquals("rosebutton.direction.platforms.v1", casesDocument["catalog_schema"])
        assertEquals(catalog.source["revision"], casesDocument["source_revision"])
        assertEquals("trndsttr-media", catalog.source["repo"])
        assertTrue((catalog.source["revision"] as String).matches(Regex("^[0-9a-f]{40}$")))
        @Suppress("UNCHECKED_CAST")
        val cases = casesDocument["cases"] as List<Map<String, Any?>>
        assertTrue(cases.size >= 30)
        var valid = 0
        var errors = 0
        val seen = HashSet<Pair<String, String>>()
        val errorPairs = HashSet<Pair<String, String>>()
        for (entry in cases) {
            val platform = entry["platform"] as String
            val role = entry["role"] as String
            assertTrue("duplicate plan case $platform/$role", seen.add(platform to role))
            if (entry.containsKey("error")) {
                errors += 1
                errorPairs.add(platform to role)
                @Suppress("UNCHECKED_CAST")
                val error = entry["error"] as Map<String, Any?>
                assertEquals("invalid_arguments", error["code"])
                assertEquals("E_ARGUMENT", error["js_code"])
                assertTrue((error["message"] as String).isNotBlank())
                try {
                    DirectionPlan.plan(catalog, platform, role)
                    fail("expected $platform/$role to throw")
                } catch (e: OpenDesignException) {
                    assertEquals(error["code"], e.code)
                    assertEquals(error["js_code"], OpenDesignCodes.jsCode(e.code))
                }
            } else {
                valid += 1
                @Suppress("UNCHECKED_CAST")
                val expected = entry["expect"] as LinkedHashMap<String, Any?>
                val actual = DirectionPlan.plan(catalog, platform, role)
                assertEquals("plan mismatch for $platform/$role", Json.stringify(expected), Json.stringify(actual))
                // Plan key order is contract-visible.
                assertEquals(
                    listOf(
                        "ok", "platform", "role", "kind", "width", "height", "aspect",
                        "formats", "max_bytes", "source", "provider", "disclosure", "checks",
                    ),
                    actual.keys.toList(),
                )
                @Suppress("UNCHECKED_CAST")
                val checks = actual["checks"] as List<Map<String, Any?>>
                for (entryCheck in checks) {
                    assertEquals(listOf("name", "status", "detail"), entryCheck.keys.toList())
                    assertEquals(true, entryCheck["status"] in setOf("pass", "skipped"))
                }
            }
        }
        assertEquals(25, valid)
        assertEquals(7, errors)
        assertEquals(
            setOf(
                "pornhub" to "music_cover",
                "pornhub" to "music_wrap",
                "pornhub" to "audio",
                "spotify" to "clip",
                "spotify" to "music_wrap",
                "myspace" to "cover",
                "youtube" to "poster",
            ),
            errorPairs,
        )
        val expectedMatrix = catalog.platforms.flatMap { platform ->
            listOf("cover", "clip", "music_cover", "music_wrap", "audio").map { platform.id to it }
        }.toSet() + setOf("myspace" to "cover", "youtube" to "poster")
        assertEquals(expectedMatrix, seen)
    }

    @Test
    fun allPlatformsAndRolesResolveOrReject() {
        val catalog = catalog()
        val roles = listOf("cover", "clip", "music_cover", "music_wrap", "audio")
        val expectedInvalid = mapOf(
            "pornhub" to setOf("music_cover", "music_wrap", "audio"),
            "spotify" to setOf("clip", "music_wrap"),
        )
        var valid = 0
        for (platform in catalog.platforms) {
            for (role in roles) {
                val shouldFail = expectedInvalid[platform.id]?.contains(role) == true
                if (shouldFail) {
                    try {
                        DirectionPlan.plan(catalog, platform.id, role)
                        fail("expected ${platform.id}/$role to be rejected")
                    } catch (error: OpenDesignException) {
                        assertEquals(OpenDesignCodes.INVALID_ARGUMENTS, error.code)
                    }
                } else {
                    valid += 1
                    val plan = DirectionPlan.plan(catalog, platform.id, role)
                    assertEquals(true, plan["ok"])
                    assertEquals(platform.id, plan["platform"])
                    assertEquals(role, plan["role"])
                    @Suppress("UNCHECKED_CAST")
                    val disclosure = plan["disclosure"] as Map<String, Any?>
                    assertEquals(listOf("surface", "field", "value"), disclosure.keys.toList())
                    assertEquals(platform.disclosure.surface, disclosure["surface"])
                    @Suppress("UNCHECKED_CAST")
                    val provider = plan["provider"] as Map<String, Any?>?
                    if (provider != null) {
                        assertEquals(listOf("aspect_ratio", "resolution", "model"), provider.keys.toList())
                        assertEquals(true, provider["model"] is String)
                    }
                }
            }
        }
        assertEquals(25, valid)

        for ((platform, role) in listOf("myspace" to "cover", "youtube" to "poster", "spotify" to "poster")) {
            try {
                DirectionPlan.plan(catalog, platform, role)
                fail("expected $platform/$role to throw")
            } catch (error: OpenDesignException) {
                assertEquals(OpenDesignCodes.INVALID_ARGUMENTS, error.code)
                assertEquals("E_ARGUMENT", OpenDesignCodes.jsCode(error.code))
            }
        }
    }

    @Test
    fun pornhubCoverUsesClipFrameAndSpotifyForbidsUpscaling() {
        val catalog = catalog()

        val pornhubCover = DirectionPlan.plan(catalog, "pornhub", "cover")
        assertEquals("clip_frame", pornhubCover["source"])
        assertEquals("image", pornhubCover["kind"])
        assertEquals(640, pornhubCover["width"])
        assertEquals(360, pornhubCover["height"])
        assertEquals("16:9", pornhubCover["aspect"])
        assertEquals(emptyList<String>(), pornhubCover["formats"])
        assertNull(pornhubCover["max_bytes"])
        assertNull(pornhubCover["provider"])
        assertEquals("skipped", checkByName(pornhubCover, "formats")["status"])
        assertEquals("skipped", checkByName(pornhubCover, "provider")["status"])
        assertEquals("pass", checkByName(pornhubCover, "source")["status"])
        assertTrue((checkByName(pornhubCover, "source")["detail"] as String).contains("clip_frame"))
        assertEquals(
            "web: AI-generated content self-declaration (upload form)=fully or partially AI-generated; operator_required",
            checkByName(pornhubCover, "disclosure")["detail"],
        )

        val pornhubClip = DirectionPlan.plan(catalog, "pornhub", "clip")
        assertEquals("video", pornhubClip["kind"])
        assertEquals("magi-2", (pornhubClip["provider"] as Map<*, *>)["model"])
        assertEquals("16:9", (pornhubClip["provider"] as Map<*, *>)["aspect_ratio"])
        assertEquals("1080p", (pornhubClip["provider"] as Map<*, *>)["resolution"])
        assertEquals("skipped", checkByName(pornhubClip, "max_seconds")["status"])
        assertEquals(
            "not projected; host media verify enforces delivery caps",
            checkByName(pornhubClip, "max_bytes")["detail"],
        )

        // Spotify clip is null, not a 1:1 video; the 3000x3000 entry is a cover canvas.
        try {
            DirectionPlan.plan(catalog, "spotify", "clip")
            fail("spotify clip must be rejected")
        } catch (error: OpenDesignException) {
            assertEquals(OpenDesignCodes.INVALID_ARGUMENTS, error.code)
        }
        try {
            DirectionPlan.plan(catalog, "spotify", "music_wrap")
            fail("spotify has no wrap")
        } catch (error: OpenDesignException) {
            assertEquals(OpenDesignCodes.INVALID_ARGUMENTS, error.code)
        }

        for (role in listOf("cover", "music_cover")) {
            val plan = DirectionPlan.plan(catalog, "spotify", role)
            assertEquals("image", plan["kind"])
            assertEquals(3000, plan["width"])
            assertEquals(3000, plan["height"])
            assertEquals("1:1", plan["aspect"])
            assertEquals("generated", plan["source"])
            @Suppress("UNCHECKED_CAST")
            val provider = plan["provider"] as Map<String, Any?>
            assertEquals(listOf("aspect_ratio", "resolution", "model"), provider.keys.toList())
            assertEquals("1:1", provider["aspect_ratio"])
            assertEquals("4K", provider["resolution"])
            assertEquals("nano-banana-3", provider["model"])
            val providerCheck = checkByName(plan, "provider")
            assertEquals("pass", providerCheck["status"])
            assertTrue((providerCheck["detail"] as String).contains("needs_4k"))
            assertFalse((providerCheck["detail"] as String).contains("upscale: true"))
            assertEquals("skipped", checkByName(plan, "disclosure")["status"])
            assertEquals("none; operator_required", checkByName(plan, "disclosure")["detail"])
            @Suppress("UNCHECKED_CAST")
            val disclosure = plan["disclosure"] as Map<String, Any?>
            assertEquals("none", disclosure["surface"])
            assertNull(disclosure["field"])
            assertNull(disclosure["value"])
        }

        val spotifyAudio = DirectionPlan.plan(catalog, "spotify", "audio")
        assertEquals("audio", spotifyAudio["kind"])
        assertNull(spotifyAudio["width"])
        assertNull(spotifyAudio["height"])
        assertNull(spotifyAudio["aspect"])
        assertEquals(listOf("wav", "flac"), spotifyAudio["formats"])
        assertEquals("audio", spotifyAudio["source"])
        assertEquals("elevenlabs-music-v2", (spotifyAudio["provider"] as Map<*, *>)["model"])
        assertEquals("distributor", checkByName(spotifyAudio, "music_role")["detail"])
        assertEquals("pcm_s24le/pcm_s16le/flac; 44100 Hz; 24-bit; 2ch", checkByName(spotifyAudio, "audio_spec")["detail"])
        assertEquals("-14 LUFS / -1 dBTP", checkByName(spotifyAudio, "loudness")["detail"])
        assertEquals("skipped", checkByName(spotifyAudio, "wrap")["status"])
    }

    @Test
    fun xUsesDistinctCoverMusicCoverAndMusicWrapTargets() {
        val catalog = catalog()
        val cover = DirectionPlan.plan(catalog, "x", "cover")
        val musicCover = DirectionPlan.plan(catalog, "x", "music_cover")
        val musicWrap = DirectionPlan.plan(catalog, "x", "music_wrap")

        assertEquals(1080, cover["width"])
        assertEquals(1920, cover["height"])
        assertEquals("9:16", cover["aspect"])
        assertEquals("image", cover["kind"])
        assertEquals(5000000L, cover["max_bytes"])
        assertEquals("pass", checkByName(cover, "max_bytes")["status"])

        assertEquals(1280, musicCover["width"])
        assertEquals(720, musicCover["height"])
        assertEquals("16:9", musicCover["aspect"])
        assertEquals("image", musicCover["kind"])

        // ytchan media._plan_wrap targets profiles[music.wrap.frame] (landscape -> 1920x1080),
        // not music.cover (1280x720), so the wrap video target follows the live source.
        assertEquals(1920, musicWrap["width"])
        assertEquals(1080, musicWrap["height"])
        assertEquals("16:9", musicWrap["aspect"])
        assertEquals("video", musicWrap["kind"])
        assertEquals(listOf("mp4"), musicWrap["formats"])
        // The wrap is composed locally (still cover + audio); AMR video generation is not the route.
        assertNull(musicWrap["provider"])
        assertEquals("skipped", checkByName(musicWrap, "provider")["status"])
        assertEquals(
            "compose: still cover + audio mux; no AMR video generation",
            checkByName(musicWrap, "provider")["detail"],
        )
        assertEquals(
            "frame=landscape container=mp4 (still cover + audio mux; host media render authoritative)" +
                "; cover 1280x720 -> 1920x1080",
            checkByName(musicWrap, "wrap")["detail"],
        )
        assertEquals("pass", checkByName(musicWrap, "disclosure")["status"])
        assertEquals("api: made_with_ai=true", checkByName(musicWrap, "disclosure")["detail"])

        val clip = DirectionPlan.plan(catalog, "x", "clip")
        assertEquals(1080, clip["width"])
        assertEquals(1920, clip["height"])
        assertEquals("9:16", clip["aspect"])
        assertEquals("skipped", checkByName(clip, "max_seconds")["status"])
    }

    @Test
    fun tiktokAndYoutubeTargetsCarryPlatformRules() {
        val catalog = catalog()
        val tiktok = DirectionPlan.plan(catalog, "tiktok", "cover")
        assertEquals(listOf("jpg"), tiktok["formats"])
        assertEquals(1080, tiktok["width"])
        assertEquals(1920, tiktok["height"])
        assertEquals("9:16", tiktok["aspect"])
        assertNull(tiktok["max_bytes"])
        assertEquals("api: post_info.is_aigc=true", checkByName(tiktok, "disclosure")["detail"])
        assertEquals("skipped", checkByName(tiktok, "max_bytes")["status"])

        val tiktokAudio = DirectionPlan.plan(catalog, "tiktok", "audio")
        // No audio-only delivery container on wrap_video platforms: the bed is wrapped into MP4.
        assertEquals(emptyList<String>(), tiktokAudio["formats"])
        assertEquals("skipped", checkByName(tiktokAudio, "formats")["status"])
        assertEquals("skipped", checkByName(tiktokAudio, "loudness")["status"])
        assertEquals(
            "frame=portrait container=mp4; host media render authoritative",
            checkByName(tiktokAudio, "wrap")["detail"],
        )
        val youtubeAudio = DirectionPlan.plan(catalog, "youtube", "audio")
        assertEquals(
            "frame=landscape container=mp4; host media render authoritative; cover 3840x2160 -> 1920x1080",
            checkByName(youtubeAudio, "wrap")["detail"],
        )

        val youtubeCover = DirectionPlan.plan(catalog, "youtube", "cover")
        assertEquals(3840, youtubeCover["width"])
        assertEquals(2160, youtubeCover["height"])
        assertEquals(52428800L, youtubeCover["max_bytes"])
        assertEquals("pass", checkByName(youtubeCover, "max_bytes")["status"])
        assertEquals("52428800", checkByName(youtubeCover, "max_bytes")["detail"])
        @Suppress("UNCHECKED_CAST")
        val provider = youtubeCover["provider"] as Map<String, Any?>
        assertEquals("gpt-image-2", provider["model"])
        assertEquals("16:9", provider["aspect_ratio"])
        assertEquals("4K", provider["resolution"])
        assertFalse((checkByName(youtubeCover, "provider")["detail"] as String).contains("upscale"))

        val youtubeClip = DirectionPlan.plan(catalog, "youtube", "clip")
        assertEquals("43200s", checkByName(youtubeClip, "max_seconds")["detail"])

        val vimeoCover = DirectionPlan.plan(catalog, "vimeo", "cover")
        assertEquals("web: Includes AI-generated content that appears real=true; operator_required", checkByName(vimeoCover, "disclosure")["detail"])
        assertEquals("skipped", checkByName(vimeoCover, "max_bytes")["status"])
    }

    @Test
    fun rejectsMalformedCatalogStructureAndTypes() {
        val base = """
            {"schema":"rosebutton.direction.platforms.v1",
             "source":{"repo":"trndsttr-media","revision":"r","generated_at":"2026-01-01T00:00:00Z"},
             "platforms":[%s]}
        """.trimIndent()
        fun platform(
            idJson: String = "\"synthetic\"",
            defaultFrame: String = "\"landscape\"",
            profiles: String = """{"landscape":{"width":1920,"height":1080}}""",
            cover: String =
                """{"width":640,"height":360,"formats":[],"max_bytes":null,"api_field":null,"evidence":"documented"}""",
            clip: String =
                """{"width":1920,"height":1080,"aspect":"16:9","max_seconds":null,"frame":"landscape","evidence":"documented"}""",
            music: String =
                """{"role":"unsupported","ingestion":"none","accepted_containers":[],"audio_codecs":[],""" +
                    """"sample_rate":null,"bit_depth":null,"channels":null,"loudness_lufs":null,""" +
                    """"true_peak_dbtp":null,"cover":null,"wrap":null}""",
            disclosure: String = """{"surface":"none","field":null,"value":null,"evidence":"unavailable"}""",
        ): String =
            """{"id":$idJson,"default_frame":$defaultFrame,"profiles":$profiles,"cover":$cover,""" +
                """"clip":$clip,"music":$music,"disclosure":$disclosure}"""

        fun expectInvalid(label: String, platformJson: String, platformsJson: String? = null) {
            val json = base.format(platformsJson ?: platformJson)
            try {
                DirectionPlan.parse(json)
                fail("expected parse failure: $label")
            } catch (error: OpenDesignException) {
                assertEquals(label, OpenDesignCodes.INVALID_ARGUMENTS, error.code)
            }
        }

        // Duplicate platform ids must be rejected rather than silently choosing the first.
        expectInvalid("duplicate id", platform(), "${platform()},${platform()}")
        // Positive dimensions only.
        expectInvalid("zero width", platform(cover = """{"width":0,"height":360,"formats":[],"max_bytes":null,"api_field":null,"evidence":"d"}"""))
        expectInvalid("negative profile", platform(profiles = """{"landscape":{"width":-1,"height":1080}}"""))
        expectInvalid("fractional width", platform(cover = """{"width":640.5,"height":360,"formats":[],"max_bytes":null,"api_field":null,"evidence":"d"}"""))
        // Type errors.
        expectInvalid("string width", platform(cover = """{"width":"640","height":360,"formats":[],"max_bytes":null,"api_field":null,"evidence":"d"}"""))
        expectInvalid("formats not list", platform(cover = """{"width":640,"height":360,"formats":"jpg","max_bytes":null,"api_field":null,"evidence":"d"}"""))
        expectInvalid("negative max_bytes", platform(cover = """{"width":640,"height":360,"formats":[],"max_bytes":-1,"api_field":null,"evidence":"d"}"""))
        expectInvalid("huge max_bytes", platform(cover = """{"width":640,"height":360,"formats":[],"max_bytes":1e300,"api_field":null,"evidence":"d"}"""))
        expectInvalid("unknown cover source", platform(cover = """{"width":640,"height":360,"formats":[],"max_bytes":null,"api_field":null,"evidence":"d","source":"magic"}"""))
        expectInvalid("unknown music role", platform(music = """{"role":"streaming","ingestion":"none","accepted_containers":[],"audio_codecs":[],"sample_rate":null,"bit_depth":null,"channels":null,"loudness_lufs":null,"true_peak_dbtp":null,"cover":null,"wrap":null}"""))
        expectInvalid("numeric disclosure", platform(disclosure = """{"surface":"api","field":"x","value":3,"evidence":"d"}"""))
        expectInvalid("none disclosure with field", platform(disclosure = """{"surface":"none","field":"x","value":null,"evidence":"d"}"""))
        expectInvalid("api disclosure without field", platform(disclosure = """{"surface":"api","field":null,"value":true,"evidence":"d"}"""))
        // Clip must equal the default_frame profile and its reduced aspect.
        expectInvalid("clip aspect mismatch", platform(clip = """{"width":1920,"height":1080,"aspect":"4:3","max_seconds":null,"frame":"landscape","evidence":"d"}"""))
        expectInvalid("clip profile mismatch", platform(clip = """{"width":1280,"height":720,"aspect":"16:9","max_seconds":null,"frame":"landscape","evidence":"d"}"""))
        expectInvalid("negative clip duration", platform(clip = """{"width":1920,"height":1080,"aspect":"16:9","max_seconds":-2,"frame":"landscape","evidence":"d"}"""))
        // music role consistency
        expectInvalid("wrap_video without cover", platform(music = """{"role":"wrap_video","ingestion":"upload","accepted_containers":["mp4"],"audio_codecs":["aac"],"sample_rate":48000,"bit_depth":null,"channels":null,"loudness_lufs":null,"true_peak_dbtp":null,"cover":null,"wrap":{"frame":"landscape","container":"mp4"}}"""))
        expectInvalid("distributor with wrap", platform(music = """{"role":"distributor","ingestion":"distributor","accepted_containers":["wav"],"audio_codecs":["flac"],"sample_rate":44100,"bit_depth":24,"channels":2,"loudness_lufs":-14,"true_peak_dbtp":-1,"cover":{"width":3000,"height":3000,"formats":["jpg"],"max_bytes":null},"wrap":{"frame":"landscape","container":"mp4"}}"""))
        // valid baseline parses, proving the helper is not always failing
        assertNotNull(DirectionPlan.parse(base.format(platform())))
    }

    private fun basePlatform(
        id: String = "synthetic",
        cover: LinkedHashMap<String, Any?>? = null,
        clip: LinkedHashMap<String, Any?>? = null,
        music: LinkedHashMap<String, Any?>? = null,
        profiles: LinkedHashMap<String, Any?>? = null,
        defaultFrame: String = "portrait",
    ): DirectionCatalog {
        val coverMap = cover ?: Json.obj(
            "width" to 3000,
            "height" to 3000,
            "formats" to listOf("jpg", "png"),
            "max_bytes" to null,
            "api_field" to null,
            "evidence" to "documented",
        )
        val clipMap = clip ?: Json.obj(
            "width" to 1080,
            "height" to 1920,
            "aspect" to "9:16",
            "max_seconds" to null,
            "frame" to "portrait",
            "evidence" to "documented",
        )
        val musicMap = music ?: Json.obj(
            "role" to "distributor",
            "ingestion" to "distributor",
            "accepted_containers" to listOf("wav", "flac"),
            "audio_codecs" to listOf("flac"),
            "sample_rate" to 44100,
            "bit_depth" to 24,
            "channels" to 2,
            "loudness_lufs" to -14,
            "true_peak_dbtp" to -1,
            "cover" to Json.obj(
                "width" to 3000,
                "height" to 3000,
                "formats" to listOf("jpg", "png"),
                "max_bytes" to null,
            ),
            "wrap" to null,
        )
        val profilesMap = profiles ?: Json.obj(
            "landscape" to Json.obj("width" to 1920, "height" to 1080),
            "portrait" to Json.obj("width" to 1080, "height" to 1920),
            "square" to Json.obj("width" to 3000, "height" to 3000),
        )
        val platform = Json.obj(
            "id" to id,
            "default_frame" to defaultFrame,
            "profiles" to profilesMap,
            "cover" to coverMap,
            "clip" to clipMap,
            "music" to musicMap,
            "disclosure" to Json.obj("surface" to "none", "field" to null, "value" to null, "evidence" to "unavailable"),
        )
        return DirectionPlan.parse(
            Json.stringify(
                Json.obj(
                    "schema" to "rosebutton.direction.platforms.v1",
                    "source" to Json.obj(
                        "repo" to "trndsttr-media",
                        "revision" to "test",
                        "generated_at" to "2026-01-01T00:00:00Z",
                    ),
                    "platforms" to listOf(platform),
                ),
            ),
        )
    }

    @Test
    fun providerSelectionCoversTargetWithoutUpscalingWhenPossible() {
        // 3000x3000 without no_upscale: published 3K 1:1 pair (3072) covers, no upscale.
        val plain = basePlatform()
        val plainPlan = DirectionPlan.plan(plain, "synthetic", "cover")
        @Suppress("UNCHECKED_CAST")
        val plainProvider = plainPlan["provider"] as Map<String, Any?>
        assertEquals("seedream-5.0", plainProvider["model"])
        assertEquals("1:1", plainProvider["aspect_ratio"])
        assertEquals("3K", plainProvider["resolution"])
        val plainDetail = checkByName(plainPlan, "provider")["detail"] as String
        assertFalse(plainDetail.contains("upscale: true"))
        assertFalse(plainDetail.contains("needs_4k"))

        // 9000x9000 exceeds every published 1:1 pair (8K = 8192), even on a no_upscale
        // platform: the plan reports both needs_4k and upscale rather than hiding it.
        val oversizedSquare = basePlatform(
            cover = Json.obj(
                "width" to 9000,
                "height" to 9000,
                "formats" to listOf("jpg", "png"),
                "max_bytes" to null,
                "api_field" to null,
                "evidence" to "documented",
                "no_upscale" to true,
            ),
        )
        val oversizedPlan = DirectionPlan.plan(oversizedSquare, "synthetic", "cover")
        @Suppress("UNCHECKED_CAST")
        val oversizedProvider = oversizedPlan["provider"] as Map<String, Any?>
        assertEquals("4K", oversizedProvider["resolution"])
        val oversizedDetail = checkByName(oversizedPlan, "provider")["detail"] as String
        assertTrue(oversizedDetail.contains("needs_4k"))
        assertTrue(oversizedDetail.contains("upscale: true"))

        // Spotify no_upscale rule: prefer 4K 1:1 and report needs_4k.
        val noUpscale = basePlatform(
            cover = Json.obj(
                "width" to 3000,
                "height" to 3000,
                "formats" to listOf("jpg", "png"),
                "max_bytes" to null,
                "api_field" to null,
                "evidence" to "documented",
                "no_upscale" to true,
            ),
        )
        val noUpscalePlan = DirectionPlan.plan(noUpscale, "synthetic", "cover")
        @Suppress("UNCHECKED_CAST")
        val noUpscaleProvider = noUpscalePlan["provider"] as Map<String, Any?>
        assertEquals("1:1", noUpscaleProvider["aspect_ratio"])
        assertEquals("4K", noUpscaleProvider["resolution"])
        assertEquals("nano-banana-3", noUpscaleProvider["model"])
        assertTrue((checkByName(noUpscalePlan, "provider")["detail"] as String).contains("needs_4k"))

        // 10000x5625 16:9 exceeds the largest published 8K 16:9 pair (8192x4608):
        // fall back to the smallest available pair and record upscale: true.
        val huge = basePlatform(
            cover = Json.obj(
                "width" to 10000,
                "height" to 5625,
                "formats" to listOf("jpg", "png"),
                "max_bytes" to null,
                "api_field" to null,
                "evidence" to "documented",
            ),
        )
        val hugePlan = DirectionPlan.plan(huge, "synthetic", "cover")
        @Suppress("UNCHECKED_CAST")
        val hugeProvider = hugePlan["provider"] as Map<String, Any?>
        assertEquals("seedream-5.0-flash", hugeProvider["model"])
        assertEquals("16:9", hugeProvider["aspect_ratio"])
        assertEquals("1K", hugeProvider["resolution"])
        assertTrue((checkByName(hugePlan, "provider")["detail"] as String).contains("upscale: true"))

        // 1280x720 16:9 clip: 720p covers exactly; magi-2 lacks 720p so happywan is selected.
        val smallClip = basePlatform(
            defaultFrame = "landscape",
            profiles = Json.obj(
                "landscape" to Json.obj("width" to 1280, "height" to 720),
                "portrait" to Json.obj("width" to 1080, "height" to 1920),
                "square" to Json.obj("width" to 3000, "height" to 3000),
            ),
            clip = Json.obj(
                "width" to 1280,
                "height" to 720,
                "aspect" to "16:9",
                "max_seconds" to 60,
                "frame" to "landscape",
                "evidence" to "documented",
            ),
        )
        val clipPlan = DirectionPlan.plan(smallClip, "synthetic", "clip")
        @Suppress("UNCHECKED_CAST")
        val clipProvider = clipPlan["provider"] as Map<String, Any?>
        assertEquals("happywan", clipProvider["model"])
        assertEquals("16:9", clipProvider["aspect_ratio"])
        assertEquals("720p", clipProvider["resolution"])
        assertFalse((checkByName(clipPlan, "provider")["detail"] as String).contains("upscale"))
        assertEquals("60s", checkByName(clipPlan, "max_seconds")["detail"])

        // 1080x1920 9:16 clip: 1080p magi-2 covers exactly.
        val portraitClip = basePlatform()
        val portraitPlan = DirectionPlan.plan(portraitClip, "synthetic", "clip")
        @Suppress("UNCHECKED_CAST")
        val portraitProvider = portraitPlan["provider"] as Map<String, Any?>
        assertEquals("magi-2", portraitProvider["model"])
        assertEquals("9:16", portraitProvider["aspect_ratio"])
        assertEquals("1080p", portraitProvider["resolution"])

        // 2160x3840 9:16 exceeds 1080p (1080x1920); 4K (2160x3840) covers, so no upscale.
        val fourKClip = basePlatform(
            profiles = Json.obj(
                "portrait" to Json.obj("width" to 2160, "height" to 3840),
            ),
            clip = Json.obj(
                "width" to 2160,
                "height" to 3840,
                "aspect" to "9:16",
                "max_seconds" to null,
                "frame" to "portrait",
                "evidence" to "documented",
            ),
        )
        val fourKPlan = DirectionPlan.plan(fourKClip, "synthetic", "clip")
        @Suppress("UNCHECKED_CAST")
        val fourKProvider = fourKPlan["provider"] as Map<String, Any?>
        assertEquals("4K", fourKProvider["resolution"])
        assertFalse((checkByName(fourKPlan, "provider")["detail"] as String).contains("upscale"))

        // 2000x3000 2:3 is not published by any video model: no provider pair exists,
        // so the clip plan must fail closed instead of inventing an aspect.
        val unsupportedVideo = basePlatform(
            clip = Json.obj(
                "width" to 2000,
                "height" to 3000,
                "aspect" to "2:3",
                "max_seconds" to null,
                "frame" to "portrait",
                "evidence" to "documented",
            ),
            profiles = Json.obj(
                "portrait" to Json.obj("width" to 2000, "height" to 3000),
            ),
            defaultFrame = "portrait",
        )
        try {
            DirectionPlan.plan(unsupportedVideo, "synthetic", "clip")
            fail("expected no video provider pair for 2:3 2000x3000")
        } catch (error: OpenDesignException) {
            assertEquals(OpenDesignCodes.INVALID_ARGUMENTS, error.code)
        }
    }
}
