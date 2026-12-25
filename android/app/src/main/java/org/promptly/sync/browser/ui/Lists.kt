package org.promptly.sync.browser.ui

import android.text.format.DateUtils
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Clips
import org.promptly.sync.browser.Saved
import org.promptly.sync.browser.Saves
import org.promptly.sync.browser.Visit
import org.promptly.sync.browser.core.Address

/** A whole screen of its own over the page, with a title and a way back. */
@Composable
fun Room(title: String, onBack: () -> Unit, end: @Composable () -> Unit = {}, content: @Composable ColumnScope.() -> Unit) {
    Box(Modifier.fillMaxSize().background(look.bg), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Press(Icons.ArrowLeft, "Back", onClick = onBack)
                Words(title, Type.title, Modifier.weight(1f).padding(start = 8.dp), lines = 1)
                end()
            }
            content()
        }
    }
}

@Composable
fun Empty(icon: ImageVector, title: String, text: String, more: @Composable () -> Unit = {}) = Column(Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 64.dp), horizontalAlignment = Alignment.CenterHorizontally) {
    Icon(icon, null, Modifier.size(34.dp), tint = look.muted)
    Spacer(Modifier.height(14.dp))
    Words(title, Type.head.copy(textAlign = TextAlign.Center))
    Spacer(Modifier.height(4.dp))
    Words(text, Type.small.copy(textAlign = TextAlign.Center), color = look.muted)
    more()
}

private fun day(at: Long): String = when {
    DateUtils.isToday(at) -> "Today"
    DateUtils.isToday(at + DateUtils.DAY_IN_MILLIS) -> "Yesterday"
    else -> DateUtils.formatDateTime(Browser.app, at, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_WEEKDAY)
}

@Composable
fun HistoryRoom(onOpen: (String) -> Unit, onClear: () -> Unit, onBack: () -> Unit) {
    var words by remember { mutableStateOf("") }
    var list by remember { mutableStateOf<List<Visit>?>(null) }
    var again by remember { mutableStateOf(0) }
    LaunchedEffect(words, again) { Browser.io { Browser.store.history(words).let { Browser.ui { list = it } } } }
    val context = LocalContext.current
    Room("History", onBack, { Press(Icons.Trash, "Clear", onClick = onClear) }) {
        Field(words, "Search your history", Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) { words = it }
        val all = list ?: return@Room
        if (all.isEmpty()) return@Room Empty(Icons.History, if (words.isEmpty()) "Nothing here yet" else "Nothing found", if (Browser.settings.history) "Pages you open are listed here, on this phone only. Private tabs never are." else "History is turned off in Settings.")
        val days = all.groupBy { day(it.at) }
        LazyColumn(Modifier.weight(1f)) {
            for ((d, visits) in days) {
                item(key = d) { Part(d) }
                items(visits, key = { it.url }) { v ->
                    Line(
                        v.title.ifEmpty { Address.name(v.url) }, Modifier.animateItem(), text = DateUtils.formatDateTime(context, v.at, DateUtils.FORMAT_SHOW_TIME) + " · " + Address.name(v.url), lead = { SiteIcon(v.url, 24.dp) },
                        end = {
                            More { close ->
                                Item("Open in a new tab", Icons.Plus) { close(); Browser.open(v.url, false, behind = true); Browser.screen?.say("Opened in a new tab") }
                                Item("Copy link", Icons.Copy) { close(); Clips.copy(context, v.url) }
                                Item("Forget this page", Icons.Trash) { close(); Browser.io { Browser.store.forget(v.url); Browser.ui { again++ } } }
                            }
                        },
                    ) { onOpen(v.url) }
                }
            }
        }
    }
}

@Composable
fun More(items: @Composable (close: () -> Unit) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Press(Icons.More, "More", tint = look.muted, size = 18.dp) { open = true }
        DropdownMenu(open, { open = false }, containerColor = look.surface) { items { open = false } }
    }
}

@Composable
fun SavesRoom(onAgain: (String) -> Unit, onBack: () -> Unit) {
    var list by remember { mutableStateOf<List<Saved>?>(null) }
    val version = Saves.version
    val running = Saves.running.size
    LaunchedEffect(version, running) { Browser.io { Browser.store.downloads().let { Browser.ui { list = it } } } }
    val context = LocalContext.current
    Room("Downloads", onBack, { if (!list.isNullOrEmpty()) Press(Icons.Tidy, "Empty this list") { Browser.io { Browser.store.dropDownloads(); Browser.ui { list = emptyList() } } } }) {
        val all = list ?: return@Room
        if (all.isEmpty() && running == 0) return@Room Empty(Icons.Download, "No downloads", "What you download goes to the Downloads folder of this phone.")
        LazyColumn(Modifier.weight(1f)) {
            items(Saves.running.values.sortedByDescending { it.at }, key = { it.id }) { d ->
                Line(
                    d.name, text = Saves.sizes(d), icon = iconOf(d),
                    end = { Press(Icons.Close, "Stop", tint = look.muted, size = 18.dp) { Saves.stop(d.id) } },
                )
                if (d.size > 0) LinearProgressIndicator({ d.got.toFloat() / d.size }, Modifier.fillMaxWidth().padding(horizontal = 20.dp), color = look.accent, trackColor = look.raised)
                else LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 20.dp), color = look.accent, trackColor = look.raised)
            }
            items(all.filter { it.state != Saved.State.RUNNING }, key = { it.id }) { d ->
                val done = d.state == Saved.State.DONE
                val at = DateUtils.getRelativeTimeSpanString(d.at, Browser.now(), DateUtils.MINUTE_IN_MILLIS).toString()
                Line(
                    d.name, Modifier.animateItem(), icon = iconOf(d), tint = if (done) look.text else look.muted,
                    text = listOf(if (done) Saves.sizes(d) else if (d.state == Saved.State.STOPPED) "Stopped" else "Didn't finish", Address.name(d.from), at).filter { it.isNotEmpty() }.joinToString(" · "),
                    end = {
                        More { close ->
                            if (!done && d.from.isNotEmpty()) Item("Try again", Icons.Reload) { close(); onAgain(d.from) }
                            if (d.from.isNotEmpty()) Item("Copy link", Icons.Copy) { close(); Clips.copy(context, d.from) }
                            Item(if (done) "Delete the file" else "Take off the list", Icons.Trash, look.danger) { close(); Saves.delete(d) }
                        }
                    },
                ) { if (done) { if (!Saves.open(context, d)) Browser.screen?.say("No app on this phone opens it") } else if (d.from.isNotEmpty()) onAgain(d.from) }
            }
        }
    }
}

private fun iconOf(d: Saved): ImageVector = when (d.mime?.substringBefore('/')) {
    "image" -> Icons.Picture
    "video" -> Icons.Video
    "audio" -> Icons.Sound
    else -> Icons.File
}
