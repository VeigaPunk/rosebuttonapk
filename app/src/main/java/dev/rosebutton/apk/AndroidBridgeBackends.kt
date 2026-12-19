package dev.rosebutton.apk

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import dev.rosebutton.apk.bridge.ExternalOpenOps
import dev.rosebutton.apk.bridge.HistoryBackend
import dev.rosebutton.apk.bridge.ImageExportOps
import dev.rosebutton.apk.bridge.SettingsBackend
import dev.rosebutton.apk.bridge.SettingsSecret
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * App-private settings backing store: non-secret values in MODE_PRIVATE SharedPreferences and
 * secrets encrypted with a non-exportable AndroidKeyStore AES-256-GCM key (`v1:<base64(iv||ct)>`).
 * Secrets are never logged, returned or stored in plaintext; write failures fail closed.
 */
class AndroidSettingsBackend(context: Context) : SettingsBackend {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    override fun read(key: String): String? = prefs.getString(key, null)

    @Synchronized
    override fun write(key: String, value: String?) {
        val editor = prefs.edit()
        if (value == null) editor.remove(key) else editor.putString(key, value)
        if (!editor.commit()) throw IllegalStateException("settings commit failed")
    }

    @Synchronized
    override fun readSecret(secret: SettingsSecret): String? {
        val stored = prefs.getString(secretKey(secret), null) ?: return null
        return try {
            decrypt(stored)
        } catch (_: Throwable) {
            Log.w("Rosebutton", "settings secret unreadable")
            null
        }
    }

    @Synchronized
    override fun writeSecret(secret: SettingsSecret, value: String?) {
        val key = secretKey(secret)
        val editor = prefs.edit()
        if (value == null) {
            editor.remove(key)
        } else {
            val encrypted = try {
                encrypt(value)
            } catch (_: Throwable) {
                throw IllegalStateException("secret store unavailable")
            }
            editor.putString(key, encrypted)
        }
        if (!editor.commit()) throw IllegalStateException("secret commit failed")
    }

    private fun secretKey(secret: SettingsSecret): String = "secret." + secret.name

    private fun loadOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null)
        if (existing is SecretKey) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(false)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun encrypt(plaintext: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, loadOrCreateKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + ciphertext.size)
        iv.copyInto(combined, 0)
        ciphertext.copyInto(combined, iv.size)
        return PREFIX + Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    private fun decrypt(stored: String): String? {
        if (!stored.startsWith(PREFIX)) return null
        val raw = try {
            Base64.decode(stored.substring(PREFIX.length), Base64.NO_WRAP)
        } catch (_: Throwable) {
            return null
        }
        if (raw.size <= IV_BYTES) return null
        val iv = raw.copyOfRange(0, IV_BYTES)
        val ciphertext = raw.copyOfRange(IV_BYTES, raw.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, loadOrCreateKey(), GCMParameterSpec(128, iv))
        val plain = cipher.doFinal(ciphertext)
        return String(plain, Charsets.UTF_8)
    }

    companion object {
        private const val PREFS_NAME = "rosebutton.settings"
        private const val KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "rosebutton.settings.v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val PREFIX = "v1:"
        private const val IV_BYTES = 12
    }
}

/** App-private self-improvement history document storage (never backed up/transferred). */
class AndroidHistoryBackend(context: Context) : HistoryBackend {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    override fun read(): String? = prefs.getString(KEY_HISTORY, null)

    @Synchronized
    override fun write(json: String?) {
        val editor = prefs.edit()
        if (json == null) editor.remove(KEY_HISTORY) else editor.putString(KEY_HISTORY, json)
        if (!editor.commit()) throw IllegalStateException("history commit failed")
    }

    companion object {
        private const val PREFS_NAME = "rosebutton.selfimprove"
        private const val KEY_HISTORY = "history.v1"
    }
}

/** MediaStore collection + top-level directory selected from a file MIME. */
enum class ExportMediaCollection(val relativePath: String) {
    IMAGE("Pictures/rosebutton"),
    VIDEO("Movies/rosebutton"),
    AUDIO("Music/rosebutton"),
    DOWNLOAD("Download/rosebutton"),
}

fun exportCollectionForMime(mime: String): ExportMediaCollection = when (mime.substringBefore('/').trim().lowercase()) {
    "image" -> ExportMediaCollection.IMAGE
    "video" -> ExportMediaCollection.VIDEO
    "audio" -> ExportMediaCollection.AUDIO
    else -> ExportMediaCollection.DOWNLOAD
}

/** MediaStore save/share implementation (API 29+, no storage permissions). */
class AndroidImageExportOps(private val context: Context) : ImageExportOps {
    private val resolver get() = context.applicationContext.contentResolver

    private fun collectionFor(collection: ExportMediaCollection): Uri = when (collection) {
        ExportMediaCollection.IMAGE -> MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        ExportMediaCollection.VIDEO -> MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        ExportMediaCollection.AUDIO -> MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        ExportMediaCollection.DOWNLOAD -> MediaStore.Downloads.EXTERNAL_CONTENT_URI
    }

    private fun storeMimeFor(mime: String): String = when (mime.trim().lowercase()) {
        "audio/wav" -> "audio/x-wav"
        else -> mime
    }

    override fun save(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
        return try {
            val target = exportCollectionForMime(mime)
            val mediaUri = insertPending(file, storeMimeFor(mime), collectionFor(target), target.relativePath)
            val sidecarUri = try {
                insertPending(
                    sidecarFile, "application/json", MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    Environment.DIRECTORY_DOWNLOADS + "/rosebutton",
                )
            } catch (t: Throwable) {
                runCatching { resolver.delete(mediaUri, null, null) }
                throw t
            }
            mapOf(
                "ok" to true,
                "uri" to mediaUri.toString(),
                "sidecar_uri" to sidecarUri.toString(),
            )
        } catch (_: Throwable) {
            mapOf("ok" to false, "code" to "E_EXPORT", "message" to "could not save media")
        }.toLinkedMap()
    }

    override fun share(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
        val target = exportCollectionForMime(mime)
        val mediaUri = try {
            insertPending(file, storeMimeFor(mime), collectionFor(target), target.relativePath)
        } catch (_: Throwable) {
            return mapOf("ok" to false, "code" to "E_SHARE", "message" to "could not prepare media for sharing").toLinkedMap()
        }
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, mediaUri)
            clipData = ClipData.newUri(resolver, "generated media", mediaUri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(send, "Share media").apply {
            clipData = send.clipData
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        var failure: Throwable? = null
        if (Looper.myLooper() == Looper.getMainLooper()) {
            failure = try {
                context.applicationContext.startActivity(chooser)
                null
            } catch (t: Throwable) {
                t
            }
        } else {
            val latch = CountDownLatch(1)
            Handler(Looper.getMainLooper()).post {
                try {
                    context.applicationContext.startActivity(chooser)
                } catch (t: Throwable) {
                    failure = t
                } finally {
                    latch.countDown()
                }
            }
            val finished = try {
                latch.await(3, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                false
            }
            if (!finished && failure == null) failure = IllegalStateException("share intent timeout")
        }
        if (failure != null) {
            Log.w("Rosebutton", "share chooser failed: ${failure!!.javaClass.simpleName}")
            return mapOf("ok" to false, "code" to "E_SHARE", "message" to "could not open share sheet").toLinkedMap()
        }
        return mapOf("ok" to true, "shared" to true).toLinkedMap()
    }

    private fun insertPending(file: File, mime: String, collection: Uri, relativePath: String): Uri {
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(collection, values) ?: throw IOException("insert failed")
        try {
            resolver.openOutputStream(uri)?.use { out ->
                file.inputStream().use { input -> input.copyTo(out, 64 * 1024) }
                out.flush()
            } ?: throw IOException("openOutputStream failed")
            val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            resolver.update(uri, done, null, null)
            return uri
        } catch (t: Throwable) {
            runCatching { resolver.delete(uri, null, null) }
            throw t
        }
    }

    private fun Map<String, Any?>.toLinkedMap(): LinkedHashMap<String, Any?> = LinkedHashMap(this)
}

/** System-browser ACTION_VIEW for the allowlisted external ids (never loads remote pages in WebView). */
class AndroidExternalOpenOps(private val context: Context) : ExternalOpenOps {
    override fun open(url: String): LinkedHashMap<String, Any?> {
        if (!(url.startsWith("https://") || url.startsWith("http://"))) {
            return LinkedHashMap(mapOf("ok" to false, "code" to "E_ARGUMENT", "message" to "invalid external url"))
        }
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.applicationContext.startActivity(intent)
            LinkedHashMap(mapOf("ok" to true))
        } catch (_: ActivityNotFoundException) {
            LinkedHashMap(mapOf("ok" to false, "code" to "E_NO_BROWSER", "message" to "no browser available"))
        } catch (_: Throwable) {
            LinkedHashMap(mapOf("ok" to false, "code" to "E_NO_BROWSER", "message" to "no browser available"))
        }
    }
}
