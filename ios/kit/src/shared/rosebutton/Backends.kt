package dev.rosebutton.apk

import android.content.Context
import dev.rosebutton.apk.bridge.Hex
import dev.rosebutton.apk.bridge.HistoryBackend
import dev.rosebutton.apk.bridge.SettingsBackend
import dev.rosebutton.apk.bridge.SettingsSecret
import java.io.File
import java.io.IOException
import opd.jvm.Sealer
import opd.jvm.synchronized
import org.json.JSONObject

/** Texts by name in one file, in the place of Android's `SharedPreferences`. */
private class Kept(private val file: File) {
    private fun all(): JSONObject = try {
        if (file.isFile) JSONObject(file.readText()) else JSONObject()
    } catch (_: Exception) {
        JSONObject()
    }

    fun get(name: String): String? = synchronized(this) { all().opt(name) as? String }

    fun set(name: String, value: String?) = synchronized(this) {
        val next = File(file.path + ".tmp")
        try {
            next.writeText(all().put(name, value).toString())
            if (!next.renameTo(file)) throw IOException("rename")
        } catch (_: IOException) {
            next.delete()
            throw IllegalStateException("settings commit failed")
        }
    }
}

/** Settings in a file of the app's own; secrets in it are sealed with a key from the Keychain and bound to their name. */
class AndroidSettingsBackend(context: Context) : SettingsBackend {
    private val kept = Kept(File(context.filesDir, "settings.json"))

    override fun read(key: String): String? = kept.get(key)
    override fun write(key: String, value: String?) = kept.set(key, value)

    override fun readSecret(secret: SettingsSecret): String? {
        val sealed = kept.get(SettingsSecretEnvelope.secretKey(secret)) ?: return null
        return sealer(secret)?.open(sealed)
    }

    override fun writeSecret(secret: SettingsSecret, value: String?) {
        val sealed = value?.let { (sealer(secret) ?: throw IllegalStateException("secret store unavailable")).seal(it) }
        kept.set(SettingsSecretEnvelope.secretKey(secret), sealed)
    }

    private fun sealer(secret: SettingsSecret) = phone.masterKey()?.let(Hex::parse)?.let { Sealer(it, "rosebutton " + SettingsSecretEnvelope.secretKey(secret)) }
}

class AndroidHistoryBackend(context: Context) : HistoryBackend {
    private val kept = Kept(File(context.filesDir, "history.json"))
    override fun read(): String? = kept.get("history.v1")
    override fun write(json: String?) = kept.set("history.v1", json)
}

/** Saves into the app's folder in the Files app, with Android's folder names inside it. */
internal class FilesExportPlatform(private val context: Context) : ExportPlatform {
    override fun uniqueDisplayName(original: String, collection: ExportMediaCollection, relativePath: String): String =
        resolveUniqueExportDisplayName(original, File(context.shownFiles, relativePath).list().orEmpty().toSet())

    override fun insertPending(file: File, displayName: String, mime: String, collection: ExportMediaCollection, relativePath: String): String {
        val folder = File(context.shownFiles, relativePath).also { it.mkdirs() }
        val part = File(folder, ".$displayName.part")
        try {
            file.copyTo(part, overwrite = true)
            val done = File(folder, displayName)
            if (!part.renameTo(done)) throw IOException("rename failed")
            return done.path
        } finally {
            part.delete()
        }
    }

    /** Stages in a temp folder of its own, never in the Files app. PhoneSide.share deletes it when the sheet closes. */
    override fun insertShare(file: File, displayName: String, mime: String, collection: ExportMediaCollection, relativePath: String): String {
        val mark = File.createTempFile(SHARE_FOLDER_PREFIX, "")
        mark.delete()
        val folder = File(mark.path)
        if (!folder.mkdirs()) throw IOException("share folder failed")
        try {
            val out = File(folder, displayName)
            file.copyTo(out, overwrite = true)
            return out.path
        } catch (t: Throwable) {
            folder.deleteRecursively()
            throw t
        }
    }

    override fun delete(handle: String) {
        val file = File(handle)
        file.delete()
        // When the sheet never opened, PhoneSide's completion handler never runs, so drop the temp folder here.
        val folder = file.parentFile
        if (folder != null && folder.name.startsWith(SHARE_FOLDER_PREFIX)) folder.deleteRecursively()
    }

    override fun launchShare(mediaHandle: String, mime: String): Throwable? = phone.share(mediaHandle)?.let(::IllegalStateException)

    private companion object {
        const val SHARE_FOLDER_PREFIX = "rosebutton-share-"
    }
}

/** The iPhone's browser for the allowlisted external ids. */
class AndroidExternalOpenOps(@Suppress("UNUSED_PARAMETER") context: Context) : dev.rosebutton.apk.bridge.ExternalOpenOps {
    override fun open(url: String): LinkedHashMap<String, Any?> = when {
        !url.startsWith("https://") && !url.startsWith("http://") -> linkedMapOf("ok" to false, "code" to "E_ARGUMENT", "message" to "invalid external url")
        phone.open(url) -> linkedMapOf("ok" to true)
        else -> linkedMapOf("ok" to false, "code" to "E_NO_BROWSER", "message" to "no browser available")
    }
}
