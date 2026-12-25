package org.promptly.sync.browser

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File

/** Small pictures of the pages, for the tab grid. On disk for ordinary tabs, so they are there
 *  after a restart; only in memory for private ones. */
object Pictures {
    private const val WIDTH = 420

    private class Kept(val bitmap: Bitmap, val private: Boolean)

    private val memory = LinkedHashMap<Long, Kept>(16, 0.75f, true)
    private val asked = HashSet<Long>()

    /** Goes up when one arrived, so what shows them looks again. */
    var version by mutableStateOf(0)
        private set

    private fun file(id: Long, folder: File) = File(File(folder, "pictures").apply { mkdirs() }, "$id.webp")

    /** The picture, or null while it is being read (or there is none). */
    fun of(id: Long, folder: File): Bitmap? {
        memory[id]?.let { return it.bitmap }
        if (asked.add(id)) Browser.io {
            val f = file(id, folder)
            if (!f.exists()) return@io
            val b = BitmapFactory.decodeFile(f.path, BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.RGB_565 }) ?: return@io
            Browser.ui { put(id, b, false) }
        }
        return null
    }

    private fun put(id: Long, b: Bitmap, private: Boolean) {
        memory[id] = Kept(b, private)
        while (memory.size > 40) {
            val old = memory.entries.firstOrNull { !it.value.private } ?: break
            memory.remove(old.key)
            asked.remove(old.key)
        }
        version++
    }

    fun keep(id: Long, full: Bitmap, private: Boolean, folder: File, empty: () -> Unit = {}) {
        Browser.io {
            val h = (full.height * (WIDTH / full.width.toFloat())).toInt().coerceIn(1, WIDTH * 3)
            val small = Bitmap.createScaledBitmap(full, WIDTH, h, true)
            // Taken before the page had drawn: the one there was is better.
            if (blank(small)) return@io Browser.ui(empty)
            Browser.ui { put(id, small, private) }
            if (!private) file(id, folder).outputStream().use { small.compress(Bitmap.CompressFormat.WEBP, 75, it) }
        }
    }

    private fun blank(b: Bitmap): Boolean {
        val first = b.getPixel(0, 0)
        for (x in 0 until 20) for (y in 0 until 20) if (b.getPixel(x * (b.width - 1) / 19, y * (b.height - 1) / 19) != first) return false
        return true
    }

    fun drop(id: Long, folder: File) {
        memory.remove(id)
        asked.remove(id)
        Browser.io { file(id, folder).delete() }
    }

    fun dropPrivate() {
        memory.entries.removeAll { it.value.private }
        version++
    }

    /** Pictures of tabs that are gone. */
    fun sweep(folder: File, ids: Set<Long>) {
        File(folder, "pictures").listFiles()?.forEach { f -> if (f.nameWithoutExtension.toLongOrNull() !in ids) f.delete() }
    }
}
