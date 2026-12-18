package dev.rosebutton.apk

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.Socket

class IrBridgeTest {
    private class FakeIrDevice(
        override val hasFeature: Boolean = true,
        override val hasService: Boolean = true,
        private val emitter: () -> Boolean = { true },
        private val ranges: () -> List<IrBridge.CarrierRange>? = {
            listOf(IrBridge.CarrierRange(30000, 60000))
        },
        private val onTransmit: (Int, IntArray) -> Unit = { _, _ -> },
    ) : IrBridge.IrDevice {
        var transmitCalls = 0
        var lastCarrier = -1
        var lastPattern: IntArray? = null

        override fun hasIrEmitter(): Boolean = emitter()

        override fun carrierRanges(): List<IrBridge.CarrierRange>? = ranges()

        override fun transmit(carrierHz: Int, pattern: IntArray) {
            transmitCalls++
            lastCarrier = carrierHz
            lastPattern = pattern.copyOf()
            onTransmit(carrierHz, pattern)
        }
    }

    // LG AC OFF frame 0x88C0051 (LG2 header 3200/9900, bit mark 550, 28 bits, trailing 550 mark).
    private val lgOffPattern = intArrayOf(
        3200, 9900, 550, 1600, 550, 550, 550, 550, 550, 550, 550, 1600, 550, 550, 550, 550,
        550, 550, 550, 1600, 550, 1600, 550, 550, 550, 550, 550, 550, 550, 550, 550, 550,
        550, 550, 550, 550, 550, 550, 550, 550, 550, 550, 550, 550, 550, 1600, 550, 550,
        550, 1600, 550, 550, 550, 550, 550, 550, 550, 1600, 550,
    )

    @Test
    fun validLg59SegmentPatternAndCarrierPass() {
        assertEquals(59, lgOffPattern.size)
        val result = IrBridge.validatePattern(lgOffPattern.toList())
        assertTrue(result.ok)
        assertNotNull(result.pattern)
        assertEquals(lgOffPattern.toList(), result.pattern!!.toList())
        assertEquals(51_800L, result.totalMicros)
        assertTrue(IrBridge.validateCarrier(38_000).ok)
        assertTrue(IrBridge.validateCarrier(38_000.0).ok)
    }

    @Test
    fun validatePatternRejectsEmptyAndEvenLength() {
        val empty = IrBridge.validatePattern(emptyList<Int>())
        assertFalse(empty.ok)
        assertEquals("E_ARGUMENT", empty.code)

        val even = IrBridge.validatePattern(listOf(550, 550))
        assertFalse(even.ok)
        assertEquals("E_ARGUMENT", even.code)
    }

    @Test
    fun validatePatternRejectsZeroNegativeAndNonIntegerSlices() {
        val invalidInputs: List<List<Any?>> = listOf(
            listOf(550, 0, 550),
            listOf(550, -550, 550),
            listOf(550, 550.5, 550),
            listOf(550, "550", 550),
            listOf(550, null, 550),
            listOf(550, true, 550),
            listOf(550, Double.NaN, 550),
            listOf(550, Double.POSITIVE_INFINITY, 550),
            listOf(550, Long.MAX_VALUE, 550),
            listOf(550, Int.MAX_VALUE.toLong() + 1L, 550),
        )
        for (input in invalidInputs) {
            val result = IrBridge.validatePattern(input)
            assertFalse("expected invalid: $input", result.ok)
            assertEquals("E_ARGUMENT", result.code)
        }
    }

    @Test
    fun validatePatternEnforcesTwoSecondLimitInclusive() {
        val exact = IrBridge.validatePattern(listOf(1_000_000, 500_000, 500_000))
        assertTrue(exact.ok)
        assertEquals(2_000_000L, exact.totalMicros)

        val over = IrBridge.validatePattern(listOf(1_000_001, 500_000, 500_000))
        assertFalse(over.ok)
        assertEquals("E_ARGUMENT", over.code)

        val singleOver = IrBridge.validatePattern(listOf(2_000_001))
        assertFalse(singleOver.ok)
    }

    @Test
    fun validateCarrierRequiresFinitePositiveInteger() {
        val invalid: List<Any?> = listOf(
            0, -1, 0.5, 1.5, Double.NaN, Double.POSITIVE_INFINITY, "38000", null, true,
            Long.MAX_VALUE, Int.MAX_VALUE.toLong() + 1L,
        )
        for (carrier in invalid) {
            val result = IrBridge.validateCarrier(carrier)
            assertFalse("expected invalid carrier: $carrier", result.ok)
            assertEquals("E_ARGUMENT", result.code)
        }
    }

    @Test
    fun statusHonestlyReportsMissingHardwareAndPlatformErrors() {
        val noFeature = JSONObject(IrBridge.statusJson(FakeIrDevice(hasFeature = false)))
        assertEquals(true, noFeature.getBoolean("ok"))
        assertEquals(false, noFeature.getBoolean("available"))
        assertEquals(false, noFeature.getBoolean("hasFeature"))
        assertEquals(false, noFeature.getBoolean("hasService"))
        assertEquals(false, noFeature.getBoolean("hasEmitter"))
        assertEquals(0, noFeature.getJSONArray("carrierRanges").length())
        assertNotNull(noFeature.getString("reason"))

        val noService = JSONObject(IrBridge.statusJson(FakeIrDevice(hasService = false)))
        assertFalse(noService.getBoolean("available"))
        assertTrue(noService.getBoolean("hasFeature"))
        assertFalse(noService.getBoolean("hasService"))
        assertTrue(noService.getString("reason").contains("service"))

        val emitterThrows = JSONObject(
            IrBridge.statusJson(FakeIrDevice(emitter = { throw RuntimeException("binder down") })),
        )
        assertFalse(emitterThrows.getBoolean("available"))
        assertFalse(emitterThrows.getBoolean("hasEmitter"))
        assertTrue(emitterThrows.getString("reason").contains("emitter"))

        val nullRanges = JSONObject(IrBridge.statusJson(FakeIrDevice(ranges = { null })))
        assertFalse(nullRanges.getBoolean("available"))
        assertEquals(0, nullRanges.getJSONArray("carrierRanges").length())
        assertTrue(nullRanges.getString("reason").contains("range"))

        val throwingRanges = JSONObject(
            IrBridge.statusJson(FakeIrDevice(ranges = { throw NullPointerException("null freqs") })),
        )
        assertFalse(throwingRanges.getBoolean("available"))
        assertEquals(0, throwingRanges.getJSONArray("carrierRanges").length())

        val nullContext = JSONObject(IrBridge.irStatus(null))
        assertEquals(true, nullContext.getBoolean("ok"))
        assertEquals(false, nullContext.getBoolean("available"))
        assertNotNull(nullContext.getString("reason"))
    }

    @Test
    fun statusReportsAvailableRanges() {
        val ok = JSONObject(
            IrBridge.statusJson(
                FakeIrDevice(
                    ranges = {
                        listOf(
                            IrBridge.CarrierRange(30000, 40000),
                            IrBridge.CarrierRange(56000, 56000),
                        )
                    },
                ),
            ),
        )
        assertEquals(true, ok.getBoolean("ok"))
        assertEquals(true, ok.getBoolean("available"))
        assertEquals(true, ok.getBoolean("hasFeature"))
        assertEquals(true, ok.getBoolean("hasService"))
        assertEquals(true, ok.getBoolean("hasEmitter"))
        assertTrue(ok.isNull("reason"))
        val ranges = ok.getJSONArray("carrierRanges")
        assertEquals(2, ranges.length())
        assertEquals(30000, ranges.getJSONObject(0).getInt("min"))
        assertEquals(40000, ranges.getJSONObject(0).getInt("max"))
        assertEquals(56000, ranges.getJSONObject(1).getInt("min"))
        assertEquals(56000, ranges.getJSONObject(1).getInt("max"))
    }

    @Test
    fun transmitFailsStructurallyWithoutHardwareOrSupportedCarrier() {
        val noFeature = FakeIrDevice(hasFeature = false)
        val noFeatureResult = JSONObject(IrBridge.transmitJson(noFeature, lgOffPattern.toList(), 38_000))
        assertFalse(noFeatureResult.getBoolean("ok"))
        assertEquals("E_UNAVAILABLE", noFeatureResult.getString("code"))
        assertEquals(0, noFeature.transmitCalls)

        val wrongCarrier = FakeIrDevice(ranges = { listOf(IrBridge.CarrierRange(56000, 56000)) })
        val wrongCarrierResult = JSONObject(IrBridge.transmitJson(wrongCarrier, lgOffPattern.toList(), 38_000))
        assertFalse(wrongCarrierResult.getBoolean("ok"))
        assertEquals("E_RANGE", wrongCarrierResult.getString("code"))
        assertEquals(0, wrongCarrier.transmitCalls)

        val noRanges = FakeIrDevice(ranges = { emptyList() })
        val noRangesResult = JSONObject(IrBridge.transmitJson(noRanges, lgOffPattern.toList(), 38_000))
        assertFalse(noRangesResult.getBoolean("ok"))
        assertEquals("E_UNAVAILABLE", noRangesResult.getString("code"))
        assertEquals(0, noRanges.transmitCalls)

        val noContext = JSONObject(IrBridge.transmitJson(null, lgOffPattern.toList(), 38_000))
        assertFalse(noContext.getBoolean("ok"))
        assertEquals("E_UNAVAILABLE", noContext.getString("code"))
    }

    @Test
    fun transmitSuccessReportsOnlyCallReturnedEvidence() {
        val device = FakeIrDevice()
        val result = JSONObject(IrBridge.transmitJson(device, lgOffPattern.toList(), 38_000))
        assertTrue(result.getBoolean("ok"))
        assertEquals("call-returned", result.getString("completion"))
        val evidence = result.getJSONObject("evidence")
        assertEquals("transmit-operation", evidence.getString("scope"))
        assertEquals("unknown", evidence.getString("remoteEffect"))
        assertEquals(false, evidence.getBoolean("deviceStateConfirmed"))
        assertEquals(false, evidence.getBoolean("applianceResponseObserved"))
        assertEquals(1, device.transmitCalls)
        assertEquals(38_000, device.lastCarrier)
        assertEquals(lgOffPattern.toList(), device.lastPattern!!.toList())
    }

    @Test
    fun transmitMapsPlatformExceptionsToErrors() {
        val cases = listOf<Pair<() -> Unit, String>>(
            { throw UnsupportedOperationException("IR emitter not available") } to "E_UNSUPPORTED",
            { throw SecurityException("no TRANSMIT_IR") } to "E_SECURITY",
            { throw IllegalArgumentException("Non-positive IR slice") } to "E_ARGUMENT",
            { throw RuntimeException("binder transaction failed") } to "E_TRANSMIT",
        )
        for ((failure, expectedCode) in cases) {
            val device = FakeIrDevice(onTransmit = { _, _ -> failure() })
            val result = JSONObject(IrBridge.transmitJson(device, lgOffPattern.toList(), 38_000))
            assertFalse(result.getBoolean("ok"))
            assertEquals(expectedCode, result.getString("code"))
            assertEquals(1, device.transmitCalls)
        }
    }

    @Test
    fun transmitRejectsInvalidInputBeforeCallingDevice() {
        val device = FakeIrDevice()
        val even = JSONObject(IrBridge.transmitJson(device, listOf(550, 550), 38_000))
        assertFalse(even.getBoolean("ok"))
        assertEquals("E_ARGUMENT", even.getString("code"))

        val overLimit = JSONObject(IrBridge.transmitJson(device, listOf(2_000_001), 38_000))
        assertFalse(overLimit.getBoolean("ok"))

        val badCarrier = JSONObject(IrBridge.transmitJson(device, lgOffPattern.toList(), 0))
        assertFalse(badCarrier.getBoolean("ok"))
        assertEquals("E_ARGUMENT", badCarrier.getString("code"))

        assertEquals(0, device.transmitCalls)
    }

    @Test
    fun bridgeRuntimeAndNativeValidateJsonContractWithoutHardware() {
        BridgeRuntime.resetForTests()
        try {
            val badJson = JSONObject(BridgeRuntime.irTransmitJson("not-json"))
            assertEquals("E_JSON", badJson.getString("code"))

            val unknownField = JSONObject(
                BridgeRuntime.irTransmitJson("""{"segments":[550],"carrierHz":38000,"extra":1}"""),
            )
            assertEquals("E_ARGUMENT", unknownField.getString("code"))

            val missing = JSONObject(BridgeRuntime.irTransmitJson("""{"segments":[550]}"""))
            assertEquals("E_ARGUMENT", missing.getString("code"))

            val wrongSegments = JSONObject(BridgeRuntime.irTransmitJson("""{"segments":550,"carrierHz":38000}"""))
            assertEquals("E_ARGUMENT", wrongSegments.getString("code"))

            val wrongCarrier = JSONObject(BridgeRuntime.irTransmitJson("""{"segments":[550],"carrierHz":"38000"}"""))
            assertEquals("E_ARGUMENT", wrongCarrier.getString("code"))

            val fractional = JSONObject(
                BridgeRuntime.irTransmitJson("""{"segments":[550,550.5,550],"carrierHz":38000}"""),
            )
            assertEquals("E_ARGUMENT", fractional.getString("code"))

            val noContext = JSONObject(
                BridgeRuntime.irTransmitJson("""{"segments":[550],"carrierHz":38000}"""),
            )
            assertFalse(noContext.getBoolean("ok"))
            assertEquals("E_UNAVAILABLE", noContext.getString("code"))

            val native = RosebuttonNative()
            val status = JSONObject(native.irStatus())
            assertEquals(true, status.getBoolean("ok"))
            assertFalse(status.getBoolean("available"))
            assertNotNull(status.getString("reason"))
            assertEquals("E_ARGUMENT", JSONObject(native.irTransmit(null)).getString("code"))
        } finally {
            BridgeRuntime.resetForTests()
        }
    }

    @Test
    fun irRoutesHonorStrictOriginContentTypeAndDegradeHonestly() {
        BridgeRuntime.resetForTests()
        val server = BridgeHttpServer(BridgeRuntime, 0)
        server.start()
        val port = server.boundPort
        try {
            val status = request(port, "GET", "/ir/status")
            assertEquals(200, status.status)
            assertEquals("application/json; charset=utf-8", status.headers["content-type"])
            assertEquals("Origin", status.headers["vary"])
            assertEquals(null, status.headers["access-control-allow-origin"])
            assertEquals("GET, POST, OPTIONS", status.headers["access-control-allow-methods"])
            val statusJson = JSONObject(status.body)
            assertEquals(true, statusJson.getBoolean("ok"))
            assertEquals(false, statusJson.getBoolean("available"))
            assertEquals(false, statusJson.getBoolean("hasFeature"))
            assertEquals(false, statusJson.getBoolean("hasService"))
            assertEquals(false, statusJson.getBoolean("hasEmitter"))
            assertEquals(0, statusJson.getJSONArray("carrierRanges").length())
            assertNotNull(statusJson.getString("reason"))

            val statusAppOrigin = request(
                port,
                "GET",
                "/ir/status",
                headers = mapOf("Origin" to "https://appassets.androidplatform.net"),
            )
            assertEquals(200, statusAppOrigin.status)
            assertEquals("https://appassets.androidplatform.net", statusAppOrigin.headers["access-control-allow-origin"])
            assertEquals("Origin", statusAppOrigin.headers["vary"])

            val statusBadOrigin = request(
                port,
                "GET",
                "/ir/status",
                headers = mapOf("Origin" to "https://evil.example"),
            )
            assertEquals(403, statusBadOrigin.status)
            assertEquals(null, statusBadOrigin.headers["access-control-allow-origin"])

            val preflight = request(
                port,
                "OPTIONS",
                "/ir/transmit",
                headers = mapOf(
                    "Origin" to "http://127.0.0.1:5178",
                    "Access-Control-Request-Method" to "POST",
                ),
            )
            assertEquals(204, preflight.status)
            assertEquals("http://127.0.0.1:5178", preflight.headers["access-control-allow-origin"])
            assertEquals("GET, POST, OPTIONS", preflight.headers["access-control-allow-methods"])
            assertTrue(preflight.headers["access-control-allow-headers"]!!.contains("Content-Type"))

            val postStatus = request(port, "POST", "/ir/status", "{}", "application/json")
            assertEquals(405, postStatus.status)
            assertEquals("E_METHOD", JSONObject(postStatus.body).getString("code"))

            val getTransmit = request(port, "GET", "/ir/transmit")
            assertEquals(405, getTransmit.status)
            assertEquals("E_METHOD", JSONObject(getTransmit.body).getString("code"))

            val badType = request(port, "POST", "/ir/transmit", """{"segments":[550],"carrierHz":38000}""", "text/plain")
            assertEquals(415, badType.status)
            assertEquals("E_CONTENT_TYPE", JSONObject(badType.body).getString("code"))

            val badJson = request(port, "POST", "/ir/transmit", "not-json", "application/json")
            assertEquals(400, badJson.status)
            assertEquals("E_JSON", JSONObject(badJson.body).getString("code"))

            val unknownField = request(
                port,
                "POST",
                "/ir/transmit",
                """{"segments":[550],"carrierHz":38000,"extra":1}""",
                "application/json; charset=utf-8",
            )
            assertEquals(200, unknownField.status)
            assertEquals("E_ARGUMENT", JSONObject(unknownField.body).getString("code"))

            val noHardware = request(
                port,
                "POST",
                "/ir/transmit",
                """{"segments":[550],"carrierHz":38000}""",
                "application/json; charset=utf-8",
            )
            assertEquals(200, noHardware.status)
            val noHardwareJson = JSONObject(noHardware.body)
            assertFalse(noHardwareJson.getBoolean("ok"))
            assertEquals("E_UNAVAILABLE", noHardwareJson.getString("code"))

            val forbiddenPost = request(
                port,
                "POST",
                "/ir/transmit",
                """{"segments":[550],"carrierHz":38000}""",
                "application/json",
                mapOf("Origin" to "https://evil.example"),
            )
            assertEquals(403, forbiddenPost.status)
            assertEquals(null, forbiddenPost.headers["access-control-allow-origin"])
        } finally {
            server.stop()
            BridgeRuntime.resetForTests()
        }
    }

    private data class HttpResult(val status: Int, val headers: Map<String, String>, val body: String)

    private fun request(
        port: Int,
        method: String,
        path: String,
        body: String? = null,
        contentType: String = "application/json",
        headers: Map<String, String> = emptyMap(),
    ): HttpResult {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 3000
            val out: OutputStream = socket.getOutputStream()
            val payload = body?.toByteArray(Charsets.UTF_8) ?: ByteArray(0)
            val head = buildString {
                append("$method $path HTTP/1.1\r\n")
                append("Host: 127.0.0.1:$port\r\n")
                for ((name, value) in headers) append("$name: $value\r\n")
                if (body != null) {
                    append("Content-Type: $contentType\r\n")
                    append("Content-Length: ${payload.size}\r\n")
                } else if (method == "POST" || method == "OPTIONS") {
                    append("Content-Length: 0\r\n")
                }
                append("\r\n")
            }
            out.write(head.toByteArray(Charsets.US_ASCII))
            if (payload.isNotEmpty()) out.write(payload)
            out.flush()
            val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
            val statusLine = reader.readLine() ?: error("no response")
            val status = statusLine.split(" ")[1].toInt()
            var contentLength = 0
            val responseHeaders = LinkedHashMap<String, String>()
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val name = line.substring(0, colon).trim().lowercase()
                    val value = line.substring(colon + 1).trim()
                    responseHeaders[name] = value
                    if (name == "content-length") contentLength = value.toIntOrNull() ?: 0
                }
            }
            val chars = CharArray(contentLength)
            var read = 0
            while (read < contentLength) {
                val n = reader.read(chars, read, contentLength - read)
                if (n < 0) break
                read += n
            }
            return HttpResult(status, responseHeaders, String(chars, 0, read))
        }
    }
}
