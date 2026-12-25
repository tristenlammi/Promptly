package org.promptly.sync.browser

import org.mozilla.geckoview.GeckoSession
import java.io.File

/** Where each ordinary tab was, one small file for each, so that a tab comes back as it was
 *  after Android stopped the app: back and forward, how far down, what was typed in. */
object States {
    private val waiting = HashMap<Long, GeckoSession.SessionState>()
    private var due = false

    private fun folder() = File(File(Browser.app.filesDir, "browser"), "states").apply { mkdirs() }

    /** On the main thread, often: a page tells this at every scroll. Written now and then. */
    fun keep(id: Long, state: GeckoSession.SessionState) {
        waiting[id] = state
        if (due) return
        due = true
        Browser.later(1500) { write() }
    }

    fun write() {
        due = false
        val now = HashMap(waiting)
        waiting.clear()
        if (now.isEmpty()) return
        Browser.io {
            for ((id, s) in now) {
                val part = File(folder(), "$id.part")
                part.writeText(s.toString() ?: continue)
                part.renameTo(File(folder(), "$id.json"))
            }
        }
    }

    /** Read when the tab is shown, not all of them at the start. */
    fun of(id: Long): GeckoSession.SessionState? = runCatching { GeckoSession.SessionState.fromString(File(folder(), "$id.json").readText()) }.getOrNull()

    fun drop(id: Long) {
        waiting.remove(id)
        Browser.io { File(folder(), "$id.json").delete() }
    }

    fun sweep(ids: Set<Long>) {
        folder().listFiles()?.forEach { f -> if (f.nameWithoutExtension.toLongOrNull() !in ids) f.delete() }
    }
}
