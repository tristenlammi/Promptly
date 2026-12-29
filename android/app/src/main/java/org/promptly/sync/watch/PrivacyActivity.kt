package org.promptly.sync.watch

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.ContextThemeWrapper
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import org.promptly.sync.browser.ui.BrowserTheme
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Press
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.look

/**
 * The privacy policy, at its part about health: what Health Connect shows when somebody asks
 * why Promptly wants to read something, and what the app shows itself. The page is in the app
 * (assets/privacy/android.html), so it opens without a connection. The same page is the
 * policy on the store listing: change both together.
 */
class PrivacyActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            BrowserTheme(isSystemInDarkTheme()) {
                Column(Modifier.fillMaxSize().background(look.bg).safeDrawingPadding()) {
                    Row(Modifier.height(56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Press(Icons.ArrowLeft, "Back") { finish() }
                        Words("Privacy", Type.head, Modifier.padding(start = 4.dp).semantics { heading() })
                    }
                    val ground = look.bg.toArgb()
                    // The page follows light and dark by the theme it is made with.
                    val style = if (look.dark) android.R.style.Theme_Material_NoActionBar else android.R.style.Theme_Material_Light_NoActionBar
                    AndroidView(
                        {
                            WebView(ContextThemeWrapper(it, style)).apply {
                                setBackgroundColor(ground)
                                settings.javaScriptEnabled = false
                                settings.allowFileAccess = false
                                settings.allowContentAccess = false
                                webViewClient = object : WebViewClient() {
                                    override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                                        if (r.url.scheme == "https") runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(r.url.toString()))) }
                                        return true
                                    }
                                }
                                loadUrl("$PAGE#health")
                            }
                        },
                        Modifier.weight(1f),
                    )
                }
            }
        }
    }

    companion object {
        const val PAGE = "file:///android_asset/privacy/android.html"
    }
}
