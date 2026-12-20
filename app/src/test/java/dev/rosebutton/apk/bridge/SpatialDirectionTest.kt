package dev.rosebutton.apk.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

class SpatialDirectionTest {
    private fun fixtureNames(): List<String> {
        val url = javaClass.classLoader?.getResource("spatial-direction")
            ?: error("spatial-direction fixtures missing from test classpath")
        val dir = File(url.toURI())
        val files = dir.listFiles { file -> file.isFile && file.name.endsWith(".json") }
            ?: error("cannot list spatial-direction fixtures at $dir")
        return files.map { it.name }.sorted()
    }

    @Suppress("UNCHECKED_CAST")
    private fun inputMap(root: Map<String, Any?>): Map<String, Any?> =
        root["input"] as Map<String, Any?>

    private fun assertExactJson(label: String, expected: Any?, actual: Any?) {
        assertEquals(label, Json.stringify(expected), Json.stringify(actual))
    }

    @Test
    fun goldenFixturesMatchKotlinOutputExactly() {
        val names = fixtureNames()
        assertTrue("expected at least 8 fixtures, got ${names.size}", names.size >= 8)
        for (name in names) {
            val root = OpenDesignJson.parseObject(Fixtures.read("spatial-direction/$name"))
            val input = inputMap(root)
            val expected = root["expected"]
            val expectedResponse = root["expected_response"]
            assertNotNull("$name expected", expected)
            assertNotNull("$name expected_response", expectedResponse)

            val inputJson = Json.stringify(input)
            assertExactJson("$name fromJson", expected, SpatialDirection.fromJson(inputJson))
            val expectedJson = root["expected_json"] as String
            val expectedResponseJson = root["expected_response_json"] as String
            assertEquals(
                "$name fromJson byte-identical to JS",
                expectedJson,
                SpatialDirection.stringify(SpatialDirection.fromJson(inputJson)),
            )
            assertEquals("$name responseJson byte-identical to JS", expectedResponseJson, SpatialDirection.responseJson(inputJson))

            @Suppress("UNCHECKED_CAST")
            val snapshot = (input["snapshot"] as? Map<String, Any?>) ?: emptyMap()
            @Suppress("UNCHECKED_CAST")
            val target = input["target"] as Map<String, Any?>
            val width = (target["width"] as Number).toInt()
            val height = (target["height"] as Number).toInt()
            @Suppress("UNCHECKED_CAST")
            val touch = input["touch"] as? Map<String, Any?>
            val mode = input["mode"] as? String
            val direct = SpatialDirection.direction(snapshot, width, height, touch, mode)
            assertExactJson("$name direction", expected, direct)

            val response = SpatialDirection.responseMap(inputJson)
            assertExactJson("$name responseMap", expectedResponse, response)
            assertEquals(
                "$name responseMap byte-identical to JS",
                expectedResponseJson,
                SpatialDirection.stringify(response),
            )
            val wrapped = SpatialDirection.responseMap(direct, snapshot)
            assertExactJson("$name responseMap(result, snapshot)", expectedResponse, wrapped)

            val responseMap = expectedResponse as Map<*, *>
            assertEquals(listOf("ok", "spatial", "snapshot"), responseMap.keys.map { it.toString() })
            val spatial = responseMap["spatial"] as Map<*, *>
            assertEquals(
                listOf("focal", "crop", "zoom", "nav", "pan", "grid", "source"),
                spatial.keys.map { it.toString() },
            )
        }
    }

    @Test
    fun fixtureCoverageIncludesSourcesNavsTargetsAndZoomBounds() {
        val names = fixtureNames()
        val sources = mutableSetOf<String>()
        val navs = mutableSetOf<String>()
        val targets = mutableSetOf<String>()
        val zooms = mutableSetOf<Double>()
        var sawGrid = false
        var sawNullGrid = false
        for (name in names) {
            val root = OpenDesignJson.parseObject(Fixtures.read("spatial-direction/$name"))
            @Suppress("UNCHECKED_CAST")
            val expected = root["expected"] as Map<String, Any?>
            sources.add(expected["source"] as String)
            navs.add(expected["nav"] as String)
            @Suppress("UNCHECKED_CAST")
            val target = expected["target"] as Map<String, Any?>
            targets.add("${(target["width"] as Number).toInt()}x${(target["height"] as Number).toInt()}")
            zooms.add((expected["zoom"] as Number).toDouble())
            if (expected["grid"] == null) sawNullGrid = true else sawGrid = true
        }
        assertEquals(setOf("default", "dualsense", "touch"), sources)
        assertTrue(navs.contains("next") && navs.contains("up") && navs.contains("none"))
        assertTrue(targets.contains("3840x2160"))
        assertTrue(targets.contains("1080x1920"))
        assertTrue(targets.contains("1080x1080"))
        assertTrue(targets.contains("3000x3000"))
        assertTrue(zooms.contains(1.0))
        assertTrue(zooms.contains(2.0))
        assertTrue(sawGrid && sawNullGrid)
    }

    @Test
    fun boundsClampForTouchFocalCropAndTilt() {
        val low = SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to -2.0, "norm_y" to -0.1))
        assertEquals("touch", low["source"])
        assertEquals(0.0, ((low["focal"] as Map<*, *>)["x"] as Number).toDouble(), 0.0)
        assertEquals(0.0, ((low["focal"] as Map<*, *>)["y"] as Number).toDouble(), 0.0)
        assertEquals(Json.stringify(Json.obj("col" to 0, "row" to 0)), Json.stringify(low["grid"]))
        val high = SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to 2.0, "norm_y" to 1.5))
        assertEquals(1.0, ((high["focal"] as Map<*, *>)["x"] as Number).toDouble(), 0.0)
        assertEquals(1.0, ((high["focal"] as Map<*, *>)["y"] as Number).toDouble(), 0.0)
        assertEquals(Json.stringify(Json.obj("col" to 2, "row" to 2)), Json.stringify(high["grid"]))
        for (out in listOf(low, high)) {
            val crop = out["crop"] as Map<*, *>
            val x = crop["x"] as Int
            val y = crop["y"] as Int
            val w = crop["w"] as Int
            val h = crop["h"] as Int
            assertTrue(x >= 0 && y >= 0)
            assertTrue(x + w <= 100 && y + h <= 100)
        }

        assertEquals(0.0, SpatialDirection.clamp01(Double.NaN), 0.0)
        assertEquals(0.0, SpatialDirection.clamp01(-1.0), 0.0)
        assertEquals(1.0, SpatialDirection.clamp01(2.0), 0.0)
        assertEquals(0.0, SpatialDirection.tiltNorm(SpatialDirection.PAN_DEADZONE_DEG), 0.0)
        assertEquals(0.0, SpatialDirection.tiltNorm(-SpatialDirection.PAN_DEADZONE_DEG), 0.0)
        assertEquals(
            1.0 / (SpatialDirection.PAN_MAX_DEG - SpatialDirection.PAN_DEADZONE_DEG),
            SpatialDirection.tiltNorm(SpatialDirection.PAN_DEADZONE_DEG + 1.0),
            0.0,
        )
        assertEquals(1.0, SpatialDirection.tiltNorm(SpatialDirection.PAN_MAX_DEG), 0.0)
        assertEquals(-1.0, SpatialDirection.tiltNorm(-SpatialDirection.PAN_MAX_DEG), 0.0)
        assertEquals(1.0, SpatialDirection.tiltNorm(135.0), 0.0)
        assertEquals(-1.0, SpatialDirection.tiltNorm(-135.0), 0.0)
        assertEquals(0.0, SpatialDirection.tiltNorm(Double.NaN), 0.0)
        assertEquals(0.0 to 0.0, SpatialDirection.panOffset(60.0, 60.0, true))
        assertEquals(
            SpatialDirection.PAN_GAIN to -SpatialDirection.PAN_GAIN,
            SpatialDirection.panOffset(90.0, 90.0, false),
        )
    }

    @Test
    fun sourcePrecedenceAndTouchFallback() {
        val snapshot = mapOf(
            "pose" to mapOf("pitch_deg" to 0.0, "roll_deg" to 0.0, "tilt" to "flat face up"),
            "nav" to "none",
            "sticks" to mapOf(
                "left" to mapOf("dir" to "none", "magnitude" to 0.0, "x" to 0.0, "y" to 0.0),
                "right" to mapOf("dir" to "none", "magnitude" to 0.0, "x" to 0.0, "y" to 0.0),
            ),
            "dpad" to "none",
            "touches" to emptyList<Any?>(),
        )
        assertEquals("dualsense", SpatialDirection.direction(snapshot, 100, 100)["source"])
        assertEquals("default", SpatialDirection.direction(emptyMap(), 100, 100)["source"])
        assertEquals(
            "touch",
            SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to 0.5, "norm_y" to 0.5))["source"],
        )
        val touch = mapOf("norm_x" to 0.25, "norm_y" to 0.25)
        assertEquals("touch", SpatialDirection.direction(snapshot, 100, 100, touch)["source"])
        val forced = SpatialDirection.direction(snapshot, 100, 100, touch, "dualsense")
        assertEquals("dualsense", forced["source"])
        assertEquals(0.5, ((forced["focal"] as Map<*, *>)["x"] as Number).toDouble(), 0.0)
        assertEquals(
            0.25,
            ((SpatialDirection.direction(snapshot, 100, 100, touch)["focal"] as Map<*, *>)["x"] as Number).toDouble(),
            0.0,
        )

        assertFalse(SpatialDirection.hasSamples(emptyMap()))
        assertFalse(SpatialDirection.hasSamples(mapOf("pose" to emptyMap<String, Any?>())))
        assertTrue(SpatialDirection.hasSamples(mapOf("pose" to mapOf("pitch_deg" to 0.0, "roll_deg" to 0.0))))
        assertTrue(SpatialDirection.hasSamples(mapOf("touches" to listOf(mapOf("slot" to 0, "norm_x" to 0.5, "norm_y" to 0.5)))))
    }

    @Test
    fun zoomClampsAndRoundsToTwoDecimals() {
        fun snapshotWithRight(x: Double, y: Double): Map<String, Any?> = mapOf(
            "sticks" to mapOf(
                "left" to mapOf("dir" to "none", "magnitude" to 0.0, "x" to 0.0, "y" to 0.0),
                "right" to mapOf("dir" to "x", "magnitude" to Math.min(1.0, Math.hypot(x, y)), "x" to x, "y" to y),
            ),
        )
        assertEquals(1.0, (SpatialDirection.direction(snapshotWithRight(0.2, 0.0), 100, 100)["zoom"] as Number).toDouble(), 0.0)
        assertEquals(1.3, (SpatialDirection.direction(snapshotWithRight(0.3, 0.0), 100, 100)["zoom"] as Number).toDouble(), 0.0)
        assertEquals(1.33, (SpatialDirection.direction(snapshotWithRight(0.333, 0.0), 100, 100)["zoom"] as Number).toDouble(), 0.0)
        assertEquals(2.0, (SpatialDirection.direction(snapshotWithRight(1.0, 1.0), 100, 100)["zoom"] as Number).toDouble(), 0.0)
        val huge = mapOf(
            "pose" to mapOf("pitch_deg" to 180.0, "roll_deg" to 180.0, "tilt" to "upside down"),
            "sticks" to mapOf("right" to mapOf("x" to 99.0, "y" to 99.0)),
        )
        assertEquals(2.0, (SpatialDirection.direction(huge, 100, 100)["zoom"] as Number).toDouble(), 0.0)
    }

    @Test
    fun targetAspectsAndCropBounds() {
        val targets = listOf(
            3840 to 2160,
            1920 to 1080,
            640 to 360,
            1080 to 1920,
            3000 to 3000,
            1080 to 1080,
        )
        val snapshot = mapOf(
            "pose" to mapOf("pitch_deg" to 60.0, "roll_deg" to -45.0, "tilt" to "tilted left 45 deg"),
            "nav" to "next",
            "sticks" to mapOf(
                "left" to mapOf("dir" to "right", "magnitude" to 1.0, "x" to 1.0, "y" to 0.0),
                "right" to mapOf("dir" to "up", "magnitude" to 0.75, "x" to 0.0, "y" to 0.75),
            ),
            "dpad" to "none",
            "touches" to emptyList<Any?>(),
        )
        for ((width, height) in targets) {
            val out = SpatialDirection.direction(snapshot, width, height)
            val target = out["target"] as Map<*, *>
            assertEquals(width, target["width"])
            assertEquals(height, target["height"])
            val crop = out["crop"] as Map<*, *>
            val x = crop["x"] as Int
            val y = crop["y"] as Int
            val w = crop["w"] as Int
            val h = crop["h"] as Int
            assertTrue(w >= 1 && w <= width)
            assertTrue(h >= 1 && h <= height)
            assertTrue(x >= 0 && x + w <= width)
            assertTrue(y >= 0 && y + h <= height)
            val zoom = (out["zoom"] as Number).toDouble()
            assertTrue(zoom >= 1.0 && zoom <= 2.0)
            val cropAspect = w.toDouble() / h.toDouble()
            val targetAspect = width.toDouble() / height.toDouble()
            assertTrue("${width}x$height aspect", Math.abs(cropAspect - targetAspect) / targetAspect < 0.02)
        }
    }

    @Test
    fun navVocabularyDpadFallbackAndModeValidation() {
        for (nav in SpatialDirection.NAV_VALUES) {
            assertEquals("nav $nav", nav, SpatialDirection.resolveNav(mapOf("nav" to nav)))
        }
        assertEquals("next", SpatialDirection.resolveNav(mapOf("nav" to "right")))
        assertEquals("prev", SpatialDirection.resolveNav(mapOf("nav" to "left")))
        assertEquals("prev", SpatialDirection.resolveNav(mapOf("nav" to "up-left")))
        assertEquals("next", SpatialDirection.resolveNav(mapOf("nav" to "down-right")))
        assertEquals("up", SpatialDirection.resolveNav(mapOf("dpad" to "up")))
        assertEquals("prev", SpatialDirection.resolveNav(mapOf("dpad" to mapOf("up" to true, "left" to true))))
        assertEquals("down", SpatialDirection.resolveNav(mapOf("dpad" to mapOf("down" to true))))
        assertEquals(
            "none",
            SpatialDirection.resolveNav(
                mapOf("dpad" to mapOf("up" to false, "down" to false, "left" to false, "right" to false)),
            ),
        )

        val cell = SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to 0.1, "norm_y" to 0.9), "cell")
        val cellFocal = cell["focal"] as Map<*, *>
        assertEquals(1.0 / 6.0, (cellFocal["x"] as Number).toDouble(), 0.0)
        assertEquals(5.0 / 6.0, (cellFocal["y"] as Number).toDouble(), 0.0)
        val norm = SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to 0.1, "norm_y" to 0.9), "norm")
        val normFocal = norm["focal"] as Map<*, *>
        assertEquals(0.1, (normFocal["x"] as Number).toDouble(), 0.0)
        assertEquals(0.9, (normFocal["y"] as Number).toDouble(), 0.0)

        assertInvalid { SpatialDirection.direction(emptyMap(), 100, 100, null, "touch") }
        assertInvalid { SpatialDirection.direction(emptyMap(), 100, 100, null, "bogus") }
        assertInvalid { SpatialDirection.direction(emptyMap(), 0, 100) }
        assertInvalid { SpatialDirection.direction(emptyMap(), 100, -1) }
        assertInvalid { SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to Double.NaN, "norm_y" to 0.5)) }
        assertInvalid { SpatialDirection.fromJson("{not json") }
        assertTrue(SpatialDirection.MODES.contains("auto"))
    }

    @Test
    fun ecmaScriptNumberAndSnapshotJsonParity() {
        val small = SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to 0.0001, "norm_y" to 0.5))
        val smallJson = SpatialDirection.stringify(small)
        assertTrue(smallJson.contains("\"x\":0.0001"))
        assertFalse(smallJson.contains("E-4"))
        val tiny = SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to 1e-7, "norm_y" to 0.5))
        assertTrue(SpatialDirection.stringify(tiny).contains("\"x\":1e-7"))

        val canonical = SpatialDirection.responseJson(
            """{"snapshot":{"pose":{"pitch_deg":0.0,"roll_deg":0.0},"reports":50.0},"target":{"width":100,"height":100}}""",
        )
        assertTrue(canonical.contains("\"pitch_deg\":0"))
        assertTrue(canonical.contains("\"reports\":50"))
        assertFalse(canonical.contains("0.0"))

        assertInvalid {
            SpatialDirection.fromJson(
                """{"target":{"width":100,"height":100},"snapshot":{"pose":{"pitch_deg":1e400}}}""",
            )
        }
    }

    @Test
    fun cropClampsAtZoomOnNonSquareTargetsAndMultiTouchUsesLowestSlot() {
        val snapshot = mapOf(
            "sticks" to mapOf(
                "left" to mapOf("dir" to "none", "magnitude" to 0.0, "x" to 0.0, "y" to 0.0),
                "right" to mapOf("dir" to "up-right", "magnitude" to 1.0, "x" to 1.0, "y" to 1.0),
            ),
        )
        for ((width, height) in listOf(1920 to 1080, 1080 to 1920)) {
            for ((nx, ny) in listOf(0.0 to 0.0, 1.0 to 0.0, 0.0 to 1.0, 1.0 to 1.0)) {
                val out = SpatialDirection.direction(snapshot, width, height, mapOf("norm_x" to nx, "norm_y" to ny))
                assertEquals(2.0, (out["zoom"] as Number).toDouble(), 0.0)
                val crop = out["crop"] as Map<*, *>
                val x = crop["x"] as Int
                val y = crop["y"] as Int
                val w = crop["w"] as Int
                val h = crop["h"] as Int
                assertTrue(x >= 0 && x + w <= width)
                assertTrue(y >= 0 && y + h <= height)
                assertEquals(if (nx == 0.0) 0 else width - w, x)
                assertEquals(if (ny == 0.0) 0 else height - h, y)
            }
        }

        val multi = SpatialDirection.direction(
            mapOf(
                "touches" to listOf(
                    mapOf("slot" to 2, "norm_x" to 0.9, "norm_y" to 0.9, "cell_x" to 2, "cell_y" to 2),
                    mapOf("slot" to 0, "norm_x" to 0.1, "norm_y" to 0.2, "cell_x" to 0, "cell_y" to 0),
                    mapOf("slot" to 1, "norm_x" to 0.5, "norm_y" to 0.5, "cell_x" to 1, "cell_y" to 1),
                ),
            ),
            100,
            100,
        )
        assertEquals(Json.stringify(Json.obj("col" to 0, "row" to 0)), Json.stringify(multi["grid"]))
        val focal = multi["focal"] as Map<*, *>
        assertEquals(1.0 / 6.0, (focal["x"] as Number).toDouble(), 0.0)
        assertEquals(1.0 / 6.0, (focal["y"] as Number).toDouble(), 0.0)
    }

    @Test
    fun modeCanonicalizationTouchModeCellSnapshotAndDpadObject() {
        val snapshot = mapOf(
            "touches" to listOf(mapOf("slot" to 0, "norm_x" to 0.1, "norm_y" to 0.9, "cell_x" to 0, "cell_y" to 2)),
            "dpad" to mapOf("up" to true, "right" to true),
        )
        val auto = SpatialDirection.direction(snapshot, 100, 100)
        assertEquals("dualsense", auto["source"])
        assertEquals("next", auto["nav"])
        val autoFocal = auto["focal"] as Map<*, *>
        assertEquals(1.0 / 6.0, (autoFocal["x"] as Number).toDouble(), 0.0)
        assertEquals(5.0 / 6.0, (autoFocal["y"] as Number).toDouble(), 0.0)

        val continuous = SpatialDirection.direction(snapshot, 100, 100, null, "continuous")
        val contFocal = continuous["focal"] as Map<*, *>
        assertEquals(0.1, (contFocal["x"] as Number).toDouble(), 0.0)
        assertEquals(0.9, (contFocal["y"] as Number).toDouble(), 0.0)

        val cell = SpatialDirection.direction(snapshot, 100, 100, null, " CELL ")
        val cellFocal = cell["focal"] as Map<*, *>
        assertEquals(1.0 / 6.0, (cellFocal["x"] as Number).toDouble(), 0.0)
        assertEquals(5.0 / 6.0, (cellFocal["y"] as Number).toDouble(), 0.0)

        val blank = SpatialDirection.direction(snapshot, 100, 100, null, "")
        val blankFocal = blank["focal"] as Map<*, *>
        assertEquals(1.0 / 6.0, (blankFocal["x"] as Number).toDouble(), 0.0)

        val touchMode = SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to 0.25, "norm_y" to 0.75), "touch")
        assertEquals("touch", touchMode["source"])
        val touchFocal = touchMode["focal"] as Map<*, *>
        assertEquals(0.25, (touchFocal["x"] as Number).toDouble(), 0.0)
        assertEquals(0.75, (touchFocal["y"] as Number).toDouble(), 0.0)

        val dpadOnly = SpatialDirection.direction(mapOf("dpad" to mapOf("up" to true, "right" to true)), 100, 100)
        assertEquals("dualsense", dpadOnly["source"])
        assertEquals("next", dpadOnly["nav"])

        assertInvalid { SpatialDirection.fromJson("""{"target":{"width":100.5,"height":100}}""") }
    }

    @Test
    fun upsideDownPoleUsesExtensionAndPoseGeometry() {
        val spelling = SpatialDirection.direction(
            mapOf("pose" to mapOf("pitch_deg" to -180.0, "roll_deg" to 180.0, "tilt" to "Upside Down")),
            100,
            100,
        )
        val spellingFocal = spelling["focal"] as Map<*, *>
        assertEquals(0.5, (spellingFocal["x"] as Number).toDouble(), 0.0)
        assertEquals(0.5, (spellingFocal["y"] as Number).toDouble(), 0.0)

        val geom = SpatialDirection.direction(
            mapOf(
                "pose" to mapOf("pitch_deg" to -146.98, "roll_deg" to 20.56),
                "extensions" to mapOf("tilt_from_flat_deg" to 143.13),
            ),
            100,
            100,
        )
        val geomFocal = geom["focal"] as Map<*, *>
        assertEquals(0.5, (geomFocal["x"] as Number).toDouble(), 0.0)
        assertEquals(0.5, (geomFocal["y"] as Number).toDouble(), 0.0)

        val upright = SpatialDirection.direction(
            mapOf("pose" to mapOf("pitch_deg" to 120.0, "roll_deg" to 0.0)),
            100,
            100,
        )
        assertTrue((((upright["focal"] as Map<*, *>)["y"] as Number).toDouble()) < 0.5)

        val extBelow = SpatialDirection.direction(
            mapOf(
                "pose" to mapOf("pitch_deg" to 60.0, "roll_deg" to 0.0),
                "extensions" to mapOf("tilt_from_flat_deg" to 134.4),
            ),
            100,
            100,
        )
        assertEquals(0.35, (((extBelow["focal"] as Map<*, *>)["y"] as Number).toDouble()), 1e-12)

        val extAt = SpatialDirection.direction(
            mapOf(
                "pose" to mapOf("pitch_deg" to 60.0, "roll_deg" to 0.0),
                "extensions" to mapOf("tilt_from_flat_deg" to 134.43),
            ),
            100,
            100,
        )
        assertEquals(0.5, (((extAt["focal"] as Map<*, *>)["y"] as Number).toDouble()), 0.0)
    }

    @Test
    fun jsTrimParityForWhitespaceAndCaseFolding() {
        for (ch in listOf('\u001C', '\u001D', '\u001E', '\u001F')) {
            val out = SpatialDirection.direction(mapOf("nav" to "${ch}next"), 100, 100)
            assertEquals("none", out["nav"])
            assertEquals("default", out["source"])
            assertInvalid {
                SpatialDirection.direction(emptyMap(), 100, 100, mapOf("norm_x" to 0.2, "norm_y" to 0.8), "${ch}cell")
            }
        }
        val feffNav = SpatialDirection.direction(mapOf("nav" to "\uFEFFnext"), 100, 100)
        assertEquals("next", feffNav["nav"])
        assertEquals("dualsense", feffNav["source"])
        val feffCell = SpatialDirection.direction(
            emptyMap(),
            100,
            100,
            mapOf("norm_x" to 0.2, "norm_y" to 0.8),
            "\uFEFFcell",
        )
        assertEquals("touch", feffCell["source"])
        assertEquals(1.0 / 6.0, (((feffCell["focal"] as Map<*, *>)["x"]) as Number).toDouble(), 0.0)
        assertEquals(5.0 / 6.0, (((feffCell["focal"] as Map<*, *>)["y"]) as Number).toDouble(), 0.0)
        for (ws in listOf("\u00A0", "\u2028", "\u2029", "\u3000")) {
            val out = SpatialDirection.direction(mapOf("nav" to "${ws}NEXT${ws}"), 100, 100)
            assertEquals("next", out["nav"])
            val modeOut = SpatialDirection.direction(
                emptyMap(),
                100,
                100,
                mapOf("norm_x" to 0.2, "norm_y" to 0.8),
                "${ws}CELL${ws}",
            )
            assertEquals("touch", modeOut["source"])
            assertEquals(1.0 / 6.0, (((modeOut["focal"] as Map<*, *>)["x"]) as Number).toDouble(), 0.0)
        }
    }

    @Test
    fun subnormalNumberFormattingMatchesEcmaScript() {
        val expected = listOf(
            1 to "5e-324",
            2 to "1e-323",
            10 to "5e-323",
            12 to "6e-323",
            14 to "7e-323",
            16 to "8e-323",
            18 to "9e-323",
            20 to "1e-322",
        )
        for ((k, text) in expected) {
            assertEquals("MIN_VALUE*$k", text, SpatialDirection.stringify(Double.MIN_VALUE * k))
        }
        val inputJson =
            """{"snapshot":{},"target":{"width":100,"height":100},"touch":{"norm_x":5e-324,"norm_y":1e-323}}"""
        assertEquals(
            """{"ok":true,"source":"touch","focal":{"x":5e-324,"y":1e-323},"crop":{"x":0,"y":0,"w":100,"h":100},"zoom":1,"nav":"none","pan":{"dx":0,"dy":0},"grid":{"col":0,"row":0},"target":{"width":100,"height":100}}""",
            SpatialDirection.stringify(SpatialDirection.fromJson(inputJson)),
        )
        val responseJson = SpatialDirection.responseJson(inputJson)
        assertTrue(responseJson.contains("\"focal\":{\"x\":5e-324,\"y\":1e-323}"))
        assertTrue(responseJson.contains("\"snapshot\":{}"))
    }

    @Test
    fun randomizedParityCorpusMatchesJsOutputExactly() {
        val root = OpenDesignJson.parseObject(Fixtures.read("spatial-direction/random/cases.json"))
        assertEquals("rosebutton.spatial-direction.random.v1", root["schema"])
        assertEquals(1500.0, (root["count"] as Number).toDouble(), 0.0)
        @Suppress("UNCHECKED_CAST")
        val cases = root["cases"] as List<Map<String, Any?>>
        assertEquals(1500, cases.size)
        for ((index, case) in cases.withIndex()) {
            val input = case["input"]
            val expectedJson = case["expected_json"] as String
            val expectedResponseJson = case["expected_response_json"] as String
            val inputJson = Json.stringify(input)
            assertEquals(
                "case $index expected_json",
                expectedJson,
                SpatialDirection.stringify(SpatialDirection.fromJson(inputJson)),
            )
            assertEquals(
                "case $index expected_response_json",
                expectedResponseJson,
                SpatialDirection.responseJson(inputJson),
            )
        }
    }

    @Test
    fun invalidInputsThrowTypedArgumentErrors() {
        assertInvalid { SpatialDirection.fromJson("[]") }
        assertInvalid { SpatialDirection.fromJson("""{"target":{"width":0,"height":100}}""") }
        assertInvalid { SpatialDirection.fromJson("""{"target":{"width":100}}""") }
        assertInvalid { SpatialDirection.fromJson("""{"snapshot":"bad","target":{"width":100,"height":100}}""") }
        assertInvalid { SpatialDirection.fromJson("""{"target":{"width":100,"height":100},"mode":42}""") }
        assertInvalid { SpatialDirection.fromJson("""{"target":{"width":100,"height":100},"touch":42}""") }
        assertInvalid { SpatialDirection.fromJson("""{"target":{"width":100,"height":100},"touch":{"norm_x":"a","norm_y":0}}""") }
    }

    private fun assertInvalid(block: () -> Unit) {
        try {
            block()
            fail("expected OpenDesignException(invalid_arguments)")
        } catch (error: OpenDesignException) {
            assertEquals(OpenDesignCodes.INVALID_ARGUMENTS, error.code)
            assertEquals("E_ARGUMENT", OpenDesignCodes.jsCode(error.code))
        }
    }
}
