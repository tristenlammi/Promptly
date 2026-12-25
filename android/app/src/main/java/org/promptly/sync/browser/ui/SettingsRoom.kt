package org.promptly.sync.browser.ui

import android.app.role.RoleManager
import android.content.Intent
import android.provider.Settings as Phone
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import org.mozilla.geckoview.BuildConfig as EngineBuild
import org.mozilla.geckoview.ContentBlocking
import org.mozilla.geckoview.StorageController.ClearFlags
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Engine
import org.promptly.sync.browser.Settings
import org.promptly.sync.browser.Shield
import org.promptly.sync.browser.SiteIcons
import org.promptly.sync.browser.States
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Ask
import org.promptly.sync.browser.core.SearchEngine

@Composable
private fun <T> Choose(title: String, icon: androidx.compose.ui.graphics.vector.ImageVector, now: T, all: List<Pair<T, String>>, onPick: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Line(title, icon = icon, text = all.firstOrNull { it.first == now }?.second) { open = true }
        DropdownMenu(open, { open = false }, containerColor = look.surface) { for ((v, name) in all) Item(name, if (v == now) Icons.Check else null) { open = false; onPick(v) } }
    }
}

@Composable
fun SettingsRoom(onOver: (Over) -> Unit, onSize: () -> Unit, onLock: (Boolean) -> Unit, onOpen: (String) -> Unit, onBack: () -> Unit) = Room("Browser settings", onBack) {
    val s = Browser.settings
    val context = LocalContext.current
    val roles = remember { context.getSystemService(RoleManager::class.java) }
    var ours by remember { mutableStateOf(roles.isRoleHeld(RoleManager.ROLE_BROWSER)) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { ours = roles.isRoleHeld(RoleManager.ROLE_BROWSER) }
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
        if (roles.isRoleAvailable(RoleManager.ROLE_BROWSER)) Line(
            if (ours) "This is your default browser" else "Make this your default browser", icon = if (ours) Icons.Check else Icons.Home,
            text = if (ours) null else "Links in other apps then open here",
        ) { ask.launch(if (ours) Intent(Phone.ACTION_MANAGE_DEFAULT_APPS_SETTINGS) else roles.createRequestRoleIntent(RoleManager.ROLE_BROWSER)) }

        Part("Ads and privacy")
        Flip("Block ads and trackers", s.block, icon = Icons.Shield, text = shieldText()) { Shield.turn(it) }
        if (Shield.state == Shield.State.ON) Shield.panel?.let { p -> Line("Block lists", icon = Icons.File, text = "uBlock Origin's own settings") { onOpen(p) } }
        Flip("Warn about dangerous sites", s.safe, icon = Icons.Warning, text = "Checked on this phone. Only if an address may be on Google's list does Google get a scrambled piece of it.") {
            s.safe = it
            Engine.ifRunning()?.settings?.contentBlocking?.setSafeBrowsing(if (it) ContentBlocking.SafeBrowsing.DEFAULT else ContentBlocking.SafeBrowsing.NONE)
        }
        Line("What sites may ask for", icon = Icons.Location) { onOver(Over.SITES) }
        Flip("Lock private tabs", s.privateLock, icon = Icons.Fingerprint, text = "Asks for your fingerprint when you come back to them", onChange = onLock)
        Flip("Keep history", s.history, icon = Icons.History, text = "On this phone only") { s.history = it }
        Line("Clear browsing data", icon = Icons.Trash) { onOver(Over.CLEAR) }

        Part("Search")
        Choose("Search with", Icons.Search, s.engine, SearchEngine.entries.map { it to it.title }) { s.engine = it }
        Flip("Search ideas while typing", s.ideas, icon = Icons.Tidy, text = "Sends what you type to ${s.engine.title}, letter by letter. Not in private tabs.") { s.ideas = it }

        Part("Look")
        Choose("Address bar", if (s.barAtTop) Icons.BarTop else Icons.BarBottom, s.barAtTop, listOf(false to "At the bottom", true to "At the top")) { s.barAtTop = it }
        Choose("Tabs and menu", Icons.Grid, s.buttonsLeft, listOf(false to "On the right", true to "On the left")) { s.buttonsLeft = it }
        Flip("Switch to Promptly", s.sides, icon = Icons.Home, text = "Promptly and Browser on top of the page") { s.sides = it }
        Flip("Hide the bars while scrolling", s.barHides, icon = Icons.Smartphone) { s.barHides = it }
        Choose("Light or dark", if (look.dark) Icons.Moon else Icons.Sun, s.look, listOf(Settings.Look.PHONE to "Like the phone", Settings.Look.LIGHT to "Light", Settings.Look.DARK to "Dark")) {
            s.look = it
            Engine.ifRunning()?.settings?.preferredColorScheme = s.scheme
        }
        Line("Text size", icon = Icons.TextSize, text = "${Math.round(s.textSize * 100)}%", onClick = onSize)
        Flip("Zoom on every page", s.zoomAnywhere, icon = Icons.Search, text = "Also on pages that don't want it") {
            s.zoomAnywhere = it
            Engine.ifRunning()?.settings?.forceUserScalableEnabled = it
        }

        Part("About")
        Words(
            "The engine is Mozilla's GeckoView ${EngineBuild.MOZILLA_VERSION}. The ad blocker is uBlock Origin${Shield.version?.let { " $it" } ?: ""}, by Raymond Hill. Both fetch their lists and security updates by themselves. Nobody is told what you open: not Promptly, not Mozilla.",
            Type.small, Modifier.padding(horizontal = 20.dp), look.muted,
        )
        Spacer(Modifier.height(8.dp))
        Line("Licences", icon = Icons.File) { onOpen("about:license") }
        Spacer(Modifier.height(32.dp))
    }
}

@Composable
private fun shieldText(): String = when (Shield.state) {
    Shield.State.ON -> "Not on your own network, or where you turned it off"
    Shield.State.GETTING -> "Fetching the ad blocker…"
    Shield.State.WAITING -> "The ad blocker couldn't be fetched yet. It tries again by itself."
    Shield.State.OFF -> if (Browser.settings.block) "Starts with the first page" else "Off"
}

/** For all sites, and what single ones were told. */
@Composable
fun SitesRoom(onBack: () -> Unit) = Room("What sites may ask for", onBack) {
    val s = Browser.settings
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
        Words("Off means no site may even ask.", Type.small, Modifier.padding(horizontal = 20.dp, vertical = 4.dp), look.muted)
        for (a in Ask.entries) Flip(a.title, a !in s.never, icon = iconOf(a), text = if (a in s.never) "Never" else "Sites may ask") { s.never = if (it) s.never - a else s.never + a }
        val own = Browser.answers.toSortedMap()
        val open = Shield.open.sorted()
        if (open.isNotEmpty()) Part("Sites where nothing is blocked")
        for (site in open) Line(Address.name(site), lead = { SiteIcon(site, 22.dp) }, end = { Press(Icons.Close, "Block here again", tint = look.muted, size = 18.dp) { Shield.allow(site, false) } })
        for ((site, answers) in own) {
            Part(site.removePrefix("https://"))
            for ((a, yes) in answers) Flip(a.title, yes, icon = iconOf(a), text = if (yes) "Allowed" else "Not allowed") { Browser.answer(site, a, it) }
            Line("Ask again", icon = Icons.Reload) { answers.keys.forEach { Browser.answer(site, it, null) } }
        }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
fun ClearRoom(onBack: () -> Unit) = Room("Clear browsing data", onBack) {
    var since by remember { mutableStateOf(0) }
    var history by remember { mutableStateOf(true) }
    var cookies by remember { mutableStateOf(false) }
    var caches by remember { mutableStateOf(true) }
    var answers by remember { mutableStateOf(false) }
    var tabs by remember { mutableStateOf(false) }
    val spans = listOf("The last hour" to 3600_000L, "Today" to 24 * 3600_000L, "The last week" to 7 * 24 * 3600_000L, "Everything" to Long.MAX_VALUE)
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
        Choose("History from", Icons.History, since, spans.mapIndexed { i, s -> i to s.first }) { since = it }
        Part("Clear")
        Flip("History", history) { history = it }
        Flip("Cookies and site data", cookies, text = "Signs you out of sites. All of it, not only the time above.") { cookies = it }
        Flip("Pictures and files kept for speed", caches) { caches = it }
        Flip("What you let sites do", answers) { answers = it }
        Flip("Open tabs", tabs) { tabs = it }
        Act("Clear", Modifier.fillMaxWidth().padding(20.dp), Kind.RISK, history || cookies || caches || answers || tabs) {
            if (history) {
                val from = spans[since].second.let { if (it == Long.MAX_VALUE) 0 else Browser.now() - it }
                Browser.io { Browser.store.forgetSince(from) }
                if (from == 0L) {
                    SiteIcons.clear()
                    Browser.everyPage { it.forgetWhere() }
                    Browser.io { States.sweep(emptySet()) }
                }
                Browser.change { b -> b.copy(closed = emptyList()) }
            }
            var flags = 0L
            if (cookies) flags = flags or ClearFlags.COOKIES or ClearFlags.DOM_STORAGES or ClearFlags.AUTH_SESSIONS
            if (caches) flags = flags or ClearFlags.ALL_CACHES
            if (answers) {
                flags = flags or ClearFlags.PERMISSIONS
                Browser.forgetAnswers()
            }
            // The engine holds the cookies, so it has to be there to forget them.
            if (flags != 0L) Engine.start(Browser.app).storageController.clearData(flags)
            if (tabs) Browser.closeAll(false)
            Browser.screen?.say("Cleared")
            onBack()
        }
        Icon(Icons.Info, null, Modifier.padding(start = 20.dp).size(16.dp), tint = look.muted)
        Words("Your bookmarks and passwords are in Promptly Passwords. This doesn't touch them.", Type.small, Modifier.padding(horizontal = 20.dp, vertical = 6.dp), look.muted)
    }
}
