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

class GeneratedMediaStoreTest {
    private val dirs = ArrayList<File>()

    @After
    fun cleanup() {
        dirs.forEach { runCatching { it.deleteRecursively() } }
    }

    private fun root(): File {
        val dir = File("build/generated-media-store-test", UUID.randomUUID().toString())
        dir.mkdirs()
        dirs.add(dir)
        return dir
    }

    private fun sha(bytes: ByteArray): String =
        OpenDesignHashes.hex(MessageDigest.getInstance("SHA-256").digest(bytes))

    private fun writeMedia(
        store: GeneratedImageStore,
        root: File,
        id: String,
        storeKind: String,
        fileName: String,
        bytes: ByteArray,
        width: Int? = null,
        height: Int? = null,
        duration: Double? = null,
        kindForSidecar: String = storeKind,
        role: String = "clip",
        platform: String? = "youtube",
    ): File {
        val dir = File(root, id).apply { mkdirs() }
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
                kind = kindForSidecar,
                durationSeconds = duration,
            ),
        )
        store.writeSidecar(file, record)
        return file
    }

    @Test
    fun storeValidatesAllFourKindsAndReturnsKindAwareMetadata() {
        val root = root()
        val store = GeneratedImageStore(root)

        writeMedia(store, root, "img-1", "image", "image.png", AmrMediaFixtures.pngBytes(32, 24), 32, 24, role = "cover")
        writeMedia(store, root, "vid-1", "video", "video.mp4", AmrMediaFixtures.mp4Bytes(1920, 1080, 5), 1920, 1080, 5.0)
        writeMedia(store, root, "aud-1", "audio", "audio.wav", AmrMediaFixtures.wavBytes(1.0), null, null, 1.0, role = "audio", platform = "tiktok")
        writeMedia(store, root, "ast-1", "asset", "asset.glb", AmrMediaFixtures.glbBytes(), null, null, null, role = "3d", platform = null)

        val image = store.find("img-1")
        assertNotNull(image)
        assertEquals("image", image!!.kind)
        assertEquals("image/png", image.mime)
        assertEquals(32, image.width)
        assertEquals(24, image.height)

        val video = store.find("vid-1")
        assertNotNull(video)
        assertEquals("video", video!!.kind)
        assertEquals("video/mp4", video.mime)
        assertEquals(1920, video.width)
        assertEquals(1080, video.height)
        assertEquals(5.0, video.durationSeconds!!, 0.01)

        val audio = store.find("aud-1")
        assertNotNull(audio)
        assertEquals("audio", audio!!.kind)
        assertEquals("audio/wav", audio.mime)
        assertEquals(1.0, audio.durationSeconds!!, 0.05)
        assertEquals("audio", audio.sidecar["role"])
        assertEquals("tiktok", audio.sidecar["platform"])

        val asset = store.find("ast-1")
        assertNotNull(asset)
        assertEquals("asset", asset!!.kind)
        assertEquals("model/gltf-binary", asset.mime)

        val list = store.list()
        assertEquals(setOf("img-1", "vid-1", "aud-1", "ast-1"), list.map { it.id }.toSet())
        val meta = store.metaMap(video)
        assertEquals("video", meta["kind"])
        assertEquals(5.0, meta["duration_seconds"] as Double, 0.01)
        val assetMap = store.assetMap(audio)
        assertEquals("audio", assetMap["kind"])
        assertEquals(1.0, assetMap["duration_seconds"] as Double, 0.05)
    }

    @Test
    fun storeRejectsKindPrefixMismatchBadMagicShaAndDuration() {
        val root = root()
        val store = GeneratedImageStore(root)

        // Sidecar kind must match the filename prefix.
        writeMedia(store, root, "bad-prefix", "video", "image.png", AmrMediaFixtures.pngBytes(), 16, 12, kindForSidecar = "video")
        assertNull(store.find("bad-prefix"))

        // Bytes/sha mismatch.
        val file = writeMedia(store, root, "bad-sha", "audio", "audio.wav", AmrMediaFixtures.wavBytes(1.0), null, null, 1.0, role = "audio")
        file.writeBytes(AmrMediaFixtures.wavBytes(2.0))
        assertNull(store.find("bad-sha"))

        // Wrong magic for the declared extension/kind.
        writeMedia(store, root, "bad-magic", "audio", "audio.wav", AmrMediaFixtures.mp3Bytes(), null, null, null, role = "audio")
        assertNull(store.find("bad-magic"))
        writeMedia(store, root, "bad-video", "video", "video.mp4", AmrMediaFixtures.pngBytes(), null, null, null)
        assertNull(store.find("bad-video"))

        // Video duration mismatch beyond tolerance.
        writeMedia(store, root, "bad-duration", "video", "video.mp4", AmrMediaFixtures.mp4Bytes(640, 360, 5), 640, 360, 9.0)
        assertNull(store.find("bad-duration"))
    }

    @Test
    fun rangeParsingSupportsPartialSuffixOpenEndedAnd416() {
        assertEquals(GeneratedRangeResult(200, 0, 99, 100), GeneratedMediaRoute.parseRange(null, 100))
        assertEquals(GeneratedRangeResult(200, 0, 99, 100), GeneratedMediaRoute.parseRange("", 100))
        assertEquals(GeneratedRangeResult(206, 0, 9, 10), GeneratedMediaRoute.parseRange("bytes=0-9", 100))
        assertEquals(GeneratedRangeResult(206, 10, 99, 90), GeneratedMediaRoute.parseRange("bytes=10-", 100))
        assertEquals(GeneratedRangeResult(206, 90, 99, 10), GeneratedMediaRoute.parseRange("bytes=-10", 100))
        assertEquals(GeneratedRangeResult(206, 90, 99, 10), GeneratedMediaRoute.parseRange("bytes=90-200", 100))
        assertEquals(416, GeneratedMediaRoute.parseRange("bytes=100-101", 100).status)
        assertEquals(416, GeneratedMediaRoute.parseRange("bytes=10-5", 100).status)
        assertEquals(416, GeneratedMediaRoute.parseRange("items=0-1", 100).status)
        assertEquals(416, GeneratedMediaRoute.parseRange("bytes=0-1,4-5", 100).status)
        assertEquals(416, GeneratedMediaRoute.parseRange("bytes=abc", 100).status)
        assertEquals(416, GeneratedMediaRoute.parseRange("bytes=-0", 100).status)
        assertEquals(416, GeneratedMediaRoute.parseRange("bytes=0-1", 0).status)
        assertTrue(GeneratedMediaRoute.supportsRange("video/mp4"))
        assertTrue(GeneratedMediaRoute.supportsRange("audio/wav"))
        assertFalse(GeneratedMediaRoute.supportsRange("image/png"))
        assertEquals(200, GeneratedMediaRoute.resolve("https://appassets.androidplatform.net/opendesign/generated/abc", "GET").status)
        assertEquals("https://appassets.androidplatform.net/opendesign/generated/abc", GeneratedMediaRoute.publicUrl("abc"))
    }

    @Test
    fun mimeAndExtensionMapsCoverEveryKind() {
        assertEquals("image/png", GeneratedImageStore.mimeForFileName("image.png"))
        assertEquals("video/mp4", GeneratedImageStore.mimeForFileName("video.mp4"))
        assertEquals("video/quicktime", GeneratedImageStore.mimeForFileName("video.mov"))
        assertEquals("video/webm", GeneratedImageStore.mimeForFileName("video.webm"))
        assertEquals("audio/wav", GeneratedImageStore.mimeForFileName("audio.wav"))
        assertEquals("audio/mpeg", GeneratedImageStore.mimeForFileName("audio.mp3"))
        assertEquals("audio/ogg", GeneratedImageStore.mimeForFileName("audio.ogg"))
        assertEquals("audio/aac", GeneratedImageStore.mimeForFileName("audio.aac"))
        assertEquals("audio/flac", GeneratedImageStore.mimeForFileName("audio.flac"))
        assertEquals("model/gltf-binary", GeneratedImageStore.mimeForFileName("asset.glb"))
        assertEquals("model/gltf+json", GeneratedImageStore.mimeForFileName("asset.gltf"))
        assertEquals("model/obj", GeneratedImageStore.mimeForFileName("asset.obj"))
        assertEquals("model/fbx", GeneratedImageStore.mimeForFileName("asset.fbx"))
        assertEquals("model/stl", GeneratedImageStore.mimeForFileName("asset.stl"))
        assertEquals("model/vnd.usdz+zip", GeneratedImageStore.mimeForFileName("asset.usdz"))
        assertEquals("mp4", GeneratedImageStore.extensionForMime("video/mp4"))
        assertEquals("wav", GeneratedImageStore.extensionForMime("audio/wav"))
        assertEquals("glb", GeneratedImageStore.extensionForMime("model/gltf-binary"))
        assertNull(GeneratedImageStore.mimeForFileName("unknown.xyz"))
        assertNull(GeneratedImageStore.extensionForMime("application/x-unknown"))
    }

    @Test
    fun mediaSniffingRecognizesEveryContractMagic() {
        assertEquals("video/mp4", OpenDesignMedia.sniffMime(AmrMediaFixtures.mp4Bytes()))
        assertEquals("video/webm", OpenDesignMedia.sniffMime(byteArrayOf(0x1A, 0x45, 0xDF.toByte(), 0xA3.toByte()) + ByteArray(8)))
        assertEquals("audio/wav", OpenDesignMedia.sniffMime(AmrMediaFixtures.wavBytes()))
        assertEquals("audio/mpeg", OpenDesignMedia.sniffMime(AmrMediaFixtures.mp3Bytes()))
        assertEquals("audio/ogg", OpenDesignMedia.sniffMime(AmrMediaFixtures.oggBytes()))
        assertEquals("audio/flac", OpenDesignMedia.sniffMime(AmrMediaFixtures.flacPrefix()))
        assertEquals("audio/aac", OpenDesignMedia.sniffMime(AmrMediaFixtures.aacBytes()))
        assertEquals("model/gltf-binary", OpenDesignMedia.sniffMime(AmrMediaFixtures.glbBytes()))
        assertEquals("model/gltf+json", OpenDesignMedia.sniffMime(AmrMediaFixtures.gltfBytes()))
        assertEquals("model/obj", OpenDesignMedia.sniffMime(AmrMediaFixtures.objBytes()))
        assertEquals("model/fbx", OpenDesignMedia.sniffMime(AmrMediaFixtures.fbxBytes()))
        assertEquals("model/stl", OpenDesignMedia.sniffMime(AmrMediaFixtures.stlBytes()))
        assertEquals("model/vnd.usdz+zip", OpenDesignMedia.sniffMime(AmrMediaFixtures.usdzBytes()))
    }
}
