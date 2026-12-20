package dev.rosebutton.apk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AssetMappingTest {
    @Test
    fun mapsAppAssetsUrlsAndMimeTypes() {
        val cases = mapOf(
            "https://appassets.androidplatform.net/rosebutton/index.html" to "rosebutton/index.html",
            "https://appassets.androidplatform.net/rosebuttonxxt/index.html?v=1" to "rosebuttonxxt/index.html",
            "https://appassets.androidplatform.net/bridge/" to "bridge/index.html",
            "https://appassets.androidplatform.net/assets/app.js" to "assets/app.js",
            "https://appassets.androidplatform.net/direction/index.html" to "direction/index.html",
            "https://appassets.androidplatform.net/direction/direction.js" to "direction/direction.js",
            "https://appassets.androidplatform.net/direction/direction.css" to "direction/direction.css",
            "https://appassets.androidplatform.net/direction/platforms.json" to "direction/platforms.json",
        )
        for ((url, path) in cases) {
            val mapped = AssetRequestMapping.resolve(url, "GET")
            assertEquals(200, mapped.status)
            assertEquals(path, mapped.assetPath)
        }
        assertEquals("text/html", AssetRequestMapping.resolve("https://appassets.androidplatform.net/a/index.html", "GET").mime)
        assertEquals("text/javascript", AssetRequestMapping.mimeFor("a/index.js"))
        assertEquals("text/javascript", AssetRequestMapping.mimeFor("a/mod.mjs"))
        assertEquals("text/css", AssetRequestMapping.mimeFor("a/style.css"))
        assertEquals("image/png", AssetRequestMapping.mimeFor("a/icon.png"))
        assertEquals("image/svg+xml", AssetRequestMapping.mimeFor("a/icon.svg"))
        assertEquals("font/woff2", AssetRequestMapping.mimeFor("a/font.woff2"))
        assertEquals("application/json", AssetRequestMapping.mimeFor("a/data.json"))
        assertEquals("application/manifest+json", AssetRequestMapping.mimeFor("a/site.webmanifest"))
        val directionPage = AssetRequestMapping.resolve("https://appassets.androidplatform.net/direction/index.html", "GET")
        assertEquals("text/html", directionPage.mime)
        assertEquals("utf-8", directionPage.charset)
        val directionJs = AssetRequestMapping.resolve("https://appassets.androidplatform.net/direction/direction.js", "GET")
        assertEquals("text/javascript", directionJs.mime)
        assertEquals("utf-8", directionJs.charset)
        val directionCss = AssetRequestMapping.resolve("https://appassets.androidplatform.net/direction/direction.css", "GET")
        assertEquals("text/css", directionCss.mime)
        assertEquals("utf-8", directionCss.charset)
        val directionJson = AssetRequestMapping.resolve("https://appassets.androidplatform.net/direction/platforms.json", "GET")
        assertEquals("application/json", directionJson.mime)
        assertEquals("utf-8", directionJson.charset)
        assertEquals(200, AssetRequestMapping.resolve("https://appassets.androidplatform.net/direction/", "GET").status)
        assertEquals("direction/index.html", AssetRequestMapping.resolve("https://appassets.androidplatform.net/direction/", "GET").assetPath)
        assertEquals(200, AssetRequestMapping.resolve("https://appassets.androidplatform.net/direction/index.html", "HEAD").status)
        assertEquals("image/x-icon", AssetRequestMapping.mimeFor("a/favicon.ico"))
        assertEquals("application/octet-stream", AssetRequestMapping.mimeFor("a/blob.bin"))
        assertEquals("utf-8", AssetRequestMapping.resolve("https://appassets.androidplatform.net/a/index.js", "GET").charset)
        assertNull(AssetRequestMapping.resolve("https://appassets.androidplatform.net/a/font.woff2", "GET").charset)
        assertEquals(200, AssetRequestMapping.resolve("https://appassets.androidplatform.net/a/index.html", "HEAD").status)
    }

    @Test
    fun allowsOnlyExactLoopbackBridgeEndpoints() {
        for (host in listOf("127.0.0.1", "localhost")) {
            for (method in listOf("GET", "POST", "HEAD", "OPTIONS", "get")) {
                for (path in listOf("/", "/health", "/clock", "/events?session=rb-1&token=apk-loopback", "/ir/status")) {
                    val url = "http://$host:5190$path"
                    assertTrue("$method $url", AssetRequestMapping.isLoopbackBridgeRequest(url, method))
                    assertEquals("$method $url", 0, AssetRequestMapping.resolve(url, method).status)
                }
            }
        }
        // Query strings are allowed; host matching is case-insensitive.
        assertTrue(AssetRequestMapping.isLoopbackBridgeRequest("http://LOCALHOST:5190/events?session=x", "GET"))
    }

    @Test
    fun rejectsNonExactLoopbackBridgeRequests() {
        val denied = listOf(
            "http://127.0.0.1:5191/health" to "GET",
            "http://127.0.0.1:5189/state" to "GET",
            "http://127.0.0.1/health" to "GET",
            "http://127.0.0.1:5190" to "GET",
            "https://127.0.0.1:5190/health" to "GET",
            "https://localhost:5190/health" to "GET",
            "http://[::1]:5190/health" to "GET",
            "http://127.0.0.2:5190/health" to "GET",
            "http://evil.example:5190/health" to "GET",
            "http://localhost.evil.example:5190/health" to "GET",
            "http://user@127.0.0.1:5190/health" to "GET",
            "http://127.0.0.1:5190@evil.example/health" to "GET",
            "http://127.0.0.1:5190/health#frag" to "GET",
            "http://127.0.0.1:5190/health#" to "GET",
            "http://127.0.0.1:5190/health" to "DELETE",
            "http://127.0.0.1:5190/health" to "PUT",
            "http://127.0.0.1:5190/health" to "PATCH",
        )
        for ((url, method) in denied) {
            assertFalse("$method $url", AssetRequestMapping.isLoopbackBridgeRequest(url, method))
            assertEquals("$method $url", 403, AssetRequestMapping.resolve(url, method).status)
        }
    }

    @Test
    fun rejectsTraversalForeignOriginsAndBadMethods() {
        val forbidden = listOf(
            "https://appassets.androidplatform.net/../secret.txt",
            "https://appassets.androidplatform.net/a/../../secret.txt",
            "https://appassets.androidplatform.net/a/%2e%2e/b.txt",
            "https://appassets.androidplatform.net/a\\b.txt",
            "https://appassets.androidplatform.net/a//b.txt",
            "http://appassets.androidplatform.net/a/index.html",
            "https://example.com/a/index.html",
            "https://appassets.androidplatform.net:8443/a/index.html",
            "https://user@appassets.androidplatform.net/a/index.html",
            "not a url",
        )
        for (url in forbidden) {
            assertEquals("url: $url", 403, AssetRequestMapping.resolve(url, "GET").status)
        }
        assertEquals(405, AssetRequestMapping.resolve("https://appassets.androidplatform.net/a/index.html", "POST").status)
        assertEquals(0, AssetRequestMapping.resolve("data:text/plain,hi", "GET").status)
        assertEquals(0, AssetRequestMapping.resolve("about:blank", "GET").status)
    }
}
