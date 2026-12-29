@file:OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)

package okhttp3

import java.io.File
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.GeneralSecurityException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.X509TrustManager
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ByteVar
import kotlinx.cinterop.CPointer
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.IntVar
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.alloc
import kotlinx.cinterop.convert
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.cinterop.readBytes
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.sizeOf
import kotlinx.cinterop.usePinned
import kotlinx.cinterop.value
import okio.Buffer
import okio.Sink
import okio.Source
import okio.Timeout
import okio.buffer
import okio.use
import platform.CoreFoundation.CFArrayGetValueAtIndex
import platform.CoreFoundation.CFDataGetBytePtr
import platform.CoreFoundation.CFDataGetLength
import platform.CoreFoundation.CFRelease
import platform.Foundation.NSCondition
import platform.Foundation.NSData
import platform.Foundation.NSError
import platform.Foundation.NSHTTPURLResponse
import platform.Foundation.NSMutableURLRequest
import platform.Foundation.NSOperationQueue
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSURL
import platform.Foundation.NSURLAuthenticationChallenge
import platform.Foundation.NSURLAuthenticationMethodServerTrust
import platform.Foundation.NSURLCredential
import platform.Foundation.NSURLErrorCannotConnectToHost
import platform.Foundation.NSURLErrorCannotFindHost
import platform.Foundation.NSURLErrorDNSLookupFailed
import platform.Foundation.NSURLErrorDataNotAllowed
import platform.Foundation.NSURLErrorNotConnectedToInternet
import platform.Foundation.NSURLErrorTimedOut
import platform.Foundation.NSURLRequest
import platform.Foundation.NSURLRequestReloadIgnoringLocalCacheData
import platform.Foundation.NSURLResponse
import platform.Foundation.NSURLSession
import platform.Foundation.NSURLSessionAuthChallengeCancelAuthenticationChallenge
import platform.Foundation.NSURLSessionAuthChallengeDisposition
import platform.Foundation.NSURLSessionAuthChallengePerformDefaultHandling
import platform.Foundation.NSURLSessionAuthChallengeUseCredential
import platform.Foundation.NSURLSessionConfiguration
import platform.Foundation.NSURLSessionDataDelegateProtocol
import platform.Foundation.NSURLSessionDataTask
import platform.Foundation.NSURLSessionResponseAllow
import platform.Foundation.NSURLSessionResponseDisposition
import platform.Foundation.NSURLSessionTask
import platform.Foundation.create
import platform.Foundation.credentialForTrust
import platform.Foundation.serverTrust
import platform.Foundation.setHTTPMethod
import platform.Foundation.setValue
import platform.Security.SecCertificateCopyData
import platform.Security.SecCertificateRef
import platform.Security.SecTrustCopyCertificateChain
import platform.Security.SecTrustRef
import platform.darwin.NSObject
import platform.posix.SOL_SOCKET
import platform.posix.SO_NOSIGPIPE
import platform.posix.memcpy
import platform.posix.send
import platform.posix.setsockopt

internal fun quieten(socket: Int) = memScoped {
    val on = alloc<IntVar>()
    on.value = 1
    setsockopt(socket, SOL_SOCKET, SO_NOSIGPIPE, on.ptr, sizeOf<IntVar>().convert())
    Unit
}

internal fun family(family: Int, size: Int) = byteArrayOf(size.toByte(), family.toByte())
internal fun sendQuietly(socket: Int, bytes: CPointer<ByteVar>, count: Int): Int = send(socket, bytes, count.convert(), 0).toInt()

/** `https` through NSURLSession, which checks the certificate and the name unless a certificate is pinned. */
internal class SecureTransport(private val limits: Limits) {
    private val lock = NSCondition()
    private var session: NSURLSession? = null
    private var delegate: Delegate? = null

    /** The next request opens connections of its own. */
    fun reset() {
        lock.lock()
        session?.finishTasksAndInvalidate()
        session = null
        lock.unlock()
    }

    fun exchange(request: Request, abort: Abort): Exchange {
        val asked = NSMutableURLRequest(uRL = NSURL.URLWithString(request.url.toString()) ?: throw IOException("the address could not be used"))
        asked.setHTTPMethod(request.method)
        request.headers.forEach { (name, value) -> asked.setValue(value, forHTTPHeaderField = name) }
        asked.setCachePolicy(NSURLRequestReloadIgnoringLocalCacheData)

        // A body goes through a file, so that its size does not matter.
        val body = request.body?.let { body ->
            File.createTempFile("request", ".body", File(NSTemporaryDirectory())).also { file ->
                try {
                    file.outputStream().use { out -> FileSink(out).buffer().use(body::writeTo) }
                } catch (e: Throwable) {
                    file.delete()
                    throw e
                }
            }
        }
        val pipe = Pipe(body)
        lock.lock()
        val open = session ?: Delegate(limits.trust).let {
            delegate = it
            NSURLSession.sessionWithConfiguration(configuration(), it, NSOperationQueue()).also { made -> session = made }
        }
        val task: NSURLSessionTask = if (body != null) open.uploadTaskWithRequest(asked, fromFile = NSURL.fileURLWithPath(body.path)) else open.dataTaskWithRequest(asked)
        delegate?.add(task, pipe)
        lock.unlock()
        pipe.task = task
        abort.set {
            task.cancel()
            pipe.end(IOException("Canceled"))
        }
        task.resume()
        val answer = pipe.awaitAnswer()
        val headers = answer.allHeaderFields.entries.map { (name, value) -> name.toString() to value.toString() }
            .filter { (name, _) -> !name.equals("Content-Encoding", ignoreCase = true) }
            // The length is that of the packed form when it was packed.
            .let { all -> if (answer.allHeaderFields.keys.any { it.toString().equals("Content-Encoding", true) }) all.filter { !it.first.equals("Content-Length", true) } else all }
        return Exchange(answer.statusCode.toInt(), "", Headers(headers), pipe.buffer(), Protocol.HTTP_2)
    }

    private fun configuration() = NSURLSessionConfiguration.ephemeralSessionConfiguration.apply {
        // iOS counts from the last byte in either direction, like OkHttp's read timeout.
        timeoutIntervalForRequest = if (limits.read == 0L) 7.0 * 24 * 3600 else limits.read / 1000.0
        timeoutIntervalForResource = if (limits.call == 0L) 7.0 * 24 * 3600 else limits.call / 1000.0
        HTTPCookieStorage = null
        HTTPShouldSetCookies = false
        URLCache = null
        URLCredentialStorage = null
        waitsForConnectivity = false
        HTTPMaximumConnectionsPerHost = 8
    }
}

private class FileSink(private val out: java.io.OutputStream) : Sink {
    override fun write(source: Buffer, byteCount: Long) = out.write(source.readByteArray(byteCount))
    override fun flush() = out.flush()
    override fun timeout() = Timeout.NONE
    override fun close() = Unit
}

/** Bytes from the session's queue to the thread that reads them. A slow reader makes the server wait. */
private class Pipe(private val body: File?) : Source {
    private val state = NSCondition()
    private val kept = Buffer()
    private var answer: NSHTTPURLResponse? = null
    private var problem: IOException? = null
    private var ended = false
    private var paused = false
    var task: NSURLSessionTask? = null

    fun awaitAnswer(): NSHTTPURLResponse {
        state.lock()
        try {
            while (answer == null && !ended) state.wait()
            return answer ?: throw problem ?: IOException("no answer")
        } finally {
            state.unlock()
        }
    }

    fun answered(response: NSHTTPURLResponse) {
        state.lock()
        answer = response
        state.broadcast()
        state.unlock()
    }

    fun add(data: NSData) {
        val length = data.length.toInt()
        if (length == 0) return
        val bytes = ByteArray(length).also { copy -> copy.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) } }
        state.lock()
        if (!ended) kept.write(bytes)
        if (kept.size > FULL && !paused) {
            paused = true
            task?.suspend()
        }
        state.broadcast()
        state.unlock()
    }

    fun end(problem: IOException?) {
        state.lock()
        if (!ended) {
            ended = true
            this.problem = problem
        }
        state.broadcast()
        state.unlock()
        body?.delete()
    }

    override fun read(sink: Buffer, byteCount: Long): Long {
        state.lock()
        try {
            while (kept.size == 0L && !ended) state.wait()
            if (kept.size == 0L) return problem?.let { throw it } ?: -1
            val count = kept.read(sink, byteCount)
            if (paused && kept.size < FULL / 4) {
                paused = false
                task?.resume()
            }
            return count
        } finally {
            state.unlock()
        }
    }

    override fun timeout() = Timeout.NONE
    override fun close() {
        task?.cancel()
        end(IOException("closed"))
    }

    private companion object {
        const val FULL = 4L * 1024 * 1024
    }
}

private class Delegate(private val trust: X509TrustManager?) : NSObject(), NSURLSessionDataDelegateProtocol {
    private val pipes = mutableMapOf<ULong, Pipe>()

    fun add(task: NSURLSessionTask, pipe: Pipe) = opd.jvm.synchronized(this) { pipes[task.taskIdentifier] = pipe }
    private fun pipe(task: NSURLSessionTask) = opd.jvm.synchronized(this) { pipes[task.taskIdentifier] }

    override fun URLSession(
        session: NSURLSession, dataTask: NSURLSessionDataTask, didReceiveResponse: NSURLResponse, completionHandler: (NSURLSessionResponseDisposition) -> Unit,
    ) {
        (didReceiveResponse as? NSHTTPURLResponse)?.let { pipe(dataTask)?.answered(it) }
        completionHandler(NSURLSessionResponseAllow)
    }

    override fun URLSession(session: NSURLSession, dataTask: NSURLSessionDataTask, didReceiveData: NSData) {
        pipe(dataTask)?.add(didReceiveData)
    }

    override fun URLSession(session: NSURLSession, task: NSURLSessionTask, didCompleteWithError: NSError?) {
        val pipe = opd.jvm.synchronized(this) { pipes.remove(task.taskIdentifier) }
        pipe?.end(didCompleteWithError?.let(::problem))
    }

    /** Redirects are followed by the client itself, which knows what may go along. */
    override fun URLSession(
        session: NSURLSession, task: NSURLSessionTask, willPerformHTTPRedirection: NSHTTPURLResponse, newRequest: NSURLRequest, completionHandler: (NSURLRequest?) -> Unit,
    ) = completionHandler(null)

    override fun URLSession(
        session: NSURLSession, didReceiveChallenge: NSURLAuthenticationChallenge, completionHandler: (NSURLSessionAuthChallengeDisposition, NSURLCredential?) -> Unit,
    ) {
        val space = didReceiveChallenge.protectionSpace
        val server = space.serverTrust
        if (trust == null || space.authenticationMethod != NSURLAuthenticationMethodServerTrust || server == null) {
            return completionHandler(NSURLSessionAuthChallengePerformDefaultHandling, null)
        }
        try {
            trust.checkServerTrusted(chain(server), "UNKNOWN")
            completionHandler(NSURLSessionAuthChallengeUseCredential, NSURLCredential.credentialForTrust(server))
        } catch (e: GeneralSecurityException) {
            completionHandler(NSURLSessionAuthChallengeCancelAuthenticationChallenge, null)
        }
    }

    private fun chain(server: SecTrustRef): Array<X509Certificate> {
        val all = SecTrustCopyCertificateChain(server) ?: return emptyArray()
        val leaf = CFArrayGetValueAtIndex(all, 0)
        @Suppress("UNCHECKED_CAST")
        val data = SecCertificateCopyData(leaf as SecCertificateRef?)
        val bytes = CFDataGetBytePtr(data)?.readBytes(CFDataGetLength(data).toInt())
        CFRelease(data)
        CFRelease(all)
        return if (bytes == null) emptyArray() else arrayOf(X509Certificate(bytes))
    }

    private fun problem(error: NSError): IOException {
        val text = error.localizedDescription
        return when (error.code) {
            NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed -> UnknownHostException(text)
            NSURLErrorCannotConnectToHost, NSURLErrorNotConnectedToInternet, NSURLErrorDataNotAllowed -> ConnectException(text)
            NSURLErrorTimedOut -> SocketTimeoutException(text)
            in -1206L..-1200L -> SSLHandshakeException(text)
            // Refusing a certificate ends the task as if the app had cancelled it.
            -999L -> if (trust != null) SSLHandshakeException("the server's certificate is not the pinned one") else IOException("Canceled")
            else -> IOException(text)
        }
    }
}
