@file:OptIn(ExperimentalForeignApi::class)

package okhttp3

import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.alloc
import kotlinx.cinterop.convert
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.sizeOf
import kotlinx.cinterop.usePinned
import kotlinx.cinterop.IntVar
import kotlinx.cinterop.value
import platform.posix.AF_INET
import platform.posix.AF_INET6
import platform.posix.EHOSTUNREACH
import platform.posix.EINPROGRESS
import platform.posix.ENETUNREACH
import platform.posix.F_GETFL
import platform.posix.F_SETFL
import platform.posix.O_NONBLOCK
import platform.posix.POLLOUT
import platform.posix.SOCK_STREAM
import platform.posix.SOL_SOCKET
import platform.posix.SO_ERROR
import platform.posix.SO_RCVTIMEO
import platform.posix.SO_SNDTIMEO
import platform.posix.close
import platform.posix.connect
import platform.posix.errno
import platform.posix.fcntl
import platform.posix.getsockopt
import platform.posix.poll
import platform.posix.pollfd
import platform.posix.setsockopt
import platform.posix.socket
import platform.posix.socklen_tVar
import platform.posix.timeval

/** Connects to exactly [address], so what was checked is what gets the request. */
internal fun connect(address: InetAddress, port: Int, limits: Limits): Int {
    val family = if (address.address.size == 4) AF_INET else AF_INET6
    val socket = socket(family, SOCK_STREAM, 0)
    if (socket < 0) throw IOException("no socket")
    var fine = false
    try {
        quieten(socket)
        fcntl(socket, F_SETFL, fcntl(socket, F_GETFL, 0) or O_NONBLOCK)
        val name = ByteArray(if (family == AF_INET) 16 else 28)
        family(family, name.size).copyInto(name)
        name[2] = (port shr 8).toByte()
        name[3] = port.toByte()
        address.address.copyInto(name, if (family == AF_INET) 4 else 8)
        val started = name.usePinned { connect(socket, it.addressOf(0).reinterpret(), name.size.convert()) }
        val problem = if (started == 0) 0 else if (errno != EINPROGRESS) errno else finish(socket, limits)
        when (problem) {
            0 -> Unit
            EHOSTUNREACH, ENETUNREACH -> throw NoRouteToHostException("No route to ${address.hostAddress}")
            else -> throw ConnectException("Failed to connect to ${address.hostAddress}:$port")
        }
        fcntl(socket, F_SETFL, fcntl(socket, F_GETFL, 0) and O_NONBLOCK.inv())
        wait(socket, SO_RCVTIMEO, limits.read)
        wait(socket, SO_SNDTIMEO, limits.write)
        fine = true
        return socket
    } finally {
        if (!fine) close(socket)
    }
}

private fun finish(socket: Int, limits: Limits): Int = memScoped {
    val asked = alloc<pollfd>()
    asked.fd = socket
    asked.events = POLLOUT.convert()
    val ready = poll(asked.ptr, 1.convert(), if (limits.connect == 0L) -1 else limits.connect.toInt())
    if (ready == 0) throw SocketTimeoutException("connect timed out")
    val problem = alloc<IntVar>()
    val size = alloc<socklen_tVar>()
    size.value = sizeOf<IntVar>().convert()
    getsockopt(socket, SOL_SOCKET, SO_ERROR, problem.ptr, size.ptr)
    problem.value
}

private fun wait(socket: Int, option: Int, millis: Long) = memScoped {
    val time = alloc<timeval>()
    time.tv_sec = (millis / 1000).convert()
    time.tv_usec = (millis % 1000 * 1000).convert()
    setsockopt(socket, SOL_SOCKET, option, time.ptr, sizeOf<timeval>().convert())
}
