package android.content

import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream

/** The folders and the version of the app. [shownFiles] is the one that the Files app shows. */
class Context(val filesDir: File, private val assetFolder: File, val shownFiles: File, val version: String) {
    val applicationContext: Context get() = this
    val assets = Assets()

    inner class Assets {
        fun open(name: String): InputStream = File(assetFolder, name).let { if (it.isFile) it.inputStream() else throw FileNotFoundException(name) }
    }
}
