package dev.rosebutton.apk

import android.webkit.JavascriptInterface

/** window.RosebuttonNative: every method returns a JSON string; calls arrive on the JavaBridge thread. */
class RosebuttonNative(
    private val downloadWriter: (name: String, mime: String, text: String) -> String = { _, _, _ ->
        throw IllegalStateException("Downloads are unavailable")
    },
) {
    @JavascriptInterface
    fun exportFile(name: String?, mime: String?, text: String?): String = safe {
        val cleanName = RosebuttonExport.fileName(name)
            ?: return@safe errorJson("E_ARGUMENT", "invalid download file name")
        val cleanMime = RosebuttonExport.mimeType(mime) ?: "application/octet-stream"
        if (text == null || text.length > RosebuttonExport.MAX_TEXT_LENGTH) {
            return@safe errorJson("E_ARGUMENT", "export text is missing or too large")
        }
        try {
            val path = downloadWriter(cleanName, cleanMime, text)
            dev.rosebutton.apk.bridge.Json.stringify(
                dev.rosebutton.apk.bridge.Json.obj("ok" to true, "path" to path, "name" to cleanName),
            )
        } catch (t: Throwable) {
            errorJson("E_DOWNLOAD", "could not save to Downloads")
        }
    }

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
    fun profileText(): String = safe { BridgeRuntime.profileTextJson() }

    @JavascriptInterface
    fun resetProfile(): String = safe { BridgeRuntime.resetProfileJson() }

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
    fun syncHost(url: String?): String = safe { BridgeRuntime.syncHostJson(url) }

    @JavascriptInterface
    fun spatial(): String = safe { BridgeRuntime.spatialJson() }

    @JavascriptInterface
    fun spatialWindow(windowMs: Double): String = safe { BridgeRuntime.spatialWindowJson(windowMs) }

    @JavascriptInterface
    fun settings(): String = safe { BridgeRuntime.settingsJson() }

    @JavascriptInterface
    fun saveSettings(json: String?): String = safe {
        if (json == null) errorJson("E_ARGUMENT", "settings JSON is null") else BridgeRuntime.saveSettingsJson(json)
    }

    @JavascriptInterface
    fun openDesignCatalog(refresh: Boolean): String = safe { BridgeRuntime.openDesignCatalogJson(refresh) }

    @JavascriptInterface
    fun openDesignDryRun(requestJson: String?): String = safe {
        if (requestJson == null) errorJson("E_ARGUMENT", "request JSON is null")
        else BridgeRuntime.openDesignDryRunJson(requestJson)
    }

    @JavascriptInterface
    fun openDesignSubmit(requestJson: String?): String = safe {
        if (requestJson == null) errorJson("E_ARGUMENT", "request JSON is null")
        else BridgeRuntime.openDesignSubmitJson(requestJson)
    }

    @JavascriptInterface
    fun openDesignTaskStatus(taskId: String?): String = openDesignTaskStatus(taskId, null)

    @JavascriptInterface
    fun openDesignTaskStatus(taskId: String?, kind: String?): String = safe {
        if (taskId == null) errorJson("E_ARGUMENT", "task id is null")
        else BridgeRuntime.openDesignTaskStatusJson(taskId, kind)
    }

    @JavascriptInterface
    fun openDesignImageList(): String = safe { BridgeRuntime.openDesignImageListJson() }

    @JavascriptInterface
    fun openDesignImageMeta(id: String?): String = safe {
        if (id == null) errorJson("E_ARGUMENT", "image id is null")
        else BridgeRuntime.openDesignImageMetaJson(id)
    }

    @JavascriptInterface
    fun openDesignExportImage(id: String?, action: String?): String = safe {
        if (id == null || action == null) errorJson("E_ARGUMENT", "image id and action are required")
        else BridgeRuntime.openDesignExportImageJson(id, action)
    }

    @JavascriptInterface
    fun openDesignStageReference(base64: String?, name: String?, mime: String?): String =
        safe { BridgeRuntime.openDesignStageReferenceJson(base64, name, mime) }

    @JavascriptInterface
    fun openDesignOpenExternal(id: String?): String = safe {
        if (id == null) errorJson("E_ARGUMENT", "external id is null")
        else BridgeRuntime.openDesignOpenExternalJson(id)
    }

    @JavascriptInterface
    fun openDesignMediaList(): String = safe { BridgeRuntime.openDesignMediaListJson() }

    @JavascriptInterface
    fun openDesignMediaMeta(id: String?): String = safe {
        if (id == null) errorJson("E_ARGUMENT", "media id is null")
        else BridgeRuntime.openDesignMediaMetaJson(id)
    }

    @JavascriptInterface
    fun openDesignExportMedia(id: String?, action: String?): String = safe {
        if (id == null || action == null) errorJson("E_ARGUMENT", "media id and action are required")
        else BridgeRuntime.openDesignExportMediaJson(id, action)
    }

    @JavascriptInterface
    fun openDesignMediaVerify(id: String?, platform: String?): String = safe {
        if (id == null || platform == null) errorJson("E_ARGUMENT", "media id and platform are required")
        else BridgeRuntime.openDesignMediaVerifyJson(id, platform)
    }

    @JavascriptInterface
    fun openDesignNormalizeMedia(id: String?, platform: String?, role: String?): String =
        openDesignNormalizeMedia(id, platform, role, null)

    @JavascriptInterface
    fun openDesignNormalizeMedia(id: String?, platform: String?, role: String?, optionsJson: String?): String = safe {
        if (id == null || platform == null || role == null) {
            errorJson("E_ARGUMENT", "media id, platform and role are required")
        } else {
            BridgeRuntime.openDesignNormalizeMediaJson(id, platform, role, optionsJson)
        }
    }

    @JavascriptInterface
    fun openDesignBudget(): String = safe { BridgeRuntime.openDesignBudgetJson() }

    @JavascriptInterface
    fun openDesignSaveBudget(json: String?): String = safe {
        if (json == null) errorJson("E_ARGUMENT", "budget JSON is null")
        else BridgeRuntime.openDesignSaveBudgetJson(json)
    }

    @JavascriptInterface
    fun directionPlatforms(): String = safe { BridgeRuntime.directionPlatformsJson() }

    @JavascriptInterface
    fun directionPlan(platform: String?, role: String?): String = safe {
        if (platform == null || role == null) errorJson("E_ARGUMENT", "platform and role are required")
        else BridgeRuntime.directionPlanJson(platform, role)
    }

    @JavascriptInterface
    fun directionSpatial(inputJson: String?): String = safe {
        if (inputJson == null) errorJson("E_ARGUMENT", "direction input JSON is null")
        else BridgeRuntime.directionSpatialJson(inputJson)
    }

    @JavascriptInterface
    fun probeServices(): String = safe { BridgeRuntime.probeServicesJson() }

    @JavascriptInterface
    fun selfImproveHistory(): String = safe { BridgeRuntime.selfImproveHistoryJson() }

    @JavascriptInterface
    fun saveSelfImproveHistory(json: String?): String = safe {
        if (json == null) errorJson("E_ARGUMENT", "history JSON is null")
        else BridgeRuntime.saveSelfImproveHistoryJson(json)
    }

    @JavascriptInterface
    fun irStatus(): String = safe { BridgeRuntime.irStatusJson() }

    @JavascriptInterface
    fun irTransmit(json: String?): String = safe {
        if (json == null) errorJson("E_ARGUMENT", "IR request JSON is null")
        else BridgeRuntime.irTransmitJson(json)
    }

    private inline fun safe(block: () -> String): String = try {
        block()
    } catch (t: Throwable) {
        errorJson("E_INTERNAL", "internal bridge error")
    }

    private fun errorJson(code: String, message: String): String =
        dev.rosebutton.apk.bridge.Json.stringify(
            dev.rosebutton.apk.bridge.Json.obj("ok" to false, "code" to code, "message" to message),
        )
}
