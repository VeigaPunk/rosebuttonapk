package dev.rosebutton.apk

import dev.rosebutton.apk.bridge.InputDecoder
import dev.rosebutton.apk.bridge.OutputState
import dev.rosebutton.apk.bridge.TriggerEffect
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What iOS says goes through the bridge's own decoder, and what the bridge sends comes out as iOS wants it. */
class PadTest {
    private val reports = PadReports()
    private fun read(change: PadInput.() -> Unit) = InputDecoder.decodeWire(reports.report(PadInput().apply(change), 1_000_000))!!

    @Test
    fun aPadAtRest() {
        val input = read { battery = 0.75 }
        assertEquals(listOf(0.0, 0.0, 0.0, 0.0, 0.0, 0.0), listOf(input.lx, input.ly, input.rx, input.ry, input.l2, input.r2))
        assertEquals(emptyList(), input.buttons)
        assertTrue(input.touch.none { it.active })
        assertEquals("discharging", input.batteryStatus)
        assertTrue(input.batteryPercent in 70..80, "${input.batteryPercent}")
    }

    @Test
    fun everyButtonIsItself() {
        val all = mapOf<String, PadInput.() -> Unit>(
            "cross" to { cross = true }, "circle" to { circle = true }, "square" to { square = true }, "triangle" to { triangle = true },
            "l1" to { l1 = true }, "r1" to { r1 = true }, "l2" to { l2Down = true }, "r2" to { r2Down = true }, "create" to { create = true }, "options" to { options = true },
            "l3" to { l3 = true }, "r3" to { r3 = true }, "ps" to { home = true }, "touchpad" to { touchpad = true },
            "fn1" to { leftFunction = true }, "fn2" to { rightFunction = true }, "paddle-left" to { leftPaddle = true }, "paddle-right" to { rightPaddle = true },
            "dpad-up" to { up = true }, "dpad-down" to { down = true }, "dpad-left" to { left = true }, "dpad-right" to { right = true },
        )
        for ((name, press) in all) assertEquals(listOf(name), read(press).buttons)
        assertEquals(listOf("dpad-up", "dpad-right"), read { up = true; right = true }.buttons)
    }

    @Test
    fun sticksAndTriggers() {
        // Up is negative for the controller and positive for iOS.
        val input = read { leftX = 1.0; leftY = 1.0; rightX = -1.0; rightY = -1.0; l2 = 1.0; r2 = 0.5 }
        assertEquals(listOf(1.0, -1.0, -1.0, 1.0, 1.0), listOf(input.lx, input.ly, input.rx, input.ry, input.l2))
        assertEquals(0.5, input.r2, 0.01)
    }

    @Test
    fun aFingerKeepsItsNumber() {
        val first = read { firstX = -1.0; firstY = 1.0 }.touch.first { it.active }
        assertEquals(listOf(0, 0), listOf(first.x, first.y))
        val same = read { firstX = 1.0; firstY = -1.0 }.touch.first { it.active }
        assertEquals(listOf(1919, 1079, first.id), listOf(same.x, same.y, same.id))
        assertTrue(read { }.touch.none { it.active })
        assertEquals(first.id + 1, read { firstX = 0.5; firstY = 0.5 }.touch.first { it.active }.id)
    }

    @Test
    fun motionInTheControllersOwnScale() {
        val moved = read { gyroX = 90.0; gyroZ = -90.0; accelY = 1.0 }.calibrated(null)
        assertEquals(90.0, moved.gyroKernelDps[0], 0.1)
        assertEquals(-90.0, moved.gyroKernelDps[2], 0.1)
        assertEquals(listOf(0.0, 1.0, 0.0), moved.accelG.map { kotlin.math.round(it * 1000) / 1000 })
    }

    @Test
    fun orders() {
        val out = OutputState()
        assertNull(PadOrders.of(out.frameUsb()).let { it.rumble ?: it.light ?: it.players ?: it.l2 ?: it.r2 })
        out.applyRumble(255, 51, "v2")
        out.applyLightbar(255, 0, 51)
        out.applyPlayerLeds(0b10101, false)
        out.applyTrigger("l2", TriggerEffect("weapon", start = 2, end = 7, strength = 7))
        out.applyTrigger("r2", TriggerEffect("feedback", mask = 0b1000000001, strength = 7))
        val orders = PadOrders.of(out.frameUsb())
        assertEquals(listOf(1.0, 0.2), orders.rumble!!.let { listOf(it.low, it.high) })
        assertEquals(listOf(1.0, 0.0, 0.2), orders.light!!.let { listOf(it.red, it.green, it.blue) })
        assertEquals(3, orders.players!!.count)
        assertEquals(listOf("weapon", "feedback"), listOf(orders.l2!!.mode, orders.r2!!.mode))
        assertTrue(orders.l2.start < orders.l2.end)
        assertEquals(listOf(1.0) + List(8) { 0.0 } + 1.0, orders.r2.places)
    }
}
