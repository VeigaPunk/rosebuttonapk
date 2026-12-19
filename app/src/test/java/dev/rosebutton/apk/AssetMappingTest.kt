package dev.rosebutton.apk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
