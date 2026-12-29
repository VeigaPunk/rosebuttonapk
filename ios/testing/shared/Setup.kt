@file:OptIn(ExperimentalForeignApi::class, ExperimentalStdlibApi::class)

package opd.jvm

import java.io.File
import java.io.InputStream
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.toKString

/** Gradle's own unit tests run in `app`, with `fixtures` as their resources. */
@Suppress("unused", "DEPRECATION")
@EagerInitialization
private val ready: Unit = run {
    val top = platform.posix.getenv("ROSEBUTTON_REPOSITORY")?.toKString() ?: error("ROSEBUTTON_REPOSITORY is not set")
    platform.posix.chdir("$top/app")
    resourceFolder = File("$top/fixtures")
}

fun InputStream.readText(): String = readBytes().decodeToString()
