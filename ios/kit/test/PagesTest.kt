package dev.rosebutton.apk

import android.content.Context
import dev.rosebutton.apk.bridge.SettingsSecret
import java.io.File
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.json.JSONArray
import org.json.JSONObject

/** A phone that keeps a key and notes what it is asked for. */
private class Pretend(private val key: String? = "0123456789abcdef".repeat(4)) : Phone {
    val asked = ArrayList<String>()
    override fun media(path: String) = """{"problem":"not here"}"""
    override fun pictureSize(path: String, atMs: Long): PictureSize? = null
    override fun draw(drawing: Drawing) = false
    override fun compose(paths: List<String>, tracks: List<Int>, file: String) = "not here"
    override fun encodeAac(path: String, track: Int, bitrate: Int, file: String) = "not here"
    override fun share(path: String): String? = null.also { asked += "share $path" }
    override fun open(address: String) = asked.add("open $address")
    override fun masterKey() = key
    override fun send(orders: PadOrders) = false
}

class PagesTest {
    private val home = File("/tmp/rosebutton-pages-${kotlin.random.Random.nextInt()}")
    private val phoneHere = Pretend()
    private lateinit var app: Rosebutton

    @BeforeTest
    fun open() {
        app = Rosebutton(phoneHere, File(home, "files").path, "src/main/assets", File(home, "shown").path, "0.4.0")
    }

    @AfterTest
    fun away() {
        opd.jvm.pageScheme = "https"
        home.deleteRecursively()
    }

    private fun page(address: String, method: String = "GET") = app.answer(address, method, null)

    @Test
    fun everyTabHasItsPage() {
        assertEquals(listOf("rosebutton", "xxt", "bridge", "studio"), app.tabs)
        for (tab in app.tabs.indices) {
            val address = app.address(tab)
            assertTrue(app.isOwn(address))
            assertEquals(tab, app.tabOf(address))
            val page = page(address)
            assertEquals(200, page.status)
            assertEquals("text/html; charset=utf-8", page.headers["Content-Type"]?.lowercase())
            assertTrue(page.read().decodeToString().contains("<html", ignoreCase = true))
        }
        assertEquals(3, app.tabOf("rosebutton://appassets.androidplatform.net/direction/index.html"))
        assertEquals(-1, app.tabOf("https://example.com/"))
        assertFalse(app.isOwn("https://appassets.androidplatform.net/bridge/index.html"))
    }

    @Test
    fun whatIsNotThere() {
        val top = app.address(0).removeSuffix("rosebutton/index.html")
        assertEquals(404, page(top + "bridge/nothing.js").status)
        assertTrue(page(top + "../secret").status in 400..404)
        assertTrue(page(top + "opendesign/generated/x").status in 400..404)
        assertEquals(0, page(app.address(0), "HEAD").read().size)
    }

    @Test
    fun theBridgeTabSaysWhereItIs() {
        val script = app.scriptFor(app.address(0))
        assertNotNull(script)
        assertFalse("Android APK" in script, script)
        assertNull(app.scriptFor(app.address(1)))
    }

    @Test
    fun pagesCallTheBridgeByName() {
        assertEquals(nativeNames.size, nativeNames.toSet().size)
        for (name in listOf("status", "components", "irStatus", "openDesignCatalog", "directionPlatforms")) {
            val answer = JSONObject(app.call(name, "[]"))
            assertFalse(answer.optString("code") == "E_NATIVE_METHOD", name)
        }
        assertEquals("E_NATIVE_METHOD", JSONObject(app.call("nothing", "[]")).getString("code"))
        assertTrue(app.call("command", JSONArray().put("rumble 10 10").toString()).startsWith("{"))
        assertEquals(43, nativeNames.size)
    }

    @Test
    fun secretsAreSealedAndBoundToTheirName() {
        val context = Context(File(home, "files"), home, home, "")
        val settings = AndroidSettingsBackend(context)
        settings.write("plain", "seen")
        settings.writeSecret(SettingsSecret.OPEN_DESIGN_API_KEY, "sk-test-secret")
        val kept = File(home, "files/settings.json").readText()
        assertTrue("seen" in kept)
        assertFalse("sk-test-secret" in kept)
        val again = AndroidSettingsBackend(context)
        assertEquals("sk-test-secret", again.readSecret(SettingsSecret.OPEN_DESIGN_API_KEY))
        // One secret put in the other's place says nothing.
        val key = SettingsSecretEnvelope::secretKey
        val mixed = JSONObject(kept).let { it.put(key(SettingsSecret.HOST_RELAY_TOKEN), it.getString(key(SettingsSecret.OPEN_DESIGN_API_KEY))) }
        File(home, "files/settings.json").writeText(mixed.toString())
        assertNull(again.readSecret(SettingsSecret.HOST_RELAY_TOKEN))
        again.writeSecret(SettingsSecret.OPEN_DESIGN_API_KEY, null)
        assertNull(again.readSecret(SettingsSecret.OPEN_DESIGN_API_KEY))
        phone = Pretend(null)
        assertFailsWith<IllegalStateException> { again.writeSecret(SettingsSecret.HOST_RELAY_TOKEN, "x") }
    }

    @Test
    fun exportsLandInTheFilesApp() {
        val from = File(home, "a.png").also { it.writeText("picture") }
        val export = FilesExportPlatform(Context(home, home, File(home, "shown"), ""))
        val name = { export.uniqueDisplayName("a.png", ExportMediaCollection.IMAGE, "Pictures/rosebutton") }
        val first = export.insertPending(from, name(), "image/png", ExportMediaCollection.IMAGE, "Pictures/rosebutton")
        val second = export.insertPending(from, name(), "image/png", ExportMediaCollection.IMAGE, "Pictures/rosebutton")
        assertEquals("picture", File(first).readText())
        assertTrue(first != second)
        assertEquals(2, File(home, "shown/Pictures/rosebutton").list()!!.size)
        assertNull(export.launchShare(first, "image/png"))
        assertEquals(listOf("share $first"), phoneHere.asked)
    }

    @Test
    fun sharesStageInTempWhileSaveWritesToTheFilesApp() {
        val context = Context(home, home, File(home, "shown"), "")
        val export = FilesExportPlatform(context)
        val from = File(home, "a.png").also { it.writeText("picture") }
        val name = { export.uniqueDisplayName("a.png", ExportMediaCollection.IMAGE, "Pictures/rosebutton") }
        val stagedPaths = ArrayList<String>()
        try {
            val staged = File(export.insertShare(from, name(), "image/png", ExportMediaCollection.IMAGE, "Pictures/rosebutton"))
            stagedPaths += staged.path
            val folder = staged.parentFile!!
            assertEquals("picture", staged.readText())
            assertEquals("a.png", staged.name)
            assertTrue(folder.name.startsWith("rosebutton-share-"))
            assertFalse(staged.path.startsWith(context.shownFiles.path + "/"))
            assertFalse(File(context.shownFiles, "Pictures").exists())
            assertNull(export.launchShare(staged.path, "image/png"))
            assertEquals(listOf("share ${staged.path}"), phoneHere.asked)

            // When the sheet never opened (or for a test phone that does not remove it), delete() removes the temp folder.
            export.delete(staged.path)
            stagedPaths.remove(staged.path)
            assertFalse(staged.exists())
            assertFalse(folder.exists())

            // Save still writes into the Files app and is not touched by sharing or share cleanup.
            val saved = export.insertPending(from, name(), "image/png", ExportMediaCollection.IMAGE, "Pictures/rosebutton")
            val second = export.insertShare(from, name(), "image/png", ExportMediaCollection.IMAGE, "Pictures/rosebutton")
            stagedPaths += second
            assertTrue(second.endsWith("/a-1.png"))
            export.delete(second)
            stagedPaths.remove(second)
            assertFalse(File(second).exists())
            assertFalse(File(second).parentFile!!.exists())
            assertEquals("picture", File(saved).readText())
            assertEquals(1, File(home, "shown/Pictures/rosebutton").list()!!.size)
        } finally {
            for (path in stagedPaths) export.delete(path)
        }
    }
}
