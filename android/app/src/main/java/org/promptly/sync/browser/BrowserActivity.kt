package org.promptly.sync.browser

import android.app.PictureInPictureParams
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Log
import android.util.Rational
import android.view.KeyEvent
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalConfiguration
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.PromptDelegate.DateTimePrompt
import org.mozilla.geckoview.GeckoSession.PromptDelegate.FilePrompt
import org.mozilla.geckoview.GeckoWebExecutor
import org.mozilla.geckoview.WebRequest
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Group
import org.promptly.sync.browser.core.MarkTree
import org.promptly.sync.browser.ui.BrowserScreen
import org.promptly.sync.browser.ui.BrowserTheme
import org.promptly.sync.browser.ui.Hands
import org.promptly.sync.browser.ui.Over
import org.promptly.sync.browser.ui.Sheet
import org.promptly.sync.browser.ui.Ui
import org.promptly.sync.browser.ui.lookOf
import java.io.File
import kotlin.math.abs

/** The Browser: one screen, in a process of its own (see [Engine]). */
class BrowserActivity : FragmentActivity(), Browser.Screen {
    val ui = Ui()
    private lateinit var view: PageView
    private lateinit var root: FrameLayout
    private var dark by mutableStateOf(false)
    private var shown: Page? = null
    private var unlockedAt = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        val began = SystemClock.uptimeMillis()
        // What Android kept of this screen is not needed: the tabs keep themselves.
        super.onCreate(null)
        Browser.init(this)
        dark = isDark(resources.configuration)
        bars()
        ui.locked = Browser.settings.privateLock
        view = PageView(this)
        view.bars = object : PageView.Bars {
            override fun moved(away: Float) {
                ui.away = away
            }

            override fun pulled(by: Float) {
                ui.pull = by
            }

            override fun released(reload: Boolean) {
                ui.pull = 0f
                if (!reload) return
                ui.reloading = true
                shown?.reload()
                Browser.later(4000) { ui.reloading = false }
            }
        }
        val over = ComposeView(this).apply {
            // The browser's own boxes are no form to fill in.
            importantForAutofill = android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            setContent {
                val phone = isSystemInDarkTheme()
                val now = when (Browser.settings.look) {
                    Settings.Look.PHONE -> phone
                    else -> Browser.settings.look == Settings.Look.DARK
                }
                val private = Browser.book.tab?.private == true
                LaunchedEffect(now, private) {
                    dark = now
                    bars()
                    // Only before a page has drawn: over one that has, it would never go again.
                    if (!ui.drawn) view.gecko.coverUntilFirstPaint(color(lookOf(now, private).bg))
                    root.setBackgroundColor(color(lookOf(now, private).bg))
                }
                val c = LocalConfiguration.current
                BrowserTheme(now, private) { BrowserScreen(ui, hands, wide = c.screenWidthDp >= 700) }
            }
        }
        root = FrameLayout(this).apply {
            setBackgroundColor(color(lookOf(dark, Browser.book.tab?.private == true).bg))
            addView(view, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            addView(over, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        setContentView(root)
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(view) { v, i ->
            // The page itself keeps clear of the clock and the navigation bar.
            val b = i.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(if (ui.full) 0 else b.left, if (ui.full) 0 else b.top, if (ui.full) 0 else b.right, if (ui.full) 0 else maxOf(b.bottom, i.getInsets(WindowInsetsCompat.Type.ime()).bottom))
            i
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = back()
        })
        // What says a page didn't open can't be scrolled, so nothing else would bring the bars back.
        lifecycleScope.launch { snapshotFlow { Browser.book.tab?.let { Browser.page(it.id).trouble } }.collect { if (it != null) view.settle(0f) } }
        lifecycleScope.launch { snapshotFlow { Triple(ui.topBar, ui.bottomBar, ui.full || ui.small) }.collect { (t, b, full) -> if (full) view.setBars(0, 0) else view.setBars(t, b) } }
        lifecycleScope.launch { snapshotFlow { Browser.settings.barHides && Browser.book.tab?.url != null }.collect { view.hides = it } }
        // TalkBack doesn't read the page under a room or a sheet.
        lifecycleScope.launch {
            snapshotFlow { ui.over != null || ui.sheet != null }.collect {
                view.importantForAccessibility = if (it) android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else android.view.View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
            }
        }
        lifecycleScope.launch { snapshotFlow { shown?.loading }.collect { if (it != true) ui.reloading = false } }
        lifecycleScope.launch {
            // Nothing of a private tab in screenshots or in the list of recent apps.
            snapshotFlow { Browser.book.tab?.private == true || ui.over == Over.GRID && ui.gridPrivate }.collect {
                if (it) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
        }
        Browser.screen = this
        take(intent, fresh = savedInstanceState == null)
        // The engine takes a moment to start: this screen is drawn and answers first.
        over.viewTreeObserver.addOnDrawListener(object : android.view.ViewTreeObserver.OnDrawListener {
            private var done = false
            override fun onDraw() {
                if (done) return
                done = true
                over.post {
                    over.viewTreeObserver.removeOnDrawListener(this)
                    Log.i(Browser.TAG, "first screen in ${SystemClock.uptimeMillis() - began} ms, ${SystemClock.uptimeMillis() - android.os.Process.getStartUptimeMillis()} ms after the process began")
                    begin()
                }
            }
        })
    }

    private var begun = false

    private fun begin() {
        begun = true
        // With only a start page there is nothing to load, but the next thing is an address:
        // the engine warms up while it is typed.
        if (Browser.book.tab?.url != null) Browser.show() else root.postDelayed({ if (!isDestroyed) Engine.start(this) }, 250)
        root.postDelayed({ if (lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)) { Marks.begin(); Post.begin() } }, 1500)
        root.postDelayed({ if (!isDestroyed) Shield.start(Engine.start(this)) }, 900)
    }

    private fun color(c: androidx.compose.ui.graphics.Color) = android.graphics.Color.argb(c.alpha, c.red, c.green, c.blue)

    private fun isDark(c: Configuration) = when (Browser.settings.look) {
        Settings.Look.PHONE -> c.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        else -> Browser.settings.look == Settings.Look.DARK
    }

    /**
     * The clock and the navigation bar lie over the browser, light on dark and dark on light. Not with
     * enableEdgeToEdge: it puts the look of its first call back each time the phone is turned.
     */
    private fun bars() {
        val on = dark || Browser.book.tab?.private == true
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.attributes = window.attributes.apply {
            layoutInDisplayCutoutMode =
                if (Build.VERSION.SDK_INT >= 30) WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        window.isStatusBarContrastEnforced = false
        window.isNavigationBarContrastEnforced = false
        // The theme's own light bar, for before the first drawing, stays on otherwise.
        @Suppress("DEPRECATION")
        if (on) window.decorView.run { systemUiVisibility = systemUiVisibility and android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR.inv() }
        WindowCompat.getInsetsController(window, window.decorView).run {
            isAppearanceLightStatusBars = !on
            isAppearanceLightNavigationBars = !on
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        dark = isDark(newConfig)
        bars()
        Engine.ifRunning()?.let {
            it.configurationChanged(newConfig)
            it.orientationChanged(newConfig.orientation)
        }
    }

    // ---- How it was opened

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        take(intent, true)
    }

    private fun take(i: Intent?, fresh: Boolean) {
        i ?: return
        when (i.action) {
            ACTION_SWITCH -> Sides.handed(i.data)
            ACTION_DOWNLOADS -> ui.over = Over.SAVES
            ACTION_TAB -> Browser.select(i.getLongExtra(EXTRA_TAB, 0).takeIf { Browser.book.find(it) != null } ?: return)
            ACTION_SENT -> if (fresh) i.getStringExtra(EXTRA_SENT)?.let { id -> Post.take(id) { vault { Post.take(id) {} } } }
            ACTION_PRIVATE -> Browser.open(null, private = true)
            ACTION_NEW -> Browser.open(null, private = false)
            Intent.ACTION_VIEW -> if (fresh) i.dataString?.takeIf { Address.ordinary(it) }?.let { link(it) }
            Intent.ACTION_WEB_SEARCH -> if (fresh) i.getStringExtra(android.app.SearchManager.QUERY)?.let { q -> Address.of(q, Browser.settings.engine)?.let { link(it) } }
        }
        i.action = null
    }

    /** A link from another app: a tab of its own, unless an empty one is in front. */
    private fun link(url: String) {
        ui.over = null
        ui.sheet = null
        val t = Browser.book.tab
        if (t != null && t.url == null && !t.private) Browser.go(url) else Browser.open(url, private = false)
    }

    // ---- The page on the screen

    override fun show(page: Page) {
        if (!begun) return
        val tab = page.tab ?: return
        if (tab.url == null && page.session == null) {
            put(page, null)
            return
        }
        val s = page.wake()
        put(page, s)
    }

    private fun put(page: Page, s: GeckoSession?) {
        val g = view.gecko
        if (g.session === s && shown === page) return
        if (ui.full && shown !== page) {
            shown?.session?.exitFullScreen()
            whole(false)
        }
        shown?.takeIf { it !== page }?.session?.let { old ->
            old.setActive(false)
            old.setFocused(false)
        }
        if (g.session != null && g.session !== s) g.releaseSession()
        shown = page
        ui.drawn = false
        ui.finding = false
        ui.reloading = false
        view.set(0f)
        g.visibility = if (s == null) android.view.View.INVISIBLE else android.view.View.VISIBLE
        if (s == null) return
        g.coverUntilFirstPaint(color(lookOf(dark, page.tab?.private == true).bg))
        g.setSession(s)
        s.setActive(true)
        s.setFocused(true)
        s.selectionActionDelegate = org.mozilla.geckoview.BasicSelectionActionDelegate(this)
        g.setActivityContextDelegate { this }
    }

    override fun composited(page: Page) {
        if (shown !== page) return
        ui.drawn = true
        snaps = 0
        root.removeCallbacks(snap)
        root.postDelayed(snap, 900)
    }

    private var snaps = 0

    /** Once a page stands still. When another one takes its place it's too late: its surface is gone. */
    private val snap = Runnable { shown?.let { if (ui.over == null) picture(it) } }

    /** A picture of the page for the tab grid. */
    private fun picture(page: Page, then: () -> Unit = {}) {
        val g = view.gecko
        if (shown !== page || page.session == null || !ui.drawn || page.trouble != null || !g.isAttachedToWindow || g.width == 0) return then()
        runCatching {
            g.capturePixels().accept({ b ->
                if (b != null) Browser.keepPicture(page.id, cut(b)) {
                    // Nothing on it yet: a slow page. Once more in a while.
                    if (shown === page && snaps++ < 4) root.postDelayed(snap, 1500)
                }
                then()
            }, { then() })
        }.onFailure { then() }
    }

    /** Without what the bars cover at the bottom. */
    private fun cut(b: Bitmap): Bitmap {
        val h = b.height - ((ui.topBar + ui.bottomBar) * (1 - view.away)).toInt()
        return if (h in 1 until b.height) Bitmap.createBitmap(b, 0, 0, b.width, h) else b
    }

    override fun say(text: String, action: String?, run: (() -> Unit)?) {
        ui.line = org.promptly.sync.browser.ui.Line(text, action, run)
    }

    override fun context(page: Page, hit: Hit) {
        root.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
        ui.sheet = Sheet.Held(page, hit)
    }

    override fun barsBack() = view.settle(0f)

    override fun shield() = hands.shield()

    override fun closeRooms() {
        ui.over = null
    }

    override fun fullScreen(page: Page, on: Boolean) {
        if (shown === page) whole(on)
    }

    private fun whole(on: Boolean) {
        ui.full = on
        val c = WindowCompat.getInsetsController(window, root)
        c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (on) c.hide(WindowInsetsCompat.Type.systemBars()) else c.show(WindowInsetsCompat.Type.systemBars())
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        view.set(0f)
        view.requestApplyInsets()
        if (!on) Media.shape = null
    }

    // ---- Back

    private fun back() {
        val page = shown
        when {
            ui.back() -> Unit
            ui.full -> page?.session?.exitFullScreen()
            page?.back() == true -> Unit
            else -> {
                val tab = Browser.book.tab
                // A tab a link opened: closing it goes back to where the link was.
                if (tab?.opener != null && Browser.book.find(tab.opener) != null) Browser.close(tab.id)
                else moveTaskToBack(true)
            }
        }
    }

    // ---- Coming and going

    override fun onStart() {
        super.onStart()
        Browser.screen = this
        if (begun) {
            Marks.begin()
            Post.begin()
        }
        val away = SystemClock.elapsedRealtime() - unlockedAt
        if (Browser.settings.privateLock && Browser.book.tabs.any { it.private } && (unlockedAt == 0L || away > 30_000)) ui.locked = true
        shown?.session?.setActive(true)
        if (begun && shown?.session == null) Browser.show()
    }

    override fun onResume() {
        super.onResume()
        shown?.session?.setFocused(true)
    }

    override fun onPause() {
        super.onPause()
        shown?.let { if (!ui.small) picture(it) }
        shown?.session?.flushSessionState()
        States.write()
        Browser.write()
    }

    override fun onStop() {
        super.onStop()
        if (!ui.locked) unlockedAt = SystemClock.elapsedRealtime()
        // Not while its own unlock screen lies over this one.
        if (then == null) Marks.end()
        Post.end()
        val p = shown
        if (p != null && !p.playing) p.session?.setActive(false)
    }

    override fun onDestroy() {
        if (Browser.screen === this) Browser.screen = null
        view.gecko.releaseSession()
        super.onDestroy()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_BACKGROUND) Browser.trim(1) else if (level >= TRIM_MEMORY_UI_HIDDEN) Browser.trim(3)
    }

    // ---- Video in a small window

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (!ui.full || shown?.playing != true || !packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return
        val (w, h) = Media.shape ?: (16 to 9)
        val r = (w.toFloat() / h).coerceIn(0.42f, 2.38f)
        runCatching { enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(Rational((r * 1000).toInt(), 1000)).build()) }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        ui.small = isInPictureInPictureMode
        if (!isInPictureInPictureMode && lifecycle.currentState == androidx.lifecycle.Lifecycle.State.CREATED) shown?.media?.pause()
    }

    // ---- What pages need of the phone

    private var phoneDone: ((Boolean) -> Unit)? = null
    private val phoneAsk = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r ->
        phoneDone?.invoke(r.values.any { it })
        phoneDone = null
    }

    override fun phone(permissions: List<String>, done: (Boolean) -> Unit) {
        val need = permissions.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (need.isEmpty()) return done(true)
        phoneDone?.invoke(false)
        phoneDone = done
        phoneAsk.launch(need.toTypedArray())
    }

    private var picked: ((List<Uri>) -> Unit)? = null
    private var shot: Uri? = null
    private val pickOne = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val d = r.data
        val clip = d?.clipData
        val files = when {
            r.resultCode != RESULT_OK -> emptyList()
            clip != null -> List(clip.itemCount) { clip.getItemAt(it).uri }
            d?.data != null -> listOf(d.data!!)
            shot != null -> listOfNotNull(shot)
            else -> emptyList()
        }
        picked?.invoke(files)
        picked = null
        shot = null
    }

    override fun pick(page: Page, prompt: FilePrompt, done: (List<Uri>) -> Unit) {
        picked?.invoke(emptyList())
        picked = done
        val types = prompt.mimeTypes.orEmpty().map { if (it.startsWith(".")) android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.drop(1).lowercase()) ?: "*/*" else it }.filter { '/' in it }.distinct()
        val picture = types.any { it.startsWith("image/") }
        val film = types.any { it.startsWith("video/") }
        val direct = prompt.capture != FilePrompt.Capture.NONE && (picture || film)
        fun files() {
            val i = if (prompt.type == FilePrompt.Type.FOLDER) Intent(Intent.ACTION_OPEN_DOCUMENT_TREE) else Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(types.singleOrNull() ?: "*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, prompt.type == FilePrompt.Type.MULTIPLE)
            if (types.size > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
            runCatching { pickOne.launch(if (picture && prompt.type != FilePrompt.Type.FOLDER) Intent.createChooser(i, null).putExtra(Intent.EXTRA_INITIAL_INTENTS, listOfNotNull(camera(false)).toTypedArray()) else i) }.onFailure { Log.w(Browser.TAG, "no file picker: ${it.javaClass.simpleName}"); picked?.invoke(emptyList()); picked = null }
        }
        // Straight to the camera only when the page asks for that. Android wants the camera
        // permission for it, since this app has it declared; for a file nobody is asked.
        if (direct) phone(listOf(android.Manifest.permission.CAMERA)) { ok ->
            val c = if (ok) camera(film && !picture) else null
            if (c == null || runCatching { pickOne.launch(c) }.isFailure) files()
        } else files()
    }

    private fun camera(film: Boolean): Intent? {
        if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return null
        val dir = File(cacheDir, "browser-shots").apply { mkdirs() }
        dir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 3600_000 }?.forEach { it.delete() }
        val f = File(dir, "photo-${System.currentTimeMillis()}.${if (film) "mp4" else "jpg"}")
        val uri = runCatching { FileProvider.getUriForFile(this, "$packageName.browserfiles", f) }.getOrNull() ?: return null
        shot = uri
        return Intent(if (film) MediaStore.ACTION_VIDEO_CAPTURE else MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    override fun dateTime(prompt: DateTimePrompt, done: (String?) -> Unit) = Dates.ask(this, prompt, done)

    // ---- The fingerprint

    private fun unlock(then: () -> Unit) {
        val kinds = BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL
        if (BiometricManager.from(this).canAuthenticate(kinds) != BiometricManager.BIOMETRIC_SUCCESS) return say("Set up a screen lock on this phone first")
        BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = then()
        }).authenticate(BiometricPrompt.PromptInfo.Builder().setTitle("Private tabs").setAllowedAuthenticators(kinds).build())
    }

    // ---- The keyboard, for tablets and phones with one

    override fun dispatchKeyEvent(e: KeyEvent): Boolean {
        if (e.action == KeyEvent.ACTION_DOWN && (e.isCtrlPressed || e.keyCode == KeyEvent.KEYCODE_F5) && keys(e)) return true
        return super.dispatchKeyEvent(e)
    }

    private fun keys(e: KeyEvent): Boolean {
        val tab = Browser.book.tab
        when (e.keyCode) {
            KeyEvent.KEYCODE_T -> if (e.isShiftPressed) Browser.reopen() else hands.new()
            KeyEvent.KEYCODE_N -> if (e.isShiftPressed) Browser.open(null, private = true) else hands.new()
            KeyEvent.KEYCODE_W -> tab?.let { hands.close(it.id) }
            KeyEvent.KEYCODE_L -> hands.type()
            KeyEvent.KEYCODE_R, KeyEvent.KEYCODE_F5 -> shown?.reload()
            KeyEvent.KEYCODE_F -> hands.find()
            KeyEvent.KEYCODE_H -> ui.over = Over.HISTORY
            KeyEvent.KEYCODE_J -> ui.over = Over.SAVES
            KeyEvent.KEYCODE_D -> hands.star()
            KeyEvent.KEYCODE_P -> hands.print()
            KeyEvent.KEYCODE_TAB -> {
                val side = Browser.book.side(tab?.private == true)
                val at = side.indexOfFirst { it.id == tab?.id }
                if (side.size > 1) Browser.select(side[Math.floorMod(at + if (e.isShiftPressed) -1 else 1, side.size)].id)
            }
            else -> return false
        }
        return true
    }

    // ---- The vault, for bookmarks

    private var then: (() -> Unit)? = null
    private val gate = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { r ->
        val run = then
        then = null
        Marks.read(fresh = true) { if (r.resultCode == RESULT_OK && Marks.state == Marks.State.OPEN) run?.invoke() }
    }

    /** Runs [run] with the vault open, which may take a fingerprint. */
    private fun vault(run: () -> Unit) {
        when (Marks.state) {
            Marks.State.OPEN -> run()
            Marks.State.LOCKED -> {
                then = run
                gate.launch(Intent(this, org.promptly.sync.passwords.browser.VaultGateActivity::class.java))
            }
            Marks.State.NONE -> ui.over = Over.MARKS
            Marks.State.UNKNOWN -> Marks.read { if (Marks.state != Marks.State.UNKNOWN) vault(run) }
        }
    }

    // ---- What the screen's buttons do

    private val hands = object : Hands {
        override fun type() {
            ui.typed = null
            shown?.let { picture(it) }
            ui.over = Over.TYPE
        }

        override fun grid() {
            ui.gridPrivate = Browser.book.tab?.private == true
            val p = shown
            // The picture of the page in front is taken first: it is what the grid opens with.
            if (p?.session != null) picture(p)
            ui.over = Over.GRID
        }

        override fun menu() {
            ui.sheet = Sheet.Menu
        }

        override fun shield() {
            ui.sheet = Sheet.Shield
        }

        override fun new() = new(Browser.book.tab?.private == true)

        override fun held() {
            Browser.book.tab?.url?.let { Clips.copy(this@BrowserActivity, it) }
        }

        override fun slide(by: Float) {
            val none = Browser.book.beside(if (by > 0) -1 else 1) == null
            // At the end of the row it gives a little and holds.
            ui.slide = if (none) by / 5 else by
            view.translationX = ui.slide
        }

        override fun slid(velocity: Float) {
            val w = root.width.toFloat()
            val sign = if (ui.slide > 0) -1 else 1
            val next = Browser.book.beside(sign)
            val go = next != null && (abs(ui.slide) > w * 0.35f || abs(velocity) > 900 && velocity * ui.slide > 0)
            val end = if (go) -sign * (w + 12 * resources.displayMetrics.density) else 0f
            android.animation.ValueAnimator.ofFloat(ui.slide, end).apply {
                duration = if (go) 190 else 160
                interpolator = android.view.animation.DecelerateInterpolator(1.6f)
                addUpdateListener {
                    ui.slide = it.animatedValue as Float
                    view.translationX = ui.slide
                }
                addListener(object : android.animation.AnimatorListenerAdapter() {
                    override fun onAnimationEnd(animation: android.animation.Animator) {
                        if (go) Browser.select(next!!.id)
                        ui.slide = 0f
                        view.translationX = 0f
                    }
                })
                start()
            }
        }

        override fun over(o: Over) {
            ui.over = o
        }

        override fun find() {
            if (shown?.session != null) ui.finding = true
        }

        override fun print() {
            shown?.session?.printPageContent()
        }

        override fun pdf() {
            val p = shown ?: return
            val name = (p.tab?.title?.ifEmpty { null } ?: Address.name(p.url)).take(80) + ".pdf"
            p.session?.saveAsPdf()?.accept({ s -> if (s != null) Saves.keep(name, "application/pdf", p.url.orEmpty(), s, p.tab?.private == true) }, { say("This page can't be saved") })
        }

        override fun home() {
            val p = shown ?: return
            val url = p.manifest?.optString("start_url")?.takeIf { Address.site(it) == Address.site(p.url) } ?: p.url ?: return
            val name = p.manifest?.optString("short_name")?.ifEmpty { null } ?: p.manifest?.optString("name")?.ifEmpty { null } ?: p.tab?.title?.ifEmpty { null } ?: Address.name(url)
            val m = getSystemService(ShortcutManager::class.java)
            if (!m.isRequestPinShortcutSupported) return say("This home screen doesn't take new icons")
            val open = Intent(Intent.ACTION_VIEW, Uri.parse(url)).setClass(this@BrowserActivity, BrowserActivity::class.java)
            m.requestPinShortcut(ShortcutInfo.Builder(this@BrowserActivity, "site-" + url.hashCode()).setShortLabel(name.take(24)).setLongLabel(name.take(60)).setIcon(icon(url)).setIntent(open).build(), null)
        }

        private fun icon(url: String): Icon {
            val size = 216
            val b = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
            val c = Canvas(b)
            c.drawColor(android.graphics.Color.WHITE)
            val i = SiteIcons.of(url)
            if (i != null) c.drawBitmap(i, null, android.graphics.Rect(58, 58, 158, 158), android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG))
            else c.drawText(
                Address.name(url).take(1).uppercase(), size / 2f, 140f,
                android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { textSize = 96f; textAlign = android.graphics.Paint.Align.CENTER; color = 0xFFD97757.toInt(); isFakeBoldText = true },
            )
            return Icon.createWithAdaptiveBitmap(b)
        }

        override fun star() {
            val t = Browser.book.tab ?: return
            val url = t.url?.takeIf { Address.ordinary(it) } ?: return
            vault {
                Marks.touch()
                val had = Marks.of(url)
                if (had != null) ui.sheet = Sheet.Star(had.id)
                else Marks.add(Browser.settings.markFolder.takeIf { it in Marks.tree.folders().map { f -> f.first } } ?: MarkTree.BAR, t.title.ifEmpty { Address.name(url) }, url) { id ->
                    if (id != null) Marks.read { say("Bookmarked", "Edit") { ui.sheet = Sheet.Star(id) } }
                }
            }
        }

        override fun send(tabs: List<Post.Page>) {
            if (tabs.isEmpty()) return say("Only web pages can be sent")
            ui.sheet = Sheet.Send(tabs)
        }

        override fun openVault() = vault { Marks.touch() }

        override fun setUpVault() {
            startActivity(Intent(this@BrowserActivity, org.promptly.sync.passwords.ui.PasswordsActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }

        override fun small() {
            ui.sheet = Sheet.Size
        }

        override fun pick(id: Long) {
            ui.over = null
            Browser.select(id)
        }

        override fun close(id: Long) {
            val t = Browser.book.find(id) ?: return
            Browser.close(id)
            if (ui.over == Over.GRID && Browser.book.side(ui.gridPrivate).let { s -> s.isEmpty() || s.size == 1 && s[0].url == null && !ui.gridPrivate }) ui.over = if (ui.gridPrivate) Over.GRID else null
            if (!t.private && t.url != null) say("Closed ${t.title.ifEmpty { Address.name(t.url) }}", "Undo") { Browser.reopen(t.id) }
        }

        override fun new(private: Boolean) {
            ui.over = null
            Browser.open(null, private)
            if (private) ui.locked = false
        }

        override fun closeAll(private: Boolean) {
            val n = Browser.book.side(private).count { it.url != null }
            val before = Browser.book
            ui.over = null
            Browser.closeAll(private)
            if (!private && n > 0) say(if (n == 1) "Closed 1 tab" else "Closed $n tabs", "Undo") { Browser.restore(before) }
        }

        override fun side(private: Boolean) {
            ui.gridPrivate = private
        }

        override fun rename(group: Group) {
            Browser.prompts.add(Prompt.Text(null, "Name this group", "", group.name) { v -> if (v != null) Browser.change { it.rename(group.id, v.trim()) } })
            ui.over = Over.GRID
        }

        override fun closed() {
            if (Browser.book.closed.isEmpty()) say("No closed tabs") else Browser.reopen()
            ui.over = null
        }

        override fun unlock() = unlock { ui.locked = false }

        override fun go(url: String) {
            ui.over = null
            Browser.go(url)
        }

        override fun side(to: Sides.Side) = Sides.go(this@BrowserActivity, to)

        override fun save(url: String) {
            val p = shown
            val runtime = Engine.start(this@BrowserActivity)
            if (!Address.ordinary(url)) {
                // data: and blob: belong to the page: only it can hand them over.
                p?.session?.loadUri(url)
                return
            }
            val flags = if (p?.tab?.private == true) GeckoWebExecutor.FETCH_FLAGS_PRIVATE else GeckoWebExecutor.FETCH_FLAGS_NONE
            val r = WebRequest.Builder(url).apply { p?.url?.takeIf { Address.ordinary(it) }?.let { referrer(it) } }.build()
            GeckoWebExecutor(runtime).fetch(r, flags).accept({ if (it != null) Saves.offer(p ?: Browser.page(Browser.book.current ?: 0), it) }, { say("That didn't download") })
        }

        override fun lock(on: Boolean) = unlock {
            Browser.settings.privateLock = on
            if (!on) ui.locked = false
        }

        override fun again() {
            shown?.reload()
        }
    }

    companion object {
        const val ACTION_SWITCH = "org.promptly.app.browser.SWITCH"
        const val ACTION_DOWNLOADS = "org.promptly.app.browser.DOWNLOADS"
        const val ACTION_TAB = "org.promptly.app.browser.TAB"
        const val ACTION_PRIVATE = "org.promptly.app.browser.PRIVATE"
        const val ACTION_NEW = "org.promptly.app.browser.NEW"
        const val EXTRA_TAB = "tab"

        /** A tab from another device, by the id of its record (Post). */
        const val ACTION_SENT = "org.promptly.app.browser.SENT"
        const val EXTRA_SENT = "sent"
    }
}
