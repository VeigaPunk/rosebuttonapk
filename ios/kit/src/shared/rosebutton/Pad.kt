package dev.rosebutton.apk

import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * What iOS says about a DualSense, written as the report the controller itself sends over USB, so that
 * the bridge reads it as it does on Android. Axes go from -1 to 1 with up and right positive, triggers
 * from 0 to 1. The mute button and the serial numbers of a report are not among what iOS tells.
 */
class PadInput {
    var leftX = 0.0
    var leftY = 0.0
    var rightX = 0.0
    var rightY = 0.0
    var l2 = 0.0
    var r2 = 0.0
    var up = false
    var down = false
    var left = false
    var right = false
    var square = false
    var cross = false
    var circle = false
    var triangle = false
    var l1 = false
    var r1 = false
    var l2Down = false
    var r2Down = false
    var create = false
    var options = false
    var l3 = false
    var r3 = false
    var home = false
    var touchpad = false
    var leftFunction = false
    var rightFunction = false
    var leftPaddle = false
    var rightPaddle = false

    /** Both 0 is what a finger that is not there looks like. */
    var firstX = 0.0
    var firstY = 0.0
    var secondX = 0.0
    var secondY = 0.0

    /** Degrees a second about, and g along, the axes of the controller's own report. */
    var gyroX = 0.0
    var gyroY = 0.0
    var gyroZ = 0.0
    var accelX = 0.0
    var accelY = 0.0
    var accelZ = 0.0

    /** From 0 to 1, or negative when it is not known. */
    var battery = -1.0
    var charging = false
    var full = false
}

/** Counts reports and touches, which the controller does itself. */
class PadReports {
    private var count = 0
    private val touches = arrayOf(Touch(), Touch())

    private class Touch {
        var id = 0
        var down = false
    }

    fun report(input: PadInput, nanos: Long): ByteArray {
        val out = ByteArray(64)
        fun put(at: Int, value: Int) {
            out[1 + at] = value.toByte()
        }
        fun put16(at: Int, value: Double) {
            val whole = value.roundToInt().coerceIn(-32768, 32767)
            put(at, whole)
            put(at + 1, whole shr 8)
        }
        fun put32(at: Int, value: Long) = repeat(4) { put(at + it, (value shr (8 * it)).toInt()) }
        fun bits(vararg all: Boolean) = all.foldIndexed(0) { at, sum, on -> if (on) sum or (1 shl at) else sum }

        out[0] = 1
        put(0, axis(input.leftX))
        put(1, axis(-input.leftY))
        put(2, axis(input.rightX))
        put(3, axis(-input.rightY))
        put(4, (input.l2 * 255).roundToInt().coerceIn(0, 255))
        put(5, (input.r2 * 255).roundToInt().coerceIn(0, 255))
        put(6, count)
        put(7, hat(input) or (bits(input.square, input.cross, input.circle, input.triangle) shl 4))
        put(8, bits(input.l1, input.r1, input.l2Down, input.r2Down, input.create, input.options, input.l3, input.r3))
        put(9, bits(input.home, input.touchpad, false, false, input.leftFunction, input.rightFunction, input.leftPaddle, input.rightPaddle))
        put32(11, count.toLong())
        // The scales the decoder falls back to without a calibration.
        put16(15, input.gyroX * 32767 / 2048)
        put16(17, input.gyroY * 32767 / 2048)
        put16(19, input.gyroZ * 32767 / 2048)
        put16(21, input.accelX * 32767 / 4)
        put16(23, input.accelY * 32767 / 4)
        put16(25, input.accelZ * 32767 / 4)
        put32(27, nanos * 3 / 1000)
        touch(0, input.firstX, input.firstY).forEachIndexed { at, value -> put(32 + at, value) }
        touch(1, input.secondX, input.secondY).forEachIndexed { at, value -> put(36 + at, value) }
        put(40, count)
        put32(48, nanos * 3 / 1000)
        val level = if (input.battery < 0) 0 else (input.battery * 10).toInt().coerceIn(0, 10)
        put(52, level or ((if (input.full) 2 else if (input.charging) 1 else 0) shl 4))
        count++
        return out
    }

    private fun axis(value: Double) = (128 + value.coerceIn(-1.0, 1.0) * if (value >= 0) 127 else 128).roundToInt()

    private fun hat(input: PadInput): Int = when {
        input.up && input.right -> 1
        input.right && input.down -> 3
        input.down && input.left -> 5
        input.left && input.up -> 7
        input.up -> 0
        input.right -> 2
        input.down -> 4
        input.left -> 6
        else -> 8
    }

    private fun touch(slot: Int, x: Double, y: Double): IntArray {
        val touch = touches[slot]
        val down = abs(x) > 0.0001 || abs(y) > 0.0001
        if (down && !touch.down) touch.id = (touch.id + 1) and 0x7F
        touch.down = down
        val across = ((x + 1) / 2 * 1919).roundToInt().coerceIn(0, 1919)
        val along = ((1 - y) / 2 * 1079).roundToInt().coerceIn(0, 1079)
        return intArrayOf(touch.id or if (down) 0 else 0x80, across and 0xFF, (across shr 8) or ((along and 0xF) shl 4), along shr 4)
    }
}

/** An output report as iOS can carry it out. What is null stays as it is. Numbers go from 0 to 1. */
class PadOrders(val rumble: PadRumble?, val light: PadLight?, val players: PadPlayers?, val l2: PadTrigger?, val r2: PadTrigger?) {
    companion object {
        /** [frame] is the 48-byte USB report; iOS has no way to its volume, microphone and power fields. */
        fun of(frame: ByteArray): PadOrders {
            fun at(index: Int) = frame[index].toInt() and 0xFF
            val first = at(1)
            val second = at(2)
            return PadOrders(
                rumble = if (first and 0x03 != 0 || at(39) and 0x04 != 0) PadRumble(at(4) / 255.0, at(3) / 255.0) else null,
                light = if (second and 0x04 != 0) PadLight(at(45) / 255.0, at(46) / 255.0, at(47) / 255.0) else null,
                players = if (second and 0x10 != 0) PadPlayers(at(44) and 0x1F) else null,
                l2 = if (first and 0x08 != 0) trigger(frame.copyOfRange(22, 33)) else null,
                r2 = if (first and 0x04 != 0) trigger(frame.copyOfRange(11, 22)) else null,
            )
        }

        private fun trigger(block: ByteArray): PadTrigger {
            fun at(index: Int) = block[index].toInt() and 0xFF
            val all = (0..3).fold(0L) { sum, i -> sum or (at(3 + i).toLong() shl (8 * i)) }
            val on = at(1) or (at(2) shl 8)

            /** Three bits for each of ten places, and a bit that says whether the place counts. */
            fun places(zero: Int) = List(10) { place -> if (on shr place and 1 == 0) 0.0 else ((all shr (3 * place) and 7).toInt() + zero) / (7.0 + zero) }
            return when (at(0)) {
                0x21 -> PadTrigger("feedback", places(1), 0.0, 0.0, 0.0, 0.0)
                0x26 -> PadTrigger("vibration", places(0), 0.0, 0.0, 0.0, at(9) / 255.0)
                0x25 -> weapon(at(1), at(2), (at(3) + 1) / 8.0)
                0x01 -> PadTrigger("feedback", List(10) { place -> if (place < at(1)) 0.0 else at(2) / 7.0 }, 0.0, 0.0, 0.0, 0.0)
                0x02 -> weapon(at(1), at(2), at(3) / 7.0)
                else -> PadTrigger("off", List(10) { 0.0 }, 0.0, 0.0, 0.0, 0.0)
            }
        }

        private fun weapon(start: Int, end: Int, strength: Double) = PadTrigger("weapon", List(10) { 0.0 }, start / 9.0, maxOf(end, start) / 9.0, strength, 0.0)
    }
}

/** [low] is the heavy motor in the left grip, [high] the light one in the right. */
class PadRumble(val low: Double, val high: Double)
class PadLight(val red: Double, val green: Double, val blue: Double)

/** The five lights below the touchpad, one bit each from the left. */
class PadPlayers(val mask: Int) {
    /** How many are on, which is all that iOS can show: it has a pattern for each of four players. */
    val count: Int get() = mask.countOneBits()
}

class PadTrigger(val mode: String, val places: List<Double>, val start: Double, val end: Double, val strength: Double, val frequency: Double)
