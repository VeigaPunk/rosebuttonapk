package dev.rosebutton.apk

import android.os.Environment
import dev.rosebutton.apk.bridge.SettingsSecret
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator

class GeneratedExportTest {
    @get:Rule
    val temp = TemporaryFolder()

    @Test
    fun exportStoreMimeNormalizesWavOnly() {
        assertEquals("audio/x-wav", storeMimeFor("audio/wav"))
        assertEquals("audio/x-wav", storeMimeFor(" AUDIO/WAV "))
        assertEquals("image/png", storeMimeFor("image/png"))
        assertEquals("application/json", storeMimeFor("application/json"))
    }

    @Test
    fun uniqueExportDisplayNamePreservesFreeOriginalAndSuffixes() {
        assertEquals("image.png", uniqueExportDisplayName("image.png") { false })
        assertEquals("image-1.png", uniqueExportDisplayName("image.png") { it == "image.png" })
        assertEquals(
            "image-2.png",
            uniqueExportDisplayName("image.png") { it == "image.png" || it == "image-1.png" },
        )
        assertEquals("notes-1", uniqueExportDisplayName("notes") { it == "notes" })
        assertEquals("archive.tar-1.gz", uniqueExportDisplayName("archive.tar.gz") { it == "archive.tar.gz" })
        assertEquals(".env-1", uniqueExportDisplayName(".env") { it == ".env" })
    }

    @Test
    fun resolveUniqueExportDisplayNameFallsBackToSuffixingWhenQueryFails() {
        assertEquals("image.png", resolveUniqueExportDisplayName("image.png", emptySet()))
        assertEquals("image.png", resolveUniqueExportDisplayName("image.png", setOf("other.png")))
        assertEquals("image-1.png", resolveUniqueExportDisplayName("image.png", setOf("image.png")))
        assertEquals(
            "image-2.png",
            resolveUniqueExportDisplayName("image.png", setOf("image.png", "image-1.png")),
        )
        assertEquals("image-1.png", resolveUniqueExportDisplayName("image.png", null))
        assertEquals("notes-1", resolveUniqueExportDisplayName("notes", null))
    }

    @Test
    fun repeatedSavesChooseUniqueNamesWithMatchingSidecarsAndPreserveData() {
        val platform = FakeExportPlatform()
        val ops = AndroidImageExportOps(platform)
        val mediaBytes = "media-bytes".toByteArray()
        val media = temp.newFile("image.png").apply { writeBytes(mediaBytes) }
        val sidecar = temp.newFile("abc.generation.json").apply { writeText("{\"id\":\"abc\"}") }

        val first = ops.save("abc", media, sidecar, "image/png")
        val second = ops.save("abc", media, sidecar, "image/png")
        val third = ops.save("abc", media, sidecar, "image/png")

        listOf(first, second, third).forEach { assertEquals(true, it["ok"]) }
        assertEquals(
            listOf("image.png", "image-1.png", "image-2.png"),
            platform.insertions.filter { it.collection == ExportMediaCollection.IMAGE }.map { it.displayName },
        )
        assertEquals(
            listOf(
                "image.png.generation.json",
                "image-1.png.generation.json",
                "image-2.png.generation.json",
            ),
            platform.insertions.filter { it.collection == ExportMediaCollection.DOWNLOAD }.map { it.displayName },
        )
        assertEquals(
            listOf("content://test/1", "content://test/3", "content://test/5"),
            listOf(first["uri"], second["uri"], third["uri"]),
        )
        platform.insertions.filter { it.collection == ExportMediaCollection.IMAGE }.forEach {
            assertArrayEquals(mediaBytes, it.content)
        }
        assertTrue(
            platform.insertions.filter { it.collection == ExportMediaCollection.DOWNLOAD }.all {
                it.relativePath == Environment.DIRECTORY_DOWNLOADS + "/rosebutton" && it.mime == "application/json" &&
                    String(it.content) == "{\"id\":\"abc\"}"
            },
        )
        assertTrue(platform.deleted.isEmpty())
    }

    @Test
    fun repeatedShareUsesUniqueNamesAndRowMimeMatchesIntent() {
        val platform = FakeExportPlatform()
        val ops = AndroidImageExportOps(platform)
        val wav = temp.newFile("clip.wav").apply { writeBytes(byteArrayOf(1, 2, 3)) }
        val sidecar = temp.newFile("clip.generation.json").apply { writeText("{}") }

        val first = ops.share("id", wav, sidecar, "audio/wav")
        val second = ops.share("id", wav, sidecar, "audio/wav")

        assertEquals(true, first["ok"])
        assertEquals(true, second["ok"])
        assertEquals(listOf("clip.wav", "clip-1.wav"), platform.insertions.map { it.displayName })
        assertEquals(listOf("audio/x-wav", "audio/x-wav"), platform.insertions.map { it.mime })
        assertEquals(listOf("audio/x-wav", "audio/x-wav"), platform.shareMimes)
        platform.insertions.forEach {
            assertEquals(ExportMediaCollection.AUDIO, it.collection)
            assertEquals("Music/rosebutton", it.relativePath)
        }
        assertTrue(platform.deleted.isEmpty())
    }

    @Test
    fun shareChooserFailureDeletesInsertedRowAndReturnsEShare() {
        val file = temp.newFile("image.png").apply { writeText("data") }
        val sidecar = temp.newFile("image.generation.json").apply { writeText("{}") }
        val failures = listOf<Throwable>(
            IllegalStateException("share intent timeout"),
            RuntimeException("chooser unavailable"),
        )
        failures.forEach { failure ->
            val platform = FakeExportPlatform().apply { shareFailure = failure }
            val ops = AndroidImageExportOps(platform)

            val result = ops.share("id", file, sidecar, "image/png")

            assertEquals(false, result["ok"])
            assertEquals("E_SHARE", result["code"])
            val handle = platform.insertedHandles.single()
            assertEquals(listOf(handle), platform.deleted)
            assertTrue(platform.insertions.isEmpty())
            assertFalse(result["message"].toString().contains("content://"))
        }
    }

    @Test
    fun shareInsertFailureReturnsEShareWithoutDeleting() {
        val platform = FakeExportPlatform().apply { failOnInsertNumber = 1 }
        val ops = AndroidImageExportOps(platform)
        val file = temp.newFile("image.png").apply { writeText("data") }
        val sidecar = temp.newFile("image.generation.json").apply { writeText("{}") }

        val result = ops.share("id", file, sidecar, "image/png")

        assertEquals(false, result["ok"])
        assertEquals("E_SHARE", result["code"])
        assertTrue(platform.deleted.isEmpty())
    }

    @Test
    fun saveRollsBackMediaRowWhenSidecarInsertFails() {
        val platform = FakeExportPlatform().apply { failOnInsertNumber = 2 }
        val ops = AndroidImageExportOps(platform)
        val file = temp.newFile("image.png").apply { writeText("data") }
        val sidecar = temp.newFile("image.generation.json").apply { writeText("{}") }

        val result = ops.save("id", file, sidecar, "image/png")

        assertEquals(false, result["ok"])
        assertEquals("E_EXPORT", result["code"])
        assertEquals(listOf("content://test/1"), platform.deleted)
        assertTrue(platform.insertions.isEmpty())
    }

    @Test
    fun settingsSecretEnvelopeSupportsV1AndV2Prefixes() {
        val payload = ByteArray(SettingsSecretEnvelope.IV_BYTES + 4) { it.toByte() }
        val v1 = SettingsSecretEnvelope.formatVersioned(SettingsSecretEnvelope.VERSION_V1, payload)
        val v2 = SettingsSecretEnvelope.formatVersioned(SettingsSecretEnvelope.VERSION_V2, payload)

        assertTrue(v1.startsWith("v1:"))
        assertTrue(v2.startsWith("v2:"))
        val decodedV1 = SettingsSecretEnvelope.decode(v1)
        val decodedV2 = SettingsSecretEnvelope.decode(v2)
        assertNotNull(decodedV1)
        assertNotNull(decodedV2)
        assertEquals(SettingsSecretEnvelope.VERSION_V1, decodedV1!!.version)
        assertEquals(SettingsSecretEnvelope.VERSION_V2, decodedV2!!.version)
        assertArrayEquals(payload, decodedV1.payload)
        assertArrayEquals(payload, decodedV2.payload)
        assertArrayEquals(
            "secret.OPEN_DESIGN_API_KEY".toByteArray(Charsets.UTF_8),
            SettingsSecretEnvelope.aad(SettingsSecret.OPEN_DESIGN_API_KEY),
        )
        assertEquals("secret.HOST_RELAY_TOKEN", SettingsSecretEnvelope.secretKey(SettingsSecret.HOST_RELAY_TOKEN))
    }

    @Test
    fun settingsSecretEnvelopeRejectsMalformedInput() {
        assertNull(SettingsSecretEnvelope.decode(""))
        assertNull(SettingsSecretEnvelope.decode("v3:AAAA"))
        assertNull(SettingsSecretEnvelope.decode("v1:"))
        assertNull(SettingsSecretEnvelope.decode("v2:not-base64!!"))
        assertNull(
            SettingsSecretEnvelope.decode(
                SettingsSecretEnvelope.formatVersioned(
                    SettingsSecretEnvelope.VERSION_V2,
                    ByteArray(SettingsSecretEnvelope.IV_BYTES),
                ),
            ),
        )
        try {
            SettingsSecretEnvelope.formatVersioned(3, ByteArray(SettingsSecretEnvelope.IV_BYTES + 1))
            fail("expected IllegalArgumentException")
        } catch (_: IllegalArgumentException) {
        }
    }

    @Test
    fun shareLaunchGateTimeoutOnlyWinsWhilePending() {
        val state = AtomicInteger(ShareLaunchGate.PENDING)
        val latch = CountDownLatch(1)
        val failure = AtomicReference<Throwable?>(null)
        val timedOut = ShareLaunchGate.awaitOutcome(state, latch, failure, timeoutMs = 20L)
        assertEquals(ShareLaunchGate.TIMED_OUT, state.get())
        assertEquals("share intent timeout", timedOut?.message)

        // Launch claimed first, then completed successfully: timeout must not report failure.
        val claimed = AtomicInteger(ShareLaunchGate.LAUNCHING)
        val claimedLatch = CountDownLatch(1)
        val claimedFailure = AtomicReference<Throwable?>(null)
        Thread {
            Thread.sleep(30)
            claimed.set(ShareLaunchGate.LAUNCHED)
            claimedLatch.countDown()
        }.apply { isDaemon = true }.start()
        assertNull(ShareLaunchGate.awaitOutcome(claimed, claimedLatch, claimedFailure, timeoutMs = 10L))
        assertEquals(ShareLaunchGate.LAUNCHED, claimed.get())

        // Launch claimed first, then failed: the actual launch failure is returned.
        val failing = AtomicInteger(ShareLaunchGate.LAUNCHING)
        val failingLatch = CountDownLatch(1)
        val failingFailure = AtomicReference<Throwable?>(null)
        val boom = IOException("chooser failed")
        Thread {
            Thread.sleep(30)
            failingFailure.set(boom)
            failingLatch.countDown()
        }.apply { isDaemon = true }.start()
        assertEquals(boom, ShareLaunchGate.awaitOutcome(failing, failingLatch, failingFailure, timeoutMs = 10L))
    }

    @Test
    fun settingsSecretCryptoWritesV2WithAadBinding() {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val encoded = SettingsSecretCrypto.encrypt(key, SettingsSecret.OPEN_DESIGN_API_KEY, "sk-test-secret")

        assertTrue(encoded.startsWith("v2:"))
        assertFalse(encoded.contains("sk-test-secret"))
        assertEquals("sk-test-secret", SettingsSecretCrypto.decrypt(key, SettingsSecret.OPEN_DESIGN_API_KEY, encoded))

        try {
            SettingsSecretCrypto.decrypt(key, SettingsSecret.HOST_RELAY_TOKEN, encoded)
            fail("expected secret name AAD mismatch to fail")
        } catch (_: GeneralSecurityException) {
        }

        val decoded = SettingsSecretEnvelope.decode(encoded)!!
        val relabeledV1 = SettingsSecretEnvelope.formatVersioned(
            SettingsSecretEnvelope.VERSION_V1,
            decoded.payload,
        )
        try {
            SettingsSecretCrypto.decrypt(key, SettingsSecret.OPEN_DESIGN_API_KEY, relabeledV1)
            fail("expected v2 ciphertext to require AAD")
        } catch (_: GeneralSecurityException) {
        }
    }

    @Test
    fun settingsSecretCryptoReadsLegacyV1WithoutAad() {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv
        val ciphertext = cipher.doFinal("relay-token".toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + ciphertext.size)
        iv.copyInto(combined, 0)
        ciphertext.copyInto(combined, iv.size)
        val legacy = SettingsSecretEnvelope.formatVersioned(SettingsSecretEnvelope.VERSION_V1, combined)

        assertEquals(
            "relay-token",
            SettingsSecretCrypto.decrypt(key, SettingsSecret.HOST_RELAY_TOKEN, legacy),
        )
        assertNull(SettingsSecretCrypto.decrypt(key, SettingsSecret.HOST_RELAY_TOKEN, "garbage"))
    }

    private class FakeExportPlatform : ExportPlatform {
        data class Insertion(
            val handle: String,
            val displayName: String,
            val mime: String,
            val collection: ExportMediaCollection,
            val relativePath: String,
            val content: ByteArray,
        )

        val insertions = mutableListOf<Insertion>()
        val insertedHandles = mutableListOf<String>()
        val deleted = mutableListOf<String>()
        val shareMimes = mutableListOf<String>()
        var failOnInsertNumber: Int? = null
        var shareFailure: Throwable? = null

        private val namesByLocation = mutableMapOf<Pair<ExportMediaCollection, String>, MutableSet<String>>()
        private var nextHandle = 0

        override fun uniqueDisplayName(
            original: String,
            collection: ExportMediaCollection,
            relativePath: String,
        ): String = resolveUniqueExportDisplayName(original, namesByLocation[collection to relativePath] ?: emptySet())

        override fun insertPending(
            file: File,
            displayName: String,
            mime: String,
            collection: ExportMediaCollection,
            relativePath: String,
        ): String {
            if (failOnInsertNumber != null && insertions.size + 1 == failOnInsertNumber) {
                throw IOException("insert failed")
            }
            val handle = "content://test/${++nextHandle}"
            insertedHandles += handle
            insertions += Insertion(handle, displayName, mime, collection, relativePath, file.readBytes())
            namesByLocation.getOrPut(collection to relativePath) { mutableSetOf() }.add(displayName)
            return handle
        }

        override fun delete(handle: String) {
            deleted += handle
            val insertion = insertions.firstOrNull { it.handle == handle } ?: return
            namesByLocation[insertion.collection to insertion.relativePath]?.remove(insertion.displayName)
            insertions.removeAll { it.handle == handle }
        }

        override fun launchShare(mediaHandle: String, mime: String): Throwable? {
            shareMimes += mime
            return shareFailure
        }
    }
}
