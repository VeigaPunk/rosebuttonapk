@file:OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class, kotlin.uuid.ExperimentalUuidApi::class)

package java.util

import kotlin.io.encoding.Base64 as Codec

class Locale private constructor(private val tag: String) {
    val language: String get() = tag.substringBefore('-')
    fun toLanguageTag() = tag

    companion object {
        val ROOT = Locale("")
        val US = Locale("en-US")
        val ENGLISH = Locale("en")
        fun getDefault() = US
    }
}

class UUID private constructor(private val value: kotlin.uuid.Uuid) {
    override fun toString() = value.toString()
    override fun equals(other: Any?) = other is UUID && other.value == value
    override fun hashCode() = value.hashCode()

    companion object {
        fun randomUUID() = UUID(kotlin.uuid.Uuid.random())
        fun fromString(text: String) = UUID(kotlin.uuid.Uuid.parse(text))
    }
}

object Base64 {
    class Encoder internal constructor(private val codec: Codec) {
        fun encodeToString(bytes: ByteArray): String = codec.encode(bytes)
        fun encode(bytes: ByteArray): ByteArray = codec.encodeToByteArray(bytes)
        fun withoutPadding() = Encoder(codec.withPadding(Codec.PaddingOption.ABSENT))
    }

    class Decoder internal constructor(private val codec: Codec) {
        fun decode(text: String): ByteArray = codec.decode(text)
        fun decode(bytes: ByteArray): ByteArray = codec.decode(bytes)
    }

    fun getEncoder() = Encoder(Codec.Default)
    fun getDecoder() = Decoder(Codec.Default.withPadding(Codec.PaddingOption.PRESENT_OPTIONAL))
    fun getMimeDecoder() = Decoder(Codec.Mime.withPadding(Codec.PaddingOption.PRESENT_OPTIONAL))
    fun getUrlEncoder() = Encoder(Codec.UrlSafe)
    fun getUrlDecoder() = Decoder(Codec.UrlSafe.withPadding(Codec.PaddingOption.PRESENT_OPTIONAL))
}

/** Sorted at every look, which is enough for the few entries the apps keep in one. */
class TreeMap<K : Comparable<K>, V>(private val kept: MutableMap<K, V> = HashMap()) : AbstractMutableMap<K, V>() {
    override fun put(key: K, value: V): V? = kept.put(key, value)

    override val entries: MutableSet<MutableMap.MutableEntry<K, V>>
        get() = kept.entries.sortedBy { it.key }.toMutableSet()

    override fun get(key: K): V? = kept[key]
    override fun containsKey(key: K): Boolean = kept.containsKey(key)
    override fun remove(key: K): V? = kept.remove(key)
    override fun clear() = kept.clear()
}
