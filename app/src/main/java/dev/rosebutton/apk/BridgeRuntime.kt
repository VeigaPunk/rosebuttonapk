package dev.rosebutton.apk

import android.content.Context
import android.util.Log
import dev.rosebutton.apk.bridge.BridgeEventHub
import dev.rosebutton.apk.bridge.CorrelationEngine
import dev.rosebutton.apk.bridge.DecodedInput
import dev.rosebutton.apk.bridge.DefaultProfile
import dev.rosebutton.apk.bridge.DirectionCatalog
import dev.rosebutton.apk.bridge.DirectionPlan
import dev.rosebutton.apk.bridge.ForceController
import dev.rosebutton.apk.bridge.Hex
import dev.rosebutton.apk.bridge.HttpUrlConnectionTransport
import dev.rosebutton.apk.bridge.InMemoryHistoryBackend
import dev.rosebutton.apk.bridge.ImuCalibration
import dev.rosebutton.apk.bridge.InputDecoder
import dev.rosebutton.apk.bridge.Json
import dev.rosebutton.apk.bridge.MotionSample
import dev.rosebutton.apk.bridge.OpenDesignCodes
import dev.rosebutton.apk.bridge.OpenDesignException
import dev.rosebutton.apk.bridge.OpenDesignJson
import dev.rosebutton.apk.bridge.OpenDesignService
import dev.rosebutton.apk.bridge.OutputState
import dev.rosebutton.apk.bridge.Physics
import dev.rosebutton.apk.bridge.PhysicsWindow
import dev.rosebutton.apk.bridge.ProfileEngine
import dev.rosebutton.apk.bridge.SelfImproveHistoryStore
import dev.rosebutton.apk.bridge.SettingsStore
import dev.rosebutton.apk.bridge.SpatialComputer
import dev.rosebutton.apk.bridge.SpatialDirection
import dev.rosebutton.apk.bridge.TapDeviceInfo
import dev.rosebutton.apk.bridge.TapObservationEncoder
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutionException
import java.util.concurrent.Future

/** Process-wide bridge state shared by window.RosebuttonNative, the loopback HTTP server and USB. */
object BridgeRuntime {
    const val VERSION = "0.1.0"
    const val PORT = 5190
    const val SCHEMA = "rosebutton.bridge.v1"
    private const val DEFAULT_APP_VERSION = "0.4.0"
    private const val MAX_RAW_IMU_FRAMES = 512
    private const val RAW_IMU_FRAME_TTL_MS = 30_000L
    /** Placeholder while no SSE client listens; the encoder only reads it when collecting. */
    private val UNOBSERVED_DEVICE = TapDeviceInfo("", "", "", "")

    val engine = ProfileEngine()
    val physicsWindow = PhysicsWindow(200)
    // Retain the full spatial clamp range (20..2000 ms) so /spatial?window_ms=N can widen past
    // the 200 ms physics view; default /spatial and /state.spatial still filter to 200 ms.
    private val spatialHistory = PhysicsWindow(Physics.MAX_WINDOW_MS)
    val output: OutputState get() = engine.output

    @Volatile private var lastInput: DecodedInput? = null
    @Volatile private var lastImuInput: DecodedInput? = null
    // The `input` and `physics` views are rendered on first read, not per frame: USB streams at
    // 250 Hz or more while /state readers poll far slower. Guarded by `this`, like physicsWindow.
    private var viewInput: DecodedInput? = null
    private var inputView: LinkedHashMap<String, Any?>? = null
    private var physicsView: LinkedHashMap<String, Any?>? = null
    @Volatile private var correlationValue: Any? = null
    @Volatile private var hostStateValue: Any? = null
    @Volatile private var calibrationValue: ImuCalibration? = null
    @Volatile private var calibrationSource: String = "none"
    @Volatile private var calibrationError: String? = null
    private data class RawImuFrame(val bytes: ByteArray, val atMs: Long)
    private val rawImuFrames = ArrayDeque<RawImuFrame>()
    @Volatile private var service: OpenDesignService? = null
    @Volatile private var historyStore: SelfImproveHistoryStore? = null
    @Volatile private var appContext: Context? = null
    private val serviceLock = Any()
    private val directionLock = Any()
    @Volatile private var directionCatalogCache: DirectionCatalog? = null
    @Volatile private var directionCatalogLoaderOverride: (() -> String?)? = null
    @Volatile private var updatedMs: Long = System.currentTimeMillis()
    @Volatile private var lastPointerEvents: List<LinkedHashMap<String, Any?>> = emptyList()
    @Volatile private var initialized = false
    @Volatile var httpListening: Boolean = false
    @Volatile var usbStatus: String = "inactive"
    @Volatile var usbConnected: Boolean = false
    @Volatile var usbVendorId: Int = 0
    @Volatile var usbProductId: Int = 0
    @Volatile var usbDeviceName: String? = null
    @Volatile internal var usbOutput: UsbOutputSender? = null
    @Volatile internal var profileStore: ProfileStore? = null
    private var profileSaved = false
    private var profileText = DefaultProfile.TOML
    private var sentRevision = 0L
    private var scheduledRumble = 0L
    private val startNanos = System.nanoTime()
    private val tapEncoder = TapObservationEncoder()
    private val eventHub = BridgeEventHub()

    fun init(context: Context) {
        if (initialized) return
        synchronized(this) {
            if (initialized) return
            engine.androidExecutor = { command -> AndroidActionExecutor.enqueue(command) }
            engine.androidBusy = { AndroidActionExecutor.busy }
            profileStore = ProfileStore(File(context.applicationContext.filesDir, "profile.toml"))
            val app = context.applicationContext
            appContext = app
            loadStartupProfile()
            synchronized(serviceLock) {
                service = OpenDesignService(
                    settingsStore = SettingsStore(AndroidSettingsBackend(app)),
                    bundledCatalogLoader = {
                        try {
                            app.assets.open("studio/models.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
                        } catch (_: Throwable) {
                            OpenDesignService.classpathBundledCatalog()
                        }
                    },
                    generatedRoot = File(app.filesDir, "generated"),
                    taskDir = File(app.filesDir, "opendesign-tasks"),
                    transportFactory = { base, key -> HttpUrlConnectionTransport(base, key) },
                    networkEnabled = true,
                    exportOps = AndroidImageExportOps(app),
                    externalOps = AndroidExternalOpenOps(app),
                    loopbackProbe = { loopbackProbeMap() },
                    directionCatalogLoader = { loadDirectionCatalogJson() },
                    motionProbe = { motionProbeMap() },
                )
                historyStore = SelfImproveHistoryStore(AndroidHistoryBackend(app))
            }
            try {
                val usb = DualSenseUsb(context.applicationContext, this)
                usbOutput = UsbOutputSender(usb::sendOutput)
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

    private fun installProfileLocked(toml: String, saved: Boolean): LinkedHashMap<String, Any?> {
        val result = engine.loadProfileJson(toml, nowMs())
        if (result["ok"] == true) {
            profileText = toml
            profileSaved = saved
        }
        return result
    }

    /** The profile the user saved, or the built-in one when none is saved or it no longer parses. */
    private fun loadStartupProfile() {
        val saved = profileStore?.read()
        if (saved != null && installProfileLocked(saved, saved = true)["ok"] == true) return
        loadBundledProfile()
    }

    /** Prefer an assets/profiles/android.toml bundled at integration; otherwise use DefaultProfile. */
    private fun loadBundledProfile() {
        val context = appContext ?: return installDefaultProfile()
        for (asset in listOf("profiles/android.toml", "android.toml")) {
            try {
                val toml = context.assets.open(asset).bufferedReader(Charsets.UTF_8).use { it.readText() }
                if (installProfileLocked(toml, saved = false)["ok"] == true) return
            } catch (_: java.io.IOException) {
            } catch (_: Throwable) {
            }
        }
        installDefaultProfile()
    }

    private fun installDefaultProfile() {
        installProfileLocked(DefaultProfile.TOML, saved = false)
    }

    fun nowMs(): Long = (System.nanoTime() - startNanos) / 1_000_000L

    /** Host-bridge SSE subscribers receive live native-tap observations derived from input frames. */
    fun addEventListener(listener: BridgeEventHub.Listener) = eventHub.addListener(listener)

    fun removeEventListener(listener: BridgeEventHub.Listener) = eventHub.removeListener(listener)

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
            "available" to motionAvailable(),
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

    @Synchronized
    private fun motionAvailable(): Boolean =
        usbConnected || lastImuInput != null || rawImuFrames.isNotEmpty()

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

    private fun showInputLocked(input: DecodedInput?) {
        viewInput = input
        inputView = null
    }

    private fun inputViewLocked(): LinkedHashMap<String, Any?>? =
        inputView ?: viewInput?.toJson()?.also { inputView = it }

    private fun physicsViewLocked(): LinkedHashMap<String, Any?>? =
        physicsView ?: physicsWindow.view()?.also { physicsView = it }

    private fun addSampleLocked(input: DecodedInput, atMs: Long) {
        val cal = input.calibrated(calibrationValue)
        val sample = MotionSample(
            sensorTicks = input.sensorTimestamp,
            gyroDps = cal.gyroKernelDps,
            accelG = cal.accelG,
            timeMs = atMs.toDouble(),
        )
        physicsWindow.add(sample)
        spatialHistory.add(sample)
        physicsView = null
    }

    private fun clearSamplesLocked() {
        physicsWindow.clear()
        spatialHistory.clear()
        physicsView = null
        lastImuInput = null
        showInputLocked(null)
    }

    private fun stateMap(): LinkedHashMap<String, Any?> = Json.obj(
        "schema" to SCHEMA,
        "updated_ms" to updatedMs,
        "input" to inputViewLocked(),
        "physics" to physicsViewLocked(),
        "spatial" to spatialSnapshotLocked(Physics.DEFAULT_WINDOW_MS),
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
        "calibration" to calibrationStatus(),
        "su" to Json.obj("available" to AndroidActionExecutor.isSuAvailable()),
        "loopback" to Json.obj("host" to "127.0.0.1", "port" to PORT, "listening" to httpListening),
    )

    fun calibrationStatus(): LinkedHashMap<String, Any?> = Json.obj(
        "source" to calibrationSource,
        "available" to (calibrationValue != null),
        "error" to calibrationError,
    )

    @Suppress("DEPRECATION")
    fun appVersion(): String {
        val context = appContext ?: return DEFAULT_APP_VERSION
        return try {
            val info = context.packageManager.getPackageInfo(context.packageName, 0)
            info.versionName?.takeIf { it.isNotBlank() } ?: DEFAULT_APP_VERSION
        } catch (_: Throwable) {
            DEFAULT_APP_VERSION
        }
    }

    fun statusJson(): String {
        // The first check starts `su` and may wait on a root prompt; cache it before taking the lock.
        AndroidActionExecutor.isSuAvailable()
        return synchronized(this) { statusLocked() }
    }

    private fun statusLocked(): String {
        val map = Json.obj(
            "ok" to true,
            "name" to "rosebutton",
            "version" to VERSION,
            "appVersion" to appVersion(),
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

    fun commandJson(text: String): String {
        val result: LinkedHashMap<String, Any?>
        val write: Future<Boolean>?
        synchronized(this) {
            result = ForceController.execute(output, text, System.currentTimeMillis())
            touch()
            if (result["ok"] != true || !usbConnected) return Json.stringify(result)
            write = sendOutputLocked(required = true)
        }
        // Wait outside the lock: input frames keep flowing while the controller takes the write.
        val sent = try {
            write?.get() == true
        } catch (_: ExecutionException) {
            false
        }
        // The result also sits in the command history, so change it only under the lock.
        return synchronized(this) {
            if (!sent) {
                result["ok"] = false
                result["code"] = "E_SEND"
                result["message"] = "DualSense USB output write failed"
            }
            Json.stringify(result)
        }
    }

    /**
     * Sends the current output state to the attached controller when it changed, whether a command,
     * a profile action or a profile switch changed it, and ends a rumble after its duration: the
     * controller itself keeps the motors on until told otherwise.
     */
    private fun sendOutputLocked(required: Boolean): Future<Boolean>? {
        val sender = usbOutput
        if (!usbConnected || sender == null || output.revision == sentRevision) return null
        sentRevision = output.revision
        val rumble = output.rumbleRevision
        if (rumble != scheduledRumble) {
            scheduledRumble = rumble
            if (output.rumbleMs > 0) sender.schedule(output.rumbleMs.toLong()) { endRumble(rumble) }
        }
        return sender.submit(output.frameUsb(), required)
    }

    @Synchronized
    private fun endRumble(startedBy: Long) {
        if (output.rumbleRevision != startedBy) return
        output.endRumble()
        touch()
        sendOutputLocked(required = false)
    }

    @Synchronized
    fun feedFrameJson(hex: String): String {
        val bytes = Hex.parse(hex)
        if (bytes == null || bytes.isEmpty()) return Json.stringify(error("E_SYNTAX", "invalid hex frame"))
        return Json.stringify(feedFrameBytes(bytes))
    }

    /** Ingests one wire frame and returns the `/frame` response, including the rendered views. */
    @Synchronized
    fun feedFrameBytes(bytes: ByteArray): LinkedHashMap<String, Any?> {
        ingestFrame(bytes)?.let { return it }
        val response = Json.obj("ok" to true, "input" to inputViewLocked(), "physics" to physicsViewLocked())
        if (lastInput?.audioVariant == true) response["audio_variant"] = true
        return response
    }

    /** Ingests one wire frame without rendering any view; returns an error map, or null when accepted. */
    @Synchronized
    fun ingestFrame(bytes: ByteArray): LinkedHashMap<String, Any?>? {
        val productId = if (usbConnected && usbProductId != 0) usbProductId else InputDecoder.PID_DUALSENSE
        val input = InputDecoder.decodeWire(bytes, productId, calibrationValue)
            ?: return error("E_FRAME", "unrecognized DualSense input frame (expected 64/78/10-byte wire hex)")
        if (input.crcOk == false) {
            return error("E_CRC", "DualSense Bluetooth 0x31 CRC mismatch")
        }
        lastInput = input
        showInputLocked(input)
        publishTapLocked(input)
        if (!input.audioVariant) {
            if (SpatialComputer.isUsableInput(input)) {
                lastImuInput = input
                rememberRawFrame(bytes)
                addSampleLocked(input, nowMs())
            }
            lastPointerEvents = engine.processInput(input, nowMs()).pointer
            sendOutputLocked(required = false)
        }
        touch()
        return null
    }

    private fun rememberRawFrame(bytes: ByteArray) {
        val now = nowMs()
        rawImuFrames.addLast(RawImuFrame(bytes.copyOf(), now))
        while (rawImuFrames.size > MAX_RAW_IMU_FRAMES) rawImuFrames.removeFirst()
        while (rawImuFrames.isNotEmpty() && rawImuFrames.first().atMs < now - RAW_IMU_FRAME_TTL_MS) {
            rawImuFrames.removeFirst()
        }
    }

    @Synchronized
    fun calibrationJson(hex: String): String {
        val bytes = Hex.parse(hex)
        if (bytes == null) return Json.stringify(error("E_SYNTAX", "invalid calibration hex"))
        val parsed = InputDecoder.parseCalibration(bytes)
            ?: return Json.stringify(error("E_CALIBRATION", "not a DualSense feature report 0x05 (41 or 40 bytes)"))
        applyCalibrationLocked(parsed, "hex", null, replayRaw = true)
        touch()
        return Json.stringify(Json.obj("ok" to true))
    }

    private fun applyCalibrationLocked(parsed: ImuCalibration?, source: String, readError: String?, replayRaw: Boolean) {
        val changed = parsed != calibrationValue
        calibrationValue = parsed
        engine.calibration = parsed
        calibrationSource = source
        calibrationError = readError
        if (!changed && readError == null) return
        // Old-calibration samples must never mix with new units: clear the rolling window and
        // latest IMU input, then rebuild from the bounded raw-frame ring under the new calibration
        // so host-pushed windows remain usable after a calibration update.
        clearSamplesLocked()
        if (parsed != null && replayRaw) replayRawImuFramesLocked()
    }

    private fun replayRawImuFramesLocked() {
        val productId = if (usbConnected && usbProductId != 0) usbProductId else InputDecoder.PID_DUALSENSE
        val cutoff = nowMs() - RAW_IMU_FRAME_TTL_MS
        for (frame in rawImuFrames) {
            if (frame.atMs < cutoff) continue
            val input = InputDecoder.decodeWire(frame.bytes, productId, calibrationValue) ?: continue
            if (input.crcOk == false || !SpatialComputer.isUsableInput(input)) continue
            lastImuInput = input
            addSampleLocked(input, frame.atMs)
        }
        val latest = lastImuInput ?: return
        lastInput = latest
        showInputLocked(latest)
    }

    @Synchronized
    fun noteCalibrationFailure(message: String) {
        calibrationValue = null
        engine.calibration = null
        calibrationSource = "none"
        calibrationError = message
        clearSamplesLocked()
        rawImuFrames.clear()
    }

    @Synchronized
    fun onUsbDisconnected() {
        tapEncoder.deviceReconnected()
        clearImuWindowLocked()
        if (calibrationSource == "device") {
            calibrationValue = null
            engine.calibration = null
            calibrationSource = "none"
            calibrationError = null
        }
    }

    private fun clearImuWindowLocked() {
        clearSamplesLocked()
        rawImuFrames.clear()
    }

    // ------------------------------------------------------------------ spatial

    @Synchronized
    fun spatialJson(): String = spatialResponseJson(spatialSnapshotLocked(Physics.DEFAULT_WINDOW_MS))

    @Synchronized
    fun spatialWindowJson(windowMs: Double): String {
        val clamped = SpatialComputer.clampWindow(windowMs)
        return spatialResponseJson(spatialSnapshotLocked(clamped))
    }

    private fun spatialSnapshotLocked(windowMs: Int): LinkedHashMap<String, Any?>? {
        val input = lastImuInput ?: return null
        val allSamples = spatialHistory.snapshot()
        if (allSamples.isEmpty()) return null
        val samples = filterSamplesByWindow(allSamples, windowMs)
        if (samples.isEmpty()) return null
        return SpatialComputer.snapshot(input, samples, windowMs, nowMs().toDouble())
    }

    private fun filterSamplesByWindow(samples: List<MotionSample>, windowMs: Int): List<MotionSample> {
        if (samples.size <= 1) return samples
        val newest = samples.last().sensorTicks
        val maxTicks = windowMs.toLong() * 3000L
        val out = ArrayList<MotionSample>(samples.size)
        for (i in samples.indices.reversed()) {
            val elapsed = (newest - samples[i].sensorTicks) and 0xFFFFFFFFL
            if (elapsed > maxTicks) break
            out.add(samples[i])
        }
        out.reverse()
        return out
    }

    private fun spatialResponseJson(snapshot: LinkedHashMap<String, Any?>?): String =
        if (snapshot == null) {
            Json.stringify(Json.obj("ok" to false, "code" to "E_NO_DATA", "message" to "no usable IMU frames yet"))
        } else {
            Json.stringify(SpatialComputer.response(snapshot))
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
        val result = installProfileLocked(toml, saved = false)
        if (result["ok"] == true) {
            profileSaved = profileStore?.save(toml) == true
            result["saved"] = profileSaved
            sendOutputLocked(required = false)
        }
        touch()
        return Json.stringify(result)
    }

    /** Forgets the saved profile and returns to the built-in one. */
    @Synchronized
    fun resetProfileJson(): String {
        if (profileStore?.clear() == false) {
            return Json.stringify(error("E_STORAGE", "the saved profile could not be removed"))
        }
        loadBundledProfile()
        sendOutputLocked(required = false)
        touch()
        return profileTextJson()
    }

    /** The active profile's own text, so the page can show it for editing. */
    @Synchronized
    fun profileTextJson(): String =
        Json.stringify(Json.obj("ok" to true, "saved" to profileSaved, "toml" to profileText))

    @Synchronized
    fun profileJson(): String = Json.stringify(engine.profileResultJson())

    @Synchronized
    fun pressJson(control: String, event: String, durationMs: Long): String {
        val result = engine.press(control, event, durationMs, nowMs())
        sendOutputLocked(required = false)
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

    /** Not synchronized: the fetch may take seconds and must not stall controller input. */
    fun syncHostJson(url: String?): String {
        val relay = getService().hostRelayConfig()
        val configuredBase = relay.first.trim().trimEnd('/')
        val explicit = url?.trim().orEmpty()
        val base = if (explicit.isNotEmpty()) explicit.trimEnd('/') else configuredBase
        if (!(base.startsWith("http://") || base.startsWith("https://"))) {
            return Json.stringify(error("E_ARGUMENT", "syncHost url must be a non-empty http:// or https:// URL"))
        }
        // Send the stored relay token only to the configured relay origin, never to an arbitrary URL.
        val token = if (relay.second.isNotEmpty() && sameOrigin(base, configuredBase)) relay.second else ""
        val fetched = try {
            val conn = (URL("$base/state").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                instanceFollowRedirects = false
                connectTimeout = 3000
                readTimeout = 3000
                setRequestProperty("Accept", "application/json")
                if (token.isNotEmpty()) setRequestProperty("Authorization", "Bearer $token")
            }
            try {
                val code = conn.responseCode
                if (code !in 200..299) return Json.stringify(error("E_HOST", "host returned HTTP $code"))
                val text = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                orgJsonToKotlin(JSONObject(text))
            } finally {
                conn.disconnect()
            }
        } catch (_: Throwable) {
            return Json.stringify(error("E_HOST", "cannot fetch host state"))
        }
        synchronized(this) {
            hostStateValue = fetched
            touch()
        }
        return Json.stringify(Json.obj("ok" to true))
    }

    private fun sameOrigin(first: String, second: String): Boolean = try {
        val a = URL(first)
        val b = URL(second)
        val portA = if (a.port == -1) a.defaultPort else a.port
        val portB = if (b.port == -1) b.defaultPort else b.port
        a.protocol.equals(b.protocol, ignoreCase = true)
            && a.host.equals(b.host, ignoreCase = true)
            && portA == portB
    } catch (_: Throwable) {
        false
    }

    @Synchronized
    fun applyCalibrationBytes(bytes: ByteArray): Boolean {
        val parsed = InputDecoder.parseCalibration(bytes) ?: return false
        applyCalibrationLocked(parsed, "device", null, replayRaw = true)
        touch()
        return true
    }

    @Synchronized
    fun updateUsbStatus(
        connected: Boolean,
        status: String,
        vendorId: Int = 0,
        productId: Int = 0,
        deviceName: String? = null,
    ) {
        val wasConnected = usbConnected
        usbConnected = connected
        usbStatus = status
        usbVendorId = vendorId
        usbProductId = productId
        usbDeviceName = deviceName
        // A new connection gets the current output state (profile lightbar and LEDs) with its first
        // input frame, but not a rumble that was requested while nothing was attached.
        if (connected && !wasConnected) output.endRumble()
        if (wasConnected && !connected) {
            clearImuWindowLocked()
            if (calibrationSource == "device") {
                calibrationValue = null
                engine.calibration = null
                calibrationSource = "none"
                calibrationError = null
            }
        }
    }

    // ------------------------------------------------------------------ direction

    private class DirectionCatalogUnavailable(message: String) : RuntimeException(message)

    private fun loadDirectionCatalogJson(): String? {
        directionCatalogLoaderOverride?.let { loader ->
            return try {
                loader()
            } catch (_: Throwable) {
                null
            }
        }
        val ctx = appContext
        if (ctx != null) {
            try {
                return ctx.assets.open("direction/platforms.json")
                    .bufferedReader(Charsets.UTF_8).use { it.readText() }
            } catch (_: Throwable) {
            }
        }
        return try {
            BridgeRuntime::class.java.classLoader?.getResourceAsStream("direction/platforms.json")
                ?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
        } catch (_: Throwable) {
            null
        }
    }

    private fun directionCatalog(): DirectionCatalog {
        directionCatalogCache?.let { return it }
        synchronized(directionLock) {
            directionCatalogCache?.let { return it }
            val raw = loadDirectionCatalogJson()
                ?: throw DirectionCatalogUnavailable("direction catalog unavailable")
            val parsed = try {
                DirectionPlan.parse(raw)
            } catch (e: OpenDesignException) {
                throw DirectionCatalogUnavailable(e.message ?: "invalid direction catalog")
            }
            directionCatalogCache = parsed
            return parsed
        }
    }

    private fun directionError(code: String, message: String): String =
        Json.stringify(Json.obj("ok" to false, "code" to code, "message" to message))

    fun directionPlatformsJson(): String = try {
        val catalog = directionCatalog()
        val response = DirectionPlan.responseMap(catalog)
        val catalogMap = LinkedHashMap<String, Any?>(response)
        catalogMap.remove("ok")
        Json.stringify(Json.obj("ok" to true, "catalog" to catalogMap))
    } catch (e: DirectionCatalogUnavailable) {
        directionError("E_UNAVAILABLE", e.message ?: "direction catalog unavailable")
    } catch (_: Throwable) {
        directionError("E_INTERNAL", "internal bridge error")
    }

    fun directionPlanJson(platform: String, role: String): String {
        if (platform.isBlank() || role.isBlank()) {
            return directionError("E_ARGUMENT", "platform and role are required")
        }
        return try {
            val catalog = directionCatalog()
            Json.stringify(DirectionPlan.plan(catalog, platform.trim(), role.trim()))
        } catch (e: DirectionCatalogUnavailable) {
            directionError("E_UNAVAILABLE", e.message ?: "direction catalog unavailable")
        } catch (e: OpenDesignException) {
            directionError(OpenDesignCodes.jsCode(e.code), e.message ?: "invalid direction plan request")
        } catch (_: Throwable) {
            directionError("E_INTERNAL", "internal bridge error")
        }
    }

    @Synchronized
    fun directionSpatialJson(inputJson: String): String {
        val root = try {
            OpenDesignJson.parseObject(inputJson)
        } catch (_: Throwable) {
            return directionError("E_ARGUMENT", "invalid direction input JSON")
        }
        if (!root.containsKey("snapshot") || root["snapshot"] == null) {
            val latest = spatialSnapshotLocked(Physics.DEFAULT_WINDOW_MS)
            if (latest != null) root["snapshot"] = latest
        }
        return try {
            SpatialDirection.responseJson(Json.stringify(root))
        } catch (e: OpenDesignException) {
            directionError(OpenDesignCodes.jsCode(e.code), e.message ?: "invalid direction input")
        } catch (_: Throwable) {
            directionError("E_INTERNAL", "internal bridge error")
        }
    }

    // ------------------------------------------------------------------ consumer IR

    fun irStatusJson(): String = IrBridge.irStatus(appContext)

    fun irTransmitJson(json: String): String {
        val trimmed = json.trim()
        if (!trimmed.startsWith("{")) return Json.stringify(error("E_JSON", "IR request must be a JSON object"))
        val parsed = try {
            JSONObject(trimmed)
        } catch (t: Throwable) {
            return Json.stringify(error("E_JSON", "invalid IR JSON: ${t.message ?: "parse error"}"))
        }
        val keys = parsed.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (key != "segments" && key != "carrierHz") {
                return Json.stringify(error("E_ARGUMENT", "unknown IR field: $key"))
            }
        }
        if (!parsed.has("segments") || !parsed.has("carrierHz")) {
            return Json.stringify(error("E_ARGUMENT", "segments and carrierHz are required"))
        }
        val rawSegments = parsed.opt("segments")
        if (rawSegments !is JSONArray) {
            return Json.stringify(error("E_ARGUMENT", "segments must be an array of positive integers"))
        }
        val segments = ArrayList<Any?>(rawSegments.length())
        for (i in 0 until rawSegments.length()) segments.add(orgJsonToKotlin(rawSegments.opt(i)))
        val carrier = parsed.opt("carrierHz")
        if (carrier !is Number) {
            return Json.stringify(error("E_ARGUMENT", "carrierHz must be a finite positive integer"))
        }
        return IrBridge.irTransmit(appContext, segments, carrier)
    }

    // ------------------------------------------------------------------ native service delegates

    private fun loopbackProbeMap(): LinkedHashMap<String, Any?> = Json.obj(
        "configured" to true,
        "ok" to httpListening,
        "status" to if (httpListening) 200 else 0,
        "latency_ms" to 0L,
        "error" to if (httpListening) null else "E_NOT_RUNNING",
    )

    @Synchronized
    private fun motionProbeMap(): LinkedHashMap<String, Any?> {
        val available = motionAvailable()
        return Json.obj(
            "configured" to true,
            "ok" to available,
            "latency_ms" to 0L,
            "available" to available,
            "status" to if (available) 200 else 0,
            "error" to if (available) null else "E_NO_DEVICE",
        )
    }

    private fun defaultService(): OpenDesignService = OpenDesignService.inMemory(
        loopbackProbe = { loopbackProbeMap() },
        directionCatalogLoader = { loadDirectionCatalogJson() },
        motionProbe = { motionProbeMap() },
    )

    private fun getService(): OpenDesignService = service ?: synchronized(serviceLock) {
        service ?: defaultService().also { service = it }
    }

    private fun getHistoryStore(): SelfImproveHistoryStore = historyStore ?: synchronized(serviceLock) {
        historyStore ?: SelfImproveHistoryStore(InMemoryHistoryBackend()).also { historyStore = it }
    }

    fun settingsJson(): String = getService().settingsJson()

    fun saveSettingsJson(json: String?): String = getService().saveSettingsJson(json)

    fun openDesignCatalogJson(refresh: Boolean): String = getService().openDesignCatalogJson(refresh)

    fun openDesignDryRunJson(requestJson: String?): String = getService().openDesignDryRunJson(requestJson)

    fun openDesignSubmitJson(requestJson: String?): String = getService().openDesignSubmitJson(requestJson)

    fun openDesignTaskStatusJson(taskId: String?): String =
        getService().openDesignTaskStatusJson(taskId)

    fun openDesignTaskStatusJson(taskId: String?, kind: String?): String =
        getService().openDesignTaskStatusJson(taskId, kind)

    fun openDesignImageListJson(): String = getService().openDesignImageListJson()

    fun openDesignImageMetaJson(id: String?): String = getService().openDesignImageMetaJson(id)

    fun openDesignExportImageJson(id: String?, action: String?): String =
        getService().openDesignExportImageJson(id, action)

    fun openDesignStageReferenceJson(base64: String?, name: String?, mime: String?): String =
        getService().openDesignStageReferenceJson(base64, name, mime)

    fun openDesignMediaListJson(): String = getService().openDesignMediaListJson()

    fun openDesignMediaMetaJson(id: String?): String = getService().openDesignMediaMetaJson(id)

    fun openDesignExportMediaJson(id: String?, action: String?): String =
        getService().openDesignExportMediaJson(id, action)

    fun openDesignMediaVerifyJson(id: String?, platform: String?): String =
        getService().openDesignMediaVerifyJson(id, platform)

    fun openDesignNormalizeMediaJson(
        id: String?,
        platform: String?,
        role: String?,
        optionsJson: String?,
    ): String = getService().openDesignNormalizeMediaJson(id, platform, role, optionsJson)

    fun openDesignBudgetJson(): String = getService().openDesignBudgetJson()

    fun openDesignSaveBudgetJson(json: String?): String = getService().openDesignSaveBudgetJson(json)

    fun openDesignOpenExternalJson(id: String?): String = getService().openDesignOpenExternalJson(id)

    fun probeServicesJson(): String = getService().probeServicesJson()

    fun selfImproveHistoryJson(): String = getHistoryStore().responseJson()

    fun saveSelfImproveHistoryJson(json: String?): String = Json.stringify(getHistoryStore().save(json))

    @Synchronized
    internal fun resetForTests() {
        lastInput = null
        clearSamplesLocked()
        correlationValue = null
        hostStateValue = null
        calibrationValue = null
        engine.calibration = null
        calibrationSource = "none"
        calibrationError = null
        rawImuFrames.clear()
        lastPointerEvents = emptyList()
        tapEncoder.reset()
        eventHub.clear()
        usbOutput = null
        profileStore = null
        installDefaultProfile()
        runCatching { engine.loadProfileJson(DefaultProfile.TOML, 0L) }
        sentRevision = output.revision
        scheduledRumble = output.rumbleRevision
        engine.executedAndroidCommands.clear()
        usbConnected = false
        usbStatus = "inactive"
        usbVendorId = 0
        usbProductId = 0
        usbDeviceName = null
        httpListening = false
        updatedMs = System.currentTimeMillis()
        synchronized(serviceLock) {
            service = defaultService()
            historyStore = SelfImproveHistoryStore(InMemoryHistoryBackend())
        }
        synchronized(directionLock) {
            directionCatalogLoaderOverride = null
            directionCatalogCache = null
        }
    }

    @Synchronized
    internal fun setServiceForTests(replacement: OpenDesignService) {
        synchronized(serviceLock) { service = replacement }
    }

    internal fun setDirectionCatalogLoaderForTests(loader: (() -> String?)?) {
        synchronized(directionLock) {
            directionCatalogLoaderOverride = loader
            directionCatalogCache = null
        }
    }

    fun lastPointerEvents(): List<LinkedHashMap<String, Any?>> = lastPointerEvents

    private fun publishTapLocked(input: DecodedInput) {
        if (input.audioVariant) return
        // Encoder state advances even with no SSE subscribers, so a subscriber connecting later
        // never resets the shared baseline/packet sequence for existing subscribers.
        val collect = eventHub.hasListeners()
        val observations = tapEncoder.encode(
            input,
            System.nanoTime() / 1000,
            if (collect) tapDeviceLocked(input) else UNOBSERVED_DEVICE,
            collect,
        )
        if (observations.isNotEmpty()) eventHub.publish(observations)
    }

    private fun tapDeviceLocked(input: DecodedInput): TapDeviceInfo {
        val vendor = if (usbConnected && usbVendorId != 0) usbVendorId else InputDecoder.SONY_VENDOR_ID
        val product = when {
            usbConnected && usbProductId != 0 -> usbProductId
            input.model == "dualsense-edge" -> InputDecoder.PID_DUALSENSE_EDGE
            else -> InputDecoder.PID_DUALSENSE
        }
        val defaultName = if (input.model == "dualsense-edge") "DualSense Edge" else "DualSense"
        val name = usbDeviceName?.takeIf { it.isNotBlank() } ?: "$defaultName (${input.transport})"
        return TapDeviceInfo(
            devicePath = "apk://${input.transport}/${input.model}",
            deviceName = name,
            vendorId = hex4(vendor),
            productId = hex4(product),
        )
    }

    private fun hex4(value: Int): String = Integer.toHexString(value and 0xffff).padStart(4, '0')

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

/**
 * Compatibility overload for the L4 spatial staleness guard. Once SpatialComputer exposes its
 * clock-aware snapshot overload, Kotlin member resolution selects that implementation; before the
 * merge this extension applies the same 1000 ms wall-clock staleness rule so /spatial and
 * /state.spatial already fail closed on stale samples.
 */
private fun SpatialComputer.snapshot(
    input: DecodedInput?,
    samples: List<MotionSample>,
    windowMs: Int,
    nowMs: Double?,
): LinkedHashMap<String, Any?>? {
    if (!SpatialComputer.isUsableInput(input) || samples.isEmpty()) return null
    if (nowMs != null && nowMs.isFinite()) {
        var newest = Double.NEGATIVE_INFINITY
        for (sample in samples) {
            if (sample.timeMs.isFinite() && sample.timeMs > newest) newest = sample.timeMs
        }
        if (newest.isFinite() && nowMs - newest > 1000.0) return null
    }
    return SpatialComputer.snapshot(input, samples, windowMs)
}
