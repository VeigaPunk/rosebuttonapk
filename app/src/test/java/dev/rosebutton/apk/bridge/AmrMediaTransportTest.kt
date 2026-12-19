package dev.rosebutton.apk.bridge

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.net.InetSocketAddress
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

class AmrMediaTransportTest {
    private data class Recorded(
        val method: String,
        val path: String,
        val query: String?,
        val headers: Map<String, String>,
        val body: ByteArray,
    ) {
        fun header(name: String): String? = headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
        fun bodyText(): String = String(body, Charsets.UTF_8)
    }

    private class MockServer(handler: (HttpExchange, Recorded) -> Unit) : AutoCloseable {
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

    private fun withServer(handler: (HttpExchange, Recorded) -> Unit, block: (MockServer) -> Unit) {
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

    private fun expectError(code: String, block: () -> Unit): OpenDesignException {
        try {
            block()
            fail("expected $code")
        } catch (e: OpenDesignException) {
            assertEquals(code, e.code)
            return e
        }
        error("unreachable")
    }

    private fun tempDir(prefix: String): File {
        val base = File("build/amr-media-transport-test")
        val dir = File(base, "$prefix-${UUID.randomUUID()}")
        dir.mkdirs()
        return dir
    }

    private val key = "sk-canary-amr-transport-123456"

    @Test
    fun uploadsLocalFileThreeStepsWithSignedPutNoAuth() {
        val dir = tempDir("upload")
        try {
            val png = AmrMediaFixtures.pngBytes(16, 12)
            val file = File(dir, "frame.png").apply { writeBytes(png) }
            withServer({ exchange, req ->
                when {
                    req.method == "POST" && req.path == "/api/v1/media/uploads" -> {
                        val body = OpenDesignJson.parseObject(req.bodyText())
                        assertEquals("image/png", body["mime_type"])
                        assertEquals(png.size.toLong(), body["size_bytes"])
                        exchange.respondJson(
                            201,
                            """{"asset_id":"ma_up1","upload_url":"${exchange.localAddress.port.let { "http://127.0.0.1:$it/signed/put?signature=abc" }}","upload_expires_in_seconds":300}""",
                        )
                    }
                    req.method == "PUT" && req.path == "/signed/put" -> exchange.respondJson(200, "{}")
                    req.method == "POST" && req.path == "/api/v1/media/uploads/ma_up1/commit" -> {
                        assertEquals("{}", req.bodyText())
                        exchange.respondJson(200, """{"asset_id":"ma_up1","status":"ready"}""")
                    }
                    else -> exchange.respondJson(404, "{}")
                }
            }) { server ->
                val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = key)
                val client = OpenDesignClient(transport, baseUrl = server.baseUrl, apiKey = key, sleeper = {})
                val assetId = client.uploadLocalFile(file)
                assertEquals("ma_up1", assetId)
                assertEquals(listOf("POST", "PUT", "POST"), server.requests.map { it.method })
                assertEquals(
                    listOf("/api/v1/media/uploads", "/signed/put", "/api/v1/media/uploads/ma_up1/commit"),
                    server.requests.map { it.path },
                )
                val create = server.requests[0]
                assertEquals("Bearer $key", create.header("Authorization"))
                assertNotNull(create.header("Idempotency-Key"))
                val put = server.requests[1]
                assertNull(put.header("Authorization"))
                assertNull(put.header("Cookie"))
                assertNull(put.header("Idempotency-Key"))
                assertEquals("image/png", put.header("Content-Type"))
                assertTrue(put.body.contentEquals(png))
                assertEquals("signature=abc", put.query)
                val commit = server.requests[2]
                assertEquals("Bearer $key", commit.header("Authorization"))
                assertNotNull(commit.header("Idempotency-Key"))
                assertFalse(create.header("Idempotency-Key") == commit.header("Idempotency-Key"))
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun uploadCommitRequiresReadyStatusAndMatchingAssetId() {
        val dir = tempDir("upload-bad")
        try {
            val file = File(dir, "frame.png").apply { writeBytes(AmrMediaFixtures.pngBytes()) }
            fun runWithCommit(commitJson: String) {
                withServer({ exchange, req ->
                    when {
                        req.path == "/api/v1/media/uploads" -> exchange.respondJson(
                            201,
                            """{"asset_id":"ma_up1","upload_url":"${"http://127.0.0.1:${exchange.localAddress.port}/signed/put"}","upload_expires_in_seconds":300}""",
                        )
                        req.method == "PUT" -> exchange.respondJson(200, "{}")
                        req.path.endsWith("/commit") -> exchange.respondJson(200, commitJson)
                        else -> exchange.respondJson(404, "{}")
                    }
                }) { server ->
                    val client = OpenDesignClient(
                        HttpUrlConnectionTransport(server.baseUrl, apiKey = key),
                        baseUrl = server.baseUrl,
                        apiKey = key,
                        sleeper = {},
                    )
                    expectError(OpenDesignCodes.ASSET_ERROR) { client.uploadLocalFile(file) }
                }
            }
            runWithCommit("""{"asset_id":"ma_up1","status":"pending"}""")
            runWithCommit("""{"asset_id":"ma_other","status":"ready"}""")
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun submitUploadsLocalReferencesThenPostsOnceWithFreshKey() {
        val dir = tempDir("submit-upload")
        try {
            val png = AmrMediaFixtures.pngBytes(32, 24)
            val frame = File(dir, "frame.png").apply { writeBytes(png) }
            val catalog = AmrMediaFixtures.catalog()
            val prepared = OpenDesignWire.build(
                catalog,
                OpenDesignWire.parseRequest(
                    """{"kind":"video","model":"vid-1","prompt":"clip","references":[{"file":"${frame.absolutePath}","role":"first_frame"}],"ratio":"16:9","duration":5,"resolution":"1080p"}""",
                ),
            )
            withServer({ exchange, req ->
                when {
                    req.path == "/api/v1/media/uploads" -> exchange.respondJson(
                        201,
                        """{"asset_id":"ma_up1","upload_url":"http://127.0.0.1:${exchange.localAddress.port}/signed/put"}""",
                    )
                    req.method == "PUT" && req.path == "/signed/put" -> exchange.respondJson(200, "{}")
                    req.path == "/api/v1/media/uploads/ma_up1/commit" -> exchange.respondJson(200, """{"asset_id":"ma_up1","status":"ready"}""")
                    req.method == "POST" && req.path == "/api/v1/media/videos/tasks" -> exchange.respondJson(
                        202,
                        """{"task_id":"task-v1","status":"queued"}""",
                    )
                    else -> exchange.respondJson(404, "{}")
                }
            }) { server ->
                val client = OpenDesignClient(
                    HttpUrlConnectionTransport(server.baseUrl, apiKey = key),
                    baseUrl = server.baseUrl,
                    apiKey = key,
                    sleeper = {},
                )
                val result = client.submit(prepared)
                assertEquals("task-v1", result.taskId)
                assertEquals(listOf("POST", "PUT", "POST", "POST"), server.requests.map { it.method })
                val submit = server.requests.last()
                assertEquals("/api/v1/media/videos/tasks", submit.path)
                assertEquals("Bearer $key", submit.header("Authorization"))
                assertNotNull(submit.header("Idempotency-Key"))
                val body = OpenDesignJson.parseObject(submit.bodyText())
                @Suppress("UNCHECKED_CAST")
                val images = body["images"] as List<Map<String, Any?>>
                assertEquals("ma_up1", images[0]["asset_id"])
                assertEquals("first_frame", images[0]["role"])
                assertEquals(1, server.requests.count { it.path == "/api/v1/media/videos/tasks" })
                // The prepared request body is not mutated by submission.
                @Suppress("UNCHECKED_CAST")
                val originalImages = prepared.body["images"] as List<Map<String, Any?>>
                assertEquals("\$upload:0", originalImages[0]["asset_id"])
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun pollTaskRoutesByKind() {
        withServer({ exchange, req ->
            when (req.path) {
                "/api/v1/media/images/tasks/t1" -> exchange.respondJson(200, """{"task_id":"t1","status":"running"}""")
                "/api/v1/media/videos/tasks/t1" -> exchange.respondJson(200, """{"task_id":"t1","status":"succeeded"}""")
                "/api/v1/media/audio/tasks/t1" -> exchange.respondJson(200, """{"task_id":"t1","status":"running"}""")
                "/api/v1/media/3d/tasks/t1" -> exchange.respondJson(200, """{"task_id":"t1","status":"running"}""")
                "/api/v1/media/worlds/tasks/t1" -> exchange.respondJson(200, """{"task_id":"t1","status":"running"}""")
                else -> exchange.respondJson(404, "{}")
            }
        }) { server ->
            val client = OpenDesignClient(
                HttpUrlConnectionTransport(server.baseUrl, apiKey = key),
                baseUrl = server.baseUrl,
                apiKey = key,
                sleeper = {},
            )
            assertEquals("running", client.pollTask("t1", "image").status)
            val video = client.pollTask("t1", "video")
            assertEquals("succeeded", video.status)
            assertTrue(video.assets.isEmpty())
            for (kind in listOf("audio_speech", "audio_music", "audio_sound_effects", "audio_generations")) {
                assertEquals("running", client.pollTask("t1", kind).status)
            }
            assertEquals("running", client.pollTask("t1", "3d_generations").status)
            assertEquals("running", client.pollTask("t1", "world_generations").status)
            assertEquals(
                listOf(
                    "/api/v1/media/images/tasks/t1",
                    "/api/v1/media/videos/tasks/t1",
                    "/api/v1/media/audio/tasks/t1",
                    "/api/v1/media/audio/tasks/t1",
                    "/api/v1/media/audio/tasks/t1",
                    "/api/v1/media/audio/tasks/t1",
                    "/api/v1/media/3d/tasks/t1",
                    "/api/v1/media/worlds/tasks/t1",
                ),
                server.requests.map { it.path },
            )
            assertTrue(server.requests.all { it.method == "GET" && it.header("Authorization") == "Bearer $key" })
            assertTrue(server.requests.all { it.header("Idempotency-Key") == null })
        }
    }

    @Test
    fun contentDownloadFollowsOneRedirectAndDropsAuth() {
        val dir = tempDir("content")
        try {
            val mp4 = AmrMediaFixtures.mp4Bytes(1920, 1080, 5)
            val glb = AmrMediaFixtures.glbBytes()
            withServer({ exchange, req ->
                when (req.path) {
                    "/api/v1/media/videos/tasks/tv/content" -> exchange.respondJson(
                        302,
                        "",
                        mapOf("Location" to "${exchange.localAddress.port.let { "http://127.0.0.1:$it/signed/v.mp4?signature=abc" }}"),
                    )
                    "/signed/v.mp4" -> exchange.respondBytes(200, mp4, "video/mp4")
                    "/api/v1/media/videos/tasks/t2/content" -> exchange.respondJson(
                        302,
                        "",
                        mapOf("Location" to "/signed/again"),
                    )
                    "/signed/again" -> exchange.respondJson(302, "", mapOf("Location" to "/signed/v.mp4"))
                    "/api/v1/media/3d/tasks/t3/content" -> exchange.respondBytes(200, glb, "model/gltf-binary")
                    "/api/v1/media/videos/tasks/tbad/content" -> exchange.respondJson(
                        302,
                        "",
                        mapOf("Location" to "http://example.com/x"),
                    )
                    else -> exchange.respondJson(404, "{}")
                }
            }) { server ->
                val client = OpenDesignClient(
                    HttpUrlConnectionTransport(server.baseUrl, apiKey = key),
                    baseUrl = server.baseUrl,
                    apiKey = key,
                    sleeper = {},
                )
                val dest = File(dir, "video.mp4")
                val result = client.downloadContent("video", "tv", dest)
                assertEquals("video/mp4", result.mime)
                assertEquals(mp4.size.toLong(), result.bytes)
                assertEquals(OpenDesignHashes.sha256Hex(mp4), result.sha256)
                assertEquals(1920, result.width)
                assertEquals(1080, result.height)
                assertEquals(5.0, result.durationSeconds!!, 0.01)
                assertTrue(dest.isFile)
                assertTrue(dest.readBytes().contentEquals(mp4))
                val first = server.requests.first { it.path == "/api/v1/media/videos/tasks/tv/content" }
                assertEquals("Bearer $key", first.header("Authorization"))
                val second = server.requests.first { it.path == "/signed/v.mp4" }
                assertNull(second.header("Authorization"))
                assertNull(second.header("Cookie"))
                assertNull(second.header("Idempotency-Key"))
                assertEquals("signature=abc", second.query)

                val secondRedirect = expectError(OpenDesignCodes.ASSET_ERROR) {
                    client.downloadContent("video", "t2", File(dir, "again.mp4"))
                }
                assertEquals(302, secondRedirect.status)
                assertFalse(File(dir, "again.mp4").exists())

                val artifactDest = File(dir, "model.glb")
                val artifact = client.downloadContent("3d_generations", "t3", artifactDest, artifact = "model.glb")
                assertEquals("model/gltf-binary", artifact.mime)
                val artifactReq = server.requests.last()
                assertEquals("/api/v1/media/3d/tasks/t3/content", artifactReq.path)
                assertEquals("artifact=model.glb", artifactReq.query)
                assertEquals("Bearer $key", artifactReq.header("Authorization"))

                expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                    client.downloadContent("video", "tbad", File(dir, "bad.mp4"))
                }
                expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                    client.downloadContent("3d_generations", "t3", File(dir, "bad.glb"), artifact = "../x")
                }
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun signedAssetDownloadsByKindAndAssetContentAndSubtitles() {
        val dir = tempDir("signed")
        try {
            val wav = AmrMediaFixtures.wavBytes(1.0)
            val png = AmrMediaFixtures.pngBytes(64, 32)
            val mp4 = AmrMediaFixtures.mp4Bytes(640, 360, 2)
            withServer({ exchange, req ->
                when (req.path) {
                    "/signed/audio.wav" -> exchange.respondBytes(200, wav, "audio/wav")
                    "/signed/pic.png" -> exchange.respondBytes(200, png, "image/png")
                    "/signed/video.mp4" -> exchange.respondBytes(200, mp4, "video/mp4")
                    "/api/v1/media/assets/ma_gen/content" -> exchange.respondJson(
                        302,
                        "",
                        mapOf("Location" to "/signed/audio.wav"),
                    )
                    "/api/v1/media/audio/tasks/ta/subtitles/subtitles.srt" ->
                        exchange.respondBytes(200, "1\n00:00:00,000 --> 00:00:01,000\nhi\n".toByteArray(), "text/plain")
                    "/api/v1/media/audio/tasks/ta/subtitles/subtitles.jsonl" -> exchange.respondJson(404, "{}")
                    else -> exchange.respondJson(404, "{}")
                }
            }) { server ->
                val client = OpenDesignClient(
                    HttpUrlConnectionTransport(server.baseUrl, apiKey = key),
                    baseUrl = server.baseUrl,
                    apiKey = key,
                    sleeper = {},
                )
                val audioDest = File(dir, "audio.wav")
                val audio = client.downloadAsset(server.origin + "/signed/audio.wav?sig=1", audioDest, OpenDesignTransport.MAX_AUDIO_BYTES, "audio")
                assertEquals("audio/wav", audio.mime)
                assertEquals(1.0, audio.durationSeconds!!, 0.05)
                assertNull(audio.width)
                assertNull(server.requests.first { it.path == "/signed/audio.wav" }.header("Authorization"))

                expectError(OpenDesignCodes.ASSET_ERROR) {
                    client.downloadAsset(server.origin + "/signed/pic.png", File(dir, "wrong.png"), OpenDesignTransport.MAX_AUDIO_BYTES, "audio")
                }
                val pngDest = File(dir, "pic.png")
                val pic = client.downloadAsset(server.origin + "/signed/pic.png", pngDest, OpenDesignTransport.MAX_IMAGE_BYTES, "image")
                assertEquals(64, pic.width)
                assertEquals(32, pic.height)
                expectError(OpenDesignCodes.ASSET_ERROR) {
                    client.downloadAsset(server.origin + "/signed/pic.png", File(dir, "small.png"), png.size.toLong() - 1, "image")
                }
                val videoDest = File(dir, "video.mp4")
                val video = client.downloadAsset(server.origin + "/signed/video.mp4", videoDest, OpenDesignTransport.MAX_VIDEO_BYTES, "video")
                assertEquals("video/mp4", video.mime)
                assertEquals(640, video.width)
                assertEquals(360, video.height)
                assertEquals(2.0, video.durationSeconds!!, 0.01)

                val assetDest = File(dir, "asset.wav")
                val asset = client.downloadAssetContent("ma_gen", assetDest, OpenDesignTransport.MAX_AUDIO_BYTES)
                assertEquals("audio/wav", asset.mime)
                assertTrue(assetDest.isFile)
                val contentReq = server.requests.first { it.path == "/api/v1/media/assets/ma_gen/content" }
                assertEquals("Bearer $key", contentReq.header("Authorization"))
                val signedReq = server.requests.first { it.path == "/signed/audio.wav" && it.query == null }
                assertNull(signedReq.header("Authorization"))

                val srt = client.fetchSubtitle("ta", "subtitles.srt")
                assertNotNull(srt)
                assertTrue(srt!!.contains("00:00:00,000"))
                assertNull(client.fetchSubtitle("ta", "subtitles.jsonl"))
                expectError(OpenDesignCodes.INVALID_ARGUMENTS) { client.fetchSubtitle("ta", "../x") }
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun executeAllowsPutWithoutIdempotencyKeyAndCapsMatchContract() {
        assertTrue(OpenDesignWire.allowedMethod("PUT"))
        assertEquals(256L * 1024 * 1024, OpenDesignTransport.MAX_IMAGE_BYTES)
        assertEquals(512L * 1024 * 1024, OpenDesignTransport.MAX_VIDEO_BYTES)
        assertEquals(64L * 1024 * 1024, OpenDesignTransport.MAX_AUDIO_BYTES)
        assertEquals(512L * 1024 * 1024, OpenDesignTransport.MAX_ASSET_BYTES)
        assertEquals(OpenDesignTransport.MAX_IMAGE_BYTES, OpenDesignKinds.maxBytes("image"))
        assertEquals(OpenDesignTransport.MAX_VIDEO_BYTES, OpenDesignKinds.maxBytes("video"))
        assertEquals(OpenDesignTransport.MAX_AUDIO_BYTES, OpenDesignKinds.maxBytes("audio_speech"))
        assertEquals(OpenDesignTransport.MAX_ASSET_BYTES, OpenDesignKinds.maxBytes("3d_generations"))

        withServer({ exchange, req ->
            assertEquals("PUT", req.method)
            assertNull(req.header("Idempotency-Key"))
            assertNull(req.header("Authorization"))
            assertEquals("hello", req.bodyText())
            exchange.respondJson(200, """{"ok":true}""")
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = key)
            val response = transport.execute(
                OpenDesignHttpRequest(
                    method = "PUT",
                    url = server.baseUrl + "/echo",
                    body = "hello".toByteArray(),
                    headers = mapOf("Content-Type" to "text/plain"),
                    authenticate = false,
                ),
            )
            assertEquals(200, response.status)
            assertEquals(1, server.requests.size)
        }
    }
}
