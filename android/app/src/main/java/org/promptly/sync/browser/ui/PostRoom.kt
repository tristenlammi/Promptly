package org.promptly.sync.browser.ui

import android.text.format.DateUtils
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Clips
import org.promptly.sync.browser.Post
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Tab

private fun ago(at: Long): String = DateUtils.getRelativeTimeSpanString(at, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString()

/** What of these can go to another device. Private tabs stay where they are. */
fun sendable(tabs: List<Tab>): List<Post.Page> = tabs.filter { !it.private && Address.ordinary(it.url) }.take(50).map { Post.Page(it.url!!, it.title) }

/** What was sent to this phone, and what is open on the person's computers. */
@Composable
fun OthersRoom(onUnlock: () -> Unit, onSetUp: () -> Unit, onBack: () -> Unit) {
    var others by remember { mutableStateOf<List<Post.Other>?>(null) }
    var asked by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(again, Post.state) {
        if (Post.state != Post.State.READY) return@LaunchedEffect
        Post.others {
            others = it
            asked = true
        }
    }
    val context = LocalContext.current
    Room("From your other devices", onBack, { Press(Icons.Reload, "Look again") { asked = false; again++ } }) {
        LazyColumn(Modifier.weight(1f)) {
            for (w in Post.waiting) {
                item(key = "h" + w.id) { Head(if (w.pages.size == 1) "Sent from ${w.from}" else "${w.pages.size} tabs sent from ${w.from}", ago(w.at)) }
                itemsIndexed(w.pages.take(4), key = { i, _ -> w.id + i }) { _, t -> Row(t, null) { Post.take(w.id) {} } }
                item(key = "f" + w.id) {
                    Row(Modifier.padding(start = 12.dp, bottom = 8.dp)) { Act(if (w.pages.size == 1) "Open" else "Open all ${w.pages.size}", kind = Kind.MAIN) { Post.take(w.id) {} } }
                }
            }
            when {
                Post.state == Post.State.VAULT -> item(key = "vault") {
                    Empty(Icons.Lock, "Open your vault once", "Tabs travel between your devices locked with a key from your vault. This phone needs to open it once to have that key.") {
                        Spacer(Modifier.height(18.dp))
                        Act("Open my vault", kind = Kind.MAIN, onClick = if (org.promptly.sync.browser.Marks.state == org.promptly.sync.browser.Marks.State.NONE) onSetUp else onUnlock)
                    }
                }
                Post.state == Post.State.ABSENT -> item(key = "old") { Empty(Icons.Monitor, "Not on this server yet", "Your Promptly server is older than this app. Once it is updated, tabs can go between your devices.") }
                !asked -> item(key = "wait") { Box(Modifier.fillMaxWidth().padding(48.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(24.dp), color = look.accent, strokeWidth = 2.5.dp) } }
                others == null -> item(key = "off") { Empty(Icons.Offline, "Promptly can't be reached", "What is open on your computers is shown as soon as there is a connection.") }
                others!!.isEmpty() -> item(key = "none") {
                    Empty(Icons.Monitor, "Nothing from your computers", "In Promptly for Windows, open Settings, then Your devices, and turn on keeping your tabs in step. What is open there is then listed here.")
                }
                else -> for (o in others!!) {
                    item(key = "d" + o.id) { Head(o.name, ago(o.at)) }
                    itemsIndexed(o.pages, key = { i, _ -> o.id + i }) { i, t ->
                        Row(t, t.group?.takeIf { i == 0 || o.pages[i - 1].group != it }) {
                            Browser.open(t.url, private = false)
                            Browser.screen?.closeRooms()
                        }
                    }
                    if (o.left > 0) item(key = "l" + o.id) { Words("and ${o.left} more there", Type.small, Modifier.padding(horizontal = 20.dp, vertical = 10.dp), look.muted) }
                }
            }
        }
    }
}

@Composable
private fun Head(name: String, at: String) = Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 6.dp).semantics(mergeDescendants = true) { heading() }, verticalAlignment = Alignment.CenterVertically) {
    Words(name, Type.head, Modifier.weight(1f), lines = 1)
    Words(at, Type.small, color = look.muted)
}

@Composable
private fun Row(t: Post.Page, group: String?, onOpen: () -> Unit) {
    val context = LocalContext.current
    if (group != null) Row(Modifier.padding(start = 20.dp, top = 10.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(10.dp).clip(CircleShape).background(GROUPS[t.colour]))
        Spacer(Modifier.width(8.dp))
        Words(group, Type.small, color = look.muted, lines = 1)
    }
    Line(
        t.name, text = Address.name(t.url), lead = { SiteIcon(t.url, 22.dp) },
        end = {
            if (t.pinned) Icon(Icons.Pin, "Pinned", Modifier.size(16.dp), tint = look.muted)
            More { close ->
                Item("Open in a private tab", Icons.EyeOff) { close(); Browser.open(t.url, true); Browser.screen?.closeRooms() }
                Item("Copy link", Icons.Copy) { close(); Clips.copy(context, t.url) }
            }
        }, onClick = onOpen,
    )
}

/** "Send to…": the person's other devices. */
@Composable
fun SendSheet(tabs: List<Post.Page>, onUnlock: () -> Unit, onSetUp: () -> Unit, onClose: () -> Unit) = BottomSheet(onClose) { close ->
    var devices by remember { mutableStateOf<List<Post.Device>?>(null) }
    var asked by remember { mutableStateOf(false) }
    val ready = Post.state == Post.State.READY
    LaunchedEffect(ready) {
        if (ready) Post.devices {
            devices = it
            asked = true
        }
    }
    Words(if (tabs.size == 1) "Send this tab to" else "Send ${tabs.size} tabs to", Type.head, Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
    val all = devices
    when {
        Post.state == Post.State.VAULT -> Hint("Tabs go locked with a key from your vault. Open it once on this phone.") {
            Act("Open my vault", kind = Kind.MAIN) { close(); if (org.promptly.sync.browser.Marks.state == org.promptly.sync.browser.Marks.State.NONE) onSetUp() else onUnlock() }
        }
        Post.state == Post.State.ABSENT -> Hint("Your Promptly server is older than this app. Once it is updated, tabs can go between your devices.")
        !asked -> Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(24.dp), color = look.accent, strokeWidth = 2.5.dp) }
        all == null -> Hint("Promptly can't be reached. Try again when there is a connection.")
        all.isEmpty() -> Hint("None of your other devices can take a tab yet. Open your vault once in Promptly for Windows, or in this app on another phone.")
        else -> all.forEach { d ->
            Line(d.name, icon = if (d.computer) Icons.Monitor else Icons.Smartphone, text = seen(d)) {
                close()
                Post.send(d, tabs)
            }
        }
    }
}

private fun seen(d: Post.Device): String? = d.seen?.let { s -> runCatching { java.time.OffsetDateTime.parse(s).toInstant().toEpochMilli() }.getOrNull() }?.let { "Last used " + ago(it) }

@Composable
private fun Hint(text: String, more: (@Composable () -> Unit)? = null) = Column(Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) {
    Words(text, Type.body, color = look.muted)
    if (more != null) {
        Spacer(Modifier.height(16.dp))
        more()
    }
}
