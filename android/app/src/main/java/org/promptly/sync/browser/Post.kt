package org.promptly.sync.browser

import android.database.ContentObserver
import android.database.Cursor
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.promptly.sync.browser.core.Address
import org.promptly.sync.passwords.browser.TabPost
import org.promptly.sync.passwords.browser.VaultLink
import java.util.concurrent.Executors

/** Tabs between the person's own devices, as the browser sees them. The key and the server are the
 *  main process's business (passwords/browser/TabPost.kt): here come only addresses and titles. */
object Post {
    class Device(val id: String, val name: String, val computer: Boolean, val seen: String?)
    class Waiting(val id: String, val from: String, val at: Long, val told: Boolean, val pages: List<Page>)
    class Page(val url: String, val title: String, val pinned: Boolean = false, val group: String? = null, val colour: Int = 0) {
        val name get() = title.ifEmpty { Address.name(url) }
    }
    class Other(val id: String, val name: String, val at: Long, val left: Int, val pages: List<Page>)

    enum class State { UNKNOWN, READY, VAULT, ABSENT }

    var state by mutableStateOf(State.UNKNOWN)
        private set
    var waiting by mutableStateOf<List<Waiting>>(emptyList())
        private set

    private val line = Executors.newSingleThreadExecutor { Thread(it, "post").apply { isDaemon = true } }
    private fun io(work: () -> Unit) = line.execute { runCatching(work) }
    private var on = false
    private val watch = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) = read()
    }

    fun begin() {
        if (on) return
        on = true
        Browser.app.contentResolver.registerContentObserver(TabPost.uri(Browser.app), true, watch)
        io { ask("tabs-here", Bundle().apply { putBoolean("on", true) }) }
        read()
    }

    fun end() {
        if (!on) return
        on = false
        Browser.app.contentResolver.unregisterContentObserver(watch)
        io { ask("tabs-here", Bundle().apply { putBoolean("on", false) }) }
    }

    private fun ask(what: String, with: Bundle? = null): Bundle? = runCatching { Browser.app.contentResolver.call(VaultLink.uri(Browser.app), what, null, with) }.getOrNull()

    /** Null: the server can't be asked now. */
    private fun <T> rows(what: String, each: (Cursor) -> T): List<T>? = runCatching {
        Browser.app.contentResolver.query(Uri.withAppendedPath(TabPost.uri(Browser.app), what), null, null, null, null)?.use { c ->
            if (c.columnNames.firstOrNull() == "none") null else ArrayList<T>(c.count).apply { while (c.moveToNext()) add(each(c)) }
        }
    }.getOrNull()

    private fun read() = io {
        val now = when (ask("tabs-state")?.getInt("state")) {
            TabPost.READY -> State.READY
            TabPost.VAULT -> State.VAULT
            TabPost.ABSENT -> State.ABSENT
            else -> State.UNKNOWN
        }
        val all = rows("waiting") { listOf(it.getString(0), it.getString(1), it.getLong(2), it.getInt(3), it.getString(4), it.getString(5)) }.orEmpty()
            .groupBy { it[0] as String }.map { (id, r) -> Waiting(id, r[0][1] as String, r[0][2] as Long, r[0][3] == 1, r.map { Page(it[4] as String, it[5] as String) }) }.sortedByDescending { it.at }
        Browser.ui {
            state = now
            waiting = all
            val new = all.filter { !it.told }
            // It came while the browser was on the screen: said here, once.
            if (new.isNotEmpty() && Browser.screen != null) {
                val w = new.first()
                val n = new.sumOf { it.pages.size }
                Browser.screen?.say(if (n == 1) "A tab from ${w.from}" else "$n tabs from ${w.from}", "Open") { new.forEach { take(it.id) {} } }
                io { ask("tabs-told") }
            }
        }
    }

    /** Opens what [id] holds. [need]: the vault has to be opened for it first. */
    fun take(id: String, need: () -> Unit) = io {
        val r = ask("tabs-take", Bundle().apply { putString("id", id) })
        val urls = r?.getStringArray("urls").orEmpty()
        Browser.ui {
            when {
                urls.isNotEmpty() -> open(urls.toList())
                r?.getInt("state") == TabPost.VAULT -> need()
                else -> Browser.screen?.say("That tab was opened already, or can't be fetched now")
            }
        }
    }

    /** Checked again here, whoever it came from: a page of the web and nothing else. */
    fun open(urls: List<String>) {
        val good = urls.filter { Address.ordinary(it) }
        good.forEachIndexed { i, u ->
            val t = Browser.book.tab
            if (i == 0 && t != null && t.url == null && !t.private) Browser.go(u) else Browser.open(u, private = false, behind = i > 0)
        }
        Browser.screen?.closeRooms()
        if (good.size > 1) Browser.screen?.say("Opened ${good.size} tabs")
    }

    fun devices(then: (List<Device>?) -> Unit) = io {
        val all = rows("devices") { Device(it.getString(0), it.getString(1), it.getString(2) == "computer", it.getString(3)) }
        Browser.ui { then(all) }
    }

    fun others(then: (List<Other>?) -> Unit) = io {
        val all = rows("open") {
            val page = Page(it.getString(3), it.getString(4), it.getInt(5) == 1, it.getString(6), (it.getString(7)?.toIntOrNull() ?: 1).coerceIn(1, 6) - 1)
            Triple(it.getString(0), page, Other(it.getString(0), it.getString(1), it.getLong(2), it.getInt(8), emptyList()))
        }?.groupBy { it.first }?.values?.map { r -> r[0].third.run { Other(id, name, at, left, r.map { it.second }) } }
        Browser.ui { then(all) }
    }

    fun send(to: Device, tabs: List<Page>) = io {
        val r = ask("tabs-send", Bundle().apply {
            putString("target", to.id)
            putString("name", to.name)
            putStringArray("urls", tabs.map { it.url }.toTypedArray())
            putStringArray("titles", tabs.map { it.title }.toTypedArray())
        })
        Browser.ui { Browser.screen?.say(if (r == null) "That didn't work." else r.getString("say") ?: if (tabs.size == 1) "Sent to ${to.name}" else "Sent ${tabs.size} tabs to ${to.name}") }
    }
}
