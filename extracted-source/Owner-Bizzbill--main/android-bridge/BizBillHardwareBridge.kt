package com.bizbillpro.hardware

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.pdf.PdfRenderer
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.print.pdf.PrintedPdfDocument
import android.app.PendingIntent
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat
import com.hoho.android.usbserial.driver.UsbSerialPort
import com.hoho.android.usbserial.driver.UsbSerialProber
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStreamReader
import java.io.OutputStream
import java.util.UUID
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.atomic.AtomicBoolean

/**
 * BizBill Pro — Production Android Native Hardware Bridge (Kotlin)
 *
 * Exposes `window.BizBillAndroidHardware` inside an Android WebView to communicate directly with:
 *  1. Bluetooth Classic (SPP / RFCOMM UUID 00001101-0000-1000-8000-00805F9B34FB) thermal printers
 *     (58mm / 80mm generic ESC/POS printers like RPP02N, MPT-II, Everycom, Shreyans, TVS, Rugtek)
 *  2. USB-Serial / RS232-to-USB printers & electronic weighing scales via `usb-serial-for-android`
 *     (CH340, CP210x, FTDI, PL2303, CDC-ACM chips over Android USB-OTG)
 *
 * Matches the TypeScript contract in `src/engines/hardwarePermissions.ts`.
 */
class BizBillHardwareBridge(
    private val context: Context,
    private val webView: WebView
) {
    companion object {
        val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        const val ACTION_USB_PERMISSION = "com.bizbillpro.hardware.USB_PERMISSION"
        private const val BRIDGE_VERSION = "1.0.0-kotlin"
        private const val WRITE_CHUNK_BYTES = 512
        private const val WRITE_TIMEOUT_MS = 3000
    }

    // Active Thermal Printer handles
    @Volatile private var printerBtSocket: BluetoothSocket? = null
    @Volatile private var printerBtOut: OutputStream? = null
    @Volatile private var printerUsbPort: UsbSerialPort? = null
    @Volatile private var printerUsbConnection: android.hardware.usb.UsbDeviceConnection? = null
    @Volatile private var printerUsbInterface: android.hardware.usb.UsbInterface? = null
    @Volatile private var printerUsbEndpoint: android.hardware.usb.UsbEndpoint? = null
    @Volatile private var printerNetworkSocket: Socket? = null
    @Volatile private var printerNetworkOut: OutputStream? = null
    @Volatile private var connectedPrinterName: String = ""
    @Volatile private var connectedPrinterTransport: String = ""

    // Active Weighing Scale handles
    @Volatile private var scaleBtSocket: BluetoothSocket? = null
    @Volatile private var scaleUsbPort: UsbSerialPort? = null
    private val scaleReadingActive = AtomicBoolean(false)
    @Volatile private var scaleReaderThread: Thread? = null

    private val printerLock = Any()
    private val scaleLock = Any()

    private fun hasBluetoothConnectPermission(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.BLUETOOTH_CONNECT
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun getBluetoothAdapter(): BluetoothAdapter? {
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        return manager?.adapter
    }

    private fun getUsbManager(): UsbManager? {
        return context.getSystemService(Context.USB_SERVICE) as? UsbManager
    }

    private fun notifyWebView(jsCall: String) {
        webView.post {
            webView.evaluateJavascript(jsCall, null)
        }
    }

    @JavascriptInterface
    fun getVersion(): String = BRIDGE_VERSION

    /**
     * Returns JSON array of paired Bluetooth Classic (SPP) devices.
     */
    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun listBluetoothPrinters(): String {
        val arr = JSONArray()
        if (!hasBluetoothConnectPermission()) return arr.toString()
        val adapter = getBluetoothAdapter() ?: return arr.toString()
        if (!adapter.isEnabled) return arr.toString()

        val bonded: Set<BluetoothDevice> = adapter.bondedDevices ?: emptySet()
        for (device in bonded) {
            val obj = JSONObject().apply {
                put("id", device.address)
                put("name", device.name ?: "Bluetooth Device (${device.address})")
                put("address", device.address)
                put("transport", "bluetooth_spp")
                put("paired", true)
            }
            arr.put(obj)
        }
        return arr.toString()
    }

    /**
     * Returns JSON array of attached USB-Serial / RS232-to-USB devices (CH340, CP210x, FTDI, PL2303, CDC-ACM).
     */
    @JavascriptInterface
    fun listUsbSerialDevices(): String {
        val arr = JSONArray()
        val usbManager = getUsbManager() ?: return arr.toString()
        val drivers = UsbSerialProber.getDefaultProber().findAllDrivers(usbManager)
        for (driver in drivers) {
            val dev = driver.device
            val displayName = listOfNotNull(dev.manufacturerName, dev.productName)
                .joinToString(" ")
                .ifBlank { "USB Serial (${dev.vendorId}:${dev.productId})" }
            val obj = JSONObject().apply {
                put("id", dev.deviceId.toString())
                put("name", displayName)
                put("address", dev.deviceId.toString())
                put("transport", "usb_serial")
                put("vendorId", dev.vendorId)
                put("productId", dev.productId)
                put("paired", usbManager.hasPermission(dev))
            }
            arr.put(obj)
        }
        return arr.toString()
    }

    /**
     * Lists standard USB Printer Class devices with a Bulk OUT endpoint.
     */
    @JavascriptInterface
    fun listUsbPrinterDevices(): String {
        val arr = JSONArray()
        val usbManager = getUsbManager() ?: return arr.toString()
        val serialDeviceIds = UsbSerialProber.getDefaultProber().findAllDrivers(usbManager)
            .map { it.device.deviceId }.toSet()
        for (device in usbManager.deviceList.values) {
            // Serial chipsets stay on the dedicated serial path. For direct USB,
            // try both the standard Printer Class and vendor-specific bulk OUT
            // interfaces used by some POS printer firmware.
            if (device.deviceId in serialDeviceIds) continue
            val iface = (0 until device.interfaceCount).map { device.getInterface(it) }
                .firstOrNull { candidate ->
                    (candidate.interfaceClass == android.hardware.usb.UsbConstants.USB_CLASS_PRINTER ||
                     candidate.interfaceClass == android.hardware.usb.UsbConstants.USB_CLASS_VENDOR_SPEC) &&
                    (0 until candidate.endpointCount).any { index ->
                        val ep = candidate.getEndpoint(index)
                        ep.direction == android.hardware.usb.UsbConstants.USB_DIR_OUT &&
                        ep.type == android.hardware.usb.UsbConstants.USB_ENDPOINT_XFER_BULK
                    }
                } ?: continue
            val label = listOfNotNull(device.manufacturerName, device.productName).joinToString(" ")
                .ifBlank { "USB Printer (${device.vendorId}:${device.productId})" }
            arr.put(JSONObject().apply {
                put("id", device.deviceId.toString())
                put("name", label)
                put("address", device.deviceId.toString())
                put("transport", "usb_printer")
                put("vendorId", device.vendorId)
                put("productId", device.productId)
                put("interfaceId", iface.id)
                put("paired", usbManager.hasPermission(device))
            })
        }
        return arr.toString()
    }

    /**
     * Connects to Bluetooth Classic SPP, direct USB Printer Class, or USB-Serial receipt printers.
     */
    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun connectPrinter(transport: String, addressOrDeviceId: String, baudRate: Int): String {
        synchronized(printerLock) {
            disconnectPrinterInternal(notifyJs = false)

            return try {
                when (transport) {
                    "bluetooth_spp" -> connectBluetoothPrinterLocked(addressOrDeviceId)
                    "usb_serial" -> connectUsbSerialPrinterLocked(addressOrDeviceId, baudRate)
                    "usb_printer" -> connectUsbPrinterClassLocked(addressOrDeviceId)
                    else -> JSONObject().put("ok", false).put("error", "Unsupported transport: $transport").toString()
                }
            } catch (e: Exception) {
                disconnectPrinterInternal(notifyJs = false)
                JSONObject()
                    .put("ok", false)
                    .put("error", e.message ?: "Failed to connect to printer")
                    .toString()
            }
        }
    }

    /** Connect directly from the BizBill APK to an ESC/POS printer on the shop LAN. */
    @JavascriptInterface
    fun connectNetworkPrinter(host: String, port: Int): String {
        synchronized(printerLock) {
            disconnectPrinterInternal(notifyJs = false)
            return try {
                val safeHost = host.trim()
                val safePort = port.coerceIn(1, 65535)
                require(safeHost.isNotBlank() && !safeHost.contains("/") && !safeHost.contains("@")) {
                    "Enter a valid printer IP address or local hostname."
                }
                val socket = Socket()
                socket.tcpNoDelay = true
                socket.keepAlive = true
                socket.connect(InetSocketAddress(safeHost, safePort), 5000)
                printerNetworkSocket = socket
                printerNetworkOut = socket.getOutputStream()
                connectedPrinterTransport = "wifi_tcp"
                connectedPrinterName = "Wi-Fi/LAN Printer ($safeHost:$safePort)"
                JSONObject().put("ok", true).put("name", connectedPrinterName)
                    .put("address", "$safeHost:$safePort").toString()
            } catch (e: Exception) {
                disconnectPrinterInternal(notifyJs = false)
                JSONObject().put("ok", false)
                    .put("error", e.message ?: "Could not connect to network printer.").toString()
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun connectBluetoothPrinterLocked(macAddress: String): String {
        if (!hasBluetoothConnectPermission()) {
            return JSONObject()
                .put("ok", false)
                .put("error", "Android BLUETOOTH_CONNECT permission not granted.")
                .toString()
        }
        val adapter = getBluetoothAdapter()
            ?: return JSONObject().put("ok", false).put("error", "Bluetooth hardware not available.").toString()
        if (!adapter.isEnabled) {
            return JSONObject().put("ok", false).put("error", "Bluetooth is turned off on this Android phone.").toString()
        }

        val device = adapter.getRemoteDevice(macAddress)
        adapter.cancelDiscovery()

        val socket = device.createRfcommSocketToServiceRecord(SPP_UUID)
        socket.connect() // Blocking real RFCOMM SPP handshake

        printerBtSocket = socket
        printerBtOut = socket.outputStream
        connectedPrinterName = device.name ?: "Bluetooth Printer ($macAddress)"
        connectedPrinterTransport = "bluetooth_spp"

        return JSONObject()
            .put("ok", true)
            .put("name", connectedPrinterName)
            .put("address", macAddress)
            .toString()
    }

    private fun connectUsbSerialPrinterLocked(deviceIdStr: String, baudRate: Int): String {
        val usbManager = getUsbManager()
            ?: return JSONObject().put("ok", false).put("error", "USB host service unavailable.").toString()
        val drivers = UsbSerialProber.getDefaultProber().findAllDrivers(usbManager)
        val driver = drivers.firstOrNull {
            deviceIdStr.isBlank() || it.device.deviceId.toString() == deviceIdStr
        } ?: return JSONObject()
            .put("ok", false)
            .put("error", "No compatible USB-Serial thermal printer found. Check OTG cable.")
            .toString()

        if (!usbManager.hasPermission(driver.device)) {
            requestUsbPermission(usbManager, driver.device.deviceId)
            return JSONObject()
                .put("ok", false)
                .put("error", "USB permission dialog shown on Android. Tap Allow and click Connect again.")
                .toString()
        }

        val conn = usbManager.openDevice(driver.device)
            ?: return JSONObject().put("ok", false).put("error", "Could not open USB device connection.").toString()

        val port = driver.ports.firstOrNull()
            ?: return JSONObject().put("ok", false).put("error", "USB-Serial device has no serial ports.").toString()

        port.open(conn)
        port.setParameters(
            if (baudRate > 0) baudRate else 9600,
            8,
            UsbSerialPort.STOPBITS_1,
            UsbSerialPort.PARITY_NONE
        )

        printerUsbPort = port
        connectedPrinterName = listOfNotNull(driver.device.manufacturerName, driver.device.productName)
            .joinToString(" ")
            .ifBlank { "USB Serial Printer" }
        connectedPrinterTransport = "usb_serial"

        return JSONObject()
            .put("ok", true)
            .put("name", connectedPrinterName)
            .put("address", driver.device.deviceId.toString())
            .toString()
    }

    private fun connectUsbPrinterClassLocked(deviceIdStr: String): String {
        val usbManager = getUsbManager()
            ?: return JSONObject().put("ok", false).put("error", "USB host service unavailable.").toString()
        val device = usbManager.deviceList.values.firstOrNull {
            deviceIdStr.isBlank() || it.deviceId.toString() == deviceIdStr
        } ?: return JSONObject().put("ok", false).put("error", "Direct USB printer not found. Check OTG and printer power.").toString()

        val iface = (0 until device.interfaceCount).map { device.getInterface(it) }
            .firstOrNull { candidate ->
                (candidate.interfaceClass == android.hardware.usb.UsbConstants.USB_CLASS_PRINTER ||
                 candidate.interfaceClass == android.hardware.usb.UsbConstants.USB_CLASS_VENDOR_SPEC) &&
                (0 until candidate.endpointCount).any { index ->
                    val ep = candidate.getEndpoint(index)
                    ep.direction == android.hardware.usb.UsbConstants.USB_DIR_OUT &&
                    ep.type == android.hardware.usb.UsbConstants.USB_ENDPOINT_XFER_BULK
                }
            } ?: return JSONObject().put("ok", false).put("error", "Device has no supported Printer-Class or vendor-specific Bulk OUT interface.").toString()
        val endpoint = (0 until iface.endpointCount).map { iface.getEndpoint(it) }.firstOrNull {
            it.direction == android.hardware.usb.UsbConstants.USB_DIR_OUT &&
            it.type == android.hardware.usb.UsbConstants.USB_ENDPOINT_XFER_BULK
        } ?: return JSONObject().put("ok", false).put("error", "USB printer Bulk OUT endpoint unavailable.").toString()

        if (!usbManager.hasPermission(device)) {
            requestUsbPermission(usbManager, device.deviceId)
            return JSONObject().put("ok", false).put("error", "USB permission requested. Tap Allow, then connect again.").toString()
        }
        val connection = usbManager.openDevice(device)
            ?: return JSONObject().put("ok", false).put("error", "Android could not open the USB printer.").toString()
        if (!connection.claimInterface(iface, true)) {
            connection.close()
            return JSONObject().put("ok", false).put("error", "Could not claim the USB printer interface.").toString()
        }

        printerUsbConnection = connection
        printerUsbInterface = iface
        printerUsbEndpoint = endpoint
        connectedPrinterName = listOfNotNull(device.manufacturerName, device.productName).joinToString(" ")
            .ifBlank { "USB Printer (${device.vendorId}:${device.productId})" }
        connectedPrinterTransport = "usb_printer"
        return JSONObject().put("ok", true).put("name", connectedPrinterName)
            .put("address", device.deviceId.toString()).toString()
    }

    private fun requestUsbPermission(usbManager: UsbManager, deviceId: Int) {
        val device = usbManager.deviceList.values.firstOrNull { it.deviceId == deviceId } ?: return
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_MUTABLE
        } else {
            0
        }
        val permissionIntent = Intent(ACTION_USB_PERMISSION).setPackage(context.packageName)
        val pi = PendingIntent.getBroadcast(context, deviceId, permissionIntent, flags)
        usbManager.requestPermission(device, pi)
    }

    @JavascriptInterface
    fun isPrinterConnected(): Boolean {
        return synchronized(printerLock) {
            when (connectedPrinterTransport) {
                "bluetooth_spp" -> printerBtSocket?.isConnected == true && printerBtOut != null
                "usb_serial" -> printerUsbPort?.isOpen == true
                "usb_printer" -> printerUsbConnection != null && printerUsbEndpoint != null
                "wifi_tcp" -> printerNetworkSocket?.isConnected == true && printerNetworkSocket?.isClosed == false && printerNetworkOut != null
                else -> false
            }
        }
    }

    @JavascriptInterface
    fun getConnectedPrinterName(): String = connectedPrinterName

    @JavascriptInterface
    fun disconnectPrinter(): String {
        synchronized(printerLock) {
            disconnectPrinterInternal(notifyJs = false)
        }
        return JSONObject().put("ok", true).toString()
    }

    private fun disconnectPrinterInternal(notifyJs: Boolean, reason: String? = null) {
        try { printerBtOut?.close() } catch (_: Exception) {}
        try { printerBtSocket?.close() } catch (_: Exception) {}
        try { printerUsbPort?.close() } catch (_: Exception) {}
        try { printerUsbInterface?.let { iface -> printerUsbConnection?.releaseInterface(iface) } } catch (_: Exception) {}
        try { printerUsbConnection?.close() } catch (_: Exception) {}
        try { printerNetworkOut?.close() } catch (_: Exception) {}
        try { printerNetworkSocket?.close() } catch (_: Exception) {}
        printerNetworkOut = null
        printerNetworkSocket = null
        printerUsbConnection = null
        printerUsbInterface = null
        printerUsbEndpoint = null
        printerBtOut = null
        printerBtSocket = null
        printerUsbPort = null
        connectedPrinterName = ""
        connectedPrinterTransport = ""

        if (notifyJs) {
            val escaped = JSONObject.quote(reason ?: "Android hardware printer disconnected.")
            notifyWebView("window.__bizbillNativePrinterDisconnected && window.__bizbillNativePrinterDisconnected($escaped);")
        }
    }

    /**
     * Writes raw Base64-encoded ESC/POS bytes to the connected physical thermal printer
     * in buffer-safe chunks with flush verification.
     */
    @JavascriptInterface
    fun printRawBase64(base64EscPos: String): String {
        val bytes = try {
            Base64.decode(base64EscPos, Base64.DEFAULT)
        } catch (e: Exception) {
            return JSONObject().put("ok", false).put("error", "Invalid ESC/POS Base64 payload.").toString()
        }

        synchronized(printerLock) {
            if (!isPrinterConnected()) {
                return JSONObject().put("ok", false).put("error", "Printer is not connected.").toString()
            }

            return try {
                when (connectedPrinterTransport) {
                    "bluetooth_spp" -> {
                        val out = printerBtOut ?: throw IOException("Bluetooth output stream closed.")
                        var offset = 0
                        while (offset < bytes.size) {
                            val len = minOf(WRITE_CHUNK_BYTES, bytes.size - offset)
                            out.write(bytes, offset, len)
                            out.flush()
                            offset += len
                            if (offset < bytes.size) Thread.sleep(15)
                        }
                    }
                    "usb_serial" -> {
                        val port = printerUsbPort ?: throw IOException("USB-Serial port closed.")
                        var offset = 0
                        while (offset < bytes.size) {
                            val len = minOf(WRITE_CHUNK_BYTES, bytes.size - offset)
                            val chunk = bytes.copyOfRange(offset, offset + len)
                            port.write(chunk, WRITE_TIMEOUT_MS)
                            offset += len
                        }
                    }
                    "wifi_tcp" -> {
                        val out = printerNetworkOut ?: throw IOException("Network printer socket closed.")
                        var offset = 0
                        while (offset < bytes.size) {
                            val len = minOf(WRITE_CHUNK_BYTES, bytes.size - offset)
                            out.write(bytes, offset, len)
                            out.flush()
                            offset += len
                        }
                    }
                    "usb_printer" -> {
                        val connection = printerUsbConnection ?: throw IOException("USB printer connection closed.")
                        val endpoint = printerUsbEndpoint ?: throw IOException("USB printer output endpoint unavailable.")
                        var offset = 0
                        while (offset < bytes.size) {
                            val len = minOf(WRITE_CHUNK_BYTES, bytes.size - offset)
                            val sent = connection.bulkTransfer(endpoint, bytes, offset, len, WRITE_TIMEOUT_MS)
                            if (sent <= 0) throw IOException("USB printer stopped accepting data at byte $offset.")
                            offset += sent
                        }
                    }
                    else -> throw IOException("No active printer transport.")
                }

                JSONObject()
                    .put("ok", true)
                    .put("bytesWritten", bytes.size)
                    .toString()
            } catch (e: Exception) {
                disconnectPrinterInternal(notifyJs = true, reason = e.message)
                JSONObject()
                    .put("ok", false)
                    .put("error", e.message ?: "Hardware write failed")
                    .toString()
            }
        }
    }

    // -------------------------------------------------------------------------
    // WEIGHING SCALE SUPPORT (USB-Serial / RS232-to-USB / Bluetooth Classic SPP)
    // -------------------------------------------------------------------------

    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun connectScale(transport: String, addressOrDeviceId: String, baudRate: Int, protocol: String): String {
        synchronized(scaleLock) {
            disconnectScaleInternal(notifyJs = false)
            return try {
                if (transport == "bluetooth_spp") {
                    if (!hasBluetoothConnectPermission()) {
                        return JSONObject().put("ok", false).put("error", "BLUETOOTH_CONNECT permission required.").toString()
                    }
                    val adapter = getBluetoothAdapter()
                        ?: return JSONObject().put("ok", false).put("error", "Bluetooth unavailable.").toString()
                    val device = adapter.getRemoteDevice(addressOrDeviceId)
                    adapter.cancelDiscovery()
                    val socket = device.createRfcommSocketToServiceRecord(SPP_UUID)
                    socket.connect()
                    scaleBtSocket = socket
                    startBluetoothScaleReader(socket)
                    JSONObject().put("ok", true).put("name", device.name ?: addressOrDeviceId).toString()
                } else {
                    val usbManager = getUsbManager()
                        ?: return JSONObject().put("ok", false).put("error", "USB host unavailable.").toString()
                    val drivers = UsbSerialProber.getDefaultProber().findAllDrivers(usbManager)
                    val driver = drivers.firstOrNull {
                        addressOrDeviceId.isBlank() || it.device.deviceId.toString() == addressOrDeviceId
                    } ?: return JSONObject()
                        .put("ok", false)
                        .put("error", "No USB-Serial / RS232 weighing scale detected via OTG.")
                        .toString()

                    if (!usbManager.hasPermission(driver.device)) {
                        requestUsbPermission(usbManager, driver.device.deviceId)
                        return JSONObject()
                            .put("ok", false)
                            .put("error", "USB permission requested. Tap Allow on Android and connect again.")
                            .toString()
                    }

                    val conn = usbManager.openDevice(driver.device)
                        ?: return JSONObject().put("ok", false).put("error", "Failed to open USB scale device.").toString()
                    val port = driver.ports.firstOrNull()
                        ?: return JSONObject().put("ok", false).put("error", "USB scale has no serial ports.").toString()

                    port.open(conn)
                    port.setParameters(
                        if (baudRate > 0) baudRate else 9600,
                        8,
                        UsbSerialPort.STOPBITS_1,
                        UsbSerialPort.PARITY_NONE
                    )
                    scaleUsbPort = port
                    startUsbScaleReader(port)
                    val name = listOfNotNull(driver.device.manufacturerName, driver.device.productName)
                        .joinToString(" ")
                        .ifBlank { "USB/RS232 Scale ($protocol)" }
                    JSONObject().put("ok", true).put("name", name).toString()
                }
            } catch (e: Exception) {
                disconnectScaleInternal(notifyJs = false)
                JSONObject().put("ok", false).put("error", e.message ?: "Scale connection failed").toString()
            }
        }
    }

    private fun startUsbScaleReader(port: UsbSerialPort) {
        scaleReadingActive.set(true)
        scaleReaderThread = Thread {
            val buf = ByteArray(256)
            val sb = StringBuilder()
            try {
                while (scaleReadingActive.get() && port.isOpen) {
                    val len = port.read(buf, 500)
                    if (len > 0) {
                        sb.append(String(buf, 0, len, Charsets.US_ASCII))
                        var nlIdx = sb.indexOf("\n")
                        while (nlIdx >= 0) {
                            val frame = sb.substring(0, nlIdx).trim()
                            sb.delete(0, nlIdx + 1)
                            if (frame.isNotEmpty()) {
                                val quoted = JSONObject.quote(frame)
                                notifyWebView("window.__bizbillNativeScaleFrame && window.__bizbillNativeScaleFrame($quoted);")
                            }
                            nlIdx = sb.indexOf("\n")
                        }
                    }
                }
            } catch (e: Exception) {
                if (scaleReadingActive.get()) {
                    disconnectScaleInternal(notifyJs = true, reason = e.message)
                }
            }
        }.apply {
            isDaemon = true
            start()
        }
    }

    private fun startBluetoothScaleReader(socket: BluetoothSocket) {
        scaleReadingActive.set(true)
        scaleReaderThread = Thread {
            try {
                val reader = BufferedReader(InputStreamReader(socket.inputStream, Charsets.US_ASCII))
                while (scaleReadingActive.get() && socket.isConnected) {
                    val line = reader.readLine() ?: break
                    val trimmed = line.trim()
                    if (trimmed.isNotEmpty()) {
                        val quoted = JSONObject.quote(trimmed)
                        notifyWebView("window.__bizbillNativeScaleFrame && window.__bizbillNativeScaleFrame($quoted);")
                    }
                }
            } catch (e: Exception) {
                if (scaleReadingActive.get()) {
                    disconnectScaleInternal(notifyJs = true, reason = e.message)
                }
            }
        }.apply {
            isDaemon = true
            start()
        }
    }

    @JavascriptInterface
    fun isScaleConnected(): Boolean {
        return scaleReadingActive.get() &&
            (scaleUsbPort?.isOpen == true || scaleBtSocket?.isConnected == true)
    }

    @JavascriptInterface
    fun sendScaleCommand(command: String): String {
        return synchronized(scaleLock) {
            try {
                val bytes = command.toByteArray(Charsets.US_ASCII)
                scaleUsbPort?.write(bytes, WRITE_TIMEOUT_MS)
                scaleBtSocket?.outputStream?.apply {
                    write(bytes)
                    flush()
                }
                JSONObject().put("ok", true).toString()
            } catch (e: Exception) {
                JSONObject().put("ok", false).put("error", e.message ?: "Scale command failed").toString()
            }
        }
    }

    @JavascriptInterface
    fun disconnectScale(): String {
        synchronized(scaleLock) {
            disconnectScaleInternal(notifyJs = false)
        }
        return JSONObject().put("ok", true).toString()
    }

    private fun disconnectScaleInternal(notifyJs: Boolean, reason: String? = null) {
        scaleReadingActive.set(false)
        try { scaleReaderThread?.interrupt() } catch (_: Exception) {}
        scaleReaderThread = null
        try { scaleUsbPort?.close() } catch (_: Exception) {}
        try { scaleBtSocket?.close() } catch (_: Exception) {}
        scaleUsbPort = null
        scaleBtSocket = null

        if (notifyJs) {
            val escaped = JSONObject.quote(reason ?: "Android hardware scale disconnected.")
            notifyWebView("window.__bizbillNativeScaleDisconnected && window.__bizbillNativeScaleDisconnected($escaped);")
        }
    }


    /**
     * Sends a generated A4/A5 invoice PDF to Android's system Print Framework.
     * The Android print service (for example Canon Print Service/Mopria) owns
     * printer discovery and transport; this bridge does not alter thermal settings.
     */
    @JavascriptInterface
    fun printPdfBase64(base64Pdf: String, jobName: String, paperSize: String): String {
        if (paperSize != "A4" && paperSize != "A5") {
            return JSONObject().put("ok", false).put("error", "Only A4 and A5 documents are supported by system printing.").toString()
        }

        val activity = context as? Activity
            ?: return JSONObject().put("ok", false).put("error", "Android print activity is unavailable.").toString()

        val pdfBytes = try {
            Base64.decode(base64Pdf, Base64.DEFAULT)
        } catch (_: Exception) {
            return JSONObject().put("ok", false).put("error", "Invalid PDF data received from BizBill Pro.").toString()
        }
        if (pdfBytes.isEmpty() || pdfBytes.size > 15 * 1024 * 1024) {
            return JSONObject().put("ok", false).put("error", "PDF is empty or exceeds the 15 MB print limit.").toString()
        }
        if (pdfBytes.size < 5 || String(pdfBytes, 0, 5, Charsets.US_ASCII) != "%PDF-") {
            return JSONObject().put("ok", false).put("error", "The document is not a valid PDF.").toString()
        }

        val tempFile = try {
            File.createTempFile("bizbill-print-", ".pdf", context.cacheDir).apply {
                writeBytes(pdfBytes)
            }
        } catch (e: Exception) {
            return JSONObject().put("ok", false).put("error", e.message ?: "Could not prepare the invoice for printing.").toString()
        }

        val pageCount = try {
            ParcelFileDescriptor.open(tempFile, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                PdfRenderer(descriptor).use { renderer -> renderer.pageCount }
            }
        } catch (e: Exception) {
            tempFile.delete()
            return JSONObject().put("ok", false).put("error", e.message ?: "Could not read the invoice PDF.").toString()
        }
        if (pageCount < 1) {
            tempFile.delete()
            return JSONObject().put("ok", false).put("error", "The invoice PDF contains no printable pages.").toString()
        }

        val mediaSize = if (paperSize == "A4") {
            PrintAttributes.MediaSize.ISO_A4
        } else {
            PrintAttributes.MediaSize.ISO_A5
        }
        val printAttributes = PrintAttributes.Builder()
            .setMediaSize(mediaSize)
            .setResolution(PrintAttributes.Resolution("bizbillpro-300dpi", "300 dpi", 300, 300))
            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
            .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
            .build()
        val safeJobName = jobName.trim().ifBlank { "BizBill Pro Invoice" }.take(120)

        try {
            activity.runOnUiThread {
                try {
                    val printManager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
                    val adapter = object : PrintDocumentAdapter() {
                        private var currentAttributes: PrintAttributes = printAttributes

                        override fun onLayout(
                            oldAttributes: PrintAttributes?,
                            newAttributes: PrintAttributes,
                            cancellationSignal: CancellationSignal,
                            callback: PrintDocumentAdapter.LayoutResultCallback,
                            extras: Bundle?
                        ) {
                            if (cancellationSignal.isCanceled) {
                                callback.onLayoutCancelled()
                                return
                            }
                            currentAttributes = newAttributes
                            val info = PrintDocumentInfo.Builder(safeJobName)
                                .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                                .setPageCount(pageCount)
                                .build()
                            callback.onLayoutFinished(info, oldAttributes != newAttributes)
                        }

                        override fun onWrite(
                            pages: Array<PageRange>,
                            destination: ParcelFileDescriptor,
                            cancellationSignal: CancellationSignal,
                            callback: PrintDocumentAdapter.WriteResultCallback
                        ) {
                            var sourceDescriptor: ParcelFileDescriptor? = null
                            var renderer: PdfRenderer? = null
                            var outputDocument: PrintedPdfDocument? = null
                            try {
                                sourceDescriptor = ParcelFileDescriptor.open(tempFile, ParcelFileDescriptor.MODE_READ_ONLY)
                                renderer = PdfRenderer(sourceDescriptor)
                                val requestedPages = mutableListOf<Int>()
                                pages.forEach { range ->
                                    val firstPage = maxOf(0, range.start)
                                    val lastPage = minOf(renderer.pageCount - 1, range.end)
                                    if (firstPage <= lastPage) {
                                        for (pageIndex in firstPage..lastPage) {
                                            requestedPages.add(pageIndex)
                                        }
                                    }
                                }
                                val selectedPages = requestedPages.distinct()

                                if (selectedPages.isEmpty()) {
                                    callback.onWriteFinished(emptyArray())
                                    return
                                }

                                outputDocument = PrintedPdfDocument(context, currentAttributes)
                                selectedPages.forEachIndexed { outputIndex, sourceIndex ->
                                    if (cancellationSignal.isCanceled) {
                                        callback.onWriteCancelled()
                                        return
                                    }

                                    val sourcePage = renderer.openPage(sourceIndex)
                                    val outputPage = outputDocument.startPage(outputIndex)
                                    try {
                                        // Render at the PDF's physical page dimensions, not the
                                        // printer's smaller printable content rectangle. Fitting every
                                        // page into contentRect silently scales all text down when the
                                        // driver reports hardware margins. The PDF already contains its
                                        // own safe margins and pagination, so preserve its 1:1 page scale.
                                        val renderScale = 200f / 72f
                                        val bitmapWidth = maxOf(1, (sourcePage.width * renderScale).toInt())
                                        val bitmapHeight = maxOf(1, (sourcePage.height * renderScale).toInt())
                                        val bitmap = Bitmap.createBitmap(bitmapWidth, bitmapHeight, Bitmap.Config.ARGB_8888)
                                        try {
                                            sourcePage.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                                            val pageBounds = RectF(
                                                0f,
                                                0f,
                                                outputPage.info.pageWidth.toFloat(),
                                                outputPage.info.pageHeight.toFloat()
                                            )
                                            outputPage.canvas.drawBitmap(
                                                bitmap,
                                                null,
                                                pageBounds,
                                                Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
                                            )
                                        } finally {
                                            bitmap.recycle()
                                        }
                                        outputDocument.finishPage(outputPage)
                                    } finally {
                                        sourcePage.close()
                                    }
                                }

                                FileOutputStream(destination.fileDescriptor).use { output ->
                                    outputDocument.writeTo(output)
                                    output.flush()
                                }
                                callback.onWriteFinished(selectedPages.map { PageRange(it, it) }.toTypedArray())
                            } catch (e: Exception) {
                                callback.onWriteFailed(e.message ?: "Could not render the invoice for printing.")
                            } finally {
                                try { outputDocument?.close() } catch (_: Exception) {}
                                try { renderer?.close() } catch (_: Exception) {}
                                try { sourceDescriptor?.close() } catch (_: Exception) {}
                            }
                        }

                        override fun onFinish() {
                            tempFile.delete()
                            super.onFinish()
                        }
                    }

                    printManager.print(safeJobName, adapter, printAttributes)
                } catch (e: Exception) {
                    tempFile.delete()
                    val escaped = JSONObject.quote(e.message ?: "Android could not open the system print dialog.")
                    notifyWebView("window.__bizbillNativePrintError && window.__bizbillNativePrintError($escaped);")
                }
            }
        } catch (e: Exception) {
            tempFile.delete()
            return JSONObject().put("ok", false).put("error", e.message ?: "Could not launch Android printing.").toString()
        }

        return JSONObject()
            .put("ok", true)
            .put("queued", true)
            .put("pageCount", pageCount)
            .toString()
    }

    /**
     * Saves an invoice PDF into the public Downloads/BizBill Pro folder.
     * Android 10+ uses MediaStore, so no broad storage permission is required.
     */
    @JavascriptInterface
    fun savePdfBase64(base64Pdf: String, requestedName: String): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return JSONObject().put("ok", false).put("error", "PDF download requires Android 10 or newer. Use the Android print dialog on older devices.").toString()
        }
        val pdfBytes = try {
            Base64.decode(base64Pdf, Base64.DEFAULT)
        } catch (_: Exception) {
            return JSONObject().put("ok", false).put("error", "Invalid PDF data received from BizBill Pro.").toString()
        }
        if (pdfBytes.isEmpty() || pdfBytes.size > 15 * 1024 * 1024 ||
            pdfBytes.size < 5 || String(pdfBytes, 0, 5, Charsets.US_ASCII) != "%PDF-"
        ) {
            return JSONObject().put("ok", false).put("error", "The PDF is empty, invalid or larger than 15 MB.").toString()
        }

        val safeBaseName = requestedName
            .substringBeforeLast(".pdf", requestedName)
            .replace(Regex("[^A-Za-z0-9._-]"), "_")
            .take(100)
            .ifBlank { "BizBill_Pro_Invoice" }
        val fileName = "$safeBaseName.pdf"
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
            put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf")
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/BizBill Pro")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }

        val resolver = context.contentResolver
        val uri = try {
            resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        } catch (e: Exception) {
            return JSONObject().put("ok", false).put("error", e.message ?: "Could not create the PDF download.").toString()
        } ?: return JSONObject().put("ok", false).put("error", "Android could not create a Downloads file.").toString()

        return try {
            resolver.openOutputStream(uri)?.use { output ->
                output.write(pdfBytes)
                output.flush()
            } ?: throw IOException("Android could not open the PDF download stream.")
            val completed = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            resolver.update(uri, completed, null, null)
            JSONObject()
                .put("ok", true)
                .put("fileName", fileName)
                .put("uri", uri.toString())
                .put("location", "Downloads/BizBill Pro")
                .toString()
        } catch (e: Exception) {
            resolver.delete(uri, null, null)
            JSONObject().put("ok", false).put("error", e.message ?: "Could not save the PDF download.").toString()
        }
    }

    fun releaseAll() {
        disconnectPrinter()
        disconnectScale()
    }
}
