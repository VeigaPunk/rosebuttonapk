package dev.rosebutton.apk.bridge

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

class OpenDesignServiceTest {
    private val cleanupDirs = ArrayList<File>()

    @After
    fun cleanup() {
        cleanupDirs.forEach { runCatching { it.deleteRecursively() } }
    }

    private fun tempRoot(prefix: String): File {
        val base = File("build/opendesign-service-test")
        val dir = File(base, "$prefix-${UUID.randomUUID()}")
        dir.mkdirs()
        cleanupDirs.add(dir)
        return dir
    }

    private fun bundledJson(): String =
        javaClass.classLoader!!.getResource("opendesign/models.json")!!.readText()

    private fun liveCatalogJson(vararg modelIds: String): String {
        val models = modelIds.joinToString(",") { id ->
            val quoted = JSONObject.quote(id)
            """{"model":$quoted,"kind":"image","name":"Model","endpoints":[
              {"method":"POST","path":"/api/v1/media/images/generations","input_schema":{
                "required":["model","prompt"],
                "properties":{
                  "model":{"type":"string","const":$quoted},
                  "prompt":{"type":"string","minLength":1},
                  "output":{"type":"object","oneOf":[
                    {"type":"object","properties":{"aspect_ratio":{"const":"1:1"},"resolution":{"const":"1K"}},"required":["aspect_ratio","resolution"],"additionalProperties":false}
                  ]},
                  "quality":{"type":"string","enum":["high","low","medium"],"default":"low"},
                  "output_format":{"type":"string","enum":["png","jpeg","webp"],"default":"png"}
                }}}
            ]}"""
        }
        return """{"catalog_version":"live-1","generated_at":"2026-12-17T00:00:00.000Z","models":[$models]}"""
    }

    private fun liveVideoCatalogJson(id: String): String {
        val quoted = JSONObject.quote(id)
        return """{"catalog_version":"live-1","generated_at":"2026-12-17T00:00:00.000Z","models":[
          {"model":$quoted,"kind":"video","name":"Video Model",
           "pricing":{"display":"${'$'}0.08 / second","unit":"per_second","tiers":[{"label":"1080p","rate_usd":0.08}]},
           "endpoints":[{"method":"POST","path":"/api/v1/media/videos/tasks","input_schema":{
             "required":["model","prompt"],
             "properties":{
               "model":{"type":"string","const":$quoted},
               "prompt":{"type":"string","minLength":1},
               "ratio":{"type":"string","enum":["16:9","9:16"]},
               "duration":{"type":"integer","enum":[5],"default":5},
               "resolution":{"type":"string","enum":["1080p"]}
             }}}
           ]}
        ]}"""
    }

    private fun pngBytes(width: Int = 16, height: Int = 12): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
        out.write(byteArrayOf(0, 0, 0, 13, 'I'.code.toByte(), 'H'.code.toByte(), 'D'.code.toByte(), 'R'.code.toByte()))
        out.write(
            byteArrayOf(
                (width ushr 24).toByte(), (width ushr 16).toByte(), (width ushr 8).toByte(), width.toByte(),
                (height ushr 24).toByte(), (height ushr 16).toByte(), (height ushr 8).toByte(), height.toByte(),
                8, 6, 0, 0, 0,
            ),
        )
        out.write(byteArrayOf(0, 0, 0, 0, 'I'.code.toByte(), 'E'.code.toByte(), 'N'.code.toByte(), 'D'.code.toByte(), 0xAE.toByte(), 0x42, 0x60, 0x82.toByte()))
        return out.toByteArray()
    }

    private fun jpegBytes(): ByteArray = byteArrayOf(
        0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x00, 0x10,
        'J'.code.toByte(), 'F'.code.toByte(), 'I'.code.toByte(), 'F'.code.toByte(), 0x00, 0x01,
    )

    private fun webpBytes(): ByteArray =
        "RIFF".toByteArray() + byteArrayOf(0x10, 0x00, 0x00, 0x00) + "WEBP".toByteArray() + "VP8 ".toByteArray()

    private fun b64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    private fun sha256(bytes: ByteArray): String =
        OpenDesignHashes.hex(MessageDigest.getInstance("SHA-256").digest(bytes))

    private class FakeTransport : OpenDesignTransport {
        val requests = CopyOnWriteArrayList<OpenDesignHttpRequest>()
        var handler: (OpenDesignHttpRequest) -> OpenDesignHttpResponse = {
            OpenDesignHttpResponse(200, "{}".toByteArray())
        }
        var downloadHandler: ((OpenDesignHttpRequest, File, Long) -> OpenDesignDownloadResult)? = null
        var downloadCount = 0

        override fun execute(request: OpenDesignHttpRequest): OpenDesignHttpResponse {
            requests.add(request)
            return handler(request)
        }

        override fun download(request: OpenDesignHttpRequest, dest: File, maxBytes: Long): OpenDesignDownloadResult {
            requests.add(request)
            downloadCount++
            val fn = downloadHandler ?: error("no download handler")
            return fn(request, dest, maxBytes)
        }
    }

    private class FakeExportOps : ImageExportOps {
        var lastAction: String? = null
        var lastMime: String? = null
        override fun save(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
            lastAction = "save"
            lastMime = mime
            return linkedMapOf("ok" to true, "uri" to "content://media/external/images/media/1", "sidecar_uri" to "content://media/external/downloads/2")
        }

        override fun share(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
            lastAction = "share"
            lastMime = mime
            return linkedMapOf("ok" to true, "shared" to true)
        }
    }

    private class FakeExternalOps : ExternalOpenOps {
        val urls = ArrayList<String>()
        override fun open(url: String): LinkedHashMap<String, Any?> {
            urls.add(url)
            return linkedMapOf("ok" to true)
        }
    }

    private class FailingSecretBackend : SettingsBackend {
        private val delegate = InMemorySettingsBackend()
        override fun read(key: String): String? = delegate.read(key)
        override fun write(key: String, value: String?) = delegate.write(key, value)
        override fun readSecret(secret: SettingsSecret): String? = delegate.readSecret(secret)
        override fun writeSecret(secret: SettingsSecret, value: String?) {
            if (value != null) throw IllegalStateException("keystore unavailable")
            delegate.writeSecret(secret, null)
        }
    }

    private fun service(
        transport: OpenDesignTransport,
        root: File = tempRoot("svc"),
        backend: SettingsBackend = InMemorySettingsBackend(),
        network: Boolean = true,
        exportOps: ImageExportOps? = null,
        externalOps: ExternalOpenOps? = null,
        probeClockMs: () -> Long = { System.nanoTime() / 1_000_000L },
        motionProbe: () -> LinkedHashMap<String, Any?> = {
            Json.obj("configured" to true, "ok" to false, "latency_ms" to 0L, "available" to false, "error" to "E_NO_DEVICE")
        },
    ): OpenDesignService = OpenDesignService(
        settingsStore = SettingsStore(backend),
        bundledCatalogLoader = { bundledJson() },
        generatedRoot = File(root, "generated"),
        taskDir = File(root, "tasks"),
        transportFactory = { _, _ -> transport },
        networkEnabled = network,
        exportOps = exportOps,
        externalOps = externalOps,
        loopbackProbe = { Json.obj("configured" to true, "ok" to true, "status" to 200, "latency_ms" to 0L) },
        nowIso = { "2026-12-16T00:00:00Z" },
        pollSleeper = {},
        probeClockMs = probeClockMs,
        motionProbe = motionProbe,
    )

    private fun obj(text: String): JSONObject = JSONObject(text)

    @Test
    fun bundledCatalogAndPublicRefreshShapes() {
        val transport = FakeTransport()
        val svc = service(transport)
        val bundled = obj(svc.openDesignCatalogJson(false))
        assertEquals(true, bundled.getBoolean("ok"))
        assertEquals("bundled", bundled.getString("source"))
        assertEquals("gpt-image-2.6-flare", bundled.getString("defaultModel"))
        assertTrue(bundled.getString("catalog_version").isNotEmpty())
        assertTrue(bundled.getString("generated_at").isNotEmpty())
        assertTrue(bundled.getJSONArray("models").length() > 0)
        assertEquals(0, transport.requests.size)

        val publicCatalog = """
            {"catalog_version":"pub-1","generated_at":"2026-12-17T00:00:00.000Z","models":[
              {"model":"gpt-image-2.6-flare","kind":"image","name":"Flare","endpoints":[
                {"method":"POST","path":"/api/v1/media/images/generations","input_schema":{
                  "required":["model","prompt"],
                  "properties":{
                    "model":{"type":"string","const":"gpt-image-2.6-flare"},
                    "prompt":{"type":"string","minLength":1},
                    "output":{"type":"object","oneOf":[
                      {"type":"object","properties":{"aspect_ratio":{"const":"1:1"},"resolution":{"const":"1K"}},"required":["aspect_ratio","resolution"],"additionalProperties":false}
                    ]}
                  }}}
              ]}
            ]}
        """.trimIndent()
        transport.handler = { req ->
            if (req.url == OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL) {
                OpenDesignHttpResponse(200, publicCatalog.toByteArray())
            } else {
                OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val live = obj(svc.openDesignCatalogJson(true))
        assertEquals(true, live.getBoolean("ok"))
        assertEquals("public", live.getString("source"))
        assertEquals("pub-1", live.getString("catalog_version"))
        assertEquals(1, transport.requests.size)
        val req = transport.requests[0]
        assertEquals("GET", req.method)
        assertEquals(OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL, req.url)
        assertFalse(req.authenticate)

        // Refresh failure returns the bundled catalog with offline + sanitized warning.
        transport.handler = { OpenDesignHttpResponse(503, "{\"error\":\"down\"}".toByteArray()) }
        val offline = obj(svc.openDesignCatalogJson(true))
        assertEquals(true, offline.getBoolean("ok"))
        assertEquals("bundled", offline.getString("source"))
        assertEquals(true, offline.getBoolean("offline"))
        assertTrue(offline.getString("warning").contains("E_NETWORK"))
        assertFalse(offline.toString().contains("amr-api.open-design.ai"))
    }

    @Test
    fun dryRunValidatesStudioRequestShapeAndRejectsUnsupportedFormats() {
        val svc = service(FakeTransport())
        val request = """
            {"model":"gpt-image-2.6-flare","prompt":"A red square",
             "output":{"aspect_ratio":"1:1","resolution":"1K"},
             "quality":"low","output_format":"png","complexity":"low","n":1}
        """.trimIndent()
        val dry = obj(svc.openDesignDryRunJson(request))
        assertEquals(true, dry.getBoolean("ok"))
        assertEquals(true, dry.getBoolean("dryRun"))
        assertEquals("POST /api/v1/media/images/generations", dry.getString("route"))
        val body = dry.getJSONObject("body")
        assertEquals("gpt-image-2.6-flare", body.getString("model"))
        assertEquals("A red square", body.getString("prompt"))
        assertEquals("1:1", body.getJSONObject("output").getString("aspect_ratio"))
        assertEquals("1K", body.getJSONObject("output").getString("resolution"))
        assertEquals("low", body.getString("quality"))
        assertEquals("png", body.getString("output_format"))
        assertEquals("low", body.getString("complexity"))
        assertEquals(1, body.getInt("n"))
        assertFalse(body.has("confirm"))
        assertEquals(0.025, dry.getDouble("estimated_usd"), 0.0)
        assertEquals("\$0.025–\$0.053 / image", dry.getString("price"))

        for (badFormat in listOf("gif", "svg")) {
            val rejected = obj(
                svc.openDesignDryRunJson(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"output_format":"$badFormat"}""",
                ),
            )
            assertEquals(false, rejected.getBoolean("ok"))
            assertEquals("E_ARGUMENT", rejected.getString("code"))
            assertEquals("unsupported output_format (png, jpeg or webp required)", rejected.getString("message"))
            val rejectedCamel = obj(
                svc.openDesignDryRunJson(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","outputFormat":"$badFormat"}""",
                ),
            )
            assertEquals("E_ARGUMENT", rejectedCamel.getString("code"))
            val rejectedExtra = obj(
                svc.openDesignDryRunJson(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","extra":{"outputFormat":"$badFormat"}}""",
                ),
            )
            assertEquals("E_ARGUMENT", rejectedExtra.getString("code"))
            val rejectedSubmit = obj(
                svc.openDesignSubmitJson(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","confirm":true,"extra":{"output_format":"$badFormat"}}""",
                ),
            )
            assertEquals("E_ARGUMENT", rejectedSubmit.getString("code"))
        }
        val badPair = obj(
            svc.openDesignDryRunJson("""{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"21:9","resolution":"4K"}}"""),
        )
        assertEquals(false, badPair.getBoolean("ok"))
        assertEquals("E_ARGUMENT", badPair.getString("code"))
        val bothSizeAndOutput = obj(
            svc.openDesignDryRunJson("""{"model":"gpt-image-2.6-flare","prompt":"x","size":"1K","output":{"aspect_ratio":"1:1","resolution":"1K"}}"""),
        )
        assertEquals(false, bothSizeAndOutput.getBoolean("ok"))
        assertEquals("E_ARGUMENT", bothSizeAndOutput.getString("code"))
    }

    @Test
    fun submitRequiresConfirmAndKeyAndNeverRetries() {
        val transport = FakeTransport()
        val svc = service(transport)
        val noConfirm = """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"}}"""
        val rejected = obj(svc.openDesignSubmitJson(noConfirm))
        assertEquals(false, rejected.getBoolean("ok"))
        assertEquals("E_ARGUMENT", rejected.getString("code"))

        val withConfirm = """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"confirm":true}"""
        val noKey = obj(svc.openDesignSubmitJson(withConfirm))
        assertEquals(false, noKey.getBoolean("ok"))
        assertEquals("E_NO_CREDENTIAL", noKey.getString("code"))

        val key = "sk-canary-submit-secret-123456"
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"}}""")).getBoolean("ok"))
        transport.handler = { req ->
            when {
                req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY) ->
                    OpenDesignHttpResponse(200, liveCatalogJson("gpt-image-2.6-flare").toByteArray())
                req.method == "POST" && req.url.endsWith("/images/generations") ->
                    OpenDesignHttpResponse(202, """{"task_id":"task-submit-1","status":"queued"}""".toByteArray())
                else -> OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val submittedText = svc.openDesignSubmitJson(withConfirm)
        assertFalse(submittedText.contains(key))
        val submitted = obj(submittedText)
        assertEquals(true, submitted.getBoolean("ok"))
        assertEquals("task-submit-1", submitted.getString("task_id"))
        assertEquals("queued", submitted.getString("status"))
        assertEquals("2026-12-16T00:00:00Z", submitted.getString("submitted_at"))
        val catalogGets = transport.requests.filter { it.method == "GET" && it.url.endsWith(OpenDesignWire.MODELS_QUERY) }
        assertEquals(1, catalogGets.size)
        assertTrue(catalogGets[0].authenticate)
        val posts = transport.requests.filter { it.method == "POST" }
        assertEquals(1, posts.size)
        val post = posts[0]
        assertEquals("POST", post.method)
        assertEquals("https://amr-link.open-design.ai/api/v1/media/images/generations", post.url)
        assertTrue(post.authenticate)
        assertTrue(post.submit)
        assertTrue(String(post.body!!, Charsets.UTF_8).contains("\"output\""))

        // Transport timeout after POST is outcome-unknown and is not replayed.
        transport.requests.clear()
        transport.handler = { req ->
            if (req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY)) {
                OpenDesignHttpResponse(200, liveCatalogJson("gpt-image-2.6-flare").toByteArray())
            } else {
                throw OpenDesignException(OpenDesignCodes.TIMEOUT, "timeout")
            }
        }
        val unknown = obj(svc.openDesignSubmitJson(withConfirm))
        assertEquals(false, unknown.getBoolean("ok"))
        assertEquals("E_OUTCOME_UNKNOWN", unknown.getString("code"))
        assertEquals(1, transport.requests.count { it.method == "POST" })
        assertEquals(1, transport.requests.count { it.method == "GET" && it.url.endsWith(OpenDesignWire.MODELS_QUERY) })
    }

    @Test
    fun aFailedDownloadGoesOnWhereItStopped() {
        val transport = FakeTransport()
        val root = tempRoot("task-resume")
        val svc = service(transport, root)
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"apiKey":"sk-canary-task-resume-1"}}""")).getBoolean("ok"))
        transport.handler = { req ->
            if (req.url.endsWith("/images/tasks/task-two")) {
                OpenDesignHttpResponse(
                    200,
                    """{"task_id":"task-two","status":"succeeded","assets":[{"url":"https://storage.example/one.png"},{"url":"https://storage.example/two.png"}]}""".toByteArray(),
                )
            } else {
                OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val png = pngBytes(32, 24)
        val fetched = ArrayList<String>()
        var broken = true
        transport.downloadHandler = { req, dest, _ ->
            fetched.add(req.url.substringAfterLast('/'))
            if (broken && req.url.endsWith("two.png")) throw OpenDesignException(OpenDesignCodes.NETWORK_ERROR, "connection lost")
            dest.parentFile.mkdirs()
            dest.writeBytes(png)
            OpenDesignDownloadResult("image/png", png.size.toLong(), sha256(png), 32, 24)
        }
        assertEquals(false, obj(svc.openDesignTaskStatusJson("task-two")).getBoolean("ok"))
        assertEquals(1, File(root, "generated").listFiles()!!.count { it.isDirectory })

        broken = false
        val done = obj(svc.openDesignTaskStatusJson("task-two"))
        assertEquals(true, done.getBoolean("ok"))
        assertEquals(2, done.getJSONArray("assets").length())
        assertEquals(listOf("one.png", "two.png", "two.png"), fetched)
        assertEquals(2, File(root, "generated").listFiles()!!.count { it.isDirectory })
        assertEquals(0, transport.requests.count { it.method == "POST" })
    }

    @Test
    fun taskStatusPollsDownloadsStoresAndReturnsSameOriginAssets() {
        val transport = FakeTransport()
        val root = tempRoot("task")
        val svc = service(transport, root)
        val key = "sk-canary-task-secret-123456"
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"}}""")).getBoolean("ok"))
        val confirm = """{"model":"gpt-image-2.6-flare","prompt":"A red square","output":{"aspect_ratio":"1:1","resolution":"1K"},"quality":"low","output_format":"png","confirm":true}"""
        transport.handler = { req ->
            when {
                req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY) ->
                    OpenDesignHttpResponse(200, liveCatalogJson("gpt-image-2.6-flare").toByteArray())
                req.method == "POST" && req.url.endsWith("/images/generations") ->
                    OpenDesignHttpResponse(202, """{"task_id":"task-ok-1","status":"queued"}""".toByteArray())
                req.url.endsWith("/images/tasks/task-ok-1") && transport.downloadCount == 0 ->
                    OpenDesignHttpResponse(
                        200,
                        """{"task_id":"task-ok-1","status":"succeeded","assets":[{"url":"https://storage.example/signed/asset.png?signature=abc"}]}""".toByteArray(),
                    )
                req.url.endsWith("/images/tasks/task-ok-1") ->
                    OpenDesignHttpResponse(
                        200,
                        """{"task_id":"task-ok-1","status":"succeeded","assets":[{"url":"https://storage.example/signed/asset.png?signature=def"}]}""".toByteArray(),
                    )
                req.url.endsWith("/images/tasks/task-queued") ->
                    OpenDesignHttpResponse(200, """{"task_id":"task-queued","status":"running"}""".toByteArray())
                req.url.endsWith("/images/tasks/task-empty") ->
                    OpenDesignHttpResponse(200, """{"task_id":"task-empty","status":"succeeded","assets":[]}""".toByteArray())
                req.url.endsWith("/images/tasks/task-failed") ->
                    OpenDesignHttpResponse(200, """{"task_id":"task-failed","status":"failed","error":"model_not_found"}""".toByteArray())
                else -> OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val png = pngBytes(32, 24)
        val pngSha = sha256(png)
        transport.downloadHandler = { req, dest, _ ->
            assertFalse("signed download must not authenticate", req.authenticate)
            assertFalse(req.url.contains(key))
            dest.parentFile.mkdirs()
            dest.writeBytes(png)
            OpenDesignDownloadResult("image/png", png.size.toLong(), pngSha, 32, 24)
        }
        assertEquals(true, obj(svc.openDesignSubmitJson(confirm)).getBoolean("ok"))

        val queued = obj(svc.openDesignTaskStatusJson("task-queued"))
        assertEquals(true, queued.getBoolean("ok"))
        assertEquals("running", queued.getString("status"))
        assertEquals(0, queued.getJSONArray("assets").length())

        val succeededText = svc.openDesignTaskStatusJson("task-ok-1")
        assertFalse(succeededText.contains("storage.example"))
        assertFalse(succeededText.contains("signature="))
        assertFalse(succeededText.contains(key))
        val succeeded = obj(succeededText)
        assertEquals(true, succeeded.getBoolean("ok"))
        assertEquals("succeeded", succeeded.getString("status"))
        val assets = succeeded.getJSONArray("assets")
        assertEquals(1, assets.length())
        val asset = assets.getJSONObject(0)
        val id = asset.getString("id")
        assertTrue(GeneratedImageRoute.isValidId(id))
        assertEquals("image.png", asset.getString("name"))
        assertEquals("image/png", asset.getString("mime"))
        assertEquals(png.size.toLong(), asset.getLong("bytes"))
        assertEquals(pngSha, asset.getString("sha256"))
        assertEquals(32, asset.getInt("width"))
        assertEquals(24, asset.getInt("height"))
        assertEquals("https://appassets.androidplatform.net/opendesign/generated/$id", asset.getString("url"))
        assertNotNull(asset.getJSONObject("sidecar"))
        val imageFile = File(root, "generated/$id/image.png")
        assertTrue(imageFile.isFile)
        assertTrue(File(root, "generated/$id/image.png.generation.json").isFile)
        val sidecarText = File(root, "generated/$id/image.png.generation.json").readText()
        assertFalse(sidecarText.contains("signature="))
        assertFalse(sidecarText.contains("storage.example"))
        assertFalse(sidecarText.contains(key))
        assertEquals(1, transport.downloadCount)

        // Re-poll returns the stored asset without downloading the signed URL again.
        val again = obj(svc.openDesignTaskStatusJson("task-ok-1"))
        assertEquals(id, again.getJSONArray("assets").getJSONObject(0).getString("id"))
        assertEquals(1, transport.downloadCount)

        val stored = GeneratedImageStore(File(root, "generated")).find(id)!!
        assertEquals("image/png", stored.mime)
        assertEquals(32, stored.width)
        assertEquals("amr", stored.sidecar["provider"])
        assertEquals("empirically_tested", stored.sidecar["evidence"])
        assertEquals("amr", stored.sidecar["source"])
        val list = obj(svc.openDesignImageListJson())
        assertEquals(true, list.getBoolean("ok"))
        assertEquals(1, list.getJSONArray("images").length())
        assertEquals(id, list.getJSONArray("images").getJSONObject(0).getString("id"))
        assertEquals("A red square", list.getJSONArray("images").getJSONObject(0).getString("prompt"))
        val meta = obj(svc.openDesignImageMetaJson(id))
        assertEquals(true, meta.getBoolean("ok"))
        assertEquals(id, meta.getJSONObject("image").getString("id"))
        assertNotNull(meta.getJSONObject("sidecar"))
        val missingMeta = obj(svc.openDesignImageMetaJson("missing-id"))
        assertEquals(false, missingMeta.getBoolean("ok"))
        assertEquals("E_NOT_FOUND", missingMeta.getString("code"))

        val empty = obj(svc.openDesignTaskStatusJson("task-empty"))
        assertEquals(false, empty.getBoolean("ok"))
        val failed = obj(svc.openDesignTaskStatusJson("task-failed"))
        assertEquals(true, failed.getBoolean("ok"))
        assertEquals("failed", failed.getString("status"))
        assertEquals("E_MODEL", failed.getJSONObject("error").getString("code"))
    }

    @Test
    fun exportAndExternalAllowlistAndSettingsErrors() {
        val transport = FakeTransport()
        val root = tempRoot("export")
        val exportOps = FakeExportOps()
        val externalOps = FakeExternalOps()
        val svc = service(transport, root, exportOps = exportOps, externalOps = externalOps)
        val key = "sk-canary-export-secret-123456"
        svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"}}""")
        transport.handler = { req ->
            when {
                req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY) ->
                    OpenDesignHttpResponse(200, liveCatalogJson("gpt-image-2.6-flare").toByteArray())
                req.method == "POST" -> OpenDesignHttpResponse(202, """{"task_id":"task-exp-1","status":"queued"}""".toByteArray())
                else -> OpenDesignHttpResponse(
                    200,
                    """{"task_id":"task-exp-1","status":"succeeded","assets":[{"url":"https://storage.example/a.png?signature=x"}]}""".toByteArray(),
                )
            }
        }
        val png = pngBytes()
        transport.downloadHandler = { _, dest, _ ->
            dest.parentFile.mkdirs()
            dest.writeBytes(png)
            OpenDesignDownloadResult("image/png", png.size.toLong(), sha256(png), 16, 12)
        }
        svc.openDesignSubmitJson("""{"model":"gpt-image-2.6-flare","prompt":"x","confirm":true}""")
        val id = obj(svc.openDesignTaskStatusJson("task-exp-1")).getJSONArray("assets").getJSONObject(0).getString("id")
        val save = obj(svc.openDesignExportImageJson(id, "save"))
        assertEquals(true, save.getBoolean("ok"))
        assertEquals("content://media/external/images/media/1", save.getString("uri"))
        assertEquals("content://media/external/downloads/2", save.getString("sidecar_uri"))
        assertEquals("save", exportOps.lastAction)
        assertEquals("image/png", exportOps.lastMime)
        val share = obj(svc.openDesignExportImageJson(id, "share"))
        assertEquals(true, share.getBoolean("shared"))
        assertEquals("share", exportOps.lastAction)
        assertEquals("E_ARGUMENT", obj(svc.openDesignExportImageJson(id, "delete")).getString("code"))
        assertEquals("E_ARGUMENT", obj(svc.openDesignExportImageJson("../bad", "save")).getString("code"))
        assertEquals("E_NOT_FOUND", obj(svc.openDesignExportImageJson("does-not-exist", "save")).getString("code"))

        for (externalId in listOf("docs", "catalog", "studio", "daemon")) {
            val res = obj(svc.openDesignOpenExternalJson(externalId))
            assertEquals(true, res.getBoolean("ok"))
            assertEquals(externalId, res.getString("id"))
        }
        assertEquals("E_ARGUMENT", obj(svc.openDesignOpenExternalJson("evil")).getString("code"))
        assertTrue(externalOps.urls.any { it == ExternalLinks.DOCS_URL })
        assertTrue(externalOps.urls.any { it == OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL })
        assertTrue(externalOps.urls.any { it.startsWith("http://10.0.2.2:7456/") })

        // Settings failure maps to E_SECRET_STORE and never echoes secrets.
        val failing = service(FakeTransport(), tempRoot("fail"), backend = FailingSecretBackend())
        val failureText = failing.saveSettingsJson("""{"openDesign":{"apiKey":"sk-canary-store-secret-123456"}}""")
        assertFalse(failureText.contains("sk-canary-store-secret-123456"))
        val failure = obj(failureText)
        assertEquals(false, failure.getBoolean("ok"))
        assertEquals("E_SECRET_STORE", failure.getString("code"))
        val good = service(FakeTransport())
        assertTrue(obj(good.saveSettingsJson("""{"openDesign":{"apiKey":"sk-canary-keep-secret-123456"}}""")).getBoolean("ok"))
        val sanitized = good.settingsJson()
        assertFalse(sanitized.contains("sk-canary-keep-secret-123456"))
        assertEquals(true, obj(sanitized).getJSONObject("openDesign").getBoolean("hasApiKey"))
        assertEquals(true, obj(good.saveSettingsJson("""{"openDesign":{"apiKey":""}}""")).getBoolean("ok"))
        assertEquals(false, obj(good.settingsJson()).getJSONObject("openDesign").getBoolean("hasApiKey"))
    }

    @Test
    fun probeServicesUsesFreeReadsOnlyAndSanitizesOutput() {
        val transport = FakeTransport()
        val svc = service(transport)
        val key = "sk-canary-probe-secret-123456"
        val token = "relay-canary-token-123456"
        assertTrue(
            obj(
                svc.saveSettingsJson(
                    """
                    {"openDesign":{"baseUrl":"http://127.0.0.1:9000/api/v1/media","apiKey":"$key"},
                     "hostRelay":{"url":"http://127.0.0.1:9001","token":"$token"},
                     "localModel":{"url":"http://127.0.0.1:9002"},
                     "probeTimeoutMs":500}
                    """.trimIndent(),
                ),
            ).getBoolean("ok"),
        )
        transport.handler = { req ->
            when {
                req.url.contains(":9000/") -> OpenDesignHttpResponse(200, "{}".toByteArray())
                req.url == OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL -> OpenDesignHttpResponse(200, "{}".toByteArray())
                req.url.endsWith(":9001/health") -> OpenDesignHttpResponse(200, """{"ok":true}""".toByteArray())
                req.url.endsWith(":9002/health") -> OpenDesignHttpResponse(200, """{"status":"ok"}""".toByteArray())
                else -> OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val text = svc.probeServicesJson()
        assertFalse(text.contains(key))
        assertFalse(text.contains(token))
        assertFalse(text.contains("Bearer"))
        assertFalse(text.contains("http://127.0.0.1"))
        val parsed = obj(text)
        assertEquals(true, parsed.getBoolean("ok"))
        assertTrue(parsed.getString("checked_at").isNotEmpty())
        val services = parsed.getJSONObject("services")
        for (name in listOf("openDesign", "publicCatalog", "hostRelay", "localModel", "loopbackBridge")) {
            val entry = services.getJSONObject(name)
            assertTrue(entry.getBoolean("configured"))
            assertEquals(true, entry.getBoolean("ok"))
            assertTrue(entry.has("latency_ms"))
        }
        val motion = services.getJSONObject("motion")
        assertEquals(true, motion.getBoolean("configured"))
        assertEquals(false, motion.getBoolean("ok"))
        assertEquals(false, motion.getBoolean("available"))
        assertEquals("E_NO_DEVICE", motion.getString("error"))
        assertEquals(4, transport.requests.size)
        val openDesignReq = transport.requests.first { it.url.contains(":9000/") }
        assertEquals("GET", openDesignReq.method)
        assertTrue(openDesignReq.authenticate)
        assertEquals(500, openDesignReq.connectTimeoutMs)
        assertTrue(openDesignReq.url.endsWith("/models?expand=schema&include_audio=true"))
        val publicReq = transport.requests.first { it.url == OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL }
        assertFalse(publicReq.authenticate)
        val relayReq = transport.requests.first { it.url.endsWith(":9001/health") }
        assertTrue(relayReq.authenticate)
        val localReq = transport.requests.first { it.url.endsWith(":9002/health") }
        assertFalse(localReq.authenticate)

        // Failure statuses are mapped to fixed sanitized codes.
        transport.requests.clear()
        transport.handler = { req ->
            when {
                req.url.contains(":9000/") -> OpenDesignHttpResponse(401, "{\"error\":\"bad key $key\"}".toByteArray())
                req.url == OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL -> OpenDesignHttpResponse(402, "{}".toByteArray())
                req.url.endsWith(":9001/health") -> OpenDesignHttpResponse(403, "{}".toByteArray())
                else -> OpenDesignHttpResponse(500, "{}".toByteArray())
            }
        }
        val failedText = svc.probeServicesJson()
        assertFalse(failedText.contains(key))
        val failedServices = obj(failedText).getJSONObject("services")
        assertEquals("E_AUTH", failedServices.getJSONObject("openDesign").getString("error"))
        assertEquals("E_QUOTA", failedServices.getJSONObject("publicCatalog").getString("error"))
        assertEquals("E_AUTH", failedServices.getJSONObject("hostRelay").getString("error"))
        assertEquals("E_HTTP", failedServices.getJSONObject("localModel").getString("error"))

        // Network-disabled JVM fallback never issues requests.
        val offlineTransport = FakeTransport()
        val offline = service(offlineTransport, network = false)
        val offlineText = offline.probeServicesJson()
        assertEquals(0, offlineTransport.requests.size)
        assertEquals(true, obj(offlineText).getBoolean("ok"))
        assertEquals(true, obj(offlineText).getJSONObject("services").getJSONObject("loopbackBridge").getBoolean("ok"))
        assertEquals(false, obj(offlineText).getJSONObject("services").getJSONObject("motion").getBoolean("available"))
    }

    @Test
    fun probeServicesStopsAtTotalBudgetAndReportsETimeout() {
        val transport = FakeTransport()
        var now = 0L
        val svc = service(transport, probeClockMs = { now })
        assertTrue(
            obj(
                svc.saveSettingsJson(
                    """
                    {"openDesign":{"baseUrl":"http://127.0.0.1:9000/api/v1/media","apiKey":"sk-canary-budget-secret-123456"},
                     "hostRelay":{"url":"http://127.0.0.1:9001","token":"relay-canary-budget-123456"},
                     "localModel":{"url":"http://127.0.0.1:9002"},
                     "probeTimeoutMs":5000}
                    """.trimIndent(),
                ),
            ).getBoolean("ok"),
        )
        transport.handler = { req ->
            // Worst case: connect and read each burn the full phase timeout.
            now += req.connectTimeoutMs.toLong() * 2L
            OpenDesignHttpResponse(200, "{}".toByteArray())
        }
        val text = svc.probeServicesJson()
        assertFalse(text.contains("sk-canary-budget-secret-123456"))
        assertFalse(text.contains("relay-canary-budget-123456"))
        val services = obj(text).getJSONObject("services")
        assertEquals(2, transport.requests.size)
        assertEquals(5000, transport.requests[0].connectTimeoutMs)
        assertEquals(5000, transport.requests[1].connectTimeoutMs)
        assertEquals(true, services.getJSONObject("openDesign").getBoolean("ok"))
        assertEquals(true, services.getJSONObject("publicCatalog").getBoolean("ok"))
        for (name in listOf("hostRelay", "localModel")) {
            val entry = services.getJSONObject(name)
            assertEquals(true, entry.getBoolean("configured"))
            assertEquals(false, entry.getBoolean("ok"))
            assertEquals("E_TIMEOUT", entry.getString("error"))
            assertEquals(0, entry.getLong("latency_ms"))
        }
        assertTrue(now <= OpenDesignService.PROBE_TOTAL_BUDGET_MS)
        assertEquals(OpenDesignService.PROBE_TOTAL_BUDGET_MS, now)
    }

    @Test
    fun probeServicesShrinksPhaseTimeoutToRemainingBudget() {
        val transport = FakeTransport()
        var now = 0L
        val svc = service(transport, probeClockMs = { now })
        assertTrue(
            obj(
                svc.saveSettingsJson(
                    """
                    {"openDesign":{"baseUrl":"http://127.0.0.1:9000/api/v1/media","apiKey":"sk-canary-shrink-secret-123456"},
                     "hostRelay":{"url":"http://127.0.0.1:9001","token":"relay-canary-shrink-123456"},
                     "localModel":{"url":"http://127.0.0.1:9002"},
                     "probeTimeoutMs":5000}
                    """.trimIndent(),
                ),
            ).getBoolean("ok"),
        )
        transport.handler = {
            now += 4000L
            OpenDesignHttpResponse(200, "{}".toByteArray())
        }
        val services = obj(svc.probeServicesJson()).getJSONObject("services")
        assertEquals(4, transport.requests.size)
        assertEquals(listOf(5000, 5000, 5000, 4000), transport.requests.map { it.connectTimeoutMs })
        assertEquals(listOf(5000, 5000, 5000, 4000), transport.requests.map { it.readTimeoutMs })
        for (name in listOf("openDesign", "publicCatalog", "hostRelay", "localModel")) {
            assertEquals(true, services.getJSONObject(name).getBoolean("ok"))
        }
        assertEquals(16000L, now)
        assertTrue(now <= OpenDesignService.PROBE_TOTAL_BUDGET_MS)
    }

    @Test
    fun probeServicesReportsETimeoutWhenProbeCompletesAfterDeadline() {
        val transport = FakeTransport()
        var now = 0L
        val svc = service(transport, probeClockMs = { now })
        assertTrue(
            obj(
                svc.saveSettingsJson(
                    """{"openDesign":{"baseUrl":"http://127.0.0.1:9000/api/v1/media","apiKey":"sk-canary-late-secret-123456"},"probeTimeoutMs":5000}""",
                ),
            ).getBoolean("ok"),
        )
        transport.handler = {
            now += OpenDesignService.PROBE_TOTAL_BUDGET_MS + 500L
            OpenDesignHttpResponse(200, "{}".toByteArray())
        }
        val text = svc.probeServicesJson()
        assertFalse(text.contains("sk-canary-late-secret-123456"))
        val services = obj(text).getJSONObject("services")
        assertEquals(1, transport.requests.size)
        val openDesign = services.getJSONObject("openDesign")
        assertEquals(true, openDesign.getBoolean("configured"))
        assertEquals(false, openDesign.getBoolean("ok"))
        assertEquals("E_TIMEOUT", openDesign.getString("error"))
        assertEquals(false, services.getJSONObject("publicCatalog").getBoolean("ok"))
        assertEquals("E_TIMEOUT", services.getJSONObject("publicCatalog").getString("error"))
        val budget = transport.requests[0].maxDurationMs
        assertTrue(budget != null && budget > 0L && budget <= OpenDesignService.PROBE_TOTAL_BUDGET_MS)
    }

    @Test
    fun watermarkAcceptedOnImageModelsThatPublishIt() {
        val svc = service(FakeTransport())
        val seedream55 = obj(
            svc.openDesignDryRunJson(
                """{"model":"seedream-5.5","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"watermark":true}""",
            ),
        )
        assertEquals(true, seedream55.getBoolean("ok"))
        assertEquals(true, seedream55.getJSONObject("body").getBoolean("watermark"))
        val seedream50 = obj(
            svc.openDesignDryRunJson("""{"model":"seedream-5.0-flash","prompt":"x","watermark":false}"""),
        )
        assertEquals(true, seedream50.getBoolean("ok"))
        assertEquals(false, seedream50.getJSONObject("body").getBoolean("watermark"))
        val rejected = obj(
            svc.openDesignDryRunJson("""{"model":"gpt-image-2.6-flare","prompt":"x","watermark":true}"""),
        )
        assertEquals(false, rejected.getBoolean("ok"))
        assertEquals("E_ARGUMENT", rejected.getString("code"))
    }

    @Test
    fun estimatedUsdUsesQualityAndPixelTiersAndMultipliesByN() {
        val svc = service(FakeTransport())
        val low1 = obj(
            svc.openDesignDryRunJson(
                """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"quality":"low","n":1}""",
            ),
        )
        assertEquals(0.025, low1.getDouble("estimated_usd"), 1e-9)
        val low2 = obj(
            svc.openDesignDryRunJson(
                """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"quality":"low","n":2}""",
            ),
        )
        assertEquals(0.05, low2.getDouble("estimated_usd"), 1e-9)
        val medium2 = obj(
            svc.openDesignDryRunJson(
                """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"quality":"medium","n":2}""",
            ),
        )
        assertEquals(0.09, medium2.getDouble("estimated_usd"), 1e-9)
        val high1 = obj(
            svc.openDesignDryRunJson(
                """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"quality":"high","n":1}""",
            ),
        )
        assertEquals(0.053, high1.getDouble("estimated_usd"), 1e-9)

        val oneK = obj(
            svc.openDesignDryRunJson(
                """{"model":"seedream-5.5","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"}}""",
            ),
        )
        assertEquals(true, oneK.getBoolean("ok"))
        assertEquals(0.02, oneK.getDouble("estimated_usd"), 1e-9)
        val twoK = obj(
            svc.openDesignDryRunJson(
                """{"model":"seedream-5.5","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"2K"}}""",
            ),
        )
        assertEquals(true, twoK.getBoolean("ok"))
        assertEquals(0.035, twoK.getDouble("estimated_usd"), 1e-9)
        val pro = obj(
            svc.openDesignDryRunJson("""{"model":"seedream-5.0-pro","prompt":"x"}"""),
        )
        assertEquals(true, pro.getBoolean("ok"))
        assertEquals(0.09, pro.getDouble("estimated_usd"), 1e-9)
    }

    @Test
    fun maskAndMarkupTraversalRejectedThroughService() {
        val svc = service(FakeTransport())
        for (bad in listOf("../etc/passwd", "..\\..\\etc\\passwd", "dir/../secret.png")) {
            val mask = obj(
                svc.openDesignDryRunJson(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","references":["ma_ref"],"mask":${JSONObject.quote(bad)}}""",
                ),
            )
            assertEquals(false, mask.getBoolean("ok"))
            assertEquals("E_ARGUMENT", mask.getString("code"))
            val markup = obj(
                svc.openDesignDryRunJson(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","references":["ma_ref"],"markup":${JSONObject.quote(bad)}}""",
                ),
            )
            assertEquals(false, markup.getBoolean("ok"))
            assertEquals("E_ARGUMENT", markup.getString("code"))
        }
    }

    @Test
    fun publicRefreshDoesNotReplaceValidationAuthority() {
        val transport = FakeTransport()
        val svc = service(transport)
        val key = "sk-canary-public-authority-123456"
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"}}""")).getBoolean("ok"))
        val publicCatalog = liveCatalogJson("pub-only-model")
        transport.handler = { req ->
            when {
                req.method == "GET" && req.url == OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL ->
                    OpenDesignHttpResponse(200, publicCatalog.toByteArray())
                req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY) ->
                    OpenDesignHttpResponse(200, liveCatalogJson("gpt-image-2.6-flare").toByteArray())
                else -> OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val refreshed = obj(svc.openDesignCatalogJson(true))
        assertEquals(true, refreshed.getBoolean("ok"))
        assertEquals("public", refreshed.getString("source"))
        assertEquals("pub-only-model", refreshed.getJSONArray("models").getJSONObject(0).getString("id"))

        val bundledDryRun = obj(
            svc.openDesignDryRunJson(
                """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"}}""",
            ),
        )
        assertEquals(true, bundledDryRun.getBoolean("ok"))

        transport.requests.clear()
        val publicOnlyDryRun = obj(
            svc.openDesignDryRunJson("""{"model":"pub-only-model","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"}}"""),
        )
        assertEquals(false, publicOnlyDryRun.getBoolean("ok"))
        assertEquals("E_MODEL", publicOnlyDryRun.getString("code"))
        assertTrue(transport.requests.isEmpty())

        val publicOnlySubmit = obj(svc.openDesignSubmitJson("""{"model":"pub-only-model","prompt":"x","confirm":true}"""))
        assertEquals(false, publicOnlySubmit.getBoolean("ok"))
        assertEquals("E_MODEL", publicOnlySubmit.getString("code"))
        assertEquals(0, transport.requests.count { it.method == "POST" })
    }

    @Test
    fun submitUsesEntitledCatalogAndRejectsModelMissingFromIt() {
        val transport = FakeTransport()
        val svc = service(transport)
        val key = "sk-canary-entitled-authority-123456"
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"}}""")).getBoolean("ok"))
        var entitled = liveCatalogJson("seedream-5.5")
        transport.handler = { req ->
            when {
                req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY) ->
                    OpenDesignHttpResponse(200, entitled.toByteArray())
                req.method == "POST" ->
                    OpenDesignHttpResponse(202, """{"task_id":"task-entitled","status":"queued"}""".toByteArray())
                else -> OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val missing = obj(
            svc.openDesignSubmitJson(
                """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"confirm":true}""",
            ),
        )
        assertEquals(false, missing.getBoolean("ok"))
        assertEquals("E_MODEL", missing.getString("code"))
        val missingGets = transport.requests.filter { it.method == "GET" && it.url.endsWith(OpenDesignWire.MODELS_QUERY) }
        assertEquals(1, missingGets.size)
        assertTrue(missingGets[0].authenticate)
        assertEquals(0, transport.requests.count { it.method == "POST" })

        transport.requests.clear()
        entitled = liveCatalogJson("gpt-image-2.6-flare")
        val submitted = obj(
            svc.openDesignSubmitJson("""{"model":"gpt-image-2.6-flare","prompt":"x","confirm":true}"""),
        )
        assertEquals(true, submitted.getBoolean("ok"))
        assertEquals("task-entitled", submitted.getString("task_id"))
        val gets = transport.requests.filter { it.method == "GET" && it.url.endsWith(OpenDesignWire.MODELS_QUERY) }
        assertEquals(1, gets.size)
        assertTrue(gets[0].authenticate)
        val posts = transport.requests.filter { it.method == "POST" }
        assertEquals(1, posts.size)
        assertTrue(posts[0].url.endsWith("/images/generations"))

        transport.requests.clear()
        transport.handler = { req ->
            if (req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY)) {
                OpenDesignHttpResponse(401, "{}".toByteArray())
            } else {
                OpenDesignHttpResponse(202, """{"task_id":"task-never","status":"queued"}""".toByteArray())
            }
        }
        val unauthorized = obj(
            svc.openDesignSubmitJson("""{"model":"gpt-image-2.6-flare","prompt":"x","confirm":true}"""),
        )
        assertEquals(false, unauthorized.getBoolean("ok"))
        assertEquals("E_AUTH", unauthorized.getString("code"))
        assertEquals(0, transport.requests.count { it.method == "POST" })
    }

    @Test
    fun catalogDefaultModelOverrideFollowsSettings() {
        val transport = FakeTransport()
        val svc = service(transport)
        assertEquals("gpt-image-2.6-flare", obj(svc.openDesignCatalogJson(false)).getString("defaultModel"))
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"model":"seedream-5.5"}}""")).getBoolean("ok"))
        assertEquals("seedream-5.5", obj(svc.openDesignCatalogJson(false)).getString("defaultModel"))
        val publicCatalog = liveCatalogJson("gpt-image-2.6-flare", "seedream-5.5")
        transport.handler = { req ->
            if (req.method == "GET" && req.url == OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL) {
                OpenDesignHttpResponse(200, publicCatalog.toByteArray())
            } else {
                OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val live = obj(svc.openDesignCatalogJson(true))
        assertEquals("public", live.getString("source"))
        assertEquals("seedream-5.5", live.getString("defaultModel"))

        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"model":"not-in-catalog"}}""")).getBoolean("ok"))
        assertEquals("gpt-image-2.6-flare", obj(svc.openDesignCatalogJson(false)).getString("defaultModel"))
        transport.handler = { req ->
            if (req.method == "GET" && req.url == OpenDesignUrls.DEFAULT_PUBLIC_CATALOG_URL) {
                OpenDesignHttpResponse(200, liveCatalogJson("seedream-5.5").toByteArray())
            } else {
                OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        assertEquals("seedream-5.5", obj(svc.openDesignCatalogJson(true)).getString("defaultModel"))
    }

    @Test
    fun omittedModelAndKindUseSettingsDefaultsInDryRunAndSubmit() {
        val transport = FakeTransport()
        val root = tempRoot("defaults")
        val svc = service(transport, root)
        val defaultDry = obj(
            svc.openDesignDryRunJson("""{"prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"}}"""),
        )
        assertEquals(true, defaultDry.getBoolean("ok"))
        assertEquals("gpt-image-2.6-flare", defaultDry.getString("model"))
        assertEquals("image", defaultDry.getString("kind"))

        val key = "sk-canary-default-model-123456"
        assertTrue(
            obj(svc.saveSettingsJson("""{"openDesign":{"model":"magi-2","apiKey":"$key"}}""")).getBoolean("ok"),
        )
        assertTrue(obj(svc.openDesignSaveBudgetJson("""{"budget_usd":1.0}""")).getBoolean("ok"))
        val videoDry = obj(
            svc.openDesignDryRunJson("""{"prompt":"clip","ratio":"16:9","duration":5,"resolution":"1080p"}"""),
        )
        assertEquals(true, videoDry.getBoolean("ok"))
        assertEquals("magi-2", videoDry.getString("model"))
        assertEquals("video", videoDry.getString("kind"))

        transport.handler = { req ->
            when {
                req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY) ->
                    OpenDesignHttpResponse(200, liveVideoCatalogJson("magi-2").toByteArray())
                req.method == "POST" && req.url.endsWith("/videos/tasks") ->
                    OpenDesignHttpResponse(202, """{"task_id":"task-default-video","status":"queued"}""".toByteArray())
                else -> OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val submitted = obj(
            svc.openDesignSubmitJson(
                """{"prompt":"clip","ratio":"16:9","duration":5,"resolution":"1080p","confirm":true}""",
            ),
        )
        assertEquals(true, submitted.getBoolean("ok"))
        assertEquals("video", submitted.getString("kind"))
        assertEquals("task-default-video", submitted.getString("task_id"))
        val posts = transport.requests.filter { it.method == "POST" }
        assertEquals(1, posts.size)
        assertTrue(posts[0].url.endsWith("/videos/tasks"))
        assertTrue(String(posts[0].body!!, Charsets.UTF_8).contains("\"model\":\"magi-2\""))
    }

    @Test
    fun stageReferenceValidatesMagicMimeNameSizeAndUniqueness() {
        val transport = FakeTransport()
        val root = tempRoot("stage")
        val svc = service(transport, root)
        val png = pngBytes()
        val pngText = b64(png)
        val stagedText = svc.openDesignStageReferenceJson(pngText, "source.png", "image/png")
        val staged = obj(stagedText)
        assertEquals(true, staged.getBoolean("ok"))
        val id = staged.getString("id")
        assertTrue(Regex("^ref_[0-9a-f]{32}$").matches(id))
        val path = File(staged.getString("path"))
        assertTrue(path.isFile)
        assertEquals(File(root, "staged-references").absolutePath, path.parentFile.absolutePath)
        assertTrue(path.name.endsWith(".png"))
        assertEquals(png.size.toLong(), staged.getLong("bytes"))
        assertEquals("image/png", staged.getString("mime"))
        assertEquals(sha256(png), staged.getString("sha256"))
        assertTrue(path.readBytes().contentEquals(png))
        assertFalse(stagedText.contains(pngText))
        assertFalse(stagedText.contains("source.png"))

        val jpeg = obj(svc.openDesignStageReferenceJson(b64(jpegBytes()), "photo.jpeg", "image/jpeg"))
        assertEquals(true, jpeg.getBoolean("ok"))
        assertEquals("image/jpeg", jpeg.getString("mime"))
        assertTrue(File(jpeg.getString("path")).name.endsWith(".jpg"))
        val webp = obj(svc.openDesignStageReferenceJson(b64(webpBytes()), null, "image/webp"))
        assertEquals(true, webp.getBoolean("ok"))
        assertEquals("image/webp", webp.getString("mime"))
        assertTrue(File(webp.getString("path")).name.endsWith(".webp"))
        val second = obj(svc.openDesignStageReferenceJson(pngText, "source.png", "image/png"))
        assertEquals(true, second.getBoolean("ok"))
        assertFalse(id == second.getString("id"))
        assertTrue(File(second.getString("path")).isFile)

        for ((body, name, mime, expected) in listOf(
            StageCase(null, "x.png", "image/png", "E_ARGUMENT"),
            StageCase("", "x.png", "image/png", "E_ARGUMENT"),
            StageCase("not base64!!!", "x.png", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "x.png", "image/gif", "E_UNSUPPORTED"),
            StageCase(pngText, "x.jpg", "image/jpeg", "E_UNSUPPORTED"),
            StageCase(pngText, "  ", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "../evil.png", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "..\\evil.png", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "dir/evil.png", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "..", "image/png", "E_ARGUMENT"),
            StageCase(pngText, ".", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "a..b.png", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "photo.jpg", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "bad\u0001.png", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "a".repeat(200) + ".png", "image/png", "E_ARGUMENT"),
            StageCase(pngText, "x.gif", "image/png", "E_ARGUMENT"),
        )) {
            val failure = obj(svc.openDesignStageReferenceJson(body, name, mime))
            assertEquals(false, failure.getBoolean("ok"))
            assertEquals(expected, failure.getString("code"))
            assertTrue(failure.getString("message").isNotEmpty())
        }

        val oversize = ByteArray(15 * 1024 * 1024 + 1)
        png.copyInto(oversize)
        val tooLarge = obj(svc.openDesignStageReferenceJson(b64(oversize), "big.png", "image/png"))
        assertEquals(false, tooLarge.getBoolean("ok"))
        assertEquals("E_TOO_LARGE", tooLarge.getString("code"))
        assertTrue(transport.requests.isEmpty())
    }

    private data class StageCase(val base64: String?, val name: String?, val mime: String?, val expected: String)

    @Test
    fun mediaMetaReturnsOnlyWhitelistedFields() {
        val transport = FakeTransport()
        val root = tempRoot("meta")
        val svc = service(transport, root)
        val key = "sk-canary-media-meta-123456"
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"}}""")).getBoolean("ok"))
        transport.handler = { req ->
            when {
                req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY) ->
                    OpenDesignHttpResponse(200, liveCatalogJson("gpt-image-2.6-flare").toByteArray())
                req.method == "POST" && req.url.endsWith("/images/generations") ->
                    OpenDesignHttpResponse(202, """{"task_id":"task-meta-1","status":"queued"}""".toByteArray())
                req.url.endsWith("/images/tasks/task-meta-1") ->
                    OpenDesignHttpResponse(
                        200,
                        """{"task_id":"task-meta-1","status":"succeeded","assets":[{"url":"https://storage.example/signed/a.png?signature=secret"}]}""".toByteArray(),
                    )
                else -> OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val png = pngBytes(20, 10)
        transport.downloadHandler = { _, dest, _ ->
            dest.parentFile.mkdirs()
            dest.writeBytes(png)
            OpenDesignDownloadResult("image/png", png.size.toLong(), sha256(png), 20, 10)
        }
        assertEquals(
            true,
            obj(
                svc.openDesignSubmitJson(
                    """{"model":"gpt-image-2.6-flare","prompt":"SECRET PROMPT MARKER","output":{"aspect_ratio":"1:1","resolution":"1K"},"quality":"low","output_format":"png","confirm":true}""",
                ),
            ).getBoolean("ok"),
        )
        val status = obj(svc.openDesignTaskStatusJson("task-meta-1"))
        val id = status.getJSONArray("assets").getJSONObject(0).getString("id")
        val metaText = svc.openDesignMediaMetaJson(id)
        val meta = obj(metaText)
        assertEquals(true, meta.getBoolean("ok"))
        val media = meta.getJSONObject("media")
        val allowedMedia = setOf(
            "id", "kind", "created_at", "model", "mime", "bytes", "sha256", "width", "height",
            "duration_seconds", "url",
        )
        for (keyName in media.keys()) assertTrue(keyName in allowedMedia)
        assertEquals(id, media.getString("id"))
        assertFalse(media.has("prompt"))
        val sidecar = meta.getJSONObject("sidecar")
        val allowedSidecar = setOf(
            "schema_version", "kind", "role", "platform", "provider", "source", "model",
            "provider_task_id", "output", "synthetic", "started_at", "finished_at", "evidence", "opdomp",
        )
        for (keyName in sidecar.keys()) assertTrue(keyName in allowedSidecar)
        assertFalse(sidecar.has("request"))
        assertFalse(sidecar.has("prompt"))
        assertFalse(sidecar.has("parameters"))
        assertEquals("amr", sidecar.getString("provider"))
        assertEquals("empirically_tested", sidecar.getString("evidence"))
        assertEquals("amr", sidecar.getString("source"))
        val output = sidecar.getJSONObject("output")
        val allowedOutput = setOf("name", "sha256", "bytes", "width", "height", "duration_seconds", "postprocess")
        for (keyName in output.keys()) assertTrue(keyName in allowedOutput)
        assertFalse(metaText.contains("SECRET PROMPT MARKER"))
        assertFalse(metaText.contains(key))
        assertFalse(metaText.contains("signature="))
        assertFalse(metaText.contains("\"request\""))
        assertFalse(metaText.contains("\"parameters\""))

        val list = obj(svc.openDesignMediaListJson())
        assertEquals("SECRET PROMPT MARKER", list.getJSONArray("media").getJSONObject(0).getString("prompt"))
    }

    @Test
    fun sidecarProvenanceIsLoopbackForLoopbackBaseUrl() {
        val transport = FakeTransport()
        val root = tempRoot("loopback-provenance")
        val svc = service(transport, root)
        val key = "sk-canary-loopback-123456"
        assertTrue(
            obj(
                svc.saveSettingsJson(
                    """{"openDesign":{"baseUrl":"http://127.0.0.1:9000/api/v1/media","apiKey":"$key"}}""",
                ),
            ).getBoolean("ok"),
        )
        transport.handler = { req ->
            when {
                req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY) ->
                    OpenDesignHttpResponse(200, liveCatalogJson("gpt-image-2.6-flare").toByteArray())
                req.method == "POST" && req.url.endsWith("/images/generations") ->
                    OpenDesignHttpResponse(202, """{"task_id":"task-loop-1","status":"queued"}""".toByteArray())
                req.url.endsWith("/images/tasks/task-loop-1") ->
                    OpenDesignHttpResponse(
                        200,
                        """{"task_id":"task-loop-1","status":"succeeded","assets":[{"url":"http://127.0.0.1:9000/signed/a.png"}]}""".toByteArray(),
                    )
                else -> OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val png = pngBytes()
        transport.downloadHandler = { _, dest, _ ->
            dest.parentFile.mkdirs()
            dest.writeBytes(png)
            OpenDesignDownloadResult("image/png", png.size.toLong(), sha256(png), 16, 12)
        }
        assertEquals(
            true,
            obj(
                svc.openDesignSubmitJson(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"confirm":true}""",
                ),
            ).getBoolean("ok"),
        )
        val status = obj(svc.openDesignTaskStatusJson("task-loop-1"))
        val asset = status.getJSONArray("assets").getJSONObject(0)
        val sidecar = asset.getJSONObject("sidecar")
        assertEquals("loopback", sidecar.getString("provider"))
        assertEquals("loopback_mock", sidecar.getString("evidence"))
        assertEquals("loopback", sidecar.getString("source"))
        val id = asset.getString("id")
        val stored = GeneratedImageStore(File(root, "generated")).find(id)!!
        assertEquals("loopback", stored.sidecar["provider"])
        assertEquals("loopback_mock", stored.sidecar["evidence"])
        assertEquals("loopback", stored.sidecar["source"])
        val metaSidecar = obj(svc.openDesignMediaMetaJson(id)).getJSONObject("sidecar")
        assertEquals("loopback", metaSidecar.getString("provider"))
        assertEquals("loopback_mock", metaSidecar.getString("evidence"))
        assertEquals("loopback", metaSidecar.getString("source"))
    }

    @Test
    fun probeServicesIncludesMotionEntryAndAvailableFlag() {
        val transport = FakeTransport()
        val svc = service(
            transport,
            network = false,
            motionProbe = {
                Json.obj(
                    "configured" to true,
                    "ok" to true,
                    "status" to "ready",
                    "latency_ms" to 7L,
                    "available" to true,
                )
            },
        )
        val services = obj(svc.probeServicesJson()).getJSONObject("services")
        val motion = services.getJSONObject("motion")
        assertEquals(true, motion.getBoolean("configured"))
        assertEquals(true, motion.getBoolean("ok"))
        assertEquals(true, motion.getBoolean("available"))
        assertEquals("ready", motion.getString("status"))
        assertEquals(7L, motion.getLong("latency_ms"))
        assertTrue(transport.requests.isEmpty())
    }

    @Test
    fun safeMessageScrubsApiKeyAndHostRelayToken() {
        val transport = FakeTransport()
        val svc = service(transport)
        val key = "sk-canary-msg-secret-123456"
        val token = "relay-canary-msg-token-123456"
        assertTrue(
            obj(
                svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"},"hostRelay":{"token":"$token"}}"""),
            ).getBoolean("ok"),
        )
        transport.handler = { req ->
            when {
                req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY) ->
                    OpenDesignHttpResponse(200, liveCatalogJson("gpt-image-2.6-flare").toByteArray())
                req.method == "POST" ->
                    throw OpenDesignException(OpenDesignCodes.API_ERROR, "upstream echoed $key and $token")
                else -> OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val text = svc.openDesignSubmitJson(
            """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"confirm":true}""",
        )
        assertFalse(text.contains(key))
        assertFalse(text.contains(token))
        val failure = obj(text)
        assertEquals(false, failure.getBoolean("ok"))
        assertEquals("E_NETWORK", failure.getString("code"))
        assertEquals("request failed", failure.getString("message"))
    }

    @Test
    fun submitFailsClosedWhenEntitledCatalogUnavailable() {
        val transport = FakeTransport()
        val svc = service(transport)
        val key = "sk-canary-fail-closed-123456"
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"}}""")).getBoolean("ok"))
        transport.handler = { req ->
            if (req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY)) {
                OpenDesignHttpResponse(503, "{}".toByteArray())
            } else {
                OpenDesignHttpResponse(202, """{"task_id":"task-never","status":"queued"}""".toByteArray())
            }
        }
        val result = obj(svc.openDesignSubmitJson("""{"model":"gpt-image-2.6-flare","prompt":"x","confirm":true}"""))
        assertEquals(false, result.getBoolean("ok"))
        assertEquals("E_NETWORK", result.getString("code"))
        assertEquals(1, transport.requests.count { it.method == "GET" && it.url.endsWith(OpenDesignWire.MODELS_QUERY) })
        assertEquals(0, transport.requests.count { it.method == "POST" })
    }

    @Test
    fun mediaMetaDropsNestedPromptBearingSidecarFields() {
        val root = tempRoot("meta-nested")
        val svc = service(FakeTransport(), root)
        val generatedRoot = File(root, "generated")
        val dir = File(generatedRoot, "img-nested").apply { mkdirs() }
        val png = pngBytes()
        val file = File(dir, "image.png").apply { writeBytes(png) }
        val record = Json.obj(
            "schema_version" to 1,
            "kind" to "image",
            "role" to "cover",
            "platform" to null,
            "provider" to "amr",
            "model" to "gpt-image-2.6-flare",
            "request" to Json.obj("prompt" to "SECRET PROMPT"),
            "provider_task_id" to "task-1",
            "output" to Json.obj(
                "name" to "image.png",
                "sha256" to sha256(png),
                "bytes" to png.size.toLong(),
                "width" to 16,
                "height" to 12,
                "duration_seconds" to null,
                "postprocess" to listOf(Json.obj("request" to Json.obj("prompt" to "nested prompt"))),
            ),
            "synthetic" to true,
            "started_at" to "2026-12-16T00:00:00Z",
            "finished_at" to "2026-12-16T00:00:01Z",
            "evidence" to "empirically_tested",
            "opdomp" to Json.obj(
                "tool" to "rosebuttonapk",
                "transport" to "native",
                "prompt" to "hidden prompt",
            ),
        )
        GeneratedImageStore(generatedRoot).writeSidecar(file, record)
        val metaText = svc.openDesignMediaMetaJson("img-nested")
        assertFalse(metaText.contains("SECRET PROMPT"))
        assertFalse(metaText.contains("hidden prompt"))
        assertFalse(metaText.contains("nested prompt"))
        val meta = obj(metaText)
        assertEquals(true, meta.getBoolean("ok"))
        val sidecar = meta.getJSONObject("sidecar")
        assertFalse(sidecar.has("request"))
        assertFalse(sidecar.getJSONObject("output").has("postprocess"))
        assertFalse(sidecar.getJSONObject("opdomp").has("prompt"))
        assertEquals("rosebuttonapk", sidecar.getJSONObject("opdomp").getString("tool"))
    }
}
