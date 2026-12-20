package dev.rosebutton.apk.bridge

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.InetSocketAddress
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

class AmrMediaServiceTest {
    private val cleanupDirs = ArrayList<File>()

    @After
    fun cleanup() {
        cleanupDirs.forEach { runCatching { it.deleteRecursively() } }
    }

    private fun tempRoot(prefix: String): File {
        val dir = File("build/amr-media-service-test", "$prefix-${UUID.randomUUID()}")
        dir.mkdirs()
        cleanupDirs.add(dir)
        return dir
    }

    private class FakeExportOps : ImageExportOps {
        var lastAction: String? = null
        var lastMime: String? = null
        override fun save(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
            lastAction = "save"
            lastMime = mime
            return linkedMapOf("ok" to true, "uri" to "content://media/external/downloads/1", "sidecar_uri" to "content://media/external/downloads/2")
        }

        override fun share(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
            lastAction = "share"
            lastMime = mime
            return linkedMapOf("ok" to true, "shared" to true)
        }
    }

    private class FakeTransport : OpenDesignTransport {
        val requests = CopyOnWriteArrayList<OpenDesignHttpRequest>()
        var handler: (OpenDesignHttpRequest) -> OpenDesignHttpResponse = {
            OpenDesignHttpResponse(200, "{}".toByteArray())
        }

        override fun execute(request: OpenDesignHttpRequest): OpenDesignHttpResponse {
            requests.add(request)
            return handler(request)
        }

        override fun download(request: OpenDesignHttpRequest, dest: File, maxBytes: Long): OpenDesignDownloadResult {
            error("download not expected")
        }
    }

    private class MockServer(handler: (HttpExchange, Recorded) -> Unit) : AutoCloseable {
        data class Recorded(
            val method: String,
            val path: String,
            val query: String?,
            val headers: Map<String, String>,
            val body: ByteArray,
        ) {
            fun header(name: String): String? = headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
            fun bodyText(): String = String(body, Charsets.UTF_8)
        }

        val requests = CopyOnWriteArrayList<Recorded>()
        private val executor = Executors.newCachedThreadPool()
        private val server: HttpServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        var origin: String = ""

        init {
            server.executor = executor
            server.createContext("/") { exchange ->
                try {
                    val headers = LinkedHashMap<String, String>()
                    for ((k, v) in exchange.requestHeaders) headers[k] = v.joinToString(",")
                    val recorded = Recorded(
                        method = exchange.requestMethod,
                        path = exchange.requestURI.path,
                        query = exchange.requestURI.rawQuery,
                        headers = headers,
                        body = exchange.requestBody.readBytes(),
                    )
                    requests.add(recorded)
                    handler(exchange, recorded)
                } catch (_: Throwable) {
                    runCatching { exchange.sendResponseHeaders(500, -1) }
                } finally {
                    runCatching { exchange.close() }
                }
            }
            server.start()
            origin = "http://127.0.0.1:${server.address.port}"
        }

        val baseUrl: String get() = "$origin/api/v1/media"

        override fun close() {
            server.stop(0)
            executor.shutdownNow()
        }
    }

    private fun withServer(handler: (HttpExchange, MockServer.Recorded) -> Unit, block: (MockServer) -> Unit) {
        MockServer(handler).use { block(it) }
    }

    private fun HttpExchange.respondJson(status: Int, body: String, headers: Map<String, String> = emptyMap()) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        responseHeaders["Content-Type"] = listOf("application/json")
        for ((k, v) in headers) responseHeaders[k] = listOf(v)
        sendResponseHeaders(status, bytes.size.toLong())
        responseBody.use { it.write(bytes) }
    }

    private fun HttpExchange.respondBytes(status: Int, bytes: ByteArray, contentType: String, headers: Map<String, String> = emptyMap()) {
        responseHeaders["Content-Type"] = listOf(contentType)
        for ((k, v) in headers) responseHeaders[k] = listOf(v)
        sendResponseHeaders(status, bytes.size.toLong())
        responseBody.use { it.write(bytes) }
    }

    private fun service(
        root: File,
        factory: (String, String?) -> OpenDesignTransport,
        network: Boolean = true,
        exportOps: ImageExportOps? = null,
    ): OpenDesignService = OpenDesignService(
        settingsStore = SettingsStore(InMemorySettingsBackend()),
        bundledCatalogLoader = { AmrMediaFixtures.allKindsBundledJson },
        generatedRoot = File(root, "generated"),
        taskDir = File(root, "opendesign-tasks"),
        transportFactory = factory,
        networkEnabled = network,
        exportOps = exportOps,
        loopbackProbe = { Json.obj("configured" to true, "ok" to true, "status" to 200, "latency_ms" to 0L) },
        nowIso = { "2026-12-19T00:00:00Z" },
        pollSleeper = {},
    )

    private fun obj(text: String): JSONObject = JSONObject(text)

    private val key = "sk-canary-amr-service-123456"

    @Test
    fun videoSubmitPollContentStoresSidecarLedgerAndMediaWrappers() {
        val root = tempRoot("video")
        val exportOps = FakeExportOps()
        val mp4 = AmrMediaFixtures.mp4Bytes(1920, 1080, 5)
        withServer({ exchange, req ->
            when {
                req.method == "GET" && req.path == "/api/v1/media/models" ->
                    exchange.respondJson(200, AmrMediaFixtures.allKindsBundledJson)
                req.method == "POST" && req.path == "/api/v1/media/videos/tasks" ->
                    exchange.respondJson(202, """{"task_id":"vid-task","status":"queued"}""")
                req.method == "GET" && req.path == "/api/v1/media/videos/tasks/vid-task" ->
                    exchange.respondJson(200, """{"task_id":"vid-task","status":"succeeded"}""")
                req.method == "GET" && req.path == "/api/v1/media/videos/tasks/vid-task/content" ->
                    exchange.respondJson(
                        302,
                        "",
                        mapOf("Location" to "http://127.0.0.1:${exchange.localAddress.port}/signed/v.mp4?signature=abc"),
                    )
                req.method == "GET" && req.path == "/signed/v.mp4" ->
                    exchange.respondBytes(200, mp4, "video/mp4")
                else -> exchange.respondJson(404, "{}")
            }
        }) { server ->
            val svc = service(root, { base, apiKey -> HttpUrlConnectionTransport(base, apiKey) }, exportOps = exportOps)
            assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"baseUrl":"${server.baseUrl}","apiKey":"$key"}}""")).getBoolean("ok"))
            val savedBudget = obj(svc.openDesignSaveBudgetJson("""{"budget_usd":1.0}"""))
            assertEquals(true, savedBudget.getBoolean("ok"))
            assertEquals(1.0, savedBudget.getDouble("budget_usd"), 0.0)
            assertEquals(0.0, savedBudget.getDouble("spent_usd"), 0.0)

            val request = """{"kind":"video","model":"vid-1","prompt":"clip","ratio":"16:9","duration":5,"resolution":"1080p","role":"clip","platform":"youtube","confirm":true}"""
            val dry = obj(svc.openDesignDryRunJson(request))
            assertEquals(true, dry.getBoolean("ok"))
            assertEquals("video", dry.getString("kind"))
            assertEquals("vid-1", dry.getString("model"))
            assertEquals(0.4, dry.getDouble("estimated_usd"), 1e-9)
            assertEquals(0, dry.getJSONArray("uploads").length())

            val submitted = obj(svc.openDesignSubmitJson(request))
            assertEquals(true, submitted.getBoolean("ok"))
            assertEquals("vid-task", submitted.getString("task_id"))
            assertEquals("video", submitted.getString("kind"))
            val post = server.requests.first { it.method == "POST" && it.path == "/api/v1/media/videos/tasks" }
            assertEquals("Bearer $key", post.header("Authorization"))
            val postKey = post.header("Idempotency-Key")
            assertNotNull(postKey)
            val postBody = OpenDesignJson.parseObject(post.bodyText())
            assertEquals("16:9", postBody["ratio"])
            assertEquals(5L, postBody["duration"])
            assertEquals("1080p", postBody["resolution"])

            val ledgerFile = File(root, "opendesign-tasks/budget-ledger.json")
            assertTrue(ledgerFile.isFile)
            val ledgerRoot = OpenDesignJson.parseObject(ledgerFile.readText())
            @Suppress("UNCHECKED_CAST")
            val ledger = ledgerRoot["ledger"] as List<Map<String, Any?>>
            assertEquals(1, ledger.size)
            assertEquals("submitted", ledger[0]["status"])
            assertEquals("vid-task", ledger[0]["task_id"])
            assertEquals(postKey, ledger[0]["idempotency_key"])
            assertEquals("video", ledger[0]["kind"])
            assertEquals("vid-1", ledger[0]["model"])
            assertEquals(0.4, ledger[0]["estimated_usd"] as Double, 1e-9)

            val status = obj(svc.openDesignTaskStatusJson("vid-task"))
            assertEquals(true, status.getBoolean("ok"))
            assertEquals("succeeded", status.getString("status"))
            assertEquals("video", status.getString("kind"))
            val assets = status.getJSONArray("assets")
            assertEquals(1, assets.length())
            val asset = assets.getJSONObject(0)
            val id = asset.getString("id")
            assertEquals("video", asset.getString("kind"))
            assertEquals("video/mp4", asset.getString("mime"))
            assertEquals(1920, asset.getInt("width"))
            assertEquals(1080, asset.getInt("height"))
            assertEquals(5.0, asset.getDouble("duration_seconds"), 0.01)
            assertTrue(File(root, "generated/$id/video.mp4").isFile)
            val sidecarFile = File(root, "generated/$id/video.mp4.generation.json")
            assertTrue(sidecarFile.isFile)
            val sidecar = OpenDesignJson.parseObject(sidecarFile.readText())
            assertEquals("video", sidecar["kind"])
            assertEquals("clip", sidecar["role"])
            assertEquals("youtube", sidecar["platform"])
            assertEquals(true, sidecar["synthetic"])
            assertEquals("vid-task", sidecar["provider_task_id"])
            assertEquals("loopback", sidecar["provider"])
            assertEquals("loopback_mock", sidecar["evidence"])
            assertEquals("loopback", sidecar["source"])
            @Suppress("UNCHECKED_CAST")
            val sidecarRequest = sidecar["request"] as Map<String, Any?>
            assertEquals(5.0, sidecarRequest["duration_seconds"] as Double, 0.0)
            @Suppress("UNCHECKED_CAST")
            val sidecarOutput = sidecar["output"] as Map<String, Any?>
            assertEquals(5.0, sidecarOutput["duration_seconds"] as Double, 0.01)
            assertEquals(1920L, sidecarOutput["width"])
            assertEquals(1080L, sidecarOutput["height"])
            assertEquals(emptyList<String>(), sidecarOutput["postprocess"])
            val sidecarText = sidecarFile.readText()
            assertFalse(sidecarText.contains("signature="))
            assertFalse(sidecarText.contains(key))

            val mediaList = obj(svc.openDesignMediaListJson())
            assertEquals(1, mediaList.getJSONArray("media").length())
            assertEquals("video", mediaList.getJSONArray("media").getJSONObject(0).getString("kind"))
            val mediaMeta = obj(svc.openDesignMediaMetaJson(id))
            assertEquals(true, mediaMeta.getBoolean("ok"))
            assertEquals(id, mediaMeta.getJSONObject("media").getString("id"))
            assertEquals("video", mediaMeta.getJSONObject("sidecar").getString("kind"))
            assertEquals("loopback", mediaMeta.getJSONObject("sidecar").getString("provider"))
            assertEquals("loopback_mock", mediaMeta.getJSONObject("sidecar").getString("evidence"))
            assertEquals("loopback", mediaMeta.getJSONObject("sidecar").getString("source"))
            assertFalse(mediaMeta.getJSONObject("sidecar").has("request"))
            assertFalse(mediaMeta.getJSONObject("media").has("prompt"))
            val imageList = obj(svc.openDesignImageListJson())
            assertEquals(0, imageList.getJSONArray("images").length())
            assertEquals("E_NOT_FOUND", obj(svc.openDesignImageMetaJson(id)).getString("code"))
            val exported = obj(svc.openDesignExportMediaJson(id, "save"))
            assertEquals(true, exported.getBoolean("ok"))
            assertEquals("save", exportOps.lastAction)
            assertEquals("video/mp4", exportOps.lastMime)
            assertEquals("E_NOT_FOUND", obj(svc.openDesignExportImageJson(id, "save")).getString("code"))

            // Re-poll returns cached assets without downloading content again.
            val again = obj(svc.openDesignTaskStatusJson("vid-task"))
            assertEquals(id, again.getJSONArray("assets").getJSONObject(0).getString("id"))
            assertEquals(1, server.requests.count { it.path == "/api/v1/media/videos/tasks/vid-task/content" })
            val budgetState = obj(svc.openDesignBudgetJson())
            assertEquals(1.0, budgetState.getDouble("budget_usd"), 0.0)
            assertEquals(0.4, budgetState.getDouble("spent_usd"), 1e-9)
            assertEquals(1, budgetState.getJSONArray("ledger").length())
        }
    }

    @Test
    fun budgetRefusalPreSubmitLedgerAndOutcomeUnknownStopGate() {
        val root = tempRoot("budget")
        val transport = FakeTransport()
        val svc = service(root, { _, _ -> transport })
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"}}""")).getBoolean("ok"))
        val request = """{"kind":"video","model":"vid-1","prompt":"clip","ratio":"16:9","duration":5,"resolution":"1080p","confirm":true}"""

        val noBudget = obj(svc.openDesignSubmitJson(request))
        assertEquals(false, noBudget.getBoolean("ok"))
        assertEquals("budget_required", noBudget.getString("code"))
        assertTrue(transport.requests.isEmpty())

        assertTrue(obj(svc.openDesignSaveBudgetJson("""{"budget_usd":0.3}""")).getBoolean("ok"))
        val exceeded = obj(svc.openDesignSubmitJson(request))
        assertEquals(false, exceeded.getBoolean("ok"))
        assertEquals("budget_exceeded", exceeded.getString("code"))
        assertTrue(transport.requests.isEmpty())

        val settingsBudget = obj(svc.saveSettingsJson("""{"openDesign":{"budgetUsd":0.5}}"""))
        assertEquals(true, settingsBudget.getBoolean("ok"))
        assertEquals(0.5, settingsBudget.getJSONObject("openDesign").getDouble("budgetUsd"), 0.0)
        assertEquals(0.5, obj(svc.settingsJson()).getJSONObject("openDesign").getDouble("budgetUsd"), 0.0)
        var preSubmitKey: String? = null
        var preSubmitStatus: String? = null
        transport.handler = { req ->
            if (req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY)) {
                OpenDesignHttpResponse(200, AmrMediaFixtures.allKindsBundledJson.toByteArray())
            } else {
                val ledger = OpenDesignJson.parseObject(File(root, "opendesign-tasks/budget-ledger.json").readText())
                @Suppress("UNCHECKED_CAST")
                val entries = ledger["ledger"] as List<Map<String, Any?>>
                preSubmitKey = entries.last()["idempotency_key"] as String?
                preSubmitStatus = entries.last()["status"] as String?
                assertEquals(req.idempotencyKey, preSubmitKey)
                throw OpenDesignException(OpenDesignCodes.TIMEOUT, "timeout")
            }
        }
        val unknown = obj(svc.openDesignSubmitJson(request))
        assertEquals(false, unknown.getBoolean("ok"))
        assertEquals("E_OUTCOME_UNKNOWN", unknown.getString("code"))
        assertEquals(2, transport.requests.size)
        assertEquals(1, transport.requests.count { it.method == "POST" })
        assertEquals(1, transport.requests.count { it.method == "GET" && it.url.endsWith(OpenDesignWire.MODELS_QUERY) })
        assertEquals("submitting", preSubmitStatus)
        assertNotNull(preSubmitKey)
        val ledgerAfter = OpenDesignJson.parseObject(File(root, "opendesign-tasks/budget-ledger.json").readText())
        @Suppress("UNCHECKED_CAST")
        val entriesAfter = ledgerAfter["ledger"] as List<Map<String, Any?>>
        assertEquals("outcome_unknown", entriesAfter.last()["status"])
        assertEquals(preSubmitKey, entriesAfter.last()["idempotency_key"])

        // outcome_unknown is a stop gate: no new POST is sent.
        transport.requests.clear()
        val blocked = obj(svc.openDesignSubmitJson(request))
        assertEquals(false, blocked.getBoolean("ok"))
        assertEquals("E_OUTCOME_UNKNOWN", blocked.getString("code"))
        assertTrue(transport.requests.isEmpty())
    }

    @Test
    fun failedSubmitMarksLedgerFailedAndDoesNotBlockNextSubmit() {
        val root = tempRoot("failed-ledger")
        val transport = FakeTransport()
        val svc = service(root, { _, _ -> transport })
        assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"apiKey":"$key"}}""")).getBoolean("ok"))
        assertTrue(obj(svc.openDesignSaveBudgetJson("""{"budget_usd":1.0}""")).getBoolean("ok"))
        val request = """{"kind":"video","model":"vid-1","prompt":"clip","ratio":"16:9","duration":5,"resolution":"1080p","confirm":true}"""
        transport.handler = { req ->
            if (req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY)) {
                OpenDesignHttpResponse(200, AmrMediaFixtures.allKindsBundledJson.toByteArray())
            } else {
                OpenDesignHttpResponse(503, """{"error":{"code":"api_error"}}""".toByteArray())
            }
        }
        val failed = obj(svc.openDesignSubmitJson(request))
        assertEquals(false, failed.getBoolean("ok"))
        assertEquals("E_NETWORK", failed.getString("code"))
        var ledger = OpenDesignJson.parseObject(File(root, "opendesign-tasks/budget-ledger.json").readText())
        @Suppress("UNCHECKED_CAST")
        var entries = ledger["ledger"] as List<Map<String, Any?>>
        assertEquals("failed", entries.last()["status"])

        transport.handler = { req ->
            if (req.method == "GET" && req.url.endsWith(OpenDesignWire.MODELS_QUERY)) {
                OpenDesignHttpResponse(200, AmrMediaFixtures.allKindsBundledJson.toByteArray())
            } else {
                OpenDesignHttpResponse(202, """{"task_id":"vid-next","status":"queued"}""".toByteArray())
            }
        }
        val ok = obj(svc.openDesignSubmitJson(request))
        assertEquals(true, ok.getBoolean("ok"))
        assertEquals("vid-next", ok.getString("task_id"))
        ledger = OpenDesignJson.parseObject(File(root, "opendesign-tasks/budget-ledger.json").readText())
        @Suppress("UNCHECKED_CAST")
        entries = ledger["ledger"] as List<Map<String, Any?>>
        assertEquals(listOf("failed", "submitted"), entries.map { it["status"] })
        assertEquals("vid-next", entries.last()["task_id"])
        // Each POST carried a fresh Idempotency-Key.
        val posts = transport.requests.filter { it.method == "POST" }
        assertEquals(2, posts.size)
        assertFalse(posts[0].idempotencyKey == posts[1].idempotencyKey)
    }

    @Test
    fun audioAndSpatialTaskFlowsDownloadAndStoreAllKinds() {
        val root = tempRoot("audio-spatial")
        val speechWav = AmrMediaFixtures.wavBytes(1.0)
        val genWav = AmrMediaFixtures.wavBytes(2.0)
        val glb = AmrMediaFixtures.glbBytes()
        withServer({ exchange, req ->
            when {
                req.method == "GET" && req.path == "/api/v1/media/models" ->
                    exchange.respondJson(200, AmrMediaFixtures.allKindsBundledJson)
                req.method == "POST" && req.path == "/api/v1/media/audio/speech" ->
                    exchange.respondJson(202, """{"task_id":"aud-task","status":"queued"}""")
                req.method == "GET" && req.path == "/api/v1/media/audio/tasks/aud-task" ->
                    exchange.respondJson(
                        200,
                        """{"task_id":"aud-task","status":"succeeded","assets":[{"url":"http://127.0.0.1:${exchange.localAddress.port}/signed/a.wav?sig=1","mime_type":"audio/wav"}]}""",
                    )
                req.method == "GET" && req.path == "/signed/a.wav" -> exchange.respondBytes(200, speechWav, "audio/wav")
                req.method == "POST" && req.path == "/api/v1/media/audio/generations" ->
                    exchange.respondJson(202, """{"task_id":"gen-task","status":"queued"}""")
                req.method == "GET" && req.path == "/api/v1/media/audio/tasks/gen-task" ->
                    exchange.respondJson(200, """{"task_id":"gen-task","status":"succeeded","assets":[{"asset_id":"ma_gen"}]}""")
                req.method == "GET" && req.path == "/api/v1/media/assets/ma_gen/content" ->
                    exchange.respondJson(302, "", mapOf("Location" to "http://127.0.0.1:${exchange.localAddress.port}/signed/gen.wav"))
                req.method == "GET" && req.path == "/signed/gen.wav" -> exchange.respondBytes(200, genWav, "audio/wav")
                req.method == "GET" && req.path == "/api/v1/media/audio/tasks/gen-task/subtitles/subtitles.srt" ->
                    exchange.respondBytes(200, "1\n00:00:00,000 --> 00:00:01,000\nhi\n".toByteArray(), "text/plain")
                req.method == "GET" && req.path == "/api/v1/media/audio/tasks/gen-task/subtitles/subtitles.jsonl" ->
                    exchange.respondJson(404, "{}")
                req.method == "POST" && req.path == "/api/v1/media/3d/tasks" ->
                    exchange.respondJson(202, """{"task_id":"threed-task","status":"queued"}""")
                req.method == "GET" && req.path == "/api/v1/media/3d/tasks/threed-task" ->
                    exchange.respondJson(
                        200,
                        """{"task_id":"threed-task","status":"succeeded","artifacts":[{"name":"model.glb","url":"https://secret.example/x?sig=1"}]}""",
                    )
                req.method == "GET" && req.path == "/api/v1/media/3d/tasks/threed-task/content" && req.query == "artifact=model.glb" ->
                    exchange.respondJson(302, "", mapOf("Location" to "http://127.0.0.1:${exchange.localAddress.port}/signed/model.glb"))
                req.method == "GET" && req.path == "/signed/model.glb" -> exchange.respondBytes(200, glb, "model/gltf-binary")
                req.method == "POST" && req.path == "/api/v1/media/worlds/tasks" ->
                    exchange.respondJson(202, """{"task_id":"world-task","status":"queued"}""")
                req.method == "GET" && req.path == "/api/v1/media/worlds/tasks/world-task" ->
                    exchange.respondJson(200, """{"task_id":"world-task","status":"succeeded","artifacts":[{"name":"scene.glb"}]}""")
                req.method == "GET" && req.path == "/api/v1/media/worlds/tasks/world-task/content" && req.query == "artifact=scene.glb" ->
                    exchange.respondBytes(200, glb, "model/gltf-binary")
                else -> exchange.respondJson(404, "{}")
            }
        }) { server ->
            val svc = service(root, { base, apiKey -> HttpUrlConnectionTransport(base, apiKey) })
            assertTrue(obj(svc.saveSettingsJson("""{"openDesign":{"baseUrl":"${server.baseUrl}","apiKey":"$key"}}""")).getBoolean("ok"))
            assertTrue(obj(svc.openDesignSaveBudgetJson("""{"budget_usd":5.0}""")).getBoolean("ok"))

            val speech = obj(
                svc.openDesignSubmitJson(
                    """{"kind":"audio_speech","model":"aud-speech","prompt":"hello","voice":"en-voice","role":"audio","platform":"tiktok","confirm":true}""",
                ),
            )
            assertEquals(true, speech.getBoolean("ok"))
            assertEquals("aud-task", speech.getString("task_id"))
            val speechStatus = obj(svc.openDesignTaskStatusJson("aud-task"))
            assertEquals("succeeded", speechStatus.getString("status"))
            val speechAsset = speechStatus.getJSONArray("assets").getJSONObject(0)
            assertEquals("audio", speechAsset.getString("kind"))
            assertEquals("audio/wav", speechAsset.getString("mime"))
            assertEquals(1.0, speechAsset.getDouble("duration_seconds"), 0.05)
            val speechSidecar = speechAsset.getJSONObject("sidecar")
            assertEquals("audio", speechSidecar.getString("kind"))
            assertEquals("audio", speechSidecar.getString("role"))
            assertEquals("tiktok", speechSidecar.getString("platform"))
            assertEquals(1.0, speechSidecar.getJSONObject("output").getDouble("duration_seconds"), 0.05)

            val gen = obj(
                svc.openDesignSubmitJson(
                    """{"kind":"audio_generations","model":"aud-gen","prompt":"ambience","outputFormat":"wav","include":["subtitles.srt","subtitles.jsonl"],"role":"audio","platform":"youtube","confirm":true}""",
                ),
            )
            assertEquals(true, gen.getBoolean("ok"))
            assertEquals("gen-task", gen.getString("task_id"))
            val genStatus = obj(svc.openDesignTaskStatusJson("gen-task"))
            assertEquals("succeeded", genStatus.getString("status"))
            val genAsset = genStatus.getJSONArray("assets").getJSONObject(0)
            assertEquals("audio", genAsset.getString("kind"))
            assertEquals("audio/wav", genAsset.getString("mime"))
            assertEquals(2.0, genAsset.getDouble("duration_seconds"), 0.05)
            assertEquals(1, genStatus.getJSONArray("subtitles").length())
            assertEquals("subtitles.srt", genStatus.getJSONArray("subtitles").getString(0))
            val assetReq = server.requests.first { it.path == "/api/v1/media/assets/ma_gen/content" }
            assertEquals("Bearer $key", assetReq.header("Authorization"))
            val signedGenReq = server.requests.first { it.path == "/signed/gen.wav" }
            assertEquals(null, signedGenReq.header("Authorization"))

            val threeD = obj(
                svc.openDesignSubmitJson(
                    """{"kind":"3d_generations","model":"model-3d","operation":"text_to_model","prompt":"cube","role":"3d","platform":"youtube","confirm":true}""",
                ),
            )
            assertEquals(true, threeD.getBoolean("ok"))
            assertEquals("threed-task", threeD.getString("task_id"))
            val threeDText = svc.openDesignTaskStatusJson("threed-task")
            assertFalse(threeDText.contains("secret.example"))
            assertFalse(threeDText.contains("sig="))
            val threeDStatus = obj(threeDText)
            assertEquals("succeeded", threeDStatus.getString("status"))
            val threeDAsset = threeDStatus.getJSONArray("assets").getJSONObject(0)
            assertEquals("asset", threeDAsset.getString("kind"))
            assertEquals("model/gltf-binary", threeDAsset.getString("mime"))
            assertEquals("asset", threeDAsset.getJSONObject("sidecar").getString("kind"))
            assertEquals("3d", threeDAsset.getJSONObject("sidecar").getString("role"))
            val threeDContent = server.requests.first { it.path == "/api/v1/media/3d/tasks/threed-task/content" }
            assertEquals("artifact=model.glb", threeDContent.query)
            assertEquals("Bearer $key", threeDContent.header("Authorization"))
            val signedThreeD = server.requests.first { it.path == "/signed/model.glb" }
            assertEquals(null, signedThreeD.header("Authorization"))

            val world = obj(
                svc.openDesignSubmitJson(
                    """{"kind":"world_generations","model":"model-world","operation":"atlasGenerate","prompt":"scene","confirm":true}""",
                ),
            )
            assertEquals(true, world.getBoolean("ok"))
            assertEquals("world-task", world.getString("task_id"))
            val worldStatus = obj(svc.openDesignTaskStatusJson("world-task"))
            assertEquals("succeeded", worldStatus.getString("status"))
            val worldAsset = worldStatus.getJSONArray("assets").getJSONObject(0)
            assertEquals("asset", worldAsset.getString("kind"))
            assertEquals("world", worldAsset.getJSONObject("sidecar").getString("role"))
            val worldContent = server.requests.first { it.path == "/api/v1/media/worlds/tasks/world-task/content" }
            assertEquals("artifact=scene.glb", worldContent.query)

            val list = obj(svc.openDesignMediaListJson())
            assertEquals(4, list.getJSONArray("media").length())
            val budget = obj(svc.openDesignBudgetJson())
            assertEquals(5.0, budget.getDouble("budget_usd"), 0.0)
            assertEquals(4, budget.getJSONArray("ledger").length())
        }
    }
}
