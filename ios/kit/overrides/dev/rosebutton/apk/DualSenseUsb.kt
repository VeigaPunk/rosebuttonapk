package dev.rosebutton.apk

import android.content.Context
import dev.rosebutton.apk.bridge.InputDecoder
import opd.jvm.System
import opd.jvm.Volatile

/**
 * A DualSense by Bluetooth or cable. iOS keeps the reports to itself and hands out values, so the app
 * passes those on and [PadReports] turns them back into reports.
 */
class DualSenseUsb(@Suppress("UNUSED_PARAMETER") context: Context, private val runtime: BridgeRuntime) {
    @Volatile
    private var here = false
    private var reports = PadReports()

    fun start() {
        current = this
        runtime.updateUsbStatus(false, "no DualSense connected; pair one in the iPhone's Bluetooth settings")
    }

    fun connected(name: String, edge: Boolean) {
        reports = PadReports()
        runtime.onUsbDisconnected()
        here = true
        runtime.updateUsbStatus(true, "connected", InputDecoder.SONY_VENDOR_ID, if (edge) InputDecoder.PID_DUALSENSE_EDGE else InputDecoder.PID_DUALSENSE, name)
    }

    fun gone() {
        here = false
        runtime.onUsbDisconnected()
        runtime.updateUsbStatus(false, "DualSense disconnected")
    }

    fun moved(input: PadInput) {
        if (here) runtime.ingestFrame(reports.report(input, System.nanoTime()))
    }

    fun sendOutput(frame: ByteArray): Boolean = here && phone.send(PadOrders.of(frame))

    companion object {
        /** The one that [BridgeRuntime] made. */
        @Volatile
        internal var current: DualSenseUsb? = null
    }
}
