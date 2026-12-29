#!/usr/bin/env python3
"""Copies the Android sources to kit/build/ported/NAME, changed as far as Kotlin for iPhone needs it.

Usage: port.py main|test OUT. Files under kit/overrides take the place of the Android file with the
same path. A patch that no longer fits its file stops the build."""
import os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
APK = "dev/rosebutton/apk/"

# name: (source folder, [paths to take], [paths to leave], overrides folder, patches)
# patches: {path: [(old, new) or (start, end, new)]}; the second replaces from start up to end, and "" is the end of the file.
PORTS = {
    "main": ("app/src/main/java", ["dev/rosebutton/apk"], [APK + "MainActivity.kt", APK + "RosebuttonApplication.kt"], "ios/kit/overrides", {
        APK + "AndroidBridgeBackends.kt": [
            ("import android.content.ActivityNotFoundException\nimport android.content.ClipData\nimport android.content.ContentValues\n", ""),
            ("import android.content.Intent\nimport android.net.Uri\nimport android.os.Environment\nimport android.os.Handler\nimport android.os.Looper\nimport android.provider.MediaStore\nimport android.security.keystore.KeyGenParameterSpec\nimport android.security.keystore.KeyProperties\n", ""),
            ("import java.security.KeyStore\n", ""), ("import java.util.concurrent.atomic.AtomicReference\nimport javax.crypto.Cipher\nimport javax.crypto.KeyGenerator\nimport javax.crypto.SecretKey\nimport javax.crypto.spec.GCMParameterSpec\n", "import java.util.concurrent.atomic.AtomicReference\n"),
            ("/**\n * App-private settings backing store", "/**\n * Pure secret-envelope helpers", ""),
            ("/** Pure AES-256-GCM secret envelope", "/** MediaStore collection", ""),
            ("Environment.DIRECTORY_DOWNLOADS + ", "\"Download\" + "), ("this(AndroidExportPlatform(context))", "this(FilesExportPlatform(context))"),
            ("private class AndroidExportPlatform", "", ""),
        ],
        APK + "IrBridge.kt": [
            ("import android.content.pm.PackageManager\nimport android.hardware.ConsumerIrManager\n", ""),
            ("/** ConsumerIrManager adapter", "", "/** No iPhone has an infrared emitter. */\nprivate class AndroidIrDevice(@Suppress(\"UNUSED_PARAMETER\") context: Context) : IrBridge.IrDevice {\n"
             "    override val hasFeature = false\n    override val hasService = false\n    override fun hasIrEmitter() = false\n    override fun carrierRanges(): List<IrBridge.CarrierRange>? = null\n"
             "    override fun transmit(carrierHz: Int, pattern: IntArray) = throw UnsupportedOperationException(\"consumer IR service unavailable\")\n}\n"),
        ],
        # A page of the app has an address of the app's own scheme here; see Pages.kt.
        APK + "BridgeHttpServer.kt": [("if (origin == \"https://${AssetRequestMapping.HOST}\") return true", "if (origin == \"${opd.jvm.pageScheme}://${AssetRequestMapping.HOST}\") return true")],
        APK + "RosebuttonNative.kt": [("import android.webkit.JavascriptInterface\n\n", "")],
        APK + "BridgeRuntime.kt": [
            ("                val server = BridgeHttpServer(this)\n                server.start()\n", "                server = BridgeHttpServer(this).also { it.start() }\n"),
            ("    private fun installProfileLocked(", "    private var server: BridgeHttpServer? = null\n\n    @Synchronized\n    fun restartServer() {\n        if (!initialized) return\n        server?.stop()\n        server = try {\n            BridgeHttpServer(this).also { it.start() }\n        } catch (_: java.io.IOException) {\n            httpListening = false\n            null\n        }\n    }\n\n    private fun installProfileLocked("),
            ("            val info = context.packageManager", "        } catch (_: Throwable) {\n            DEFAULT_APP_VERSION", "            context.version.takeIf { it.isNotBlank() } ?: DEFAULT_APP_VERSION\n"),
        ],
        # What Android's extractor, codecs and muxer do together, the iPhone does in one call; see Phone.
        APK + "media/VideoCompose.kt": [
            ("import android.media.MediaCodecInfo\n", ""), ("import android.media.MediaMuxer\n", ""),
            ("    private fun copyTracks(", "    /**\n     * Extractor and codec flags", "    private fun copyTracks(sources: List<TrackSource>, out: File): LinkedHashMap<String, Any?> {\n"
             "        dev.rosebutton.apk.phone.compose(sources.map { it.extractor.path }, sources.map { it.trackIndex }, out.absolutePath)?.let { return fail(\"E_MUX\", it) }\n"
             "        return linkedMapOf(\"ok\" to true, \"bytes\" to out.length())\n    }\n\n"),
            ("    private fun encodePcmToAacMp4(", "    private fun ptsUs(", "    private fun encodePcmToAacMp4(extractor: MediaExtractor, trackIndex: Int, outFile: File): LinkedHashMap<String, Any?> {\n"
             "        dev.rosebutton.apk.phone.encodeAac(extractor.path, trackIndex, AAC_BITRATE, outFile.absolutePath)?.let {\n            deleteQuietly(outFile)\n            return fail(\"E_AAC\", \"PCM->AAC encode failed: $it\")\n        }\n"
             "        return linkedMapOf(\"ok\" to true, \"bytes\" to outFile.length())\n    }\n\n"),
        ],
    }),
    "test": ("app/src/test/java", ["dev/rosebutton/apk"], [], None, {
        # The JVM ends a body that is cut short without a word. Android's client, and the one here, say so.
        APK + "bridge/OpenDesignTransportTest.kt": [("            assertEquals(OpenDesignCodes.ASSET_ERROR, err.code)\n            assertEquals(\"truncated image\", err.message)\n            worker.join", "            assertEquals(OpenDesignCodes.NETWORK_ERROR, err.code)\n            worker.join")],
        APK + "bridge/SpatialDirectionTest.kt": [("javaClass.classLoader?.getResource(\"spatial-direction\")", "opd.jvm.resourceFolder"), ("File(url.toURI())", "File(url, \"spatial-direction\")")],
        # Android's Keystore cipher; the iPhone's own is covered by BackendsTest.
        APK + "GeneratedExportTest.kt": [
            ("import javax.crypto.Cipher\nimport javax.crypto.KeyGenerator\n", ""), ("import java.security.GeneralSecurityException\n", ""),
            ("    @Test\n    fun settingsSecretCryptoWritesV2WithAadBinding", "    private class FakeExportPlatform", ""),
        ],
    }),
}


def close_of(text, start):
    """The index after the brace that closes the one at start."""
    depth, at, quote = 0, start, None
    while at < len(text):
        if quote:
            if quote == '"' and text[at] == "\\":
                at += 1
            elif text.startswith(quote, at):
                at += len(quote) - 1
                quote = None
            elif text.startswith("${", at):
                at = close_of(text, at + 1) - 1
        elif text.startswith('"""', at):
            quote, at = '"""', at + 2
        elif text[at] == '"':
            quote = '"'
        elif text[at] == "'":
            at = text.index("'", at + (2 if text[at + 1] != "\\" else 3))
        elif text.startswith("//", at):
            at = text.index("\n", at)
        elif text.startswith("/*", at):
            at = text.index("*/", at) + 1
        elif text[at] in "({[":
            depth += 1
        elif text[at] in ")}]":
            depth -= 1
            if depth == 0:
                return at + 1
        at += 1
    raise SystemExit("unbalanced braces")


def synchronized(text, path):
    """@Synchronized only exists on the JVM; the body goes into a synchronized block instead."""
    while True:
        found = re.search(r"^( *)@Synchronized\n", text, re.M)
        if not found:
            return text
        indent, start = found.group(1), found.end()
        name = re.compile(r"\bfun\b[^(]*").search(text, start)
        after = close_of(text, name.end())
        shape = re.compile(r"(\s*:\s*[^={\n]+?)?\s*([={])\s*").match(text, after)
        if not shape:
            raise SystemExit(f"{path}: cannot read the function after @Synchronized")
        if shape.group(2) == "{":
            opening = shape.start(2)
            end = close_of(text, opening)
            returns = "return " if shape.group(1) else ""
            body = text[opening + 1:end - 1]
            body = body if returns else body
            text = text[:opening] + "{ " + ("synchronized(this) {" if not returns else "synchronized(this) {") + body + "} }" + text[end:]
        else:
            # An expression body: it ends at the first line that is not indented deeper than the function.
            line = text.index("\n", shape.end())
            if text[shape.end():line].rstrip().endswith(("{", "(")):
                line = close_of(text, text.index(text[shape.end():line].rstrip()[-1], line - 2 if text[line - 1] in "{(" else shape.end()))
            text = text[:shape.end()] + "synchronized(this) { " + text[shape.end():line] + " }" + text[line:]
        text = text[:found.start()] + text[start:]


def for_tests(text):
    text = re.sub(r"(?<=fun )`[^`]*`", lambda name: re.sub(r"[,.;:()\[\]/<>]", "", name.group()), text)
    # What Java may leave out is `String!` on Android and `String?` here.
    text = text.replace("readLine().trim()", "readLine()!!.trim()").replace("requestURI.path,", "requestURI.path!!,")
    text = text.replace(".parentFile.", ".parentFile!!.")
    return text


def port(text, path):
    text = synchronized(text, path)
    extra = ["import opd.jvm.*"]
    package = re.search(r"^package .*\n", text, re.M)
    text = text.replace("    @JavascriptInterface\n", "")
    text = re.sub(r'(\w+::class\.java|javaClass)(\.classLoader)?(\?|!!)?\.getResource(AsStream)?\((")?/?', r"opd.jvm.resource(\5", text)
    text = text.replace("::class.java", "::class")
    return text[:package.end()] + "\n" + "\n".join(extra) + "\n" + text[package.end():]


def main(name, out):
    source, take, leave, overrides, patches = PORTS[name]
    wanted = {}
    for start in take:
        top = os.path.join(ROOT, source, start)
        files = [top] if os.path.isfile(top) else [os.path.join(d, f) for d, _, fs in os.walk(top) for f in fs if f.endswith(".kt")]
        for file in files:
            path = os.path.relpath(file, os.path.join(ROOT, source))
            if any(path == out_ or path.startswith(out_ + "/") for out_ in leave):
                continue
            text = open(file, encoding="utf-8").read()
            for old, *end, new in patches.get(path, []):
                if text.count(old) != 1 or (end and end[0] not in text[text.index(old):]):
                    raise SystemExit(f"{path}: a patch no longer fits:\n{old}")
                if end:
                    start = text.index(old)
                    text = text[:start] + new + (text[text.index(end[0], start):] if end[0] else "")
                else:
                    text = text.replace(old, new)
            wanted[path] = port(for_tests(text) if name == "test" else text, path)
    for path in patches:
        if path not in wanted:
            raise SystemExit(f"{path}: patched but not there")
    if overrides:
        top = os.path.join(ROOT, overrides)
        for folder, _, files in os.walk(top):
            for file in files:
                path = os.path.relpath(os.path.join(folder, file), top)
                wanted[path] = open(os.path.join(folder, file), encoding="utf-8").read()
    # Only what changed is written, so that Gradle compiles nothing twice.
    for folder, _, files in os.walk(out, topdown=False):
        for file in files:
            if os.path.relpath(os.path.join(folder, file), out) not in wanted:
                os.remove(os.path.join(folder, file))
    for path, text in wanted.items():
        file = os.path.join(out, path)
        os.makedirs(os.path.dirname(file), exist_ok=True)
        if not os.path.exists(file) or open(file, encoding="utf-8").read() != text:
            open(file, "w", encoding="utf-8").write(text)


main(*sys.argv[1:])
