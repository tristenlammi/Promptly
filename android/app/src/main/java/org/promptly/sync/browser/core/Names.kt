package org.promptly.sync.browser.core

import java.net.URLDecoder

/** What a download is called. The name comes from a web page, so it can't pick a folder, hide
 *  what it is, or be too long for the phone. */
object Names {
    fun of(disposition: String?, url: String, mime: String?, ext: (String) -> String?): String {
        val raw = fromHeader(disposition) ?: url.takeIf { it.startsWith("http", true) }?.substringBefore('#')?.substringBefore('?')?.substringAfter("://")?.substringAfterLast('/', "")?.let(::decode)
        var name = clean(raw ?: "")
        if (name.isEmpty()) name = "download"
        if ('.' !in name.drop(1)) mime?.substringBefore(';')?.trim()?.let(ext)?.let { name += ".$it" }
        return name
    }

    private fun decode(s: String) = runCatching { URLDecoder.decode(s.replace("+", "%2B"), "UTF-8") }.getOrDefault(s)

    private fun fromHeader(h: String?): String? {
        if (h == null) return null
        Regex("""filename\*\s*=\s*([\w-]+)'[^']*'([^;]+)""", RegexOption.IGNORE_CASE).find(h)?.let { m ->
            runCatching { return URLDecoder.decode(m.groupValues[2].trim().trim('"').replace("+", "%2B"), m.groupValues[1]) }
        }
        Regex("""filename\s*=\s*"((?:\\.|[^"\\])*)"""", RegexOption.IGNORE_CASE).find(h)?.let { return it.groupValues[1].replace(Regex("""\\(.)"""), "$1") }
        return Regex("""filename\s*=\s*([^;\s]+)""", RegexOption.IGNORE_CASE).find(h)?.groupValues?.get(1)
    }

    fun clean(name: String): String {
        // The marks that write text backwards make "gpj.exe" look like "exe.jpg".
        val plain = name.substringAfterLast('/').substringAfterLast('\\')
            .filter { it >= ' ' && it != '\u007f' && it !in "\"*:<>?|" && it !in '\u202a'..'\u202e' && it !in '\u2066'..'\u2069' && it != '\u200e' && it != '\u200f' }
            .trim().trimStart('.').trimEnd('.', ' ')
        if (plain.length <= MOST) return plain
        val ext = plain.substringAfterLast('.', "").takeIf { it.length in 1..10 }
        return if (ext == null) plain.take(MOST) else plain.take(MOST - ext.length - 1) + "." + ext
    }

    /** What a site calls itself, out of a page's title: "Planting guide | Garden" is "Garden" on
     *  garden.example. A page that never says it goes by the first part of its title. */
    fun site(title: String, url: String): String {
        val host = Address.name(url)
        val parts = title.split(Regex("""\s+[|·•–—-]\s+|:\s+""")).map { it.trim() }.filter { it.isNotEmpty() }
        if (parts.isEmpty()) return host
        fun plain(s: String) = s.lowercase().filter { it.isLetterOrDigit() }
        val labels = host.substringBefore(':').split('.').map(::plain).filter { it.length > 1 }
        return parts.firstOrNull { p -> plain(p).let { it.isNotEmpty() && (it in labels || labels.any { l -> l.length > 3 && (it.startsWith(l) || l.startsWith(it) && it.length > 3) }) } } ?: parts.first()
    }

    private const val MOST = 120
}
