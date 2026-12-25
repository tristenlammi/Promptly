package org.promptly.sync.browser

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject
import org.mozilla.geckoview.GeckoWebExecutor
import org.mozilla.geckoview.WebRequest
import org.promptly.sync.browser.core.Address
import java.io.File
import java.security.MessageDigest

/** The sites' own small pictures. Asked of the site itself while you are on it, never of anyone
 *  else, and never for a private tab. */
object SiteIcons {
    private val memory = object : android.util.LruCache<String, Bitmap>(120) {}
    private val asked = HashSet<String>()

    var version by mutableIntStateOf(0)
        private set

    private fun file(site: String): File {
        val name = MessageDigest.getInstance("SHA-256").digest(site.toByteArray()).take(12).joinToString("") { "%02x".format(it) }
        return File(File(File(Browser.app.filesDir, "browser"), "icons").apply { mkdirs() }, "$name.png")
    }

    fun of(url: String?): Bitmap? {
        val site = Address.site(url) ?: return null
        memory.get(site)?.let { return it }
        if (asked.add(site)) Browser.io {
            val b = BitmapFactory.decodeFile(file(site).path) ?: return@io
            Browser.ui {
                memory.put(site, b)
                version++
            }
        }
        return null
    }

    /** What the page says its pictures are: `[{href, size}]`. */
    fun told(page: Page, message: JSONObject) {
        if (page.tab?.private != false) return
        val url = page.url ?: return
        val site = Address.site(url) ?: return
        val list = message.optJSONArray("icons") ?: return
        val best = (0 until minOf(list.length(), 20)).mapNotNull { list.optJSONObject(it) }
            // A page from outside can't have the app ask for something in the home.
            .filter { Address.isHome(Address.host(url)) || !Address.isHome(Address.host(it.optString("href"))) }
            .filter { Address.ordinary(it.optString("href")) && !it.optString("href").substringBefore('?').endsWith(".svg") }
            .minByOrNull { val s = it.optInt("size", 16); if (s >= 64) s else 1000 - s }?.optString("href")
            ?: "$site/favicon.ico"
        val runtime = Engine.ifRunning() ?: return
        val f = file(site)
        Browser.io {
            if (f.exists() && System.currentTimeMillis() - f.lastModified() < 7 * 24 * 3600_000L) return@io
            Browser.ui {
                GeckoWebExecutor(runtime).fetch(WebRequest.Builder(best).build(), GeckoWebExecutor.FETCH_FLAGS_ANONYMOUS).accept({ r ->
                    val body = r?.body ?: return@accept
                    if (r.statusCode != 200) return@accept
                    Browser.io {
                        val bytes = body.use { it.readNBytesUpTo(400_000) } ?: return@io
                        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, size)
                        if (size.outWidth !in 1..2048 || size.outHeight !in 1..2048) return@io
                        val full = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@io
                        val small = if (full.width > 128) Bitmap.createScaledBitmap(full, 128, (128f * full.height / full.width).toInt().coerceAtLeast(1), true) else full
                        f.outputStream().use { small.compress(Bitmap.CompressFormat.PNG, 100, it) }
                        Browser.ui {
                            memory.put(site, small)
                            version++
                        }
                    }
                }, {})
            }
        }
    }

    /** At most this much: a page can answer with anything. */
    private fun java.io.InputStream.readNBytesUpTo(most: Int): ByteArray? {
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        while (true) {
            val n = read(buffer)
            if (n < 0) return out.toByteArray()
            if (out.size() + n > most) return null
            out.write(buffer, 0, n)
        }
    }

    fun clear() {
        memory.evictAll()
        asked.clear()
        Browser.io { File(File(Browser.app.filesDir, "browser"), "icons").listFiles()?.forEach { it.delete() } }
        version++
    }
}
