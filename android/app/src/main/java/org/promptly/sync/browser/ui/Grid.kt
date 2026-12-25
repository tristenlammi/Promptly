package org.promptly.sync.browser.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Pictures
import org.promptly.sync.browser.Post
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Group
import org.promptly.sync.browser.core.Tab
import kotlin.math.abs

/** The colours of groups: those of the letter tiles. */
val GROUPS = listOf(0xFFB9583A, 0xFF96690F, 0xFF5B7A3D, 0xFF36797A, 0xFF5A6CA3, 0xFF90587F).map { Color(it) }

interface GridHands {
    fun pick(id: Long)
    fun close(id: Long)
    fun new(private: Boolean)
    fun closeAll(private: Boolean)
    fun side(private: Boolean)
    fun rename(group: Group)
    fun closed()
    fun send(tabs: List<Post.Page>)
    fun unlock()
}

/** Every open tab with a picture of its page. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun TabGrid(private: Boolean, locked: Boolean, atTop: Boolean, hands: GridHands) {
    val l = look
    val book = Browser.book
    val tabs = book.side(private)
    var chosen by remember(private) { mutableStateOf<Set<Long>>(emptySet()) }
    // Opens where the tab in front is.
    val state = rememberLazyGridState(tabs.indexOfFirst { it.id == book.current }.coerceAtLeast(0).let { (it - 2).coerceAtLeast(0) })
    Column(Modifier.fillMaxSize().background(l.bg).statusBarsPadding().navigationBarsPadding()) {
        val bar = @Composable {
            if (chosen.isEmpty()) GridBar(private, tabs.size, hands) else ChosenBar(tabs.filter { it.id in chosen }, book.groups, hands) { chosen = emptySet() }
        }
        if (atTop) bar()
        if (private && locked) {
            Column(Modifier.weight(1f).fillMaxWidth(), Arrangement.Center, Alignment.CenterHorizontally) {
                Icon(Icons.Fingerprint, null, Modifier.size(40.dp), tint = l.accent)
                Spacer(Modifier.height(16.dp))
                Act("Show private tabs", kind = Kind.MAIN, onClick = hands::unlock)
            }
        } else if (tabs.isEmpty()) {
            Column(Modifier.weight(1f).fillMaxWidth().padding(32.dp), Arrangement.Center, Alignment.CenterHorizontally) {
                Icon(Icons.EyeOff, null, Modifier.size(36.dp), tint = l.accent)
                Spacer(Modifier.height(14.dp))
                Words("No private tabs", Type.head)
                Spacer(Modifier.height(4.dp))
                Words("What you do in one is forgotten when you close it.", Type.small, color = l.muted)
                Spacer(Modifier.height(18.dp))
                Act("New private tab", kind = Kind.MAIN) { hands.new(true) }
            }
        } else LazyVerticalGrid(
            GridCells.Adaptive(156.dp), Modifier.weight(1f).fillMaxWidth(), state, PaddingValues(12.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            var last: Int? = null
            for (t in tabs) {
                val g = book.groups.firstOrNull { it.id == t.group }
                if (g != null && g.id != last) item(key = "g${g.id}", span = { GridItemSpan(maxLineSpan) }) { GroupHead(g, tabs.count { it.group == g.id }, hands, Modifier.animateItem()) }
                if (g == null && last != null) item(key = "after${t.id}", span = { GridItemSpan(maxLineSpan) }) { Spacer(Modifier.height(2.dp)) }
                last = g?.id
                item(key = t.id) {
                    TabCard(
                        t, t.id == book.current, g, t.id in chosen, chosen.isNotEmpty(), Modifier.animateItem(), { hands.close(t.id) },
                        { chosen = if (t.id in chosen) chosen - t.id else chosen + t.id },
                    ) { if (chosen.isNotEmpty()) chosen = if (t.id in chosen) chosen - t.id else chosen + t.id else hands.pick(t.id) }
                }
            }
        }
        if (!atTop) bar()
    }
}

@Composable
private fun GridBar(private: Boolean, n: Int, hands: GridHands) {
    val l = look
    var more by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().height(56.dp).background(l.surface).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Press(Icons.Plus, if (private) "New private tab" else "New tab") { hands.new(private) }
        Row(
            Modifier.weight(1f).padding(horizontal = 8.dp).height(42.dp).clip(RoundedCornerShape(8.dp)).background(l.hover).border(1.dp, l.line, RoundedCornerShape(8.dp)).padding(3.dp),
            Arrangement.spacedBy(2.dp),
        ) {
            for (p in listOf(false, true)) {
                val on = p == private
                Box(
                    Modifier.weight(1f).fillMaxSize().clip(RoundedCornerShape(6.dp)).background(if (on) l.raised else Color.Transparent).clickable(role = Role.Tab) { hands.side(p) }.semantics { selected = on },
                    contentAlignment = Alignment.Center,
                ) { Words(if (p) "Private" else if (n == 1 && !private) "1 tab" else if (!private) "$n tabs" else "Tabs", Type.tiny, color = if (on) l.text else l.muted) }
            }
        }
        Box {
            Press(Icons.More, "More") { more = true }
            DropdownMenu(more, { more = false }, containerColor = l.surface) {
                Item("Close all ${if (private) "private " else ""}tabs", Icons.Close) { more = false; hands.closeAll(private) }
                if (!private) Item("Reopen closed tab", Icons.Undo) { more = false; hands.closed() }
            }
        }
    }
}

@Composable
fun Item(name: String, icon: androidx.compose.ui.graphics.vector.ImageVector?, tint: Color = look.text, onClick: () -> Unit) =
    DropdownMenuItem({ Words(name, color = tint) }, onClick, leadingIcon = icon?.let { { Icon(it, null, Modifier.size(20.dp), tint = if (tint == look.text) look.muted else tint) } })

/** What can be done with the tabs that were picked with a long press. */
@Composable
private fun ChosenBar(tabs: List<Tab>, groups: List<Group>, hands: GridHands, done: () -> Unit) {
    val l = look
    var into by remember { mutableStateOf(false) }
    val ids = tabs.map { it.id }
    Row(Modifier.fillMaxWidth().height(56.dp).background(l.surface).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Press(Icons.Close, "Done", onClick = done)
        Words("${tabs.size} chosen", Type.strong, Modifier.weight(1f), lines = 1)
        Box {
            Press(Icons.Group, "Put in a group") { into = true }
            DropdownMenu(into, { into = false }, containerColor = l.surface) {
                Item("New group", Icons.Plus) { into = false; Browser.change { it.group(ids) }; done() }
                for (g in groups) Item(g.name.ifEmpty { "Group" }, null) { into = false; Browser.change { it.group(ids, g.id) }; done() }
                if (tabs.any { it.group != null }) Item("Take out of the group", Icons.Close) { into = false; Browser.change { b -> ids.fold(b) { x, id -> x.ungroup(id) } }; done() }
            }
        }
        val pinned = tabs.all { it.pinned }
        if (tabs.none { it.private }) Press(if (pinned) Icons.PinOff else Icons.Pin, if (pinned) "Unpin" else "Pin") { Browser.change { b -> ids.fold(b) { x, id -> x.pin(id, !pinned) } }; done() }
        val out = sendable(tabs)
        if (out.isNotEmpty() && Post.state != Post.State.ABSENT) Press(Icons.Smartphone, "Send to another device") { hands.send(out); done() }
        Press(Icons.ArrowLeft, "Move forward") { Browser.change { b -> step(b, ids, -1) } }
        Press(Icons.ArrowRight, "Move back") { Browser.change { b -> step(b, ids, 1) } }
        Press(Icons.Trash, "Close them", tint = l.danger) { ids.forEach { Browser.close(it) }; done() }
    }
}

private fun step(b: org.promptly.sync.browser.core.TabBook, ids: List<Long>, by: Int): org.promptly.sync.browser.core.TabBook {
    val side = b.side(b.find(ids.first())?.private == true).map { it.id }
    val at = side.indexOf(ids.first())
    if (by < 0) return side.getOrNull(at - 1)?.let { to -> ids.fold(b) { x, id -> x.move(id, to) } } ?: b
    val after = side.drop(side.indexOf(ids.last()) + 1).filter { it !in ids }
    if (after.isEmpty()) return b
    return ids.fold(b) { x, id -> x.move(id, after.getOrNull(1)) }
}

@Composable
private fun GroupHead(g: Group, n: Int, hands: GridHands, modifier: Modifier) {
    var more by remember { mutableStateOf(false) }
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(12.dp).clip(CircleShape).background(GROUPS[g.color % GROUPS.size]))
        Spacer(Modifier.width(10.dp))
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Words(g.name.ifEmpty { "Group" }, Type.head, Modifier.weight(1f, false).clickable(onClickLabel = "Rename") { hands.rename(g) }.padding(vertical = 10.dp), lines = 1)
            Words("  $n", Type.small, color = look.muted)
        }
        Box {
            Press(Icons.More, "Group", tint = look.muted) { more = true }
            DropdownMenu(more, { more = false }, containerColor = look.surface) {
                Item("Rename", Icons.Pencil) { more = false; hands.rename(g) }
                Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), Arrangement.spacedBy(2.dp)) {
                    GROUPS.forEachIndexed { i, c ->
                        Box(Modifier.size(36.dp).clip(CircleShape).clickable { Browser.change { it.paint(g.id, i) } }.semantics { contentDescription = "Colour ${i + 1}" }, contentAlignment = Alignment.Center) {
                            Box(Modifier.size(if (g.color == i) 26.dp else 20.dp).clip(CircleShape).background(c))
                        }
                    }
                }
                val out = sendable(Browser.book.tabs.filter { it.group == g.id })
                if (out.isNotEmpty() && Post.state != Post.State.ABSENT) Item("Send to another device", Icons.Smartphone) { more = false; hands.send(out) }
                Item("Take the group apart", Icons.Group) { more = false; Browser.change { b -> b.tabs.filter { it.group == g.id }.fold(b) { x, t -> x.ungroup(t.id) } } }
                Item("Close its tabs", Icons.Close, look.danger) { more = false; Browser.book.tabs.filter { it.group == g.id }.forEach { Browser.close(it.id) } }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TabCard(t: Tab, front: Boolean, group: Group?, chosen: Boolean, choosing: Boolean, modifier: Modifier, onClose: () -> Unit, onHold: () -> Unit, onClick: () -> Unit) {
    val l = look
    val away = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val name = t.title.ifEmpty { if (t.url == null) "New tab" else Address.name(t.url) }
    val ring = if (choosing) chosen else front
    val edge = if (ring) l.accent else group?.let { GROUPS[it.color % GROUPS.size].copy(alpha = 0.55f) } ?: l.line
    Column(
        modifier.graphicsLayer {
            translationX = away.value
            alpha = 1f - (abs(away.value) / size.width).coerceIn(0f, 1f) * 0.8f
        }.draggable(
            rememberDraggableState { d -> scope.launch { away.snapTo(away.value + d) } }, Orientation.Horizontal, enabled = !choosing && !t.pinned,
            onDragStopped = { v ->
                if (abs(away.value) > 160 && (v == 0f || v * away.value > -200) || abs(v) > 1800 && v * away.value > 0) {
                    away.animateTo(if (away.value > 0) 900f else -900f)
                    onClose()
                } else away.animateTo(0f)
            },
        ).clip(RoundedCornerShape(16.dp)).background(l.surface).border(if (ring) 2.dp else 1.dp, edge, RoundedCornerShape(16.dp))
            .combinedClickable(onLongClickLabel = "Choose", onLongClick = onHold, onClick = onClick).semantics { contentDescription = name; selected = if (choosing) chosen else front },
    ) {
        Row(Modifier.fillMaxWidth().height(40.dp).padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            if (t.private) Icon(Icons.EyeOff, null, Modifier.size(16.dp), tint = l.accent) else SiteIcon(t.url, 16.dp)
            Spacer(Modifier.width(8.dp))
            Words(name, Type.tiny, Modifier.weight(1f), lines = 1)
            if (choosing) Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(20.dp).clip(CircleShape).background(if (chosen) l.accent else Color.Transparent).border(1.5.dp, if (chosen) l.accent else l.muted, CircleShape), contentAlignment = Alignment.Center) {
                    if (chosen) Icon(Icons.Check, null, Modifier.size(13.dp), tint = Color.White)
                }
            } else if (t.pinned) Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) { Icon(Icons.Pin, "Pinned", Modifier.size(14.dp), tint = l.muted) }
            else Box(Modifier.size(40.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClose).semantics { contentDescription = "Close $name" }, contentAlignment = Alignment.Center) {
                Icon(Icons.Close, null, Modifier.size(16.dp), tint = l.muted)
            }
        }
        Pictures.version
        val b = Browser.picture(t.id)
        Box(Modifier.fillMaxWidth().aspectRatio(0.86f).background(l.raised), contentAlignment = Alignment.Center) {
            if (b != null && t.url != null) Image(b.asImageBitmap(), null, Modifier.fillMaxSize(), alignment = Alignment.TopCenter, contentScale = ContentScale.Crop)
            else if (t.url == null) Icon(Icons.Plus, null, Modifier.size(28.dp), tint = l.muted)
            else SiteIcon(t.url, 40.dp)
        }
    }
}
