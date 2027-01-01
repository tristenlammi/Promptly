package org.promptly.sync.watch

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.promptly.sync.Api
import org.promptly.sync.PairLink
import org.promptly.sync.Store
import org.promptly.sync.browser.ui.BrowserTheme
import org.promptly.sync.widgets.Open

/** Everything the screen shows, as it is now. */
data class Seen(
    val there: HealthConnect.Companion.There = HealthConnect.Companion.There.YES,
    /** The server it goes to, by name; null while the phone isn't linked. */
    val server: String? = null,
    val on: Boolean = false,
    val kinds: Set<Kind> = Kind.usual,
    /** What Android allows. */
    val granted: Set<String> = emptySet(),
    val canBackground: Boolean = false,
    val canHistory: Boolean = false,
    val history: Boolean = false,
    /** Whether this phone's Health Connect knows skin temperature. */
    val canSkin: Boolean = true,
    /** They were connected before there were more kinds, and haven't heard of those yet. */
    val news: Boolean = false,
    val state: State = State.NEW,
    val fine: Long = 0,
    val refusals: Int = 0,
    /** For each kind: when the newest reading was, and what measured it. */
    val last: Map<Kind, Pair<Long, String>> = emptyMap(),
    /** The app that brings a Google or Fitbit watch's readings, as it is called on this phone; null without it. */
    val google: String? = null,
    val busy: Boolean = false,
    val linking: Boolean = false,
    val problem: String? = null,
) {
    val lost: Set<Kind> get() = kinds.filterTo(LinkedHashSet()) { it.needs !in granted && (it != Kind.SKIN || canSkin) }
    /** What can be chosen on this phone. */
    val offered: List<Kind> get() = Kind.entries.filter { it != Kind.SKIN || canSkin }
    val background: Boolean get() = Kind.BACKGROUND in granted
}

/**
 * "Watch and phone": which kinds may come from Health Connect to Health, what came last, and
 * Stop. From the app's own settings, and from Health on the web
 * (`promptly://health/watch?server=…&code=…`), which brings a one-time code for a phone that
 * isn't linked yet. The code only counts for the server this app was set up with, and only
 * once its person presses Connect.
 */
class WatchActivity : ComponentActivity() {
    private var seen by mutableStateOf(Seen())
    private var link: PairLink? = null
    private var asked = 0L
    private var wanted: Set<Kind> = emptySet()
    private var older = false

    private val ask = registerForActivityResult(PermissionController.createRequestPermissionResultContract()) { answered() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        savedInstanceState?.let {
            wanted = Kind.of(it.getStringArrayList("wanted").orEmpty())
            older = it.getBoolean("older")
        }
        take(intent)
        setContent {
            BrowserTheme(isSystemInDarkTheme()) {
                WatchScreen(
                    seen,
                    Does(
                        close = ::finish,
                        connect = ::connect,
                        flip = ::flip,
                        more = ::more,
                        stop = { lifecycleScope.launch { Watch.stop(this@WatchActivity); refresh() } },
                        now = { Watch.now(this) },
                        history = { older = true; request(setOf(Kind.HISTORY)) },
                        background = { request(setOf(Kind.BACKGROUND)) },
                        android = ::settings,
                        google = ::google,
                        store = ::store,
                        health = { Open.go(this, Open.HEALTH, "/app/open/health?tab=settings") },
                        devices = { Open.go(this, Open.PROMPTLY, "/settings/safe/devices") },
                        privacy = { startActivity(Intent(this, PrivacyActivity::class.java)) },
                    ),
                )
            }
        }
        lifecycleScope.launch { Watch.busy.collect { refresh() } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        take(intent)
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putStringArrayList("wanted", wanted.mapTo(ArrayList()) { it.key })
        out.putBoolean("older", older)
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    private fun take(intent: Intent?) {
        parse(intent?.data, getSharedPreferences("promptly", Context.MODE_PRIVATE).getString("server", null))?.let { link = it }
    }

    private fun refresh() {
        lifecycleScope.launch {
            val app = applicationContext
            seen = withContext(Dispatchers.IO) {
                val p = Watch.Prefs(app)
                val store = Store(app)
                val account = store.account?.takeUnless { store.unlinked }
                val there = HealthConnect.there(app)
                val client = if (there == HealthConnect.Companion.There.YES) HealthConnect.client(app) else null
                val last = if (!p.on) emptyMap() else Book(app).use { b ->
                    b.all("last:").mapNotNull { (k, v) ->
                        val kind = Kind.of(setOf(k)).firstOrNull() ?: return@mapNotNull null
                        kind to ((v.substringBefore('|').toLongOrNull() ?: return@mapNotNull null) to v.substringAfter('|'))
                    }.toMap()
                }
                val granted = client?.let { runCatching { it.permissionController.getGrantedPermissions() }.getOrNull() } ?: emptySet()
                // Allowed since, in Health Connect itself: there is something to connect again.
                if (p.refusals > 0 && p.kinds.any { it.needs in granted }) p.refusals = 0
                seen.copy(
                    there = there, server = (account?.server ?: link?.server)?.let { Uri.parse(it).host ?: it }, on = p.on && account != null,
                    kinds = p.kinds, granted = granted,
                    canBackground = client != null && HealthConnect.canBackground(client), canHistory = client != null && HealthConnect.canHistory(client),
                    canSkin = client == null || HealthConnect.canSkin(client), news = p.on && !p.told && Kind.added.none { it in p.kinds },
                    history = p.history, state = p.state, fine = p.fine, refusals = p.refusals, last = last,
                    google = GOOGLE.firstNotNullOfOrNull { Watch.Names(app).of(it) }, busy = Watch.busy.value,
                )
            }
        }
    }

    // ---- Connecting

    private fun connect() {
        if (seen.kinds.isEmpty() || seen.linking) return
        val account = Store(this).account?.takeUnless { Store(this).unlinked }
        val l = link
        if (account != null || l == null) return request(seen.kinds)
        seen = seen.copy(linking = true, problem = null)
        lifecycleScope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { Api.claim(l, Api.deviceName()) } }
            link = null // it works once
            r.onSuccess {
                Store(this@WatchActivity).apply { this.account = it; unlinked = false }
                Watch.Prefs(this@WatchActivity).state = State.NEW
                seen = seen.copy(linking = false)
                request(seen.kinds)
            }.onFailure {
                seen = seen.copy(linking = false, server = null, problem = "Couldn’t link this phone. Open Health and press Connect a watch again.")
            }
        }
    }

    private fun flip(kind: Kind, on: Boolean) {
        val now = if (on) seen.kinds + kind else seen.kinds - kind
        if (now.isEmpty() && seen.on) return
        Watch.choose(this, now)
        seen = seen.copy(kinds = now)
        if (!seen.on) return
        if (on && kind.needs !in seen.granted) request(setOf(kind)) else if (on) Watch.now(this)
    }

    /** What came with a newer app: wanted too, or not now. The switches stay either way. */
    private fun more(yes: Boolean) {
        Watch.Prefs(this).told = true
        seen = seen.copy(news = false)
        if (!yes) return
        val new = Kind.added.filterTo(LinkedHashSet()) { it in seen.offered }
        val now = seen.kinds + new
        Watch.choose(this, now)
        seen = seen.copy(kinds = now)
        request(new)
    }

    private fun request(kinds: Set<Kind>) {
        wanted = kinds
        val also = if (seen.canBackground) setOf(Kind.BACKGROUND) else emptySet()
        // Everything is allowed already (Stop doesn't take it away): nothing to ask.
        if (kinds.all { it.needs in seen.granted || it !in seen.offered }) return answered()
        launch(Kind.permissions(kinds.filter { it in seen.offered }) + also)
    }

    @JvmName("requestExtra")
    private fun request(extra: Set<String>) = launch(extra)

    private fun launch(permissions: Set<String>) {
        asked = SystemClock.elapsedRealtime()
        runCatching { ask.launch(permissions) }.onFailure { settings() }
    }

    private fun answered() {
        lifecycleScope.launch {
            val p = Watch.Prefs(this@WatchActivity)
            val granted = withContext(Dispatchers.IO) { runCatching { HealthConnect.client(applicationContext).permissionController.getGrantedPermissions() }.getOrDefault(emptySet()) }
            val quick = asked != 0L && SystemClock.elapsedRealtime() - asked < 600
            when {
                older -> {
                    older = false
                    if (Kind.HISTORY in granted) {
                        p.history = true
                        Watch.now(this@WatchActivity)
                    } else if (quick) settings() // Android doesn't ask any more
                }
                wanted.isNotEmpty() -> {
                    // Any of what was asked is enough to begin; the rest is said on the screen.
                    if (wanted.any { it.needs in granted }) {
                        p.refusals = 0
                        Watch.start(this@WatchActivity, p.kinds)
                    } else p.refusals = if (quick) 2 else p.refusals + 1
                    wanted = emptySet()
                }
                // Reading while the app is closed.
                Kind.BACKGROUND in granted -> Watch.schedule(this@WatchActivity)
                quick -> settings()
            }
            refresh()
        }
    }

    // ---- Other places

    /** What Android lets Promptly read, in Health Connect's own settings. */
    private fun settings() {
        val tries = buildList {
            if (Build.VERSION.SDK_INT >= 34) add(Intent("android.health.connect.action.MANAGE_HEALTH_PERMISSIONS").putExtra(Intent.EXTRA_PACKAGE_NAME, packageName))
            add(Intent(HealthConnectClient.ACTION_HEALTH_CONNECT_SETTINGS))
        }
        for (i in tries) if (runCatching { startActivity(i) }.isSuccess) return
    }

    private fun google() {
        for (p in GOOGLE) packageManager.getLaunchIntentForPackage(p)?.let { if (runCatching { startActivity(it) }.isSuccess) return }
    }

    private fun store() {
        val id = "com.google.android.apps.healthdata"
        for (u in listOf("market://details?id=$id&url=healthconnect%3A%2F%2Fonboarding", "https://play.google.com/store/apps/details?id=$id"))
            if (runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u)).putExtra("overlay", true).putExtra("callerId", packageName)) }.isSuccess) return
    }

    companion object {
        /** Google Health (Fitbit until May 2026) keeps the package it always had. */
        private val GOOGLE = listOf("com.fitbit.FitbitMobile")

        fun open(context: Context) = context.startActivity(Intent(context, WatchActivity::class.java))

        /** The link, if it's for the server this app is set up with ([saved]); null otherwise. */
        fun parse(uri: Uri?, saved: String?): PairLink? {
            if (uri == null || uri.scheme != "promptly" || uri.host != "health" || uri.path != "/watch" || saved == null) return null
            val server = uri.getQueryParameter("server")?.trimEnd('/') ?: return null
            val code = uri.getQueryParameter("code") ?: return null
            if (server != saved.trimEnd('/') || code.length !in 8..64) return null
            return PairLink(server, code)
        }
    }
}
