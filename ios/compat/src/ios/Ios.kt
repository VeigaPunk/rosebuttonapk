@file:OptIn(ExperimentalForeignApi::class)

package java.io

import kotlinx.cinterop.ExperimentalForeignApi
import platform.posix.stat

internal fun stat.modifiedMillis(): Long = st_mtimespec.tv_sec * 1000 + st_mtimespec.tv_nsec / 1_000_000

/** Nanoseconds since 1970. */
internal fun stat.modified(): Long = st_mtimespec.tv_sec * 1_000_000_000 + st_mtimespec.tv_nsec
