package dev.rosebutton.apk

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.util.Log
import java.util.UUID

/** Optional UsbManager path for a real DualSense/DualSense Edge attached over USB OTG; degrades cleanly. */
class DualSenseUsb(private val context: Context, private val runtime: BridgeRuntime) {
    private val usbManager: UsbManager? = context.getSystemService(Context.USB_SERVICE) as? UsbManager
    @Volatile private var connection: UsbDeviceConnection? = null
    @Volatile private var device: UsbDevice? = null
    @Volatile private var iface: UsbInterface? = null
    private var inEndpoint: UsbEndpoint? = null
    @Volatile private var outEndpoint: UsbEndpoint? = null
    private var readThread: Thread? = null
    @Volatile private var running = false
    private var receiver: BroadcastReceiver? = null
    // Unguessable: before Android 13 the receiver below cannot be closed to other apps, and only the
    // system may send the two USB_DEVICE_* actions.
    private val permissionAction = "$ACTION_PERMISSION.${UUID.randomUUID()}"

    fun start() {
        if (usbManager == null) {
            runtime.updateUsbStatus(false, "usb host unavailable (UsbManager is null)")
            return
        }
        val filter = IntentFilter().apply {
            addAction(ACTION_USB_DEVICE_ATTACHED)
            addAction(ACTION_USB_DEVICE_DETACHED)
            addAction(permissionAction)
        }
        val r = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context, intent: Intent) {
                when (intent.action) {
                    ACTION_USB_DEVICE_ATTACHED -> refresh()
                    ACTION_USB_DEVICE_DETACHED -> {
                        val detached = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
                        } else {
                            @Suppress("DEPRECATION")
                            intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
                        }
                        if (detached == null || detached.deviceName == device?.deviceName) {
                            disconnect("DualSense USB detached")
                        }
                    }
                    permissionAction -> {
                        val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                        if (granted) refresh() else runtime.updateUsbStatus(false, "USB permission denied")
                    }
                }
            }
        }
        receiver = r
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.registerReceiver(r, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                registerLegacyReceiver(r, filter)
            }
        } catch (t: Throwable) {
            Log.w("Rosebutton", "USB receiver registration failed: ${t.message}")
        }
        try {
            refresh()
        } catch (t: Throwable) {
            runtime.updateUsbStatus(false, "USB init failed: ${t.message ?: t.javaClass.simpleName}")
        }
    }

    /** The exported flag does not exist before Android 13; [permissionAction] keeps other apps out. */
    @SuppressLint("UnspecifiedRegisterReceiverFlag")
    private fun registerLegacyReceiver(receiver: BroadcastReceiver, filter: IntentFilter) {
        context.registerReceiver(receiver, filter)
    }

    private fun findDualSense(): UsbDevice? {
        val manager = usbManager ?: return null
        return manager.deviceList.values.firstOrNull {
            it.vendorId == InputConstants.SONY_VENDOR_ID &&
                (it.productId == InputConstants.PID_DUALSENSE || it.productId == InputConstants.PID_DUALSENSE_EDGE)
        }
    }

    private fun refresh() {
        val manager = usbManager ?: return
        val dev = findDualSense()
        if (dev == null) {
            runtime.updateUsbStatus(false, "no DualSense USB device (usb.host may be absent on this ROM)")
            return
        }
        if (connection != null && running && device?.deviceName == dev.deviceName) return
        if (!manager.hasPermission(dev)) {
            runtime.updateUsbStatus(
                false,
                "waiting for USB permission for ${dev.deviceName}",
                dev.vendorId, dev.productId, dev.deviceName,
            )
            try {
                val intent = Intent(permissionAction).setPackage(context.packageName)
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                val pending = PendingIntent.getBroadcast(context, 0, intent, flags)
                manager.requestPermission(dev, pending)
            } catch (t: Throwable) {
                runtime.updateUsbStatus(false, "USB permission request failed: ${t.message}", dev.vendorId, dev.productId, dev.deviceName)
            }
            return
        }
        connect(dev)
    }

    private fun connect(dev: UsbDevice) {
        disconnectInternal()
        runtime.onUsbDisconnected()
        val manager = usbManager ?: return
        val conn = manager.openDevice(dev) ?: run {
            runtime.updateUsbStatus(false, "openDevice failed", dev.vendorId, dev.productId, dev.deviceName)
            return
        }
        var chosen: UsbInterface? = null
        for (i in 0 until dev.interfaceCount) {
            val itf = dev.getInterface(i)
            if (itf.interfaceClass == UsbConstants.USB_CLASS_HID) {
                chosen = itf
                break
            }
        }
        if (chosen == null && dev.interfaceCount > 0) chosen = dev.getInterface(0)
        if (chosen == null) {
            conn.close()
            runtime.updateUsbStatus(false, "no USB interface on DualSense", dev.vendorId, dev.productId, dev.deviceName)
            return
        }
        if (!conn.claimInterface(chosen, true)) {
            conn.close()
            runtime.updateUsbStatus(false, "claimInterface failed (kernel driver busy?)", dev.vendorId, dev.productId, dev.deviceName)
            return
        }
        var inEp: UsbEndpoint? = null
        var outEp: UsbEndpoint? = null
        for (i in 0 until chosen.endpointCount) {
            val ep = chosen.getEndpoint(i)
            val transferType = ep.type
            if (transferType != UsbConstants.USB_ENDPOINT_XFER_INT && transferType != UsbConstants.USB_ENDPOINT_XFER_BULK) continue
            if (ep.direction == UsbConstants.USB_DIR_IN && inEp == null) inEp = ep
            if (ep.direction == UsbConstants.USB_DIR_OUT && outEp == null) outEp = ep
        }
        connection = conn
        device = dev
        iface = chosen
        inEndpoint = inEp
        outEndpoint = outEp

        // Feature report 0x05 (IMU calibration): class GET_REPORT, HID wValue = (type 3 << 8) | report id 5.
        try {
            val buf = ByteArray(41)
            val n = conn.controlTransfer(0xA1, 0x01, (0x03 shl 8) or 0x05, chosen.id, buf, 41, 500)
            if (n >= 40) {
                val bytes = if (n >= 41) buf.copyOf(41) else buf.copyOf(n)
                // USB feature report 0x05 has no CRC: bytes 37..40 (with report id) or 36..39
                // (40-byte payload) are unknown/padding. Zero them so InputDecoder does not
                // misread USB padding as a Bluetooth feature CRC (kernel validates BT only).
                val tailStart = if (bytes.size == 41) 37 else 36
                if (bytes.size == 41 || bytes.size == 40) {
                    for (i in tailStart until tailStart + 4) bytes[i] = 0
                }
                val ok = runtime.applyCalibrationBytes(bytes)
                if (!ok) runtime.noteCalibrationFailure("feature report 0x05 invalid")
            } else {
                runtime.noteCalibrationFailure("feature report 0x05 unavailable")
            }
        } catch (_: Throwable) {
            runtime.noteCalibrationFailure("feature report 0x05 read failed")
            Log.w("Rosebutton", "USB GET_REPORT 0x05 failed")
        }

        running = true
        runtime.updateUsbStatus(true, "connected", dev.vendorId, dev.productId, dev.deviceName)
        if (inEp != null) {
            readThread = Thread({ readLoop(conn, inEp) }, "rosebutton-usb-read").apply {
                isDaemon = true
                start()
            }
        } else {
            runtime.updateUsbStatus(true, "connected (no interrupt IN endpoint)", dev.vendorId, dev.productId, dev.deviceName)
        }
    }

    private fun readLoop(conn: UsbDeviceConnection, ep: UsbEndpoint) {
        val size = Math.max(ep.maxPacketSize, 64)
        val buf = ByteArray(size)
        val backoff = ReadBackoff()
        while (running && conn === connection) {
            val startedNs = System.nanoTime()
            val n = try {
                conn.bulkTransfer(ep, buf, buf.size, 250)
            } catch (t: Throwable) {
                -1
            }
            if (n > 0) {
                backoff.succeeded()
                try {
                    runtime.ingestFrame(buf.copyOf(n))
                } catch (t: Throwable) {
                    Log.w("Rosebutton", "USB frame processing failed: ${t.message}")
                }
            } else if (n < 0) {
                val current = device ?: break
                val stillAttached = usbManager?.deviceList?.get(current.deviceName) != null
                if (!stillAttached) break
                val pauseMs = backoff.failed((System.nanoTime() - startedNs) / 1_000_000L)
                if (pauseMs > 0) {
                    try {
                        Thread.sleep(pauseMs)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }
        if (running && conn === connection) {
            // Lets a later refresh reconnect even when the device kept its name.
            running = false
            runtime.onUsbDisconnected()
            runtime.updateUsbStatus(false, "DualSense USB read loop stopped")
        }
    }

    /** Send a 48-byte USB output frame (report id 0x02) via interrupt OUT, falling back to SET_REPORT. */
    fun sendOutput(frameUsb: ByteArray): Boolean {
        val conn = connection ?: return false
        val outEp = outEndpoint
        try {
            if (outEp != null) {
                val n = conn.bulkTransfer(outEp, frameUsb, frameUsb.size, 250)
                if (n == frameUsb.size) return true
            }
            val itf = iface ?: return false
            val n = conn.controlTransfer(0x21, 0x09, (0x02 shl 8) or 0x02, itf.id, frameUsb, frameUsb.size, 500)
            return n == frameUsb.size
        } catch (t: Throwable) {
            Log.w("Rosebutton", "USB output write failed: ${t.message}")
            return false
        }
    }

    private fun disconnectInternal() {
        running = false
        try {
            readThread?.interrupt()
            readThread?.join(300)
        } catch (_: InterruptedException) {
        }
        readThread = null
        try {
            iface?.let { connection?.releaseInterface(it) }
        } catch (_: Throwable) {
        }
        try {
            connection?.close()
        } catch (_: Throwable) {
        }
        connection = null
        device = null
        iface = null
        inEndpoint = null
        outEndpoint = null
    }

    private fun disconnect(reason: String) {
        disconnectInternal()
        runtime.onUsbDisconnected()
        runtime.updateUsbStatus(false, reason)
    }

    companion object {
        const val ACTION_PERMISSION = "dev.rosebutton.apk.USB_PERMISSION"
        private const val ACTION_USB_DEVICE_ATTACHED = UsbManager.ACTION_USB_DEVICE_ATTACHED
        private const val ACTION_USB_DEVICE_DETACHED = UsbManager.ACTION_USB_DEVICE_DETACHED
    }

    private object InputConstants {
        const val SONY_VENDOR_ID = 0x054C
        const val PID_DUALSENSE = 0x0CE6
        const val PID_DUALSENSE_EDGE = 0x0DF2
    }
}
