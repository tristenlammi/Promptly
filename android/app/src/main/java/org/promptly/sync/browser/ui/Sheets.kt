package org.promptly.sync.browser.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.mozilla.geckoview.GeckoSession.ContentDelegate.ContextElement
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Clips
import org.promptly.sync.browser.Engine
import org.promptly.sync.browser.Hit
import org.promptly.sync.browser.Marks
import org.promptly.sync.browser.Page
import org.promptly.sync.browser.Post
import org.promptly.sync.browser.Shield
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Ask

/** What the menu asks the screen for. */
interface MenuHands {
    fun over(o: Over)
    fun find()
    fun print()
    fun pdf()
    fun home()
    fun star()
    fun send(tabs: List<Post.Page>)
    fun small()
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BottomSheet(onClose: () -> Unit, content: @Composable (close: () -> Unit) -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val close: () -> Unit = { scope.launch { state.hide() }.invokeOnCompletion { onClose() } }
    val l = look
    val round = RoundedCornerShape(28.dp)
    // It lies where the bar is, with the same edges and corners.
    ModalBottomSheet(onClose, sheetState = state, containerColor = Color.Transparent, contentColor = l.text, dragHandle = null) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(12.dp).clip(round).background(l.surface).border(1.dp, l.line, round), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.padding(top = 10.dp, bottom = 6.dp).size(36.dp, 4.dp).clip(RoundedCornerShape(2.dp)).background(l.line))
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 8.dp)) { content(close) }
        }
    }
}

@Composable
private fun Big(icon: ImageVector, name: String, modifier: Modifier, enabled: Boolean = true, on: Boolean = false, onClick: () -> Unit) {
    val l = look
    Column(
        modifier.clip(RoundedCornerShape(14.dp)).clickable(enabled, role = Role.Button, onClick = onClick).padding(vertical = 12.dp), horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val c = if (!enabled) l.muted.copy(alpha = 0.4f) else if (on) l.accentText else l.text
        Icon(icon, null, Modifier.size(22.dp), tint = c)
        Spacer(Modifier.height(6.dp))
        Words(name, Type.tiny, color = c, lines = 1)
    }
}

@Composable
fun MenuSheet(page: Page?, hands: MenuHands, onClose: () -> Unit) = BottomSheet(onClose) { close ->
    val tab = Browser.book.tab
    val url = tab?.url
    val web = page?.web == true
    val context = LocalContext.current
    fun then(run: () -> Unit) {
        close()
        run()
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
        Big(Icons.ArrowLeft, "Back", Modifier.weight(1f), page?.canBack == true) { then { page?.back() } }
        Big(Icons.ArrowRight, "Forward", Modifier.weight(1f), page?.canForward == true) { then { page?.forward() } }
        val star = Marks.of(url) != null
        Big(Icons.Star, if (star) "Edit bookmark" else "Bookmark", Modifier.weight(1f), web, star) { then(hands::star) }
        Big(Icons.Share, "Share", Modifier.weight(1f), web) { then { Clips.share(context, url!!, tab.title) } }
    }
    HorizontalDivider(Modifier.padding(vertical = 6.dp), color = look.line)
    Line("New private tab", icon = Icons.EyeOff) { then { Browser.open(null, private = true) } }
    if (web) {
        Line("Find in page", icon = Icons.Find) { then(hands::find) }
        Flip("Desktop site", tab?.desktop == true, icon = Icons.Monitor) { page!!.desktop(it) }
        Line("Text size", icon = Icons.TextSize, end = { Words("${(Browser.settings.textSize * 100).toInt()}%", Type.small, color = look.muted) }) { hands.small() }
        if (!tab!!.private && Post.state != Post.State.ABSENT) Line("Send to another device", icon = Icons.Smartphone) { then { hands.send(sendable(listOf(tab))) } }
        Line("Add to home screen", icon = Icons.AddHome) { then(hands::home) }
        Line("Print", icon = Icons.Printer) { then(hands::print) }
        Line("Save as PDF", icon = Icons.Pdf) { then(hands::pdf) }
    }
    HorizontalDivider(Modifier.padding(vertical = 6.dp), color = look.line)
    Line("Bookmarks", icon = Icons.Star) { then { hands.over(Over.MARKS) } }
    Line("History", icon = Icons.History) { then { hands.over(Over.HISTORY) } }
    if (Post.state != Post.State.ABSENT || Post.waiting.isNotEmpty()) Line("From your other devices", icon = Icons.Monitor, end = {
        if (Post.waiting.isNotEmpty()) Words(Post.waiting.size.toString(), Type.small, color = look.accentText)
    }) { then { hands.over(Over.OTHERS) } }
    Line("Downloads", icon = Icons.Download) { then { hands.over(Over.SAVES) } }
    Line("Settings", icon = Icons.Settings) { then { hands.over(Over.SETTINGS) } }
}

/** What is blocked on this page, and the switch that stops it for this site. */
@Composable
fun ShieldSheet(page: Page, onSites: () -> Unit, onClose: () -> Unit) = BottomSheet(onClose) { close ->
    val l = look
    val url = page.url ?: return@BottomSheet
    val site = Address.site(url) ?: return@BottomSheet
    val name = Address.name(url)
    val home = Address.isHome(Address.host(url))
    val on = Shield.guards(url)
    var hosts by remember { mutableStateOf<List<Pair<String, Int>>>(emptyList()) }
    // Read again while it is open: pages go on asking.
    LaunchedEffect(url, on) {
        while (on) {
            Shield.blocked(url) { _, list -> hosts = page.stopped(list) }
            delay(1500)
        }
        hosts = emptyList()
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Spacer(Modifier.height(8.dp))
        Row(
            Modifier.clip(RoundedCornerShape(36.dp)).background(if (on) l.accent else l.raised).clickable(enabled = !home && Browser.settings.block, role = Role.Switch) { Shield.allow(site, on) }
                .semantics { contentDescription = "Block ads and trackers on $name"; stateDescription = if (on) "On" else "Off" }.padding(horizontal = 28.dp, vertical = 18.dp),
        ) { Icon(if (on) Icons.ShieldCheck else Icons.ShieldOff, null, Modifier.size(36.dp), tint = if (on) l.onAccent else l.muted) }
        Spacer(Modifier.height(14.dp))
        val n = if (hosts.isEmpty()) page.stopped else hosts.sumOf { it.second }
        Words(
            when {
                home -> "Nothing is blocked at home"
                !Browser.settings.block -> "Blocking is off"
                !on -> "Off on $name"
                n == 0 -> "Nothing to block on $name"
                n == 1 -> "1 ad or tracker blocked"
                else -> "$n ads and trackers blocked"
            }, Type.head.copy(textAlign = TextAlign.Center),
        )
        Spacer(Modifier.height(4.dp))
        Words(
            when {
                home -> "$name is on your own network, so it is left alone."
                !Browser.settings.block -> "Turn it on in Settings."
                on -> "Something missing on the page? Tap the shield to turn it off here."
                else -> "Tap the shield to block again."
            }, Type.small.copy(textAlign = TextAlign.Center), color = l.muted,
        )
        if (on && Shield.state != Shield.State.ON) {
            Spacer(Modifier.height(12.dp))
            Words(
                when (Shield.state) {
                    Shield.State.GETTING -> "Fetching the ad blocker. Trackers are blocked already."
                    Shield.State.WAITING -> "The ad blocker couldn't be fetched. Trackers are blocked already."
                    else -> "The ad blocker is starting."
                }, Type.small.copy(textAlign = TextAlign.Center), color = l.warn,
            )
            if (Shield.state == Shield.State.WAITING) Act("Try again", Modifier.padding(top = 8.dp)) { Shield.retry() }
        }
        Spacer(Modifier.height(12.dp))
    }
    for ((h, c) in hosts.take(8)) Line(h, icon = Icons.Shield, end = { Words("$c", Type.small, color = l.muted) })
    HorizontalDivider(Modifier.padding(vertical = 6.dp), color = l.line)
    val info = page.secure
    val safe = Address.secure(url)
    Line(
        if (safe) "Private connection" else if (home) "Your own network" else "Not a private connection", icon = if (safe) Icons.Lock else Icons.LockOpen, tint = if (safe || home) l.text else l.warn,
        text = when {
            info?.isException == true -> "You chose to trust this site's certificate."
            safe -> info?.certificate?.let { cert -> organisation(cert)?.let { "Checked by $it" } }
            home -> "It isn't encrypted, as is usual at home."
            else -> "Others on the network can read and change this page."
        },
    )
    val own = Browser.answers[site].orEmpty()
    for (a in Ask.entries) {
        if (a in own || a in page.wanted) Flip(a.title, own[a] == true, icon = iconOf(a)) { Browser.answer(site, a, it) }
    }
    Line("What sites may ask for", icon = Icons.Settings) { close(); onSites() }
    Line("Forget this site", icon = Icons.Trash, text = "Signs you out and deletes what it keeps here", tint = l.danger) {
        close()
        Address.host(url)?.let { h ->
            Engine.ifRunning()?.storageController?.clearDataFromHost(h, org.mozilla.geckoview.StorageController.ClearFlags.ALL)
            Browser.answers[site]?.keys?.forEach { Browser.answer(site, it, null) }
            page.reload()
        }
    }
}

private fun organisation(cert: java.security.cert.X509Certificate): String? = Regex("O=(\"[^\"]*\"|[^,]*)").find(cert.issuerX500Principal.name)?.groupValues?.get(1)?.trim('"')?.replace("\\", "")

/** A link or a picture that was held. */
@Composable
fun HeldSheet(page: Page, hit: Hit, onSave: (String) -> Unit, onClose: () -> Unit) = BottomSheet(onClose) { close ->
    val context = LocalContext.current
    val private = page.tab?.private == true
    val link = hit.link
    Column(Modifier.padding(horizontal = 20.dp, vertical = 6.dp)) {
        hit.text?.trim()?.takeIf { it.isNotEmpty() }?.let { Words(it, Type.head, lines = 2) }
        Words((link ?: hit.source).orEmpty().take(300), Type.small, color = look.muted, lines = 3)
    }
    if (link != null) {
        val web = Address.ordinary(link)
        if (web) {
            Line("Open in a new tab", icon = Icons.Plus) { close(); Browser.open(link, private, opener = page.id, behind = true); Browser.screen?.say("Opened in a new tab", "Go to it") { Browser.book.tabs.lastOrNull { it.opener == page.id }?.let { Browser.select(it.id) } } }
            if (!private) Line("Open in a private tab", icon = Icons.EyeOff) { close(); Browser.open(link, true) }
        }
        val plain = link.removePrefix("mailto:").removePrefix("tel:")
        Line(if (plain != link) "Copy ${if (link.startsWith("tel")) "the number" else "the address"}" else "Copy link", icon = Icons.Copy) { close(); Clips.copy(context, plain) }
        if (!hit.text.isNullOrBlank()) Line("Copy its text", icon = Icons.Copy) { close(); Clips.copy(context, hit.text.trim()) }
        if (web) Line("Share link", icon = Icons.Share) { close(); Clips.share(context, link, hit.text) }
        if (web) Line("Save link", icon = Icons.Download) { close(); onSave(link) }
    }
    val source = hit.source
    if (source != null && hit.kind != ContextElement.TYPE_NONE) {
        if (link != null) HorizontalDivider(Modifier.padding(vertical = 6.dp), color = look.line)
        val what = when (hit.kind) {
            ContextElement.TYPE_IMAGE -> "picture"
            ContextElement.TYPE_VIDEO -> "video"
            else -> "sound"
        }
        Line("Save $what", icon = Icons.Download) { close(); onSave(source) }
        if (Address.ordinary(source)) {
            Line("Open $what in a new tab", icon = Icons.Picture) { close(); Browser.open(source, private, opener = page.id) }
            Line("Share $what", icon = Icons.Share) { close(); Clips.share(context, source, null) }
        }
    }
}

@Composable
fun SizeSheet(onClose: () -> Unit) = BottomSheet(onClose) { _ ->
    val l = look
    var v by remember { mutableStateOf(Browser.settings.textSize) }
    fun set(to: Float) {
        v = (to * 20).toInt() / 20f
        Browser.settings.textSize = v
        Engine.ifRunning()?.settings?.fontSizeFactor = v
    }
    Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Words("Text size on all pages", Type.head, Modifier.weight(1f))
            Words("${Math.round(v * 100)}%", Type.strong, color = l.accentText)
        }
        Slider(
            v, { v = it }, Modifier.semantics { contentDescription = "Text size" }, valueRange = 0.5f..2f, steps = 29, onValueChangeFinished = { set(v + 0.001f) },
            colors = SliderDefaults.colors(thumbColor = l.accent, activeTrackColor = l.accent, inactiveTrackColor = l.raised, activeTickColor = l.accent, inactiveTickColor = l.raised),
        )
        Row(Modifier.fillMaxWidth(), Arrangement.End) { Act("Back to 100%", enabled = v != 1f) { set(1.001f) } }
        Spacer(Modifier.width(1.dp))
    }
}
