package com.bizbillpro.hardware

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Bundle
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

/**
 * BizBill Pro — Production Android WebView Host Activity (Kotlin)
 *
 * Hosts the deployed BizBill Pro web application and attaches `BizBillHardwareBridge`
 * as `window.BizBillAndroidHardware` so the billing web app can communicate directly with
 * Bluetooth Classic (SPP) thermal printers and USB-Serial / RS232 scales & printers.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var hardwareBridge: BizBillHardwareBridge

    // Replace with your deployed BizBill Pro HTTPS URL
    private val bizBillAppUrl = "https://your-bizbill-pro-url.example.com"

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ ->
        // Permissions granted/denied — BizBillHardwareBridge checks status dynamically on connect
    }

    private val usbDetachReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                UsbManager.ACTION_USB_DEVICE_DETACHED -> {
                    hardwareBridge.disconnectPrinter()
                    hardwareBridge.disconnectScale()
                }
                UsbManager.ACTION_USB_DEVICE_ATTACHED -> {
                    // Trigger an immediate device scan in the WebView; permission
                    // remains governed by Android's USB permission dialog.
                    webView.post {
                        webView.evaluateJavascript(
                            "window.__bizbillUsbDeviceChanged && window.__bizbillUsbDeviceChanged();",
                            null
                        )
                    }
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        requestRuntimeHardwarePermissions()

        webView = WebView(this)
        setContentView(webView)

        // Draw edge-to-edge with transparent Android system bars while keeping
        // app content inside the safe area (including display cutouts).
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isStatusBarContrastEnforced = false
            window.isNavigationBarContrastEnforced = false
            window.navigationBarDividerColor = Color.TRANSPARENT
        }
        webView.setBackgroundColor(Color.TRANSPARENT)
        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        // Route Android hardware Back into the web app's navigation stack.
        // App.tsx handles popstate, closes nested views first, then returns to
        // the previous module and shows its exit confirmation at the root.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!::webView.isInitialized) {
                    finish()
                    return
                }
                webView.evaluateJavascript(
                    "if (window.history && window.history.state && window.history.state.bizBillPro) { window.history.back(); } else { window.dispatchEvent(new PopStateEvent('popstate')); }",
                    null
                )
            }
        })

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }

        webView.webViewClient = WebViewClient()
        webView.webChromeClient = WebChromeClient()

        hardwareBridge = BizBillHardwareBridge(this, webView)
        webView.addJavascriptInterface(hardwareBridge, "BizBillAndroidHardware")

        val filter = IntentFilter().apply {
            addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
            addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
            addAction(BizBillHardwareBridge.ACTION_USB_PERMISSION)
        }
        ContextCompat.registerReceiver(
            this,
            usbDetachReceiver,
            filter,
            ContextCompat.RECEIVER_NOT_EXPORTED
        )

        webView.loadUrl(bizBillAppUrl)
    }

    private fun requestRuntimeHardwarePermissions() {
        val needed = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.BLUETOOTH_CONNECT)
            }
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_SCAN) != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.BLUETOOTH_SCAN)
            }
        }
        if (needed.isNotEmpty()) {
            permissionLauncher.launch(needed.toTypedArray())
        }
    }

    override fun onDestroy() {
        try {
            unregisterReceiver(usbDetachReceiver)
        } catch (_: Exception) {
            // ignore
        }
        hardwareBridge.releaseAll()
        webView.destroy()
        super.onDestroy()
    }
}
