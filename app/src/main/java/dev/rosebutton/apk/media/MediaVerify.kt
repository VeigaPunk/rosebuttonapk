package dev.rosebutton.apk.media

/**
 * Portable media verification verdict over probe maps.
 *
 * The verdict is deliberately a portable subset of ytchan `verify_probe`: checks that Android
 * framework metadata can observe are evaluated, unknown constraints are `skipped`, and the
 * result always carries `portable: true` and `host_authoritative: true` so callers never mistake
 * a device pass for the host's full `media verify`.
 */
object MediaVerify {
    fun verify(
        probe: Map<String, Any?>,
        platformMap: Map<String, Any?>,
        role: String,
    ): LinkedHashMap<String, Any?> {
        val pid = (platformMap["id"] as? String)?.trim()?.lowercase() ?: ""
        val r = role.trim().lowercase()
        val target = MediaPolicy.targetFor(platformMap, r)
        if (target == null) {
            val shownPlatform = pid.ifEmpty { "unknown" }
            return error(
                shownPlatform,
                r,
                "E_ARGUMENT",
                "no $r target for platform $shownPlatform",
            )
        }
        val checks = MediaPolicy.portableChecks(probe, platformMap, r)
        val out = LinkedHashMap<String, Any?>()
        out["ok"] = MediaPolicy.verifyVerdict(checks)
        out["platform"] = target.platform.ifEmpty { pid }
        out["role"] = r
        out["checks"] = checks
        out["portable"] = true
        out["host_authoritative"] = true
        return out
    }

    fun verify(
        probe: Map<String, Any?>,
        catalog: Map<String, Any?>,
        platform: String,
        role: String,
    ): LinkedHashMap<String, Any?> {
        val pm = MediaPolicy.findPlatform(catalog, platform)
            ?: return error(
                platform.trim().lowercase(),
                role.trim().lowercase(),
                "E_ARGUMENT",
                "unknown platform: $platform",
            )
        return verify(probe, pm, role)
    }

    fun verifyVerdict(checks: List<Map<String, Any?>>): Boolean = MediaPolicy.verifyVerdict(checks)

    private fun error(
        platform: String,
        role: String,
        code: String,
        message: String,
    ): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["ok"] = false
        out["code"] = code
        out["message"] = message
        out["platform"] = platform
        out["role"] = role
        out["checks"] = emptyList<LinkedHashMap<String, Any?>>()
        out["portable"] = true
        out["host_authoritative"] = true
        return out
    }
}
