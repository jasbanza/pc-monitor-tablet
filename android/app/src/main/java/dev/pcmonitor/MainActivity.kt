package dev.pcmonitor

import android.annotation.SuppressLint
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView

// Port forwarded to the PC by `adb reverse`; must match the agent's port.
private const val DASHBOARD_URL = "http://127.0.0.1:8642/"
private const val RETRY_MS = 3000L
private val BACKGROUND = Color.rgb(11, 11, 11)

class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var waiting: TextView
    private val handler = Handler(Looper.getMainLooper())
    private val retry = Runnable { web.loadUrl(DASHBOARD_URL) }
    private var loadFailed = false

    // Keep the screen on only while the tablet is charging. The power button
    // still turns the screen off as usual.
    private val powerReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
            if (plugged) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.decorView.setBackgroundColor(BACKGROUND)

        web = WebView(this).apply {
            setBackgroundColor(BACKGROUND)
            settings.javaScriptEnabled = true
            settings.textZoom = 100 // the layout is sized to the screen, so ignore the font scale
            webViewClient = object : WebViewClient() {
                override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                    loadFailed = false
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (!request.isForMainFrame) return
                    loadFailed = true
                    waiting.visibility = View.VISIBLE
                    handler.removeCallbacks(retry)
                    handler.postDelayed(retry, RETRY_MS)
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    if (!loadFailed) waiting.visibility = View.GONE
                }
            }
        }

        waiting = TextView(this).apply {
            text = "Waiting for your PC…\n\nStart the PC Monitor agent and connect the USB cable."
            setTextColor(Color.rgb(156, 156, 156))
            textSize = 18f
            gravity = Gravity.CENTER
            setBackgroundColor(BACKGROUND)
        }

        setContentView(FrameLayout(this).apply {
            addView(web)
            addView(waiting)
        })
        web.loadUrl(DASHBOARD_URL)
    }

    override fun onResume() {
        super.onResume()
        hideSystemBars()
        // The battery broadcast is sticky, so this also applies the current state now.
        registerReceiver(powerReceiver, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    }

    override fun onPause() {
        unregisterReceiver(powerReceiver)
        super.onPause()
    }

    override fun onDestroy() {
        handler.removeCallbacks(retry)
        web.destroy()
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.systemBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE)
        }
    }
}
