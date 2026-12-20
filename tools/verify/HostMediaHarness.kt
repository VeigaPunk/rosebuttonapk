package dev.rosebutton.apk.verify

import dev.rosebutton.apk.bridge.HttpUrlConnectionTransport
import dev.rosebutton.apk.bridge.InMemorySettingsBackend
import dev.rosebutton.apk.bridge.Json
import dev.rosebutton.apk.bridge.MediaComposeOps
import dev.rosebutton.apk.bridge.OpenDesignCatalog
import dev.rosebutton.apk.bridge.OpenDesignJson
import dev.rosebutton.apk.bridge.OpenDesignKinds
import dev.rosebutton.apk.bridge.OpenDesignModel
import dev.rosebutton.apk.bridge.OpenDesignService
import dev.rosebutton.apk.bridge.SettingsStore
import dev.rosebutton.apk.media.MediaVerify
import java.io.File

/**
 * Host-side harness for verify-direction-media.mjs.
 *
 * Runs the production pure-JVM OpenDesign/MediaVerify code on the host JVM against loopback
 * mocks and ffprobe-derived probe maps. Never touches the network outside 127.0.0.1 and never
 * writes repository sources. Compiled on demand by verify-direction-media.mjs.
 */
object StubMediaComposeOps : MediaComposeOps {
    override fun normalizeImage(
        input: File,
        output: File,
        targetWidth: Int,
        targetHeight: Int,
        fit: String,
        allowUpscale: Boolean,
        focalX: Double,
        focalY: Double,
        targetFormats: List<String>,
        maxBytes: Long?,
        requestedFormat: String?,
    ): LinkedHashMap<String, Any?> = linkedMapOf("ok" to false, "code" to "E_UNAVAILABLE")

    override fun probeMedia(file: File, kind: String): LinkedHashMap<String, Any?> =
        linkedMapOf("ok" to false, "code" to "E_UNAVAILABLE")

    override fun extractFrame(
        video: File,
        atMs: Long,
        out: File,
        width: Int,
        height: Int,
        fit: String,
        maxBytes: Long?,
    ): LinkedHashMap<String, Any?> = linkedMapOf("ok" to false, "code" to "E_UNAVAILABLE")

    override fun remux(input: File, out: File): LinkedHashMap<String, Any?> =
        linkedMapOf("ok" to false, "code" to "E_UNAVAILABLE")

    override fun muxAudio(videoIn: File, audioIn: File, out: File): LinkedHashMap<String, Any?> =
        linkedMapOf("ok" to false, "code" to "E_UNAVAILABLE")
}

private fun q(value: String): String =
    "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

private fun requestFor(model: OpenDesignModel): String? = when (model.kind) {
    OpenDesignKinds.IMAGE -> {
        val pair = model.defaultPair ?: model.pairsFlat(false).first()
        """{"kind":"image","model":${q(model.id)},"prompt":"test cover","output":{"aspect_ratio":${q(pair.aspectRatio)},"resolution":${q(pair.resolution)}}}"""
    }
    OpenDesignKinds.VIDEO -> {
        val ratio = model.ratios.firstOrNull() ?: "16:9"
        val resolution = model.resolutions.firstOrNull() ?: "720p"
        val duration = model.durations.firstOrNull()?.toString() ?: "5"
        """{"kind":"video","model":${q(model.id)},"prompt":"test clip","ratio":${q(ratio)},"resolution":${q(resolution)},"duration":$duration}"""
    }
    OpenDesignKinds.AUDIO_SPEECH -> {
        val voice = model.voices.firstOrNull() ?: "alloy"
        """{"kind":"audio_speech","model":${q(model.id)},"prompt":"hello","voice":${q(voice)}}"""
    }
    OpenDesignKinds.AUDIO_MUSIC -> """{"kind":"audio_music","model":${q(model.id)},"prompt":"ambient bed"}"""
    OpenDesignKinds.AUDIO_SOUND_EFFECTS -> """{"kind":"audio_sound_effects","model":${q(model.id)},"prompt":"whoosh"}"""
    OpenDesignKinds.AUDIO_GENERATIONS -> """{"kind":"audio_generations","model":${q(model.id)},"prompt":"hello"}"""
    OpenDesignKinds.THREE_D, OpenDesignKinds.WORLD -> {
        val operation = model.operations.firstOrNull() ?: "text_to_model"
        """{"kind":${q(model.kind)},"model":${q(model.id)},"operation":${q(operation)},"prompt":"cube"}"""
    }
    else -> null
}

private fun newService(catalogRaw: String, scratch: File, baseUrl: String): OpenDesignService {
    val tasksDir = File(scratch, "tasks")
    tasksDir.mkdirs()
    return OpenDesignService(
        settingsStore = SettingsStore(InMemorySettingsBackend()),
        bundledCatalogLoader = { catalogRaw },
        generatedRoot = File(scratch, "generated"),
        taskDir = tasksDir,
        transportFactory = { base, key -> HttpUrlConnectionTransport(base, key) },
        networkEnabled = true,
        loopbackProbe = {
            Json.obj("configured" to true, "ok" to true, "status" to 200, "latency_ms" to 0L)
        },
        nowIso = { "2026-12-19T00:00:00Z" },
        pollSleeper = {},
        mediaOps = StubMediaComposeOps,
    )
}

private fun runAmr(args: List<String>) {
    if (args.size < 4) error("usage: amr <catalog> <scratch> <baseUrl> <resultOut> [referenceImage] [maskImage]")
    val catalogPath = File(args[0])
    val scratch = File(args[1])
    val baseUrl = args[2]
    val resultOut = File(args[3])
    val refPath = args.getOrNull(4) ?: File("fixtures/image/small-rgba.png").absolutePath
    val maskPath = args.getOrNull(5) ?: refPath
    val markupPath = args.getOrNull(6) ?: maskPath
    val catalogRaw = catalogPath.readText()
    val catalog = OpenDesignCatalog.parseBundled(catalogRaw)
    val tasksDir = File(scratch, "tasks")
    tasksDir.mkdirs()
    val svc = newService(catalogRaw, scratch, baseUrl)

    val result = LinkedHashMap<String, Any?>()
    val dryRuns = ArrayList<Any?>()
    var videoRequest: String? = null
    var videoEstimate: Double? = null
    var nullEstimateVideoRequest: String? = null
    for (model in catalog.models) {
        val request = requestFor(model) ?: continue
        val dry = OpenDesignJson.parseObject(svc.openDesignDryRunJson(request))
        dryRuns.add(
            linkedMapOf(
                "kind" to model.kind,
                "model" to model.id,
                "ok" to dry["ok"],
                "dryRun" to dry["dryRun"],
                "route" to dry["route"],
                "estimated_usd" to dry["estimated_usd"],
                "price" to dry["price"],
            ),
        )
        if (model.kind == OpenDesignKinds.VIDEO && dry["ok"] == true) {
            val estimate = dry["estimated_usd"]
            if (estimate is Number && estimate.toDouble() > 0.0 && videoRequest == null) {
                videoRequest = request.dropLast(1) + ",\"confirm\":true}"
                videoEstimate = estimate.toDouble()
            } else if (estimate == null && nullEstimateVideoRequest == null) {
                nullEstimateVideoRequest = request.dropLast(1) + ",\"confirm\":true}"
            }
        }
    }
    val editModel = catalog.models.firstOrNull {
        it.kind == OpenDesignKinds.IMAGE && it.editsEndpoint != null && it.editsEndpoint?.maskMarkupSupported == true
    } ?: error("no image model with edits endpoint and mask/markup support")
    val editRequest = """{"kind":"image","model":${q(editModel.id)},"prompt":"test edit","references":[${q(refPath)}],"mask":${q(maskPath)},"markup":${q(markupPath)}}"""
    val maskOnlyRequest = """{"kind":"image","model":${q(editModel.id)},"prompt":"test edit","mask":${q(maskPath)}}"""
    result["image_edit_dry_run_model"] = editModel.id
    result["image_edit_dry_run"] = OpenDesignJson.parseObject(svc.openDesignDryRunJson(editRequest))
    result["mask_without_reference"] = OpenDesignJson.parseObject(svc.openDesignDryRunJson(maskOnlyRequest))
    result["models"] = catalog.models.size
    result["kinds"] = catalog.models.map { it.kind }.toSet().sorted()
    result["dryRuns"] = dryRuns
    result["settings"] = OpenDesignJson.parseObject(
        svc.saveSettingsJson("""{"openDesign":{"baseUrl":${q(baseUrl)},"apiKey":"sk-test-host-verify"}}"""),
    )
    val videoReq = videoRequest ?: error("no video request with a numeric estimate")
    val estimate = videoEstimate ?: error("no video estimate")
    result["video_request"] = videoReq
    result["video_estimate"] = estimate

    // Refusals happen before any transport call and must not write ledger rows.
    result["no_budget"] = OpenDesignJson.parseObject(svc.openDesignSubmitJson(videoReq))
    svc.openDesignSaveBudgetJson("""{"budget_usd":${estimate * 0.5}}""")
    result["exceeded"] = OpenDesignJson.parseObject(svc.openDesignSubmitJson(videoReq))
    svc.openDesignSaveBudgetJson("""{"budget_usd":1.0}""")
    result["null_estimate_refusal"] = if (nullEstimateVideoRequest != null) {
        OpenDesignJson.parseObject(svc.openDesignSubmitJson(nullEstimateVideoRequest))
    } else {
        linkedMapOf("skipped" to true)
    }
    svc.openDesignSaveBudgetJson("""{"budget_usd":${estimate * 3.0}}""")
    result["submit_ok"] = OpenDesignJson.parseObject(svc.openDesignSubmitJson(videoReq))
    result["submit_outcome_unknown"] = OpenDesignJson.parseObject(svc.openDesignSubmitJson(videoReq))
    result["submit_stop_gate"] = OpenDesignJson.parseObject(svc.openDesignSubmitJson(videoReq))
    result["budget"] = OpenDesignJson.parseObject(svc.openDesignBudgetJson())
    val ledgerFile = File(tasksDir, "budget-ledger.json")
    result["ledger_after"] = if (ledgerFile.isFile) OpenDesignJson.parse(ledgerFile.readText()) else null
    resultOut.writeText(OpenDesignJson.pretty(result))
}

private fun runUpload(args: List<String>) {
    if (args.size < 5) error("usage: upload <catalog> <scratch> <baseUrl> <resultOut> <referenceImage>")
    val catalogPath = File(args[0])
    val scratch = File(args[1])
    val baseUrl = args[2]
    val resultOut = File(args[3])
    val refPath = File(args[4]).absolutePath
    val catalogRaw = catalogPath.readText()
    val catalog = OpenDesignCatalog.parseBundled(catalogRaw)
    val svc = newService(catalogRaw, scratch, baseUrl)
    val result = LinkedHashMap<String, Any?>()
    result["settings"] = OpenDesignJson.parseObject(
        svc.saveSettingsJson("""{"openDesign":{"baseUrl":${q(baseUrl)},"apiKey":"sk-test-host-verify"}}"""),
    )
    result["budget_set"] = OpenDesignJson.parseObject(svc.openDesignSaveBudgetJson("""{"budget_usd":10.0}"""))
    val editModel = catalog.models.firstOrNull {
        it.kind == OpenDesignKinds.IMAGE && it.editsEndpoint != null
    } ?: error("no image model with edits endpoint")
    result["model"] = editModel.id
    result["reference"] = refPath
    val request = """{"kind":"image","model":${q(editModel.id)},"prompt":"test upload edit","references":[${q(refPath)}],"confirm":true}"""
    result["upload_submit"] = OpenDesignJson.parseObject(svc.openDesignSubmitJson(request))
    result["budget"] = OpenDesignJson.parseObject(svc.openDesignBudgetJson())
    val ledgerFile = File(scratch, "tasks/budget-ledger.json")
    result["ledger_after"] = if (ledgerFile.isFile) OpenDesignJson.parse(ledgerFile.readText()) else null
    resultOut.writeText(OpenDesignJson.pretty(result))
}

private fun runParity(args: List<String>) {
    if (args.size < 3) error("usage: parity <catalog> <inputJson> <outputJson>")
    val catalog = OpenDesignJson.parseObject(File(args[0]).readText())
    val inputs = OpenDesignJson.parse(File(args[1]).readText()) as List<*>
    val results = ArrayList<Any?>()
    for (item in inputs) {
        val map = item as Map<*, *>
        val name = map["name"] as String
        val platform = map["platform"] as String
        val role = map["role"] as String
        @Suppress("UNCHECKED_CAST")
        val probe = map["probe"] as Map<String, Any?>
        val verdict = MediaVerify.verify(probe, catalog, platform, role)
        results.add(
            linkedMapOf(
                "name" to name,
                "ok" to verdict["ok"],
                "code" to verdict["code"],
                "checks" to verdict["checks"],
                "portable" to verdict["portable"],
                "host_authoritative" to verdict["host_authoritative"],
            ),
        )
    }
    File(args[2]).writeText(OpenDesignJson.stringify(results))
}

fun main(args: Array<String>) {
    if (args.isEmpty()) error("usage: Harness <amr|upload|parity> ...")
    when (args[0]) {
        "amr" -> runAmr(args.drop(1))
        "upload" -> runUpload(args.drop(1))
        "parity" -> runParity(args.drop(1))
        else -> error("unknown mode: ${args[0]}")
    }
}
