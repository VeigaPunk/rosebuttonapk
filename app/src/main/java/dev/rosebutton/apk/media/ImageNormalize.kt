package dev.rosebutton.apk.media

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest

/**
 * Exact-target image normalization.
 *
 * Pure policy (in-sample choice, memory guard, format selection, quality loop steps) is
 * JVM-testable; the Android path uses only `BitmapFactory`/`Bitmap`/`Canvas` and framework
 * `Bitmap.compress` (no native libs, no new dependencies). Every failure returns an honest
 * `{ok:false, code, message}` map instead of throwing.
 */
object ImageNormalize {
    const val DEFAULT_JPEG_QUALITY = 92
    val JPEG_QUALITIES: List<Int> = listOf(92, 86, 80, 74, 68, 62, 56, 50, 44, 38, 32, 26, 20, 15)
    const val BITMAP_BYTES_PER_PIXEL = 4
    const val OVERHEAD_BYTES = 4L * 1024L * 1024L

    // ------------------------------------------------------------ pure policy

    /**
     * Largest power-of-two `inSampleSize` that keeps decoded dimensions at least the target
     * dimensions (so downscaling never loses resolution), or 1 when the source is small or
     * already near target size.
     */
    fun chooseInSampleSize(srcW: Int, srcH: Int, targetW: Int, targetH: Int): Int {
        require(srcW > 0 && srcH > 0 && targetW > 0 && targetH > 0) {
            "source and target dimensions must be positive"
        }
        var sample = 1
        while (sample < 64) {
            val next = sample * 2
            val w = srcW / next
            val h = srcH / next
            if (w >= targetW && h >= targetH) sample = next else break
        }
        return sample
    }

    fun estimateBitmapBytes(width: Int, height: Int, bytesPerPixel: Int = BITMAP_BYTES_PER_PIXEL): Long {
        if (width <= 0 || height <= 0 || bytesPerPixel <= 0) return 0L
        return width.toLong() * height.toLong() * bytesPerPixel.toLong()
    }

    fun memoryEstimateBytes(
        srcW: Int,
        srcH: Int,
        targetW: Int,
        targetH: Int,
        sample: Int = chooseInSampleSize(srcW, srcH, targetW, targetH),
    ): Long {
        if (srcW <= 0 || srcH <= 0 || targetW <= 0 || targetH <= 0) return 0L
        val s = sample.coerceAtLeast(1)
        val decodedW = (srcW + s - 1) / s
        val decodedH = (srcH + s - 1) / s
        return estimateBitmapBytes(decodedW, decodedH) +
            estimateBitmapBytes(targetW, targetH) +
            OVERHEAD_BYTES
    }

    fun memoryBudgetExceeded(
        srcW: Int,
        srcH: Int,
        targetW: Int,
        targetH: Int,
        maxMemoryBytes: Long,
        sample: Int = chooseInSampleSize(srcW, srcH, targetW, targetH),
    ): Boolean {
        if (maxMemoryBytes <= 0L) return true
        return memoryEstimateBytes(srcW, srcH, targetW, targetH, sample) > maxMemoryBytes
    }

    /** Choose `jpeg` or `png`, honoring the target format list (empty = unknown/not enforced). */
    fun chooseFormat(
        targetFormats: List<String>,
        requested: String? = null,
        hasAlpha: Boolean = false,
    ): String? {
        fun normalize(name: String): String? = when (name.trim().lowercase()) {
            "jpg", "jpeg" -> "jpeg"
            "png" -> "png"
            else -> null
        }

        val allowed = targetFormats.mapNotNull(::normalize).distinct()
        if (requested != null) {
            val req = normalize(requested) ?: return null
            if (allowed.isNotEmpty() && req !in allowed) return null
            return req
        }
        if (targetFormats.isEmpty()) return if (hasAlpha) "png" else "jpeg"
        if (allowed.isEmpty()) return null
        if (hasAlpha && "png" in allowed) return "png"
        if ("jpeg" in allowed) return "jpeg"
        if ("png" in allowed) return "png"
        return null
    }

    /**
     * JPEG uses a descending quality loop to meet `max_bytes`; PNG is lossless (quality 100
     * only). Without a byte cap JPEG encodes once at [DEFAULT_JPEG_QUALITY].
     */
    fun qualitySteps(format: String, maxBytes: Long?): List<Int> {
        if (format == "png") return listOf(100)
        return if (maxBytes == null) listOf(DEFAULT_JPEG_QUALITY) else JPEG_QUALITIES
    }

    fun fitsMaxBytes(bytes: Long, maxBytes: Long?): Boolean =
        bytes > 0L && (maxBytes == null || bytes <= maxBytes)

    fun extensionFor(format: String): String = if (format == "png") "png" else "jpg"

    fun mimeFor(format: String): String = if (format == "png") "image/png" else "image/jpeg"

    // -------------------------------------------------------- Android runtime

    /**
     * Decode [input], normalize to exact [targetWidth]x[targetHeight] and encode [output].
     * [focalX]/[focalY] (0..1) select the crop focus for `cover`. Returns a JSON-friendly map.
     */
    fun normalize(
        input: File,
        output: File,
        targetWidth: Int,
        targetHeight: Int,
        fit: String = "contain",
        allowUpscale: Boolean = true,
        focalX: Double = 0.5,
        focalY: Double = 0.5,
        targetFormats: List<String> = emptyList(),
        maxBytes: Long? = null,
        requestedFormat: String? = null,
    ): LinkedHashMap<String, Any?> {
        if (!input.isFile) return fail("E_NOT_FOUND", "input image not found: ${input.path}")
        val argError = validateArguments(output, targetWidth, targetHeight, fit, maxBytes)
        if (argError != null) return argError
        if (requestedFormat != null && chooseFormat(targetFormats, requestedFormat, false) == null) {
            return fail("E_FORMAT", "requested format '$requestedFormat' is not allowed by ${targetFormats}")
        }

        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        try {
            BitmapFactory.decodeFile(input.absolutePath, bounds)
        } catch (e: OutOfMemoryError) {
            return fail("E_OOM", "OOM while decoding bounds: ${e.message ?: "out of memory"}")
        } catch (t: Throwable) {
            return fail("E_DECODE", "cannot decode image bounds: ${t.message ?: t.javaClass.simpleName}")
        }
        val srcW = bounds.outWidth
        val srcH = bounds.outHeight
        if (srcW <= 0 || srcH <= 0) {
            return fail("E_DECODE", "cannot decode image bounds for ${input.name}")
        }
        val sample = chooseInSampleSize(srcW, srcH, targetWidth, targetHeight)
        val budget = Runtime.getRuntime().maxMemory() * 3L / 5L
        if (memoryBudgetExceeded(srcW, srcH, targetWidth, targetHeight, budget, sample)) {
            return fail(
                "E_OOM",
                "estimated bitmap memory ${memoryEstimateBytes(srcW, srcH, targetWidth, targetHeight, sample)} " +
                    "bytes exceeds budget $budget bytes for ${srcW}x${srcH} -> ${targetWidth}x${targetHeight}",
            )
        }

        val options = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        var source: Bitmap? = null
        try {
            source = BitmapFactory.decodeFile(input.absolutePath, options)
                ?: return fail("E_DECODE", "BitmapFactory returned null for ${input.name}")
            if (source.width <= 0 || source.height <= 0) {
                return fail("E_DECODE", "decoded bitmap has invalid dimensions")
            }
            val result = renderAndEncode(
                source = source,
                output = output,
                targetWidth = targetWidth,
                targetHeight = targetHeight,
                fit = fit,
                allowUpscale = allowUpscale,
                focalX = focalX,
                focalY = focalY,
                targetFormats = targetFormats,
                maxBytes = maxBytes,
                requestedFormat = requestedFormat,
            )
            if (result["ok"] == true) {
                result["source_width"] = srcW
                result["source_height"] = srcH
                result["decoded_width"] = source.width
                result["decoded_height"] = source.height
                result["in_sample_size"] = sample
            }
            return result
        } catch (e: OutOfMemoryError) {
            return fail("E_OOM", "OOM while normalizing image: ${e.message ?: "out of memory"}")
        } catch (t: Throwable) {
            return fail("E_DECODE", "image normalization failed: ${t.message ?: t.javaClass.simpleName}")
        } finally {
            try {
                source?.recycle()
            } catch (_: Throwable) {
            }
        }
    }

    /**
     * Draw an already-decoded bitmap onto an exact target canvas and encode it. The caller owns
     * [source] (it is not recycled here); the temporary target bitmap is always recycled.
     */
    fun renderAndEncode(
        source: Bitmap,
        output: File,
        targetWidth: Int,
        targetHeight: Int,
        fit: String = "cover",
        allowUpscale: Boolean = true,
        focalX: Double = 0.5,
        focalY: Double = 0.5,
        targetFormats: List<String> = emptyList(),
        maxBytes: Long? = null,
        requestedFormat: String? = null,
    ): LinkedHashMap<String, Any?> {
        val argError = validateArguments(output, targetWidth, targetHeight, fit, maxBytes)
        if (argError != null) return argError
        if (source.width <= 0 || source.height <= 0) {
            return fail("E_DECODE", "source bitmap has invalid dimensions")
        }
        val format = chooseFormat(targetFormats, requestedFormat, source.hasAlpha())
            ?: return fail("E_FORMAT", "no supported target format in $targetFormats (requested=$requestedFormat)")
        val plan = try {
            MediaPolicy.normalizePlan(
                source.width, source.height, targetWidth, targetHeight, fit, allowUpscale, focalX, focalY,
            )
        } catch (e: IllegalArgumentException) {
            return fail("E_ARGUMENT", e.message ?: "invalid normalize arguments")
        }
        val outDir = output.absoluteFile.parentFile ?: File(".")
        if (!outDir.exists() && !outDir.mkdirs()) {
            return fail("E_ENCODE", "cannot create output directory ${outDir.path}")
        }
        val temp = try {
            File.createTempFile(".${output.name}.", ".tmp", outDir)
        } catch (t: Throwable) {
            return fail("E_ENCODE", "cannot create temp output: ${t.message ?: t.javaClass.simpleName}")
        }
        var target: Bitmap? = null
        try {
            val dstBitmap = Bitmap.createBitmap(targetWidth, targetHeight, Bitmap.Config.ARGB_8888)
            target = dstBitmap
            val canvas = Canvas(dstBitmap)
            canvas.drawColor(Color.BLACK)
            val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
            val srcRect = Rect(plan.cropX, plan.cropY, plan.cropX + plan.cropW, plan.cropY + plan.cropH)
            val dstRect = Rect(plan.dstX, plan.dstY, plan.dstX + plan.dstW, plan.dstY + plan.dstH)
            canvas.drawBitmap(source, srcRect, dstRect, paint)

            var finalFormat = format
            var chosenQuality = -1
            var encodedBytes = -1L
            var encoded = encodeWithLoop(dstBitmap, temp, format, maxBytes)
            if (!encoded.first && format == "png" && maxBytes != null && requestedFormat == null &&
                chooseFormat(targetFormats, "jpeg", false) == "jpeg"
            ) {
                finalFormat = "jpeg"
                encoded = encodeWithLoop(dstBitmap, temp, "jpeg", maxBytes)
            }
            if (!encoded.first) {
                return fail(
                    "E_TOO_LARGE",
                    "cannot encode ${targetWidth}x${targetHeight} $format within max_bytes=$maxBytes " +
                        "(last attempt ${temp.length()} bytes)",
                )
            }
            chosenQuality = encoded.second
            encodedBytes = temp.length()
            if (output.exists() && !output.delete()) {
                return fail("E_ENCODE", "cannot replace existing output ${output.path}")
            }
            if (!temp.renameTo(output)) {
                try {
                    temp.copyTo(output, overwrite = true)
                    temp.delete()
                } catch (t: Throwable) {
                    return fail("E_ENCODE", "cannot write output: ${t.message ?: t.javaClass.simpleName}")
                }
            }
            val out = LinkedHashMap<String, Any?>()
            out["ok"] = true
            out["width"] = targetWidth
            out["height"] = targetHeight
            out["bytes"] = output.length().coerceAtLeast(encodedBytes)
            out["sha256"] = sha256(output)
            out["format"] = if (finalFormat == "png") "png" else "jpg"
            out["mime"] = mimeFor(finalFormat)
            out["quality"] = chosenQuality
            out["source_width"] = source.width
            out["source_height"] = source.height
            out["upscaled"] = plan.upscaled
            out["needs_upscale"] = plan.needsUpscale
            out["pad"] = plan.pad
            out["crop"] = linkedMapOf<String, Any?>(
                "x" to plan.cropX, "y" to plan.cropY, "w" to plan.cropW, "h" to plan.cropH,
            )
            val postprocess = ArrayList<String>()
            postprocess.add("decode")
            postprocess.add("fit:$fit")
            postprocess.add("focal:${plan.focalX},${plan.focalY}")
            postprocess.add(if (plan.pad) "pad:black" else "crop:${plan.cropW}x${plan.cropH}")
            postprocess.add("encode:${if (finalFormat == "png") "png" else "jpeg"}@$chosenQuality")
            out["postprocess"] = postprocess
            return out
        } catch (e: OutOfMemoryError) {
            return fail("E_OOM", "OOM while rendering image: ${e.message ?: "out of memory"}")
        } catch (t: Throwable) {
            return fail("E_ENCODE", "image encode failed: ${t.message ?: t.javaClass.simpleName}")
        } finally {
            try {
                target?.recycle()
            } catch (_: Throwable) {
            }
            if (temp.exists()) temp.delete()
        }
    }

    /** Returns (success, quality) writing the last attempt into [temp]. */
    private fun encodeWithLoop(
        bitmap: Bitmap,
        temp: File,
        format: String,
        maxBytes: Long?,
    ): Pair<Boolean, Int> {
        val compressFormat = if (format == "png") Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG
        var lastQuality = -1
        for (quality in qualitySteps(format, maxBytes)) {
            lastQuality = quality
            val ok = FileOutputStream(temp).use { stream ->
                bitmap.compress(compressFormat, quality, stream)
            }
            if (!ok) return false to quality
            val bytes = temp.length()
            if (fitsMaxBytes(bytes, maxBytes)) return true to quality
        }
        return false to lastQuality
    }

    private fun validateArguments(
        output: File,
        targetWidth: Int,
        targetHeight: Int,
        fit: String,
        maxBytes: Long?,
    ): LinkedHashMap<String, Any?>? {
        if (output.name.isEmpty()) return fail("E_ARGUMENT", "output path has no file name")
        if (targetWidth <= 0 || targetHeight <= 0) {
            return fail("E_ARGUMENT", "target dimensions must be positive")
        }
        if (fit.trim().lowercase() !in MediaPolicy.FITS) {
            return fail("E_ARGUMENT", "fit must be contain, cover or stretch")
        }
        if (maxBytes != null && maxBytes <= 0L) {
            return fail("E_ARGUMENT", "max_bytes must be positive or null")
        }
        return null
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { stream ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = stream.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun fail(code: String, message: String): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["ok"] = false
        out["code"] = code
        out["message"] = message
        return out
    }
}
