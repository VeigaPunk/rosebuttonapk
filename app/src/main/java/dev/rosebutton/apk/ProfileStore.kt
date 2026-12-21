package dev.rosebutton.apk

import java.io.File
import java.io.IOException

/** The user's shortcut profile text, kept in app-private storage so it survives a restart. */
class ProfileStore(private val file: File) {
    fun read(): String? = try {
        if (file.isFile) file.readText() else null
    } catch (_: IOException) {
        null
    }

    /** Replaces the saved profile; a failed write leaves the previous one intact. */
    fun save(toml: String): Boolean {
        val temp = File(file.path + ".tmp")
        return try {
            temp.writeText(toml)
            temp.renameTo(file)
        } catch (_: IOException) {
            false
        } finally {
            temp.delete()
        }
    }

    fun clear(): Boolean = !file.exists() || file.delete()
}
