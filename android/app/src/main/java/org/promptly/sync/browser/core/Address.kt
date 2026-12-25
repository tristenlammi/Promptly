package org.promptly.sync.browser.core

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Where words that aren't an address are looked up. */
enum class SearchEngine(val title: String, val url: String) {
    GOOGLE("Google", "https://www.google.com/search?q="),
    DUCKDUCKGO("DuckDuckGo", "https://duckduckgo.com/?q="),
    STARTPAGE("Startpage", "https://www.startpage.com/sp/search?query="),
    ECOSIA("Ecosia", "https://www.ecosia.org/search?q="),
    BRAVE("Brave Search", "https://search.brave.com/search?q="),
    BING("Bing", "https://www.bing.com/search?q=");

    companion object {
        fun named(name: String?): SearchEngine = entries.firstOrNull { it.name == name } ?: GOOGLE
    }
}

/** What is typed in the address box, and what an address is called. The rules of
 *  `web/address.rs` and `hosts` in the desktop app. */
object Address {
    /** An address, or a search for the words. Null for nothing typed. */
    fun of(typed: String, engine: SearchEngine = SearchEngine.GOOGLE): String? {
        val text = typed.trim()
        if (text.isEmpty()) return null
        if (text.startsWith("http://", true) || text.startsWith("https://", true)) {
            text.toHttpUrlOrNull()?.let { return it.toString() }
        }
        if (text.none { it.isWhitespace() }) {
            val authority = text.split('/', '?', '#', limit = 2)[0]
            val name = if (authority.startsWith("[")) authority.substringBefore(']') + "]" else authority.substringBefore(':')
            val port = authority.removePrefix(name)
            val local = name.equals("localhost", true) || isIp(name) || (isHomeName(name) && name.contains('.')) || (name.isNotEmpty() && port.length > 1 && port.drop(1).all(Char::isDigit))
            val dotted = name.contains('.') && !name.endsWith('.') && !name.startsWith('.') && '@' !in authority
            if (local || dotted) ("${if (local) "http" else "https"}://$text").toHttpUrlOrNull()?.let { return it.toString() }
        }
        return engine.url + java.net.URLEncoder.encode(text, "UTF-8")
    }

    /** The words of a search with one of the engines, to show and edit them instead of its address. */
    fun searched(url: String?): String? {
        val u = url?.toHttpUrlOrNull() ?: return null
        for (e in SearchEngine.entries) {
            val of = e.url.toHttpUrlOrNull() ?: continue
            if (u.host == of.host && u.encodedPath == of.encodedPath) return u.queryParameter(of.queryParameterNames.first())?.takeIf { it.isNotBlank() }
        }
        return null
    }

    fun host(url: String?): String? = url?.toHttpUrlOrNull()?.host

    /** How a site is called: its name without `www.`, and its port at home, where each port is
     *  another service. */
    fun name(url: String?): String {
        val u = url?.toHttpUrlOrNull() ?: return ""
        val port = if (u.port != HttpUrl.defaultPort(u.scheme)) ":${u.port}" else ""
        return u.host.removePrefix("www.") + port
    }

    /** The site an answer is kept for: `https://maps.example.org`. */
    fun site(url: String?): String? {
        val u = url?.toHttpUrlOrNull() ?: return null
        val host = if (':' in u.host) "[${u.host}]" else u.host
        return "${u.scheme}://$host" + if (u.port != HttpUrl.defaultPort(u.scheme)) ":${u.port}" else ""
    }

    fun secure(url: String?): Boolean = url?.startsWith("https:", true) == true

    private val V4 = Regex("""(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})""")

    private fun v4(name: String): List<Int>? = V4.matchEntire(name)?.groupValues?.drop(1)?.map { it.toInt() }?.takeIf { p -> p.all { it <= 255 } }

    private fun isIp(name: String): Boolean = v4(name) != null || (name.startsWith("[") && name.endsWith("]"))

    private val HOME_ENDS = listOf(".local", ".lan", ".home", ".internal", ".localdomain", ".localhost", ".home.arpa")

    private fun isHomeName(name: String): Boolean = name.equals("localhost", true) || HOME_ENDS.any { name.endsWith(it, true) }

    /** Something at home and not on the internet: a private address, a name with no dot, or one
     *  that only a home network gives out. */
    fun isHome(host: String?): Boolean {
        val h = host?.trim('[', ']')?.lowercase() ?: return false
        if (h.isEmpty()) return false
        v4(h)?.let { (a, b) -> return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 169 && b == 254) || (a == 100 && b in 64..127) }
        if (':' in h) return h == "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe8") || h.startsWith("fe9") || h.startsWith("fea") || h.startsWith("feb")
        return '.' !in h || isHomeName(h)
    }

    /** Whether the page may be kept in History and offered again: ordinary web pages only. */
    fun ordinary(url: String?): Boolean = url?.toHttpUrlOrNull() != null
}
