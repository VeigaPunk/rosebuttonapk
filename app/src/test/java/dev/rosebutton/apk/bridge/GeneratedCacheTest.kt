package dev.rosebutton.apk.bridge

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest
import java.util.UUID

class GeneratedCacheTest {
    private val dirs = ArrayList<File>()

    @After
    fun cleanup() {
        dirs.forEach { runCatching { it.deleteRecursively() } }
    }

    private fun root(): File {
        val dir = File("build/generated-cache-test", UUID.randomUUID().toString())
        dir.mkdirs()
        dirs.add(dir)
        return dir
    }

    private fun sha(bytes: ByteArray): String =
        OpenDesignHashes.hex(MessageDigest.getInstance("SHA-256").digest(bytes))

    private class CountingHasher {
        var calls = 0

        fun hash(file: File): String? {
            calls++
            return OpenDesignHashes.hex(MessageDigest.getInstance("SHA-256").digest(file.readBytes()))
        }
    }

    private fun record(
        fileName: String,
        bytes: ByteArray,
        width: Int = 16,
        height: Int = 12,
        sha256: String = sha(bytes),
    ): LinkedHashMap<String, Any?> = OpenDesignSidecar.build(
        OpenDesignSidecarInput(
            model = "gpt-image-2.6-flare",
            prompt = "A red square",
            output = OpenDesignSidecarOutput(fileName, sha256, bytes.size.toLong(), width, height),
            aspectRatio = "1:1",
            resolution = "1K",
            providerTaskId = "task-1",
            startedAt = "2026-12-16T00:00:00Z",
            finishedAt = "2026-12-16T00:00:01Z",
        ),
    )

    private fun writeImage(
        store: GeneratedImageStore,
        root: File,
        id: String,
        bytes: ByteArray = AmrMediaFixtures.pngBytes(16, 12),
        fileName: String = "image.png",
        width: Int = 16,
        height: Int = 12,
    ): File {
        val dir = File(root, id).apply { mkdirs() }
        val file = File(dir, fileName).apply { writeBytes(bytes) }
        store.writeSidecar(file, record(fileName, bytes, width, height))
        return file
    }

    @Test
    fun findAndListHashEachUnchangedFileOnlyOnce() {
        val root = root()
        val hasher = CountingHasher()
        val store = GeneratedImageStore(root, hasher::hash)
        writeImage(store, root, "img-a")
        writeImage(store, root, "img-b", AmrMediaFixtures.pngBytes(24, 16), width = 24, height = 16)

        val first = store.find("img-a")
        assertNotNull(first)
        assertEquals(1, hasher.calls)
        val second = store.find("img-a")
        assertNotNull(second)
        assertEquals(first!!.sha256, second!!.sha256)
        assertEquals(1, hasher.calls)

        val listed = store.list()
        assertEquals(setOf("img-a", "img-b"), listed.map { it.id }.toSet())
        assertEquals(2, hasher.calls)
        val listedAgain = store.list()
        assertEquals(setOf("img-a", "img-b"), listedAgain.map { it.id }.toSet())
        assertEquals(2, hasher.calls)
        assertNotNull(store.find("img-b"))
        assertEquals(2, hasher.calls)
    }

    @Test
    fun mtimeChangesOnMediaOrSidecarTriggerRehash() {
        val root = root()
        val hasher = CountingHasher()
        val store = GeneratedImageStore(root, hasher::hash)
        val file = writeImage(store, root, "img-a")
        val sidecar = File(file.parentFile, file.name + ".generation.json")

        assertNotNull(store.find("img-a"))
        assertNotNull(store.find("img-a"))
        assertEquals(1, hasher.calls)

        assertTrue(file.setLastModified(file.lastModified() + 2_000L))
        assertNotNull(store.find("img-a"))
        assertEquals(2, hasher.calls)
        assertNotNull(store.find("img-a"))
        assertEquals(2, hasher.calls)

        assertTrue(sidecar.setLastModified(sidecar.lastModified() + 2_000L))
        assertNotNull(store.find("img-a"))
        assertEquals(3, hasher.calls)
        assertNotNull(store.find("img-a"))
        assertEquals(3, hasher.calls)

        // Rewriting the sidecar outside the store also invalidates by mtime/length.
        sidecar.writeText(sidecar.readText() + "\n")
        assertNotNull(store.find("img-a"))
        assertEquals(4, hasher.calls)
        assertNotNull(store.find("img-a"))
        assertEquals(4, hasher.calls)
    }

    @Test
    fun tamperedMediaIsRejectedAndNeverCached() {
        val root = root()
        val hasher = CountingHasher()
        val store = GeneratedImageStore(root, hasher::hash)
        val original = AmrMediaFixtures.pngBytes(16, 12)
        val file = writeImage(store, root, "img-a", original)
        assertNotNull(store.find("img-a"))
        assertEquals(1, hasher.calls)

        // Same-length tamper that keeps valid PNG magic/dimensions must be re-hashed and rejected.
        val tampered = original.copyOf()
        tampered[tampered.size - 1] = (tampered[tampered.size - 1].toInt() xor 0x01).toByte()
        file.writeBytes(tampered)
        assertTrue(file.setLastModified(file.lastModified() + 2_000L))
        assertNull(store.find("img-a"))
        assertEquals(2, hasher.calls)
        assertNull(store.find("img-a"))
        assertEquals(3, hasher.calls)

        // Restore the valid bytes; a changed length is rejected by the byte-count check.
        file.writeBytes(original)
        assertTrue(file.setLastModified(file.lastModified() + 2_000L))
        assertNotNull(store.find("img-a"))
        assertEquals(4, hasher.calls)
        file.writeBytes(original + byteArrayOf(0))
        assertTrue(file.setLastModified(file.lastModified() + 2_000L))
        assertNull(store.find("img-a"))
        assertEquals(4, hasher.calls)
    }

    @Test
    fun writeSidecarInvalidatesCacheAndReverifiesOnce() {
        val root = root()
        val hasher = CountingHasher()
        val store = GeneratedImageStore(root, hasher::hash)
        val original = AmrMediaFixtures.pngBytes(16, 12)
        val file = writeImage(store, root, "img-a", original)
        assertNotNull(store.find("img-a"))
        assertNotNull(store.find("img-a"))
        assertEquals(1, hasher.calls)

        // Rewriting the sidecar drops the cached verification; the next find re-hashes once.
        store.writeSidecar(file, record("image.png", original))
        assertNotNull(store.find("img-a"))
        assertEquals(2, hasher.calls)
        assertNotNull(store.find("img-a"))
        assertEquals(2, hasher.calls)

        // A mismatched sidecar digest is re-verified and rejected.
        store.writeSidecar(file, record("image.png", original, sha256 = "0".repeat(64)))
        assertNull(store.find("img-a"))
        assertEquals(3, hasher.calls)
        store.writeSidecar(file, record("image.png", original))
        assertNotNull(store.find("img-a"))
        assertEquals(4, hasher.calls)
        assertNotNull(store.find("img-a"))
        assertEquals(4, hasher.calls)

        // A fresh media+sidecar write verifies once, then serves from cache.
        val replacement = AmrMediaFixtures.pngBytes(24, 16)
        file.writeBytes(replacement)
        store.writeSidecar(file, record("image.png", replacement, width = 24, height = 16))
        val stored = store.find("img-a")
        assertNotNull(stored)
        assertEquals(sha(replacement), stored!!.sha256)
        assertEquals(24, stored.width)
        assertEquals(16, stored.height)
        assertEquals(5, hasher.calls)
        assertNotNull(store.find("img-a"))
        assertEquals(5, hasher.calls)
    }

    @Test
    fun missingMediaOrSidecarIsNotServedFromCache() {
        val root = root()
        val hasher = CountingHasher()
        val store = GeneratedImageStore(root, hasher::hash)
        val file = writeImage(store, root, "img-a")
        val sidecar = File(file.parentFile, file.name + ".generation.json")
        assertNotNull(store.find("img-a"))
        assertEquals(1, hasher.calls)

        assertTrue(file.delete())
        assertNull(store.find("img-a"))
        assertEquals(1, hasher.calls)

        file.writeBytes(AmrMediaFixtures.pngBytes(16, 12))
        assertTrue(file.setLastModified(file.lastModified() + 2_000L))
        assertNotNull(store.find("img-a"))
        assertEquals(2, hasher.calls)
        assertTrue(sidecar.delete())
        assertNull(store.find("img-a"))
        assertEquals(2, hasher.calls)
    }
}
