// What Promptly's own browser may ask the vault for. The browser runs in a process of its own,
// with web pages in it, so it never holds the vault: it asks here, and gets bookmarks and nothing
// else but the tabs of the person's own devices (TabPost). No password, no passkey and no key can
// come out this way (D180). Logins reach a page only
// through autofill and Credential Manager, as in any other browser.
package org.promptly.sync.passwords.browser

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.newBody
import org.promptly.sync.passwords.ui.withSession
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class VaultLink : ContentProvider() {
    override fun onCreate() = true

    /** Not exported, so no other app gets here. This is for the day someone changes that by mistake. */
    private fun ours() {
        if (Binder.getCallingUid() != Process.myUid()) throw SecurityException("Not for other apps")
        val c = context!!
        Pw.init(c)
        Pw.lockIfExpired()
        follow(c)
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, args: Array<out String>?, order: String?): Cursor {
        ours()
        if (uri.pathSegments.firstOrNull() == "tabs") return TabPost.query(context!!, uri.pathSegments.getOrNull(1)) ?: MatrixCursor(arrayOf("none"))
        val out = MatrixCursor(arrayOf("id", "parent", "title", "url", "pos"))
        val c = open() ?: return out
        for (i in marks(c)) {
            val b = i.body["bookmark"] as? JsonObject ?: continue
            out.addRow(arrayOf<Any?>(i.id, b.text("parent"), i.body.title, b.text("url"), (b["pos"] as? JsonPrimitive)?.doubleOrNull ?: 0.0))
        }
        return out
    }

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        ours()
        val x = extras ?: Bundle()
        return try {
            when (method) {
                STATE -> Bundle().apply { putInt(STATE, stand()) }
                // The bookmarks are being used, and that is use of the vault. Only having the browser open isn't.
                TOUCH -> Bundle().also { Pw.touch() }
                FRESH -> Bundle().also { sync(0, atMostEvery = 60_000) }
                // Off the screen: "Lock after: Leaving" counts for this app of ours as for the others.
                LEFT -> Bundle().also { Pw.onBackgrounded() }
                WRITE -> Bundle().apply { putString("id", write(x)) }
                else -> TabPost.call(context!!, method, x) ?: Bundle()
            }
        } catch (e: IllegalStateException) {
            // Locked in between, or an item that is gone: the browser reads again and shows how it is.
            Bundle().apply { putString("error", e.message ?: "That didn't work.") }
        }
    }

    private fun write(x: Bundle): String {
        val c = open() ?: throw IllegalStateException("Your vault is locked.")
        val ids = x.getStringArray("ids").orEmpty()
        val id = x.getString("id")
        val done = when (x.getString("do")) {
            "add" -> {
                val url = x.getString("url")
                c.saveNew(c.personalVaultId(), newBody("bookmark", title(x), "bookmark" to place(x.getString("parent")!!, x.getDouble("pos"), url))).id
            }
            "edit" -> {
                val had = mine(c, id!!)
                val was = had.body["bookmark"] as JsonObject
                val now = place(x.getString("parent") ?: was.text("parent")!!, if (x.containsKey("pos")) x.getDouble("pos") else (was["pos"] as? JsonPrimitive)?.doubleOrNull ?: 0.0, if (was["url"] == null) null else x.getString("url") ?: was.text("url"))
                c.update(id, had.body.with("title" to JsonPrimitive(title(x)), "bookmark" to now, "conflicts" to null)).id
            }
            "remove" -> many(c) { ids.forEach { c.trashItem(mine(c, it).id) } }
            "restore" -> many(c) { ids.forEach { c.restoreItem(mine(c, it, gone = true).id) } }
            else -> throw IllegalStateException("Nothing to do")
        }
        Pw.touch()
        sync(600)
        return done
    }

    /** A folder of hundreds: who listens hears of it once, not after each. */
    private fun many(c: VaultClient, run: () -> Unit): String = synchronized(c) {
        val heard = c.onChange
        c.onChange = null
        try {
            run()
        } finally {
            c.onChange = heard
            heard?.invoke()
        }
        ""
    }

    private fun title(x: Bundle) = x.getString("title").orEmpty().take(MAX_TITLE)

    private fun place(parent: String, pos: Double, url: String?): JsonObject {
        // As BookmarkSync's own rule (frontend/src/passwords/core/bookmarks.ts): web addresses only.
        check(url == null || url.length <= MAX_URL && (url.startsWith("https://") || url.startsWith("http://"))) { "Only web pages can be bookmarked." }
        return buildJsonObject {
            put("parent", parent)
            if (pos % 1.0 == 0.0) put("pos", pos.toLong()) else put("pos", pos)
            if (url != null) put("url", url)
        }
    }

    private fun mine(c: VaultClient, id: String, gone: Boolean = false): Item =
        c.get(id)?.takeIf { it.body.kind == "bookmark" && it.vaultId == c.personalVaultId() && it.deleted == gone } ?: throw IllegalStateException("That bookmark is gone.")

    /** Only the person's own vault: whoever can write to a shared one could plant bookmarks here. */
    private fun marks(c: VaultClient): List<Item> {
        val vault = runCatching { c.personalVaultId() }.getOrNull() ?: return emptyList()
        return c.allItems(includeSystem = true).filter { it.body.kind == "bookmark" && it.vaultId == vault }
    }

    private fun open(): VaultClient? = if (Pw.unlocked) Pw.client() else null

    private fun stand(): Int = when {
        !Pw.connected || Pw.client()?.keeper?.has() != true -> NONE
        Pw.unlocked -> OPEN
        else -> LOCKED
    }

    private fun JsonObject.text(k: String) = (this[k] as? JsonPrimitive)?.contentOrNull

    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, args: Array<out String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?) = 0

    companion object {
        const val STATE = "state"
        const val TOUCH = "touch"
        const val FRESH = "fresh"
        const val LEFT = "left"
        const val WRITE = "write"
        const val NONE = 1
        const val LOCKED = 2
        const val OPEN = 3
        private const val MAX_TITLE = 2048
        private const val MAX_URL = 16384

        fun uri(c: Context): Uri = Uri.parse("content://${c.packageName}.vaultlink/marks")

        private val worker = Executors.newSingleThreadScheduledExecutor { Thread(it, "pw-browser").apply { isDaemon = true } }
        private var last = 0L
        private var following = false

        private fun sync(after: Long, atMostEvery: Long = 0) = worker.schedule({
            val c = Pw.client()
            if (c == null || !Pw.unlocked || atMostEvery > 0 && SystemClock.elapsedRealtime() - last < atMostEvery) return@schedule
            // Offline is fine: it is saved here, and goes along with the next one.
            runCatching { withSession(c) { c.sync() } }
            last = SystemClock.elapsedRealtime()
        }, after, TimeUnit.MILLISECONDS)

        /** Tells the browser when something in the vault, or its lock, changed. */
        @OptIn(FlowPreview::class)
        @Synchronized
        private fun follow(context: Context) {
            if (following) return
            following = true
            val app = context.applicationContext
            CoroutineScope(Dispatchers.Default).launch {
                combine(Pw.version, Pw.unlockedFlow) { v, open -> v to open }.debounce(120).collect { app.contentResolver.notifyChange(uri(app), null) }
            }
        }
    }
}
