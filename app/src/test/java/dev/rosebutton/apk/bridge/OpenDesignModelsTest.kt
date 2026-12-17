package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class OpenDesignModelsTest {
    private fun fixtureText(): String =
        javaClass.classLoader.getResource("opendesign/models.json")?.readText()
            ?: error("missing fixtures/opendesign/models.json")

    private fun bundled(): OpenDesignCatalog = OpenDesignCatalog.parseBundled(fixtureText())

    @Test
    fun parsesBundledCompactFixture() {
        val catalog = bundled()
        assertEquals("bundled", catalog.source)
        assertEquals("a6e317579fd78c0b3a377218505957baa072b68eb718721e6eca94ecb46e8b1d", catalog.catalogVersion)
        assertEquals("2026-12-14T01:14:17.409Z", catalog.generatedAt)
        assertEquals("gpt-image-2.6-flare", catalog.defaultModel)
        assertEquals(11, catalog.models.size)
        assertEquals(11, catalog.imageModels().size)
        assertEquals(10, catalog.usableModels().size)

        val flare = catalog.requireModel("gpt-image-2.6-flare")
        assertEquals("GPT Image 2.6 Flare", flare.name)
        assertEquals(true, flare.entitled)
        assertEquals(listOf("1K", "2K", "3K", "4K"), flare.sizes)
        assertEquals(OpenDesignOutputPair("1:1", "1K"), flare.defaultPair)
        assertEquals(15, flare.pairsFlat(false).size)
        assertEquals(14, flare.pairsFlat(true).size)
        assertEquals(listOf("1K/4:5"), flare.editPairsOmitted)
        assertTrue(flare.pairsFlat(false).contains(OpenDesignOutputPair("4:5", "1K")))
        assertFalse(flare.pairsFlat(true).contains(OpenDesignOutputPair("4:5", "1K")))
        assertTrue(flare.pairsFlat(false).contains(OpenDesignOutputPair("16:9", "2K")))
        assertTrue(flare.pairsFlat(false).contains(OpenDesignOutputPair("16:9", "4K")))
        assertEquals(16, flare.maxInputImages)
        assertEquals(31457280L, flare.maxFileBytes)
        assertEquals("$0.008704–$0.046144 / image", flare.price)
        assertEquals(0.008704, flare.priceTiers.first { it.label == "low" }.usd, 0.0)
        assertEquals("enum", flare.options.getValue("quality").type)
        assertEquals(listOf("high", "low", "medium"), flare.options.getValue("quality").enumValues)
        assertEquals("low", flare.options.getValue("quality").defaultValue)
        assertEquals(1.0, flare.options.getValue("n").minimum!!, 0.0)
        assertEquals(10.0, flare.options.getValue("n").maximum!!, 0.0)
        assertTrue(flare.requireEndpoint(false).maskMarkupSupported.not())
        assertTrue(flare.requireEndpoint(true).maskMarkupSupported)
        assertTrue(flare.requireEndpoint(true).options.containsKey("mask_asset_id"))
        assertFalse(flare.requireEndpoint(false).options.containsKey("mask_asset_id"))
        assertEquals("/images/generations", flare.requireEndpoint(false).route)
        assertEquals("/api/v1/media/images/generations", flare.requireEndpoint(false).fullPath)
        assertEquals("/images/edits", flare.requireEndpoint(true).route)

        val lite = catalog.findModel("nano-banana-3-lite")
        assertNotNull(lite)
        assertEquals(false, lite!!.entitled)
        assertFalse(lite.isUsable())
        try {
            catalog.requireModel("nano-banana-3-lite")
            fail("public-only model must not be usable from the bundled catalog")
        } catch (e: OpenDesignException) {
            assertEquals(OpenDesignCodes.MODEL_NOT_FOUND, e.code)
        }
        try {
            catalog.requireModel("does-not-exist")
            fail("unknown model must fail")
        } catch (e: OpenDesignException) {
            assertEquals(OpenDesignCodes.MODEL_NOT_FOUND, e.code)
        }

        val nano2 = catalog.requireModel("nano-banana-2")
        assertFalse(nano2.options.containsKey("output_format"))
        assertEquals(listOf("minimal", "high"), nano2.options.getValue("thinking_level").enumValues)
        assertEquals("boolean", nano2.options.getValue("web_search").type)
        assertEquals("number", nano2.options.getValue("temperature").type)
        assertEquals(1.0, nano2.options.getValue("temperature").maximum!!, 0.0)

        val flash = catalog.requireModel("seedream-5.0-flash")
        assertFalse(flash.options.containsKey("background"))
        assertEquals(listOf("opaque", "transparent"), flash.editExtraOptions.getValue("background").enumValues)
        assertEquals("opaque", flash.editExtraOptions.getValue("background").defaultValue)

        val nano3 = catalog.requireModel("nano-banana-3")
        assertFalse(nano3.options.containsKey("task"))
        assertEquals(listOf("upscale"), nano3.editExtraOptions.getValue("task").enumValues)
        assertEquals(15728640L, nano3.maxFileBytes)
        assertEquals("16:9@2K", catalog.requireModel("gpt-image-2").defaultPair!!.displayLabel)
        assertEquals("1:1@2K", catalog.requireModel("seedream-5.0-pro").defaultPair!!.let { "${it.aspectRatio}@${it.resolution}" })
    }

    @Test
    fun bundledResponseMapMatchesCatalogEnvelope() {
        val response = bundled().responseMap()
        assertEquals(true, response["ok"])
        assertEquals("bundled", response["source"])
        assertEquals("a6e317579fd78c0b3a377218505957baa072b68eb718721e6eca94ecb46e8b1d", response["catalog_version"])
        assertEquals("2026-12-14T01:14:17.409Z", response["generated_at"])
        assertEquals("gpt-image-2.6-flare", response["defaultModel"])
        @Suppress("UNCHECKED_CAST")
        val models = response["models"] as List<Map<String, Any?>>
        assertEquals(11, models.size)
        assertEquals("gpt-image-2", models[0]["id"])
        @Suppress("UNCHECKED_CAST")
        val flare = models.first { it["id"] == "gpt-image-2.6-flare" } as Map<String, Any?>
        assertEquals(true, flare["entitled"])
        assertEquals("1:1@1K", flare["defaultPair"])
        assertEquals(listOf("1K/4:5"), flare["editPairsOmitted"])
        val offline = bundled().responseMap(offline = true, warning = "network unavailable")
        assertEquals(true, offline["offline"])
        assertEquals("network unavailable", offline["warning"])
        // The response never embeds an external URL or secret.
        val text = Json.stringify(response)
        assertFalse(text.contains("https://"))
        assertFalse(text.contains("sk-"))
    }

    @Test
    fun liveCatalogOnlySynthesizesEditsEndpointWhenImagesArePublished() {
        val genOnly = OpenDesignCatalog.parseLive(
            """{"models":[{"model":"gen-only","kind":"image","input_schema":{"type":"object","properties":{"prompt":{"type":"string"}}}}]}""",
            "public",
        )
        val genModel = genOnly.requireModel("gen-only")
        assertNotNull(genModel.generationEndpoint)
        assertNull(genModel.editsEndpoint)
        assertNull(genModel.endpoint(true))
        val withImages = OpenDesignCatalog.parseLive(
            """{"models":[{"model":"paired","kind":"image","input_schema":{"type":"object","properties":{"prompt":{"type":"string"},"images":{"type":"array","items":{"type":"string"}}}}}]}""",
            "public",
        )
        assertNotNull(withImages.requireModel("paired").editsEndpoint)
    }

    private val livePublicJson = """
        {
          "catalog_version": "live-v1",
          "generated_at": "2026-12-17T00:47:08.880Z",
          "openapi_url": "/api/v1/public/media/openapi.json",
          "models": [
            {
              "model": "video-only",
              "kind": "video",
              "input_schema": {"properties": {"prompt": {"type": "string"}}}
            },
            {
              "model": "gpt-image-2.6-flare",
              "kind": "image",
              "name": "GPT Image 2.6 Flare",
              "description": "image model",
              "pricing": {"display": "${'$'}0.008704–${'$'}0.046144 / image", "tiers": [{"label": "low", "rate_usd": 0.008704}, {"label": "high", "rate_usd": 0.046144}]},
              "limits": {"max_file_bytes": 31457280, "allowed_mime_types": ["image/webp", "image/jpeg", "image/png"]},
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/images/generations",
                  "input_schema": {
                    "type": "object",
                    "required": ["model", "prompt"],
                    "properties": {
                      "model": {"type": "string", "const": "gpt-image-2.6-flare"},
                      "prompt": {"type": "string", "minLength": 1},
                      "size": {"type": "string", "enum": ["1K", "2K"]},
                      "output": {"type": "object", "oneOf": [
                        {"type": "object", "properties": {"aspect_ratio": {"const": "1:1"}, "resolution": {"const": "1K"}}, "required": ["aspect_ratio", "resolution"], "additionalProperties": false},
                        {"type": "object", "properties": {"aspect_ratio": {"const": "16:9"}, "resolution": {"const": "2K"}}, "required": ["aspect_ratio", "resolution"], "additionalProperties": false}
                      ]},
                      "quality": {"type": "string", "enum": ["high", "low", "medium"], "default": "low"},
                      "output_format": {"type": "string", "enum": ["png", "jpeg"], "default": "png"},
                      "n": {"type": "integer", "minimum": 1, "maximum": 10, "default": 1},
                      "web_search": {"type": "boolean", "default": false}
                    }
                  }
                },
                {
                  "method": "POST",
                  "path": "/api/v1/media/images/edits",
                  "input_schema": {
                    "type": "object",
                    "required": ["model", "prompt", "images"],
                    "properties": {
                      "model": {"type": "string", "const": "gpt-image-2.6-flare"},
                      "prompt": {"type": "string", "minLength": 1},
                      "output": {"type": "object", "oneOf": [
                        {"type": "object", "properties": {"aspect_ratio": {"const": "1:1"}, "resolution": {"const": "1K"}}, "required": ["aspect_ratio", "resolution"], "additionalProperties": false}
                      ]},
                      "images": {"type": "array", "items": {"type": "string", "minLength": 1}, "minItems": 1, "maxItems": 3}
                    }
                  }
                },
                {"method": "GET", "path": "/api/v1/media/images/tasks/{taskId}"}
              ]
            },
            {
              "model": "disabled-image",
              "kind": "image",
              "enabled": false,
              "name": "Disabled",
              "endpoints": []
            },
            {
              "model": "nano-banana-3-lite",
              "kind": "image",
              "name": "Nano Banana 3 Lite",
              "endpoints": [
                {
                  "method": "POST",
                  "path": "/api/v1/media/images/generations",
                  "input_schema": {
                    "required": ["model", "prompt"],
                    "properties": {
                      "model": {"type": "string", "const": "nano-banana-3-lite"},
                      "prompt": {"type": "string", "minLength": 1},
                      "thinking_level": {"enum": ["minimal"], "default": "minimal"}
                    }
                  }
                }
              ]
            }
          ]
        }
    """.trimIndent()

    @Test
    fun parsesLivePublicCatalogAndFiltersImages() {
        val catalog = OpenDesignCatalog.parseLive(livePublicJson, "public")
        assertEquals("public", catalog.source)
        assertEquals("live-v1", catalog.catalogVersion)
        assertEquals("2026-12-17T00:47:08.880Z", catalog.generatedAt)
        assertEquals(listOf("gpt-image-2.6-flare", "disabled-image", "nano-banana-3-lite"), catalog.imageModels().map { it.id })
        assertEquals("gpt-image-2.6-flare", catalog.defaultModel)

        val flare = catalog.requireModel("gpt-image-2.6-flare")
        assertNull(flare.entitled)
        assertTrue(flare.isUsable())
        assertEquals(2, flare.pairsFlat(false).size)
        assertEquals(1, flare.pairsFlat(true).size)
        assertEquals(OpenDesignOutputPair("1:1", "1K"), flare.defaultPairFor(false))
        assertEquals(3, flare.requireEndpoint(true).maxInputImages)
        assertEquals(2, flare.requireEndpoint(false).sizes.size)
        assertEquals(0.008704, flare.priceTiers.first { it.label == "low" }.usd, 0.0)
        assertEquals(listOf("high", "low", "medium"), flare.options.getValue("quality").enumValues)
        assertEquals("boolean", flare.options.getValue("web_search").type)

        val disabled = catalog.findModel("disabled-image")!!
        assertFalse(disabled.isUsable())
        try {
            catalog.requireModel("disabled-image")
            fail("disabled model must not be usable")
        } catch (e: OpenDesignException) {
            assertEquals(OpenDesignCodes.MODEL_NOT_FOUND, e.code)
        }
        val publicLite = catalog.requireModel("nano-banana-3-lite")
        assertEquals(listOf("minimal"), publicLite.options.getValue("thinking_level").enumValues)

        // Live schema pair validation: exact pair only; 16:9@2K is published, 16:9@1K is not.
        val pair = flare.validateOutputPair(false, "16:9", "2K")
        assertEquals("16:9", pair.aspectRatio)
        try {
            flare.validateOutputPair(false, "16:9", "1K")
            fail("unpublished pair must fail")
        } catch (e: OpenDesignException) {
            assertEquals(OpenDesignCodes.INVALID_ARGUMENTS, e.code)
        }
        try {
            flare.validateOutputPair(true, "16:9", "2K")
            fail("edits profile must be checked against the edit schema")
        } catch (e: OpenDesignException) {
            assertEquals(OpenDesignCodes.INVALID_ARGUMENTS, e.code)
        }
    }

    private val liveEntitledJson = """
        {
          "models": [
            {
              "model": "gpt-image-2.6-flare",
              "kind": "image",
              "display_name": "Flare Display",
              "capabilities": {
                "edits": true,
                "max_input_images": 16,
                "profiles": {
                  "generations": {
                    "profiles": [
                      {"aspect_ratio": "1:1", "resolution": "1K"},
                      {"aspect_ratio": "16:9", "resolution": "4K"}
                    ],
                    "default": {"aspect_ratio": "16:9", "resolution": "4K"}
                  },
                  "edits": {
                    "profiles": [
                      {"aspect_ratio": "1:1", "resolution": "1K"}
                    ]
                  }
                }
              },
              "limits": {"max_file_bytes": 1000, "max_prompt_length": 5, "allowed_mime_types": ["image/png"]},
              "endpoints": [
                {
                  "path": "/api/v1/media/images/generations",
                  "input_schema": {
                    "required": ["model", "prompt"],
                    "properties": {
                      "model": {"type": "string", "const": "gpt-image-2.6-flare"},
                      "prompt": {"type": "string", "minLength": 1, "maxLength": 5},
                      "quality": {"type": "string", "enum": ["high", "low"]},
                      "output": {"type": "object"}
                    }
                  }
                },
                {
                  "path": "/api/v1/media/images/edits",
                  "input_schema": {
                    "required": ["model", "prompt", "images"],
                    "properties": {
                      "model": {"type": "string", "const": "gpt-image-2.6-flare"},
                      "prompt": {"type": "string", "minLength": 1, "maxLength": 5},
                      "quality": {"type": "string", "enum": ["high", "low"]},
                      "output": {"type": "object"},
                      "images": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 10},
                      "mask_asset_id": {"type": "string", "minLength": 1},
                      "markup_asset_id": {"type": "string", "minLength": 1}
                    }
                  }
                }
              ]
            }
          ]
        }
    """.trimIndent()

    @Test
    fun parsesEntitledCatalogProfilesAndLimits() {
        val catalog = OpenDesignCatalog.parseLive(liveEntitledJson, "entitled")
        assertEquals("entitled", catalog.source)
        val flare = catalog.requireModel("gpt-image-2.6-flare")
        assertEquals("Flare Display", flare.name)
        assertEquals(true, flare.entitled)
        assertEquals(2, flare.pairsFlat(false).size)
        assertEquals(1, flare.pairsFlat(true).size)
        assertEquals(OpenDesignOutputPair("16:9", "4K"), flare.defaultPairFor(false))
        assertEquals(10, flare.requireEndpoint(true).maxInputImages)
        assertEquals(5, flare.requireEndpoint(false).promptMaxLength)
        assertEquals(true, flare.requireEndpoint(true).maskMarkupSupported)
        assertFalse(flare.requireEndpoint(false).maskMarkupSupported)
        assertEquals(1000L, flare.maxFileBytes)
        assertEquals(listOf("1:1"), flare.pairsFor(true).getValue("1K"))

        val response = catalog.responseMap()
        assertEquals("entitled", response["source"])
        @Suppress("UNCHECKED_CAST")
        val models = response["models"] as List<Map<String, Any?>>
        @Suppress("UNCHECKED_CAST")
        val encoded = models[0] as Map<String, Any?>
        assertEquals(true, encoded["entitled"])
        assertEquals("Flare Display", encoded["name"])
        assertEquals("16:9@4K", encoded["defaultPair"])
    }

    @Test
    fun jsonParserIsStrictAndPrettyWriterMatchesSidecarLayout() {
        val parsed = OpenDesignJson.parseObject("""{"a":[1,-2,3.5,true,false,null],"b":"x\n\u0041\"\\"}""")
        @Suppress("UNCHECKED_CAST")
        val a = parsed["a"] as List<Any?>
        assertEquals(1L, a[0])
        assertEquals(-2L, a[1])
        assertEquals(3.5, a[2] as Double, 0.0)
        assertEquals(true, a[3])
        assertEquals(false, a[4])
        assertEquals(null, a[5])
        assertEquals("x\nA\"\\", parsed["b"])

        for (bad in listOf("", "{", "{\"a\":1} trailing", "{\"a\":01}", "{\"a\":NaN}", "{\"a\":\"\u0001\"}")) {
            try {
                OpenDesignJson.parse(bad)
                fail("should reject invalid JSON: $bad")
            } catch (_: OpenDesignJson.ParseException) {
                // expected
            }
        }
        val pretty = OpenDesignJson.pretty(linkedMapOf("a" to 1L, "b" to listOf("x", "y"), "c" to linkedMapOf<String, Any?>()))
        assertEquals("{\n  \"a\": 1,\n  \"b\": [\n    \"x\",\n    \"y\"\n  ],\n  \"c\": {}\n}", pretty)
    }

    @Test
    fun schemaMatchesHandlesOneOfRequiredAndRanges() {
        val schema = OpenDesignJson.parseObject(
            """{"type":"object","required":["x"],"additionalProperties":false,"properties":{"x":{"type":"integer","minimum":1,"maximum":3}}}""",
        )
        assertTrue(OpenDesignSchema.matches(schema, mapOf("x" to 2L)))
        assertFalse(OpenDesignSchema.matches(schema, mapOf("x" to 4L)))
        assertFalse(OpenDesignSchema.matches(schema, mapOf("x" to 2L, "y" to 1L)))
        assertFalse(OpenDesignSchema.matches(schema, mapOf("y" to 2L)))
        val oneOf = OpenDesignJson.parseObject("""{"oneOf":[{"const":"a"},{"const":"b"}]}""")
        assertTrue(OpenDesignSchema.matches(oneOf, "a"))
        assertFalse(OpenDesignSchema.matches(oneOf, "c"))
    }
}
