package dev.rosebutton.apk

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class RosebuttonExportTest {
    @Test
    fun fileNameAcceptsPlainFileNamesAndRejectsPathsAndDotFiles() {
        assertEquals("rosebutton-session.jsonl", RosebuttonExport.fileName("rosebutton-session.jsonl"))
        assertEquals("a", RosebuttonExport.fileName("a"))
        assertEquals("A.B_c-1.txt", RosebuttonExport.fileName("A.B_c-1.txt"))

        val bad = listOf(
            null, "", "   ", " leading.jsonl", "trailing.jsonl ", ".hidden", ".", "..",
            "..jsonl", "a..b.jsonl", "../escape.jsonl", "..\\escape.jsonl", "sub/dir.jsonl",
            "sub\\dir.jsonl", "/abs.jsonl", "/sdcard/Download/x.jsonl", "a/b.jsonl",
            "bad\nname.jsonl", "bad\u0000name.jsonl", "café.jsonl", "a".repeat(121) + ".jsonl",
        )
        for (name in bad) {
            assertNull("expected rejection for $name", RosebuttonExport.fileName(name))
        }
        assertEquals("a".repeat(120), RosebuttonExport.fileName("a".repeat(120)))
    }

    @Test
    fun mimeTypeStripsParametersAndRejectsMalformedTypes() {
        assertEquals("application/x-ndjson", RosebuttonExport.mimeType("application/x-ndjson"))
        assertEquals("text/plain", RosebuttonExport.mimeType("Text/Plain; charset=utf-8"))
        assertEquals("application/json", RosebuttonExport.mimeType(" application/json ; charset=utf-8"))
        assertNull(RosebuttonExport.mimeType(null))
        assertNull(RosebuttonExport.mimeType(""))
        assertNull(RosebuttonExport.mimeType("application"))
        assertNull(RosebuttonExport.mimeType("/plain"))
        assertNull(RosebuttonExport.mimeType("text/"))
        assertNull(RosebuttonExport.mimeType("a/b/c"))
        assertNull(RosebuttonExport.mimeType("text pl/ain"))
    }

    @Test
    fun exportFileWritesThroughInjectedWriterWithValidatedValues() {
        val calls = mutableListOf<Triple<String, String, String>>()
        val native = RosebuttonNative { name, mime, text ->
            calls.add(Triple(name, mime, text))
            "Downloads/$name"
        }
        val jsonl = "{\"a\":1}\n{\"b\":\"héllo\"}\n"
        val raw = native.exportFile("rosebutton-test.jsonl", "application/x-ndjson; charset=utf-8", jsonl)
        val obj = JSONObject(raw)
        assertTrue(obj.getBoolean("ok"))
        assertEquals("Downloads/rosebutton-test.jsonl", obj.getString("path"))
        assertEquals("rosebutton-test.jsonl", obj.getString("name"))
        assertEquals(1, calls.size)
        assertEquals(Triple("rosebutton-test.jsonl", "application/x-ndjson", jsonl), calls[0])

        val fallback = JSONObject(native.exportFile("export.bin", "not a mime", ""))
        assertTrue(fallback.getBoolean("ok"))
        assertEquals("application/octet-stream", calls.last().second)
    }

    @Test
    fun exportFileRejectsTraversalNamesBeforeCallingWriter() {
        var calls = 0
        val native = RosebuttonNative { _, _, _ -> calls++; "Downloads/x" }
        for (name in listOf(null, "..", "../x.jsonl", "..\\x.jsonl", "/data/local/x", "a/b.jsonl", ".jsonl")) {
            val obj = JSONObject(native.exportFile(name, "application/x-ndjson", "data"))
            assertFalse("expected failure for $name", obj.getBoolean("ok"))
            assertEquals("E_ARGUMENT", obj.getString("code"))
        }
        assertEquals(0, calls)
    }

    @Test
    fun exportFileRejectsNullOrOversizedTextAndReportsWriterFailure() {
        var calls = 0
        val counting = RosebuttonNative { _, _, _ -> calls++; "Downloads/x.jsonl" }
        val nullText = JSONObject(counting.exportFile("x.jsonl", "application/x-ndjson", null))
        assertFalse(nullText.getBoolean("ok"))
        assertEquals("E_ARGUMENT", nullText.getString("code"))

        val huge = CharArray(RosebuttonExport.MAX_TEXT_LENGTH + 1) { 'x' }.concatToString()
        val tooBig = JSONObject(counting.exportFile("x.jsonl", "application/x-ndjson", huge))
        assertFalse(tooBig.getBoolean("ok"))
        assertEquals("E_ARGUMENT", tooBig.getString("code"))
        assertEquals(0, calls)

        val failing = RosebuttonNative { _, _, _ -> throw IllegalStateException("disk full secret") }
        val failed = JSONObject(failing.exportFile("x.jsonl", "application/x-ndjson", "row\n"))
        assertFalse(failed.getBoolean("ok"))
        assertEquals("E_DOWNLOAD", failed.getString("code"))
        assertFalse(failed.getString("message").contains("disk full secret"))

        val unconfigured = JSONObject(RosebuttonNative().exportFile("x.jsonl", "application/x-ndjson", "row\n"))
        assertFalse(unconfigured.getBoolean("ok"))
        assertEquals("E_DOWNLOAD", unconfigured.getString("code"))
    }

    @Test
    fun exportScriptHooksBlobDownloadsOnceWithoutTouchingBundle() {
        val script = RosebuttonExport.SCRIPT
        assertTrue(script.contains("window.__rosebuttonApkExport"))
        assertTrue(script.contains("a[download]"))
        assertTrue(script.contains("blob:"))
        assertTrue(script.contains("bridge.exportFile(name, mime, text)"))
        assertTrue(script.contains("ev.preventDefault()"))
        assertFalse(script.contains("\$"))
        if (!script.trim().startsWith("(function () {") || !script.trim().endsWith("})();")) {
            fail("script must stay an IIFE")
        }
        assertTrue(RosebuttonBridgeHint.matchesPage("https://appassets.androidplatform.net/rosebutton/index.html"))
        assertFalse(RosebuttonBridgeHint.matchesPage(ShellTabs.url(1)))
    }
}
