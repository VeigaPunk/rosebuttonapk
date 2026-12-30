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
import android.util.Log
import dev.rosebutton.apk.bridge.ExternalOpenOps
import dev.rosebutton.apk.bridge.HistoryBackend
import dev.rosebutton.apk.bridge.ImageExportOps
import dev.rosebutton.apk.bridge.SettingsBackend
import dev.rosebutton.apk.bridge.SettingsSecret
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * App-private settings backing store: non-secret values in MODE_PRIVATE SharedPreferences and
 * secrets encrypted with a non-exportable AndroidKeyStore AES-256-GCM key. New ciphertext uses the
 * versioned `v2:<base64(iv||ct)>` envelope with the secret's preference key bound as GCM AAD;
 * legacy `v1:<base64(iv||ct)>` (no AAD) remains readable for backward compatibility. Reads and
 * decryption never create a keystore key (an absent key reads as absent); only encryption may
 * create one. Secrets are never logged, returned or stored in plaintext; write failures fail closed.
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
        val stored = prefs.getString(SettingsSecretEnvelope.secretKey(secret), null) ?: return null
        return try {
            decrypt(secret, stored)
        } catch (_: Throwable) {
            Log.w("Rosebutton", "settings secret unreadable")
            null
        }
    }

    @Synchronized
    override fun writeSecret(secret: SettingsSecret, value: String?) {
        val key = SettingsSecretEnvelope.secretKey(secret)
        val editor = prefs.edit()
        if (value == null) {
            editor.remove(key)
        } else {
            val encrypted = try {
                encrypt(secret, value)
            } catch (_: Throwable) {
                throw IllegalStateException("secret store unavailable")
            }
            editor.putString(key, encrypted)
        }
        if (!editor.commit()) throw IllegalStateException("secret commit failed")
    }

    /** Existing keystore key only; never generates material on a read/decrypt path. */
    private fun loadKey(): SecretKey? {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        return keyStore.getKey(KEY_ALIAS, null) as? SecretKey
    }

    private fun loadOrCreateKey(): SecretKey {
        loadKey()?.let { return it }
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

    private fun encrypt(secret: SettingsSecret, plaintext: String): String =
        SettingsSecretCrypto.encrypt(loadOrCreateKey(), secret, plaintext)

    private fun decrypt(secret: SettingsSecret, stored: String): String? {
        val key = loadKey() ?: return null
        return SettingsSecretCrypto.decrypt(key, secret, stored)
    }

    companion object {
        private const val PREFS_NAME = "rosebutton.settings"
        private const val KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "rosebutton.settings.v1"
    }
}

/**
 * Pure secret-envelope helpers shared by [AndroidSettingsBackend] and JVM tests.
 * `v1:` carries `base64(iv||ct)` without AAD (legacy); `v2:` carries `base64(iv||ct)` whose GCM
 * AAD is the secret's preference key (`secret.<name>`).
 */
internal object SettingsSecretEnvelope {
    const val VERSION_V1 = 1
    const val VERSION_V2 = 2
    const val IV_BYTES = 12
    private const val PREFIX_V1 = "v1:"
    private const val PREFIX_V2 = "v2:"

    class Decoded(val version: Int, val payload: ByteArray)

    fun secretKey(secret: SettingsSecret): String = "secret." + secret.name

    fun aad(secret: SettingsSecret): ByteArray = secretKey(secret).toByteArray(Charsets.UTF_8)

    fun formatVersioned(version: Int, payload: ByteArray): String = when (version) {
        VERSION_V1 -> PREFIX_V1 + Base64.getEncoder().encodeToString(payload)
        VERSION_V2 -> PREFIX_V2 + Base64.getEncoder().encodeToString(payload)
        else -> throw IllegalArgumentException("unknown secret envelope version")
    }

    fun decode(stored: String): Decoded? {
        val version: Int
        val prefix: String
        when {
            stored.startsWith(PREFIX_V2) -> {
                version = VERSION_V2
                prefix = PREFIX_V2
            }
            stored.startsWith(PREFIX_V1) -> {
                version = VERSION_V1
                prefix = PREFIX_V1
            }
            else -> return null
        }
        val raw = try {
            Base64.getDecoder().decode(stored.substring(prefix.length))
        } catch (_: Throwable) {
            return null
        }
        if (raw.size <= IV_BYTES) return null
        return Decoded(version, raw)
    }
}

/** Pure AES-256-GCM secret envelope crypto (key provenance stays in [AndroidSettingsBackend]). */
internal object SettingsSecretCrypto {
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val TAG_BITS = 128

    fun encrypt(key: SecretKey, secret: SettingsSecret, plaintext: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(SettingsSecretEnvelope.aad(secret))
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(iv.size + ciphertext.size)
        iv.copyInto(combined, 0)
        ciphertext.copyInto(combined, iv.size)
        return SettingsSecretEnvelope.formatVersioned(SettingsSecretEnvelope.VERSION_V2, combined)
    }

    fun decrypt(key: SecretKey, secret: SettingsSecret, stored: String): String? {
        val decoded = SettingsSecretEnvelope.decode(stored) ?: return null
        val raw = decoded.payload
        val iv = raw.copyOfRange(0, SettingsSecretEnvelope.IV_BYTES)
        val ciphertext = raw.copyOfRange(SettingsSecretEnvelope.IV_BYTES, raw.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
        if (decoded.version == SettingsSecretEnvelope.VERSION_V2) {
            cipher.updateAAD(SettingsSecretEnvelope.aad(secret))
        }
        val plain = cipher.doFinal(ciphertext)
        return String(plain, Charsets.UTF_8)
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

/** MediaStore MIME used for both the inserted row and the ACTION_SEND intent type. */
internal fun storeMimeFor(mime: String): String = when (mime.trim().lowercase()) {
    "audio/wav" -> "audio/x-wav"
    else -> mime
}

private fun splitExportDisplayName(original: String): Pair<String, String> {
    val dot = original.lastIndexOf('.')
    return if (dot > 0) original.substring(0, dot) to original.substring(dot) else original to ""
}

internal fun suffixedExportDisplayName(original: String, index: Int): String {
    val (stem, ext) = splitExportDisplayName(original)
    return "$stem-$index$ext"
}

/** Returns [original] when free, otherwise `stem-1.ext`, `stem-2.ext`, ... until `exists` is false. */
internal fun uniqueExportDisplayName(original: String, exists: (String) -> Boolean): String {
    if (!exists(original)) return original
    var index = 1
    while (true) {
        val candidate = suffixedExportDisplayName(original, index)
        if (!exists(candidate)) return candidate
        index++
    }
}

/** Resolves a unique display name from queried names; a failed query (null) falls back to suffixing. */
internal fun resolveUniqueExportDisplayName(original: String, existing: Set<String>?): String =
    if (existing == null) suffixedExportDisplayName(original, 1)
    else uniqueExportDisplayName(original) { it in existing }

/** Atomic pending/launching/timed-out arbitration shared by the chooser launch path. */
internal object ShareLaunchGate {
    const val PENDING = 0
    const val LAUNCHING = 1
    const val LAUNCHED = 2
    const val TIMED_OUT = 3

    /**
     * Waits up to [timeoutMs] for a posted chooser launch. A timeout only wins while the launch is
     * still [PENDING]; if the UI thread already claimed [LAUNCHING], wait briefly for its outcome
     * instead of reporting failure and letting the caller delete a row the chooser is using.
     */
    fun awaitOutcome(
        state: AtomicInteger,
        latch: CountDownLatch,
        failure: AtomicReference<Throwable?>,
        timeoutMs: Long = 3000L,
    ): Throwable? {
        val finished = try {
            latch.await(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            false
        }
        if (finished) return failure.get()
        if (state.compareAndSet(PENDING, TIMED_OUT)) {
            latch.countDown()
            return failure.get() ?: IllegalStateException("share intent timeout")
        }
        // The launch won the race; give startActivity a bounded grace period and do not report a
        // failure while it is in flight.
        val completed = try {
            latch.await(1000L, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            false
        }
        return if (completed) failure.get() else null
    }
}

/** Injectable MediaStore/share boundary for [AndroidImageExportOps] (JVM tests use a fake). */
internal interface ExportPlatform {
    fun uniqueDisplayName(original: String, collection: ExportMediaCollection, relativePath: String): String
    fun insertPending(file: File, displayName: String, mime: String, collection: ExportMediaCollection, relativePath: String): String
    /** Stages a copy for the share sheet; defaults to [insertPending]. Platforms that stage in temp delete it once the sheet closes. */
    fun insertShare(file: File, displayName: String, mime: String, collection: ExportMediaCollection, relativePath: String): String =
        insertPending(file, displayName, mime, collection, relativePath)
    fun delete(handle: String)
    /** Launches the share chooser; returns null on success or the failure (exception/timeout). */
    fun launchShare(mediaHandle: String, mime: String): Throwable?
}

/** MediaStore save/share implementation (API 29+, no storage permissions). */
class AndroidImageExportOps internal constructor(private val platform: ExportPlatform) : ImageExportOps {
    constructor(context: Context) : this(AndroidExportPlatform(context))

    override fun save(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
        return try {
            val target = exportCollectionForMime(mime)
            val storedMime = storeMimeFor(mime)
            val mediaName = platform.uniqueDisplayName(file.name, target, target.relativePath)
            val mediaHandle = platform.insertPending(file, mediaName, storedMime, target, target.relativePath)
            val sidecarName = mediaName + ".generation.json"
            val sidecarHandle = try {
                platform.insertPending(
                    sidecarFile, sidecarName, "application/json", ExportMediaCollection.DOWNLOAD,
                    Environment.DIRECTORY_DOWNLOADS + "/rosebutton",
                )
            } catch (t: Throwable) {
                runCatching { platform.delete(mediaHandle) }
                throw t
            }
            mapOf(
                "ok" to true,
                "uri" to mediaHandle,
                "sidecar_uri" to sidecarHandle,
            )
        } catch (_: Throwable) {
            mapOf("ok" to false, "code" to "E_EXPORT", "message" to "could not save media")
        }.toLinkedMap()
    }

    override fun share(id: String, file: File, sidecarFile: File, mime: String): LinkedHashMap<String, Any?> {
        val target = exportCollectionForMime(mime)
        val storedMime = storeMimeFor(mime)
        val mediaHandle = try {
            val mediaName = platform.uniqueDisplayName(file.name, target, target.relativePath)
            platform.insertShare(file, mediaName, storedMime, target, target.relativePath)
        } catch (_: Throwable) {
            return mapOf("ok" to false, "code" to "E_SHARE", "message" to "could not prepare media for sharing").toLinkedMap()
        }
        val failure = try {
            platform.launchShare(mediaHandle, storedMime)
        } catch (t: Throwable) {
            t
        }
        if (failure != null) {
            runCatching { platform.delete(mediaHandle) }
            Log.w("Rosebutton", "share chooser failed: ${failure.javaClass.simpleName}")
            return mapOf("ok" to false, "code" to "E_SHARE", "message" to "could not open share sheet").toLinkedMap()
        }
        return mapOf("ok" to true, "shared" to true).toLinkedMap()
    }

    private fun Map<String, Any?>.toLinkedMap(): LinkedHashMap<String, Any?> = LinkedHashMap(this)
}

private class AndroidExportPlatform(context: Context) : ExportPlatform {
    private val appContext = context.applicationContext
    private val resolver get() = appContext.contentResolver

    private fun collectionUri(collection: ExportMediaCollection): Uri = when (collection) {
        ExportMediaCollection.IMAGE -> MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        ExportMediaCollection.VIDEO -> MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        ExportMediaCollection.AUDIO -> MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        ExportMediaCollection.DOWNLOAD -> MediaStore.Downloads.EXTERNAL_CONTENT_URI
    }

    override fun uniqueDisplayName(original: String, collection: ExportMediaCollection, relativePath: String): String {
        val existing = try {
            queryDisplayNames(collection, relativePath)
        } catch (_: Throwable) {
            null
        }
        return resolveUniqueExportDisplayName(original, existing)
    }

    private fun queryDisplayNames(collection: ExportMediaCollection, relativePath: String): Set<String>? {
        val normalized = relativePath.trimEnd('/')
        val cursor = resolver.query(
            collectionUri(collection),
            arrayOf(MediaStore.MediaColumns.DISPLAY_NAME),
            "${MediaStore.MediaColumns.RELATIVE_PATH} IN (?, ?)",
            arrayOf(normalized, "$normalized/"),
            null,
        ) ?: return null
        val names = HashSet<String>()
        cursor.use {
            val index = it.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME)
            if (index < 0) return null
            while (it.moveToNext()) {
                it.getString(index)?.let(names::add)
            }
        }
        return names
    }

    override fun insertPending(
        file: File,
        displayName: String,
        mime: String,
        collection: ExportMediaCollection,
        relativePath: String,
    ): String {
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(collectionUri(collection), values) ?: throw IOException("insert failed")
        try {
            resolver.openOutputStream(uri)?.use { out ->
                file.inputStream().use { input -> input.copyTo(out, 64 * 1024) }
                out.flush()
            } ?: throw IOException("openOutputStream failed")
            val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            resolver.update(uri, done, null, null)
            return uri.toString()
        } catch (t: Throwable) {
            runCatching { resolver.delete(uri, null, null) }
            throw t
        }
    }

    override fun delete(handle: String) {
        runCatching { resolver.delete(Uri.parse(handle), null, null) }
    }

    override fun launchShare(mediaHandle: String, mime: String): Throwable? {
        val mediaUri = Uri.parse(mediaHandle)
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
        val failure = AtomicReference<Throwable?>(null)
        if (Looper.myLooper() == Looper.getMainLooper()) {
            try {
                appContext.startActivity(chooser)
            } catch (t: Throwable) {
                failure.set(t)
            }
        } else {
            val state = AtomicInteger(ShareLaunchGate.PENDING)
            val latch = CountDownLatch(1)
            val launch = Runnable {
                if (!state.compareAndSet(ShareLaunchGate.PENDING, ShareLaunchGate.LAUNCHING)) {
                    // Timed out before the UI thread could claim the launch; do not start it.
                    latch.countDown()
                    return@Runnable
                }
                try {
                    appContext.startActivity(chooser)
                    state.set(ShareLaunchGate.LAUNCHED)
                } catch (t: Throwable) {
                    failure.set(t)
                    state.set(ShareLaunchGate.LAUNCHED)
                } finally {
                    latch.countDown()
                }
            }
            try {
                Handler(Looper.getMainLooper()).post(launch)
            } catch (t: Throwable) {
                if (state.compareAndSet(ShareLaunchGate.PENDING, ShareLaunchGate.TIMED_OUT)) {
                    failure.set(t)
                    latch.countDown()
                }
            }
            return ShareLaunchGate.awaitOutcome(state, latch, failure)
        }
        return failure.get()
    }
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

/** MediaStore save into public Downloads (API 29+, no storage permission) for the JSONL export bridge. */
fun writeDownloadToDownloads(context: Context, name: String, mime: String, text: String): String {
    val safeName = RosebuttonExport.fileName(name)
        ?: throw IllegalArgumentException("Invalid download file name")
    val safeMime = RosebuttonExport.mimeType(mime) ?: "application/octet-stream"
    val resolver = context.applicationContext.contentResolver
    val relativePath = Environment.DIRECTORY_DOWNLOADS
    val collectionUri = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val existing = runCatching {
        val names = HashSet<String>()
        resolver.query(
            collectionUri,
            arrayOf(MediaStore.MediaColumns.DISPLAY_NAME),
            "${MediaStore.MediaColumns.RELATIVE_PATH} IN (?, ?)",
            arrayOf(relativePath, "$relativePath/"),
            null,
        )?.use { cursor ->
            val index = cursor.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME)
            if (index >= 0) {
                while (cursor.moveToNext()) {
                    cursor.getString(index)?.let { names.add(it) }
                }
            }
        }
        names
    }.getOrNull()
    val displayName = if (existing != null) {
        resolveUniqueExportDisplayName(safeName, existing)
    } else {
        uniqueExportDisplayName(safeName) { candidate ->
            runCatching {
                resolver.query(
                    collectionUri,
                    arrayOf(MediaStore.MediaColumns._ID),
                    "${MediaStore.MediaColumns.DISPLAY_NAME} = ?",
                    arrayOf(candidate),
                    null,
                )?.use { it.count > 0 } == true
            }.getOrDefault(true)
        }
    }
    val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
        put(MediaStore.MediaColumns.MIME_TYPE, safeMime)
        put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = resolver.insert(collectionUri, values) ?: throw IOException("download insert failed")
    try {
        resolver.openOutputStream(uri)?.use { out ->
            out.write(text.toByteArray(Charsets.UTF_8))
            out.flush()
        } ?: throw IOException("openOutputStream failed")
        val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        resolver.update(uri, done, null, null)
        return "Downloads/$displayName"
    } catch (t: Throwable) {
        runCatching { resolver.delete(uri, null, null) }
        throw t
    }
}
