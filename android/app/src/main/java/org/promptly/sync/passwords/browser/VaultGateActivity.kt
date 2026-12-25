// Opens the vault for Promptly's own browser: the same unlock as everywhere, and back.
package org.promptly.sync.passwords.browser

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.fragment.app.FragmentActivity
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.ui.PwTheme
import org.promptly.sync.passwords.ui.UnlockPane
import org.promptly.sync.passwords.ui.hardenWindow

class VaultGateActivity : FragmentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        hardenWindow(this)
        Pw.init(this)
        Pw.lockIfExpired()
        if (Pw.unlocked) return done()
        if (Pw.client() == null) return finish()
        setContent { PwTheme { UnlockPane(this, "Unlock your bookmarks", onUnlocked = { if (Pw.unlocked) done() else finish() }, onCancel = { finish() }) } }
    }

    private fun done() {
        setResult(RESULT_OK)
        finish()
    }
}
