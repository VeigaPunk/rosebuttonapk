package org.junit.rules

import java.io.File

class TemporaryFolder {
    val root: File by lazy { File.createTempFile("test", "").also { it.delete(); it.mkdirs() }.canonicalFile }
    fun create() = Unit
    fun newFolder(name: String = "folder"): File = File(root, name).also { it.mkdirs() }
    fun newFile(name: String): File = File(root, name).also { it.createNewFile() }
}
