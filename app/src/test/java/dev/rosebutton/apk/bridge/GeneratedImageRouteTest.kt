package dev.rosebutton.apk.bridge

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest
import java.util.UUID

class GeneratedImageRouteTest {
    private val dirs = ArrayList<File>()

    @After
    fun cleanup() {
        dirs.forEach { runCatching { it.deleteRecursively() } }
    }

    @Test
    fun routeAcceptsValidIdsAndRejectsTraversalForeignHostsAndMethods() {
        assertEquals(200, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/abc-123_X.y", "GET").status)
        assertEquals("abc-123_X.y", GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/abc-123_X.y", "HEAD").id)
        assertEquals(405, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/abc", "POST").status)
        assertEquals(403, GeneratedImageRoute.resolve("http://appassets.androidplatform.net/opendesign/generated/abc", "GET").status)
        assertEquals(403, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/abc?x=1", "GET").status)
        assertEquals(403, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/", "GET").status)
        assertEquals(403, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/..%2f..%2fetc%2fpasswd", "GET").status)
        assertEquals(403, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/./abc", "GET").status)
        assertEquals(403, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/abc/def", "GET").status)
        assertEquals(403, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/" + "a".repeat(81), "GET").status)
        assertEquals(403, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/%2e%2e", "GET").status)
        assertEquals(403, GeneratedImageRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/..", "GET").status)
        // Foreign hosts and unrelated appassets paths are not handled here.
        assertFalse(GeneratedImageRoute.resolve("https://example.com/opendesign/generated/abc", "GET").matched)
        assertFalse(GeneratedImageRoute.resolve("https://appassets.androidplatform.net/studio/index.html", "GET").matched)
        assertFalse(GeneratedImageRoute.resolve("data:image/png;base64,AAAA", "GET").matched)
        assertFalse(GeneratedImageRoute.isValidId("."))
        assertFalse(GeneratedImageRoute.isValidId(".."))
        assertTrue(GeneratedImageRoute.isValidId("abc-123_X.y"))
        assertEquals(
            "https://appassets.androidplatform.net/opendesign/generated/abc",
            GeneratedImageRoute.publicUrl("abc"),
        )
    }

    @Test
    fun generatedStoreServesValidatedSidecarMetadataAndRejectsInvalidIds() {
        val root = File("build/generated-route-test/${UUID.randomUUID()}")
        root.mkdirs()
        dirs.add(root)
        val id = "img-123"
        val dir = File(root, id).apply { mkdirs() }
        val png = byteArrayOf(
            0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0, 0, 0, 13, 'I'.code.toByte(), 'H'.code.toByte(), 'D'.code.toByte(), 'R'.code.toByte(),
            0, 0, 0, 16, 0, 0, 0, 12, 8, 6, 0, 0, 0,
            0, 0, 0, 0, 'I'.code.toByte(), 'E'.code.toByte(), 'N'.code.toByte(), 'D'.code.toByte(), 0xAE.toByte(), 0x42, 0x60, 0x82.toByte(),
        )
        val file = File(dir, "image.png").apply { writeBytes(png) }
        val sha = OpenDesignHashes.hex(MessageDigest.getInstance("SHA-256").digest(png))
        val store = GeneratedImageStore(root)
        val record = OpenDesignSidecar.build(
            OpenDesignSidecarInput(
                model = "gpt-image-2.6-flare",
                prompt = "A red square",
                output = OpenDesignSidecarOutput("image.png", sha, png.size.toLong(), 16, 12),
                aspectRatio = "1:1",
                resolution = "1K",
                providerTaskId = "task-1",
                startedAt = "2026-12-16T00:00:00Z",
                finishedAt = "2026-12-16T00:00:01Z",
            ),
        )
        store.writeSidecar(file, record)
        val found = store.find(id)
        assertNotNull(found)
        assertEquals("image/png", found!!.mime)
        assertEquals(16, found.width)
        assertEquals(12, found.height)
        assertEquals("2026-12-16T00:00:01Z", found.createdAt)
        assertEquals("A red square", found.prompt)
        val meta = store.metaMap(found)
        assertEquals("https://appassets.androidplatform.net/opendesign/generated/$id", meta["url"])
        assertEquals("image/png", meta["mime"])
        assertEquals(16, meta["width"])
        val list = store.list()
        assertEquals(1, list.size)
        assertEquals(id, list[0].id)
        assertNull(store.find("../$id"))
        assertNull(store.find(".."))
        assertNull(store.find("missing"))
        // A corrupt sidecar is never served.
        File(dir, "image.png.generation.json").writeText("{\"schema_version\":1,\"kind\":\"image\",\"synthetic\":true,\"output\":{}}")
        assertNull(store.find(id))
    }

    @Test
    fun generatedRouteAndListReuseCachedVerificationForUnchangedMedia() {
        val root = File("build/generated-route-test/${UUID.randomUUID()}")
        root.mkdirs()
        dirs.add(root)
        val id = "img-cache"
        val dir = File(root, id).apply { mkdirs() }
        val png = AmrMediaFixtures.pngBytes(16, 12)
        val file = File(dir, "image.png").apply { writeBytes(png) }
        val sha = OpenDesignHashes.hex(MessageDigest.getInstance("SHA-256").digest(png))
        var hashCalls = 0
        val store = GeneratedImageStore(root) { target ->
            hashCalls++
            OpenDesignHashes.hex(MessageDigest.getInstance("SHA-256").digest(target.readBytes()))
        }
        store.writeSidecar(
            file,
            OpenDesignSidecar.build(
                OpenDesignSidecarInput(
                    model = "gpt-image-2.6-flare",
                    prompt = "A red square",
                    output = OpenDesignSidecarOutput("image.png", sha, png.size.toLong(), 16, 12),
                    aspectRatio = "1:1",
                    resolution = "1K",
                    providerTaskId = "task-1",
                    startedAt = "2026-12-16T00:00:00Z",
                    finishedAt = "2026-12-16T00:00:01Z",
                ),
            ),
        )
        val url = "https://appassets.androidplatform.net/opendesign/generated/$id"
        val firstMatch = GeneratedImageRoute.resolve(url, "GET")
        assertEquals(200, firstMatch.status)
        val first = store.find(firstMatch.id!!)
        assertNotNull(first)
        assertEquals(1, hashCalls)
        val secondMatch = GeneratedImageRoute.resolve(url, "GET")
        assertEquals(200, secondMatch.status)
        val second = store.find(secondMatch.id!!)
        assertNotNull(second)
        assertEquals(sha, second!!.sha256)
        assertEquals(1, hashCalls)
        assertEquals(listOf(id), store.list().map { it.id })
        assertEquals(listOf(id), store.list().map { it.id })
        assertEquals(1, hashCalls)
    }
}
