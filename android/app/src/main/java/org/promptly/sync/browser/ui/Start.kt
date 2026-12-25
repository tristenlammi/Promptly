package org.promptly.sync.browser.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Shield
import org.promptly.sync.browser.Visit
import org.promptly.sync.browser.core.Address

/** A new tab. */
@Composable
fun StartPage(private: Boolean, top: Dp, bottom: Dp, onOpen: (String) -> Unit, onType: () -> Unit, onOver: (Over) -> Unit) {
    val l = look
    var often by remember { mutableStateOf<List<Visit>?>(null) }
    LaunchedEffect(Unit) { Browser.io { Browser.store.often(8).let { Browser.ui { often = it } } } }
    Box(Modifier.fillMaxSize().background(l.bg), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 560.dp).fillMaxSize().verticalScroll(rememberScrollState()).padding(top = top, bottom = bottom).padding(horizontal = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Spacer(Modifier.height(56.dp))
            if (private) {
                Icon(Icons.EyeOff, null, Modifier.size(36.dp), tint = l.accent)
                Spacer(Modifier.height(16.dp))
                Words("Private tab", Type.title)
                Spacer(Modifier.height(8.dp))
                Words(
                    "When you close your private tabs, this phone forgets what you opened, typed and searched in them. The sites themselves, and whoever runs the network, can still see you.",
                    Type.body.copy(textAlign = TextAlign.Center), color = l.muted,
                )
                return@Column
            }
            Row(
                Modifier.fillMaxWidth().height(54.dp).clip(RoundedCornerShape(27.dp)).background(l.surface).clickable(onClick = onType).padding(horizontal = 18.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Search, null, Modifier.size(20.dp), tint = l.muted)
                Spacer(Modifier.size(12.dp))
                Words("Search ${Browser.settings.engine.title} or type an address", color = l.muted, lines = 1)
            }
            Spacer(Modifier.height(28.dp))
            val sites = often.orEmpty()
            if (sites.isNotEmpty()) for (row in sites.chunked(4)) {
                Row(Modifier.fillMaxWidth()) {
                    for (v in row) Site(v, Modifier.weight(1f)) { onOpen(v.url) }
                    repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
                }
                Spacer(Modifier.height(8.dp))
            }
            Spacer(Modifier.height(12.dp))
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
                Way("Bookmarks", Icons.Star, Modifier.weight(1f)) { onOver(Over.MARKS) }
                Way("History", Icons.History, Modifier.weight(1f)) { onOver(Over.HISTORY) }
                Way("Downloads", Icons.Download, Modifier.weight(1f)) { onOver(Over.SAVES) }
            }
            if (Browser.settings.block && Shield.state == Shield.State.WAITING) {
                Spacer(Modifier.height(20.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Offline, null, Modifier.size(16.dp), tint = l.warn)
                    Spacer(Modifier.size(8.dp))
                    Words("The ad blocker couldn't be fetched yet. It tries again by itself.", Type.small, color = l.muted)
                }
            }
        }
    }
}

@Composable
private fun Site(v: Visit, modifier: Modifier, onClick: () -> Unit) {
    Column(modifier.clip(RoundedCornerShape(14.dp)).clickable(onClick = onClick).padding(vertical = 10.dp, horizontal = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(52.dp).clip(RoundedCornerShape(16.dp)).background(look.surface), contentAlignment = Alignment.Center) { SiteIcon(v.url, 28.dp) }
        Spacer(Modifier.height(6.dp))
        Words(Address.name(v.url), Type.tiny, lines = 1)
    }
}

@Composable
private fun Way(name: String, icon: androidx.compose.ui.graphics.vector.ImageVector, modifier: Modifier, onClick: () -> Unit) {
    Column(modifier.clip(RoundedCornerShape(14.dp)).background(look.surface).clickable(onClick = onClick).padding(vertical = 14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(icon, null, Modifier.size(20.dp), tint = look.muted)
        Spacer(Modifier.height(6.dp))
        Words(name, Type.tiny, lines = 1)
    }
}
