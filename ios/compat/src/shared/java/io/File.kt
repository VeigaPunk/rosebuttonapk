@file:OptIn(ExperimentalForeignApi::class)

package java.io

import kotlinx.cinterop.ByteVar
import kotlinx.cinterop.CPointer
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.alloc
import kotlinx.cinterop.allocArray
import kotlinx.cinterop.get
import kotlinx.cinterop.convert
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.pointed
import kotlinx.cinterop.ptr
import kotlinx.cinterop.toKString
import kotlinx.cinterop.usePinned
import platform.posix.EEXIST
import platform.posix.F_OK
import platform.posix.R_OK
import platform.posix.SEEK_SET
import platform.posix.S_IFDIR
import platform.posix.S_IFLNK
import platform.posix.S_IFMT
import platform.posix.S_IFREG
import platform.posix.access
import platform.posix.closedir
import platform.posix.errno
import platform.posix.free
import platform.posix.lstat
import platform.posix.mkdir
import platform.posix.opendir
import platform.posix.readdir
import platform.posix.realpath
import platform.posix.remove
import platform.posix.rename
import platform.posix.stat
import platform.posix.strerror

/** `java.io.File` on top of the C library, with the members Kotlin adds to it on the JVM. */
class File(path: String) : Comparable<File> {
    constructor(parent: File?, child: String) : this(if (parent == null || parent.path.isEmpty()) child else parent.path + "/" + child)
    constructor(parent: String?, child: String) : this(parent?.let(::File), child)

    val path: String = path.replace(Regex("/+"), "/").let { if (it.length > 1) it.trimEnd('/') else it }

    val name: String get() = path.substringAfterLast('/')
    val nameWithoutExtension: String get() = name.substringBeforeLast('.')
    val extension: String get() = name.substringAfterLast('.', "")
    val parent: String? get() = when {
        '/' !in path || path == "/" -> null
        else -> path.substringBeforeLast('/').ifEmpty { "/" }
    }
    val parentFile: File? get() = parent?.let(::File)
    val isAbsolute: Boolean get() = path.startsWith('/')
    val absolutePath: String get() = absoluteFile.path
    val absoluteFile: File get() = if (isAbsolute) this else File(File("."), path).canonicalFile
    val invariantSeparatorsPath: String get() = path

    /** Follows links and drops `..`; the part of the path that does not exist yet stays as written. */
    val canonicalFile: File get() {
        realpath(path.ifEmpty { "." }, null)?.let { found ->
            val real = found.toKString()
            free(found)
            return File(real)
        }
        val above = (parentFile ?: File(".")).canonicalFile
        return when (name) {
            "." -> above
            ".." -> above.parentFile ?: above
            else -> File(above, name)
        }
    }
    val canonicalPath: String get() = canonicalFile.path

    internal fun <T> stat(follow: Boolean = true, read: (stat) -> T): T? = memScoped {
        val found = alloc<stat>()
        val result = if (follow) stat(path, found.ptr) else lstat(path, found.ptr)
        if (result == 0) read(found) else null
    }

    private fun kind(follow: Boolean = true): Int = stat(follow) { it.st_mode.toInt() and S_IFMT.toInt() } ?: 0

    val isFile: Boolean get() = kind() == S_IFREG.toInt()
    val isDirectory: Boolean get() = kind() == S_IFDIR.toInt()
    internal val isLink: Boolean get() = kind(follow = false) == S_IFLNK.toInt()

    fun exists(): Boolean = access(path, F_OK) == 0
    fun canRead(): Boolean = access(path, R_OK) == 0
    fun length(): Long = stat { it.st_size.toLong() } ?: 0
    fun lastModified(): Long = stat { it.modifiedMillis() } ?: 0

    fun setLastModified(millis: Long): Boolean = memScoped {
        val times = allocArray<platform.posix.timeval>(2)
        for (at in 0..1) {
            times[at].tv_sec = (millis / 1000).convert()
            times[at].tv_usec = (millis % 1000 * 1000).convert()
        }
        platform.posix.utimes(path, times) == 0
    }

    fun mkdir(): Boolean = mkdir(path, 0x1C0.convert()) == 0

    fun mkdirs(): Boolean {
        if (exists()) return false
        if (mkdir()) return true
        val above = parentFile ?: return false
        above.mkdirs()
        return mkdir() || (errno == EEXIST && isDirectory)
    }

    fun createNewFile(): Boolean {
        if (exists()) return false
        FileOutputStream(this, append = true).close()
        return true
    }

    fun delete(): Boolean = remove(path) == 0
    fun renameTo(to: File): Boolean = rename(path, to.path) == 0

    fun list(): Array<String>? {
        val folder = opendir(path) ?: return null
        val names = mutableListOf<String>()
        while (true) {
            val entry = readdir(folder) ?: break
            val name = entry.pointed.d_name.toKString()
            if (name != "." && name != "..") names += name
        }
        closedir(folder)
        return names.toTypedArray()
    }

    fun listFiles(): Array<File>? = list()?.map { File(this, it) }?.toTypedArray()
    fun listFiles(filter: (File) -> Boolean): Array<File>? = listFiles()?.filter(filter)?.toTypedArray()

    fun toPath(): java.nio.file.Path = java.nio.file.Path(this)
    fun resolve(relative: String): File = if (relative.startsWith('/')) File(relative) else File(this, relative)

    fun inputStream(): FileInputStream = FileInputStream(this)
    fun outputStream(): FileOutputStream = FileOutputStream(this)
    fun readBytes(): ByteArray = inputStream().use { it.readFully() }
    fun readText(): String = readBytes().decodeToString()
    fun readLines(): List<String> = readText().lines().let { if (it.lastOrNull() == "") it.dropLast(1) else it }
    fun writeBytes(bytes: ByteArray) = outputStream().use { it.write(bytes) }
    fun writeText(text: String) = writeBytes(text.encodeToByteArray())
    fun appendBytes(bytes: ByteArray) = FileOutputStream(this, append = true).use { it.write(bytes) }

    fun copyTo(target: File, overwrite: Boolean = false): File {
        if (!isFile) throw FileNotFoundException("$path: there is no such file")
        if (target.exists() && !overwrite) throw IOException("${target.path} already exists")
        target.parentFile?.mkdirs()
        inputStream().use { input -> target.outputStream().use { input.copyTo(it) } }
        return target
    }

    /** Never goes through a link, so nothing outside the folder is touched. */
    /** This one and everything in it. */
    fun walk(): Sequence<File> = sequence {
        yield(this@File)
        if (!isLink) listFiles().orEmpty().forEach { yieldAll(it.walk()) }
    }

    fun deleteRecursively(): Boolean {
        var all = true
        if (isDirectory && !isLink) listFiles().orEmpty().forEach { all = it.deleteRecursively() && all }
        return (delete() || (!exists() && !isLink)) && all
    }

    fun relativeTo(base: File): File {
        val mine = path.split('/')
        val other = base.path.split('/')
        val same = mine.zip(other).takeWhile { (a, b) -> a == b }.size
        return File((List(other.size - same) { ".." } + mine.drop(same)).joinToString("/"))
    }

    fun walkTopDown(): FileTreeWalk = FileTreeWalk(this)
    fun startsWith(other: File): Boolean = path == other.path || path.startsWith(other.path + "/")

    override fun compareTo(other: File): Int = path.compareTo(other.path)
    override fun equals(other: Any?): Boolean = other is File && other.path == path
    override fun hashCode(): Int = path.hashCode() xor 1234321
    override fun toString(): String = path

    companion object {
        const val separator = "/"
        const val separatorChar = '/'

        fun createTempFile(prefix: String, suffix: String?, folder: File? = null): File {
            val home = folder ?: File(platform.posix.getenv("TMPDIR")?.toKString() ?: "/tmp")
            while (true) {
                val file = File(home, prefix + kotlin.random.Random.nextLong().toULong().toString(16) + (suffix ?: ".tmp"))
                if (file.createNewFile()) return file
            }
        }
    }
}

class FileTreeWalk(private val root: File, private val enter: (File) -> Boolean = { true }) : Sequence<File> {
    fun onEnter(function: (File) -> Boolean) = FileTreeWalk(root, function)

    override fun iterator(): Iterator<File> = sequence { walk(root) }.iterator()

    private suspend fun SequenceScope<File>.walk(file: File) {
        if (!file.isDirectory) {
            if (file.exists() || file.isLink) yield(file)
            return
        }
        if (!enter(file)) return
        yield(file)
        file.listFiles().orEmpty().forEach { walk(it) }
    }
}

private fun problem(file: File): String = "${file.path}: ${strerror(errno)?.toKString()}"

private fun open(file: File, mode: String): CPointer<platform.posix.FILE> =
    platform.posix.fopen(file.path, mode) ?: throw FileNotFoundException(problem(file))

class FileInputStream(private val file: File) : InputStream() {
    constructor(path: String) : this(File(path))

    private var handle: CPointer<platform.posix.FILE>? = open(if (file.isDirectory) throw FileNotFoundException("${file.path} is a folder") else file, "rb")

    override fun read(): Int = platform.posix.fgetc(handle ?: throw IOException("the file is closed"))

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        val from = handle ?: throw IOException("the file is closed")
        val count = buffer.usePinned { platform.posix.fread(it.addressOf(offset), 1.convert(), length.convert(), from) }.toInt()
        if (count == 0 && platform.posix.ferror(from) != 0) throw IOException(problem(file))
        return if (count == 0) -1 else count
    }

    internal fun readFully(): ByteArray {
        val bytes = ByteArray(file.length().toInt())
        var at = 0
        while (at < bytes.size) {
            val count = read(bytes, at, bytes.size - at)
            if (count < 0) return bytes.copyOf(at)
            at += count
        }
        val rest = readBytes()
        return if (rest.isEmpty()) bytes else bytes + rest
    }

    fun seek(position: Long) {
        platform.posix.fseek(handle, position.convert(), SEEK_SET)
    }

    override fun close() {
        handle?.let { platform.posix.fclose(it) }
        handle = null
    }
}

class FileOutputStream(private val file: File, append: Boolean = false) : OutputStream() {
    private var handle: CPointer<platform.posix.FILE>? = open(file, if (append) "ab" else "wb")
    val path: String get() = file.path

    /** `getFD().sync()`: the data is on the disk, not only with the system. */
    val fd = Descriptor()

    inner class Descriptor {
        fun sync() {
            flush()
            if (platform.posix.fsync(platform.posix.fileno(handle)) != 0) throw IOException(problem(file))
        }
    }

    override fun write(value: Int) = write(byteArrayOf(value.toByte()), 0, 1)

    override fun write(buffer: ByteArray, offset: Int, length: Int) {
        if (length == 0) return
        val to = handle ?: throw IOException("the file is closed")
        val count = buffer.usePinned { platform.posix.fwrite(it.addressOf(offset), 1.convert(), length.convert(), to) }.toInt()
        if (count != length) throw IOException(problem(file))
    }

    override fun flush() {
        if (platform.posix.fflush(handle) != 0) throw IOException(problem(file))
    }

    override fun close() {
        val open = handle ?: return
        handle = null
        if (platform.posix.fclose(open) != 0) throw IOException(problem(file))
    }
}

/** For reading a part of a file. */
class RandomAccessFile(private val file: File, mode: String) : Closeable {
    init {
        require(mode == "r") { mode }
    }

    private val input = FileInputStream(file)
    fun seek(position: Long) = input.seek(position)
    fun length(): Long = file.length()
    fun readFully(bytes: ByteArray) {
        var at = 0
        while (at < bytes.size) {
            val count = input.read(bytes, at, bytes.size - at)
            if (count < 0) throw IOException("the file ends early")
            at += count
        }
    }
    fun readInt(): Int = ByteArray(4).also(::readFully).fold(0) { sum, byte -> (sum shl 8) or (byte.toInt() and 0xFF) }
    fun readLong(): Long = (readInt().toLong() shl 32) or (readInt().toLong() and 0xFFFFFFFF)
    override fun close() = input.close()
}
