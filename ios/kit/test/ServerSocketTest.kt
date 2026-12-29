import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import opd.jvm.Thread
import kotlin.test.Test
import kotlin.test.assertEquals

class ServerSocketTest {
    /** The app starts its server again when it comes back to the front, while a thread still waits in accept(). */
    @Test
    fun aPortIsFreeOnceItsServerIsClosed() {
        val here = InetAddress.getByName("127.0.0.1")
        var port = 0
        repeat(5) {
            val server = ServerSocket()
            server.bind(InetSocketAddress(here, port), 16)
            port = server.localPort
            val waiting = Thread({ runCatching { while (true) server.accept().close() } }, "waiting")
            waiting.isDaemon = true
            waiting.start()
            Socket(here, port).close()
            server.close()
        }
        assertEquals(true, port > 0)
    }
}
