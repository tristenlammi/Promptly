package org.promptly.sync.browser.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/** One tab, as it is kept. A tab with no address is a new one, showing the start page. */
data class Tab(
    val id: Long,
    val url: String? = null,
    val title: String = "",
    val private: Boolean = false,
    val pinned: Boolean = false,
    val group: Int? = null,
    /** The tab a link in it opened this one: closing this goes back there. */
    val opener: Long? = null,
    /** When it was last looked at. */
    val seen: Long = 0,
    val desktop: Boolean = false,
)

data class Group(val id: Int, val name: String, val color: Int)

/** A tab that was closed, and where it was. */
data class Closed(val tab: Tab, val at: Int, val group: Group?, val state: String? = null)

/** All tabs, in the order they are shown: pinned ones first, and a group's side by side. Every
 *  change gives a new book, so what is on the screen, what is written to disk and "Undo" can't
 *  step on each other. Private tabs are in it too, but [toJson] leaves them out. */
data class TabBook(
    val tabs: List<Tab> = emptyList(),
    val groups: List<Group> = emptyList(),
    val current: Long? = null,
    val closed: List<Closed> = emptyList(),
    val next: Long = 1,
) {
    val tab: Tab? get() = tabs.firstOrNull { it.id == current }

    fun find(id: Long?): Tab? = tabs.firstOrNull { it.id == id }

    fun side(private: Boolean): List<Tab> = tabs.filter { it.private == private }

    fun edit(id: Long, change: (Tab) -> Tab): TabBook = copy(tabs = tabs.map { if (it.id == id) change(it) else it })

    /** A new tab: beside the one whose link opened it (after others it opened), else at the end. */
    fun add(url: String?, now: Long, private: Boolean = false, opener: Long? = null, select: Boolean = true): TabBook {
        val from = find(opener)?.takeIf { it.private == private }
        val new = Tab(next, url, private = private, opener = from?.id, seen = now, group = from?.group)
        val at = if (from == null) tabs.size else {
            var i = tabs.indexOf(from) + 1
            while (i < tabs.size && (tabs[i].opener == from.id || tabs[i].pinned) && tabs[i].private == private) i++
            i
        }
        return copy(tabs = tabs.toMutableList().apply { add(at, new) }, next = next + 1, current = if (select) new.id else current).tidy()
    }

    fun select(id: Long, now: Long): TabBook = if (find(id) == null) this else copy(current = id).edit(id) { it.copy(seen = now) }

    /** Closes a tab. If it was the one in front, the next is the one it came from, else its
     *  neighbour on the same side (private tabs never lead to ordinary ones by themselves). */
    fun close(id: Long, state: String? = null): TabBook {
        val tab = find(id) ?: return this
        val at = tabs.indexOf(tab)
        val left = tabs - tab
        val front = if (current != id) current else {
            val same = left.filter { it.private == tab.private }
            same.firstOrNull { it.id == tab.opener }?.id
                ?: (left.drop(at).firstOrNull { it.private == tab.private } ?: left.take(at).lastOrNull { it.private == tab.private })?.id
        }
        val kept = if (tab.private || tab.url == null) closed else (listOf(Closed(tab, at, groups.firstOrNull { it.id == tab.group }, state)) + closed).take(KEEP_CLOSED)
        return copy(tabs = left, current = front, closed = kept).tidy()
    }

    /** The last closed one back where it was. */
    fun reopen(now: Long, id: Long? = null): Pair<TabBook, Closed>? {
        val back = (if (id == null) closed.firstOrNull() else closed.firstOrNull { it.tab.id == id }) ?: return null
        val groups = if (back.group != null && groups.none { it.id == back.group.id }) groups + back.group else groups
        val tab = back.tab.copy(seen = now, opener = back.tab.opener?.takeIf { find(it) != null })
        val list = tabs.toMutableList().apply { add(minOf(back.at, size), tab) }
        return copy(tabs = list, groups = groups, closed = closed - back, current = tab.id).tidy() to back
    }

    fun pin(id: Long, on: Boolean): TabBook = edit(id) { it.copy(pinned = on, group = if (on) null else it.group) }.tidy()

    fun move(id: Long, before: Long?): TabBook {
        val tab = find(id) ?: return this
        val rest = tabs - tab
        val at = if (before == null) rest.size else rest.indexOfFirst { it.id == before }.takeIf { it >= 0 } ?: rest.size
        return copy(tabs = rest.toMutableList().apply { add(at, tab) }).tidy()
    }

    /** Puts tabs in a new group, or in one there is. */
    fun group(ids: List<Long>, into: Int? = null, name: String = ""): TabBook {
        if (ids.isEmpty()) return this
        val id = into ?: ((groups.maxOfOrNull { it.id } ?: 0) + 1)
        val all = if (groups.any { it.id == id }) groups else groups + Group(id, name, (id - 1) % GROUP_COLORS)
        return copy(groups = all, tabs = tabs.map { if (it.id in ids) it.copy(group = id, pinned = false) else it }).tidy()
    }

    fun ungroup(id: Long): TabBook = edit(id) { it.copy(group = null) }.tidy()

    fun rename(group: Int, name: String): TabBook = copy(groups = groups.map { if (it.id == group) it.copy(name = name.take(60)) else it })

    fun paint(group: Int, color: Int): TabBook = copy(groups = groups.map { if (it.id == group) it.copy(color = color) else it })

    /** Pinned first, a group's tabs together where its first one is, no empty groups. */
    private fun tidy(): TabBook {
        val out = ArrayList<Tab>(tabs.size)
        val done = HashSet<Pair<Int, Boolean>>()
        for (t in tabs.filter { it.pinned } + tabs.filter { !it.pinned }) {
            val g = t.group
            if (g == null) out += t
            else if (done.add(g to t.private)) out += tabs.filter { it.group == g && it.private == t.private && !it.pinned }
        }
        val used = tabs.mapNotNullTo(HashSet()) { it.group }
        return copy(tabs = out, groups = groups.filter { it.id in used })
    }

    /** The tab beside the one in front, for a swipe over the address bar. */
    fun beside(step: Int): Tab? {
        val t = tab ?: return null
        val list = side(t.private)
        return list.getOrNull(list.indexOfFirst { it.id == t.id } + step)
    }

    fun toJson(): String {
        val keep = tabs.filter { !it.private }
        val used = keep.mapNotNullTo(HashSet()) { it.group }
        return JsonObject(mapOf(
            "v" to JsonPrimitive(1),
            "next" to JsonPrimitive(next),
            "current" to (current?.takeIf { c -> keep.any { it.id == c } }?.let { JsonPrimitive(it) } ?: JsonNull),
            "groups" to JsonArray(groups.filter { it.id in used }.map(::groupJson)),
            "tabs" to JsonArray(keep.map(::tabJson)),
            "closed" to JsonArray(closed.map { c ->
                JsonObject(mapOf(
                    "tab" to tabJson(c.tab), "at" to JsonPrimitive(c.at),
                    "group" to (c.group?.let(::groupJson) ?: JsonNull), "state" to JsonPrimitive(c.state),
                ))
            }),
        )).toString()
    }

    companion object {
        const val KEEP_CLOSED = 25
        const val GROUP_COLORS = 6

        private fun tabJson(t: Tab) = JsonObject(buildMap {
            put("id", JsonPrimitive(t.id))
            put("url", JsonPrimitive(t.url))
            put("title", JsonPrimitive(t.title.take(300)))
            if (t.pinned) put("pinned", JsonPrimitive(true))
            if (t.group != null) put("group", JsonPrimitive(t.group))
            if (t.opener != null) put("opener", JsonPrimitive(t.opener))
            put("seen", JsonPrimitive(t.seen))
            if (t.desktop) put("desktop", JsonPrimitive(true))
        })

        private fun groupJson(g: Group) = JsonObject(mapOf("id" to JsonPrimitive(g.id), "name" to JsonPrimitive(g.name), "color" to JsonPrimitive(g.color)))

        private fun str(e: JsonElement?) = (e as? JsonPrimitive)?.contentOrNull

        private fun tabOf(e: JsonElement): Tab? = runCatching {
            val o = e.jsonObject
            Tab(
                o["id"]!!.jsonPrimitive.longOrNull!!, str(o["url"]), str(o["title"]) ?: "", false,
                (o["pinned"] as? JsonPrimitive)?.booleanOrNull ?: false, (o["group"] as? JsonPrimitive)?.intOrNull,
                (o["opener"] as? JsonPrimitive)?.longOrNull, (o["seen"] as? JsonPrimitive)?.longOrNull ?: 0,
                (o["desktop"] as? JsonPrimitive)?.booleanOrNull ?: false,
            )
        }.getOrNull()

        private fun groupOf(e: JsonElement?): Group? = runCatching {
            val o = e!!.jsonObject
            Group(o["id"]!!.jsonPrimitive.intOrNull!!, str(o["name"]) ?: "", Math.floorMod((o["color"] as? JsonPrimitive)?.intOrNull ?: 0, GROUP_COLORS))
        }.getOrNull()

        /** What was kept, or an empty book: a file that can't be read never stops the browser. */
        fun fromJson(text: String?): TabBook = runCatching {
            val o = Json.parseToJsonElement(text!!).jsonObject
            val tabs = o["tabs"]!!.jsonArray.mapNotNull(::tabOf).distinctBy { it.id }
            val groups = o["groups"]!!.jsonArray.mapNotNull(::groupOf).distinctBy { it.id }
            val closed = o["closed"]?.jsonArray?.mapNotNull { e ->
                val c = e.jsonObject
                tabOf(c["tab"]!!)?.let { Closed(it, c["at"]?.jsonPrimitive?.intOrNull ?: 0, groupOf(c["group"]), str(c["state"])) }
            } ?: emptyList()
            val known = groups.mapTo(HashSet()) { it.id }
            val current = (o["current"] as? JsonPrimitive)?.longOrNull
            TabBook(
                tabs.map { if (it.group != null && it.group !in known) it.copy(group = null) else it }, groups,
                current?.takeIf { c -> tabs.any { it.id == c } } ?: tabs.maxByOrNull { it.seen }?.id, closed,
                maxOf((o["next"] as? JsonPrimitive)?.longOrNull ?: 1, ((tabs + closed.map { it.tab }).maxOfOrNull { it.id } ?: 0) + 1),
            ).tidy()
        }.getOrDefault(TabBook())
    }
}
