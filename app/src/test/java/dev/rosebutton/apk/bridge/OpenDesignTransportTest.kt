package dev.rosebutton.apk.bridge

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

class OpenDesignTransportTest {
    private val catalog: OpenDesignCatalog by lazy {
        OpenDesignCatalog.parseBundled(javaClass.classLoader.getResource("opendesign/models.json")!!.readText())
    }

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
        }

        val origin: String get() = "http://127.0.0.1:${server.address.port}"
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
        val base = File("build/opendesign-test-tmp")
        base.mkdirs()
        val dir = File(base, "$prefix-${UUID.randomUUID()}")
        dir.mkdirs()
        return dir
    }

    private fun pngBytes(width: Int = 16, height: Int = 12): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
        out.write(byteArrayOf(0, 0, 0, 13, 'I'.code.toByte(), 'H'.code.toByte(), 'D'.code.toByte(), 'R'.code.toByte()))
        out.write(byteArrayOf(
            (width ushr 24).toByte(), (width ushr 16).toByte(), (width ushr 8).toByte(), width.toByte(),
            (height ushr 24).toByte(), (height ushr 16).toByte(), (height ushr 8).toByte(), height.toByte(),
            8, 6, 0, 0, 0,
        ))
        out.write(byteArrayOf(0, 0, 0, 0, 'I'.code.toByte(), 'E'.code.toByte(), 'N'.code.toByte(), 'D'.code.toByte(), 0xAE.toByte(), 0x42, 0x60, 0x82.toByte()))
        return out.toByteArray()
    }

    private val tinyPublicCatalog = """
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

    private val tinyEntitledCatalog = """
        {"models":[
          {"model":"gpt-image-2.6-flare","kind":"image","display_name":"Flare Entitled",
           "capabilities":{"edits":true,"max_input_images":16,"profiles":{"generations":{"profiles":[{"aspect_ratio":"1:1","resolution":"1K"}]}}},
           "limits":{"max_file_bytes":31457280,"allowed_mime_types":["image/png"]},
           "endpoints":[
            {"method":"POST","path":"/api/v1/media/images/generations","input_schema":{
              "required":["model","prompt"],
              "properties":{
                "model":{"type":"string","const":"gpt-image-2.6-flare"},
                "prompt":{"type":"string","minLength":1},
                "output":{"type":"object"},
                "quality":{"type":"string","enum":["high","low","medium"],"default":"low"}
              }}}
          ]}
        ]}
    """.trimIndent()

    private fun preparedFlare(): OpenDesignPrepared = OpenDesignWire.buildForSubmit(
        catalog,
        """{"model":"gpt-image-2.6-flare","prompt":"A flat teal square","aspectRatio":"1:1","resolution":"1K","quality":"low","confirm":true}""",
    )

    @Test
    fun urlPolicyMatrix() {
        assertEquals("https://amr-link.open-design.ai/api/v1/media", OpenDesignUrls.validateBaseUrl("https://amr-link.open-design.ai/api/v1/media/"))
        for (ok in listOf(
            "http://127.0.0.1:8080",
            "http://localhost:5189/api",
            "http://10.0.2.2:5189",
            "http://[::1]:8080/health",
            "https://example.com/api/v1/media",
        )) {
            OpenDesignUrls.validateBaseUrl(ok)
        }
        for (bad in listOf(
            "",
            "http://example.com/api",
            "ftp://example.com/x",
            "file:///etc/passwd",
            "https://user:pass@example.com/x",
            "https://example.com/x?y=1",
            "https://example.com/x#frag",
            "https://example.com/a/../b",
            "https://example.com/%2e%2e/b",
            "https://example.com/a b",
            "//example.com/x",
            "https://example.com/..%2fetc",
            "https://example.com/%2e%2e%2fetc",
            "https://example.com/%2e%2e%5cetc",
            "https://example.com/%252e%252e%252fetc",
            "https://example.com/%2e%2e/evil",
        )) {
            expectError(OpenDesignCodes.INVALID_ARGUMENTS) { OpenDesignUrls.validateBaseUrl(bad) }
        }
        for (badPath in listOf(
            "/..%2fetc",
            "/%2e%2e%2fetc",
            "/%2e%2e%5cetc",
            "/%252e%252e%252fetc",
            "/%2e%2e/evil",
            "/%25252e%25252e%25252fetc",
        )) {
            expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                OpenDesignUrls.validateRequestUrl("https://storage.example$badPath?sig=1")
            }
        }
        assertEquals(
            "https://storage.example/a%20b/c.png?sig=1",
            OpenDesignUrls.validateRequestUrl("https://storage.example/a%20b/c.png?sig=1"),
        )
        assertEquals(
            "https://storage.example/asset.png?sig=abc&expires=1",
            OpenDesignUrls.validateRequestUrl("https://storage.example/asset.png?sig=abc&expires=1"),
        )
        assertTrue(OpenDesignUrls.sameOrigin("https://Example.com/api", "https://example.com:443/other"))
        assertFalse(OpenDesignUrls.sameOrigin("https://example.com/api", "http://example.com/api"))
        assertFalse(OpenDesignUrls.sameOrigin("https://example.com:444/api", "https://example.com/api"))
        assertEquals(
            "http://127.0.0.1:1/target?x=1",
            OpenDesignUrls.resolveRedirect("http://127.0.0.1:1/redirect", "/target?x=1"),
        )
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignUrls.resolveRedirect("https://example.com/a", "http://remote.example/b")
        }
        // Signed asset URLs: loopback HTTP only when the API base is loopback; never 10.0.2.2.
        OpenDesignUrls.validateSignedAssetUrl("http://127.0.0.1:9000/a.png?sig=1", "http://127.0.0.1:9000/api/v1/media")
        OpenDesignUrls.validateSignedAssetUrl("https://cdn.example/a.png?sig=1", "https://amr-link.open-design.ai/api/v1/media")
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignUrls.validateSignedAssetUrl("http://127.0.0.1:9000/a.png?sig=1", "https://amr-link.open-design.ai/api/v1/media")
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignUrls.validateSignedAssetUrl("http://10.0.2.2:9000/a.png?sig=1", "http://10.0.2.2:9000/api/v1/media")
        }
        expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
            OpenDesignUrls.validateSignedAssetUrl("http://remote.example/a.png", "http://127.0.0.1:9000/api/v1/media")
        }
    }

    @Test
    fun publicCatalogRefreshIsAnonymous() {
        withServer({ exchange, _ -> exchange.respondJson(200, tinyPublicCatalog) }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val client = OpenDesignClient(
                transport,
                baseUrl = server.baseUrl,
                apiKey = "canary-key",
                publicCatalogUrl = server.origin + "/api/v1/public/media/catalog",
                sleeper = {},
            )
            val catalog = client.fetchPublicCatalog()
            assertEquals("public", catalog.source)
            assertEquals("pub-1", catalog.catalogVersion)
            assertEquals(listOf("gpt-image-2.6-flare"), catalog.imageModels().map { it.id })
            assertEquals(1, server.requests.size)
            val req = server.requests[0]
            assertEquals("GET", req.method)
            assertEquals("/api/v1/public/media/catalog", req.path)
            assertEquals(null, req.header("Authorization"))
            assertEquals(null, req.header("Idempotency-Key"))
            assertEquals("application/json", req.header("Accept"))
        }
    }

    @Test
    fun entitledCatalogUsesBearerOnlyWithConfiguredKey() {
        withServer({ exchange, _ -> exchange.respondJson(200, tinyEntitledCatalog) }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val client = OpenDesignClient(transport, baseUrl = server.baseUrl, apiKey = "canary-key", sleeper = {})
            val catalog = client.fetchEntitledCatalog()
            assertEquals("entitled", catalog.source)
            val flare = catalog.requireModel("gpt-image-2.6-flare")
            assertEquals(true, flare.entitled)
            assertEquals(1, server.requests.size)
            val req = server.requests[0]
            assertEquals("GET", req.method)
            assertEquals("/api/v1/media/models", req.path)
            assertEquals("expand=schema&include_audio=true", req.query)
            assertEquals("Bearer canary-key", req.header("Authorization"))
            assertEquals(null, req.header("Idempotency-Key"))

            val noKey = OpenDesignClient(HttpUrlConnectionTransport(server.baseUrl), baseUrl = server.baseUrl, apiKey = null)
            expectError(OpenDesignCodes.NO_CREDENTIAL) { noKey.fetchEntitledCatalog() }
            assertEquals(1, server.requests.size)
            expectError(OpenDesignCodes.NO_CREDENTIAL) { noKey.submit(preparedFlare()) }
            assertEquals(1, server.requests.size)
        }
    }

    @Test
    fun submitPostsOnceWithFreshIdempotencyKeyAndNoConfirmField() {
        var postCount = 0
        withServer({ exchange, _ ->
            val body = exchange.requestBody
            exchange.respondJson(202, """{"task_id":"task-1","status":"queued"}""")
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val client = OpenDesignClient(
                transport,
                baseUrl = server.baseUrl,
                apiKey = "canary-key",
                now = { "2026-12-16T00:00:00.900Z" },
                sleeper = {},
            )
            val prepared = preparedFlare()
            val first = client.submit(prepared)
            val second = client.submit(prepared)
            assertEquals("task-1", first.taskId)
            assertEquals("queued", first.status)
            assertEquals("2026-12-16T00:00:00Z", first.submittedAt)
            assertEquals(first.taskId, second.taskId)
            assertEquals(2, server.requests.size)
            postCount = server.requests.count { it.method == "POST" && it.path == "/api/v1/media/images/generations" }
            assertEquals(2, postCount)
            val r1 = server.requests[0]
            val r2 = server.requests[1]
            assertEquals("POST", r1.method)
            assertEquals("/api/v1/media/images/generations", r1.path)
            assertEquals("Bearer canary-key", r1.header("Authorization"))
            assertEquals("application/json", r1.header("Content-Type"))
            assertEquals("application/json", r1.header("Accept"))
            val id1 = r1.header("Idempotency-Key")
            val id2 = r2.header("Idempotency-Key")
            assertNotNull(id1)
            assertNotNull(id2)
            assertTrue(Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").matches(id1!!))
            assertFalse(id1 == id2)
            assertEquals(Json.stringify(prepared.body), r1.bodyText())
            assertFalse(r1.bodyText().contains("confirm"))
            assertEquals(r1.bodyText(), r2.bodyText())
        }
    }

    @Test
    fun responseAndSizeCaps() {
        assertEquals(16L * 1024 * 1024, OpenDesignTransport.MAX_JSON_BYTES)
        assertEquals(64L * 1024, OpenDesignTransport.MAX_ERROR_BYTES)
        assertEquals(256L * 1024 * 1024, OpenDesignTransport.MAX_IMAGE_BYTES)
        assertEquals(10_000, OpenDesignTransport.DEFAULT_CONNECT_TIMEOUT_MS)
        assertEquals(30_000, OpenDesignTransport.DEFAULT_READ_TIMEOUT_MS)
        assertEquals(2_000, OpenDesignTransport.PROBE_TIMEOUT_MS)
        val defaultRequest = OpenDesignHttpRequest(method = "GET", url = "https://example.com/x")
        assertEquals(10_000, defaultRequest.connectTimeoutMs)
        assertEquals(30_000, defaultRequest.readTimeoutMs)
        val probe = OpenDesignHttpRequest.probe("https://example.com/health")
        assertEquals("GET", probe.method)
        assertEquals(2_000, probe.connectTimeoutMs)
        assertEquals(2_000, probe.readTimeoutMs)
        assertEquals(64L * 1024, probe.maxResponseBytes)
        assertFalse(probe.authenticate)
        assertTrue(OpenDesignHttpRequest.probe("https://example.com/health", authenticate = true).authenticate)

        val bigSuccess = "{\"models\":[],\"pad\":\"" + "a".repeat(2000) + "\"}"
        val bigError = "{\"error\":{\"code\":\"bad_request\"},\"pad\":\"" + "b".repeat(100_000) + "\"}"
        withServer({ exchange, req ->
            if (req.path == "/oversized") exchange.respondJson(200, bigSuccess)
            else if (req.path == "/big-error") exchange.respondJson(400, bigError)
            else exchange.respondJson(200, """{"ok":true}""")
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val ok = transport.execute(OpenDesignHttpRequest("GET", server.origin + "/ok"))
            assertEquals(200, ok.status)
            assertFalse(ok.toString().contains("canary"))
            val err = expectError(OpenDesignCodes.API_ERROR) {
                transport.execute(OpenDesignHttpRequest("GET", server.origin + "/oversized", maxResponseBytes = 1024))
            }
            assertEquals("oversized API response", err.message)
            val bad = transport.execute(OpenDesignHttpRequest("GET", server.origin + "/big-error"))
            assertEquals(400, bad.status)
            assertEquals(OpenDesignTransport.MAX_ERROR_BYTES.toInt(), bad.body.size)
            val mapped = OpenDesignWire.mapHttpError(bad.status, bad.bodyText(), submit = false, apiKey = "canary-key")
            assertEquals(OpenDesignCodes.API_ERROR, mapped.code)
            // Size cap failure is not retryable and contains no URL or key.
            assertFalse(err.retryable)
            assertFalse(err.toString().contains("canary"))
            assertFalse(err.toString().contains("http://"))
        }
    }

    @Test
    fun redirectsAreManualAndDropAuthAndCookies() {
        withServer({ exchange, req ->
            when (req.path) {
                "/redirect" -> exchange.respondJson(302, "", mapOf("Location" to "/target?x=1"))
                "/target" -> exchange.respondJson(200, """{"ok":true}""")
                "/post-redirect" -> exchange.respondJson(307, "", mapOf("Location" to "/target"))
                else -> exchange.respondJson(404, "")
            }
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val noFollow = transport.execute(
                OpenDesignHttpRequest("GET", server.origin + "/redirect", authenticate = true),
            )
            assertEquals(302, noFollow.status)
            assertEquals(1, server.requests.size)
            assertEquals("Bearer canary-key", server.requests[0].header("Authorization"))
            assertFalse(server.requests.any { it.path == "/target" })

            server.requests.clear()
            val followed = transport.execute(
                OpenDesignHttpRequest(
                    method = "GET",
                    url = server.origin + "/redirect",
                    headers = mapOf("Authorization" to "Bearer evil", "Cookie" to "a=b", "Accept" to "application/json"),
                    authenticate = true,
                    followSingleRedirectWithoutAuth = true,
                ),
            )
            assertEquals(200, followed.status)
            assertEquals(1, followed.redirectsFollowed)
            assertEquals(2, server.requests.size)
            val first = server.requests[0]
            val second = server.requests[1]
            assertEquals("/redirect", first.path)
            assertEquals("Bearer canary-key", first.header("Authorization"))
            assertEquals("/target", second.path)
            assertEquals("x=1", second.query)
            assertEquals(null, second.header("Authorization"))
            assertEquals(null, second.header("Cookie"))
            assertEquals(null, second.header("Idempotency-Key"))
            assertEquals("application/json", second.header("Accept"))

            // A POST redirect is never followed or replayed.
            server.requests.clear()
            val post = transport.execute(
                OpenDesignHttpRequest(
                    method = "POST",
                    url = server.origin + "/post-redirect",
                    body = "{\"x\":1}".toByteArray(),
                    authenticate = true,
                    followSingleRedirectWithoutAuth = true,
                    submit = true,
                ),
            )
            assertEquals(307, post.status)
            assertEquals(1, server.requests.size)
            assertEquals("POST", server.requests[0].method)
            assertFalse(server.requests.any { it.path == "/target" })

            // Redirect to a disallowed cleartext remote target is refused before any follow-up.
            withServer({ ex, r -> ex.respondJson(if (r.path == "/go") 302 else 200, "", mapOf("Location" to "http://example.com/x")) }) { other ->
                val tr = HttpUrlConnectionTransport(other.baseUrl, apiKey = "canary-key")
                expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                    tr.execute(
                        OpenDesignHttpRequest(
                            "GET",
                            other.origin + "/go",
                            authenticate = true,
                            followSingleRedirectWithoutAuth = true,
                        ),
                    )
                }
                assertEquals(1, other.requests.size)
            }
        }
    }

    @Test
    fun authorizationOnlyGoesToProviderOrigin() {
        withServer({ exchange, _ -> exchange.respondJson(200, """{"ok":true}""") }) { provider ->
            withServer({ other, _ -> other.respondJson(200, """{"ok":true}""") }) { foreign ->
                val transport = HttpUrlConnectionTransport(provider.baseUrl, apiKey = "canary-key")
                transport.execute(OpenDesignHttpRequest("GET", provider.origin + "/ok", authenticate = true))
                transport.execute(OpenDesignHttpRequest("GET", foreign.origin + "/ok", authenticate = true))
                transport.execute(
                    OpenDesignHttpRequest(
                        "GET",
                        provider.origin + "/ok",
                        headers = mapOf("Authorization" to "Bearer caller", "Cookie" to "x=y"),
                        authenticate = false,
                    ),
                )
                assertEquals("Bearer canary-key", provider.requests[0].header("Authorization"))
                assertEquals(null, foreign.requests[0].header("Authorization"))
                assertEquals(null, provider.requests[1].header("Authorization"))
                assertEquals(null, provider.requests[1].header("Cookie"))
                // Secret leaks in URL/body are refused before any network request.
                expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                    transport.execute(OpenDesignHttpRequest("GET", provider.origin + "/ok?key=canary-key", authenticate = true))
                }
                expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                    transport.execute(
                        OpenDesignHttpRequest(
                            "POST",
                            provider.origin + "/ok",
                            body = "{\"prompt\":\"canary-key\"}".toByteArray(),
                            authenticate = true,
                        ),
                    )
                }
                assertEquals(2, provider.requests.size)
                assertEquals(1, foreign.requests.size)
            }
        }
    }

    @Test
    fun pollRetriesTransientFailuresMaxThreeForSameTask() {
        val attemptDelays = ArrayList<Long>()
        var calls = 0
        withServer({ exchange, req ->
            calls++
            when {
                req.path == "/api/v1/media/images/tasks/task-ok" && calls < 3 ->
                    exchange.respondJson(503, """{"error":{"code":"api_error"}}""")
                req.path == "/api/v1/media/images/tasks/task-ok" ->
                    exchange.respondJson(200, """{"task_id":"task-ok","status":"succeeded","assets":[{"url":"https://storage.example/a.png?sig=1"}]}""")
                req.path == "/api/v1/media/images/tasks/always-busy" ->
                    exchange.respondJson(503, "")
                req.path == "/api/v1/media/images/tasks/auth" ->
                    exchange.respondJson(401, """{"error":{"code":"missing_api_key"}}""")
                req.path == "/api/v1/media/images/tasks/tier" ->
                    exchange.respondJson(429, """{"error":{"code":"tier_limit_exceeded"}}""")
                req.path == "/api/v1/media/images/tasks/mismatch" ->
                    exchange.respondJson(200, """{"task_id":"other","status":"running"}""")
                req.path == "/api/v1/media/images/tasks/unknown" ->
                    exchange.respondJson(200, """{"status":"mystery"}""")
                else -> exchange.respondJson(404, "")
            }
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val client = OpenDesignClient(
                transport,
                baseUrl = server.baseUrl,
                apiKey = "canary-key",
                sleeper = { attemptDelays.add(it) },
            )
            calls = 0
            val task = client.pollTask("task-ok")
            assertEquals("succeeded", task.status)
            assertEquals("task-ok", task.taskId)
            assertEquals(1, task.assets.size)
            assertEquals(3, calls)
            assertEquals("Bearer canary-key", server.requests[0].header("Authorization"))
            assertEquals(listOf(2000L, 4000L), attemptDelays)
            assertTrue(server.requests.all { it.path == "/api/v1/media/images/tasks/task-ok" && it.method == "GET" })
            assertTrue(server.requests.all { it.header("Idempotency-Key") == null })

            attemptDelays.clear()
            val before = server.requests.size
            val busy = expectError(OpenDesignCodes.API_ERROR) { client.pollTask("always-busy") }
            assertTrue(busy.retryable)
            assertEquals(4, server.requests.size - before)
            assertEquals(listOf(2000L, 4000L, 8000L), attemptDelays)

            val beforeAuth = server.requests.size
            val auth = expectError(OpenDesignCodes.AUTH_FAILED) { client.pollTask("auth") }
            assertFalse(auth.retryable)
            assertEquals(1, server.requests.size - beforeAuth)

            val beforeTier = server.requests.size
            val tier = expectError(OpenDesignCodes.QUOTA_EXCEEDED) { client.pollTask("tier") }
            assertFalse(tier.retryable)
            assertEquals(1, server.requests.size - beforeTier)

            val mismatch = expectError(OpenDesignCodes.API_ERROR) { client.pollTask("mismatch") }
            assertFalse(mismatch.retryable)
            val unknown = expectError(OpenDesignCodes.API_ERROR) { client.pollTask("unknown") }
            assertFalse(unknown.retryable)

            expectError(OpenDesignCodes.INVALID_ARGUMENTS) { client.pollTask("../bad") }
            expectError(OpenDesignCodes.INVALID_ARGUMENTS) { client.pollTask("task-canary-key") }
        }
    }

    @Test
    fun submitNeverRetriesAndMapsServerOrNetworkFailures() {
        var calls = 0
        withServer({ exchange, req ->
            calls++
            if (req.path == "/api/v1/media/images/generations") {
                exchange.respondJson(503, """{"error":{"code":"api_error"}}""")
            } else exchange.respondJson(200, "")
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val client = OpenDesignClient(transport, baseUrl = server.baseUrl, apiKey = "canary-key", sleeper = {})
            val err = expectError(OpenDesignCodes.API_ERROR) { client.submit(preparedFlare()) }
            assertFalse(err.retryable)
            assertEquals(1, calls)
            assertEquals(1, server.requests.size)
        }

        var postCalls = 0
        withServer({ exchange, req ->
            if (req.path == "/api/v1/media/images/generations") {
                postCalls++
                exchange.respondJson(302, "", mapOf("Location" to "/target"))
            } else exchange.respondJson(200, """{"ok":true}""")
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val client = OpenDesignClient(transport, baseUrl = server.baseUrl, apiKey = "canary-key", sleeper = {})
            val err = expectError(OpenDesignCodes.API_ERROR) { client.submit(preparedFlare()) }
            assertEquals(302, err.status)
            assertEquals(1, postCalls)
            assertFalse(server.requests.any { it.path == "/target" })
        }

        var dropCalls = 0
        withServer({ exchange, _ ->
            dropCalls++
            // Drop the connection without sending a response.
            exchange.close()
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val client = OpenDesignClient(transport, baseUrl = server.baseUrl, apiKey = "canary-key", sleeper = {})
            val err = expectError(OpenDesignCodes.OUTCOME_UNKNOWN) { client.submit(preparedFlare()) }
            assertFalse(err.retryable)
            assertEquals(1, dropCalls)
        }
    }

    @Test
    fun timeoutsMapToRetryableGetAndOutcomeUnknownSubmit() {
        withServer({ exchange, req ->
            Thread.sleep(250)
            runCatching { exchange.respondJson(200, """{"status":"queued"}""") }
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val get = expectError(OpenDesignCodes.TIMEOUT) {
                transport.execute(
                    OpenDesignHttpRequest("GET", server.origin + "/slow", authenticate = true, readTimeoutMs = 80),
                )
            }
            assertTrue(get.retryable)
            val post = expectError(OpenDesignCodes.TIMEOUT) {
                transport.execute(
                    OpenDesignHttpRequest(
                        "POST",
                        server.baseUrl + "/images/generations",
                        body = "{}".toByteArray(),
                        authenticate = true,
                        readTimeoutMs = 80,
                        submit = true,
                    ),
                )
            }
            assertFalse(post.retryable)
            assertEquals(2, server.requests.size)
            val client = OpenDesignClient(
                transport,
                baseUrl = server.baseUrl,
                apiKey = "canary-key",
                readTimeoutMs = 80,
                sleeper = {},
            )
            val before = server.requests.size
            val submitErr = expectError(OpenDesignCodes.OUTCOME_UNKNOWN) { client.submit(preparedFlare()) }
            assertFalse(submitErr.retryable)
            assertEquals(1, server.requests.size - before)
        }
    }

    @Test
    fun submitRequestFetchesEntitledCatalogBeforeSinglePost() {
        withServer({ exchange, req ->
            when (req.path) {
                "/api/v1/media/models" -> exchange.respondJson(200, tinyEntitledCatalog)
                "/api/v1/media/images/generations" -> exchange.respondJson(202, """{"task_id":"task-9","status":"queued"}""")
                else -> exchange.respondJson(404, "")
            }
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
            val client = OpenDesignClient(
                transport,
                baseUrl = server.baseUrl,
                apiKey = "canary-key",
                now = { "2026-12-16T00:00:00Z" },
                sleeper = {},
            )
            val result = client.submitRequest(
                """{"model":"gpt-image-2.6-flare","prompt":"hello","aspectRatio":"1:1","resolution":"1K","quality":"low","confirm":true}""",
            )
            assertEquals("task-9", result.taskId)
            assertEquals(listOf("GET", "POST"), server.requests.map { it.method })
            assertEquals("/api/v1/media/models", server.requests[0].path)
            assertEquals("/api/v1/media/images/generations", server.requests[1].path)
            val before = server.requests.size
            expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                client.submitRequest("""{"model":"gpt-image-2.6-flare","prompt":"hello"}""")
            }
            assertEquals(before, server.requests.size)
            assertEquals("/api/v1/media/models", server.requests[0].path)
            assertEquals("/api/v1/media/images/generations", server.requests[1].path)
            assertTrue(server.requests[1].header("Authorization") == "Bearer canary-key")
            assertTrue(server.requests[1].bodyText().contains("\"quality\":\"low\""))
            // Duplicate assertions above remain valid for the single valid submitRequest call.
        }
    }

    @Test
    fun downloadSignedAssetIsUnsignedAtomicAndValidated() {
        val bytes = pngBytes(1024, 768)
        val sha = OpenDesignHashes.sha256Hex(bytes)
        val destDir = tempDir("od-download-test")
        try {
            withServer({ exchange, req ->
                when (req.path) {
                    "/signed/asset.png" -> exchange.respondBytes(200, bytes, "image/png")
                    "/signed/redirect.png" -> exchange.respondJson(302, "", mapOf("Location" to "/signed/asset.png"))
                    "/signed/missing.png" -> exchange.respondJson(404, """{"error":"not found"}""")
                    "/signed/html" -> exchange.respondBytes(200, "<html>not an image</html>".toByteArray(), "text/html")
                    else -> exchange.respondJson(404, "")
                }
            }) { server ->
                val transport = HttpUrlConnectionTransport(server.baseUrl, apiKey = "canary-key")
                val client = OpenDesignClient(transport, baseUrl = server.baseUrl, apiKey = "canary-key", sleeper = {})
                val dest = File(destDir, "image.png")
                val result = client.downloadAsset(server.origin + "/signed/asset.png?signature=abc&expires=1", dest)
                assertEquals("image/png", result.mime)
                assertEquals(bytes.size.toLong(), result.bytes)
                assertEquals(sha, result.sha256)
                assertEquals(1024, result.width)
                assertEquals(768, result.height)
                assertTrue(dest.isFile)
                assertTrue(dest.readBytes().contentEquals(bytes))
                assertEquals(listOf("image.png"), destDir.list()!!.toList())

                val req = server.requests.last()
                assertEquals("GET", req.method)
                assertEquals(null, req.header("Authorization"))
                assertEquals(null, req.header("Idempotency-Key"))
                assertEquals(null, req.header("Cookie"))
                assertEquals("signature=abc&expires=1", req.query)

                val beforeOverwrite = server.requests.size
                expectError(OpenDesignCodes.ASSET_ERROR) {
                    client.downloadAsset(server.origin + "/signed/asset.png?signature=abc", dest)
                }
                assertEquals(beforeOverwrite, server.requests.size)

                val redirectDest = File(destDir, "redirect.png")
                val redirectErr = expectError(OpenDesignCodes.ASSET_ERROR) {
                    client.downloadAsset(server.origin + "/signed/redirect.png", redirectDest)
                }
                assertEquals(302, redirectErr.status)
                assertFalse(File(destDir, "redirect.png").exists())
                assertFalse(server.requests.any { it.path == "/signed/asset.png" && it.query == null })

                expectError(OpenDesignCodes.ASSET_ERROR) {
                    client.downloadAsset(server.origin + "/signed/missing.png", File(destDir, "missing.png"))
                }
                expectError(OpenDesignCodes.ASSET_ERROR) {
                    client.downloadAsset(server.origin + "/signed/html", File(destDir, "html.png"))
                }
                assertFalse(File(destDir, "missing.png").exists())
                assertFalse(File(destDir, "html.png").exists())

                val small = File(destDir, "small.png")
                expectError(OpenDesignCodes.ASSET_ERROR) {
                    client.downloadAsset(server.origin + "/signed/asset.png", small, maxBytes = bytes.size.toLong() - 1)
                }
                assertFalse(small.exists())

                expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                    client.downloadAsset(server.origin + "/signed/asset.png?key=canary-key", File(destDir, "key.png"))
                }
                expectError(OpenDesignCodes.INVALID_ARGUMENTS) {
                    client.downloadAsset("http://10.0.2.2:8080/a.png", File(destDir, "ten.png"))
                }
                // No stray temp files survived any failure.
                assertTrue(destDir.list()!!.none { it.endsWith(".tmp") || it.startsWith(".") })
            }
        } finally {
            destDir.deleteRecursively()
        }
    }

    @Test
    fun truncatedDownloadLeavesNoPartialFile() {
        val bytes = pngBytes(32, 32)
        val destDir = tempDir("od-truncated")
        val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val port = server.localPort
        val worker = Thread {
            try {
                server.accept().use { socket ->
                    socket.soTimeout = 2000
                    val input = socket.getInputStream()
                    val header = StringBuilder()
                    val buf = ByteArray(4096)
                    while (!header.contains("\r\n\r\n")) {
                        val n = input.read(buf)
                        if (n < 0) break
                        header.append(String(buf, 0, n, Charsets.ISO_8859_1))
                    }
                    val out = socket.getOutputStream()
                    out.write(
                        ("HTTP/1.0 200 OK\r\nContent-Type: image/png\r\nContent-Length: ${bytes.size + 100}\r\nConnection: close\r\n\r\n")
                            .toByteArray(Charsets.ISO_8859_1),
                    )
                    out.write(bytes)
                    out.flush()
                }
            } catch (_: Throwable) {
                // expected when the client closes early
            } finally {
                runCatching { server.close() }
            }
        }
        worker.start()
        try {
            val transport = HttpUrlConnectionTransport("http://127.0.0.1:$port/api/v1/media", apiKey = "canary-key")
            val dest = File(destDir, "truncated.png")
            val err = try {
                transport.download(OpenDesignHttpRequest("GET", "http://127.0.0.1:$port/t.png"), dest)
                fail("truncated download must fail")
                error("unreachable")
            } catch (e: OpenDesignException) {
                e
            }
            assertEquals(OpenDesignCodes.ASSET_ERROR, err.code)
            assertEquals("truncated image", err.message)
            worker.join(2000)
            assertFalse(dest.exists())
            assertTrue(destDir.list()!!.isEmpty())
        } finally {
            runCatching { server.close() }
            destDir.deleteRecursively()
        }
    }

    @Test
    fun imageInspectionSniffsMagicAndDimensions() {
        val png = pngBytes(640, 480)
        assertEquals("image/png", OpenDesignImages.sniffMime(png))
        assertEquals(OpenDesignImages.ImageDimensions(640, 480), OpenDesignImages.dimensions("image/png", png))

        val jpeg = ByteArrayOutputStream().apply {
            write(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0x00, 0x10))
            write(ByteArray(14) { 0x11 })
            write(byteArrayOf(0xFF.toByte(), 0xC0.toByte(), 0x00, 0x11, 0x08, 0x01, 0xE0.toByte(), 0x02, 0x80.toByte()))
            write(ByteArray(8))
        }.toByteArray()
        assertEquals("image/jpeg", OpenDesignImages.sniffMime(jpeg))
        assertEquals(OpenDesignImages.ImageDimensions(640, 480), OpenDesignImages.dimensions("image/jpeg", jpeg))

        val webpVp8x = ByteArray(30).also { b ->
            "RIFF".toByteArray().copyInto(b, 0)
            "WEBP".toByteArray().copyInto(b, 8)
            "VP8X".toByteArray().copyInto(b, 12)
            b[24] = 0xFF.toByte(); b[25] = 0x03; b[26] = 0x00 // width - 1 = 1023
            b[27] = 0xFF.toByte(); b[28] = 0x02; b[29] = 0x00 // height - 1 = 767
        }
        assertEquals("image/webp", OpenDesignImages.sniffMime(webpVp8x))
        assertEquals(OpenDesignImages.ImageDimensions(1024, 768), OpenDesignImages.dimensions("image/webp", webpVp8x))

        val webpVp8l = ByteArray(25).also { b ->
            "RIFF".toByteArray().copyInto(b, 0)
            "WEBP".toByteArray().copyInto(b, 8)
            "VP8L".toByteArray().copyInto(b, 12)
            b[20] = 0x2F
            val bits = (99) or ((49) shl 14) // width-1=99 -> 100, height-1=49 -> 50
            b[21] = (bits and 0xFF).toByte()
            b[22] = ((bits ushr 8) and 0xFF).toByte()
            b[23] = ((bits ushr 16) and 0xFF).toByte()
            b[24] = ((bits ushr 24) and 0xFF).toByte()
        }
        assertEquals("image/webp", OpenDesignImages.sniffMime(webpVp8l))
        assertEquals(OpenDesignImages.ImageDimensions(100, 50), OpenDesignImages.dimensions("image/webp", webpVp8l))

        assertEquals(null, OpenDesignImages.sniffMime("<html>".toByteArray()))
        assertEquals(null, OpenDesignImages.sniffMime("GIF89a".toByteArray()))
        assertEquals(null, OpenDesignImages.dimensions("image/png", byteArrayOf(1.toByte(), 2, 3)))
    }

    @Test
    fun executeEnforcesAbsoluteMaxDurationAgainstTrickleBody() {
        withServer({ exchange, _ ->
            exchange.responseHeaders["Content-Type"] = listOf("application/json")
            exchange.sendResponseHeaders(200, 0)
            val body = exchange.responseBody
            try {
                repeat(30) {
                    body.write(' '.code)
                    body.flush()
                    Thread.sleep(25)
                }
            } catch (_: Throwable) {
                // client closed after the deadline
            }
        }) { server ->
            val transport = HttpUrlConnectionTransport(server.baseUrl)
            val request = OpenDesignHttpRequest(
                method = "GET",
                url = "${server.baseUrl}/trickle",
                connectTimeoutMs = 2000,
                readTimeoutMs = 2000,
                maxDurationMs = 200,
            )
            val started = System.nanoTime()
            expectError(OpenDesignCodes.TIMEOUT) { transport.execute(request) }
            val elapsedMs = (System.nanoTime() - started) / 1_000_000L
            assertTrue("trickle took $elapsedMs ms", elapsedMs < 1200)
        }
    }
}
