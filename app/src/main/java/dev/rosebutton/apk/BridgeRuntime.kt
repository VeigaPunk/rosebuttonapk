package dev.rosebutton.apk

import android.content.Context
import android.util.Log
import dev.rosebutton.apk.bridge.CalibratedImu
import dev.rosebutton.apk.bridge.CorrelationEngine
import dev.rosebutton.apk.bridge.DecodedInput
import dev.rosebutton.apk.bridge.ForceController
import dev.rosebutton.apk.bridge.Hex
import dev.rosebutton.apk.bridge.ImuCalibration
import dev.rosebutton.apk.bridge.InputDecoder
import dev.rosebutton.apk.bridge.Json
import dev.rosebutton.apk.bridge.MotionSample
import dev.rosebutton.apk.bridge.OutputState
import dev.rosebutton.apk.bridge.PhysicsWindow
import dev.rosebutton.apk.bridge.ProfileEngine
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

/** Process-wide bridge state shared by window.RosebuttonNative, the loopback HTTP server and USB. */
object BridgeRuntime {
    const val VERSION = "0.1.0"
    const val PORT = 5190
    const val SCHEMA = "rosebutton.bridge.v1"

    val engine = ProfileEngine()
    val physicsWindow = PhysicsWindow(200)
    val output: OutputState get() = engine.output

    @Volatile private var lastInput: DecodedInput? = null
    @Volatile private var lastInputJson: LinkedHashMap<String, Any?>? = null
    @Volatile private var lastPhysicsJson: LinkedHashMap<String, Any?>? = null
    @Volatile private var correlationValue: Any? = null
    @Volatile private var hostStateValue: Any? = null
    @Volatile private var calibrationValue: ImuCalibration? = null
    @Volatile private var updatedMs: Long = System.currentTimeMillis()
    @Volatile private var lastPointerEvents: List<LinkedHashMap<String, Any?>> = emptyList()
    @Volatile private var initialized = false
    @Volatile var httpListening: Boolean = false
    @Volatile var usbStatus: String = "inactive"
    @Volatile var usbConnected: Boolean = false
    @Volatile var usbVendorId: Int = 0
    @Volatile var usbProductId: Int = 0
    @Volatile var usbDeviceName: String? = null
    @Volatile private var usbTransport: DualSenseUsb? = null
    private val startNanos = System.nanoTime()

    fun init(context: Context) {
        if (initialized) return
        synchronized(this) {
            if (initialized) return
            engine.androidExecutor = { command -> AndroidActionExecutor.execute(command) }
            loadBundledProfile(context.applicationContext)
            try {
                val usb = DualSenseUsb(context.applicationContext, this)
                usbTransport = usb
                usb.start()
            } catch (t: Throwable) {
                Log.w("Rosebutton", "USB DualSense path unavailable: ${t.message}")
                usbStatus = "unavailable: ${t.message ?: t.javaClass.simpleName}"
            }
            try {
                val server = BridgeHttpServer(this)
                server.start()
            } catch (t: Throwable) {
                Log.w("Rosebutton", "loopback server failed to start: ${t.message}")
                httpListening = false
            }
            initialized = true
        }
    }

    /** Prefer an assets/profiles/android.toml bundled at integration; otherwise keep DefaultProfile. */
    private fun loadBundledProfile(context: Context) {
        for (asset in listOf("profiles/android.toml", "android.toml")) {
            try {
                val toml = context.assets.open(asset).bufferedReader(Charsets.UTF_8).use { it.readText() }
                val result = engine.loadProfileJson(toml, nowMs())
                if (result["ok"] == true) return
            } catch (_: java.io.IOException) {
            } catch (_: Throwable) {
            }
        }
    }

    fun nowMs(): Long = (System.nanoTime() - startNanos) / 1_000_000L

    private fun touch(now: Long = System.currentTimeMillis()) {
        updatedMs = now
    }

    private fun error(code: String, message: String): LinkedHashMap<String, Any?> =
        Json.obj("ok" to false, "code" to code, "message" to message)

    private fun componentsList(): List<LinkedHashMap<String, Any?>> = listOf(
        Json.obj(
            "id" to "motion",
            "provides" to listOf("accelerometer", "gyroscope", "derived_axes", "pitch_roll_tilt", "still_detection"),
            "replaces" to listOf(
                "hw.accelerometer=no", "hw.gyroscope=no",
                "android.hardware.sensor.accelerometer", "android.hardware.sensor.gyroscope",
            ),
            "available" to true,
        ),
        Json.obj(
            "id" to "force",
            "provides" to listOf(
                "rumble", "adaptive_triggers", "haptic_power", "lightbar", "player_leds",
                "audio_path", "audio_volume",
            ),
            "replaces" to listOf("absent DualSense output bridge", "hw.audioOutput=no"),
            "available" to true,
        ),
        Json.obj(
            "id" to "audio",
            "provides" to listOf("stereo_audio", "stereo_levels", "stereo_balance", "correlation"),
            "replaces" to listOf(
                "hw.audioInput=no", "hw.audioOutput=no", "android.hardware.microphone",
            ),
            "available" to true,
        ),
        Json.obj(
            "id" to "touchpad",
            "provides" to listOf("touch_contacts", "touchpad_click", "pointer_motion", "stick_mouse", "scroll", "gyro_pointer"),
            "replaces" to listOf("absent DualSense touchpad surface", "hw.touchpad0=no"),
            "available" to true,
        ),
        Json.obj(
            "id" to "commands",
            "provides" to listOf("command_grammar", "force_frames", "output_interpretation"),
            "replaces" to listOf("absent DualSense command bridge"),
            "available" to true,
        ),
        Json.obj(
            "id" to "profile",
            "provides" to listOf("shortcut_profile", "long_press", "android_actions", "launchers", "profile_switch"),
            "replaces" to listOf("absent Android shortcut mapper"),
            "available" to true,
        ),
    )

    private fun profileSummary(): LinkedHashMap<String, Any?> = Json.obj(
        "name" to "android",
        "profiles" to engine.config.profiles,
        "active" to engine.activeProfile,
        "buttons" to 21,
    )

    private fun touchpadState(): LinkedHashMap<String, Any?> {
        val input = lastInput
        val contacts = ArrayList<LinkedHashMap<String, Any?>>()
        if (input != null) {
            for (tp in input.touch) {
                contacts.add(
                    Json.obj(
                        "slot" to tp.slot, "id" to tp.id, "x" to tp.x, "y" to tp.y,
                        "nx" to tp.nx, "ny" to tp.ny,
                    ),
                )
            }
        }
        return Json.obj("contacts" to contacts, "click" to (input?.touchpadClick ?: false))
    }

    private fun stateMap(): LinkedHashMap<String, Any?> = Json.obj(
        "schema" to SCHEMA,
        "updated_ms" to updatedMs,
        "input" to lastInputJson,
        "physics" to lastPhysicsJson,
        "force" to output.toView(),
        "touchpad" to touchpadState(),
        "components" to componentsList(),
        "profile" to profileSummary(),
        "correlation" to correlationValue,
        "host_state" to hostStateValue,
    )

    private fun hardwareStatus(): LinkedHashMap<String, Any?> = Json.obj(
        "usb" to Json.obj(
            "connected" to usbConnected,
            "status" to usbStatus,
            "vendor_id" to usbVendorId,
            "product_id" to usbProductId,
            "device" to usbDeviceName,
        ),
        "su" to Json.obj("available" to AndroidActionExecutor.isSuAvailable()),
        "loopback" to Json.obj("host" to "127.0.0.1", "port" to PORT, "listening" to httpListening),
    )

    @Synchronized
    fun statusJson(): String {
        val map = Json.obj(
            "ok" to true,
            "name" to "rosebutton",
            "version" to VERSION,
            "bridgePort" to PORT,
            "profile" to profileSummary(),
            "hardware" to hardwareStatus(),
        )
        return Json.stringify(map)
    }

    @Synchronized
    fun stateJson(): String = Json.stringify(stateMap())

    fun stateMapCopy(): LinkedHashMap<String, Any?> = synchronized(this) { stateMap() }

    @Synchronized
    fun componentsJson(): String = Json.stringify(Json.obj("ok" to true, "components" to componentsList()))

    @Synchronized
    fun commandJson(text: String): String {
        val result = ForceController.execute(output, text, System.currentTimeMillis())
        touch()
        if (result["ok"] == true) {
            val usbHex = result["wire_hex"] as? String
            if (usbHex != null && usbConnected) {
                val bytes = Hex.parse(usbHex)
                if (bytes != null) usbTransport?.sendOutput(bytes)
            }
        }
        return Json.stringify(result)
    }

    @Synchronized
    fun feedFrameJson(hex: String): String {
        val bytes = Hex.parse(hex)
        if (bytes == null || bytes.isEmpty()) return Json.stringify(error("E_SYNTAX", "invalid hex frame"))
        return Json.stringify(feedFrameBytes(bytes))
    }

    @Synchronized
    fun feedFrameBytes(bytes: ByteArray): LinkedHashMap<String, Any?> {
        val productId = if (usbConnected && usbProductId != 0) usbProductId else InputDecoder.PID_DUALSENSE
        val input = InputDecoder.decodeWire(bytes, productId, calibrationValue)
            ?: return error("E_FRAME", "unrecognized DualSense input frame (expected 64/78/10-byte wire hex)")
        if (input.crcOk == false) {
            return error("E_CRC", "DualSense Bluetooth 0x31 CRC mismatch")
        }
        lastInput = input
        lastInputJson = input.toJson()
        if (input.audioVariant) {
            touch()
            return Json.obj("ok" to true, "input" to lastInputJson, "physics" to lastPhysicsJson, "audio_variant" to true)
        }
        val cal: CalibratedImu = input.calibrated(calibrationValue)
        val sample = MotionSample(
            sensorTicks = input.sensorTimestamp,
            gyroDps = cal.gyroKernelDps,
            accelG = cal.accelG,
            timeMs = nowMs().toDouble(),
        )
        physicsWindow.add(sample)
        lastPhysicsJson = physicsWindow.view()
        val outcome = engine.processInput(input, nowMs())
        lastPointerEvents = outcome.pointer
        touch()
        return Json.obj("ok" to true, "input" to lastInputJson, "physics" to lastPhysicsJson)
    }

    @Synchronized
    fun calibrationJson(hex: String): String {
        val bytes = Hex.parse(hex)
        if (bytes == null) return Json.stringify(error("E_SYNTAX", "invalid calibration hex"))
        val parsed = InputDecoder.parseCalibration(bytes)
            ?: return Json.stringify(error("E_CALIBRATION", "not a DualSense feature report 0x05 (41 or 40 bytes)"))
        calibrationValue = parsed
        engine.calibration = parsed
        touch()
        return Json.stringify(Json.obj("ok" to true))
    }

    @Synchronized
    fun correlationJson(): String {
        val value = correlationValue
        return if (value == null) "null" else Json.stringify(value)
    }

    @Synchronized
    fun setCorrelationJson(json: String): String {
        val parsed = try {
            val trimmed = json.trim()
            if (!trimmed.startsWith("{")) return Json.stringify(error("E_JSON", "correlation report must be a JSON object"))
            orgJsonToKotlin(JSONObject(trimmed))
        } catch (t: Throwable) {
            return Json.stringify(error("E_JSON", "invalid correlation JSON: ${t.message}"))
        }
        correlationValue = parsed
        touch()
        return Json.stringify(Json.obj("ok" to true))
    }

    @Synchronized
    fun loadProfileJson(toml: String): String {
        val result = engine.loadProfileJson(toml, nowMs())
        touch()
        return Json.stringify(result)
    }

    @Synchronized
    fun profileJson(): String = Json.stringify(engine.profileResultJson())

    @Synchronized
    fun pressJson(control: String, event: String, durationMs: Long): String {
        val result = engine.press(control, event, durationMs, nowMs())
        touch()
        return Json.stringify(result)
    }

    @Synchronized
    fun measureDemoJson(): String {
        val report = CorrelationEngine.measureDemo()
        correlationValue = report
        touch()
        return Json.stringify(report)
    }

    fun syncHostJson(url: String): String {
        val base = url.trim().trimEnd('/')
        if (!(base.startsWith("http://") || base.startsWith("https://"))) {
            return Json.stringify(error("E_ARGUMENT", "syncHost url must start with http:// or https://"))
        }
        val fetched = try {
            val conn = (URL("$base/state").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 3000
                readTimeout = 3000
                setRequestProperty("Accept", "application/json")
            }
            try {
                val code = conn.responseCode
                if (code !in 200..299) return Json.stringify(error("E_HOST", "host returned HTTP $code"))
                val text = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                orgJsonToKotlin(JSONObject(text))
            } finally {
                conn.disconnect()
            }
        } catch (t: Throwable) {
            return Json.stringify(error("E_HOST", "cannot fetch $base/state: ${t.message ?: t.javaClass.simpleName}"))
        }
        synchronized(this) {
            hostStateValue = fetched
            touch()
        }
        return Json.stringify(Json.obj("ok" to true))
    }

    fun applyCalibrationBytes(bytes: ByteArray): Boolean {
        val parsed = InputDecoder.parseCalibration(bytes) ?: return false
        synchronized(this) {
            calibrationValue = parsed
            engine.calibration = parsed
        }
        return true
    }

    fun updateUsbStatus(
        connected: Boolean,
        status: String,
        vendorId: Int = 0,
        productId: Int = 0,
        deviceName: String? = null,
    ) {
        usbConnected = connected
        usbStatus = status
        usbVendorId = vendorId
        usbProductId = productId
        usbDeviceName = deviceName
    }

    fun lastPointerEvents(): List<LinkedHashMap<String, Any?>> = lastPointerEvents

    fun orgJsonToKotlin(value: Any?): Any? = when (value) {
        null, JSONObject.NULL -> null
        is JSONObject -> {
            val map = LinkedHashMap<String, Any?>()
            val keys = value.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                map[key] = orgJsonToKotlin(value.opt(key))
            }
            map
        }
        is JSONArray -> {
            val list = ArrayList<Any?>()
            for (i in 0 until value.length()) list.add(orgJsonToKotlin(value.opt(i)))
            list
        }
        else -> value
    }
}
