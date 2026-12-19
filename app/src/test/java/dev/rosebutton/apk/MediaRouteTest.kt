package dev.rosebutton.apk

import dev.rosebutton.apk.bridge.AmrMediaFixtures
import dev.rosebutton.apk.bridge.DefaultMediaComposeOps
import dev.rosebutton.apk.bridge.Fixtures
import dev.rosebutton.apk.bridge.GeneratedImageStore
import dev.rosebutton.apk.bridge.ImageExportOps
import dev.rosebutton.apk.bridge.InMemorySettingsBackend
import dev.rosebutton.apk.bridge.Json
import dev.rosebutton.apk.bridge.MediaComposeOps
import dev.rosebutton.apk.bridge.OpenDesignHashes
import dev.rosebutton.apk.bridge.OpenDesignJson
import dev.rosebutton.apk.bridge.OpenDesignMedia
import dev.rosebutton.apk.bridge.OpenDesignService
import dev.rosebutton.apk.bridge.OpenDesignSidecar
import dev.rosebutton.apk.bridge.OpenDesignSidecarInput
import dev.rosebutton.apk.bridge.OpenDesignSidecarOutput
import dev.rosebutton.apk.bridge.SettingsStore
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.security.MessageDigest
import java.util.UUID

class MediaRouteTest {
    private val dirs = ArrayList<File>()

    @Before
    fun setUp() {
        BridgeRuntime.resetForTests()
    }

    @After
    fun tearDown() {
        BridgeRuntime.resetForTests()
        dirs.forEach { runCatching { it.deleteRecursively() } }
    }

    private fun tempRoot(prefix: String): File {
        val dir = File("build/media-route-test", "$prefix-${UUID.randomUUID()}")
        dir.mkdirs()
        dirs.add(dir)
        return dir
    }

    private fun sha(bytes: ByteArray): String =
        OpenDesignHashes.hex(MessageDigest.getInstance("SHA-256").digest(bytes))

    private fun jpegBytes(width: Int, height: Int): ByteArray = byteArrayOf(
        0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xC0.toByte(), 0x00, 0x11, 0x08,
        ((height ushr 8) and 0xFF).toByte(), (height and 0xFF).toByte(),
        ((width ushr 8) and 0xFF).toByte(), (width and 0xFF).toByte(),
        0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF.toByte(), 0xD9.toByte(),
    )

    private fun writeMedia(
        root: File,
        id: String,
        kind: String,
        fileName: String,
        bytes: ByteArray,
        width: Int? = null,
        height: Int? = null,
        duration: Double? = null,
        role: String = "clip",
        platform: String? = "youtube",
    ): File {
        val generatedRoot = File(root, "generated")
        val dir = File(generatedRoot, id).apply { mkdirs() }
        val file = File(dir, fileName).apply { writeBytes(bytes) }
        val record = OpenDesignSidecar.build(
            OpenDesignSidecarInput(
                model = "vid-1",
                prompt = "media",
                output = OpenDesignSidecarOutput(
                    name = fileName,
                    sha256 = sha(bytes),
                    bytes = bytes.size.toLong(),
                    width = width,
                    height = height,
                    durationSeconds = duration,
                ),
                role = role,
                platform = platform,
                providerTaskId = "task-1",
                startedAt = "2026-12-16T00:00:00Z",
                finishedAt = "2026-12-16T00:00:01Z",
                kind = kind,
                durationSeconds = duration,
            ),
        )
        GeneratedImageStore(generatedRoot).writeSidecar(file, record)
        return file
    }

    private class FakeExportOps : ImageExportOps {
        var lastAction: String? = null
        var lastMime: String? = null
        override fun save(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
            lastAction = "save"
            lastMime = mime
            return linkedMapOf("ok" to true, "uri" to "content://media/external/1", "sidecar_uri" to "content://media/external/2")
        }

        override fun share(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
            lastAction = "share"
            lastMime = mime
            return linkedMapOf("ok" to true, "shared" to true)
        }
    }

    private class FakeMediaOps : MediaComposeOps {
        var onNormalize: (
            File, File, Int, Int, String, Boolean, Double, Double, List<String>, Long?, String?,
        ) -> LinkedHashMap<String, Any?> = { _, _, _, _, _, _, _, _, _, _, _ ->
            linkedMapOf("ok" to false, "code" to "E_TEST", "message" to "not configured")
        }

        var onProbe: (File, String) -> LinkedHashMap<String, Any?> = { _, _ ->
            linkedMapOf("ok" to false, "code" to "E_TEST", "message" to "not configured")
        }

        var onExtract: (File, Long, File, Int, Int, String, Long?) -> LinkedHashMap<String, Any?> = { _, _, _, _, _, _, _ ->
            linkedMapOf("ok" to false, "code" to "E_TEST", "message" to "not configured")
        }

        var onRemux: (File, File) -> LinkedHashMap<String, Any?> = { _, _ ->
            linkedMapOf("ok" to false, "code" to "E_TEST", "message" to "not configured")
        }

        var onMux: (File, File, File) -> LinkedHashMap<String, Any?> = { _, _, _ ->
            linkedMapOf("ok" to false, "code" to "E_TEST", "message" to "not configured")
        }

        override fun normalizeImage(
            input: File,
            output: File,
            targetWidth: Int,
            targetHeight: Int,
            fit: String,
            allowUpscale: Boolean,
            focalX: Double,
            focalY: Double,
            targetFormats: List<String>,
            maxBytes: Long?,
            requestedFormat: String?,
        ): LinkedHashMap<String, Any?> = onNormalize(
            input, output, targetWidth, targetHeight, fit, allowUpscale, focalX, focalY,
            targetFormats, maxBytes, requestedFormat,
        )

        override fun probeMedia(file: File, kind: String): LinkedHashMap<String, Any?> = onProbe(file, kind)

        override fun extractFrame(
            video: File,
            atMs: Long,
            out: File,
            width: Int,
            height: Int,
            fit: String,
            maxBytes: Long?,
        ): LinkedHashMap<String, Any?> = onExtract(video, atMs, out, width, height, fit, maxBytes)

        override fun remux(input: File, out: File): LinkedHashMap<String, Any?> = onRemux(input, out)

        override fun muxAudio(videoIn: File, audioIn: File, out: File): LinkedHashMap<String, Any?> =
            onMux(videoIn, audioIn, out)
    }

    private fun service(
        root: File,
        mediaOps: MediaComposeOps,
        exportOps: ImageExportOps? = null,
    ): OpenDesignService = OpenDesignService(
        settingsStore = SettingsStore(InMemorySettingsBackend()),
        bundledCatalogLoader = { AmrMediaFixtures.allKindsBundledJson },
        generatedRoot = File(root, "generated"),
        taskDir = File(root, "opendesign-tasks"),
        transportFactory = { _, _ -> throw IllegalStateException("network not expected") },
        networkEnabled = false,
        exportOps = exportOps,
        loopbackProbe = { Json.obj("configured" to true, "ok" to true, "status" to 200, "latency_ms" to 0L) },
        nowIso = { "2026-12-19T00:00:00Z" },
        pollSleeper = {},
        directionCatalogLoader = { Fixtures.read("direction/platforms.json") },
        mediaOps = mediaOps,
    )

    private fun imageProbe(file: File, kind: String): LinkedHashMap<String, Any?> {
        if (kind != "image") return linkedMapOf("ok" to false, "code" to "E_TEST", "message" to "video probe not configured")
        val info = OpenDesignMedia.probeFile(file, "image")
            ?: return linkedMapOf("ok" to false, "code" to "E_PROBE", "message" to "image probe failed")
        val format = when (info.mime) {
            "image/png" -> "png"
            "image/jpeg" -> "jpg"
            "image/webp" -> "webp"
            else -> file.extension.lowercase()
        }
        return LinkedHashMap(
            Json.obj(
                "ok" to true,
                "format" to format,
                "width" to info.width,
                "height" to info.height,
                "bytes" to file.length(),
            ),
        )
    }

    private fun videoProbe(width: Int, height: Int, duration: Double, audioCodec: String = "aac"): LinkedHashMap<String, Any?> =
        LinkedHashMap(
            Json.obj(
                "ok" to true,
                "container" to "mp4",
                "duration" to duration,
                "bytes" to 1000L,
                "has_video" to true,
                "has_audio" to true,
                "width" to width,
                "height" to height,
                "video_codec" to "h264",
                "audio_codec" to audioCodec,
                "sample_rate" to 48000,
                "channels" to 2,
                "video" to Json.obj(
                    "present" to true, "codec" to "h264", "width" to width, "height" to height, "pix_fmt" to "yuv420p",
                ),
                "audio" to Json.obj(
                    "present" to true, "codec" to audioCodec, "sample_rate" to 48000, "channels" to 2,
                ),
            ),
        )

    private fun audioProbe(codec: String = "pcm_s24le", sampleRate: Int = 44100): LinkedHashMap<String, Any?> =
        LinkedHashMap(
            Json.obj(
                "ok" to true,
                "container" to "wav",
                "duration" to 1.0,
                "bytes" to 1000L,
                "has_video" to false,
                "has_audio" to true,
                "audio_codec" to codec,
                "sample_rate" to sampleRate,
                "channels" to 2,
                "audio" to Json.obj(
                    "present" to true, "codec" to codec, "sample_rate" to sampleRate, "channels" to 2,
                ),
            ),
        )

    private fun checkByName(verify: JSONObject, name: String): JSONObject {
        val checks = verify.getJSONArray("checks")
        for (i in 0 until checks.length()) {
            val check = checks.getJSONObject(i)
            if (check.getString("name") == name) return check
        }
        error("missing check $name in $verify")
    }

    @Test
    fun rangePlansHandlePartialOpenEndedSuffixAndInvalidRanges() {
        val full = GeneratedMediaServing.plan("video/mp4", 100, null)
        assertEquals(200, full.status)
        assertEquals("100", full.headers["Content-Length"])
        assertEquals("bytes", full.headers["Accept-Ranges"])
        assertEquals("no-store", full.headers["Cache-Control"])
        assertEquals("nosniff", full.headers["X-Content-Type-Options"])

        val partial = GeneratedMediaServing.plan("video/mp4", 100, "bytes=0-9")
        assertEquals(206, partial.status)
        assertEquals("bytes 0-9/100", partial.headers["Content-Range"])
        assertEquals("10", partial.headers["Content-Length"])
        assertEquals("bytes", partial.headers["Accept-Ranges"])

        val openEnded = GeneratedMediaServing.plan("video/mp4", 100, "bytes=10-")
        assertEquals(206, openEnded.status)
        assertEquals("bytes 10-99/100", openEnded.headers["Content-Range"])
        assertEquals("90", openEnded.headers["Content-Length"])

        val suffix = GeneratedMediaServing.plan("audio/wav", 100, "bytes=-10")
        assertEquals(206, suffix.status)
        assertEquals("bytes 90-99/100", suffix.headers["Content-Range"])
        assertEquals("10", suffix.headers["Content-Length"])

        val clamped = GeneratedMediaServing.plan("video/mp4", 100, "bytes=90-200")
        assertEquals(206, clamped.status)
        assertEquals("bytes 90-99/100", clamped.headers["Content-Range"])

        for (bad in listOf(
            "bytes=100-", "bytes=10-5", "bytes=0-1,4-5", "items=0-1", "bytes=-0",
            "bytes=abc", "bytes=+5-10", "bytes=0 - 9", "bytes=0-99999999999999999999",
        )) {
            val res = GeneratedMediaServing.plan("video/mp4", 100, bad)
            assertEquals("$bad status", 416, res.status)
            assertEquals("$bad range", "bytes */100", res.headers["Content-Range"])
            assertEquals("$bad length", "0", res.headers["Content-Length"])
        }

        // Non-video/audio media ignores Range and serves the full body.
        val image = GeneratedMediaServing.plan("image/png", 100, "bytes=0-9")
        assertEquals(200, image.status)
        assertEquals("100", image.headers["Content-Length"])
        assertFalse(image.headers.containsKey("Accept-Ranges"))
        assertFalse(image.headers.containsKey("Content-Range"))

        val root = tempRoot("range")
        val file = File(root, "media.bin").apply { writeBytes(ByteArray(100) { it.toByte() }) }
        val slice = GeneratedMediaServing.openRange(file, suffix.range!!)
        val bytes = slice.readBytes()
        assertEquals(10, bytes.size)
        assertTrue(bytes.indices.all { bytes[it] == (90 + it).toByte() })
        val bounded = GeneratedMediaServing.openRange(file, partial.range!!)
        val buf = ByteArray(32)
        assertEquals(10, bounded.read(buf, 0, 32))
        assertEquals(-1, bounded.read(buf, 0, 32))
        assertEquals(0, bounded.read(buf, 0, 0))
        bounded.close()
        val upperCase = GeneratedMediaServing.plan("video/mp4", 100, "BYTES=0-9")
        assertEquals(206, upperCase.status)
        assertEquals("bytes 0-9/100", upperCase.headers["Content-Range"])
    }

    @Test
    fun exportMimeMappingSelectsMediaStoreCollectionAndRelativePath() {
        assertEquals(ExportMediaCollection.IMAGE, exportCollectionForMime("image/png"))
        assertEquals("Pictures/rosebutton", exportCollectionForMime("image/jpeg").relativePath)
        assertEquals(ExportMediaCollection.VIDEO, exportCollectionForMime("video/mp4"))
        assertEquals("Movies/rosebutton", exportCollectionForMime("video/quicktime").relativePath)
        assertEquals(ExportMediaCollection.AUDIO, exportCollectionForMime("audio/wav"))
        assertEquals("Music/rosebutton", exportCollectionForMime("audio/mpeg").relativePath)
        assertEquals(ExportMediaCollection.DOWNLOAD, exportCollectionForMime("application/json"))
        assertEquals("Download/rosebutton", exportCollectionForMime("model/gltf-binary").relativePath)
        assertEquals(ExportMediaCollection.DOWNLOAD, exportCollectionForMime("application/zip"))
    }

    @Test
    fun mediaVerifyReportsPortableVerdictForStoredImage() {
        val root = tempRoot("verify")
        val ops = FakeMediaOps().apply { onProbe = { file, kind -> imageProbe(file, kind) } }
        val svc = service(root, ops)
        writeMedia(
            root, "img-ph", "image", "image.png", AmrMediaFixtures.pngBytes(640, 360),
            width = 640, height = 360, role = "cover", platform = "pornhub",
        )
        val verified = JSONObject(svc.openDesignMediaVerifyJson("img-ph", "pornhub"))
        assertEquals(true, verified.getBoolean("ok"))
        assertEquals("pornhub", verified.getString("platform"))
        assertEquals("cover", verified.getString("role"))
        assertEquals(true, verified.getBoolean("portable"))
        assertEquals(true, verified.getBoolean("host_authoritative"))
        assertEquals("pass", checkByName(verified, "dimensions").getString("status"))
        assertEquals("pass", checkByName(verified, "bytes").getString("status"))

        writeMedia(
            root, "img-bad", "image", "image.png", AmrMediaFixtures.pngBytes(16, 12),
            width = 16, height = 12, role = "cover", platform = "youtube",
        )
        val failed = JSONObject(svc.openDesignMediaVerifyJson("img-bad", "youtube"))
        assertEquals(false, failed.getBoolean("ok"))
        assertEquals("fail", checkByName(failed, "dimensions").getString("status"))
        assertEquals("pass", checkByName(failed, "container").getString("status"))

        val unknownPlatform = JSONObject(svc.openDesignMediaVerifyJson("img-bad", "myspace"))
        assertEquals(false, unknownPlatform.getBoolean("ok"))
        assertEquals("E_ARGUMENT", unknownPlatform.getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(svc.openDesignMediaVerifyJson("../bad", "youtube")).getString("code"))
        assertEquals("E_NOT_FOUND", JSONObject(svc.openDesignMediaVerifyJson("missing-id", "youtube")).getString("code"))
    }

    @Test
    fun mediaNormalizeImageUpdatesSidecarAndVerifies() {
        val root = tempRoot("normalize-image")
        var capturedFit: String? = null
        var capturedFocalX = -1.0
        var capturedFocalY = -1.0
        var capturedFormat: String? = null
        var capturedFormats: List<String>? = null
        var capturedMaxBytes: Long? = -1L
        val ops = FakeMediaOps().apply {
            onProbe = { file, kind -> imageProbe(file, kind) }
            onNormalize = { _, output, width, height, fit, _, focalX, focalY, formats, maxBytes, requestedFormat ->
                capturedFit = fit
                capturedFocalX = focalX
                capturedFocalY = focalY
                capturedFormat = requestedFormat
                capturedFormats = formats
                capturedMaxBytes = maxBytes
                if (requestedFormat == "jpg") {
                    output.writeBytes(jpegBytes(width, height))
                    linkedMapOf(
                        "ok" to true,
                        "format" to "jpg",
                        "postprocess" to listOf("decode", "fit:$fit", "encode:jpeg@92"),
                    )
                } else {
                    output.writeBytes(AmrMediaFixtures.pngBytes(width, height))
                    linkedMapOf(
                        "ok" to true,
                        "format" to "png",
                        "postprocess" to listOf("decode", "fit:$fit", "focal:$focalX,$focalY", "crop:${width}x$height", "encode:png@100"),
                    )
                }
            }
        }
        val svc = service(root, ops)
        writeMedia(
            root, "img-yt", "image", "image.png", AmrMediaFixtures.pngBytes(16, 12),
            width = 16, height = 12, role = "cover", platform = "youtube",
        )
        val normalized = JSONObject(
            svc.openDesignNormalizeMediaJson(
                "img-yt", "youtube", "cover",
                """{"fit":"contain","focal":{"x":0.25,"y":0.75},"format":"png"}""",
            ),
        )
        assertEquals(true, normalized.getBoolean("ok"))
        assertEquals("img-yt", normalized.getString("id"))
        assertEquals("image", normalized.getString("kind"))
        assertEquals(3840, normalized.getInt("width"))
        assertEquals(2160, normalized.getInt("height"))
        assertEquals("contain", capturedFit)
        assertEquals(0.25, capturedFocalX, 0.0)
        assertEquals(0.75, capturedFocalY, 0.0)
        assertEquals("png", capturedFormat)
        assertEquals(listOf("jpg", "png"), capturedFormats)
        assertEquals(52428800L, capturedMaxBytes)
        val finalFile = File(root, "generated/img-yt/image.png")
        assertTrue(finalFile.isFile)
        assertEquals(finalFile.length(), normalized.getLong("bytes"))
        assertEquals(sha(finalFile.readBytes()), normalized.getString("sha256"))
        val postprocess = normalized.getJSONArray("postprocess")
        assertEquals(5, postprocess.length())
        assertEquals("fit:contain", postprocess.getString(1))

        val sidecar = OpenDesignJson.parseObject(File(root, "generated/img-yt/image.png.generation.json").readText())
        @Suppress("UNCHECKED_CAST")
        val output = sidecar["output"] as Map<String, Any?>
        assertEquals(3840, (output["width"] as Number).toInt())
        assertEquals(2160, (output["height"] as Number).toInt())
        assertEquals(finalFile.length(), (output["bytes"] as Number).toLong())
        assertEquals(normalized.getString("sha256"), output["sha256"])
        @Suppress("UNCHECKED_CAST")
        val sidecarPostprocess = output["postprocess"] as List<String>
        assertTrue(sidecarPostprocess.contains("fit:contain"))

        val verified = JSONObject(svc.openDesignMediaVerifyJson("img-yt", "youtube"))
        assertEquals(true, verified.getBoolean("ok"))
        assertEquals("pass", checkByName(verified, "dimensions").getString("status"))
        assertEquals("pass", checkByName(verified, "container").getString("status"))

        // Format switch (png -> jpg) replaces the stored file, sidecar and extension.
        writeMedia(
            root, "img-switch", "image", "image.png", AmrMediaFixtures.pngBytes(16, 12),
            width = 16, height = 12, role = "cover", platform = "x",
        )
        val switched = JSONObject(svc.openDesignNormalizeMediaJson("img-switch", "x", "cover", """{"format":"jpg"}"""))
        assertEquals(true, switched.getBoolean("ok"))
        assertEquals("img-switch", switched.getString("id"))
        assertEquals(1080, switched.getInt("width"))
        assertEquals(1920, switched.getInt("height"))
        assertFalse(File(root, "generated/img-switch/image.png").exists())
        assertFalse(File(root, "generated/img-switch/image.png.generation.json").exists())
        assertTrue(File(root, "generated/img-switch/image.jpg").isFile)
        val switchedStored = GeneratedImageStore(File(root, "generated")).find("img-switch")
        assertNotNull(switchedStored)
        assertEquals("image/jpeg", switchedStored!!.mime)
        val verifiedSwitch = JSONObject(svc.openDesignMediaVerifyJson("img-switch", "x"))
        assertEquals(true, verifiedSwitch.getBoolean("ok"))
        assertEquals("pass", checkByName(verifiedSwitch, "container").getString("status"))

        // Normalizing under another platform/role updates the sidecar so later verify uses it.
        writeMedia(
            root, "img-role", "image", "image.png", AmrMediaFixtures.pngBytes(16, 12),
            width = 16, height = 12, role = "cover", platform = "tiktok",
        )
        val roleChanged = JSONObject(
            svc.openDesignNormalizeMediaJson("img-role", "youtube", "music_cover", """{"format":"png"}"""),
        )
        assertEquals(true, roleChanged.getBoolean("ok"))
        val roleStored = GeneratedImageStore(File(root, "generated")).find("img-role")
        assertNotNull(roleStored)
        assertEquals("music_cover", roleStored!!.sidecar["role"])
        assertEquals("youtube", roleStored.sidecar["platform"])
        val roleVerified = JSONObject(svc.openDesignMediaVerifyJson("img-role", "youtube"))
        assertEquals(true, roleVerified.getBoolean("ok"))
        assertEquals("music_cover", roleVerified.getString("role"))

        assertEquals("E_ARGUMENT", JSONObject(svc.openDesignNormalizeMediaJson("img-yt", "youtube", "cover", "not json")).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(svc.openDesignNormalizeMediaJson("img-yt", "youtube", "poster", null)).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(svc.openDesignNormalizeMediaJson("img-yt", "myspace", "cover", null)).getString("code"))
        assertEquals("E_ARGUMENT", JSONObject(svc.openDesignNormalizeMediaJson("img-yt", "youtube", "cover", """{"fit":"zoom"}""")).getString("code"))
    }

    @Test
    fun mediaNormalizeVideoHandlesRemuxHostRenderAndCoverFromClip() {
        val root = tempRoot("normalize-video")
        val exportOps = FakeExportOps()
        val ops = FakeMediaOps().apply {
            onProbe = { file, kind ->
                when (kind) {
                    "image" -> imageProbe(file, kind)
                    "video" -> when (file.parentFile?.name) {
                        "vid-bad" -> videoProbe(1920, 1080, 5.0)
                        else -> videoProbe(1080, 1920, 5.0)
                    }
                    "audio" -> audioProbe()
                    else -> linkedMapOf("ok" to false, "code" to "E_TEST", "message" to "unsupported kind")
                }
            }
            onRemux = { input, out ->
                out.writeBytes(input.readBytes())
                linkedMapOf("ok" to true, "action" to "remux", "container" to "mp4")
            }
            onExtract = { _, _, out, width, height, _, _ ->
                out.writeBytes(AmrMediaFixtures.pngBytes(width, height))
                linkedMapOf(
                    "ok" to true,
                    "format" to "png",
                    "postprocess" to listOf("decode", "fit:cover", "crop:${width}x$height", "encode:png@100"),
                )
            }
        }
        val svc = service(root, ops, exportOps)
        writeMedia(
            root, "vid-tt", "video", "video.mp4", AmrMediaFixtures.mp4Bytes(1080, 1920, 5),
            width = 1080, height = 1920, duration = 5.0, role = "clip", platform = "tiktok",
        )
        val remuxed = JSONObject(svc.openDesignNormalizeMediaJson("vid-tt", "tiktok", "clip", null))
        assertEquals(true, remuxed.getBoolean("ok"))
        assertEquals("vid-tt", remuxed.getString("id"))
        assertEquals("video", remuxed.getString("kind"))
        assertEquals(1080, remuxed.getInt("width"))
        assertEquals(1920, remuxed.getInt("height"))
        assertEquals("remux:track-copy", remuxed.getJSONArray("postprocess").getString(0))
        val verifiedClip = JSONObject(svc.openDesignMediaVerifyJson("vid-tt", "tiktok"))
        assertEquals(true, verifiedClip.getBoolean("ok"))
        assertEquals("pass", checkByName(verifiedClip, "video_codec").getString("status"))
        assertEquals("pass", checkByName(verifiedClip, "dimensions").getString("status"))
        assertEquals("video/mp4", JSONObject(svc.openDesignExportMediaJson("vid-tt", "share")).let { exportOps.lastMime })

        writeMedia(
            root, "vid-bad", "video", "video.mp4", AmrMediaFixtures.mp4Bytes(1920, 1080, 5),
            width = 1920, height = 1080, duration = 5.0, role = "clip", platform = "tiktok",
        )
        val before = File(root, "generated/vid-bad/video.mp4").readBytes()
        val hostRender = JSONObject(svc.openDesignNormalizeMediaJson("vid-bad", "tiktok", "clip", null))
        assertEquals(false, hostRender.getBoolean("ok"))
        assertEquals("E_HOST_RENDER", hostRender.getString("code"))
        assertEquals(true, hostRender.getBoolean("needs_host_render"))
        assertEquals("needs_host_render", hostRender.getString("action"))
        assertTrue(hostRender.getJSONArray("reasons").length() > 0)
        assertEquals(0, hostRender.getJSONArray("postprocess").length())
        assertTrue(before.contentEquals(File(root, "generated/vid-bad/video.mp4").readBytes()))

        writeMedia(
            root, "clip-ph", "video", "video.mp4", AmrMediaFixtures.mp4Bytes(1920, 1080, 5),
            width = 1920, height = 1080, duration = 5.0, role = "clip", platform = "pornhub",
        )
        val clipBefore = File(root, "generated/clip-ph/video.mp4").readBytes()
        val cover = JSONObject(
            svc.openDesignNormalizeMediaJson("clip-ph", "pornhub", "cover", """{"format":"png","atMs":250}"""),
        )
        assertEquals(true, cover.getBoolean("ok"))
        val coverId = cover.getString("id")
        assertNotEquals("clip-ph", coverId)
        assertEquals("image", cover.getString("kind"))
        assertEquals(640, cover.getInt("width"))
        assertEquals(360, cover.getInt("height"))
        val storedCover = GeneratedImageStore(File(root, "generated")).find(coverId)
        assertNotNull(storedCover)
        assertEquals("cover", storedCover!!.sidecar["role"])
        assertEquals("pornhub", storedCover.sidecar["platform"])
        assertTrue(clipBefore.contentEquals(File(root, "generated/clip-ph/video.mp4").readBytes()))
        val verifiedCover = JSONObject(svc.openDesignMediaVerifyJson(coverId, "pornhub"))
        assertEquals(true, verifiedCover.getBoolean("ok"))
        assertEquals("pass", checkByName(verifiedCover, "dimensions").getString("status"))

        writeMedia(
            root, "aud-sp", "audio", "audio.wav", AmrMediaFixtures.wavBytes(1.0),
            duration = 1.0, role = "audio", platform = "spotify",
        )
        val audioHost = JSONObject(svc.openDesignNormalizeMediaJson("aud-sp", "spotify", "audio", null))
        assertEquals(false, audioHost.getBoolean("ok"))
        assertEquals("E_HOST_RENDER", audioHost.getString("code"))
        assertEquals("audio/wav", JSONObject(svc.openDesignExportMediaJson("aud-sp", "save")).let { exportOps.lastMime })

        // Cover extraction from a clip is only valid where the platform declares clip_frame.
        writeMedia(
            root, "clip-sp", "video", "video.mp4", AmrMediaFixtures.mp4Bytes(1080, 1920, 5),
            width = 1080, height = 1920, duration = 5.0, role = "clip", platform = "spotify",
        )
        val spotifyCover = JSONObject(svc.openDesignNormalizeMediaJson("clip-sp", "spotify", "cover", null))
        assertEquals(false, spotifyCover.getBoolean("ok"))
        assertEquals("E_ARGUMENT", spotifyCover.getString("code"))

        // Kind/role mismatch is rejected before compose policy runs.
        writeMedia(
            root, "img-mismatch", "image", "image.png", AmrMediaFixtures.pngBytes(16, 12),
            width = 16, height = 12, role = "cover", platform = "youtube",
        )
        val mismatch = JSONObject(svc.openDesignNormalizeMediaJson("img-mismatch", "youtube", "clip", null))
        assertEquals(false, mismatch.getBoolean("ok"))
        assertEquals("E_ARGUMENT", mismatch.getString("code"))

        // Asset probes never fabricate audio/video streams.
        val asset = File(root, "asset.glb").apply { writeBytes(AmrMediaFixtures.glbBytes()) }
        val assetProbe = DefaultMediaComposeOps.probeMedia(asset, "asset")
        assertEquals(true, assetProbe["ok"])
        assertEquals(false, assetProbe["has_audio"])
        assertEquals(false, assetProbe["has_video"])
    }

    @Test
    fun bridgeRuntimeAndNativeDelegateMediaVerifyNormalizeExportAndBudget() {
        val root = tempRoot("bridge-delegate")
        val exportOps = FakeExportOps()
        val ops = FakeMediaOps().apply {
            onProbe = { file, kind -> imageProbe(file, kind) }
            onNormalize = { _, output, width, height, _, _, _, _, _, _, _ ->
                output.writeBytes(AmrMediaFixtures.pngBytes(width, height))
                linkedMapOf("ok" to true, "format" to "png", "postprocess" to listOf("decode", "fit:cover", "encode:png@100"))
            }
        }
        val svc = service(root, ops, exportOps)
        writeMedia(
            root, "img-yt", "image", "image.png", AmrMediaFixtures.pngBytes(16, 12),
            width = 16, height = 12, role = "cover", platform = "youtube",
        )
        BridgeRuntime.setServiceForTests(svc)
        val native = RosebuttonNative()

        val list = JSONObject(native.openDesignMediaList())
        assertEquals(true, list.getBoolean("ok"))
        assertEquals(1, list.getJSONArray("media").length())
        val meta = JSONObject(native.openDesignMediaMeta("img-yt"))
        assertEquals(true, meta.getBoolean("ok"))
        assertEquals("img-yt", meta.getJSONObject("media").getString("id"))
        assertEquals("image", meta.getJSONObject("sidecar").getString("kind"))

        val before = JSONObject(native.openDesignMediaVerify("img-yt", "youtube"))
        assertEquals(false, before.getBoolean("ok"))
        assertEquals("fail", checkByName(before, "dimensions").getString("status"))

        val normalized = JSONObject(native.openDesignNormalizeMedia("img-yt", "youtube", "cover", """{"fit":"cover"}"""))
        assertEquals(true, normalized.getBoolean("ok"))
        assertEquals(3840, normalized.getInt("width"))
        assertEquals(2160, normalized.getInt("height"))
        val after = JSONObject(native.openDesignMediaVerify("img-yt", "youtube"))
        assertEquals(true, after.getBoolean("ok"))

        val shared = JSONObject(native.openDesignExportMedia("img-yt", "share"))
        assertEquals(true, shared.getBoolean("ok"))
        assertEquals(true, shared.getBoolean("shared"))
        assertEquals("share", exportOps.lastAction)
        assertEquals("image/png", exportOps.lastMime)

        val budget = JSONObject(native.openDesignBudget())
        assertEquals(true, budget.getBoolean("ok"))
        assertEquals(0.0, budget.getDouble("budget_usd"), 0.0)
        val saved = JSONObject(native.openDesignSaveBudget("""{"budget_usd":1.25}"""))
        assertEquals(true, saved.getBoolean("ok"))
        assertEquals(1.25, saved.getDouble("budget_usd"), 0.0)
    }
}
