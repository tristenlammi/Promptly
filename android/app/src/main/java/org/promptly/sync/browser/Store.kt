package org.promptly.sync.browser

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.promptly.sync.browser.core.Ask
import org.promptly.sync.browser.core.Known

data class Visit(val url: String, val title: String, val at: Long, val visits: Int)

data class Saved(
    val id: Long, val name: String, val from: String, val mime: String?, val size: Long, val got: Long,
    val state: State, val uri: String?, val at: Long,
) {
    enum class State { RUNNING, DONE, FAILED, STOPPED }
}

/** History, downloads and sites' own answers, in the app's private folder and in no backup.
 *  Private tabs never get here. Everything in it is called off the main thread. */
class Store(context: Context) : SQLiteOpenHelper(context.applicationContext, "browser.db", null, 1) {
    override fun onConfigure(db: SQLiteDatabase) {
        db.enableWriteAheadLogging()
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE history (url TEXT PRIMARY KEY, title TEXT NOT NULL, visits INTEGER NOT NULL, last INTEGER NOT NULL)")
        db.execSQL("CREATE INDEX history_last ON history (last)")
        db.execSQL("CREATE TABLE downloads (id INTEGER PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, mime TEXT, size INTEGER NOT NULL, got INTEGER NOT NULL, state TEXT NOT NULL, uri TEXT, at INTEGER NOT NULL)")
        db.execSQL("CREATE TABLE answers (site TEXT NOT NULL, ask TEXT NOT NULL, yes INTEGER NOT NULL, PRIMARY KEY (site, ask))")
        db.execSQL("CREATE TABLE open_sites (site TEXT PRIMARY KEY)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    private fun <T> Cursor.all(read: (Cursor) -> T): List<T> = use { buildList { while (it.moveToNext()) add(read(it)) } }

    // ---- History

    fun visited(url: String, title: String, at: Long) {
        // Android 10's SQLite has no "insert or else update" yet.
        val db = writableDatabase
        db.insertWithOnConflict("history", null, ContentValues().apply { put("url", url); put("title", title); put("visits", 0); put("last", at) }, SQLiteDatabase.CONFLICT_IGNORE)
        db.execSQL("UPDATE history SET visits = visits + 1, last = ?, title = CASE WHEN ? = '' THEN title ELSE ? END WHERE url = ?", arrayOf<Any>(at, title, title, url))
    }

    fun titled(url: String, title: String) {
        writableDatabase.execSQL("UPDATE history SET title = ? WHERE url = ?", arrayOf<Any>(title, url))
    }

    fun history(words: String = "", most: Int = 500, before: Long = Long.MAX_VALUE): List<Visit> {
        val like = "%" + words.trim().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        return readableDatabase.rawQuery(
            "SELECT url, title, last, visits FROM history WHERE last < ? AND (url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\') ORDER BY last DESC LIMIT $most",
            arrayOf(before.toString(), like, like),
        ).all { Visit(it.getString(0), it.getString(1), it.getLong(2), it.getInt(3)) }
    }

    /** What the address box looks through: the pages opened most and last. */
    fun known(): List<Known> = readableDatabase.rawQuery("SELECT url, title, visits, last FROM history ORDER BY last DESC LIMIT 3000", null)
        .all { Known(it.getString(0), it.getString(1), Known.From.HISTORY, it.getInt(2), it.getLong(3)) }

    /** The pages visited most, for the start page: one for each site. */
    /** The sites opened most, each with the page of it opened most (its front page, when equal). */
    fun often(most: Int): List<Visit> = readableDatabase.rawQuery("SELECT url, title, last, visits FROM history ORDER BY visits DESC, length(url) LIMIT 400", null)
        .all { Visit(it.getString(0), it.getString(1), it.getLong(2), it.getInt(3)) }
        .groupBy { org.promptly.sync.browser.core.Address.site(it.url) }.values
        .map { all -> all.first() to all.sumOf { it.visits } }.filter { it.second > 1 }.sortedByDescending { it.second }.take(most).map { it.first }

    fun forget(url: String) {
        writableDatabase.delete("history", "url = ?", arrayOf(url))
    }

    fun forgetSince(at: Long) {
        writableDatabase.delete("history", "last >= ?", arrayOf(at.toString()))
        writableDatabase.execSQL("PRAGMA incremental_vacuum")
    }

    // ---- Downloads

    fun downloads(): List<Saved> = readableDatabase.rawQuery("SELECT id, name, source, mime, size, got, state, uri, at FROM downloads ORDER BY at DESC LIMIT 300", null).all {
        Saved(
            it.getLong(0), it.getString(1), it.getString(2), it.getString(3), it.getLong(4), it.getLong(5),
            Saved.State.entries.firstOrNull { s -> s.name == it.getString(6) } ?: Saved.State.FAILED, it.getString(7), it.getLong(8),
        )
    }

    fun put(d: Saved) {
        writableDatabase.insertWithOnConflict("downloads", null, ContentValues().apply {
            put("id", d.id); put("name", d.name); put("source", d.from); put("mime", d.mime); put("size", d.size)
            put("got", d.got); put("state", d.state.name); put("uri", d.uri); put("at", d.at)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun dropDownload(id: Long) {
        writableDatabase.delete("downloads", "id = ?", arrayOf(id.toString()))
    }

    fun dropDownloads() {
        writableDatabase.delete("downloads", "state != ?", arrayOf(Saved.State.RUNNING.name))
    }

    /** What was coming in when the app was stopped did not finish. */
    fun tidyDownloads() {
        writableDatabase.execSQL("UPDATE downloads SET state = 'FAILED' WHERE state = 'RUNNING'")
    }

    // ---- Sites

    fun answers(): Map<String, Map<Ask, Boolean>> = readableDatabase.rawQuery("SELECT site, ask, yes FROM answers", null)
        .all { Triple(it.getString(0), Ask.entries.firstOrNull { a -> a.name == it.getString(1) }, it.getInt(2) == 1) }
        .filter { it.second != null }.groupBy { it.first }.mapValues { (_, l) -> l.associate { it.second!! to it.third } }

    fun answer(site: String, ask: Ask, yes: Boolean?) {
        if (yes == null) writableDatabase.delete("answers", "site = ? AND ask = ?", arrayOf(site, ask.name))
        else writableDatabase.insertWithOnConflict("answers", null, ContentValues().apply {
            put("site", site); put("ask", ask.name); put("yes", if (yes) 1 else 0)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun forgetAnswers() {
        writableDatabase.delete("answers", null, null)
    }

    /** The sites where nothing is blocked. */
    fun openSites(): Set<String> = readableDatabase.rawQuery("SELECT site FROM open_sites", null).all { it.getString(0) }.toSet()

    fun open(site: String, on: Boolean) {
        if (on) writableDatabase.insertWithOnConflict("open_sites", null, ContentValues().apply { put("site", site) }, SQLiteDatabase.CONFLICT_IGNORE)
        else writableDatabase.delete("open_sites", "site = ?", arrayOf(site))
    }
}
