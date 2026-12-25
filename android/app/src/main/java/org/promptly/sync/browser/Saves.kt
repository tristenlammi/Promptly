package org.promptly.sync.browser

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Environment
import android.os.IBinder
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.setValue
import org.mozilla.geckoview.WebResponse
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Names
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.Executors

/** Downloads: into the phone's own Downloads folder, with a notification while they run. */
object Saves {
    private const val CHANNEL = "browser_downloads"
    private const val RUNNING = 71_001

    /** The ones coming in now, with how far they are. Finished ones are in [Store]. */
    val running = mutableStateMapOf<Long, Saved>()
    private val stopped = HashSet<Long>()
    private val pool = Executors.newFixedThreadPool(3) { r -> Thread(r, "browser-download") }

    /** The page answered with something that isn't a page. */
    fun offer(page: Page, r: WebResponse) {
        val body = r.body ?: return
        val headers = r.headers.entries.associate { it.key.lowercase() to it.value }
        val mime = headers["content-type"]?.substringBefore(';')?.trim()?.takeIf { it.isNotEmpty() }
        val name = Names.of(headers["content-disposition"], r.uri, mime) { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
        val size = headers["content-length"]?.toLongOrNull() ?: -1
        val private = page.tab?.private == true
        r.setReadTimeoutMillis(60_000)
        // A tab a link opened only for this has nothing in it: it goes again.
        val empty = !page.drawn && page.tab?.opener != null
        Browser.ask(Prompt.Download(page, name, size, Address.name(r.uri).ifEmpty { Address.name(page.url) }) { chosen ->
            if (chosen == null) Browser.io { runCatching { body.close() } }
            else start(Names.clean(chosen).ifEmpty { name }, r.uri, mime, size, body, private)
            if (empty) Browser.close(page.id)
        })
    }

    /** Bytes the app made itself (a page as a PDF, a picture from the page). */
    fun keep(name: String, mime: String, from: String, body: InputStream, private: Boolean) = start(Names.clean(name).ifEmpty { "page" }, from, mime, -1, body, private)

    private fun start(name: String, from: String, mime: String?, size: Long, body: InputStream, private: Boolean) {
        val type = mime?.takeIf { it != "application/octet-stream" } ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
        val id = Browser.now() * 1000 + (running.size + 1)
        // A blob: or data: address says nothing and can be megabytes long.
        val first = Saved(id, name, if (from.startsWith("http")) from else "", type, size, 0, Saved.State.RUNNING, null, Browser.now())
        running[id] = first
        if (!private) Browser.io { Browser.store.put(first) }
        channel()
        runCatching { Browser.app.startForegroundService(Intent(Browser.app, SaveService::class.java)) }
        Browser.screen?.say("Downloading $name")
        pool.execute { run(first, body, private) }
    }

    fun stop(id: Long) {
        synchronized(stopped) { stopped += id }
    }

    private fun run(first: Saved, body: InputStream, private: Boolean) {
        val resolver = Browser.app.contentResolver
        var uri: Uri? = null
        var got = 0L
        val end = try {
            uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, first.name)
                put(MediaStore.Downloads.MIME_TYPE, first.mime)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }) ?: throw IOException("no place")
            var told = 0L
            val done = body.use { input ->
                resolver.openOutputStream(uri).use { out ->
                    out ?: throw IOException("no place")
                    val buffer = ByteArray(128 * 1024)
                    while (true) {
                        if (synchronized(stopped) { first.id in stopped }) return@use false
                        val n = input.read(buffer)
                        if (n < 0) break
                        out.write(buffer, 0, n)
                        got += n
                        val now = System.currentTimeMillis()
                        if (now - told > 400) {
                            told = now
                            val at = got
                            Browser.ui { if (running.containsKey(first.id)) { running[first.id] = first.copy(got = at); show() } }
                        }
                    }
                    true
                }
            }
            if (done && first.size > 0 && got < first.size) throw IOException("cut short")
            if (done) Saved.State.DONE else Saved.State.STOPPED
        } catch (_: Exception) {
            Saved.State.FAILED
        }
        if (end == Saved.State.DONE) resolver.update(uri!!, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
        else uri?.let { runCatching { resolver.delete(it, null, null) } }
        // Android may have given it another name: "invoice (1).pdf".
        val name = uri.takeIf { end == Saved.State.DONE }?.let { u ->
            runCatching { resolver.query(u, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } }.getOrNull()
        } ?: first.name
        val last = first.copy(name = name, got = got, size = if (end == Saved.State.DONE) got else first.size, state = end, uri = uri?.toString().takeIf { end == Saved.State.DONE })
        if (!private) runCatching { Browser.store.put(last) }
        synchronized(stopped) { stopped -= first.id }
        Browser.ui {
            running.remove(first.id)
            version++
            tell(last)
            show()
        }
    }

    /** Goes up when a download finished, so the list reads again. */
    var version by mutableIntStateOf(0)
        private set

    fun open(context: Context, d: Saved): Boolean {
        val i = Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(d.uri ?: return false), d.mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching { context.startActivity(Intent.createChooser(i, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
    }

    /** Deletes the file itself too. */
    fun delete(d: Saved) = Browser.io {
        d.uri?.let { runCatching { Browser.app.contentResolver.delete(Uri.parse(it), null, null) } }
        Browser.store.dropDownload(d.id)
        Browser.ui { version++ }
    }

    // ---- Notifications

    private val nm: NotificationManager get() = Browser.app.getSystemService(NotificationManager::class.java)

    private fun channel() = nm.createNotificationChannel(NotificationChannel(CHANNEL, "Browser downloads", NotificationManager.IMPORTANCE_LOW))

    internal fun notice(): Notification {
        val all = running.values.toList()
        val known = all.filter { it.size > 0 }
        val b = Notification.Builder(Browser.app, CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(if (all.size == 1) all[0].name else "${all.size} downloads").setOngoing(true).setOnlyAlertOnce(true).setContentIntent(list())
        if (all.size == 1) b.setContentText(sizes(all[0]))
        if (known.size == all.size && all.isNotEmpty()) b.setProgress(100, (known.sumOf { it.got } * 100 / known.sumOf { it.size }).toInt(), false) else b.setProgress(0, 0, true)
        return b.build()
    }

    private fun show() {
        if (running.isEmpty()) Browser.app.stopService(Intent(Browser.app, SaveService::class.java))
        else if (nm.areNotificationsEnabled()) nm.notify(RUNNING, notice())
    }

    private fun tell(d: Saved) {
        if (d.state == Saved.State.STOPPED) return
        val done = d.state == Saved.State.DONE
        Browser.screen?.say(if (done) "Saved ${d.name}" else "${d.name} didn't finish", if (done) "Open" else null) { open(Browser.app, d) }
        if (Browser.screen != null || !nm.areNotificationsEnabled()) return
        nm.notify(
            (d.id % 1_000_000).toInt() + 72_000,
            Notification.Builder(Browser.app, CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download_done).setAutoCancel(true)
                .setContentTitle(d.name).setContentText(if (done) "Downloaded" else "Didn't finish").setContentIntent(list()).build(),
        )
    }

    private fun list(): PendingIntent = PendingIntent.getActivity(
        Browser.app, 1, Intent(Browser.app, BrowserActivity::class.java).setAction(BrowserActivity.ACTION_DOWNLOADS), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    fun sizes(d: Saved): String {
        fun s(b: Long) = android.text.format.Formatter.formatShortFileSize(Browser.app, b)
        return when {
            d.state != Saved.State.RUNNING -> if (d.size > 0) s(d.size) else ""
            d.size > 0 -> "${s(d.got)} of ${s(d.size)}"
            else -> s(d.got)
        }
    }

    internal const val NOTICE = RUNNING
}

/** Keeps the app going while something is coming in and the screen is on something else. */
class SaveService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!Browser.ready) Browser.init(this)
        startForeground(Saves.NOTICE, Saves.notice(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        if (Saves.running.isEmpty()) stopSelf()
        return START_NOT_STICKY
    }
}
