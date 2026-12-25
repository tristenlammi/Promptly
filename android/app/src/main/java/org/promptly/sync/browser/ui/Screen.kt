package org.promptly.sync.browser.ui

import android.view.accessibility.AccessibilityManager
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.WebRequestError
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Page
import org.promptly.sync.browser.Pictures
import org.promptly.sync.browser.Sides
import org.promptly.sync.browser.Trouble
import org.promptly.sync.browser.core.Address
import kotlin.math.roundToInt

/** What the screen can't do by itself, done by the activity. */
interface Hands : BarHands, MenuHands, GridHands {
    fun go(url: String)
    fun side(to: Sides.Side)
    fun save(url: String)
    fun lock(on: Boolean)
    fun home(url: String) = go(url)
    fun again()
    fun openVault()
    fun setUpVault()
}

/** The switch with the line under it, as the page has it (`HIGH` in PhoneSides.tsx). */
val SWITCH = 48.dp
val BAR = 56.dp

@Composable
fun BrowserScreen(ui: Ui, hands: Hands, wide: Boolean) {
    val l = look
    val book = Browser.book
    val tab = book.tab
    val page = Browser.current
    val s = Browser.settings
    val start = tab?.url == null
    val density = LocalDensity.current
    val status = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val nav = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val barTop = wide || s.barAtTop
    val sides = !wide && s.sides
    val top = status + (if (sides) SWITCH else 0.dp) + if (barTop) BAR + 1.dp else 0.dp
    val bottom = nav + if (barTop) 0.dp else BAR + 1.dp
    LaunchedEffect(top, bottom, density) {
        with(density) {
            // The status bar's height stays covered: a page never runs under the clock.
            ui.topBar = (top - status).roundToPx()
            ui.bottomBar = (bottom - nav).roundToPx()
        }
    }
    BackHandler(ui.over != null || ui.sheet != null || ui.finding) { ui.back() }

    // Beside the camera's hole when the phone lies on its side, as the page does.
    Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))) {
        if (ui.small) return@Box
        // Under a room or a sheet nothing is read out (the page itself: BrowserActivity).
        val quiet = if (ui.over != null || ui.sheet != null) Modifier.clearAndSetSemantics {} else Modifier
        // The page's place: what stands in while the engine has nothing to show yet.
        Box(quiet.fillMaxSize().graphicsLayer { translationX = ui.slide }) {
            val t = page?.trouble
            when {
                start -> StartPage(tab?.private == true, top, bottom, !barTop, hands::go, hands::over)
                t != null -> TroublePage(t, page, top, bottom, hands)
                !ui.drawn && !ui.full -> Waiting(tab?.id ?: 0, top)
            }
        }
        Neighbour(ui, top)
        if (ui.full) return@Box

        // The bars. Moved while drawing, so scrolling costs no layout.
        Column(
            quiet.fillMaxWidth().align(Alignment.TopCenter).graphicsLayer { translationY = -(top - status).toPx() * if (start) 0f else ui.away }.background(l.surface),
        ) {
            Spacer(Modifier.fillMaxWidth().height(status).background(l.bg))
            if (sides) Row(Modifier.fillMaxWidth().height(SWITCH - 1.dp).padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) { SidesSwitch(Modifier.fillMaxWidth()) { hands.side(it) } }
            if (sides) HorizontalDivider(color = l.line)
            if (barTop) {
                AddressBar(page, wide, hands) { hands.side(it) }
                HorizontalDivider(color = l.line)
            }
        }
        // The clock stays readable over whatever the page is.
        Spacer(Modifier.fillMaxWidth().height(status).background(l.bg).align(Alignment.TopCenter))
        Column(
            quiet.fillMaxWidth().align(Alignment.BottomCenter).graphicsLayer { translationY = (bottom - nav).toPx() * if (start) 0f else ui.away }.background(l.surface),
        ) {
            if (!barTop) {
                HorizontalDivider(color = l.line)
                AddressBar(page, false, hands)
            }
            Spacer(Modifier.height(nav))
        }
        // And the strip the phone's own bar lies on: the address bar goes away behind it.
        Spacer(Modifier.fillMaxWidth().height(nav).background(l.surface).align(Alignment.BottomCenter))
        Pull(ui, top)
        if (ui.finding && page != null) FindBar(page, Modifier.align(Alignment.BottomCenter)) { ui.finding = false }

        AnimatedVisibility(ui.over == Over.GRID, enter = fadeIn(tween(120)) + scaleIn(tween(180), 0.94f), exit = fadeOut(tween(120)) + scaleOut(tween(160), 0.96f)) {
            BrowserTheme(l.dark, ui.gridPrivate) { TabGrid(ui.gridPrivate, ui.locked, barTop, hands) }
        }
        AnimatedVisibility(ui.over == Over.TYPE, enter = fadeIn(tween(90)), exit = fadeOut(tween(90))) {
            val first = ui.typed ?: Address.searched(tab?.url) ?: tab?.url ?: ""
            TypePanel(first, tab?.private == true, barTop, hands::go, hands::pick) { ui.over = null }
        }
        val room = ui.over?.takeIf { it != Over.GRID && it != Over.TYPE }
        var last by remember { mutableStateOf<Over?>(null) }
        if (room != null) last = room
        AnimatedVisibility(room != null, enter = fadeIn(tween(120)) + slideInVertically(tween(200)) { it / 14 }, exit = fadeOut(tween(110)) + slideOutVertically(tween(160)) { it / 20 }) {
            BrowserTheme(l.dark) {
                val close = { ui.over = null }
                when (last) {
                    Over.HISTORY -> HistoryRoom(hands::go, { ui.over = Over.CLEAR }, close)
                    Over.SAVES -> SavesRoom(hands::save, close)
                    Over.MARKS -> MarksRoom(hands::go, hands::openVault, hands::setUpVault, { ui.sheet = Sheet.Star(it) }, close)
                    Over.SETTINGS -> SettingsRoom({ ui.over = it }, { ui.sheet = Sheet.Size }, hands::lock, hands::go, close)
                    Over.OTHERS -> OthersRoom(hands::openVault, hands::setUpVault, close)
                    Over.SITES -> SitesRoom { ui.over = Over.SETTINGS }
                    Over.CLEAR -> ClearRoom { ui.over = null }
                    else -> Unit
                }
            }
        }
        when (val sheet = ui.sheet) {
            Sheet.Menu -> MenuSheet(page, hands) { if (ui.sheet == Sheet.Menu) ui.sheet = null }
            Sheet.Shield -> if (page != null) ShieldSheet(page, { ui.over = Over.SITES }) { ui.sheet = null }
            is Sheet.Held -> HeldSheet(sheet.page, sheet.hit, hands::save) { ui.sheet = null }
            Sheet.Size -> SizeSheet { ui.sheet = null }
            is Sheet.Star -> StarSheet(sheet.id) { ui.sheet = null }
            is Sheet.Send -> SendSheet(sheet.tabs, hands::openVault, hands::setUpVault) { if (ui.sheet == sheet) ui.sheet = null }
            null -> Unit
        }
        Asks(ui.over == null && !(tab?.private == true && ui.locked))
        Said(ui, Modifier.align(Alignment.BottomCenter).padding(bottom = bottom + 8.dp))
        if (tab?.private == true && ui.locked && ui.over != Over.GRID) Locked(hands)
    }
}

/** The last picture of a page until the page itself is there. No white in between. */
@Composable
private fun Waiting(id: Long, top: androidx.compose.ui.unit.Dp) {
    Pictures.version
    val b = Browser.picture(id)
    Box(Modifier.fillMaxSize().background(look.bg).padding(top = top)) {
        if (b != null) Image(b.asImageBitmap(), null, Modifier.fillMaxSize(), alignment = Alignment.TopCenter, contentScale = ContentScale.FillWidth)
    }
}

/** The tab beside this one, while a swipe over the address bar brings it in. */
@Composable
private fun Neighbour(ui: Ui, top: androidx.compose.ui.unit.Dp) {
    val sign = if (ui.slide > 0f) -1 else if (ui.slide < 0f) 1 else return
    val next = Browser.book.beside(sign) ?: return
    val l = look
    Pictures.version
    val b = if (next.url == null) null else Browser.picture(next.id)
    Column(
        Modifier.fillMaxSize().graphicsLayer { translationX = ui.slide + sign * (size.width + 12.dp.toPx()) }.background(l.bg).padding(top = top),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (b != null) Image(b.asImageBitmap(), null, Modifier.fillMaxSize(), alignment = Alignment.TopCenter, contentScale = ContentScale.FillWidth)
        else {
            Spacer(Modifier.height(160.dp))
            SiteIcon(next.url, 48.dp)
            Spacer(Modifier.height(12.dp))
            Words(next.title.ifEmpty { if (next.url == null) "New tab" else Address.name(next.url) }, Type.head, Modifier.padding(horizontal = 32.dp), lines = 2)
        }
    }
}

@Composable
private fun Pull(ui: Ui, top: androidx.compose.ui.unit.Dp) {
    if (ui.pull <= 0f && !ui.reloading) return
    val l = look
    Box(
        Modifier.fillMaxWidth().offset {
            val at = if (ui.reloading) 1f else ui.pull.coerceAtMost(1.3f)
            IntOffset(0, (top.toPx() + at * 44.dp.toPx() - 40.dp.toPx()).roundToInt())
        }.graphicsLayer { alpha = if (ui.reloading) 1f else ui.pull.coerceIn(0f, 1f) },
        contentAlignment = Alignment.TopCenter,
    ) {
        Box(Modifier.size(40.dp).shadow(3.dp, CircleShape).background(l.surface, CircleShape), contentAlignment = Alignment.Center) {
            if (ui.reloading) CircularProgressIndicator(Modifier.size(20.dp), color = l.accent, strokeWidth = 2.5.dp)
            else Icon(Icons.Reload, null, Modifier.size(20.dp).graphicsLayer { rotationZ = ui.pull * 270 }, tint = if (ui.pull >= 1f) l.accent else l.muted)
        }
    }
}

/** One line at the bottom that goes by itself. */
@Composable
private fun Said(ui: Ui, modifier: Modifier) {
    val line = ui.line
    val manager = LocalContext.current.getSystemService(AccessibilityManager::class.java)
    var last by remember { mutableStateOf<Line?>(null) }
    if (line != null) last = line
    LaunchedEffect(line) {
        if (line == null) return@LaunchedEffect
        val ms = if (line.action != null) 5000 else 2600
        delay(manager?.getRecommendedTimeoutMillis(ms, AccessibilityManager.FLAG_CONTENT_TEXT or if (line.action != null) AccessibilityManager.FLAG_CONTENT_CONTROLS else 0)?.toLong() ?: ms.toLong())
        if (ui.line === line) ui.line = null
    }
    AnimatedVisibility(line != null, modifier.padding(horizontal = 12.dp).widthIn(max = 480.dp), enter = fadeIn(tween(120)) + slideInVertically { it / 2 }, exit = fadeOut(tween(120))) {
        val shown = last ?: return@AnimatedVisibility
        val o = lookOf(!look.dark, false)
        Surface(Modifier.fillMaxWidth(), RoundedCornerShape(14.dp), o.surface, o.text, shadowElevation = 6.dp) {
            Row(Modifier.padding(start = 16.dp).height(52.dp), verticalAlignment = Alignment.CenterVertically) {
                // Each line its own node, so that one right after another is read out too.
                key(shown) { Words(shown.text, Type.body, Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }, o.text, 1) }
                if (shown.action != null) Box(
                    Modifier.height(52.dp).clickable {
                        ui.line = null
                        shown.run?.invoke()
                    }.padding(horizontal = 16.dp),
                    contentAlignment = Alignment.Center,
                ) { Words(shown.action, Type.strong, color = if (o.dark) o.accent else o.accentText) }
                else Spacer(Modifier.size(16.dp))
            }
        }
    }
}

@Composable
private fun Locked(hands: Hands) = Column(Modifier.fillMaxSize().background(look.bg), Arrangement.Center, Alignment.CenterHorizontally) {
    Icon(Icons.Fingerprint, null, Modifier.size(44.dp), tint = look.accent)
    Spacer(Modifier.height(18.dp))
    Words("Private tabs are locked", Type.head)
    Spacer(Modifier.height(18.dp))
    Act("Unlock", kind = Kind.MAIN, onClick = hands::unlock)
    Spacer(Modifier.height(8.dp))
    Act("Other tabs") { hands.side(false); hands.grid() }
}

@Composable
private fun FindBar(page: Page, modifier: Modifier, onClose: () -> Unit) {
    val l = look
    var text by remember { mutableStateOf("") }
    var at by remember { mutableStateOf<Pair<Int, Int>?>(null) }
    val focus = remember { FocusRequester() }
    val finder = page.session?.finder
    fun find(back: Boolean = false) {
        if (text.isEmpty()) {
            finder?.clear()
            at = null
            return
        }
        finder?.setDisplayFlags(GeckoSession.FINDER_DISPLAY_HIGHLIGHT_ALL)
        finder?.find(text, if (back) GeckoSession.FINDER_FIND_BACKWARDS else GeckoSession.FINDER_FIND_FORWARD)?.accept { r -> at = r?.let { it.current to it.total } }
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
    LaunchedEffect(text) { find() }
    androidx.compose.runtime.DisposableEffect(page) { onDispose { page.session?.finder?.clear() } }
    Row(
        modifier.fillMaxWidth().background(l.surface).windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars)).height(56.dp).padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Press(Icons.Close, "Stop searching", onClick = onClose)
        Row(Modifier.weight(1f).height(44.dp).clip(RoundedCornerShape(22.dp)).background(l.raised).padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                if (text.isEmpty()) Words("Find in page", color = l.muted, lines = 1)
                BasicTextField(text, { text = it }, Modifier.fillMaxWidth().focusRequester(focus), textStyle = Type.body.copy(color = l.text), singleLine = true, cursorBrush = SolidColor(l.accent))
            }
            at?.let { (n, all) -> Words(if (all == 0) "None" else "$n of $all", Type.tiny, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, if (all == 0) l.danger else l.muted) }
        }
        Press(Icons.ChevronUp, "The one before", enabled = (at?.second ?: 0) > 1) { find(true) }
        Press(Icons.ChevronDown, "The next one", enabled = (at?.second ?: 0) > 1) { find() }
    }
}

/** A page that didn't open: what happened, in words that help. */
@Composable
private fun TroublePage(t: Trouble, page: Page, top: androidx.compose.ui.unit.Dp, bottom: androidx.compose.ui.unit.Dp, hands: Hands) {
    val name = Address.name(t.url).ifEmpty { "This page" }
    val home = Address.isHome(Address.host(t.url))
    val bad = t.category == WebRequestError.ERROR_CATEGORY_SAFEBROWSING
    var sure by remember(t) { mutableStateOf(false) }
    val (title, text) = when {
        t.code == WebRequestError.ERROR_SAFEBROWSING_PHISHING_URI -> "This site may be a fake" to "$name was reported for pretending to be another site to steal passwords or money."
        bad -> "This site is dangerous" to "$name was reported for harming phones and computers, or for tricking people into installing something."
        t.code == WebRequestError.ERROR_OFFLINE -> "You're offline" to "The page opens as soon as the phone has internet again."
        t.code == WebRequestError.ERROR_UNKNOWN_HOST -> "There is no $name" to "Check the address for typing mistakes. If it's right, the site may be gone or your connection has a problem."
        t.code == WebRequestError.ERROR_CONNECTION_REFUSED && home -> "$name doesn't answer" to "The device is there, but nothing runs at this address. Is the service started, and is the port right?"
        t.code == WebRequestError.ERROR_NET_TIMEOUT || t.code == WebRequestError.ERROR_CONNECTION_REFUSED -> "$name doesn't answer" to if (home) "Are you on your home network, and is the device on?" else "The site may be down or very busy. Try again in a while."
        t.code == WebRequestError.ERROR_LOCAL_NETWORK_ACCESS_DENIED -> "$name is on your own network" to "Android has to let Promptly reach devices near you. Allow it in the phone's settings for this app."
        t.code == WebRequestError.ERROR_CONTENT_CRASHED -> "This page stopped" to "It fell over twice. That can be the page, or too little memory on the phone."
        t.code == WebRequestError.ERROR_REDIRECT_LOOP -> "This page goes round in circles" to "$name keeps sending you on without end. Clearing its cookies often helps: tap the shield, then “Forget this site”."
        t.category == WebRequestError.ERROR_CATEGORY_SECURITY -> "No safe connection to $name" to "The site and the browser couldn't agree on a private connection."
        t.category == WebRequestError.ERROR_CATEGORY_URI -> "That address doesn't work" to t.url.take(200)
        else -> "$name didn't open" to "The connection broke off. Try again."
    }
    // As soon as the phone is online again.
    if (t.code == WebRequestError.ERROR_OFFLINE) LaunchedEffect(t) {
        while (page.trouble === t) {
            delay(2500)
            if (org.promptly.sync.browser.Line.online()) hands.again()
        }
    }
    val l = look
    Column(Modifier.fillMaxSize().background(l.bg).clickable(false) {}.padding(top = top, bottom = bottom).padding(horizontal = 28.dp), Arrangement.Center, Alignment.CenterHorizontally) {
        Icon(if (t.code == WebRequestError.ERROR_OFFLINE) Icons.Offline else Icons.Warning, null, Modifier.size(40.dp), tint = if (bad) l.danger else l.muted)
        Spacer(Modifier.height(18.dp))
        Words(title, Type.title.copy(textAlign = TextAlign.Center))
        Spacer(Modifier.height(8.dp))
        Words(text, Type.body.copy(textAlign = TextAlign.Center), Modifier.widthIn(max = 420.dp), l.muted)
        Spacer(Modifier.height(24.dp))
        if (bad) {
            Act("Go back", Modifier.widthIn(min = 220.dp), Kind.MAIN) { if (!page.back()) Browser.close(page.id) }
            Spacer(Modifier.height(8.dp))
            if (!sure) Act("More") { sure = true } else Act("Open it anyway (not safe)", kind = Kind.RISK) { page.load(t.url, GeckoSession.LOAD_FLAGS_BYPASS_CLASSIFIER) }
        } else Act("Try again", Modifier.widthIn(min = 220.dp), Kind.MAIN, onClick = hands::again)
    }
}
