package dev.rosebutton.apk

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import dev.rosebutton.apk.bridge.GeneratedImageRoute
import dev.rosebutton.apk.bridge.GeneratedImageStore
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException

class MainActivity : android.app.Activity() {
    private data class Tab(val label: String, val path: String, val description: String)

    private lateinit var webView: WebView
    private lateinit var tabStrip: LinearLayout
    private val tabs = listOf(
        Tab("rosebutton", "/rosebutton/index.html", "rosebutton tab"),
        Tab("xxt", "/rosebuttonxxt/index.html", "rosebuttonxxt tab"),
        Tab("bridge", "/bridge/index.html", "bridge tab"),
        Tab("studio", "/studio/index.html", "studio tab"),
    )
    private var activeTab = 0
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var backCallback: Any? = null
    private val generatedStore: GeneratedImageStore by lazy {
        GeneratedImageStore(File(filesDir, "generated"))
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        BridgeRuntime.init(applicationContext)
        if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#101114"))
        }
        tabStrip = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(Color.parseColor("#181a1f"))
        }
        val density = resources.displayMetrics.density
        val padH = (4 * density).toInt()
        val padV = (10 * density).toInt()
        for ((index, tab) in tabs.withIndex()) {
            val label = TextView(this).apply {
                text = tab.label
                contentDescription = tab.description
                textSize = 12f
                gravity = Gravity.CENTER
                includeFontPadding = false
                setSingleLine(true)
                setPadding(padH, padV, padH, padV)
                setOnClickListener { selectTab(index) }
            }
            tabStrip.addView(label, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        }
        root.addView(tabStrip, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.allowFileAccessFromFileURLs = false
            settings.allowUniversalAccessFromFileURLs = false
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.setSupportMultipleWindows(false)
            settings.mediaPlaybackRequiresUserGesture = true
            // The rosebutton tab (https://appassets.androidplatform.net) talks to the http
            // loopback bridge on 127.0.0.1/localhost:5190. Compatibility mode permits that
            // mixed-content fetch while keeping blockable insecure content blocked otherwise.
            // Emulator verification is covered by the L6 gate; if the WebView still blocks the
            // loopback fetch, document the exact failure instead of switching to ALWAYS_ALLOW.
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) settings.setSafeBrowsingEnabled(false)
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    return interceptRequest(request)
                }

                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val url = request.url.toString()
                    return !(url.startsWith("https://${AssetRequestMapping.HOST}/") || url == "about:blank")
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    if (view != null && RosebuttonBridgeHint.matchesPage(url)) {
                        runCatching { view.evaluateJavascript(RosebuttonBridgeHint.SCRIPT, null) }
                    }
                }

                override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                    handler.cancel()
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    view: WebView?,
                    callback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?,
                ): Boolean {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = callback
                    val intent = try {
                        fileChooserParams?.createIntent()
                    } catch (t: Throwable) {
                        null
                    } ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                    }
                    return try {
                        @Suppress("DEPRECATION")
                        startActivityForResult(intent, REQUEST_FILE_CHOOSER)
                        true
                    } catch (e: ActivityNotFoundException) {
                        filePathCallback?.onReceiveValue(null)
                        filePathCallback = null
                        false
                    }
                }
            }
        }
        webView.addJavascriptInterface(RosebuttonNative(), "RosebuttonNative")
        val container = FrameLayout(this)
        container.addView(webView)
        root.addView(container, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))

        root.setOnApplyWindowInsetsListener { v, insets ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val bars = insets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout(),
                )
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            } else {
                @Suppress("DEPRECATION")
                val cutout = insets.displayCutout
                val left = Math.max(insets.systemWindowInsetLeft, cutout?.safeInsetLeft ?: 0)
                val top = Math.max(insets.systemWindowInsetTop, cutout?.safeInsetTop ?: 0)
                val right = Math.max(insets.systemWindowInsetRight, cutout?.safeInsetRight ?: 0)
                val bottom = Math.max(insets.systemWindowInsetBottom, cutout?.safeInsetBottom ?: 0)
                v.setPadding(left, top, right, bottom)
            }
            insets
        }
        setContentView(root)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val callback = OnBackInvokedCallback { handleBack() }
            backCallback = callback
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
        }
        selectTab(0)
    }

    private fun selectTab(index: Int) {
        activeTab = index
        for (i in 0 until tabStrip.childCount) {
            val label = tabStrip.getChildAt(i) as TextView
            val selected = i == index
            label.setTextColor(if (selected) Color.parseColor("#101114") else Color.parseColor("#d8d8dc"))
            label.setBackgroundColor(if (selected) Color.parseColor("#ff8c00") else Color.TRANSPARENT)
        }
        webView.loadUrl("https://${AssetRequestMapping.HOST}${tabs[index].path}")
    }

    private fun interceptRequest(request: WebResourceRequest): WebResourceResponse? {
        val url = request.url?.toString() ?: return null
        val method = request.method ?: "GET"
        val head = method.equals("HEAD", ignoreCase = true)

        // Exact loopback bridge endpoints are handled by the loopback server, never by asset
        // interception or the generated-image route.
        if (AssetRequestMapping.isLoopbackBridgeRequest(url, method)) return null

        val generated = GeneratedImageRoute.resolve(url, method)
        if (generated.matched) {
            if (generated.status != 200) {
                return errorResponse(generated.status, generated.reason, "HTTP ${generated.status} ${generated.reason}", head)
            }
            val id = generated.id ?: return errorResponse(403, "Forbidden", "Forbidden", head)
            val stored = generatedStore.find(id) ?: return errorResponse(404, "Not Found", "Not Found", head)
            return try {
                val rangeHeader = request.requestHeaders?.entries
                    ?.firstOrNull { it.key.equals("Range", ignoreCase = true) }?.value
                val plan = GeneratedMediaServing.plan(stored.mime, stored.bytes, rangeHeader)
                when {
                    plan.status == 416 -> WebResourceResponse(
                        "text/plain", "utf-8", 416, plan.reason, plan.headers, ByteArrayInputStream(ByteArray(0)),
                    )
                    head -> WebResourceResponse(
                        stored.mime, null, plan.status, plan.reason, plan.headers, ByteArrayInputStream(ByteArray(0)),
                    )
                    plan.status == 206 && plan.range != null -> WebResourceResponse(
                        stored.mime, null, 206, plan.reason, plan.headers,
                        GeneratedMediaServing.openRange(stored.file, plan.range),
                    )
                    else -> WebResourceResponse(stored.mime, null, 200, "OK", plan.headers, FileInputStream(stored.file))
                }
            } catch (_: IOException) {
                errorResponse(404, "Not Found", "Not Found", head)
            } catch (_: SecurityException) {
                errorResponse(403, "Forbidden", "Forbidden", head)
            }
        }

        val mapped = AssetRequestMapping.resolve(url, method)
        if (mapped.status == 0) return null
        if (mapped.status != 200) return errorResponse(mapped.status, mapped.reason, "HTTP ${mapped.status} ${mapped.reason}", head)
        val path = mapped.assetPath ?: return errorResponse(404, "Not Found", "Not Found", head)
        return try {
            val stream = assets.open(path)
            val headers = mapOf(
                "Cache-Control" to "no-store",
                "Access-Control-Allow-Origin" to "*",
                "X-Content-Type-Options" to "nosniff",
            )
            if (method.equals("HEAD", ignoreCase = true)) {
                stream.close()
                WebResourceResponse(mapped.mime, mapped.charset, 200, "OK", headers, ByteArrayInputStream(ByteArray(0)))
            } else {
                WebResourceResponse(mapped.mime, mapped.charset, 200, "OK", headers, stream)
            }
        } catch (e: IOException) {
            errorResponse(404, "Not Found", "Not Found: $path")
        } catch (e: SecurityException) {
            errorResponse(403, "Forbidden", "Forbidden: $path")
        }
    }

    private fun errorResponse(status: Int, reason: String, body: String, head: Boolean = false): WebResourceResponse =
        WebResourceResponse(
            "text/plain",
            "utf-8",
            status,
            reason,
            mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"),
            ByteArrayInputStream(if (head) ByteArray(0) else body.toByteArray(Charsets.UTF_8)),
        )

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQUEST_FILE_CHOOSER) {
            val callback = filePathCallback
            filePathCallback = null
            if (callback != null) {
                val results = if (resultCode == RESULT_OK && data != null) {
                    WebChromeClient.FileChooserParams.parseResult(resultCode, data)
                } else {
                    null
                }
                callback.onReceiveValue(results)
            }
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    private fun handleBack() {
        if (::webView.isInitialized && webView.canGoBack()) webView.goBack() else finish()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        handleBack()
    }

    companion object {
        private const val REQUEST_FILE_CHOOSER = 1001
    }

    override fun onDestroy() {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            (backCallback as? OnBackInvokedCallback)?.let {
                runCatching { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
            }
        }
        backCallback = null
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("RosebuttonNative")
            webView.destroy()
        }
        super.onDestroy()
    }
}
