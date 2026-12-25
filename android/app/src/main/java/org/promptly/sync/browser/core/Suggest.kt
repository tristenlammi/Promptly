package org.promptly.sync.browser.core

/** A page the person knows: an open tab, a bookmark, or one from History. */
data class Known(val url: String, val title: String, val from: From, val visits: Int = 0, val last: Long = 0, val tab: Long? = null) {
    enum class From { TAB, MARK, HISTORY }
}

/** What is offered under the address box. It is worked out on the phone from what is already
 *  there: nothing typed leaves it. */
object Suggest {
    fun of(typed: String, known: List<Known>, now: Long, most: Int = 8): List<Known> {
        val words = typed.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()
        val best = LinkedHashMap<String, Pair<Known, Double>>()
        for (k in known) {
            val s = score(words, k, now)
            if (s <= 0) continue
            val key = k.url.substringAfter("://").removePrefix("www.").trimEnd('/')
            val had = best[key]
            if (had == null || s > had.second) best[key] = k to s
        }
        return best.values.sortedByDescending { it.second }.take(most).map { it.first }
    }

    private fun score(words: List<String>, k: Known, now: Long): Double {
        val address = k.url.substringAfter("://").lowercase()
        val host = address.substringBefore('/').removePrefix("www.")
        val title = k.title.lowercase()
        var s = 0.0
        for (w in words) {
            s += when {
                host.startsWith(w) -> 40.0
                starts(host, w) -> 25.0
                title.startsWith(w) -> 24.0
                starts(title, w) -> 18.0
                w.length > 1 && w in address -> 8.0
                w.length > 2 && w in title -> 6.0
                else -> return 0.0
            }
        }
        s /= words.size
        // The front page of a site before the pages in it.
        if (address.substringAfter('/', "").isEmpty()) s += 4
        s += when (k.from) {
            Known.From.TAB -> 7.0
            Known.From.MARK -> 9.0
            Known.From.HISTORY -> 0.0
        }
        s += 5 * Math.log1p(k.visits.toDouble())
        val days = (now - k.last).coerceAtLeast(0) / 86_400_000.0
        if (k.last > 0) s += 8 / (1 + days / 3)
        return s
    }

    private fun starts(text: String, word: String): Boolean {
        var at = text.indexOf(word)
        while (at >= 0) {
            if (at == 0 || !text[at - 1].isLetterOrDigit()) return true
            at = text.indexOf(word, at + 1)
        }
        return false
    }

    /** The site to finish what is being typed with: "exa" gives "example.org". */
    fun finish(typed: String, known: List<Known>): String? {
        val t = typed.lowercase()
        if (t.length < 2 || t.any { it.isWhitespace() || it == '/' }) return null
        return known.asSequence()
            .map { it to it.url.substringAfter("://").substringBefore('/').removePrefix("www.").lowercase() }
            .filter { (_, host) -> host.startsWith(t) && host.length > t.length }
            .maxByOrNull { (k, _) -> k.visits + if (k.from == Known.From.MARK) 3 else 0 }?.second
    }
}
