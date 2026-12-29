@file:OptIn(ExperimentalForeignApi::class)

package java.io

import kotlinx.cinterop.ExperimentalForeignApi
import platform.posix.stat

// Only so that the tests of the shared part can run on a Linux machine.
internal fun stat.modifiedMillis(): Long = st_mtim.tv_sec * 1000 + st_mtim.tv_nsec / 1_000_000

/** Nanoseconds since 1970. */
internal fun stat.modified(): Long = st_mtim.tv_sec * 1_000_000_000 + st_mtim.tv_nsec
