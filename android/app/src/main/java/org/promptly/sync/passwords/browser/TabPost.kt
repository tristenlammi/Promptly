// Tabs sent to this phone and from it, and what is open on the person's computers: the main
// process's part of app/docs/browser-sync.md. It holds the tabs key, which outlasts the vault's
// lock so that a tab can arrive at any time. The browser asks through VaultLink and gets the tabs,
// never the key (D182).
package org.promptly.sync.passwords.browser

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Bundle
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import org.promptly.sync.Api
import org.promptly.sync.R
import org.promptly.sync.browser.BrowserActivity
import org.promptly.sync.browser.core.Address
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.ApiError
import org.promptly.sync.passwords.core.LinkDevice
import org.promptly.sync.passwords.core.LinkTab
import org.promptly.sync.passwords.core.OfflineError
import org.promptly.sync.passwords.core.SentTabsRecord
import org.promptly.sync.passwords.core.TabLink
import org.promptly.sync.passwords.core.TabLinkApi
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.b64u
import org.promptly.sync.passwords.core.fromB64u
import org.promptly.sync.passwords.core.randomUuid
import org.promptly.sync.push.NativePush
import org.promptly.sync.push.PushChannel
import org.promptly.sync.push.PushNotes
import org.promptly.sync.push.PushPayload
import java.security.KeyStore
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The Keystore key the tabs key and the tabs that wait are kept under. It asks for nobody, and
 *  works only while the phone itself is unlocked, where the phone can promise that. */
private object TabSeal {
    private const val ALIAS = "promptly_pw_tabs"

    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun key(make: Boolean): SecretKey? {
        (store().getKey(ALIAS, null) as? SecretKey)?.let { return it }
        if (!make) return null
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        fun spec(unlocked: Boolean) = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256)
            .apply { if (unlocked) setUnlockedDeviceRequired(true) }.build()
        return runCatching { gen.init(spec(true)); gen.generateKey() }.getOrElse { gen.init(spec(false)); gen.generateKey() }
    }

    fun seal(plain: ByteArray): String = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.ENCRYPT_MODE, key(true))
        val ct = doFinal(plain)
        b64u(iv) + ":" + b64u(ct)
    }

    fun open(sealed: String): ByteArray? = runCatching {
        val (iv, ct) = sealed.split(":", limit = 2)
        Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, key(false)!!, GCMParameterSpec(128, fromB64u(iv)))
            doFinal(fromB64u(ct))
        }
    }.getOrNull()

    fun forget() {
        runCatching { store().deleteEntry(ALIAS) }
    }
}

object TabPost {
    private const val TAG = "PromptlyTabs"
    private const val NOTE = 0x54616273 // "Tabs"
    private const val MONTH = 31L * 24 * 3600_000

    /** How things stand, for the browser. */
    const val READY = 1
    /** No key: Passwords isn't connected here, or the vault wasn't opened since. */
    const val VAULT = 2
    /** The server is older than this, or has Passwords off: nothing to show. */
    const val ABSENT = 3

    private lateinit var app: Context
    private val p get() = app.getSharedPreferences("pw_tabs", Context.MODE_PRIVATE)
    private val line = Executors.newSingleThreadExecutor { Thread(it, "pw-tabs").apply { isDaemon = true } }

    /** The browser is on the screen: what arrives is said there, and not in a notification too. */
    @Volatile
    private var here = false

    /** The device this was last checked for, with its vault: the vault changes often, these don't. */
    @Volatile
    private var settled: String? = null

    /** Refused with 401. Not asked again until Passwords is connected anew. */
    @Volatile
    private var refused: String? = null

    /** One at a time: a push and the browser's opening often come together. */
    private val looking = Any()

    private fun init(context: Context) {
        if (!::app.isInitialized) app = context.applicationContext
        Pw.init(app)
    }

    // ---- The key

    private class Key(val bytes: ByteArray, val vault: String)

    private fun key(): Key? {
        val vault = p.getString("vault", null) ?: return null
        return p.getString("key", null)?.let { TabSeal.open(it) }?.let { Key(it, vault) }
    }

    /** Something changed in an open vault: called often, and nearly always there is nothing to do. */
    fun vaultOpen(context: Context, c: VaultClient) {
        init(context)
        val v = c.tabsVault() ?: return
        val now = "${Pw.prefs.deviceId}:${v.id}:${v.generation}"
        if (settled == now || refused == Pw.prefs.deviceId) return
        line.execute {
            if (settled == now) return@execute
            runCatching {
                val key = c.tabsKey(v)
                try {
                    // Somebody else's vault: nothing of the one before stays.
                    if (p.getString("vault", v.id) != v.id) forget(app)
                    val had = p.getString("key", null)?.let { TabSeal.open(it) }
                    if (had == null || !had.contentEquals(key)) p.edit().putString("key", TabSeal.seal(key)).putString("vault", v.id).apply()
                } finally {
                    key.fill(0)
                }
                settled = now
                round(app)
                changed()
            }.onFailure { Log.w(TAG, "the tabs key wasn't made: ${it.javaClass.simpleName}") }
        }
    }

    /** Signed out here, refused by the server, or another person's vault. */
    fun forget(context: Context) {
        init(context)
        settled = null
        val nm = app.getSystemService(NotificationManager::class.java)
        nm.activeNotifications.filter { it.id == NOTE }.forEach { nm.cancel(it.tag, NOTE) }
        p.edit().clear().commit()
        TabSeal.forget()
        runCatching { WorkManager.getInstance(app).cancelUniqueWork("pw-tabs") }
        changed()
    }

    // ---- The server

    private fun api(): TabLinkApi? {
        val server = Pw.prefs.server ?: return null
        val id = Pw.prefs.deviceId ?: return null
        if (refused == id) return null
        // The one that can be read while the phone is locked: a push comes at any time.
        val token = Pw.prefs.alertToken ?: Pw.prefs.deviceToken ?: return null
        return TabLinkApi(server, token)
    }

    /** What the server's no means for all of this. */
    private fun <T> asked(run: () -> T): T = try {
        run().also { if (p.getLong("absent", 0) != 0L) p.edit().remove("absent").apply() }
    } catch (e: ApiError) {
        if (e.status == 401) {
            refused = Pw.prefs.deviceId
            forget(app)
        }
        throw e
    }

    /** This device can be sent tabs, and which phone a push has to go to. */
    private fun tell(api: TabLinkApi) {
        val install = NativePush.installToWake(app)
        val now = "${Pw.prefs.deviceId}:${install.orEmpty()}"
        if (p.getString("told", null) == now) return
        asked { api.me(install) }
        p.edit().putString("told", now).apply()
    }

    private fun absent(e: Exception): Boolean = e is ApiError && (e.status == 404 || e.status == 403)

    /** Everything that waits for this phone, and the devices. Null when the server can't be asked. */
    private fun look(): List<LinkDevice>? = synchronized(looking) {
        val api = api() ?: return null
        // A tab that couldn't be kept would be lost: with the phone locked they stay on the server.
        val key = key()
        try {
            var devices: List<LinkDevice>? = null
            for (turn in 1..8) {
                val r = asked { api.look() }
                devices = r.devices
                r.devices.firstOrNull { it.current }?.let { p.edit().putString("name", it.name).apply() }
                if (key == null || r.sent.isEmpty()) break
                var got = 0
                for (s in r.sent) {
                    if (s.id !in taken()) {
                        val rec = TabLink.sent(TabLink.open(key.bytes, key.vault, "sent", r.me, s.id, s.blob))
                        // Not for this key. It is left alone, unless it is in the way of others.
                        if (rec == null && !r.more) continue
                        if (rec != null) keep(s.id, rec)
                        take(s.id)
                    }
                    api.received(s.id)
                    got++
                }
                if (!r.more || got == 0) break
            }
            return devices
        } catch (e: Exception) {
            if (absent(e)) p.edit().putLong("absent", System.currentTimeMillis()).apply()
            Log.i(TAG, "looked for tabs: ${(e as? ApiError)?.status ?: e.javaClass.simpleName}")
            if (e is ApiError || e is OfflineError) return null
            throw e
        }
    }

    /** The half-hourly look, and the one when the vault was opened. Blocking. */
    fun round(context: Context) {
        init(context)
        val api = api() ?: return
        if (p.getString("key", null) == null) return
        runCatching { tell(api) }.onFailure { if (it is Exception && absent(it)) p.edit().putLong("absent", System.currentTimeMillis()).apply() }
        flush()
        look()
    }

    // ---- What came

    /** Ids of tabs this phone has had, for longer than a sent tab lives: the server can't give one twice. */
    private fun taken(): Set<String> = JSONObject(p.getString("taken", null) ?: "{}").keys().asSequence().toSet()

    private fun take(id: String) {
        val o = JSONObject(p.getString("taken", null) ?: "{}")
        val now = System.currentTimeMillis()
        o.keys().asSequence().toList().filter { now - o.getLong(it) > MONTH }.forEach { o.remove(it) }
        p.edit().putString("taken", o.put(id, now).toString()).commit()
    }

    class Waiting(val id: String, val from: String, val at: Long, val told: Boolean, val tabs: List<LinkTab>) {
        fun json(): JSONObject = JSONObject().put("id", id).put("from", from).put("at", at).put("told", told)
            .put("tabs", JSONArray().apply { tabs.forEach { put(JSONObject().put("url", it.url).put("title", it.title)) } })

        companion object {
            fun of(o: JSONObject): Waiting {
                val t = o.getJSONArray("tabs")
                return Waiting(o.getString("id"), o.getString("from"), o.getLong("at"), o.optBoolean("told"), (0 until t.length()).map { i -> t.getJSONObject(i).let { LinkTab(it.getString("url"), it.getString("title")) } })
            }
        }
    }

    @Synchronized
    private fun inbox(): List<Waiting> {
        val text = p.getString("inbox", null)?.let { TabSeal.open(it) }?.let { String(it) } ?: return emptyList()
        return runCatching { JSONArray(text).let { a -> (0 until a.length()).map { Waiting.of(a.getJSONObject(it)) } } }.getOrDefault(emptyList())
    }

    @Synchronized
    private fun inbox(change: (List<Waiting>) -> List<Waiting>) {
        // Not readable while the phone is locked: writing now would lose what is in it.
        if (p.contains("inbox") && app.getSystemService(KeyguardManager::class.java).isDeviceLocked && inbox().isEmpty()) return
        val now = change(inbox()).filter { System.currentTimeMillis() - it.at < MONTH }.takeLast(300)
        val e = p.edit()
        if (now.isEmpty()) e.remove("inbox") else e.putString("inbox", TabSeal.seal(JSONArray().apply { now.forEach { put(it.json()) } }.toString().toByteArray()))
        e.commit()
        changed()
    }

    private fun keep(id: String, r: SentTabsRecord) {
        val w = Waiting(id, r.from.ifBlank { "another device" }, System.currentTimeMillis(), !here, r.tabs)
        inbox { it.filter { x -> x.id != id } + w }
        if (!here) note(id, w)
    }

    /** A push said there is one. On this phone's own notification it says which, once it has opened it. */
    fun arrived(context: Context, push: PushPayload, id: String?) {
        init(context)
        look()
        if (id == null || !TabLink.isId(id) || id in taken()) return
        // The phone is locked, or the key isn't here: as the server wrote it.
        if (p.getLong("absent", 0) == 0L) note(id, null, push.title)
    }

    private fun note(id: String, w: Waiting?, title: String = "") {
        val nm = app.getSystemService(NotificationManager::class.java) ?: return
        if (!nm.areNotificationsEnabled()) return
        PushNotes.channels(app)
        val open = PendingIntent.getActivity(
            app, id.hashCode(), Intent(app, BrowserActivity::class.java).setAction(BrowserActivity.ACTION_SENT).putExtra(BrowserActivity.EXTRA_SENT, id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        fun base(title: String, text: String) = Notification.Builder(app, PushChannel.TABS.id).setSmallIcon(R.drawable.ic_promptly_status).setColor(0xFFD97757.toInt())
            .setContentTitle(title).setContentText(text).setContentIntent(open).setAutoCancel(true).setShowWhen(true).setCategory(Notification.CATEGORY_STATUS)
        val b = if (w == null) base(title.take(100), "Tap to open it.") else {
            val head = if (w.tabs.size == 1) "A tab from ${w.from}" else "${w.tabs.size} tabs from ${w.from}"
            val names = w.tabs.map { it.title.ifBlank { Address.name(it.url) } }
            // On a locked screen never which page.
            base(head, names.first()).setStyle(Notification.BigTextStyle().bigText(names.take(6).joinToString("\n")))
                .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(base(head, "Tap to open it.").build())
        }
        nm.notify("sent-tab-$id", NOTE, b.build())
    }

    // ---- What goes out

    /** null: sent. Otherwise what to say. */
    private fun send(target: String, name: String, tabs: List<LinkTab>): String? {
        val key = key() ?: return "Open your vault once on this phone."
        val good = tabs.filter { TabLink.mayLeave(it.url) }.take(TabLink.MAX_TABS)
        if (good.isEmpty()) return "Only web pages can be sent."
        val rec = TabLink.json(SentTabsRecord(p.getString("name", null) ?: Api.deviceName(), System.currentTimeMillis(), good))
        if (rec.toString().toByteArray().size > TabLink.MAX_SENT) return "That's too much to send at once."
        val id = randomUuid()
        val blob = TabLink.seal(key.bytes, key.vault, "sent", target, id, rec)
        val api = api() ?: return "Open your vault once on this phone."
        return try {
            asked { api.send(id, target, blob) }
            null
        } catch (e: OfflineError) {
            later(id, target, name, blob)
            "No connection. It goes to $name as soon as there is one."
        } catch (e: ApiError) {
            if (e.status >= 500 || e.status == 429) {
                later(id, target, name, blob)
                return "The server is busy. It goes to $name in a moment."
            }
            no(e, name)
        }
    }

    private fun no(e: ApiError, name: String) = when {
        e.status == 409 && e.detail == "older_device" -> "$name can't take tabs yet. Update Promptly there and open your vault once."
        e.status == 409 -> "Too many tabs are waiting on $name."
        e.status == 404 -> "$name is no longer one of your devices."
        else -> "That didn't work."
    }

    /** Sealed already, so it can wait here as it is. */
    @Synchronized
    private fun later(id: String, target: String, name: String, blob: String) {
        val a = JSONArray(p.getString("outbox", null) ?: "[]")
        if (a.length() < 50) a.put(JSONObject().put("id", id).put("target", target).put("name", name).put("blob", blob).put("at", System.currentTimeMillis()))
        p.edit().putString("outbox", a.toString()).commit()
        WorkManager.getInstance(app).enqueueUniqueWork(
            "pw-tabs", ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<TabPostWorker>().setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build(),
        )
    }

    /** What couldn't go before, with the same ids. True when nothing is left. */
    @Synchronized
    private fun flush(): Boolean {
        val a = JSONArray(p.getString("outbox", null) ?: return true)
        val api = api() ?: return true
        val left = JSONArray()
        for (i in 0 until a.length()) {
            val o = a.getJSONObject(i)
            if (System.currentTimeMillis() - o.getLong("at") > MONTH) continue
            try {
                asked { api.send(o.getString("id"), o.getString("target"), o.getString("blob")) }
            } catch (e: OfflineError) {
                left.put(o)
            } catch (e: ApiError) {
                if (e.status == 401) return true
                if (e.status >= 500 || e.status == 429) left.put(o) else note(o.getString("id"), null, no(e, o.getString("name")))
            }
        }
        p.edit().apply { if (left.length() == 0) remove("outbox") else putString("outbox", left.toString()) }.commit()
        return left.length() == 0
    }

    fun flushed(context: Context): Boolean {
        init(context)
        return flush()
    }

    // ---- The browser asks (VaultLink)

    fun uri(c: Context): Uri = Uri.parse("content://${c.packageName}.vaultlink/tabs")

    private fun changed() = app.contentResolver.notifyChange(uri(app), null)

    private fun stand(): Int = when {
        p.getLong("absent", 0) != 0L -> ABSENT
        api() == null || p.getString("key", null) == null || key() == null && !app.getSystemService(KeyguardManager::class.java).isDeviceLocked -> VAULT
        else -> READY
    }

    fun call(context: Context, what: String, x: Bundle): Bundle? {
        init(context)
        return when (what) {
            "tabs-here" -> Bundle().also {
                here = x.getBoolean("on")
                if (here) line.execute { round(app) }
            }
            "tabs-state" -> Bundle().apply { putInt("state", stand()) }
            "tabs-send" -> {
                val urls = x.getStringArray("urls").orEmpty()
                val titles = x.getStringArray("titles").orEmpty()
                Bundle().apply { putString("say", send(x.getString("target")!!, x.getString("name").orEmpty(), urls.mapIndexed { i, u -> LinkTab(u, titles.getOrElse(i) { "" }) })) }
            }
            "tabs-told" -> Bundle().also { inbox { all -> all.map { Waiting(it.id, it.from, it.at, true, it.tabs) } } }
            "tabs-take" -> {
                val id = x.getString("id")!!
                // Made just now, perhaps, when the vault was opened for this.
                runCatching { line.submit {}.get(20, TimeUnit.SECONDS) }
                if (inbox().none { it.id == id } && id !in taken()) look()
                val w = inbox().firstOrNull { it.id == id }
                if (w != null) inbox { all -> all.filter { it.id != id } }
                if (w != null || id in taken()) app.getSystemService(NotificationManager::class.java).cancel("sent-tab-$id", NOTE)
                Bundle().apply {
                    putInt("state", stand())
                    if (w != null) putStringArray("urls", w.tabs.map { it.url }.toTypedArray())
                }
            }
            else -> null
        }
    }

    /** Rows the browser reads. Lists can be long, and a cursor has no size to run into. */
    fun query(context: Context, what: String?): Cursor? {
        init(context)
        return when (what) {
            "waiting" -> MatrixCursor(arrayOf("id", "from", "at", "told", "url", "title")).apply {
                inbox().forEach { w -> w.tabs.forEach { addRow(arrayOf<Any?>(w.id, w.from, w.at, if (w.told) 1 else 0, it.url, it.title)) } }
            }
            "devices" -> devices()
            "open" -> open()
            else -> null
        }
    }

    private fun devices(): Cursor? {
        val all = look() ?: return null
        return MatrixCursor(arrayOf("id", "name", "kind", "seen")).apply {
            all.filter { !it.current && it.ready }.forEach { addRow(arrayOf<Any?>(it.id, it.name, it.kind, it.lastSeenAt)) }
        }
    }

    private fun open(): Cursor? {
        val key = key() ?: return null
        val api = api() ?: return null
        val devices = look() ?: return null
        val all = try {
            asked { api.open() }
        } catch (e: ApiError) {
            return null
        } catch (e: OfflineError) {
            return null
        }
        val out = MatrixCursor(arrayOf("device", "name", "at", "url", "title", "pinned", "group", "colour", "left"))
        for (o in all.sortedByDescending { it.updatedAt.orEmpty() }) {
            val r = TabLink.opened(TabLink.open(key.bytes, key.vault, "open", o.device, "", o.blob)) ?: continue
            val name = devices.firstOrNull { it.id == o.device }?.name ?: r.name.ifBlank { "Computer" }
            for (t in r.tabs) {
                val g = t.group?.let { r.groups[it] }
                out.addRow(arrayOf<Any?>(o.device, name, r.at, t.url, t.title, if (t.pinned) 1 else 0, g?.name, g?.colour, r.left))
            }
        }
        return out
    }
}

class TabPostWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) { if (TabPost.flushed(applicationContext)) Result.success() else Result.retry() }
}
