package opd.jvm

import java.security.SecureRandom
import java.util.Base64
import okio.ByteString
import okio.ByteString.Companion.toByteString

/**
 * Seals short secrets with a [master] key, which the app keeps in the iPhone's Keychain. Kotlin has no AES on every
 * system, so this uses HMAC-SHA256 for both halves of encrypt-then-MAC: as the keystream over a random
 * nonce and a counter, and, under a second key, as the tag. Both keys are derived from [master].
 *
 * The envelope is `0x02 || 16-byte nonce || ciphertext || 32-byte tag` in Base64; Android's starts with
 * `0x01`, so that neither is ever taken for the other.
 */
class Sealer(master: ByteArray, app: String) {
    private val streamKey = "$app stream".encodeToByteArray().toByteString().hmacSha256(master.toByteString())
    private val tagKey = "$app tag".encodeToByteArray().toByteString().hmacSha256(master.toByteString())

    init {
        require(master.size == KEY_LENGTH) { "a key of $KEY_LENGTH bytes" }
    }

    fun seal(plain: String): String {
        val nonce = ByteArray(NONCE_LENGTH).also { SecureRandom().nextBytes(it) }
        val head = byteArrayOf(VERSION) + nonce + stream(plain.encodeToByteArray(), nonce)
        return Base64.getEncoder().encodeToString(head + tag(head).toByteArray())
    }

    fun open(sealed: String): String? {
        val all = try {
            Base64.getDecoder().decode(sealed)
        } catch (e: IllegalArgumentException) {
            return null
        }
        if (all.size < 1 + NONCE_LENGTH + TAG_LENGTH || all[0] != VERSION) return null
        val head = all.copyOf(all.size - TAG_LENGTH)
        val expected = tag(head)
        var difference = 0
        for (at in 0 until TAG_LENGTH) difference = difference or (expected[at].toInt() xor all[head.size + at].toInt())
        if (difference != 0) return null
        val nonce = head.copyOfRange(1, 1 + NONCE_LENGTH)
        return stream(head.copyOfRange(1 + NONCE_LENGTH, head.size), nonce).decodeToString()
    }

    private fun tag(head: ByteArray): ByteString = head.toByteString().hmacSha256(tagKey)

    private fun stream(bytes: ByteArray, nonce: ByteArray): ByteArray {
        val out = bytes.copyOf()
        for (block in 0..(bytes.size - 1) / TAG_LENGTH) {
            val counter = ByteArray(4) { (block shr (24 - 8 * it)).toByte() }
            val pad = (nonce + counter).toByteString().hmacSha256(streamKey)
            for (at in 0 until minOf(TAG_LENGTH, bytes.size - block * TAG_LENGTH)) {
                val place = block * TAG_LENGTH + at
                out[place] = (out[place].toInt() xor pad[at].toInt()).toByte()
            }
        }
        return out
    }

    companion object {
        const val KEY_LENGTH = 32
        private const val VERSION: Byte = 0x02
        private const val NONCE_LENGTH = 16
        private const val TAG_LENGTH = 32

        fun newKey(): ByteArray = ByteArray(KEY_LENGTH).also { SecureRandom().nextBytes(it) }
    }
}
