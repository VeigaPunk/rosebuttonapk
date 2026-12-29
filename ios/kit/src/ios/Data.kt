@file:OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)

package dev.rosebutton.apk

import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned
import platform.Foundation.NSData
import platform.Foundation.create

/** The next part of the body as Swift takes it, or null after the last. */
fun PageAnswer.next(): NSData? {
    val part = read()
    return if (part.isEmpty()) null else part.usePinned { NSData.create(bytes = it.addressOf(0), length = part.size.convert()) }
}
