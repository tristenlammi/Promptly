package org.promptly.sync.browser

import android.net.ConnectivityManager
import android.net.Network
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONArray
import org.json.JSONObject
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.WebExtension
import org.mozilla.geckoview.WebExtensionController
import org.promptly.sync.browser.core.Address

/** Ad and tracker blocking: uBlock Origin, signed by Mozilla, from Mozilla's own add-on store,
 *  fetched by itself the first time and kept up to date from there. The engine's own tracking
 *  protection works from the first page on, with or without it. */
object Shield {
    const val ID = "uBlock0@raymondhill.net"
    private const val STORE = "https://addons.mozilla.org/firefox/downloads/latest/ublock-origin/latest.xpi"
    private const val OURS = "shield@promptly"

    enum class State { OFF, GETTING, WAITING, ON }

    var state by mutableStateOf(State.OFF)
        private set

    /** Sites where nothing is blocked. Set by [Browser.init] and [allow]. */
    var open by mutableStateOf<Set<String>>(emptySet())

    private var addon: WebExtension? = null
    private var own: WebExtension? = null
    private var port: WebExtension.Port? = null
    private var asked = 0
    private val waiting = HashMap<Int, (String) -> Unit>()
    private var tries = 0
    private var watching = false

    val version: String? get() = addon?.metaData?.version

    /** After the first page is under way: blocking must not make the first one wait. */
    fun start(runtime: GeckoRuntime) {
        val c = runtime.webExtensionController
        c.ensureBuiltIn("resource://android/assets/shield/", OURS).accept({ ext ->
            own = ext
            ext?.setMessageDelegate(messages, "promptly")
            Browser.everySession { hook(it) }
        }, { fail("own", it) })
        if (!Browser.settings.block) return
        look(c)
    }

    private fun look(c: WebExtensionController) {
        c.list().accept({ all ->
            val have = all?.firstOrNull { it.id == ID }
            if (have == null) get(c) else {
                ready(c, have)
                val p = Browser.app.getSharedPreferences("browser", 0)
                if (Browser.now() - p.getLong("shield_checked", 0) > DAY) {
                    p.edit().putLong("shield_checked", Browser.now()).apply()
                    c.update(have).accept({ new -> if (new != null) ready(c, new) }, { fail("update", it) })
                }
            }
        }, { fail("list", it) })
    }

    private fun get(c: WebExtensionController) {
        if (state == State.GETTING) return
        state = State.GETTING
        c.install(STORE, WebExtensionController.INSTALLATION_METHOD_MANAGER).accept({ ext ->
            if (ext == null) return@accept again(c)
            tries = 0
            ready(c, ext)
            // The page in front was fetched without it.
            Browser.current?.takeIf { it.session != null && it.web }?.reload()
        }, {
            fail("install", it)
            again(c)
        })
    }

    /** No internet, or the store didn't answer: when the phone is online again, and now and then. */
    private fun again(c: WebExtensionController) {
        state = State.WAITING
        tries++
        Browser.later((30_000L * tries * tries).coerceAtMost(30 * 60_000L)) { if (state == State.WAITING && Browser.settings.block) get(c) }
        if (watching) return
        watching = true
        runCatching {
            Browser.app.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = Browser.ui { if (state == State.WAITING && Browser.settings.block) get(c) }
            })
        }
    }

    /** From "Try again" on the shield. */
    fun retry() {
        Engine.ifRunning()?.webExtensionController?.let { if (state == State.WAITING) get(it) }
    }

    private fun ready(c: WebExtensionController, ext: WebExtension) {
        addon = ext
        state = State.ON
        findPanel(c, ext)
        ext.setActionDelegate(action)
        Browser.everySession { hook(it) }
        if (!ext.metaData.enabled) c.enable(ext, WebExtensionController.EnableSource.USER)
        if (!ext.metaData.allowedInPrivateBrowsing) c.setAllowedInPrivateBrowsing(ext, true).accept({ new -> if (new != null) { addon = new; new.setActionDelegate(action); Browser.everySession { hook(it) } } }, { fail("private", it) })
        tell()
    }

    /** Every new page's session is looked at for its count. */
    fun hook(session: GeckoSession) {
        own?.let { session.webExtensionController.setMessageDelegate(it, icons, "icons") }
        val ext = addon ?: return
        session.webExtensionController.setActionDelegate(ext, action)
    }

    private val icons = object : WebExtension.MessageDelegate {
        override fun onMessage(name: String, message: Any, sender: WebExtension.MessageSender): GeckoResult<Any>? {
            val page = sender.session?.let { Browser.pageOf(it) }
            if (page != null && sender.isTopLevel && message is JSONObject) SiteIcons.told(page, message)
            return null
        }
    }

    private val action = object : WebExtension.ActionDelegate {
        override fun onBrowserAction(extension: WebExtension, session: GeckoSession?, action: WebExtension.Action) {
            val s = session ?: return
            Browser.pageOf(s)?.count(action.badgeText)
        }

        override fun onTogglePopup(extension: WebExtension, action: WebExtension.Action): GeckoResult<GeckoSession>? = null
    }

    /** Turns blocking on or off everywhere. */
    fun turn(on: Boolean) {
        Browser.settings.block = on
        val c = Engine.ifRunning()?.webExtensionController ?: return
        Browser.everySession { it.settings.useTrackingProtection = on }
        val ext = addon
        if (on) {
            if (ext == null) look(c) else c.enable(ext, WebExtensionController.EnableSource.USER).accept({ if (it != null) ready(c, it) }, { fail("enable", it) })
        } else {
            state = State.OFF
            if (ext != null) c.disable(ext, WebExtensionController.EnableSource.USER).accept({}, { fail("disable", it) })
        }
        Browser.current?.reload()
    }

    /** Whether things are blocked on this page: everywhere but at home and where it's turned off. */
    fun guards(url: String?): Boolean = Browser.settings.block && url != null && Address.site(url) !in open && !Address.isHome(Address.host(url))

    /** One tap on the shield: nothing is blocked on this site any more, or it is again. */
    fun allow(site: String, on: Boolean) {
        open = if (on) open + site else open - site
        Browser.io { Browser.store.open(site, on) }
        tell { Browser.current?.reload() }
    }

    private fun tell(then: () -> Unit = {}) {
        ask("engine", JSONArray(open).toString()) {}
        if (addon == null) return then()
        val lines = JSONArray()
        HOME.forEach { lines.put(it) }
        open.forEach { lines.put("$it/*") }
        ask("trust", lines.toString()) { answer ->
            // uBlock reads its lists for a moment after it starts.
            if (answer.isEmpty() && state == State.ON && tries < 20) {
                tries++
                Browser.later(1500) { tell(then) }
            } else {
                tries = 0
                then()
            }
        }
    }

    /** What was blocked on the page, by whose address, most first. */
    fun blocked(url: String, done: (Int, List<Pair<String, Int>>) -> Unit) = ask("count", url) { text ->
        runCatching {
            val o = JSONObject(text)
            val hosts = o.getJSONArray("hosts")
            done(o.getInt("count"), List(hosts.length()) { i -> hosts.getJSONArray(i).let { it.getString(0) to it.getInt(1) } })
        }.onFailure { done(0, emptyList()) }
    }

    private fun ask(what: String, arg: String, done: (String) -> Unit) {
        val p = port ?: return done("")
        val id = ++asked
        waiting[id] = done
        p.postMessage(JSONObject().put("id", id).put("what", what).put("arg", arg))
    }

    private val messages = object : WebExtension.MessageDelegate {
        override fun onConnect(p: WebExtension.Port) {
            port = p
            p.setDelegate(object : WebExtension.PortDelegate {
                override fun onPortMessage(message: Any, port: WebExtension.Port) {
                    val m = message as? JSONObject ?: return
                    waiting.remove(m.optInt("id"))?.invoke(m.optString("answer"))
                }

                override fun onDisconnect(gone: WebExtension.Port) {
                    if (port === gone) port = null
                    val left = waiting.values.toList()
                    waiting.clear()
                    left.forEach { it("") }
                }
            })
            tell()
        }
    }

    /** uBlock's own settings: its lists and rules, for who wants them. */
    var panel by mutableStateOf<String?>(null)
        private set

    /** Just after it was fetched the engine doesn't know that page's address yet. */
    private fun findPanel(c: WebExtensionController, ext: WebExtension, left: Int = 5) {
        panel = ext.metaData.optionsPageUrl?.let { "$it#3p-filters.html" }
        if (panel != null || left == 0) return
        Browser.later(3000) { c.list().accept({ all -> all?.firstOrNull { it.id == ID }?.let { findPanel(c, it, left - 1) } }, { fail("list", it) }) }
    }

    private fun fail(what: String, e: Throwable?) {
        Log.w(Browser.TAG, "shield $what: ${e?.javaClass?.simpleName} ${(e as? WebExtension.InstallException)?.code ?: ""}")
    }

    private const val DAY = 24 * 3600_000L

    /** Home networks: what runs there is the person's own. */
    private val HOME = listOf(
        """/^https?:\/\/(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/""",
        """/^https?:\/\/(\[(::1|f[cd]|fe[89ab])|[^.\/:]+(:\d+)?(\/|$))/""",
        """/^https?:\/\/[^\/:]+\.(local|lan|home|internal|localdomain|localhost|home\.arpa)(:\d+)?(\/|$)/""",
    )
}
