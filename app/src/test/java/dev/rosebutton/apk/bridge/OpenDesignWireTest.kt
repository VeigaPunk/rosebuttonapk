package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class OpenDesignWireTest {
    private val catalog: OpenDesignCatalog by lazy {
        OpenDesignCatalog.parseBundled(javaClass.classLoader.getResource("opendesign/models.json")!!.readText())
    }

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

    @Test
    fun dryRunBuildsExactWireBodyWithoutPosting() {
        val request = """
            {"model":"gpt-image-2.6-flare","prompt":"A flat teal square",
             "aspectRatio":"1:1","resolution":"1K","quality":"low","complexity":"low",
             "outputFormat":"png","n":1,"size":null,"seed":null,"mask":null,"markup":null,"extra":{}}
        """.trimIndent()
        val result = OpenDesignWire.dryRun(catalog, request)
        assertEquals(
            setOf("ok", "dryRun", "kind", "model", "route", "body", "uploads", "estimated_usd", "price"),
            result.keys,
        )
        assertEquals(true, result["ok"])
        assertEquals(true, result["dryRun"])
        assertEquals("POST /api/v1/media/images/generations", result["route"])
        @Suppress("UNCHECKED_CAST")
        val body = result["body"] as Map<String, Any?>
        assertEquals("gpt-image-2.6-flare", body["model"])
        assertEquals("A flat teal square", body["prompt"])
        assertEquals(mapOf("aspect_ratio" to "1:1", "resolution" to "1K"), body["output"])
        assertEquals("low", body["quality"])
        assertEquals("low", body["complexity"])
        assertEquals("png", body["output_format"])
        assertEquals(1L, body["n"])
        assertFalse(body.containsKey("size"))
        assertFalse(body.containsKey("seed"))
        assertFalse(body.containsKey("confirm"))
        assertEquals(0.025, result["estimated_usd"] as Double, 0.0)
        assertEquals("\$0.025–\$0.053 / image", result["price"])
        assertNotNull(OpenDesignWire.dryRunJson(catalog, request))
    }

    @Test
    fun minimalRequestDoesNotInjectDefaults() {
        val prepared = OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"hi"}"""))
        assertEquals(listOf("model", "prompt"), prepared.body.keys.toList())
        assertEquals("/images/generations", prepared.route)
        assertEquals("POST /api/v1/media/images/generations", prepared.fullRoute)
        assertFalse(prepared.edits)
        // Default quality tier is used only for the estimate, never sent in the body.
        assertEquals(0.025, prepared.estimatedUsd!!, 0.0)
    }

    @Test
    fun priceEstimateFollowsQualityAndFixedPriceRules() {
        val high = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","quality":"high"}"""),
        )
        assertEquals(0.053, high.estimatedUsd!!, 0.0)
        val fixed = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"seedream-5.0-flash","prompt":"x"}"""),
        )
        assertEquals(0.018, fixed.estimatedUsd!!, 0.0)
        val seedream = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"seedream-5.5","prompt":"x"}"""),
        )
        assertEquals(0.02, seedream.estimatedUsd!!, 0.0)
        assertEquals("\$0.02–\$0.079 / image", seedream.price)
    }

    @Test
    fun imagePriceEstimateMultipliesByCountAndUsesPixelTiers() {
        fun estimate(json: String): Double? =
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest(json)).estimatedUsd

        assertEquals(0.05, estimate("""{"model":"gpt-image-2.6-flare","prompt":"x","quality":"low","n":2}""")!!, 1e-12)
        assertEquals(0.53, estimate("""{"model":"gpt-image-2.6-flare","prompt":"x","quality":"high","n":10}""")!!, 1e-12)
        assertEquals(0.025, estimate("""{"model":"gpt-image-2.6-flare","prompt":"x"}""")!!, 1e-12)
        assertEquals(0.018, estimate("""{"model":"seedream-5.0-flash","prompt":"x"}""")!!, 1e-12)
        assertEquals(0.02, estimate("""{"model":"seedream-5.5","prompt":"x"}""")!!, 1e-12)
        assertEquals(0.02, estimate("""{"model":"seedream-5.5","prompt":"x","aspectRatio":"1:1","resolution":"1K"}""")!!, 1e-12)
        assertEquals(0.02, estimate("""{"model":"seedream-5.5","prompt":"x","aspectRatio":"1:1","resolution":"1.5K"}""")!!, 1e-12)
        assertEquals(0.035, estimate("""{"model":"seedream-5.5","prompt":"x","aspectRatio":"1:1","resolution":"2K"}""")!!, 1e-12)
        assertEquals(0.035, estimate("""{"model":"seedream-5.5","prompt":"x","aspectRatio":"16:9","resolution":"2K"}""")!!, 1e-12)
        assertEquals(0.045, estimate("""{"model":"seedream-5.0-pro","prompt":"x","aspectRatio":"1:1","resolution":"1K"}""")!!, 1e-12)
        assertEquals(0.09, estimate("""{"model":"seedream-5.0-pro","prompt":"x","aspectRatio":"1:1","resolution":"2K"}""")!!, 1e-12)
        assertEquals(0.09, estimate("""{"model":"seedream-5.0-pro","prompt":"x"}""")!!, 1e-12)
        assertEquals(0.0504, estimate("""{"model":"nano-banana-3","prompt":"x","size":"2K"}""")!!, 1e-12)
    }

    @Test
    fun imageWatermarkFollowsPublishedEndpointOptions() {
        val seedream = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"seedream-5.5","prompt":"x","watermark":true}"""),
        )
        assertEquals(true, seedream.body["watermark"])
        val flash = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"seedream-5.0-flash","prompt":"x","watermark":false}"""),
        )
        assertEquals(false, flash.body["watermark"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","watermark":true}"""),
            )
        }
    }

    @Test
    fun imageOutputFormatRejectsGifAndSvgEvenWhenPublished() {
        val gif = expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","outputFormat":"gif"}"""),
            )
        }
        assertEquals("unsupported output_format (png, jpeg or webp required)", gif.message)
        val svg = expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"nano-banana-3","prompt":"x","outputFormat":"svg"}"""),
            )
        }
        assertEquals("unsupported output_format (png, jpeg or webp required)", svg.message)
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","extra":{"output_format":"gif"}}"""),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignRequest(
                    model = "gpt-image-2.6-flare",
                    prompt = "x",
                    directOptions = mapOf("output_format" to "svg"),
                ),
            )
        }
        assertEquals(
            "webp",
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","outputFormat":"webp"}"""),
            ).body["output_format"],
        )
        assertEquals(
            "jpeg",
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"nano-banana-3","prompt":"x","outputFormat":"jpeg"}"""),
            ).body["output_format"],
        )
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","outputFormat":"bmp"}"""),
            )
        }
    }

    @Test
    fun buildForSubmitRejectsUnentitledLiveModels() {
        val public = OpenDesignCatalog.parseLive(
            """
            {"models":[{"model":"nano-banana-3-lite","kind":"image","endpoints":[{"method":"POST","path":"/api/v1/media/images/generations",
              "input_schema":{"required":["model","prompt"],"properties":{
                "model":{"type":"string","const":"nano-banana-3-lite"},
                "prompt":{"type":"string","minLength":1},
                "output":{"type":"object","oneOf":[{"type":"object","properties":{"aspect_ratio":{"const":"1:1"},"resolution":{"const":"1K"}},"required":["aspect_ratio","resolution"],"additionalProperties":false}]}
              }}}]}]}
            """.trimIndent(),
            "public",
        )
        assertNull(public.requireModel("nano-banana-3-lite").entitled)
        val dry = OpenDesignWire.dryRun(public, """{"model":"nano-banana-3-lite","prompt":"x"}""")
        assertEquals(true, dry["ok"])
        expectError(OpenDesignCodes.MODEL_NOT_FOUND) {
            OpenDesignWire.buildForSubmit(public, """{"model":"nano-banana-3-lite","prompt":"x","confirm":true}""")
        }
    }

    @Test
    fun submitRequiresLiteralConfirmTrueAndOmitsItFromBody() {
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.buildForSubmit(catalog, """{"model":"gpt-image-2.6-flare","prompt":"x"}""")
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.buildForSubmit(catalog, """{"model":"gpt-image-2.6-flare","prompt":"x","confirm":false}""")
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.buildForSubmit(catalog, """{"model":"gpt-image-2.6-flare","prompt":"x","confirm":"true"}""")
        }
        val prepared = OpenDesignWire.buildForSubmit(
            catalog,
            """{"model":"gpt-image-2.6-flare","prompt":"x","confirm":true}""",
        )
        assertFalse(prepared.body.containsKey("confirm"))
        assertNull(
            OpenDesignWire.dryRun(catalog, """{"model":"gpt-image-2.6-flare","prompt":"x"}""")["confirm"],
        )
    }

    @Test
    fun validatesExactPairsSizeExclusivityAndEndpointProfiles() {
        // Generation allows 4:5@1K; edits omit it for flare.
        val gen = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"model":"gpt-image-2.6-flare","prompt":"x","aspectRatio":"4:5","resolution":"1K"}""",
            ),
        )
        assertEquals(mapOf("aspect_ratio" to "4:5", "resolution" to "1K"), gen.body["output"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","references":["ma_ref"],"aspectRatio":"4:5","resolution":"1K"}""",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","aspectRatio":"16:9"}"""),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","resolution":"1K"}"""),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","aspectRatio":"1:1","resolution":"1K","size":"1K"}""",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","aspectRatio":"21:9","resolution":"4K"}"""),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","size":"8K"}"""),
            )
        }
        val sized = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"nano-banana-3","prompt":"x","size":"8K"}"""),
        )
        assertEquals("8K", sized.body["size"])
        assertFalse(sized.body.containsKey("output"))
        // No width/height pixels are claimed.
        val single = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"seedream-5.0-pro","prompt":"x","aspectRatio":"1:1","resolution":"1K"}"""),
        )
        assertEquals(mapOf("aspect_ratio" to "1:1", "resolution" to "1K"), single.body["output"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"seedream-5.0-pro","prompt":"x","aspectRatio":"16:9","resolution":"1K"}"""),
            )
        }
    }

    @Test
    fun validatesPublishedOptionsAndRejectsInjection() {
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"nano-banana-2","prompt":"x","outputFormat":"png"}"""),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"seedream-5.0","prompt":"x","background":"auto"}"""),
            )
        }
        val editBg = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"model":"seedream-5.0-flash","prompt":"x","references":["ma_ref"],"background":"transparent"}""",
            ),
        )
        assertEquals("transparent", editBg.body["background"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"model":"seedream-5.0-flash","prompt":"x","references":["ma_ref"],"background":"auto"}""",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"nano-banana-3","prompt":"x","task":"upscale"}"""),
            )
        }
        val editTask = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"model":"nano-banana-3","prompt":"x","references":["ma_ref"],"task":"upscale"}""",
            ),
        )
        assertEquals("upscale", editTask.body["task"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","n":0}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","n":11}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","n":1.5}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","quality":"ultra"}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"nano-banana-2","prompt":"x","temperature":1.01}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"nano-banana-2","prompt":"x","web_search":"yes"}"""))
        }
        val nano = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"nano-banana-2","prompt":"x","temperature":0.5,"web_search":true,"seed":42}"""),
        )
        assertEquals(0.5, nano.body["temperature"] as Double, 0.0)
        assertEquals(true, nano.body["web_search"])
        assertEquals(42L, nano.body["seed"])

        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","foo":1}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","foo":null}"""))
        }
        // Published optional top-level options may be null (omitted) without being injected into the body.
        val nullOption = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","complexity":null}"""),
        )
        assertFalse(nullOption.body.containsKey("complexity"))
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","extra":{"output":{"aspect_ratio":"1:1"}}}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","quality":"low","extra":{"quality":"high"}}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","extra":{"made_up":"x"}}"""))
        }
        expectError(OpenDesignCodes.MODEL_NOT_FOUND) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"nano-banana-3-lite","prompt":"x"}"""))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(catalog, OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"   "}"""))
        }
    }

    @Test
    fun editsRouteRequiresReferencesAndSupportsMaskMarkup() {
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","mask":"ma_mask"}"""),
            )
        }
        val prepared = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"model":"gpt-image-2.6-flare","prompt":"x","references":["ma_ref1","folder/local.png"],"mask":"ma_mask","markup":"ma_markup"}""",
            ),
        )
        assertTrue(prepared.edits)
        assertEquals("/images/edits", prepared.route)
        assertEquals("POST /api/v1/media/images/edits", prepared.fullRoute)
        assertEquals(listOf("ma_ref1", "folder/local.png"), prepared.body["images"])
        assertEquals("ma_mask", prepared.body["mask_asset_id"])
        assertEquals("ma_markup", prepared.body["markup_asset_id"])
        assertEquals(listOf("folder/local.png"), prepared.uploads)
        val staged = "/data/user/0/dev.rosebutton.apk/files/staged-references/ref_abc123.png"
        val stagedEdit = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest(
                """{"model":"gpt-image-2.6-flare","prompt":"x","references":["ma_ref"],"mask":"$staged","markup":"staged/markup.png"}""",
            ),
        )
        assertEquals(staged, stagedEdit.body["mask_asset_id"])
        assertEquals("staged/markup.png", stagedEdit.body["markup_asset_id"])
        assertEquals(listOf(staged, "staged/markup.png"), stagedEdit.uploads)
        for (bad in listOf(
            "",
            "..",
            "../../etc/passwd",
            "..\\..\\etc\\passwd",
            "/data/data/x/../../secret",
            "a b.png",
            "x".repeat(181),
        )) {
            expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                OpenDesignWire.build(
                    catalog,
                    OpenDesignWire.parseRequest(
                        """{"model":"gpt-image-2.6-flare","prompt":"x","references":["ma_ref"],"mask":${Json.stringify(bad)}}""",
                    ),
                )
            }
            expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                OpenDesignWire.build(
                    catalog,
                    OpenDesignWire.parseRequest(
                        """{"model":"gpt-image-2.6-flare","prompt":"x","references":["ma_ref"],"markup":${Json.stringify(bad)}}""",
                    ),
                )
            }
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","references":["..\\..\\etc\\passwd"]}""",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"model":"nano-banana-2","prompt":"x","references":["ma_ref"],"mask":"ma_mask"}""",
                ),
            )
        }
        val emptyRefs = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","references":[]}"""),
        )
        assertFalse(emptyRefs.edits)
        assertEquals("/images/generations", emptyRefs.route)
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            val tooMany = (1..17).joinToString(",") { "\"ma_ref$it\"" }
            OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"x","references":[$tooMany]}"""),
            )
        }
    }

    @Test
    fun promptLengthIsMeasuredInUnicodeCodePoints() {
        val live = OpenDesignCatalog.parseLive(
            """
            {"models":[{"model":"tiny","kind":"image","endpoints":[{"method":"POST","path":"/api/v1/media/images/generations",
              "input_schema":{"required":["model","prompt"],"properties":{
                "model":{"type":"string","const":"tiny"},
                "prompt":{"type":"string","minLength":1,"maxLength":2},
                "output":{"type":"object","oneOf":[{"type":"object","properties":{"aspect_ratio":{"const":"1:1"},"resolution":{"const":"1K"}},"required":["aspect_ratio","resolution"],"additionalProperties":false}]}
              }}}]}]}
            """.trimIndent(),
            "entitled",
        )
        val twoEmoji = "\uD83D\uDE00\uD83D\uDE00" // 2 code points, 4 UTF-16 chars
        val ok = OpenDesignWire.build(live, OpenDesignWire.parseRequest("""{"model":"tiny","prompt":"$twoEmoji"}"""))
        assertEquals(twoEmoji, ok.body["prompt"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(live, OpenDesignWire.parseRequest("""{"model":"tiny","prompt":"${twoEmoji}x"}"""))
        }
    }

    @Test
    fun liveEndpointWithoutSizePropertyRejectsSize() {
        val live = OpenDesignCatalog.parseLive(
            """
            {"models":[{"model":"live-no-size","kind":"image","endpoints":[{"method":"POST","path":"/api/v1/media/images/generations",
              "input_schema":{"required":["model","prompt"],"additionalProperties":false,"properties":{
                "model":{"type":"string","const":"live-no-size"},
                "prompt":{"type":"string","minLength":1},
                "output":{"type":"object","oneOf":[{"type":"object","properties":{"aspect_ratio":{"const":"1:1"},"resolution":{"const":"1K"}},"required":["aspect_ratio","resolution"],"additionalProperties":false}]}
              }}}]}]}
            """.trimIndent(),
            "entitled",
        )
        val ok = OpenDesignWire.build(live, OpenDesignWire.parseRequest("""{"model":"live-no-size","prompt":"x","aspectRatio":"1:1","resolution":"1K"}"""))
        assertEquals(mapOf("aspect_ratio" to "1:1", "resolution" to "1K"), ok.body["output"])
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.build(live, OpenDesignWire.parseRequest("""{"model":"live-no-size","prompt":"x","size":"1K"}"""))
        }
    }

    @Test
    fun provenanceGuardRejectsSecretShapedPromptsWithoutEcho() {
        val cases = listOf(
            "draw Bearer abc.def",
            "use sk-1234567890abcdef1234 please",
            "fetch https://example.com/image.png?signature=abc",
            "op://secret/item",
            "token Bearer   xyz",
        )
        for (prompt in cases) {
            val request = Json.stringify(Json.obj("model" to "gpt-image-2.6-flare", "prompt" to prompt, "confirm" to true))
            val err = expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                OpenDesignWire.buildForSubmit(catalog, request)
            }
            assertEquals("unsafe provenance field", err.message)
            assertFalse(err.toString().contains("Bearer"))
            assertFalse(err.toString().contains("sk-"))
            assertFalse(err.toString().contains("signature"))
        }
        val safeUrl = OpenDesignWire.build(
            catalog,
            OpenDesignWire.parseRequest("""{"model":"gpt-image-2.6-flare","prompt":"see https://example.com/image.png"}"""),
        )
        assertEquals("see https://example.com/image.png", safeUrl.body["prompt"])
        // Invalid JSON / non-object requests are typed argument errors without echoing content.
        for (raw in listOf<String?>(null, "", "{", "[]", "{\"prompt\":1}", "{\"model\":\"../bad\",\"prompt\":\"x\"}")) {
            expectError(OpenDesignCodes.INVALID_ARGUMENTS) { OpenDesignWire.parseRequest(raw) }
        }
    }

    @Test
    fun parsesSubmitResponseAndValidatesTaskId() {
        val result = OpenDesignWire.parseSubmitResponse(
            """{"task_id":"task-1.a","status":"queued"}""",
            submittedAt = "2026-12-16T00:00:00.700Z",
        )
        assertEquals("task-1.a", result.taskId)
        assertEquals("queued", result.status)
        assertEquals("2026-12-16T00:00:00Z", result.submittedAt)
        assertEquals("queued", OpenDesignWire.parseSubmitResponse("""{"task_id":"task-1"}""").status)
        expectError(OpenDesignCodes.API_ERROR) { OpenDesignWire.parseSubmitResponse("""{"status":"queued"}""") }
        expectError(OpenDesignCodes.API_ERROR) { OpenDesignWire.parseSubmitResponse("""{"task_id":"../bad","status":"queued"}""") }
        expectError(OpenDesignCodes.API_ERROR) { OpenDesignWire.parseSubmitResponse("""{"task_id":"${"a".repeat(129)}","status":"queued"}""") }
        expectError(OpenDesignCodes.API_ERROR) { OpenDesignWire.parseSubmitResponse("""{"task_id":"t","status":"weird"}""") }
        expectError(OpenDesignCodes.API_ERROR) { OpenDesignWire.parseSubmitResponse("not-json") }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.parseSubmitResponse("""{"task_id":"task-secretkey","status":"queued"}""", apiKey = "secretkey")
        }
    }

    @Test
    fun parsesTaskStatusesAssetsAndErrors() {
        val task = OpenDesignWire.parseTaskResponse(
            """{"task_id":"task-1","status":"succeeded","assets":[
                 {"url":"https://storage.example/asset.png?sig=1","mime_type":"image/png","url_expires_in_seconds":300},
                 {"mime_type":"image/png"},
                 {"url":"https://storage.example/asset2.png?sig=2"}
               ]}""",
            expectedTaskId = "task-1",
        )
        assertEquals("task-1", task.taskId)
        assertEquals("succeeded", task.status)
        assertEquals(2, task.assets.size)
        assertEquals("https://storage.example/asset.png?sig=1", task.assets[0].url)
        assertEquals("image/png", task.assets[0].mimeType)
        assertEquals(300, task.assets[0].expiresInSeconds)
        assertNull(OpenDesignWire.terminalError(task))
        val summary = OpenDesignWire.taskSummary(task)
        assertEquals("succeeded", summary["status"])
        assertFalse(Json.stringify(summary).contains("storage.example"))
        assertFalse(Json.stringify(summary).contains("sig="))

        for ((raw, expected) in listOf(
            "pending" to "queued",
            "submitted" to "queued",
            "running" to "running",
            "processing" to "running",
            "in_progress" to "running",
            "error" to "failed",
            "cancelled" to "canceled",
            "canceled" to "canceled",
            "expired" to "expired",
        )) {
            assertEquals(expected, OpenDesignWire.parseTaskResponse("""{"status":"$raw"}""").status)
        }
        expectError(OpenDesignCodes.API_ERROR) { OpenDesignWire.parseTaskResponse("""{"status":"mystery"}""") }
        val absentEcho = OpenDesignWire.parseTaskResponse("""{"status":"queued"}""", expectedTaskId = "other")
        assertEquals("other", absentEcho.taskId)
        expectError(OpenDesignCodes.API_ERROR) {
            OpenDesignWire.parseTaskResponse("""{"task_id":"wrong","status":"queued"}""", expectedTaskId = "expected")
        }
        val withObjectError = OpenDesignWire.parseTaskResponse("""{"status":"failed","error":{"code":"quota_exceeded"}}""")
        assertEquals("quota_exceeded", withObjectError.error)
        val withStringError = OpenDesignWire.parseTaskResponse("""{"status":"failed","error":"model_not_found"}""")
        assertEquals("model_not_found", withStringError.error)

        val hiddenError = OpenDesignWire.parseTaskResponse("""{"status":"failed","error":"secretkey"}""", apiKey = "secretkey")
        assertNull(hiddenError.error)
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignWire.parseTaskResponse(
                """{"status":"succeeded","assets":[{"url":"https://x/y?sig=1&key=secretkey"}]}""",
                expectedTaskId = null,
                apiKey = "secretkey",
            )
        }
    }

    @Test
    fun terminalTaskErrorsMapQuotaModelAndJobFailure() {
        val quota = OpenDesignWire.terminalError(OpenDesignTask("t", "failed", error = "tier_limit_exceeded"))!!
        assertEquals(OpenDesignCodes.QUOTA_EXCEEDED, quota.code)
        assertEquals("failed", quota.taskStatus)
        assertEquals("tier_limit_exceeded", quota.bodyCode)
        val model = OpenDesignWire.terminalError(OpenDesignTask("t", "failed", error = "model_not_found"))!!
        assertEquals(OpenDesignCodes.MODEL_NOT_FOUND, model.code)
        assertEquals("failed", model.taskStatus)
        val unknown = OpenDesignWire.terminalError(OpenDesignTask("t", "failed", error = "audio_outcome_unknown"))!!
        assertEquals(OpenDesignCodes.OUTCOME_UNKNOWN, unknown.code)
        assertFalse(unknown.retryable)
        val generic = OpenDesignWire.terminalError(OpenDesignTask("t", "canceled", error = "weird_code"))!!
        assertEquals(OpenDesignCodes.JOB_FAILED, generic.code)
        assertEquals("canceled", generic.taskStatus)
        assertEquals("weird_code", generic.bodyCode)
        val expired = OpenDesignWire.terminalError(OpenDesignTask("t", "expired"))!!
        assertEquals(OpenDesignCodes.JOB_FAILED, expired.code)
        assertEquals("expired", expired.taskStatus)
        assertNull(OpenDesignWire.terminalError(OpenDesignTask("t", "queued")))
        assertNull(OpenDesignWire.terminalError(OpenDesignTask("t", "running")))
    }

    @Test
    fun httpErrorMappingMatchesContractPrecedence() {
        val auth = OpenDesignWire.mapHttpError(401, """{"error":{"code":"whatever"}}""", submit = false)
        assertEquals(OpenDesignCodes.AUTH_FAILED, auth.code)
        assertEquals(401, auth.status)
        assertFalse(auth.retryable)
        assertEquals(OpenDesignCodes.AUTH_FAILED, OpenDesignWire.mapHttpError(403, null, submit = true).code)
        assertEquals(OpenDesignCodes.QUOTA_EXCEEDED, OpenDesignWire.mapHttpError(402, null, submit = false).code)
        val limited = OpenDesignWire.mapHttpError(429, null, submit = false)
        assertEquals(OpenDesignCodes.RATE_LIMITED, limited.code)
        assertTrue(limited.retryable)
        assertFalse(OpenDesignWire.mapHttpError(429, null, submit = true).retryable)
        val server = OpenDesignWire.mapHttpError(503, "garbage", submit = false)
        assertEquals(OpenDesignCodes.API_ERROR, server.code)
        assertTrue(server.retryable)
        assertFalse(OpenDesignWire.mapHttpError(503, "garbage", submit = true).retryable)
        val badRequest = OpenDesignWire.mapHttpError(400, null, submit = false)
        assertEquals(OpenDesignCodes.API_ERROR, badRequest.code)
        assertFalse(badRequest.retryable)
        assertEquals(OpenDesignCodes.MODEL_NOT_FOUND, OpenDesignWire.mapHttpError(404, null, submit = true).code)
        assertEquals(OpenDesignCodes.API_ERROR, OpenDesignWire.mapHttpError(404, null, submit = false).code)
        val modelBody = OpenDesignWire.mapHttpError(400, """{"error":{"code":"model_not_found"}}""", submit = false)
        assertEquals(OpenDesignCodes.MODEL_NOT_FOUND, modelBody.code)
        val tier = OpenDesignWire.mapHttpError(429, """{"error":{"type":"tier_limit_exceeded"}}""", submit = false)
        assertEquals(OpenDesignCodes.QUOTA_EXCEEDED, tier.code)
        assertFalse(tier.retryable)
        assertEquals("tier_limit_exceeded", tier.bodyCode)
        assertEquals(OpenDesignCodes.QUOTA_EXCEEDED, OpenDesignWire.mapHttpError(400, """{"code":"insufficient_balance"}""", submit = false).code)
        val unknown = OpenDesignWire.mapHttpError(500, """{"error":{"code":"audio_outcome_unknown"}}""", submit = true)
        assertEquals(OpenDesignCodes.OUTCOME_UNKNOWN, unknown.code)
        assertFalse(unknown.retryable)
        val keyed = OpenDesignWire.mapHttpError(
            401,
            """{"error":{"code":"code_with_sk-secret"}}""",
            submit = false,
            apiKey = "sk-secret",
        )
        assertEquals(OpenDesignCodes.AUTH_FAILED, keyed.code)
        assertNull(keyed.bodyCode)
        assertFalse(keyed.toString().contains("sk-secret"))
        assertFalse(OpenDesignWire.mapHttpError(401, """{"error":{"code":"Bearer xyz"}}""", false).bodyCode != null)
        assertNull(OpenDesignWire.mapHttpError(401, """{"error":{"code":"bad code!"}}""", false).bodyCode)
    }

    @Test
    fun networkAndSubmitOutcomeMappings() {
        val timeout = OpenDesignWire.mapNetworkError(timedOut = true, submit = false)
        assertEquals(OpenDesignCodes.TIMEOUT, timeout.code)
        assertTrue(timeout.retryable)
        val submitTimeout = OpenDesignWire.mapNetworkError(timedOut = true, submit = true)
        assertEquals(OpenDesignCodes.TIMEOUT, submitTimeout.code)
        assertFalse(submitTimeout.retryable)
        val unknown = OpenDesignWire.mapSubmitOutcomeUnknown(OpenDesignWire.mapNetworkError(false, submit = true))
        assertEquals(OpenDesignCodes.OUTCOME_UNKNOWN, unknown.code)
        assertFalse(unknown.retryable)
        assertEquals("E_OUTCOME_UNKNOWN", OpenDesignCodes.jsCode(unknown.code))
        assertEquals("E_ARGUMENT", OpenDesignCodes.jsCode(OpenDesignCodes.INVALID_ARGUMENTS))
        assertEquals("E_AUTH", OpenDesignCodes.jsCode(OpenDesignCodes.AUTH_FAILED))
        assertEquals("E_QUOTA", OpenDesignCodes.jsCode(OpenDesignCodes.QUOTA_EXCEEDED))
        assertEquals("E_MODEL", OpenDesignCodes.jsCode(OpenDesignCodes.MODEL_NOT_FOUND))
        assertEquals("E_NO_CREDENTIAL", OpenDesignCodes.jsCode(OpenDesignCodes.NO_CREDENTIAL))
        assertEquals("E_STORAGE", OpenDesignCodes.jsCode(OpenDesignCodes.STORAGE_ERROR))
    }

    @Test
    fun safeIdsFilenamesAndHashes() {
        assertEquals("task_1.a-B", OpenDesignWire.validateTaskId("task_1.a-B"))
        for (bad in listOf<String?>(null, "", "a/b", "../x", "a b", "a".repeat(129))) {
            expectError(OpenDesignCodes.INVALID_ARGUMENTS) { OpenDesignWire.validateTaskId(bad) }
        }
        val id = OpenDesignWire.safeGenerationId()
        assertTrue(Regex("^[A-Za-z0-9._-]{1,80}$").matches(id))
        assertEquals("image-$id.png", OpenDesignWire.safeOutputName(id, "png"))
        assertEquals("image-$id-2.jpg", OpenDesignWire.safeOutputName(id, "image/jpeg", index = 1, count = 3))
        assertEquals("image-$id.webp", OpenDesignWire.safeOutputName(id, "webp"))
        assertEquals("image-$id.bin", OpenDesignWire.safeOutputName(id, "bmp"))
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) { OpenDesignWire.safeOutputName("../x", "png") }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) { OpenDesignWire.safeOutputName(id, "png", index = 3, count = 3) }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) { OpenDesignWire.validateOutputName("../x.png") }
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", OpenDesignHashes.sha256Hex("abc".toByteArray()))
    }

    @Test
    fun sidecarBuilderMatchesSchemaOrderAndBytes() {
        val record = OpenDesignSidecar.build(
            OpenDesignSidecarInput(
                model = "gpt-image-2.6-flare",
                prompt = "A flat teal square",
                role = "cover",
                platform = null,
                negativePrompt = null,
                seed = 42L,
                references = listOf(
                    OpenDesignSidecarReference("dir/reference.png", "a".repeat(64)),
                    OpenDesignSidecarReference("ma_asset", ""),
                ),
                aspectRatio = "1:1",
                resolution = "1K",
                quality = "low",
                outputFormat = "png",
                background = "auto",
                parameters = linkedMapOf("complexity" to "low"),
                providerTaskId = "task-1",
                output = OpenDesignSidecarOutput(
                    name = "image.jpg",
                    sha256 = "b".repeat(64),
                    bytes = 1234,
                    width = 1024,
                    height = 1024,
                ),
                startedAt = "2026-12-16T00:00:00.900Z",
                finishedAt = "2026-12-16T00:00:01+00:00",
                evidence = "empirically_tested",
            ),
        )
        assertEquals(
            listOf(
                "schema_version", "kind", "role", "platform", "provider", "model", "request",
                "provider_task_id", "output", "synthetic", "started_at", "finished_at", "evidence", "opdomp",
            ),
            record.keys.toList(),
        )
        assertEquals(1, record["schema_version"])
        assertEquals("image", record["kind"])
        assertEquals("cover", record["role"])
        assertEquals(null, record["platform"])
        assertEquals("amr", record["provider"])
        assertEquals(true, record["synthetic"])
        assertEquals("2026-12-16T00:00:00Z", record["started_at"])
        assertEquals("2026-12-16T00:00:01Z", record["finished_at"])
        @Suppress("UNCHECKED_CAST")
        val request = record["request"] as Map<String, Any?>
        assertEquals(
            listOf(
                "prompt", "negative_prompt", "width", "height", "duration_seconds", "seed", "references",
                "aspect_ratio", "resolution", "quality", "output_format", "background", "parameters",
            ),
            request.keys.toList(),
        )
        assertNull(request["width"])
        assertNull(request["height"])
        assertNull(request["duration_seconds"])
        assertEquals(42L, request["seed"])
        @Suppress("UNCHECKED_CAST")
        val refs = request["references"] as List<Map<String, Any?>>
        assertEquals("reference.png", refs[0]["name"])
        assertEquals("", refs[1]["sha256"])
        @Suppress("UNCHECKED_CAST")
        val output = record["output"] as Map<String, Any?>
        assertEquals(
            listOf("name", "sha256", "bytes", "width", "height", "duration_seconds", "postprocess"),
            output.keys.toList(),
        )
        assertEquals("image.jpg", output["name"])
        assertEquals(1234L, output["bytes"])
        assertEquals(1024, output["width"])
        assertEquals(1024, output["height"])
        assertEquals(emptyList<String>(), output["postprocess"])
        @Suppress("UNCHECKED_CAST")
        val opdomp = record["opdomp"] as Map<String, Any?>
        assertEquals("rosebuttonapk", opdomp["tool"])
        assertEquals("native", opdomp["transport"])

        val text = OpenDesignSidecar.serialize(record)
        assertTrue(text.startsWith("{\n  \"schema_version\": 1,\n  \"kind\": \"image\",\n"))
        assertTrue(text.endsWith("}\n"))
        assertFalse(text.contains("https://"))
        assertTrue(text.contains("\n    \"prompt\": \"A flat teal square\","))
        assertEquals(text, OpenDesignSidecar.serialize(record))
    }

    @Test
    fun sidecarRecordsLoopbackProviderEvidenceAndSource() {
        val record = OpenDesignSidecar.build(
            OpenDesignSidecarInput(
                model = "gpt-image-2.6-flare",
                prompt = "loopback fixture",
                output = OpenDesignSidecarOutput("image.png", "d".repeat(64), 10L, 10, 10),
                provider = "loopback",
                source = "loopback_mock",
                evidence = "loopback_mock",
                startedAt = "2026-12-16T00:00:00Z",
                finishedAt = "2026-12-16T00:00:01Z",
            ),
        )
        assertEquals("loopback", record["provider"])
        assertEquals("loopback_mock", record["evidence"])
        assertEquals("loopback_mock", record["source"])
        assertEquals(
            listOf(
                "schema_version", "kind", "role", "platform", "provider", "model", "request",
                "provider_task_id", "output", "synthetic", "started_at", "finished_at", "evidence",
                "opdomp", "source",
            ),
            record.keys.toList(),
        )
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignSidecar.build(
                OpenDesignSidecarInput(
                    model = "gpt-image-2.6-flare",
                    prompt = "x",
                    output = OpenDesignSidecarOutput("image.png", "d".repeat(64), 10L),
                    provider = "Loopback",
                    startedAt = "2026-12-16T00:00:00Z",
                    finishedAt = "2026-12-16T00:00:01Z",
                ),
            )
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignSidecar.build(
                OpenDesignSidecarInput(
                    model = "gpt-image-2.6-flare",
                    prompt = "x",
                    output = OpenDesignSidecarOutput("image.png", "d".repeat(64), 10L),
                    source = "loopback mock",
                    startedAt = "2026-12-16T00:00:00Z",
                    finishedAt = "2026-12-16T00:00:01Z",
                ),
            )
        }
    }

    @Test
    fun sidecarGuardRejectsSecretsSignedUrlsAndUnsafeFields() {
        fun input(
            prompt: String = "safe",
            name: String = "image.png",
            sha: String = "c".repeat(64),
            bytes: Long = 10,
            parameters: Map<String, Any?>? = null,
            startedAt: String = "2026-12-16T00:00:00Z",
            providerTaskId: String? = "task-1",
            refs: List<OpenDesignSidecarReference> = emptyList(),
        ) = OpenDesignSidecarInput(
            model = "gpt-image-2.6-flare",
            prompt = prompt,
            output = OpenDesignSidecarOutput(name, sha, bytes, 10, 10),
            parameters = parameters,
            providerTaskId = providerTaskId,
            startedAt = startedAt,
            finishedAt = "2026-12-16T00:00:01Z",
            references = refs,
        )

        val badCases = listOf(
            input(prompt = "Bearer abc"),
            input(prompt = "sk-1234567890abcdef1234"),
            input(prompt = "https://cdn.example/x.png?sig=abc"),
            input(parameters = linkedMapOf("authorization" to "x")),
            input(parameters = linkedMapOf("apiKey" to "x")),
            input(parameters = linkedMapOf("signed_url" to "https://cdn.example/x.png")),
            input(parameters = linkedMapOf("bearer" to "value")),
            input(parameters = linkedMapOf("nested" to linkedMapOf("token" to "t"))),
            input(parameters = linkedMapOf("note" to "op://vault/item")),
            input(name = "../escape.png"),
            input(name = "a/b.png"),
            input(sha = "C".repeat(64)),
            input(bytes = 0),
            input(startedAt = "yesterday"),
            input(providerTaskId = "../bad"),
            input(refs = listOf(OpenDesignSidecarReference("ref.png", "xyz"))),
        )
        for (case in badCases) {
            val err = expectError(OpenDesignCodes.INVALID_ARGUMENTS) { OpenDesignSidecar.build(case) }
            assertFalse(err.message!!.contains("Bearer"))
            assertFalse(err.message!!.contains("sk-"))
            assertFalse(err.message!!.contains("sig="))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignSidecar.assertSafeProvenance(mapOf("note" to "Bearer token"))
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignSidecar.assertRequestProvenance(
                model = "gpt-image-2.6-flare",
                prompt = "x",
                outputName = "image.png",
                references = listOf("https://cdn.example/ref.png?sig=1"),
            )
        }
    }
}
