package org.promptly.sync.browser

import android.Manifest
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.ContentBlocking
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.PermissionDelegate.ContentPermission
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.MediaSession
import org.mozilla.geckoview.SlowScriptResponse
import org.mozilla.geckoview.WebRequestError
import org.mozilla.geckoview.WebResponse
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Answer
import org.promptly.sync.browser.core.Ask
import org.promptly.sync.browser.core.Asks
import org.promptly.sync.browser.core.Beyond
import org.promptly.sync.browser.core.Links
import org.promptly.sync.browser.core.Tab

/** Something long-pressed on a page. */
data class Hit(val link: String?, val text: String?, val source: String?, val kind: Int)

/** Why a page didn't open. */
data class Trouble(val url: String, val code: Int, val category: Int)

/** The page of a tab: the engine's session, while it has one, and what the bars show about it.
 *  It outlives its session: a tab put to sleep keeps [kept], and comes back from it. */
class Page(val id: Long) {
    var session: GeckoSession? = null
        private set

    /** Where it was: address, back and forward, how far down, what was typed in. */
    var kept: GeckoSession.SessionState? = null

    val tab: Tab? get() = Browser.book.find(id)
    val url: String? get() = tab?.url

    /** An address of the web, not the start page or one of the engine's own. */
    val web: Boolean get() = Address.ordinary(url)

    var loading by mutableStateOf(false)
        private set
    var progress by mutableIntStateOf(0)
        private set
    var canBack by mutableStateOf(false)
        private set
    var canForward by mutableStateOf(false)
        private set
    var secure by mutableStateOf<GeckoSession.ProgressDelegate.SecurityInformation?>(null)
        private set
    var trouble by mutableStateOf<Trouble?>(null)
    var full by mutableStateOf(false)
        private set
    var playing by mutableStateOf(false)
        private set
    var media by mutableStateOf<MediaSession?>(null)
        private set
    var mediaTitle by mutableStateOf("")
        private set
    var manifest by mutableStateOf<JSONObject?>(null)
        private set

    /** Something of it has been drawn: until then the last picture of it stands in. */
    var drawn by mutableStateOf(false)

    /** How many things uBlock Origin blocked on it, and the engine besides. */
    var blocked by mutableIntStateOf(0)
        private set
    private val byEngine = HashSet<String>()
    private var engine by mutableIntStateOf(0)

    var permits: List<ContentPermission> = emptyList()
        private set

    /** One question a page keeps asking is one too many. */
    private var asked = 0
    private var quiet = false

    private var crashes = 0

    fun count(badge: String?) {
        // "1.2k" above a thousand, "!" while its lists are being read.
        val t = badge?.trim().orEmpty().lowercase()
        blocked = when {
            t.isEmpty() -> 0
            t.endsWith("k") -> ((t.dropLast(1).toFloatOrNull() ?: 0f) * 1000).toInt()
            else -> t.toIntOrNull() ?: blocked
        }
    }

    /** Never the two added up: the engine also reports what uBlock Origin had stopped already. */
    val stopped: Int get() = maxOf(blocked, engine)

    /** What was stopped, by whose address: uBlock Origin's own [list], and what only the engine did. */
    fun stopped(list: List<Pair<String, Int>>): List<Pair<String, Int>> {
        val known = list.map { it.first }.toSet()
        val more = byEngine.groupingBy { Address.host(it).orEmpty() }.eachCount().filterKeys { it.isNotEmpty() && it !in known }
        return (list + more.toList()).sortedByDescending { it.second }
    }

    /** Its session, started if it has none. With [go], an address to open instead of where it was. */
    fun wake(go: String? = null): GeckoSession {
        session?.let { return it }
        val tab = tab ?: Tab(id)
        val runtime = Engine.start(Browser.app)
        val s = GeckoSession(Browser.settingsFor(tab))
        take(s)
        s.open(runtime)
        val state = kept
        val url = go ?: tab.url
        if (go == null && state != null) s.restoreState(state) else if (url != null) s.loadUri(url)
        return s
    }

    /** A session the engine made for a link that opens a window of its own. */
    fun adopt(s: GeckoSession) = take(s)

    private fun take(s: GeckoSession) {
        session = s
        drawn = false
        s.contentDelegate = content
        s.navigationDelegate = navigation
        s.progressDelegate = progressing
        s.historyDelegate = history
        s.permissionDelegate = permission
        s.promptDelegate = Prompts(this)
        s.contentBlockingDelegate = blocking
        s.mediaSessionDelegate = playingNow
        s.scrollDelegate = object : GeckoSession.ScrollDelegate {}
        Shield.hook(s)
    }

    fun load(url: String, flags: Int = GeckoSession.LOAD_FLAGS_NONE) {
        trouble = null
        quiet = false
        asked = 0
        val s = session
        if (s == null) {
            kept = null
            wake(url)
        } else s.load(GeckoSession.Loader().uri(url).flags(flags))
    }

    fun reload() {
        val t = trouble
        if (t != null) return load(t.url)
        val s = session
        if (s == null) Browser.show() else s.reload()
    }

    fun stop() {
        session?.stop()
    }

    fun back(): Boolean {
        if (trouble != null && drawn) {
            trouble = null
            return true
        }
        if (!canBack) return false
        session?.goBack()
        return true
    }

    fun forward() {
        session?.goForward()
    }

    /** Puts it away to save memory. */
    fun sleep() {
        val s = session ?: return
        forget()
        s.close()
    }

    /** "Clear history" also empties what Back goes to. */
    fun forgetWhere() {
        session?.purgeHistory()
        if (session == null) kept = null
        States.drop(id)
    }

    /** The tab is closed. */
    fun end() {
        Browser.prompts.filter { it.page === this }.forEach { it.dismiss() }
        sleep()
        kept = null
    }

    private fun forget() {
        session = null
        drawn = false
        loading = false
        playing = false
        media = null
        full = false
        Media.changed(this)
    }

    fun desktop(on: Boolean) {
        Browser.change { b -> b.edit(id) { it.copy(desktop = on) } }
        val s = session ?: return
        s.settings.userAgentMode = if (on) GeckoSessionSettings.USER_AGENT_MODE_DESKTOP else GeckoSessionSettings.USER_AGENT_MODE_MOBILE
        s.settings.viewportMode = if (on) GeckoSessionSettings.VIEWPORT_MODE_DESKTOP else GeckoSessionSettings.VIEWPORT_MODE_MOBILE
        s.reload()
    }

    // ---- What the engine tells

    private val content = object : GeckoSession.ContentDelegate {
        override fun onTitleChange(session: GeckoSession, title: String?) {
            Browser.titled(this@Page, title ?: "")
        }

        override fun onCloseRequest(session: GeckoSession) = Browser.close(id)

        override fun onFullScreen(session: GeckoSession, fullScreen: Boolean) {
            full = fullScreen
            Browser.screen?.fullScreen(this@Page, fullScreen)
        }

        override fun onContextMenu(session: GeckoSession, screenX: Int, screenY: Int, element: GeckoSession.ContentDelegate.ContextElement) {
            if (element.linkUri == null && element.srcUri == null) return
            Browser.screen?.context(this@Page, Hit(element.linkUri, element.linkText ?: element.title ?: element.altText, element.srcUri, element.type))
        }

        override fun onExternalResponse(session: GeckoSession, response: WebResponse) = Saves.offer(this@Page, response)

        override fun onFirstComposite(session: GeckoSession) {
            if (drawn) Browser.screen?.composited(this@Page)
        }

        override fun onFirstContentfulPaint(session: GeckoSession) {
            drawn = true
            Browser.screen?.composited(this@Page)
        }

        // The page's own process fell over, or Android took its memory. Once it comes back by
        // itself; a page that keeps falling over says so.
        override fun onCrash(session: GeckoSession) = gone(true)

        override fun onKill(session: GeckoSession) = gone(false)

        override fun onWebAppManifest(session: GeckoSession, m: JSONObject) {
            manifest = m
        }

        override fun onSlowScript(session: GeckoSession, scriptFileName: String): GeckoResult<SlowScriptResponse> {
            val r = GeckoResult<SlowScriptResponse>()
            Browser.ask(Prompt.Question(this@Page, "This page is slow", "Something in it keeps the page busy.", "Stop it", "Wait") { stop -> r.complete(if (stop) SlowScriptResponse.STOP else SlowScriptResponse.CONTINUE) })
            return r
        }
    }

    private fun gone(crash: Boolean) {
        val s = session
        forget()
        runCatching { s?.close() }
        if (crash) crashes++
        if (Browser.book.current != id) return
        if (crashes > 1) {
            crashes = 0
            trouble = Trouble(url ?: "", WebRequestError.ERROR_CONTENT_CRASHED, WebRequestError.ERROR_CATEGORY_CONTENT)
        } else Browser.show()
    }

    private val navigation = object : GeckoSession.NavigationDelegate {
        override fun onLocationChange(session: GeckoSession, url: String?, perms: List<ContentPermission>, hasUserGesture: Boolean) {
            permits = perms
            if (url == null || url == "about:blank") return
            manifest = null
            Browser.moved(this@Page, url)
        }

        override fun onCanGoBack(session: GeckoSession, can: Boolean) {
            canBack = can
        }

        override fun onCanGoForward(session: GeckoSession, can: Boolean) {
            canForward = can
        }

        override fun onLoadRequest(session: GeckoSession, request: GeckoSession.NavigationDelegate.LoadRequest): GeckoResult<AllowOrDeny>? = when (val to = Links.of(request.uri)) {
            Beyond.Page -> null
            Beyond.No -> GeckoResult.deny()
            is Beyond.App -> {
                away(to, request.hasUserGesture || request.isDirectNavigation)
                GeckoResult.deny()
            }
        }

        override fun onSubframeLoadRequest(session: GeckoSession, request: GeckoSession.NavigationDelegate.LoadRequest): GeckoResult<AllowOrDeny>? = when (val to = Links.of(request.uri)) {
            Beyond.Page -> null
            // A frame (an ad, mostly) may only open an app if you touched it.
            is Beyond.App -> {
                if (request.hasUserGesture) away(to, true)
                GeckoResult.deny()
            }
            Beyond.No -> GeckoResult.deny()
        }

        override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
            val tab = tab ?: return null
            if (Links.of(uri) !is Beyond.Page) {
                (Links.of(uri) as? Beyond.App)?.let { away(it, true) }
                return null
            }
            val new = GeckoSession(Browser.settingsFor(tab))
            Browser.open(uri.takeIf { it != "about:blank" }, tab.private, opener = id, session = new)
            return GeckoResult.fromValue(new)
        }

        override fun onLoadError(session: GeckoSession, uri: String?, error: WebRequestError): GeckoResult<String>? {
            loading = false
            // A certificate that isn't right has a page of the engine's own behind it: only from
            // there may it be told to go on.
            if (uri != null && error.category == WebRequestError.ERROR_CATEGORY_SECURITY && error.code == WebRequestError.ERROR_SECURITY_BAD_CERT) {
                Browser.moved(this@Page, uri)
                return GeckoResult.fromValue(CertPage.of(Browser.app, uri, error.certificate))
            }
            trouble = Trouble(uri ?: url ?: "", error.code, error.category)
            return null
        }
    }

    private fun away(to: Beyond.App, touched: Boolean) {
        if (quiet) return
        if (!touched && asked > 0) {
            quiet = true
            return
        }
        asked++
        Away.ask(this, to)
    }

    private val progressing = object : GeckoSession.ProgressDelegate {
        override fun onPageStart(session: GeckoSession, url: String) {
            loading = true
            progress = 5
            trouble = null
            byEngine.clear()
            wanted.clear()
            told.clear()
            engine = 0
            blocked = 0
        }

        override fun onPageStop(session: GeckoSession, success: Boolean) {
            loading = false
            drawn = true
            Browser.screen?.composited(this@Page)
            if (success) crashes = 0
        }

        override fun onProgressChange(session: GeckoSession, p: Int) {
            progress = p
        }

        override fun onSecurityChange(session: GeckoSession, info: GeckoSession.ProgressDelegate.SecurityInformation) {
            secure = info
        }

        override fun onSessionStateChange(session: GeckoSession, state: GeckoSession.SessionState) {
            kept = state
            if (tab?.private == false) States.keep(id, state)
        }
    }

    private val history = object : GeckoSession.HistoryDelegate {
        override fun onVisited(session: GeckoSession, url: String, lastVisitedURL: String?, flags: Int): GeckoResult<Boolean>? {
            val top = flags and GeckoSession.HistoryDelegate.VISIT_TOP_LEVEL != 0
            val real = flags and (GeckoSession.HistoryDelegate.VISIT_UNRECOVERABLE_ERROR or GeckoSession.HistoryDelegate.VISIT_REDIRECT_SOURCE or GeckoSession.HistoryDelegate.VISIT_REDIRECT_SOURCE_PERMANENT) == 0
            if (top && real && url != lastVisitedURL) Browser.visited(this@Page, url)
            return GeckoResult.fromValue(top)
        }
    }

    private val blocking = object : ContentBlocking.Delegate {
        override fun onContentBlocked(session: GeckoSession, event: ContentBlocking.BlockEvent) {
            // Counted once for each address.
            if (event.isBlocking && byEngine.size < 5000 && byEngine.add(event.uri)) engine = byEngine.size
        }
    }

    private companion object {
        val SEEING = mapOf(Manifest.permission.CAMERA to Ask.CAMERA, Manifest.permission.RECORD_AUDIO to Ask.MICROPHONE)
    }

    /** What was just allowed for a site, on the way from the phone's question to the engine's. */
    private var said: Pair<String, Set<Ask>>? = null

    /** What this page asked for, also where it got no question: the shield's sheet has it to turn on. */
    val wanted = mutableStateListOf<Ask>()
    private val told = HashSet<Ask>()

    private val permission = object : GeckoSession.PermissionDelegate {
        override fun onAndroidPermissionsRequest(session: GeckoSession, permissions: Array<out String>?, callback: GeckoSession.PermissionDelegate.Callback) {
            val screen = Browser.screen ?: return callback.reject()
            val list = permissions?.toList() ?: emptyList()
            // The engine asks for the phone's camera before the site has been asked about. Which
            // site wants it comes first, then the phone, and then it isn't asked a second time.
            // This one may come by way of any tab: the page in front is the one that can ask.
            val asks = list.mapNotNull { SEEING[it] }
            val front = Browser.current ?: return callback.reject()
            val site = Address.site(front.url)
            if (asks.isNotEmpty() && site != null) return front.decide(site, asks) { yes ->
                if (!yes) return@decide callback.reject()
                screen.phone(list) { ok ->
                    front.said = if (ok) site to asks.toSet() else null
                    if (ok) callback.grant() else callback.reject()
                }
            }
            screen.phone(list) { if (it) callback.grant() else callback.reject() }
        }

        override fun onContentPermissionRequest(session: GeckoSession, perm: ContentPermission): GeckoResult<Int>? {
            when (perm.permission) {
                // Moving pictures may play; sound waits for a touch.
                GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE -> return GeckoResult.fromValue(ContentPermission.VALUE_ALLOW)
                GeckoSession.PermissionDelegate.PERMISSION_AUTOPLAY_AUDIBLE, GeckoSession.PermissionDelegate.PERMISSION_XR -> return GeckoResult.fromValue(ContentPermission.VALUE_DENY)
            }
            val site = Address.site(perm.uri) ?: return GeckoResult.fromValue(ContentPermission.VALUE_DENY)
            if (perm.permission == GeckoSession.PermissionDelegate.PERMISSION_STORAGE_ACCESS) {
                val r = GeckoResult<Int>()
                Browser.ask(Prompt.Question(this@Page, "Stay signed in?", "${Address.name(perm.thirdPartyOrigin)} wants to use its own cookies on ${Address.name(perm.uri)}. It can then see that you're here.", "Allow", "No") {
                    r.complete(if (it) ContentPermission.VALUE_ALLOW else ContentPermission.VALUE_DENY)
                })
                return r
            }
            val ask = Permits.kind(perm.permission) ?: return GeckoResult.fromValue(ContentPermission.VALUE_DENY)
            val r = GeckoResult<Int>()
            decide(site, listOf(ask)) { yes -> r.complete(if (yes) ContentPermission.VALUE_ALLOW else ContentPermission.VALUE_DENY) }
            return r
        }

        override fun onMediaPermissionRequest(
            session: GeckoSession, uri: String, video: Array<out GeckoSession.PermissionDelegate.MediaSource>?,
            audio: Array<out GeckoSession.PermissionDelegate.MediaSource>?, callback: GeckoSession.PermissionDelegate.MediaCallback,
        ) {
            val site = Address.site(uri) ?: return callback.reject()
            // Another app's picture or the phone's own sound is not a camera or a microphone.
            val cams = video.orEmpty().filter { it.source == GeckoSession.PermissionDelegate.MediaSource.SOURCE_CAMERA }
            val mics = audio.orEmpty().filter { it.source == GeckoSession.PermissionDelegate.MediaSource.SOURCE_MICROPHONE }
            val asks = listOfNotNull(Ask.CAMERA.takeIf { cams.isNotEmpty() }, Ask.MICROPHONE.takeIf { mics.isNotEmpty() })
            if (asks.isEmpty()) return callback.reject()
            // The camera that looks at you first: calls are what this is mostly for.
            val cam = cams.firstOrNull { "front" in (it.name ?: "").lowercase() } ?: cams.firstOrNull()
            val done = said?.takeIf { it.first == site && it.second.containsAll(asks) } != null
            said = null
            if (done) return callback.grant(cam, mics.firstOrNull())
            decide(site, asks) { yes ->
                val screen = Browser.screen
                if (!yes || screen == null) return@decide callback.reject()
                screen.phone(SEEING.filterValues { it in asks }.keys.toList()) { ok -> if (ok) callback.grant(cam, mics.firstOrNull()) else callback.reject() }
            }
        }
    }

    private fun decide(site: String, asks: List<Ask>, done: (Boolean) -> Unit) {
        val private = tab?.private == true
        val all = asks.map { Asks.answer(it, if (private) null else Browser.answers[site]?.get(it), Browser.settings.never) }
        for (a in asks) if (a !in wanted) wanted.add(a)
        if (Answer.NO in all) {
            // Someone who said no here before gets a line, not silence. What is off everywhere stays silent.
            val own = asks.firstOrNull { !private && Browser.answers[site]?.get(it) == false }
            if (own != null && Browser.book.current == id && told.add(own)) Browser.screen?.say("${own.title} is off for ${Address.name(site)}", "Change") { Browser.screen?.shield() }
            return done(false)
        }
        if (all.all { it == Answer.YES }) return done(true)
        if (Browser.book.current != id) return done(false)
        Browser.ask(Prompt.Permission(this, Address.name(site), asks, !private) { yes, always ->
            if (always && !private) asks.forEach { Browser.answer(site, it, yes) }
            done(yes)
        })
    }

    private val playingNow = object : MediaSession.Delegate {
        override fun onActivated(session: GeckoSession, m: MediaSession) {
            media = m
            Media.changed(this@Page)
        }

        override fun onDeactivated(session: GeckoSession, m: MediaSession) {
            media = null
            playing = false
            Media.changed(this@Page)
        }

        override fun onMetadata(session: GeckoSession, m: MediaSession, meta: MediaSession.Metadata) {
            mediaTitle = listOfNotNull(meta.title?.takeIf { it.isNotBlank() }, meta.artist?.takeIf { it.isNotBlank() }).joinToString(" · ")
            Media.changed(this@Page)
        }

        override fun onPlay(session: GeckoSession, m: MediaSession) {
            media = m
            playing = true
            Media.changed(this@Page)
        }

        override fun onPause(session: GeckoSession, m: MediaSession) {
            playing = false
            Media.changed(this@Page)
        }

        override fun onStop(session: GeckoSession, m: MediaSession) {
            playing = false
            Media.changed(this@Page)
        }

        override fun onFullscreen(session: GeckoSession, m: MediaSession, enabled: Boolean, meta: MediaSession.ElementMetadata?) {
            Media.shape = if (enabled && meta != null && meta.width > 0 && meta.height > 0) meta.width.toInt() to meta.height.toInt() else null
        }
    }
}
