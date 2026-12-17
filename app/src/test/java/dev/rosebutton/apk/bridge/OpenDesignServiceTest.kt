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
        assertEquals(0.008704, dry.getDouble("estimated_usd"), 0.0)

        for (badFormat in listOf("gif", "svg")) {
            val rejected = obj(
                svc.openDesignDryRunJson(
                    """{"model":"gpt-image-2.6-flare","prompt":"x","output":{"aspect_ratio":"1:1","resolution":"1K"},"output_format":"$badFormat"}""",
                ),
            )
            assertEquals(false, rejected.getBoolean("ok"))
            assertEquals("E_ARGUMENT", rejected.getString("code"))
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
            if (req.method == "POST" && req.url.endsWith("/images/generations")) {
                OpenDesignHttpResponse(202, """{"task_id":"task-submit-1","status":"queued"}""".toByteArray())
            } else {
                OpenDesignHttpResponse(404, "{}".toByteArray())
            }
        }
        val submittedText = svc.openDesignSubmitJson(withConfirm)
        assertFalse(submittedText.contains(key))
        val submitted = obj(submittedText)
        assertEquals(true, submitted.getBoolean("ok"))
        assertEquals("task-submit-1", submitted.getString("task_id"))
        assertEquals("queued", submitted.getString("status"))
        assertEquals("2026-12-16T00:00:00Z", submitted.getString("submitted_at"))
        assertEquals(1, transport.requests.size)
        val post = transport.requests[0]
        assertEquals("POST", post.method)
        assertEquals("https://amr-link.open-design.ai/api/v1/media/images/generations", post.url)
        assertTrue(post.authenticate)
        assertTrue(post.submit)
        assertTrue(String(post.body!!, Charsets.UTF_8).contains("\"output\""))

        // Transport timeout after POST is outcome-unknown and is not replayed.
        transport.requests.clear()
        transport.handler = { throw OpenDesignException(OpenDesignCodes.TIMEOUT, "timeout") }
        val unknown = obj(svc.openDesignSubmitJson(withConfirm))
        assertEquals(false, unknown.getBoolean("ok"))
        assertEquals("E_OUTCOME_UNKNOWN", unknown.getString("code"))
        assertEquals(1, transport.requests.size)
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
        assertEquals(4, transport.requests.size)
        val openDesignReq = transport.requests.first { it.url.contains(":9000/") }
        assertEquals("GET", openDesignReq.method)
        assertTrue(openDesignReq.authenticate)
        assertEquals(500, openDesignReq.connectTimeoutMs)
        assertTrue(openDesignReq.url.endsWith("/models?expand=schema&include_audio=false"))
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
}
