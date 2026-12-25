package org.promptly.sync.browser

import android.content.Context
import android.content.res.Configuration
import android.util.Base64
import org.promptly.sync.browser.core.Address
import java.security.cert.X509Certificate

/** The page for a certificate that isn't right. The engine only takes "go on anyway" from a page
 *  it shows in place of the one that failed, so this one is HTML; the others are drawn by the app. */
object CertPage {
    fun of(context: Context, url: String, cert: X509Certificate?): String {
        val home = Address.isHome(Address.host(url))
        val html = context.assets.open("browser/certificate.html").bufferedReader().use { it.readText() }
        val dark = when (Browser.settings.look) {
            Settings.Look.PHONE -> context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
            else -> Browser.settings.look == Settings.Look.DARK
        }
        val filled = html
            .replace("{{theme}}", if (dark) "dark" else "light")
            .replace("{{title}}", if (home) "This device made its own certificate" else "This connection isn't safe")
            .replace("{{text}}", text(url, home, cert))
            .replace("{{go}}", if (home) "Open it anyway" else "Open it anyway (not safe)")
            .replace("{{home}}", home.toString())
        return "data:text/html;charset=utf-8;base64," + Base64.encodeToString(filled.toByteArray(), Base64.NO_WRAP)
    }

    private fun text(url: String, home: Boolean, cert: X509Certificate?): String {
        val name = "<b>${safe(Address.name(url))}</b>"
        val old = cert != null && runCatching { cert.checkValidity() }.isFailure
        return when {
            home -> "$name is on your own network. Devices there often use a certificate that nobody else vouches for. If this is your device, you can go on."
            old -> "The certificate of $name is out of date. Someone could be reading along, or the site forgot to renew it. Check that your phone's date is right."
            else -> "$name can't prove that it is really that site. Someone could be pretending to be it to read what you type."
        }
    }

    private fun safe(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
}
