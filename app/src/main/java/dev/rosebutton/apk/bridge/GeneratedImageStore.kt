package dev.rosebutton.apk.bridge

import dev.rosebutton.apk.AssetRequestMapping
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.URI
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.FileTime
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** Pure-JVM route classification for the same-origin generated image endpoint. */
data class GeneratedRouteMatch(
    val matched: Boolean,
    val status: Int,
    val reason: String,
    val id: String? = null,
)

object GeneratedImageRoute {
    const val PREFIX = "/opendesign/generated/"
    val ID_REGEX = Regex("^[A-Za-z0-9._-]{1,80}$")

    fun isValidId(id: String?): Boolean = id != null && ID_REGEX.matches(id) && id != "." && id != ".."

    fun publicUrl(id: String): String = "https://${AssetRequestMapping.HOST}$PREFIX$id"

    fun resolve(url: String, method: String): GeneratedRouteMatch {
        val uri = try {
            URI(url)
        } catch (_: Throwable) {
            return GeneratedRouteMatch(false, 0, "")
        }
        val scheme = uri.scheme?.lowercase() ?: return GeneratedRouteMatch(false, 0, "")
        if (scheme != "http" && scheme != "https") return GeneratedRouteMatch(false, 0, "")
        val hostMatches = AssetRequestMapping.HOST.equals(uri.host, ignoreCase = true) &&
            (uri.port == -1 || uri.port == 443) && uri.rawUserInfo == null
        if (!hostMatches) return GeneratedRouteMatch(false, 0, "")
        val rawPath = uri.rawPath ?: return GeneratedRouteMatch(false, 0, "")
        if (rawPath != "/opendesign/generated" && !rawPath.startsWith(PREFIX)) return GeneratedRouteMatch(false, 0, "")
        if (method.uppercase() != "GET" && method.uppercase() != "HEAD") {
            return GeneratedRouteMatch(true, 405, "Method Not Allowed")
        }
        if (scheme != "https" || uri.rawQuery != null || uri.rawFragment != null) {
            return GeneratedRouteMatch(true, 403, "Forbidden")
        }
        if (!rawPath.startsWith(PREFIX)) return GeneratedRouteMatch(true, 403, "Forbidden")
        val rawId = rawPath.substring(PREFIX.length)
        if (rawId.isEmpty() || rawId.contains('/') || rawId.contains('\\') || rawId.contains('%') || rawId.contains('\u0000')) {
            return GeneratedRouteMatch(true, 403, "Forbidden")
        }
        if (!isValidId(rawId)) return GeneratedRouteMatch(true, 403, "Forbidden")
        return GeneratedRouteMatch(true, 200, "OK", rawId)
    }
}

/** Byte-range decision for the same-origin generated media route (HEAD/GET). */
data class GeneratedRangeResult(
    val status: Int,
    val start: Long,
    val endInclusive: Long,
    val length: Long,
)

/** Kind-aware route helpers plus Range support hooks for `/opendesign/generated/<id>`. */
object GeneratedMediaRoute {
    const val PREFIX = GeneratedImageRoute.PREFIX
    val ID_REGEX = GeneratedImageRoute.ID_REGEX

    fun isValidId(id: String?): Boolean = GeneratedImageRoute.isValidId(id)

    fun publicUrl(id: String): String = GeneratedImageRoute.publicUrl(id)

    fun resolve(url: String, method: String): GeneratedRouteMatch = GeneratedImageRoute.resolve(url, method)

    fun supportsRange(mime: String): Boolean =
        mime.startsWith("video/") || mime.startsWith("audio/")

    /**
     * Parses a single `Range: bytes=...` header. Returns 200 (full body), 206 (partial) or
     * 416 (invalid/unsatisfiable); multi-range requests are rejected as 416.
     */
    fun parseRange(header: String?, totalBytes: Long): GeneratedRangeResult {
        if (header == null || header.isBlank()) {
            return GeneratedRangeResult(200, 0L, totalBytes - 1L, totalBytes)
        }
        if (totalBytes <= 0L) return GeneratedRangeResult(416, 0L, -1L, 0L)
        val spec = header.trim()
        if (!spec.lowercase().startsWith("bytes=")) return GeneratedRangeResult(416, 0L, -1L, 0L)
        val body = spec.substring(6).trim()
        if (body.isEmpty() || body.contains(',')) return GeneratedRangeResult(416, 0L, -1L, 0L)
        val dash = body.indexOf('-')
        if (dash < 0) return GeneratedRangeResult(416, 0L, -1L, 0L)
        val startRaw = body.substring(0, dash)
        val endRaw = body.substring(dash + 1)
        fun digitsOrNull(raw: String): Long? {
            if (raw.isEmpty()) return null
            for (ch in raw) if (ch !in '0'..'9') return null
            return raw.toLongOrNull()
        }
        if (startRaw.isEmpty()) {
            val suffix = digitsOrNull(endRaw) ?: return GeneratedRangeResult(416, 0L, -1L, 0L)
            if (suffix <= 0L) return GeneratedRangeResult(416, 0L, -1L, 0L)
            val start = maxOf(0L, totalBytes - suffix)
            return GeneratedRangeResult(206, start, totalBytes - 1L, totalBytes - start)
        }
        val start = digitsOrNull(startRaw) ?: return GeneratedRangeResult(416, 0L, -1L, 0L)
        if (start < 0L || start >= totalBytes) return GeneratedRangeResult(416, 0L, -1L, 0L)
        val end = if (endRaw.isEmpty()) totalBytes - 1L else (digitsOrNull(endRaw) ?: return GeneratedRangeResult(416, 0L, -1L, 0L))
        if (end < start) return GeneratedRangeResult(416, 0L, -1L, 0L)
        val clamped = minOf(end, totalBytes - 1L)
        return GeneratedRangeResult(206, start, clamped, clamped - start + 1L)
    }
}

/**
 * App-private generated media store: `root/<id>/<kind>.<ext>` plus
 * `<kind>.<ext>.generation.json` provenance sidecar, where `<kind>` is one of
 * image|video|audio|asset. Reads validate sidecars and per-kind magic; callers never
 * receive paths derived from unvalidated input.
 *
 * Verified SHA-256 digests are cached per canonical sidecar path, keyed by media and sidecar
 * mtime/length. A cache hit still re-parses the sidecar and re-runs magic, probe, dimension and
 * duration checks; only the full-file SHA-256 read is skipped. Entries are stored only after
 * every check passes and are invalidated when either file's identity changes or validation
 * fails. Tradeoff: an in-place media rewrite that preserves both length and mtime while leaving
 * the sidecar unchanged can reuse the cached digest without detection.
 */
class GeneratedImageStore(
    private val root: File,
    private val hashFile: (File) -> String? = { file -> sha256File(file) },
) {
    private data class CacheEntry(
        val fileMtime: FileTime,
        val fileLength: Long,
        val sidecarMtime: FileTime,
        val sidecarLength: Long,
        val sha256: String,
    )

    private val shaCache = ConcurrentHashMap<String, CacheEntry>()

    data class StoredImage(
        val id: String,
        val file: File,
        val sidecarFile: File,
        val mime: String,
        val bytes: Long,
        val sha256: String,
        val width: Int?,
        val height: Int?,
        val createdAt: String,
        val model: String,
        val prompt: String,
        val sidecar: LinkedHashMap<String, Any?>,
        val kind: String = "image",
        val durationSeconds: Double? = null,
    )

    fun ensureGenerationDir(id: String): File {
        if (!GeneratedImageRoute.isValidId(id)) throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "invalid generation id")
        val dir = File(root, id)
        val canonicalRoot = root.canonicalFile
        val canonicalDir = dir.canonicalFile
        if (canonicalDir.parentFile != canonicalRoot) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "invalid generation id")
        }
        if (Files.isSymbolicLink(dir.toPath())) {
            throw OpenDesignException(OpenDesignCodes.INVALID_ARGUMENTS, "invalid generation id")
        }
        if (!dir.isDirectory && !dir.mkdirs()) {
            throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "cannot create image directory")
        }
        return dir
    }

    fun writeSidecar(imageFile: File, record: Map<String, Any?>): File {
        val sidecarFile = File(imageFile.parentFile, imageFile.name + ".generation.json")
        val text = OpenDesignSidecar.serialize(record)
        // writeAtomic drops the cached verification so the next read re-hashes once.
        writeAtomic(sidecarFile, text.toByteArray(Charsets.UTF_8))
        return sidecarFile
    }

    fun find(id: String): StoredImage? {
        if (!GeneratedImageRoute.isValidId(id)) return null
        val canonicalRoot = try {
            root.canonicalFile
        } catch (_: IOException) {
            return null
        }
        val dir = File(canonicalRoot, id)
        if (!dir.isDirectory || Files.isSymbolicLink(dir.toPath())) return null
        val dirCanonical = try {
            dir.canonicalFile
        } catch (_: IOException) {
            return null
        }
        if (dirCanonical.parentFile != canonicalRoot) return null
        val files = dirCanonical.listFiles() ?: return null
        val candidates = files.filter { file ->
            file.isFile && !Files.isSymbolicLink(file.toPath()) &&
                !file.name.endsWith(".generation.json") &&
                storeKinds.any { file.name.startsWith("$it.") }
        }.sortedBy { it.name }
        for (imageFile in candidates) {
            val sidecarFile = File(dirCanonical, imageFile.name + ".generation.json")
            if (!sidecarFile.isFile || Files.isSymbolicLink(sidecarFile.toPath())) continue
            val stored = readStored(id, imageFile, sidecarFile) ?: continue
            return stored
        }
        return null
    }

    fun list(): List<StoredImage> {
        val dirs = root.listFiles()?.filter { it.isDirectory } ?: emptyList()
        val out = ArrayList<StoredImage>()
        for (dir in dirs) {
            val id = dir.name
            if (!GeneratedImageRoute.isValidId(id)) continue
            find(id)?.let { out.add(it) }
        }
        return out.sortedWith(compareByDescending<StoredImage> { it.createdAt }.thenBy { it.id })
    }

    fun metaMap(stored: StoredImage): LinkedHashMap<String, Any?> = Json.obj(
        "id" to stored.id,
        "kind" to stored.kind,
        "created_at" to stored.createdAt,
        "model" to stored.model,
        "prompt" to truncateCodePoints(stored.prompt, 200),
        "mime" to stored.mime,
        "bytes" to stored.bytes,
        "sha256" to stored.sha256,
        "width" to stored.width,
        "height" to stored.height,
        "duration_seconds" to stored.durationSeconds,
        "url" to GeneratedImageRoute.publicUrl(stored.id),
    )

    fun assetMap(stored: StoredImage): LinkedHashMap<String, Any?> = Json.obj(
        "id" to stored.id,
        "kind" to stored.kind,
        "name" to stored.file.name,
        "mime" to stored.mime,
        "bytes" to stored.bytes,
        "sha256" to stored.sha256,
        "width" to stored.width,
        "height" to stored.height,
        "duration_seconds" to stored.durationSeconds,
        "url" to GeneratedImageRoute.publicUrl(stored.id),
        "sidecar" to stored.sidecar,
    )

    private fun readStored(id: String, imageFile: File, sidecarFile: File): StoredImage? {
        // find() derives this path from root.canonicalFile, so it already matches cacheKeyFor().
        val key = sidecarFile.path
        val stored = readStoredVerified(id, imageFile, sidecarFile, key)
        if (stored == null) shaCache.remove(key)
        return stored
    }

    private fun readStoredVerified(id: String, imageFile: File, sidecarFile: File, cacheKey: String): StoredImage? {
        val imageAttrs = fileAttributes(imageFile) ?: return null
        val sidecarAttrs = fileAttributes(sidecarFile) ?: return null
        if (!imageAttrs.isRegularFile || !sidecarAttrs.isRegularFile) return null
        val fileLength = imageAttrs.size()
        val fileMtime = imageAttrs.lastModifiedTime()
        val sidecarLength = sidecarAttrs.size()
        val sidecarMtime = sidecarAttrs.lastModifiedTime()
        if (sidecarLength > 256L * 1024L) return null
        val sidecar = try {
            OpenDesignJson.parseObject(sidecarFile.readText(Charsets.UTF_8))
        } catch (_: Throwable) {
            return null
        }
        try {
            OpenDesignSidecar.assertSafeProvenance(sidecar)
        } catch (_: OpenDesignException) {
            return null
        }
        if (OpenDesignParse.asInt(sidecar["schema_version"]) != OpenDesignSidecar.SCHEMA_VERSION) return null
        val kind = OpenDesignParse.asString(sidecar["kind"]) ?: return null
        if (kind !in storeKinds) return null
        val prefix = imageFile.name.substringBefore('.')
        if (prefix != kind) return null
        if (OpenDesignParse.asBoolean(sidecar["synthetic"]) != true) return null
        val output = OpenDesignParse.asMap(sidecar["output"]) ?: return null
        if (OpenDesignParse.asString(output["name"]) != imageFile.name) return null
        val bytes = OpenDesignParse.asLong(output["bytes"]) ?: return null
        if (bytes <= 0L || bytes != fileLength) return null
        val sha = OpenDesignParse.asString(output["sha256"]) ?: return null
        if (!SHA256_HEX.matches(sha)) return null
        val mime = mimeForFileName(imageFile.name) ?: return null
        val info = OpenDesignMedia.probeFile(imageFile, kind) ?: return null
        if (info.mime != mime) return null
        val cached = shaCache[cacheKey]
        val cacheHit = cached != null &&
            cached.fileMtime == fileMtime &&
            cached.fileLength == fileLength &&
            cached.sidecarMtime == sidecarMtime &&
            cached.sidecarLength == sidecarLength &&
            cached.sha256 == sha
        if (!cacheHit) {
            val actualSha = hashFile(imageFile) ?: return null
            if (actualSha != sha) return null
        }
        val width = OpenDesignParse.asInt(output["width"])
        val height = OpenDesignParse.asInt(output["height"])
        val duration = OpenDesignParse.asDouble(output["duration_seconds"])
        if (width != null && width <= 0) return null
        if (height != null && height <= 0) return null
        if (duration != null && duration <= 0.0) return null
        when (kind) {
            "image" -> {
                if (info.width == null || info.height == null) return null
                if (width != null && width != info.width) return null
                if (height != null && height != info.height) return null
            }
            "video" -> {
                if (info.width != null && width != null && width != info.width) return null
                if (info.height != null && height != null && height != info.height) return null
                if (info.durationSeconds != null && duration != null &&
                    kotlin.math.abs(info.durationSeconds - duration) > 0.05) return null
            }
            "audio" -> {
                if (info.durationSeconds != null && duration != null &&
                    kotlin.math.abs(info.durationSeconds - duration) > 0.05) return null
            }
            "asset" -> Unit
        }
        val request = OpenDesignParse.asMap(sidecar["request"])
        val createdAt = OpenDesignParse.asString(sidecar["finished_at"])
            ?: OpenDesignParse.asString(sidecar["started_at"])
            ?: ""
        val model = OpenDesignParse.asString(sidecar["model"]) ?: ""
        val prompt = OpenDesignParse.asString(request?.get("prompt")) ?: ""
        val stored = StoredImage(
            id = id,
            file = imageFile,
            sidecarFile = sidecarFile,
            mime = mime,
            bytes = bytes,
            sha256 = sha,
            width = width ?: info.width,
            height = height ?: info.height,
            createdAt = createdAt,
            model = model,
            prompt = prompt,
            sidecar = sidecar,
            kind = kind,
            durationSeconds = duration ?: info.durationSeconds,
        )
        if (!cacheHit) {
            shaCache[cacheKey] = CacheEntry(fileMtime, fileLength, sidecarMtime, sidecarLength, sha)
        }
        return stored
    }

    private fun fileAttributes(file: File): BasicFileAttributes? = try {
        Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
    } catch (_: IOException) {
        null
    }

    private fun cacheKeyFor(file: File): String = try {
        file.canonicalPath
    } catch (_: IOException) {
        file.absolutePath
    }

    private fun invalidateCacheFor(target: File) {
        shaCache.remove(cacheKeyFor(target))
        if (!target.name.endsWith(".generation.json")) {
            shaCache.remove(cacheKeyFor(File(target.parentFile, target.name + ".generation.json")))
        }
    }

    private fun writeAtomic(target: File, bytes: ByteArray) {
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, ".${target.name}.${UUID.randomUUID()}.tmp")
        try {
            FileOutputStream(tmp).use { out ->
                out.write(bytes)
                out.flush()
                out.fd.sync()
            }
            try {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            } catch (_: java.nio.file.AtomicMoveNotSupportedException) {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        } catch (_: IOException) {
            throw OpenDesignException(OpenDesignCodes.STORAGE_ERROR, "could not write image metadata")
        } finally {
            runCatching { Files.deleteIfExists(tmp.toPath()) }
            // Invalidate after every write attempt so a changed or failed sidecar never reuses
            // a previously cached verification.
            invalidateCacheFor(target)
        }
    }

    companion object {
        private val SHA256_HEX = Regex("^[0-9a-f]{64}$")
        val storeKinds = setOf("image", "video", "audio", "asset")

        fun mimeForFileName(name: String): String? {
            val dot = name.lastIndexOf('.')
            if (dot <= 0 || dot == name.length - 1) return null
            return when (name.substring(dot + 1).lowercase()) {
                "png" -> "image/png"
                "jpg", "jpeg" -> "image/jpeg"
                "webp" -> "image/webp"
                "gif" -> "image/gif"
                "mp4" -> "video/mp4"
                "mov" -> "video/quicktime"
                "webm" -> "video/webm"
                "wav" -> "audio/wav"
                "mp3" -> "audio/mpeg"
                "ogg", "opus" -> "audio/ogg"
                "aac" -> "audio/aac"
                "flac" -> "audio/flac"
                "glb" -> "model/gltf-binary"
                "gltf" -> "model/gltf+json"
                "obj" -> "model/obj"
                "fbx" -> "model/fbx"
                "stl" -> "model/stl"
                "usdz" -> "model/vnd.usdz+zip"
                "zip" -> "application/zip"
                else -> null
            }
        }

        fun extensionForMime(mime: String): String? = when (mime.lowercase()) {
            "image/png" -> "png"
            "image/jpeg" -> "jpg"
            "image/webp" -> "webp"
            "image/gif" -> "gif"
            "video/mp4" -> "mp4"
            "video/quicktime" -> "mov"
            "video/webm" -> "webm"
            "audio/wav", "audio/x-wav", "audio/wave" -> "wav"
            "audio/mpeg", "audio/mp3" -> "mp3"
            "audio/ogg", "audio/opus" -> "ogg"
            "audio/aac" -> "aac"
            "audio/flac" -> "flac"
            "model/gltf-binary" -> "glb"
            "model/gltf+json" -> "gltf"
            "model/obj" -> "obj"
            "model/fbx" -> "fbx"
            "model/stl" -> "stl"
            "model/vnd.usdz+zip" -> "usdz"
            "application/zip" -> "zip"
            else -> null
        }

        fun sniffFilePrefix(file: File, maxBytes: Int): ByteArray? = try {
            FileInputStream(file).use { input ->
                val buf = ByteArray(maxBytes)
                var total = 0
                while (total < maxBytes) {
                    val n = input.read(buf, total, maxBytes - total)
                    if (n <= 0) break
                    total += n
                }
                buf.copyOf(total)
            }
        } catch (_: IOException) {
            null
        }

        private fun sha256File(file: File): String? = try {
            val digest = MessageDigest.getInstance("SHA-256")
            FileInputStream(file).use { input ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    digest.update(buf, 0, n)
                }
            }
            OpenDesignHashes.hex(digest.digest())
        } catch (_: IOException) {
            null
        }

        fun truncateCodePoints(value: String, max: Int): String {
            if (value.codePointCount(0, value.length) <= max) return value
            val end = value.offsetByCodePoints(0, max)
            return value.substring(0, end)
        }
    }
}
