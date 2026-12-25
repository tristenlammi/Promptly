package org.promptly.sync.browser

import android.content.ContentProviderClient
import android.database.ContentObserver
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.promptly.sync.browser.core.Mark
import org.promptly.sync.browser.core.MarkTree
import org.promptly.sync.passwords.browser.VaultLink

/** The bookmarks from the vault, while it is open. They live there and nowhere else: this process
 *  has them in memory only, and drops them when the vault locks. */
object Marks {
    enum class State { UNKNOWN, NONE, LOCKED, OPEN }

    var state by mutableStateOf(State.UNKNOWN)
        private set
    var tree by mutableStateOf(MarkTree.NONE)
        private set

    fun of(url: String?): Mark? = tree.of(url)

    /** A line of its own: the vault may take a moment, and history and tabs don't wait for it. */
    private val line = java.util.concurrent.Executors.newSingleThreadExecutor { Thread(it, "marks").apply { isDaemon = true } }
    private fun io(work: () -> Unit) = line.execute { runCatching(work) }

    private var link: ContentProviderClient? = null
    private val watch = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) = read()
    }

    /** The browser is on the screen. Holding the line keeps the vault's process, and so an open
     *  vault, from being tidied away under it. */
    fun begin() {
        if (link != null) return
        val r = Browser.app.contentResolver
        r.registerContentObserver(VaultLink.uri(Browser.app), true, watch)
        io {
            val c = r.acquireUnstableContentProviderClient(VaultLink.uri(Browser.app))
            Browser.ui {
                link = c
                read(fresh = true)
            }
        }
    }

    fun end() {
        val c = link ?: return
        link = null
        Browser.app.contentResolver.unregisterContentObserver(watch)
        io {
            ask(VaultLink.LEFT)
            c.close()
        }
    }

    fun touch() = io { ask(VaultLink.TOUCH) }

    private fun ask(what: String, with: Bundle? = null): Bundle? =
        runCatching { Browser.app.contentResolver.call(VaultLink.uri(Browser.app), what, null, with) }.onFailure { Log.w(Browser.TAG, "the vault didn't answer: ${it.javaClass.simpleName}") }.getOrNull()

    fun read(fresh: Boolean = false, then: () -> Unit = {}) = io {
        val now = when (ask(VaultLink.STATE)?.getInt(VaultLink.STATE)) {
            VaultLink.NONE -> State.NONE
            VaultLink.LOCKED -> State.LOCKED
            VaultLink.OPEN -> State.OPEN
            else -> State.UNKNOWN
        }
        val all = if (now == State.OPEN) MarkTree(load()) else MarkTree.NONE
        if (fresh && now == State.OPEN) ask(VaultLink.FRESH)
        Browser.ui {
            state = now
            tree = all
            then()
        }
    }

    private fun load(): List<Mark> = runCatching {
        Browser.app.contentResolver.query(VaultLink.uri(Browser.app), null, null, null, null)?.use { c ->
            ArrayList<Mark>(c.count).apply {
                while (c.moveToNext()) add(Mark(c.getString(0), c.getString(1) ?: MarkTree.OTHER, c.getString(2).orEmpty(), c.getString(3), c.getDouble(4)))
            }
        }
    }.getOrNull().orEmpty()

    private fun write(what: String, fill: Bundle.() -> Unit, then: (String?) -> Unit = {}) = io {
        val r = ask(VaultLink.WRITE, Bundle().apply { putString("do", what); fill() })
        val error = if (r == null) "Your vault didn't answer." else r.getString("error")
        Browser.ui {
            if (error != null) Browser.screen?.say(error)
            then(if (error == null) r!!.getString("id") else null)
        }
    }

    fun add(parent: String, title: String, url: String?, then: (String?) -> Unit = {}) = write("add", {
        putString("parent", parent); putString("title", title); putString("url", url); putDouble("pos", tree.end(parent))
    }, then)

    fun edit(m: Mark, title: String, url: String?, parent: String, then: (String?) -> Unit = {}) = write("edit", {
        putString("id", m.id); putString("title", title); if (url != null) putString("url", url)
        if (parent != m.parent) { putString("parent", parent); putDouble("pos", tree.end(parent)) }
    }, then)

    /** With all that is in it. It can be had back for as long as the line about it is there, and for
     *  30 days from Passwords on a computer. */
    fun remove(m: Mark) {
        val ids = tree.whole(m.id).map { it.id }.toTypedArray()
        val pages = tree.whole(m.id).count { !it.folder }
        write("remove", { putStringArray("ids", ids) }) { ok ->
            if (ok == null) return@write
            val text = if (!m.folder) "Bookmark removed" else if (pages == 0) "Folder removed" else "Folder removed, with $pages ${if (pages == 1) "bookmark" else "bookmarks"}"
            Browser.screen?.say(text, "Undo") { write("restore", { putStringArray("ids", ids) }) }
        }
    }
}
