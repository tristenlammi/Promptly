// The native vault's one activity: connect, join, unlock, then the vault. Native Compose,
// no TWA, so secrets never pass through a browser. FLAG_SECURE on the whole thing.
package org.promptly.sync.passwords.ui

import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.fragment.app.FragmentActivity
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import org.promptly.sync.passwords.Biometrics
import org.promptly.sync.passwords.Pw

class PasswordsActivity : FragmentActivity() {
    /** What was shared in (a URL to add) or a request from the tile. */
    val shared = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        hardenWindow(this)
        enableEdgeToEdge()
        Pw.init(this)
        takeIntent(intent)
        setContent { PwTheme { Root(this) } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        takeIntent(intent)
    }

    private fun takeIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND) shared.value = intent.getStringExtra(Intent.EXTRA_TEXT)
    }

    override fun onResume() {
        super.onResume()
        Pw.lockIfExpired()
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        Pw.touch()
    }

    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) Pw.onBackgrounded()
    }
}

/** ML Kit's scanner: no camera permission of our own, Google Play services runs it. */
fun scanQr(context: android.content.Context, onText: (String) -> Unit, onError: (String) -> Unit) {
    val opts = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
    GmsBarcodeScanning.getClient(context, opts).startScan()
        .addOnSuccessListener { code -> code.rawValue?.let(onText) ?: onError("That code was empty.") }
        .addOnFailureListener { e -> onError(e.message ?: "The scanner didn't start.") }
}

@Composable
private fun Root(activity: PasswordsActivity) {
    val unlocked by Pw.unlockedFlow.collectAsState()
    Pw.version.collectAsState().value
    var refresh by remember { mutableIntStateOf(0) }
    refresh.let { }
    val client = if (Pw.connected) Pw.client() else null
    // Sticky: creating a vault unlocks it, and the Secret Key still has to be shown after that.
    var joining by remember(client) { mutableStateOf(false) }
    var offering by remember(client) { mutableStateOf(false) }
    if (client != null && !unlocked && !client.unlocked && (client.store.getAccount() == null || !client.keeper.has())) joining = true
    when {
        client == null -> ConnectScreen { refresh++ }
        offering && client.unlocked -> BiometricOffer(activity) { offering = false }
        joining -> JoinScreen {
            joining = false
            // Once per phone: it has a fingerprint and isn't using it here.
            if (client.unlocked && Biometrics.available(activity) && !Biometrics.enrolled && !Pw.prefs.biometricOffered) {
                Pw.prefs.biometricOffered = true
                offering = true
            }
            refresh++
        }
        // Still the unlock pane while it asks, once, about using a fingerprint (A74).
        !client.unlocked || BiometricOfferHold.pending -> UnlockPane(activity, "Passwords is locked", { refresh++ }, inApp = true)
        else -> {
            // Once. If it's all on already there's nothing to lead anyone through.
            var guide by remember {
                if (!Pw.prefs.setupGuideDone && SetupGuide.allOn(activity)) Pw.prefs.setupGuideDone = true
                mutableStateOf(!Pw.prefs.setupGuideDone)
            }
            // Tabs a browser sent here open once the vault is unlocked (passwords/SYNC.md).
            LaunchedEffect(client) { org.promptly.sync.passwords.SentTabs.openWaiting(activity) }
            if (guide) SetupGuideScreen { guide = false } else MainScreen(activity)
        }
    }
}
