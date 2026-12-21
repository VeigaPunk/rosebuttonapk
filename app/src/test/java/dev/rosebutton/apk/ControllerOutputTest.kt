package dev.rosebutton.apk

import dev.rosebutton.apk.bridge.Fixtures
import dev.rosebutton.apk.bridge.Hex
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class ControllerOutputTest {
    @get:Rule val temp = TemporaryFolder()
    private val frames = LinkedBlockingQueue<ByteArray>()

    @Before
    fun setUp() = BridgeRuntime.resetForTests()

    @After
    fun tearDown() = BridgeRuntime.resetForTests()

    private fun next(): ByteArray = frames.poll(5, TimeUnit.SECONDS) ?: error("no output frame within 5 s")

    private fun connect(send: (ByteArray) -> Boolean = { frames.add(it) }) {
        BridgeRuntime.usbOutput = UsbOutputSender(send)
        BridgeRuntime.updateUsbStatus(true, "connected")
    }

    private fun motors(frame: ByteArray) = listOf(frame[4].toInt() and 0xff, frame[3].toInt() and 0xff)

    @Test
    fun rumbleReachesTheControllerAndStopsAfterItsDuration() {
        connect()
        assertTrue(JSONObject(BridgeRuntime.commandJson("rumble 200 96 60")).getBoolean("ok"))
        assertEquals(listOf(200, 96), motors(next()))
        val stop = next()
        assertEquals(listOf(0, 0), motors(stop))
        assertEquals("the motor valid flag must stay set or the zeroes are ignored", 0x02, stop[1].toInt() and 0x02)
        val shown = JSONObject(BridgeRuntime.stateJson()).getJSONObject("force").getJSONObject("motors")
        assertEquals(0, shown.getInt("left"))
    }

    @Test
    fun aNewerRumbleIsNotCutShortByAnOlderOne() {
        connect()
        BridgeRuntime.commandJson("rumble 200 0 50")
        BridgeRuntime.commandJson("rumble 100 0 60000")
        assertEquals(listOf(200, 0), motors(next()))
        assertEquals(listOf(100, 0), motors(next()))
        assertNull(frames.poll(300, TimeUnit.MILLISECONDS))
    }

    @Test
    fun profileActionsAndSwitchesReachTheController() {
        connect()
        BridgeRuntime.pressJson("mute", "press", 0)
        BridgeRuntime.pressJson("mute", "release", 0)
        // The first press also delivers the state from connecting, so the muted frame may be second.
        assertTrue(next()[10].toInt() and 0x10 != 0 || next()[10].toInt() and 0x10 != 0)
        assertTrue(JSONObject(BridgeRuntime.loadProfileJson("[lightbar]\nr = 1\ng = 2\nb = 3\n")).getBoolean("ok"))
        assertArrayEquals(byteArrayOf(1, 2, 3), next().copyOfRange(45, 48))
    }

    @Test
    fun firstInputFrameSendsProfileColourButNotAnOldRumble() {
        BridgeRuntime.commandJson("rumble 255 255 60000")
        connect()
        BridgeRuntime.ingestFrame(Fixtures.lines("rest.hex").first())
        val first = next()
        assertEquals(listOf(0, 0), motors(first))
        assertEquals(0x04, first[2].toInt() and 0x04)
        BridgeRuntime.ingestFrame(Fixtures.lines("rest.hex")[1])
        assertNull("unchanged state is not re-sent", frames.poll(150, TimeUnit.MILLISECONDS))
    }

    @Test
    fun stopAllReleasesTriggersBeforeDroppingTheirFlags() {
        connect()
        BridgeRuntime.commandJson("trigger r2 feedback 1023 5")
        next()
        val reply = JSONObject(BridgeRuntime.commandJson("stop-all"))
        val release = next()
        assertEquals(0x04, release[1].toInt() and 0x04)
        assertEquals(0x05, release[11].toInt())
        assertEquals(reply.getString("wire_hex"), Hex.encode(next()))
    }

    @Test
    fun failedWriteIsReported() {
        connect { false }
        val reply = JSONObject(BridgeRuntime.commandJson("lightbar 1 2 3"))
        assertFalse(reply.getBoolean("ok"))
        assertEquals("E_SEND", reply.getString("code"))
        connect { error("boom") }
        assertEquals("E_SEND", JSONObject(BridgeRuntime.commandJson("lightbar 1 2 3")).getString("code"))
    }

    @Test
    fun aSlowControllerWriteDoesNotBlockInputFrames() {
        val writing = CountDownLatch(1)
        val release = CountDownLatch(1)
        connect { writing.countDown(); release.await() ; true }
        val command = Thread { BridgeRuntime.commandJson("lightbar 1 2 3") }.apply { start() }
        assertTrue(writing.await(5, TimeUnit.SECONDS))
        val ingest = Thread { BridgeRuntime.ingestFrame(Fixtures.lines("rest.hex").first()) }.apply { start() }
        ingest.join(5000)
        val stalled = ingest.isAlive
        release.countDown()
        command.join(5000)
        assertFalse(stalled)
    }

    @Test
    fun commandQueueKeepsOrderAndNeverBlocksTheCaller() {
        val ran = LinkedBlockingQueue<String>()
        val started = CountDownLatch(1)
        val gate = CountDownLatch(1)
        val queue = SerialCommandQueue("test", 2) { started.countDown(); gate.await(); ran.add(it) }
        assertFalse(queue.busy)
        assertTrue(queue.offer("a"))
        assertTrue(started.await(5, TimeUnit.SECONDS))
        assertTrue(queue.offer("b"))
        assertTrue(queue.offer("c"))
        assertFalse("full backlog drops", queue.offer("d"))
        assertTrue(queue.busy)
        gate.countDown()
        assertEquals(listOf("a", "b", "c"), List(3) { ran.poll(5, TimeUnit.SECONDS) })
    }

    @Test
    fun heldRepeatSkipsWhileAnEarlierCommandRuns() {
        val engine = BridgeRuntime.engine
        val sent = ArrayList<String>()
        val executor = engine.androidExecutor
        try {
            engine.loadProfileJson("[buttons]\ndpad_up = \"repeat:android:key:up\"\n", 0)
            engine.androidExecutor = { sent.add(it) }
            engine.androidBusy = { true }
            engine.press("dpad_up", "press", 400, 0)
            assertEquals(0, sent.size)
            engine.androidBusy = { false }
            engine.press("dpad_up", "press", 0, 600)
            assertEquals(listOf("input keyevent 19"), sent)
        } finally {
            engine.androidExecutor = executor
            engine.androidBusy = null
        }
    }

    @Test
    fun readBackoffPacesOnlyInstantFailures() {
        val backoff = ReadBackoff()
        assertEquals(0L, backoff.failed(250))
        assertEquals(listOf(4L, 8L, 16L, 32L, 64L, 128L, 250L, 250L), List(8) { backoff.failed(0) })
        backoff.succeeded()
        assertEquals(4L, backoff.failed(0))
    }

    @Test
    fun loadedProfileIsSavedAndCanBeReset() {
        val file = File(temp.root, "profile.toml")
        BridgeRuntime.profileStore = ProfileStore(file)
        val toml = "[buttons]\ncross = \"android:key:home\"\n"
        assertTrue(JSONObject(BridgeRuntime.loadProfileJson(toml)).getBoolean("saved"))
        assertEquals(toml, file.readText())
        assertFalse(JSONObject(BridgeRuntime.loadProfileJson("not toml at all [")).getBoolean("ok"))
        assertEquals("a rejected profile must not replace the saved one", toml, file.readText())
        assertEquals(toml, JSONObject(BridgeRuntime.profileTextJson()).getString("toml"))
        val reset = JSONObject(BridgeRuntime.resetProfileJson())
        assertFalse(reset.getBoolean("saved"))
        assertFalse(file.exists())
        assertFalse(reset.getString("toml") == toml)
        assertEquals(listOf<String>(), temp.root.list()!!.toList())
    }

    @Test
    fun tabFollowsThePage() {
        for (i in ShellTabs.ALL.indices) assertEquals(i, ShellTabs.indexOf(ShellTabs.url(i)))
        val host = "https://${AssetRequestMapping.HOST}"
        assertEquals(1, ShellTabs.indexOf("$host/rosebuttonxxt/index.html?handoff=/opendesign/generated/x"))
        assertEquals(3, ShellTabs.indexOf("$host/direction/index.html#a"))
        assertNull(ShellTabs.indexOf("$host/opendesign/generated/x"))
        assertNull(ShellTabs.indexOf("about:blank"))
        assertNull(ShellTabs.indexOf(null))
    }
}
