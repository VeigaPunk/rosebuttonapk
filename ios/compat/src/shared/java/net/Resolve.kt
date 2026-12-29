@file:OptIn(ExperimentalForeignApi::class)

package java.net

import kotlinx.cinterop.ByteVar
import kotlinx.cinterop.CPointerVar
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.alloc
import kotlinx.cinterop.get
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.pointed
import kotlinx.cinterop.ptr
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.value
import platform.posix.AF_INET
import platform.posix.AF_INET6
import platform.posix.SOCK_STREAM
import platform.posix.addrinfo
import platform.posix.freeaddrinfo
import platform.posix.getaddrinfo

/** Every address of [name], as the system knows it. */
internal fun resolve(name: String): List<ByteArray> = memScoped {
    val hints = alloc<addrinfo>()
    hints.ai_flags = 0
    hints.ai_family = 0
    hints.ai_socktype = SOCK_STREAM
    hints.ai_protocol = 0
    hints.ai_addr = null
    hints.ai_canonname = null
    hints.ai_next = null
    val found = alloc<CPointerVar<addrinfo>>()
    if (getaddrinfo(name, null, hints.ptr, found.ptr) != 0) return emptyList()
    val all = mutableListOf<ByteArray>()
    var next = found.value
    while (next != null) {
        val entry = next.pointed
        val bytes = entry.ai_addr?.reinterpret<ByteVar>()
        if (bytes != null && entry.ai_family == AF_INET) all += ByteArray(4) { bytes[4 + it] }
        if (bytes != null && entry.ai_family == AF_INET6) all += ByteArray(16) { bytes[8 + it] }
        next = entry.ai_next
    }
    freeaddrinfo(found.value)
    all
}
