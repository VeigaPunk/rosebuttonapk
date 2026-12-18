package dev.rosebutton.apk

import android.content.Context
import android.content.pm.PackageManager
import android.hardware.ConsumerIrManager
import dev.rosebutton.apk.bridge.Json
import java.math.BigDecimal
import java.math.BigInteger

/**
 * Consumer IR bridge. Validation, capability probing and response building are pure Kotlin over
 * [IrDevice]; [AndroidIrDevice] is the only adapter touching ConsumerIrManager.
 *
 * `ConsumerIrManager.transmit` is synchronous and returns void, and AOSP only logs HAL failures,
 * so a returned call is never evidence that an appliance received the signal.
 */
object IrBridge {
    const val MAX_PATTERN_MICROS = 2_000_000L
    const val DEFAULT_CARRIER_HZ = 38000
    const val REASON_CONTEXT_UNAVAILABLE = "Android context unavailable"

    data class CarrierRange(val min: Int, val max: Int)

    /** Platform abstraction; implementations may throw RuntimeException from system calls. */
    interface IrDevice {
        val hasFeature: Boolean
        val hasService: Boolean
        fun hasIrEmitter(): Boolean
        fun carrierRanges(): List<CarrierRange>?
        fun transmit(carrierHz: Int, pattern: IntArray)
    }

    data class PatternValidation(
        val ok: Boolean,
        val pattern: IntArray? = null,
        val totalMicros: Long = 0L,
        val code: String? = null,
        val message: String? = null,
    )

    data class CarrierValidation(
        val ok: Boolean,
        val carrierHz: Int = 0,
        val code: String? = null,
        val message: String? = null,
    )

    private data class Probe(
        val hasFeature: Boolean,
        val hasService: Boolean,
        val hasEmitter: Boolean,
        val carrierRanges: List<CarrierRange>,
        val reason: String?,
    ) {
        val available: Boolean get() = reason == null
    }

    /**
     * Validates an alternating on/off microsecond pattern: non-empty, odd length (starts and ends
     * with a mark), every slice a positive integer, total duration at most 2,000,000 µs.
     */
    fun validatePattern(segments: List<*>?): PatternValidation {
        if (segments == null || segments.isEmpty()) {
            return PatternValidation(
                false,
                code = "E_ARGUMENT",
                message = "segments must be a non-empty array of positive integers",
            )
        }
        if (segments.size % 2 == 0) {
            return PatternValidation(
                false,
                code = "E_ARGUMENT",
                message = "segments must have odd length (mark start and end)",
            )
        }
        val pattern = IntArray(segments.size)
        var total = 0L
        for (i in segments.indices) {
            val value = parsePositiveInt(segments[i])
                ?: return PatternValidation(
                    false,
                    code = "E_ARGUMENT",
                    message = "segments[$i] must be a positive integer microsecond duration",
                )
            pattern[i] = value
            total += value
            if (total > MAX_PATTERN_MICROS) {
                return PatternValidation(
                    false,
                    code = "E_ARGUMENT",
                    message = "pattern total duration exceeds $MAX_PATTERN_MICROS microseconds",
                )
            }
        }
        return PatternValidation(true, pattern = pattern, totalMicros = total)
    }

    /** Validates the carrier frequency as a finite positive integer in Int range. */
    fun validateCarrier(carrierHz: Any?): CarrierValidation {
        val hz = parsePositiveInt(carrierHz)
            ?: return CarrierValidation(
                false,
                code = "E_ARGUMENT",
                message = "carrierHz must be a finite positive integer",
            )
        return CarrierValidation(true, carrierHz = hz)
    }

    /** Status against an injected device (pure, JVM-testable). */
    fun statusJson(device: IrDevice?): String = Json.stringify(statusMap(probe(device)))

    /** Transmit against an injected device (pure, JVM-testable). */
    fun transmitJson(device: IrDevice?, segments: List<*>?, carrierHz: Any?): String {
        val patternResult = validatePattern(segments)
        if (!patternResult.ok) {
            return errorJson(patternResult.code ?: "E_ARGUMENT", patternResult.message ?: "invalid IR pattern")
        }
        val carrierResult = validateCarrier(carrierHz)
        if (!carrierResult.ok) {
            return errorJson(carrierResult.code ?: "E_ARGUMENT", carrierResult.message ?: "invalid carrierHz")
        }
        val target = device ?: return errorJson("E_UNAVAILABLE", REASON_CONTEXT_UNAVAILABLE)
        val probed = probe(target)
        if (!probed.available) {
            return errorJson("E_UNAVAILABLE", probed.reason ?: "consumer IR unavailable")
        }
        val carrier = carrierResult.carrierHz
        if (probed.carrierRanges.none { carrier >= it.min && carrier <= it.max }) {
            val supported = probed.carrierRanges.joinToString(",") { "${it.min}-${it.max}" }
            return errorJson(
                "E_RANGE",
                "carrier $carrier Hz is not covered by device ranges [$supported]",
            )
        }
        return try {
            target.transmit(carrier, patternResult.pattern!!)
            Json.stringify(
                Json.obj(
                    "ok" to true,
                    "completion" to "call-returned",
                    "evidence" to Json.obj(
                        "scope" to "transmit-operation",
                        "remoteEffect" to "unknown",
                        "deviceStateConfirmed" to false,
                        "applianceResponseObserved" to false,
                    ),
                ),
            )
        } catch (t: SecurityException) {
            errorJson("E_SECURITY", "IR transmit permission denied: ${describe(t)}")
        } catch (t: UnsupportedOperationException) {
            errorJson("E_UNSUPPORTED", "IR transmit unsupported: ${describe(t)}")
        } catch (t: IllegalArgumentException) {
            errorJson("E_ARGUMENT", "IR transmit rejected: ${describe(t)}")
        } catch (t: RuntimeException) {
            errorJson("E_TRANSMIT", "IR transmit failed: ${describe(t)}")
        }
    }

    fun irStatus(context: Context?): String =
        statusJson(if (context == null) null else AndroidIrDevice(context))

    fun irTransmit(context: Context?, segments: List<*>, carrierHz: Any?): String =
        transmitJson(if (context == null) null else AndroidIrDevice(context), segments, carrierHz)

    private fun probe(device: IrDevice?): Probe {
        if (device == null) {
            return Probe(false, false, false, emptyList(), REASON_CONTEXT_UNAVAILABLE)
        }
        val hasFeature = try {
            device.hasFeature
        } catch (t: RuntimeException) {
            return Probe(false, false, false, emptyList(), "consumer IR feature check failed: ${describe(t)}")
        }
        if (!hasFeature) {
            return Probe(false, false, false, emptyList(), "device does not advertise android.hardware.consumerir")
        }
        val hasService = try {
            device.hasService
        } catch (t: RuntimeException) {
            return Probe(true, false, false, emptyList(), "consumer IR service check failed: ${describe(t)}")
        }
        if (!hasService) {
            return Probe(true, false, false, emptyList(), "consumer IR service is unavailable")
        }
        val hasEmitter = try {
            device.hasIrEmitter()
        } catch (t: RuntimeException) {
            return Probe(true, true, false, emptyList(), "IR emitter check failed: ${describe(t)}")
        }
        if (!hasEmitter) {
            return Probe(true, true, false, emptyList(), "no IR emitter on this device")
        }
        val ranges = try {
            device.carrierRanges()?.filter { it.min > 0 && it.max >= it.min } ?: emptyList()
        } catch (t: RuntimeException) {
            return Probe(true, true, true, emptyList(), "carrier frequency ranges unavailable: ${describe(t)}")
        }
        if (ranges.isEmpty()) {
            return Probe(true, true, true, emptyList(), "carrier frequency ranges unavailable")
        }
        return Probe(true, true, true, ranges, null)
    }

    private fun statusMap(probe: Probe): LinkedHashMap<String, Any?> = Json.obj(
        "ok" to true,
        "available" to probe.available,
        "hasFeature" to probe.hasFeature,
        "hasService" to probe.hasService,
        "hasEmitter" to probe.hasEmitter,
        "carrierRanges" to rangesJson(probe.carrierRanges),
        "reason" to probe.reason,
    )

    private fun rangesJson(ranges: List<CarrierRange>): List<LinkedHashMap<String, Any?>> =
        ranges.map { Json.obj("min" to it.min, "max" to it.max) }

    private fun errorJson(code: String, message: String): String =
        Json.stringify(Json.obj("ok" to false, "code" to code, "message" to message))

    private fun describe(t: Throwable): String =
        t.message?.takeIf { it.isNotBlank() } ?: t.javaClass.simpleName

    private fun parsePositiveInt(value: Any?): Int? = when (value) {
        is Int -> value.takeIf { it > 0 }
        is Long -> value.takeIf { it in 1..Int.MAX_VALUE.toLong() }?.toInt()
        is Short -> value.toInt().takeIf { it > 0 }
        is Byte -> value.toInt().takeIf { it > 0 }
        is BigInteger -> value.takeIf { it.signum() > 0 && it <= BigInteger.valueOf(Int.MAX_VALUE.toLong()) }?.toInt()
        is BigDecimal -> try {
            if (value.signum() <= 0) {
                null
            } else {
                val integer = value.toBigIntegerExact()
                integer.takeIf { it <= BigInteger.valueOf(Int.MAX_VALUE.toLong()) }?.toInt()
            }
        } catch (_: ArithmeticException) {
            null
        }
        is Double -> if (value.isFinite() && value >= 1.0 && value <= Int.MAX_VALUE.toDouble() && value == Math.floor(value)) {
            value.toInt()
        } else {
            null
        }
        is Float -> {
            val d = value.toDouble()
            if (d.isFinite() && d >= 1.0 && d <= Int.MAX_VALUE.toDouble() && d == Math.floor(d)) d.toInt() else null
        }
        else -> null
    }
}

/** ConsumerIrManager adapter for [IrBridge]. */
private class AndroidIrDevice(context: Context) : IrBridge.IrDevice {
    private val appContext = context.applicationContext ?: context
    private val manager: ConsumerIrManager? by lazy {
        try {
            appContext.getSystemService(Context.CONSUMER_IR_SERVICE) as? ConsumerIrManager
        } catch (_: RuntimeException) {
            null
        }
    }

    override val hasFeature: Boolean
        get() = try {
            appContext.packageManager.hasSystemFeature(PackageManager.FEATURE_CONSUMER_IR)
        } catch (_: RuntimeException) {
            false
        }

    override val hasService: Boolean get() = manager != null

    override fun hasIrEmitter(): Boolean = manager?.hasIrEmitter() ?: false

    override fun carrierRanges(): List<IrBridge.CarrierRange>? {
        val active = manager ?: return null
        val raw = active.getCarrierFrequencies() ?: return null
        return raw.map { IrBridge.CarrierRange(it.minFrequency, it.maxFrequency) }
    }

    override fun transmit(carrierHz: Int, pattern: IntArray) {
        val active = manager ?: throw UnsupportedOperationException("consumer IR service unavailable")
        active.transmit(carrierHz, pattern)
    }
}
