package dev.rosebutton.apk.bridge

/**
 * Helpers for the subset of the host rosebutton bridge protocol the APK loopback server speaks
 * (GET /clock, /events SSE, /tmux/dictionary), matching rosebutton's capture/bridge/client.ts
 * and bridge/server.mjs. Pure JVM so every shape is unit-testable.
 */
object BridgeProtocol {
    const val OBSERVATION_SCHEMA = "rosebutton.observation/1"

    // Same session grammar as rosebutton bridge/server.mjs sessionId().
    private val SESSION_PATTERN = Regex("^[A-Za-z0-9._:-]{1,128}$")

    fun validSession(value: String?): String? = value?.takeIf { SESSION_PATTERN.matches(it) }

    /** `/clock` body for the client's ClockReply: monotonic and realtime microseconds plus the evdev domain. */
    fun clockMap(monoUs: Long, realtimeUs: Long): LinkedHashMap<String, Any?> = Json.obj(
        "monoUs" to monoUs,
        "realtimeUs" to realtimeUs,
        "evdevClock" to "mono",
        "monotonicSource" to "System.nanoTime (CLOCK_MONOTONIC)",
        "realtimeSource" to "System.currentTimeMillis (CLOCK_REALTIME, millisecond resolution)",
    )

    /**
     * `/tmux/dictionary` body matching the client's TmuxRaw shape. The APK bridge has no tmux
     * session: listKeys carries a non-empty comment-only placeholder so the page's bridge client
     * accepts the connection while its command deriver keeps the fixture dictionary (zero bindings
     * are never adopted), instead of inventing bindings Android cannot execute.
     */
    fun tmuxDictionaryMap(): LinkedHashMap<String, Any?> = Json.obj(
        "sections" to Json.obj(
            "version" to "rosebutton-apk-bridge 0.1.0 (no tmux)",
            "prefix" to "prefix None\n",
            "prefix2" to "prefix2 None\n",
            "listKeys" to "# tmux is not available in the Android APK bridge; Android shortcut mappings live on the bridge tab.\n",
            "listCommands" to "# tmux is not available in the Android APK bridge.\n",
        ),
        "errors" to listOf(
            Json.obj(
                "section" to "tmux",
                "message" to "tmux is unavailable in the APK loopback bridge",
                "code" to null,
                "signal" to null,
                "timedOut" to false,
                "stdout" to "",
                "stderr" to "",
            ),
        ),
        "usedProbe" to false,
        "probeSocket" to null,
    )
}
