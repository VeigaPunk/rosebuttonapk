package dev.rosebutton.apk

import android.content.Context
import dev.rosebutton.apk.bridge.GeneratedImageRoute
import dev.rosebutton.apk.bridge.GeneratedImageStore
import java.io.File
import java.io.IOException
import java.io.InputStream
import org.json.JSONArray

/** WebKit lets no app answer for `https`, so the pages have Android's host under a scheme of the app's own. */
const val PAGE_SCHEME = "rosebutton"

/** An answer to a page's request. [read] gives the body in parts until one is empty. */
class PageAnswer internal constructor(val status: Int, val headers: Map<String, String>, private val body: InputStream?) {
    fun read(): ByteArray {
        val part = ByteArray(256 * 1024)
        val count = body?.read(part) ?: -1
        return if (count <= 0) ByteArray(0) else part.copyOf(count)
    }

    fun close() {
        body?.close()
    }
}

/** What the Swift side of the app calls. */
class Rosebutton(phone: Phone, files: String, assets: String, shownFiles: String, version: String) {
    private val context = Context(File(files), File(assets), File(shownFiles), version)
    private val store = GeneratedImageStore(File(context.filesDir, "generated"))
    private val native = RosebuttonNative()
    private var pad: DualSenseUsb? = null

    init {
        dev.rosebutton.apk.phone = phone
        opd.jvm.pageScheme = PAGE_SCHEME
        context.filesDir.mkdirs()
    }

    fun start() {
        BridgeRuntime.init(context)
        pad = DualSenseUsb.current
    }

    /** iOS may take the server's socket away while the app sleeps. */
    fun awake() = BridgeRuntime.restartServer()

    val tabs: List<String> get() = ShellTabs.ALL.map { it.label }
    val tabWords: List<String> get() = ShellTabs.ALL.map { it.description }

    /** What the page finds as `RosebuttonNative`. */
    val names: List<String> get() = nativeNames
    fun address(tab: Int): String = own(ShellTabs.url(tab))
    fun tabOf(address: String?): Int = ShellTabs.indexOf(android(address)) ?: -1
    fun isOwn(address: String): Boolean = address.startsWith("$PAGE_SCHEME://${AssetRequestMapping.HOST}/") || address == "about:blank"
    fun scriptFor(address: String?): String? = if (RosebuttonBridgeHint.matchesPage(android(address))) RosebuttonBridgeHint.SCRIPT.replace("Android APK bridge", "Bridge in this app").replace("APK loopback", "this app's loopback").replace("bridge tab/USB", "bridge tab or a connected controller") else null

    private fun own(address: String) = PAGE_SCHEME + address.removePrefix("https")
    private fun android(address: String?) = address?.let { if (it.startsWith("$PAGE_SCHEME://")) "https" + it.removePrefix(PAGE_SCHEME) else it }

    /** MainActivity.interceptRequest. */
    fun answer(address: String, method: String, range: String?): PageAnswer {
        val url = android(address)!!
        val head = method.equals("HEAD", ignoreCase = true)
        val generated = GeneratedImageRoute.resolve(url, method)
        if (generated.matched) {
            if (generated.status != 200) return problem(generated.status, generated.reason, head)
            val stored = generated.id?.let(store::find) ?: return problem(404, "Not Found", head)
            return try {
                val plan = GeneratedMediaServing.plan(stored.mime, stored.bytes, range)
                val body = when {
                    head || plan.status == 416 -> null
                    plan.status == 206 && plan.range != null -> GeneratedMediaServing.openRange(stored.file, plan.range)
                    else -> stored.file.inputStream()
                }
                PageAnswer(plan.status, plan.headers + ("Content-Type" to stored.mime), body)
            } catch (_: IOException) {
                problem(404, "Not Found", head)
            }
        }
        val mapped = AssetRequestMapping.resolve(url, method)
        val path = mapped.assetPath
        if (mapped.status != 200 || path == null) return problem(if (mapped.status in 400..599) mapped.status else 404, mapped.reason, head)
        val headers = mapOf(
            "Content-Type" to mapped.mime.orEmpty() + (mapped.charset?.let { "; charset=$it" } ?: ""),
            "Cache-Control" to "no-store", "Access-Control-Allow-Origin" to "*", "X-Content-Type-Options" to "nosniff",
        )
        return try {
            PageAnswer(200, headers, context.assets.open(path).let { if (head) null.also { _ -> it.close() } else it })
        } catch (_: IOException) {
            problem(404, "Not Found", head)
        }
    }

    private fun problem(status: Int, reason: String, head: Boolean) = PageAnswer(
        status, mapOf("Content-Type" to "text/plain; charset=utf-8", "Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"),
        if (head) null else java.io.ByteArrayInputStream("HTTP $status $reason".encodeToByteArray()),
    )

    /** `RosebuttonNative.<name>(…)`; [arguments] is a JSON array. */
    fun call(name: String, arguments: String): String {
        val all = try {
            JSONArray(arguments)
        } catch (_: Exception) {
            JSONArray()
        }
        return native.call(name, (0 until all.length()).map { at -> all.opt(at).takeIf { !all.isNull(at) } })
    }

    fun padConnected(name: String, edge: Boolean) = pad?.connected(name, edge) ?: Unit
    fun padGone() = pad?.gone() ?: Unit
    fun padMoved(input: PadInput) = pad?.moved(input) ?: Unit
}

/** Every name that a page may call, for the object the app puts into it. */
internal val nativeNames: List<String> = listOf(
    "status", "state", "components", "command", "feedFrame", "calibration", "correlation", "setCorrelation", "loadProfile", "profileText", "resetProfile", "profile", "press",
    "measureDemo", "syncHost", "spatial", "spatialWindow", "settings", "saveSettings", "openDesignCatalog", "openDesignDryRun", "openDesignSubmit", "openDesignTaskStatus",
    "openDesignImageList", "openDesignImageMeta", "openDesignExportImage", "openDesignStageReference", "openDesignOpenExternal", "openDesignMediaList", "openDesignMediaMeta",
    "openDesignExportMedia", "openDesignMediaVerify", "openDesignNormalizeMedia", "openDesignBudget", "openDesignSaveBudget", "directionPlatforms", "directionPlan",
    "directionSpatial", "probeServices", "selfImproveHistory", "saveSelfImproveHistory", "irStatus", "irTransmit",
)

internal fun RosebuttonNative.call(name: String, given: List<Any?>): String {
    fun text(at: Int): String? = given.getOrNull(at)?.toString()
    fun number(at: Int): Double = (given.getOrNull(at) as? Number)?.toDouble() ?: 0.0
    return when (name) {
        "status" -> status()
        "state" -> state()
        "components" -> components()
        "command" -> command(text(0))
        "feedFrame" -> feedFrame(text(0))
        "calibration" -> calibration(text(0))
        "correlation" -> correlation()
        "setCorrelation" -> setCorrelation(text(0))
        "loadProfile" -> loadProfile(text(0))
        "profileText" -> profileText()
        "resetProfile" -> resetProfile()
        "profile" -> profile()
        "press" -> press(text(0), text(1), number(2))
        "measureDemo" -> measureDemo()
        "syncHost" -> syncHost(text(0))
        "spatial" -> spatial()
        "spatialWindow" -> spatialWindow(number(0))
        "settings" -> settings()
        "saveSettings" -> saveSettings(text(0))
        "openDesignCatalog" -> openDesignCatalog(given.getOrNull(0) == true)
        "openDesignDryRun" -> openDesignDryRun(text(0))
        "openDesignSubmit" -> openDesignSubmit(text(0))
        "openDesignTaskStatus" -> openDesignTaskStatus(text(0), text(1))
        "openDesignImageList" -> openDesignImageList()
        "openDesignImageMeta" -> openDesignImageMeta(text(0))
        "openDesignExportImage" -> openDesignExportImage(text(0), text(1))
        "openDesignStageReference" -> openDesignStageReference(text(0), text(1), text(2))
        "openDesignOpenExternal" -> openDesignOpenExternal(text(0))
        "openDesignMediaList" -> openDesignMediaList()
        "openDesignMediaMeta" -> openDesignMediaMeta(text(0))
        "openDesignExportMedia" -> openDesignExportMedia(text(0), text(1))
        "openDesignMediaVerify" -> openDesignMediaVerify(text(0), text(1))
        "openDesignNormalizeMedia" -> openDesignNormalizeMedia(text(0), text(1), text(2), text(3))
        "openDesignBudget" -> openDesignBudget()
        "openDesignSaveBudget" -> openDesignSaveBudget(text(0))
        "directionPlatforms" -> directionPlatforms()
        "directionPlan" -> directionPlan(text(0), text(1))
        "directionSpatial" -> directionSpatial(text(0))
        "probeServices" -> probeServices()
        "selfImproveHistory" -> selfImproveHistory()
        "saveSelfImproveHistory" -> saveSelfImproveHistory(text(0))
        "irStatus" -> irStatus()
        "irTransmit" -> irTransmit(text(0))
        else -> """{"ok":false,"code":"E_NATIVE_METHOD","message":"unknown method"}"""
    }
}
