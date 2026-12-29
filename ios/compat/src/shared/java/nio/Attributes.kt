package java.nio.file.attribute

import java.io.File

/** Nanoseconds since 1970. */
class FileTime internal constructor(internal val nanos: Long) {
    fun toMillis(): Long = nanos / 1_000_000
    override fun equals(other: Any?) = other is FileTime && other.nanos == nanos
    override fun hashCode() = nanos.hashCode()

    companion object {
        fun fromMillis(millis: Long) = FileTime(millis * 1_000_000)
    }
}

class BasicFileAttributes internal constructor(private val size: Long, private val modified: Long, private val file: File) {
    fun size() = size
    fun lastModifiedTime() = FileTime(modified)
    val isRegularFile: Boolean get() = file.isFile && !file.isLink
    val isSymbolicLink: Boolean get() = file.isLink
}
