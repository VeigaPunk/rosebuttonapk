package java.security.cert

import java.security.GeneralSecurityException

class CertificateException(message: String? = null) : GeneralSecurityException(message)

/** A certificate as the server sent it. */
class X509Certificate internal constructor(val encoded: ByteArray)
