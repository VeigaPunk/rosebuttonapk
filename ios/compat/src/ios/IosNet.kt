@file:OptIn(ExperimentalForeignApi::class)

package java.net

import kotlinx.cinterop.ByteVar
import kotlinx.cinterop.CPointer
import kotlinx.cinterop.ExperimentalForeignApi

internal fun inetPton(family: Int, text: String, into: CPointer<ByteVar>): Int = platform.darwin.inet_pton(family, text, into)
