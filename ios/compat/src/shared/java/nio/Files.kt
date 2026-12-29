@file:OptIn(ExperimentalForeignApi::class)

package java.nio.file

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.io.modified
import java.nio.file.attribute.BasicFileAttributes
import kotlinx.cinterop.ExperimentalForeignApi
import platform.posix.EEXIST
import platform.posix.errno

class Path internal constructor(internal val file: File) {
    val parent: Path? get() = file.parentFile?.let(::Path)
    val fileName: Path get() = Path(File(file.name))
    fun resolve(other: String) = Path(file.resolve(other))
    fun toFile() = file
    override fun toString() = file.path
    override fun equals(other: Any?) = other is Path && other.file == file
    override fun hashCode() = file.hashCode()
}

open class FileSystemException(file: String, reason: String) : IOException("$file: $reason")
class FileAlreadyExistsException(file: String) : FileSystemException(file, "already exists")
class AtomicMoveNotSupportedException(file: String) : FileSystemException(file, "cannot be moved at once")
class NoSuchFileException(file: String) : FileSystemException(file, "is not there")

interface OpenOption
interface CopyOption
enum class StandardOpenOption : OpenOption { CREATE, CREATE_NEW, WRITE, TRUNCATE_EXISTING }
enum class StandardCopyOption : CopyOption { REPLACE_EXISTING, ATOMIC_MOVE, COPY_ATTRIBUTES }
enum class LinkOption : OpenOption, CopyOption { NOFOLLOW_LINKS }

object Files {
    fun isSymbolicLink(path: Path): Boolean = path.file.isLink
    fun exists(path: Path, vararg options: LinkOption): Boolean = path.file.exists() || (options.isNotEmpty() && path.file.isLink)
    fun isRegularFile(path: Path): Boolean = path.file.isFile
    fun size(path: Path): Long = path.file.length()

    fun move(from: Path, to: Path, vararg options: CopyOption): Path {
        // An atomic move replaces, as it does on Linux.
        if (options.isEmpty() && exists(to, LinkOption.NOFOLLOW_LINKS)) throw FileAlreadyExistsException("$to")
        if (!from.file.renameTo(to.file)) throw IOException("${from.file.path} could not be moved to ${to.file.path}")
        return to
    }

    fun createLink(link: Path, target: Path): Path {
        if (platform.posix.link(target.file.path, link.file.path) != 0) throw if (errno == EEXIST) FileAlreadyExistsException("$link") else IOException("$link could not be made")
        return link
    }

    fun createSymbolicLink(link: Path, target: Path): Path {
        if (platform.posix.symlink(target.file.path, link.file.path) != 0) throw IOException("${link.file.path} could not be made")
        return link
    }

    fun createDirectories(path: Path): Path {
        path.file.mkdirs()
        if (!path.file.isDirectory) throw FileAlreadyExistsException("$path")
        return path
    }

    fun createTempDirectory(name: String): Path = File.createTempFile(name, "").also { it.delete(); it.mkdirs() }.toPath()
    fun deleteIfExists(path: Path): Boolean = path.file.delete()

    fun newOutputStream(path: Path, vararg options: OpenOption): OutputStream {
        if (StandardOpenOption.CREATE_NEW in options && exists(path, LinkOption.NOFOLLOW_LINKS)) throw FileAlreadyExistsException("$path")
        return FileOutputStream(path.file)
    }

    fun write(path: Path, bytes: ByteArray, vararg options: OpenOption): Path = path.also { newOutputStream(it, *options).use { out -> out.write(bytes) } }

    fun readAttributes(path: Path, @Suppress("UNUSED_PARAMETER") kind: kotlin.reflect.KClass<BasicFileAttributes>, vararg options: LinkOption): BasicFileAttributes =
        path.file.stat(follow = options.isEmpty()) { BasicFileAttributes(it.st_size.toLong(), it.modified(), path.file) } ?: throw NoSuchFileException("$path")

    fun setLastModifiedTime(path: Path, time: java.nio.file.attribute.FileTime): Path = path.also { if (!it.file.setLastModified(time.toMillis())) throw NoSuchFileException("$path") }
    fun getLastModifiedTime(path: Path): java.nio.file.attribute.FileTime = readAttributes(path, BasicFileAttributes::class).lastModifiedTime()
}
