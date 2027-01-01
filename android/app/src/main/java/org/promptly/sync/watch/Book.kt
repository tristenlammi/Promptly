package org.promptly.sync.watch

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.time.LocalDate

/**
 * What was sent, so that only what changed goes next time, and what disappeared can be taken
 * back: ids and days, and of the numbers a short mark (steps keep theirs, to see which of two
 * counts is higher). Private to the app, never in a backup, and emptied by Stop.
 */
class Book(context: Context, name: String? = "watch.db") : SQLiteOpenHelper(context.applicationContext, name, null, 2) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE kept (k TEXT PRIMARY KEY, v TEXT NOT NULL)")
        db.execSQL("CREATE TABLE days (metric TEXT NOT NULL, day TEXT NOT NULL, sig TEXT NOT NULL, steps REAL, name TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (metric, day))")
        db.execSQL("CREATE TABLE records (id TEXT PRIMARY KEY, kind TEXT NOT NULL, day TEXT NOT NULL, sig TEXT NOT NULL)")
        db.execSQL("CREATE INDEX records_of ON records (kind, day)")
    }

    /** 2: how a day and a night went goes along. So the last month goes once more; who measured with what is still known. */
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) {
        for (t in listOf("days", "records")) db.delete(t, null, null)
        db.delete("kept", "k NOT LIKE 'with:%' AND k NOT IN ('clock', 'floor')", null)
    }

    class SentDay(val sig: String, val steps: Double?, val from: From)

    operator fun get(key: String): String? = readableDatabase.rawQuery("SELECT v FROM kept WHERE k = ?", arrayOf(key)).use { if (it.moveToFirst()) it.getString(0) else null }

    operator fun set(key: String, value: String?) {
        if (value == null) writableDatabase.delete("kept", "k = ?", arrayOf(key))
        else writableDatabase.insertWithOnConflict("kept", null, ContentValues().apply { put("k", key); put("v", value) }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun all(prefix: String): Map<String, String> = readableDatabase.rawQuery("SELECT k, v FROM kept WHERE k LIKE ?", arrayOf("$prefix%")).use { c ->
        buildMap { while (c.moveToNext()) put(c.getString(0).removePrefix(prefix), c.getString(1)) }
    }

    fun days(metric: String, from: LocalDate, to: LocalDate): Map<LocalDate, SentDay> =
        readableDatabase.rawQuery("SELECT day, sig, steps, name, kind FROM days WHERE metric = ? AND day BETWEEN ? AND ?", arrayOf(metric, from.toString(), to.toString())).use { c ->
            buildMap { while (c.moveToNext()) put(LocalDate.parse(c.getString(0)), SentDay(c.getString(1), if (c.isNull(2)) null else c.getDouble(2), From(c.getString(3), c.getString(4)))) }
        }

    fun sig(id: String): String? = readableDatabase.rawQuery("SELECT sig FROM records WHERE id = ?", arrayOf(id)).use { if (it.moveToFirst()) it.getString(0) else null }

    /** Ids of [kind] that start after [from] and before [to]. */
    fun records(kind: Kind, from: LocalDate, to: LocalDate): Set<String> =
        readableDatabase.rawQuery("SELECT id FROM records WHERE kind = ? AND day > ? AND day < ?", arrayOf(kind.key, from.toString(), to.toString())).use { c ->
            buildSet { while (c.moveToNext()) add(c.getString(0)) }
        }

    /** The server has these: all of it, or nothing of it. */
    fun settle(days: List<DayRow>, records: List<RecordRow>, deleted: Collection<String>, kept: Map<String, String?>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (d in days) {
                if (d.value == null) db.delete("days", "metric = ? AND day = ?", arrayOf(d.metric, d.day.toString()))
                else db.insertWithOnConflict(
                    "days", null,
                    ContentValues().apply {
                        put("metric", d.metric); put("day", d.day.toString()); put("sig", d.sig); put("name", d.from.name); put("kind", d.from.kind)
                        if (d.metric == "steps") put("steps", d.value)
                    },
                    SQLiteDatabase.CONFLICT_REPLACE,
                )
            }
            for (r in records) db.insertWithOnConflict("records", null, ContentValues().apply { put("id", r.id); put("kind", r.kind.key); put("day", r.start.toLocalDate().toString()); put("sig", r.sig.hashCode().toString()) }, SQLiteDatabase.CONFLICT_REPLACE)
            for (id in deleted) db.delete("records", "id = ?", arrayOf(id))
            for ((k, v) in kept) set(k, v)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    /** One kind isn't read any more: chosen again, it starts anew. */
    fun forget(kind: Kind) {
        for (k in listOf("token:", "read:", "back:", "last:")) set(k + kind.key, null)
    }

    /** As if nothing was ever sent: another account, another file, or everything wanted again. */
    fun empty() {
        for (t in listOf("kept", "days", "records")) writableDatabase.delete(t, null, null)
    }
}
