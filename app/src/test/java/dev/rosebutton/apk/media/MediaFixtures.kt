package dev.rosebutton.apk.media

import org.json.JSONArray
import org.json.JSONObject

internal object MediaFixtures {
    fun readText(name: String): String {
        val stream = MediaFixtures::class.java.getResourceAsStream("/media/$name")
            ?: error("missing fixture /media/$name")
        return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
    }

    fun jsonObject(name: String): LinkedHashMap<String, Any?> = toMap(JSONObject(readText(name)))

    fun toMap(obj: JSONObject): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            out[key] = toValue(obj.get(key))
        }
        return out
    }

    fun toValue(value: Any?): Any? = when (value) {
        null, JSONObject.NULL -> null
        is JSONObject -> toMap(value)
        is JSONArray -> (0 until value.length()).map { toValue(value.get(it)) }
        else -> value
    }

    fun cases(name: String): List<Map<String, Any?>> {
        val root = jsonObject(name)
        val list = root["cases"] as? List<*> ?: error("fixture $name has no cases array")
        return list.map { it as Map<String, Any?> }
    }
}
