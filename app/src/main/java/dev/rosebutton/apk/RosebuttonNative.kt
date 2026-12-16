package dev.rosebutton.apk

import android.webkit.JavascriptInterface

/** window.RosebuttonNative: every method returns a JSON string; calls arrive on the JavaBridge thread. */
class RosebuttonNative {
    @JavascriptInterface
    fun status(): String = safe { BridgeRuntime.statusJson() }

    @JavascriptInterface
    fun state(): String = safe { BridgeRuntime.stateJson() }

    @JavascriptInterface
    fun components(): String = safe { BridgeRuntime.componentsJson() }

    @JavascriptInterface
    fun command(text: String?): String = safe {
        if (text == null) errorJson("E_ARGUMENT", "command text is null") else BridgeRuntime.commandJson(text)
    }

    @JavascriptInterface
    fun feedFrame(hex: String?): String = safe {
        if (hex == null) errorJson("E_ARGUMENT", "frame hex is null") else BridgeRuntime.feedFrameJson(hex)
    }

    @JavascriptInterface
    fun calibration(hex: String?): String = safe {
        if (hex == null) errorJson("E_ARGUMENT", "calibration hex is null") else BridgeRuntime.calibrationJson(hex)
    }

    @JavascriptInterface
    fun correlation(): String = safe { BridgeRuntime.correlationJson() }

    @JavascriptInterface
    fun setCorrelation(json: String?): String = safe {
        if (json == null) errorJson("E_ARGUMENT", "correlation JSON is null") else BridgeRuntime.setCorrelationJson(json)
    }

    @JavascriptInterface
    fun loadProfile(toml: String?): String = safe {
        if (toml == null) errorJson("E_ARGUMENT", "profile TOML is null") else BridgeRuntime.loadProfileJson(toml)
    }

    @JavascriptInterface
    fun profile(): String = safe { BridgeRuntime.profileJson() }

    @JavascriptInterface
    fun press(control: String?, event: String?, durationMs: Double): String = safe {
        if (control == null || event == null) errorJson("E_ARGUMENT", "control and event are required")
        else {
            val duration = if (durationMs.isFinite() && durationMs > 0.0) durationMs.toLong() else 0L
            BridgeRuntime.pressJson(control, event, duration)
        }
    }

    @JavascriptInterface
    fun measureDemo(): String = safe { BridgeRuntime.measureDemoJson() }

    @JavascriptInterface
    fun syncHost(url: String?): String = safe {
        if (url == null) errorJson("E_ARGUMENT", "url is null") else BridgeRuntime.syncHostJson(url)
    }

    private inline fun safe(block: () -> String): String = try {
        block()
    } catch (t: Throwable) {
        errorJson("E_INTERNAL", t.message ?: t.javaClass.simpleName)
    }

    private fun errorJson(code: String, message: String): String =
        dev.rosebutton.apk.bridge.Json.stringify(
            dev.rosebutton.apk.bridge.Json.obj("ok" to false, "code" to code, "message" to message),
        )
}
