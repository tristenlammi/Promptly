package org.promptly.sync.browser.core

import java.net.URLDecoder

/** What to do with an address that isn't a web page. */
sealed class Beyond {
    /** The engine shows it itself. */
    data object Page : Beyond()
    /** Another app's, to ask about: `what` says it in a few words. [fallback] is where the page
     *  says to go without that app. */
    data class App(val uri: String, val what: String, val fallback: String? = null, val pkg: String? = null) : Beyond()
    /** Never: it would run in the page, or open the phone's own files. */
    data object No : Beyond()
}

object Links {
    private val OWN = setOf("http", "https", "about", "blob", "data", "view-source", "moz-extension", "resource")
    private val NEVER = setOf("javascript", "file", "content", "android-app", "chrome", "jar")

    fun of(url: String): Beyond {
        val scheme = url.substringBefore(':', "").lowercase()
        return when {
            scheme.isEmpty() || scheme in OWN -> Beyond.Page
            scheme in NEVER -> Beyond.No
            scheme == "intent" -> intent(url)
            scheme == "tel" -> Beyond.App(url, "call ${text(url.substringAfter(':')).take(40)}")
            scheme == "sms" || scheme == "smsto" -> Beyond.App(url, "write a message to ${text(url.substringAfter(':').substringBefore('?')).take(40)}")
            scheme == "mailto" -> Beyond.App(url, "write a mail to ${text(url.substringAfter(':').substringBefore('?')).take(80)}")
            scheme == "geo" -> Beyond.App(url, "show a place on a map")
            scheme == "market" -> Beyond.App(url, "open the app store")
            else -> Beyond.App(url, "open another app")
        }
    }

    /** `intent://…#Intent;scheme=…;package=…;S.browser_fallback_url=…;end`. Only the address, the
     *  package and the fallback are taken: a component or a selector could aim at a part of an
     *  app that was never meant for web pages. */
    private fun intent(url: String): Beyond {
        val at = url.indexOf("#Intent;")
        if (at < 0) return Beyond.No
        val parts = url.substring(at + 8).split(';').mapNotNull { p -> p.indexOf('=').takeIf { it > 0 }?.let { p.substring(0, it) to text(p.substring(it + 1)) } }.toMap()
        val scheme = parts["scheme"]?.lowercase()
        val fallback = parts["S.browser_fallback_url"]?.takeIf { it.startsWith("http://", true) || it.startsWith("https://", true) }
        val pkg = parts["package"]?.takeIf { it.matches(Regex("[A-Za-z][A-Za-z0-9_.]*")) }
        if (scheme != null && scheme in NEVER) return Beyond.No
        val path = url.substring("intent:".length, at)
        val uri = if (scheme != null) "$scheme:$path" else if (pkg != null) "market://details?id=$pkg" else return Beyond.No
        return Beyond.App(uri, "open another app", fallback, pkg)
    }

    private fun text(s: String): String = runCatching { URLDecoder.decode(s.replace("+", "%2B"), "UTF-8") }.getOrDefault(s)
}
