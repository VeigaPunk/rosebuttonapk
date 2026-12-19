package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class AmrMediaWireTest {
    private val catalog: OpenDesignCatalog by lazy { AmrMediaFixtures.catalog() }

    private fun expectError(code: String, block: () -> Unit): OpenDesignException {
        try {
            block()
            fail("expected error $code")
        } catch (e: OpenDesignException) {
            assertEquals(code, e.code)
            return e
        }
        error("unreachable")
    }

    private fun dry(request: String): LinkedHashMap<String, Any?> = OpenDesignWire.dryRun(catalog, request)

    @Suppress("UNCHECKED_CAST")
    private fun body(result: Map<String, Any?>): Map<String, Any?> = result["body"] as Map<String, Any?>

    @Suppress("UNCHECKED_CAST")
    private fun map(value: Any?): Map<String, Any?> = value as Map<String, Any?>

    @Suppress("UNCHECKED_CAST")
    private fun list(value: Any?): List<Any?> = value as List<Any?>

    @Test
    fun bundledCatalogParsesAllEightKinds() {
        assertEquals(OpenDesignKinds.ALL, catalog.kinds())
        assertEquals(9, catalog.models.size)
        assertEquals(1, catalog.imageModels().size)
        assertEquals(2, catalog.modelsFor("video").size)
        assertEquals(1, catalog.modelsFor("3d_generations").size)
        assertEquals(1, catalog.modelsFor("world_generations").size)
        assertEquals("vid-1", catalog.requireModel("vid-1", "video").id)
        assertEquals("model-3d", catalog.requireModel("model-3d", "3d_generations").id)
        expectError(OpenDesignCodes.MODEL_NOT_FOUND) { catalog.requireModel("model-3d", "video") }
        expectError(OpenDesignCodes.MODEL_NOT_FOUND) { catalog.requireModel("missing") }

        val vid = catalog.requireModel("vid-1", "video")
        assertEquals(listOf(4L, 5L, 6L, 7L, 8L, 9L, 10L), vid.durations)
        assertEquals(listOf("1080p"), vid.resolutions)
        assertEquals(listOf("16:9", "9:16", "1:1"), vid.ratios)
        assertEquals(4, vid.maxInputImages)
        assertEquals(2, vid.maxInputVideos)
        assertEquals(2, vid.maxInputAudios)
        assertEquals(6, vid.maxTotalInputs)
        assertEquals("per_second", vid.priceUnit)
        assertEquals("\$0.08 / second", vid.price)
        assertEquals(3, vid.endpoints.size)
        assertEquals(31457280L, vid.maxFileBytes)
        assertEquals(10485760L, map(vid.byModalityLimits["image"])["max_file_bytes"])

        val speech = catalog.requireModel("aud-speech", "audio_speech")
        assertEquals(listOf("en-voice", "zh-voice"), speech.voices)
        assertEquals(1024, speech.maxPromptLength)
        val generation = catalog.requireModel("aud-gen", "audio_generations")
        assertEquals(listOf("text", "reference_image", "reference_audio", "reference_video", "separate_audio", "dubbing_video"), generation.modes)
        assertEquals(listOf("text_to_model", "image_to_model", "motion", "format"), catalog.requireModel("model-3d", "3d_generations").operations)

        val response = catalog.responseMap()
        assertEquals(9, (response["models"] as List<*>).size)
        assertEquals(1, (response["imageModels"] as List<*>).size)
        assertEquals(OpenDesignKinds.ALL, response["kinds"])
        assertEquals("img-1", response["defaultModel"])
    }

    @Test
    fun r16LikeBundledCatalogParsesEndpointDetails() {
        val parsed = OpenDesignCatalog.parseBundled(AmrMediaFixtures.r16LikeBundledJson)
        assertEquals("bundled", parsed.source)
        assertEquals("r16-v1", parsed.catalogVersion)
        val magi = parsed.requireModel("magi-2", "video")
        assertEquals(listOf(5L, 4L, 6L, 7L, 8L, 9L, 10L), magi.durations)
        assertEquals(listOf("1080p"), magi.resolutions)
        assertEquals(listOf("16:9", "9:16"), magi.ratios)
        assertEquals(3, magi.endpoints.size)
        assertEquals(10, magi.maxInputImages)
        assertEquals("per_second", magi.priceUnit)

        val dry = OpenDesignWire.dryRun(
            parsed,
            """{"kind":"video","model":"magi-2","prompt":"a clip","ratio":"16:9","duration":5,"resolution":"1080p","generateAudio":true}""",
        )
        assertEquals("POST /api/v1/media/videos/tasks", dry["route"])
        assertEquals(0.4, dry["estimated_usd"] as Double, 0.0)
        val built = body(dry)
        assertEquals(5L, built["duration"])
        assertEquals("16:9", built["ratio"])
        assertEquals("1080p", built["resolution"])
        assertEquals(true, built["generate_audio"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.dryRun(parsed, """{"kind":"video","model":"magi-2","prompt":"x","generateAudio":false}""")
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.dryRun(parsed, """{"kind":"video","model":"magi-2","prompt":"x","foo":1}""")
        }
    }

    @Test
    fun livePublicCatalogNormalizes3dAndWorldKinds() {
        val parsed = OpenDesignCatalog.parseLive(AmrMediaFixtures.publicAllKindsJson, "public")
        assertEquals(OpenDesignKinds.ALL, parsed.kinds())
        assertEquals(8, parsed.models.size)
        assertEquals("3d_generations", parsed.requireModel("t").kind)
        assertEquals("world_generations", parsed.requireModel("w").kind)
        assertEquals(listOf("v1"), parsed.requireModel("s", "audio_speech").voices)
        assertEquals("public", parsed.source)
        assertEquals("pub-all", parsed.catalogVersion)
    }

    @Test
    fun r16NestedEndpointDetailsBuildAudioAndSpatialSchemas() {
        val json = """
            {"schemaVersion":2,"models":[
              {"id":"r16-speech","kind":"audio_speech","name":"R16 Speech","entitled":true,
               "endpoints":["/api/v1/media/audio/speech","/api/v1/media/audio/tasks/{taskId}"],
               "endpoint_details":[{"path":"/api/v1/media/audio/speech","parameters":[
                 {"path":"model","required":true,"type":"string","const":"r16-speech"},
                 {"path":"voice","required":true,"type":"string","enum":["v1"]},
                 {"path":"parameters","required":true,"type":"object"},
                 {"path":"parameters.text","required":true,"type":"string","minLength":1},
                 {"path":"parameters.audio_params","required":false,"type":"object"},
                 {"path":"parameters.audio_params.format","required":false,"type":"string","enum":["mp3","wav"]},
                 {"path":"parameters.audio_params.sample_rate","required":false,"type":"integer","enum":[24000,48000]}
               ]}],
               "limits":{"max_prompt_length":1024},
               "pricing_public":{"display":"${'$'}0.03 / 1K characters","unit":"per_1000_characters","tiers":[]},
               "voices":["v1"],"capabilities":{}},
              {"id":"r16-3d","kind":"3d_generations","name":"R16 3D","entitled":true,
               "endpoints":["/api/v1/media/3d/tasks","/api/v1/media/3d/tasks/{taskId}","/api/v1/media/3d/tasks/{taskId}/content"],
               "endpoint_details":[{"path":"/api/v1/media/3d/tasks","parameters":[
                 {"path":"model","required":true,"type":"string","const":"r16-3d"},
                 {"path":"operation","required":true,"type":"string","enum":["text_to_model","motion"]},
                 {"path":"prompt","required":false,"type":"string","maxLength":128},
                 {"path":"parameters","required":false,"type":"object"},
                 {"path":"parameters.face_limit","required":false,"type":"integer","minimum":1},
                 {"path":"parameters.result_format","required":false,"type":"string","enum":["GLB","STL"]}
               ]}],
               "limits":{"max_prompt_length":1024},
               "pricing_public":{"display":"${'$'}0.8 / task","unit":"per_task","tiers":[]},
               "voices":[],"capabilities":{}}
            ]}
        """.trimIndent()
        val parsed = OpenDesignCatalog.parseBundled(json)
        val speech = OpenDesignWire.dryRun(
            parsed,
            """{"kind":"audio_speech","model":"r16-speech","prompt":"hi","voice":"v1","outputFormat":"mp3","sampleRate":24000}""",
        )
        val speechParams = map(body(speech)["parameters"])
        assertEquals("hi", speechParams["text"])
        assertEquals(mapOf("format" to "mp3", "sample_rate" to 24000L), speechParams["audio_params"])
        assertEquals(0.03 * 2.0 / 1000.0, speech["estimated_usd"] as Double, 1e-12)
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.dryRun(
                parsed,
                """{"kind":"audio_speech","model":"r16-speech","prompt":"hi","voice":"v1","sampleRate":22050}""",
            )
        }

        val threeD = OpenDesignWire.dryRun(
            parsed,
            """{"kind":"3d_generations","model":"r16-3d","operation":"text_to_model","prompt":"cube","parameters":{"face_limit":10,"result_format":"GLB"}}""",
        )
        assertEquals("POST /api/v1/media/3d/tasks", threeD["route"])
        assertEquals(0.8, threeD["estimated_usd"] as Double, 0.0)
        assertEquals(mapOf("face_limit" to 10L, "result_format" to "GLB"), body(threeD)["parameters"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.dryRun(
                parsed,
                """{"kind":"3d_generations","model":"r16-3d","operation":"text_to_model","prompt":"cube","parameters":{"made_up":1}}""",
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.dryRun(
                parsed,
                """{"kind":"3d_generations","model":"r16-3d","operation":"bogus","prompt":"cube"}""",
            )
        }
    }

    @Test
    fun compactMultiKindBundledRowsSynthesizeSchemas() {
        val compactJson = """
            {"schemaVersion":2,"models":[
              {"id":"c-vid","kind":"video","name":"Compact Video","entitled":true,
               "price":"${'$'}0.1 / second","priceUnit":"per_second","priceTiers":[{"label":"720p","usd":0.1}],
               "capabilities":{"max_input_images":2,"durations":{"values":[5],"default":5},"resolutions":{"values":["720p"]},"ratios":{"values":["16:9"]}}},
              {"id":"c-speech","kind":"audio_speech","name":"Compact Speech","entitled":true,
               "price":"${'$'}0.03 / 1K characters","priceUnit":"per_1000_characters","voices":["v1"]}
            ]}
        """.trimIndent()
        val parsed = OpenDesignCatalog.parseBundled(compactJson)
        assertEquals(listOf("video", "audio_speech"), parsed.kinds())
        val video = OpenDesignWire.dryRun(
            parsed,
            """{"kind":"video","model":"c-vid","prompt":"clip","ratio":"16:9","duration":5,"resolution":"720p"}""",
        )
        assertEquals("POST /api/v1/media/videos/tasks", video["route"])
        assertEquals(0.5, video["estimated_usd"] as Double, 1e-9)
        val speech = OpenDesignWire.dryRun(
            parsed,
            """{"kind":"audio_speech","model":"c-speech","prompt":"hi","voice":"v1"}""",
        )
        assertEquals("POST /api/v1/media/audio/speech", speech["route"])
        assertEquals("hi", map(body(speech)["parameters"])["text"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.dryRun(
                parsed,
                """{"kind":"audio_speech","model":"c-speech","prompt":"hi","voice":"nope"}""",
            )
        }
    }

    @Test
    fun dryRunBuildsAllEightKinds() {
        val expectedKeys = setOf(
            "ok", "dryRun", "kind", "model", "route", "body", "uploads", "estimated_usd", "price",
        )

        val image = dry("""{"model":"img-1","prompt":"cover","aspectRatio":"1:1","resolution":"1K"}""")
        assertEquals(expectedKeys, image.keys)
        assertEquals("image", image["kind"])
        assertEquals("img-1", image["model"])
        assertEquals("POST /api/v1/media/images/generations", image["route"])
        assertEquals(0.02, image["estimated_usd"] as Double, 0.0)
        assertEquals(emptyList<String>(), image["uploads"])

        val video = dry("""{"kind":"video","model":"vid-1","prompt":"clip","ratio":"16:9","duration":5,"resolution":"1080p","generateAudio":true}""")
        assertEquals("video", video["kind"])
        assertEquals("POST /api/v1/media/videos/tasks", video["route"])
        assertEquals(0.4, video["estimated_usd"] as Double, 0.0)
        assertEquals("\$0.08 / second", video["price"])
        val videoBody = body(video)
        assertEquals("vid-1", videoBody["model"])
        assertEquals("clip", videoBody["prompt"])
        assertEquals("16:9", videoBody["ratio"])
        assertEquals(5L, videoBody["duration"])
        assertEquals("1080p", videoBody["resolution"])
        assertEquals(true, videoBody["generate_audio"])

        val speech = dry("""{"kind":"audio_speech","model":"aud-speech","prompt":"hello","voice":"en-voice","outputFormat":"mp3","sampleRate":24000}""")
        assertEquals("audio_speech", speech["kind"])
        assertEquals("POST /api/v1/media/audio/speech", speech["route"])
        assertEquals(0.03 * 5.0 / 1000.0, speech["estimated_usd"] as Double, 1e-12)
        val speechBody = body(speech)
        assertEquals("en-voice", speechBody["voice"])
        val speechParams = map(speechBody["parameters"])
        assertEquals("hello", speechParams["text"])
        assertEquals(mapOf("format" to "mp3", "sample_rate" to 24000L), speechParams["audio_params"])

        val music = dry("""{"kind":"audio_music","model":"aud-music","prompt":"bed","musicLengthMs":30000,"forceInstrumental":true}""")
        assertEquals("POST /api/v1/media/audio/music", music["route"])
        assertEquals(0.075, music["estimated_usd"] as Double, 1e-9)
        val musicParams = map(body(music)["parameters"])
        assertEquals("bed", musicParams["prompt"])
        assertEquals(30000L, musicParams["music_length_ms"])
        assertEquals(true, musicParams["force_instrumental"])

        val sfx = dry("""{"kind":"audio_sound_effects","model":"aud-sfx","prompt":"whoosh","loop":false,"durationSeconds":2,"promptInfluence":0.5,"outputFormat":"mp3","enableLogging":false}""")
        assertEquals("POST /api/v1/media/audio/sound-effects", sfx["route"])
        assertNull(sfx["estimated_usd"])
        val sfxParams = map(body(sfx)["parameters"])
        assertEquals("whoosh", sfxParams["text"])
        assertEquals(false, sfxParams["loop"])
        assertEquals(2L, sfxParams["duration_seconds"])
        assertEquals(0.5, sfxParams["prompt_influence"] as Double, 0.0)
        assertEquals("mp3", sfxParams["output_format"])
        assertEquals(false, sfxParams["enable_logging"])

        val generation = dry("""{"kind":"audio_generations","model":"aud-gen","prompt":"ambience","outputFormat":"mp3","audioConfig":{"sample_rate":24000},"include":["subtitles.srt"]}""")
        assertEquals("POST /api/v1/media/audio/generations", generation["route"])
        assertEquals(0.05, generation["estimated_usd"] as Double, 1e-9)
        val genBody = body(generation)
        assertEquals("ambience", genBody["prompt"])
        assertEquals("mp3", genBody["output_format"])
        assertEquals(mapOf("sample_rate" to 24000L), genBody["audio_config"])
        assertEquals(listOf("subtitles.srt"), genBody["include"])

        val threeD = dry("""{"kind":"3d_generations","model":"model-3d","operation":"text_to_model","prompt":"cube","parameters":{"face_limit":1000,"result_format":"GLB"}}""")
        assertEquals("POST /api/v1/media/3d/tasks", threeD["route"])
        assertEquals(0.8, threeD["estimated_usd"] as Double, 0.0)
        assertEquals("\$0.8 / task", threeD["price"])
        val threeDBody = body(threeD)
        assertEquals("text_to_model", threeDBody["operation"])
        assertEquals("cube", threeDBody["prompt"])
        assertEquals(mapOf("face_limit" to 1000L, "result_format" to "GLB"), threeDBody["parameters"])

        val world = dry("""{"kind":"world_generations","model":"model-world","operation":"atlasGenerate","prompt":"scene","parameters":{"seed":7,"returnDepth":true}}""")
        assertEquals("POST /api/v1/media/worlds/tasks", world["route"])
        assertEquals(1.0, world["estimated_usd"] as Double, 0.0)
        assertEquals("\$1 / task", world["price"])
        val worldBody = body(world)
        assertEquals("atlasGenerate", worldBody["operation"])
        assertEquals(mapOf("seed" to 7L, "returnDepth" to true), worldBody["parameters"])
    }

    @Test
    fun videoReferencesRolesUploadsAndValidation() {
        val prepared = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"kind":"video","model":"vid-1","prompt":"clip","references":[{"file":"frame.png","role":"first_frame"}],"videoReferences":["ma_vid"],"audioReferences":["clip.wav"],"ratio":"9:16","duration":6,"resolution":"1080p"}""",
            ),
        )
        assertEquals(listOf("frame.png", "clip.wav"), prepared.uploads)
        assertEquals(2, prepared.uploadSlots.size)
        val images = list(prepared.body["images"])
        assertEquals("first_frame", map(images[0])["role"])
        assertEquals("\$upload:0", map(images[0])["asset_id"])
        assertEquals("ma_vid", map(list(prepared.body["videos"])[0])["asset_id"])
        assertEquals("\$upload:1", map(list(prepared.body["audios"])[0])["asset_id"])
        assertEquals(0.48, prepared.estimatedUsd!!, 1e-9)
        OpenDesignWire.applyUploads(prepared, listOf("ma_frame", "ma_audio"))
        assertEquals("ma_frame", map(list(prepared.body["images"])[0])["asset_id"])
        assertEquals("ma_audio", map(list(prepared.body["audios"])[0])["asset_id"])

        // A plain reference string defaults to role "reference" only when published.
        val defaultRole = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"kind":"video","model":"vid-1","prompt":"x","references":["frame.png"]}"""),
        )
        assertEquals("reference", map(list(defaultRole.body["images"])[0])["role"])
        val framesOnly = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"kind":"video","model":"vid-role","prompt":"x","references":[{"file":"f.png","role":"first_frame"}]}"""),
        )
        assertEquals("first_frame", map(list(framesOnly.body["images"])[0])["role"])
        val roleErr = expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"kind":"video","model":"vid-role","prompt":"x","references":["f.png"]}"""),
            )
        }
        assertTrue(roleErr.message!!.contains("published role"))
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"kind":"video","model":"vid-1","prompt":"x","references":[{"file":"f.png","role":"weird"}]}"""),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"kind":"video","model":"vid-1","prompt":"x","seed":1}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"kind":"video","model":"vid-1","prompt":"x","foo":1}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"kind":"video","model":"vid-1","prompt":"x","duration":99}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"kind":"video","model":"vid-1","prompt":"x","references":["a.png","b.png","c.png","d.png","e.png"]}"""),
            )
        }
    }

    @Test
    fun audioBodiesAndVoiceValidation() {
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"kind":"audio_speech","model":"aud-speech","prompt":"hi"}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"kind":"audio_speech","model":"aud-speech","prompt":"hi","voice":"nope"}"""),
            )
        }
        val conflict = expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"audio_speech","model":"aud-speech","prompt":"hi","voice":"en-voice","audioParams":{"sample_rate":48000},"sampleRate":24000}""",
                ),
            )
        }
        assertTrue(conflict.message!!.contains("conflicting sample_rate"))
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"kind":"audio_music","model":"aud-music","prompt":"bed","outputFormat":"mp3"}"""),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"kind":"audio_speech","model":"aud-speech","prompt":"hi","voice":"en-voice","extra":{"made_up":1}}"""),
            )
        }
    }

    @Test
    fun audioGenerationModesUploadsAndValidation() {
        val dubbing = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"kind":"audio_generations","model":"aud-gen","dubbingVideo":"clip.mp4","dubbingConfig":{"target_language":"en"},"include":["video_url","subtitles.srt"]}""",
            ),
        )
        assertEquals(listOf("clip.mp4"), dubbing.uploads)
        assertEquals("\$upload:0", dubbing.body["dubbing_video_asset_id"])
        assertEquals(mapOf("target_language" to "en"), dubbing.body["dubbing_config"])
        assertEquals(listOf("video_url", "subtitles.srt"), dubbing.body["include"])
        assertFalse(dubbing.body.containsKey("prompt"))

        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"audio_generations","model":"aud-gen","prompt":"x","dubbingVideo":"clip.mp4","dubbingConfig":{"target_language":"en"}}""",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"kind":"audio_generations","model":"aud-gen","dubbingVideo":"clip.mp4"}"""),
            )
        }
        val separate = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"kind":"audio_generations","model":"aud-gen","prompt":"split","separateAudio":"a.wav"}""",
            ),
        )
        assertEquals(listOf("a.wav"), separate.uploads)
        assertEquals("\$upload:0", separate.body["separate_audio_asset_id"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"audio_generations","model":"aud-gen","prompt":"x","separateAudio":"a.wav","referenceImage":"i.png"}""",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"audio_generations","model":"aud-gen","prompt":"x","referenceAudios":["a.wav","b.wav","c.wav"],"referenceSpeakers":["s1","s2","s3","s4"]}""",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"audio_generations","model":"aud-gen","prompt":"x","outputFormat":"ogg_opus","audioConfig":{"sample_rate":24000}}""",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"audio_generations","model":"aud-gen","prompt":"x","extra":{"output_format":"mp3"}}""",
                ),
            )
        }
        val refImage = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"kind":"audio_generations","model":"aud-gen","prompt":"x","referenceImage":"i.png"}""",
            ),
        )
        assertEquals(listOf("i.png"), refImage.uploads)
        assertEquals("\$upload:0", refImage.body["reference_image_asset_id"])
        val refAudio = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"kind":"audio_generations","model":"aud-gen","prompt":"x","referenceAudios":["a.wav","ma_a2"],"referenceSpeakers":["s1"]}""",
            ),
        )
        assertEquals(listOf("a.wav"), refAudio.uploads)
        assertEquals(listOf("\$upload:0", "ma_a2"), refAudio.body["reference_audio_asset_ids"])
        assertEquals(listOf("s1"), refAudio.body["reference_speakers"])
        assertEquals(1, refAudio.uploadSlots.size)
    }

    @Test
    fun spatialOperationsNativePathAndValidation() {
        val native = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"kind":"3d_generations","model":"model-3d","operation":"/v3/tasks:create","parameters":{"face_limit":10}}""",
            ),
        )
        assertEquals("/v3/tasks:create", native.body["operation"])
        assertEquals(mapOf("face_limit" to 10L), native.body["parameters"])

        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"kind":"3d_generations","model":"model-3d","operation":"bogus"}"""),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"kind":"3d_generations","model":"model-3d","operation":"text_to_model"}"""),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"3d_generations","model":"model-3d","operation":"text_to_model","prompt":"x","parameters":{"made_up":1}}""",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"3d_generations","model":"model-3d","operation":"text_to_model","prompt":"${"a".repeat(129)}"}""",
                ),
            )
        }
        val withImage = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"kind":"3d_generations","model":"model-3d","operation":"image_to_model","imageAssetIds":["mesh.png"]}""",
            ),
        )
        assertEquals(listOf("mesh.png"), withImage.uploads)
        assertEquals(listOf("\$upload:0"), withImage.body["image_asset_ids"])
        OpenDesignWire.applyUploads(withImage, listOf("ma_mesh"))
        assertEquals(listOf("ma_mesh"), withImage.body["image_asset_ids"])

        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"world_generations","model":"model-world","operation":"atlasGenerate","parameters":{"seed":-1}}""",
                ),
            )
        }
    }

    @Test
    fun parseTaskResponseArtifactsAndAssetIds() {
        val task = OpenDesignWire.parseTaskResponse(
            """{"task_id":"task-art","status":"succeeded",
                "artifacts":[{"name":"model.glb","url":"https://secret.example/x?sig=1"},{"name":"../bad"},{"name":"thumb.png"}],
                "assets":[{"url":"https://storage.example/a.mp4?sig=1","mime_type":"video/mp4"},{"asset_id":"ma_asset1"}]}""",
            expectedTaskId = "task-art",
        )
        assertEquals(listOf("model.glb", "thumb.png"), task.artifacts)
        assertEquals(2, task.assets.size)
        assertEquals("ma_asset1", task.assets[1].assetId)
        val summary = Json.stringify(OpenDesignWire.taskSummary(task))
        assertFalse(summary.contains("secret.example"))
        assertFalse(summary.contains("sig="))
    }

    @Test
    fun sidecarWritesKindRolePlatformDuration() {
        val record = OpenDesignSidecar.build(
            OpenDesignSidecarInput(
                model = "vid-1",
                prompt = "",
                output = OpenDesignSidecarOutput(
                    name = "video.mp4",
                    sha256 = "b".repeat(64),
                    bytes = 1234,
                    width = 1920,
                    height = 1080,
                    durationSeconds = 5.2,
                    postprocess = listOf("scale"),
                ),
                role = "clip",
                platform = "youtube",
                providerTaskId = "task-1",
                startedAt = "2026-12-16T00:00:00Z",
                finishedAt = "2026-12-16T00:00:01Z",
                kind = "video",
                durationSeconds = 5.0,
            ),
        )
        assertEquals("video", record["kind"])
        assertEquals("clip", record["role"])
        assertEquals("youtube", record["platform"])
        assertEquals(true, record["synthetic"])
        val request = map(record["request"])
        assertEquals(5.0, request["duration_seconds"] as Double, 0.0)
        val output = map(record["output"])
        assertEquals(5.2, output["duration_seconds"] as Double, 0.0)
        assertEquals(1920, output["width"])
        assertEquals(1080, output["height"])
        assertEquals(listOf("scale"), output["postprocess"])

        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignSidecar.build(
                OpenDesignSidecarInput(
                    model = "img-1",
                    prompt = "",
                    output = OpenDesignSidecarOutput("image.png", "a".repeat(64), 10, 1, 1),
                    startedAt = "2026-12-16T00:00:00Z",
                    finishedAt = "2026-12-16T00:00:01Z",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignSidecar.build(
                OpenDesignSidecarInput(
                    model = "vid-1",
                    prompt = "x",
                    output = OpenDesignSidecarOutput("video.mp4", "a".repeat(64), 10),
                    startedAt = "2026-12-16T00:00:00Z",
                    finishedAt = "2026-12-16T00:00:01Z",
                    kind = "3d",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignSidecar.build(
                OpenDesignSidecarInput(
                    model = "vid-1",
                    prompt = "x",
                    output = OpenDesignSidecarOutput("video.mp4", "a".repeat(64), 10),
                    platform = "bad platform",
                    startedAt = "2026-12-16T00:00:00Z",
                    finishedAt = "2026-12-16T00:00:01Z",
                    kind = "video",
                ),
            )
        }
    }

    @Test
    fun applyUploadsReplacesImageReferencesAndPlaceholders() {
        val image = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"model":"img-1","prompt":"edit","references":["frame.png","ma_ref"]}""",
            ),
        )
        assertEquals(listOf("frame.png", "ma_ref"), image.body["images"])
        assertEquals(listOf("frame.png"), image.uploads)
        OpenDesignWire.applyUploads(image, listOf("ma_up"))
        assertEquals(listOf("ma_up", "ma_ref"), image.body["images"])

        val video = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"kind":"video","model":"vid-1","prompt":"clip","references":[{"file":"frame.png","role":"first_frame"}]}""",
            ),
        )
        assertEquals("\$upload:0", map(list(video.body["images"])[0])["asset_id"])
        OpenDesignWire.applyUploads(video, listOf("ma_frame"))
        assertEquals("ma_frame", map(list(video.body["images"])[0])["asset_id"])
        assertNotNull(video.fullRoute)
    }
}
