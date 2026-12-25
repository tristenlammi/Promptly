package org.promptly.sync.browser.core

/** A bookmark, or a folder of them (no address). [parent] is another one's id, or a root. */
data class Mark(val id: String, val parent: String, val title: String, val address: String?, val pos: Double) {
    val url: String get() = address ?: ""
    val folder: Boolean get() = address == null
}

/** The bookmarks in their folders. The same rules as on the computer (passwords/BOOKMARKS.md):
 *  what has lost its folder, or lies in a circle, shows under "Other bookmarks". */
class MarkTree(raw: List<Mark>) {
    private val byId: Map<String, Mark>
    private val kids: Map<String, List<Mark>>
    private val byUrl: Map<String, Mark>

    init {
        val all = raw.filter { it.address == null || Address.ordinary(it.address) }.associateBy { it.id }
        val good = HashSet<String>()
        fun reaches(m: Mark): Boolean {
            val seen = ArrayList<String>()
            var at: Mark = m
            while (true) {
                if (at.id in good) break
                if (at.id in seen || seen.size > DEEP) return false
                seen += at.id
                if (isRoot(at.parent)) break
                at = all[at.parent]?.takeIf { it.folder } ?: return false
            }
            good += seen
            return true
        }
        byId = all.mapValues { (_, m) -> if (reaches(m)) m else m.copy(parent = OTHER).also { good += it.id } }
        kids = byId.values.groupBy { it.parent }.mapValues { (_, l) -> l.sortedWith(compareBy({ it.pos }, { it.id })) }
        byUrl = byId.values.filter { !it.folder }.associateBy { it.url }
    }

    val pages: List<Mark> = byId.values.filter { !it.folder }
    val empty: Boolean get() = byId.isEmpty()

    operator fun get(id: String): Mark? = byId[id]
    fun of(url: String?): Mark? = url?.let { byUrl[it] }
    fun inside(parent: String): List<Mark> = kids[parent].orEmpty()
    fun name(folder: String): String = ROOTS[folder] ?: byId[folder]?.title?.ifEmpty { "Folder" } ?: ROOTS.getValue(OTHER)

    /** The roots worth showing: the bar always, the others when there is something in them. */
    fun roots(): List<String> = ROOTS.keys.filter { it != BAR && inside(it).isNotEmpty() }

    /** It and everything in it. */
    fun whole(id: String): List<Mark> {
        val out = ArrayList<Mark>()
        val next = ArrayDeque(listOfNotNull(byId[id]))
        while (next.isNotEmpty()) next.removeFirst().let { m ->
            out += m
            if (m.folder) next += inside(m.id)
        }
        return out
    }

    /** Every folder something can be put in, with how deep it lies. Not [except] or what is in it. */
    fun folders(except: String? = null): List<Pair<String, Int>> {
        val out = ArrayList<Pair<String, Int>>()
        fun walk(at: String, deep: Int) {
            out += at to deep
            for (m in inside(at)) if (m.folder && m.id != except) walk(m.id, deep + 1)
        }
        for (r in ROOTS.keys) if (r == BAR || r == OTHER || inside(r).isNotEmpty()) walk(r, 0)
        return out
    }

    /** The place after the last one in a folder. */
    fun end(parent: String): Double = (inside(parent).lastOrNull()?.pos ?: 0.0) + GAP

    fun find(words: String): List<Mark> {
        val w = words.lowercase().split(' ').filter { it.isNotEmpty() }
        return pages.filter { m -> w.all { it in m.title.lowercase() || it in m.url.lowercase() } }.sortedBy { it.title.lowercase() }
    }

    companion object {
        const val BAR = "root:bar"
        const val OTHER = "root:other"
        private const val GAP = 1024.0
        private const val DEEP = 64
        private val ROOTS = linkedMapOf(BAR to "Bookmarks bar", OTHER to "Other bookmarks", "root:menu" to "Bookmarks menu", "root:mobile" to "Mobile bookmarks")
        fun isRoot(s: String) = s in ROOTS
        val NONE = MarkTree(emptyList())
    }
}
