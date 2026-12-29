package javax.net.ssl

import java.io.IOException
import java.security.cert.X509Certificate

open class SSLException(message: String? = null) : IOException(message)
class SSLHandshakeException(message: String? = null) : SSLException(message)
class SSLPeerUnverifiedException(message: String? = null) : SSLException(message)

interface TrustManager

/** Asked for every connection of the client it is given to. An exception refuses the server. */
interface X509TrustManager : TrustManager {
    fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?)
    fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?)
    val acceptedIssuers: Array<X509Certificate>
}

class SSLSocketFactory internal constructor()

class SSLContext private constructor() {
    val socketFactory = SSLSocketFactory()

    @Suppress("UNUSED_PARAMETER")
    fun init(keys: Any?, trust: Array<out TrustManager>?, random: Any?) = Unit

    companion object {
        fun getInstance(@Suppress("UNUSED_PARAMETER") protocol: String) = SSLContext()
    }
}
