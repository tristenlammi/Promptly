// The second layout: what's used every day as tiles, cards in a stack, and everything else below.
// The same things, made of the same parts, as the quick list.
package org.promptly.sync.passwords.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.Line
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.Uses
import org.promptly.sync.talk.calm

private val PLASTIC = setOf("card", "document")
private val HUES = listOf(Color(0xFF34424E), Color(0xFF5A4136), Color(0xFF2F4F46), Color(0xFF46486A))

@Composable
internal fun WalletHome(look: Looking, notice: @Composable () -> Unit) {
    val desk = desk
    val s = look.sieve
    val picked = s != Sieve()
    var finding by remember { mutableStateOf(false) }
    var newFolder by remember { mutableStateOf(false) }
    val here = remember(desk.items, s, desk.vaults) { desk.items.filter { s.takes(it, desk.fillOnly(it.vaultId)) } }
    // Not on every count: a tile mustn't jump away under the finger.
    val everyDay = remember(here) {
        if (picked) emptyList() else {
            val often = Uses.often(here.filter { it.body.kind !in PLASTIC }, desk.uses, 8).take(8)
            // Not used much yet: filled up with logins, so the row isn't three tiles and a gap.
            val now = System.currentTimeMillis()
            often + here.filter { i -> i.body.kind == "login" && often.none { it.id == i.id } }.sortedByDescending { Uses.worth(desk.uses[it.id], now) }.take(8 - often.size)
        }
    }
    val cards = remember(here) { if (picked) emptyList() else here.filter { it.body.kind in PLASTIC }.sortedBy { if (it.body.kind == "card") 0 else 1 } }
    val all = remember(here) { if (picked) here else here.filter { it.body.kind !in PLASTIC } }
    val groups = if (picked) emptyList() else desk.vaults.filter { it.vault.kind == "shared" }.map { v -> v to all.filter { it.vaultId == v.vault.id } }.filter { it.second.isNotEmpty() }
        .sortedWith(compareBy({ if (desk.nameOf(it.first.vault.id) == "Everyone at home") 0 else 1 }, { -it.second.size })).take(3)
    val change = desk.toChange()?.size ?: 0
    val empty = desk.read && !picked && all.isEmpty() && cards.isEmpty()
    BackHandler(picked && !finding) { look.sieve = Sieve() }

    LazyColumn(Modifier.fillMaxSize().testTag("wallet"), look.list, contentPadding = PaddingValues(bottom = 84.dp)) {
        item("notice") { notice() }
        if (empty) {
            item("none") { FirstDay() }
            return@LazyColumn
        }
        item("ask") {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), Arrangement.spacedBy(10.dp)) {
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(ink.well).clickable(role = Role.Button) { finding = true }.testTag("find-open").heightIn(min = 52.dp).padding(horizontal = 16.dp),
                    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
                ) {
                    Icon(Marks.Search, null, Modifier.size(20.dp), tint = ink.textMuted)
                    Text("Find a login or a card", color = ink.textMuted, fontSize = 16.sp)
                }
                if (change > 0 && !picked) Card(Modifier.fillMaxWidth().clickable { desk.at(Place.Check) }.testTag("nudge")) {
                    Row(Modifier.heightIn(min = 52.dp).padding(horizontal = 16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                        Icon(Marks.CheckUp, null, Modifier.size(20.dp), tint = ink.accentText)
                        Text("${if (change == 1) "One password" else "$change passwords"} to change", Modifier.weight(1f))
                        Icon(Marks.Next, null, Modifier.size(16.dp), tint = ink.textSubtle)
                    }
                }
            }
        }
        if (everyDay.isNotEmpty()) item("day") {
            Column {
                WallHead("Every day")
                everyDay.chunked(4).forEach { four ->
                    Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp)) {
                        four.forEach { i ->
                            Column(Modifier.weight(1f).clip(RoundedCornerShape(18.dp)).clickable { desk.go(Go.Entry(i.id)) }.testTag("item-${i.body.title}").padding(vertical = 8.dp, horizontal = 4.dp), Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally) {
                                EntryTile(i, 62.dp)
                                Text(i.body.title, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        repeat(4 - four.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }
        }
        if (cards.isNotEmpty()) item("cards") {
            Column {
                WallHead("Wallet")
                Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp).height(196.dp + 56.dp * (cards.size - 1))) {
                    cards.forEachIndexed { k, i -> Plastic(i, HUES[k % 4], Modifier.padding(top = 56.dp * k)) { desk.go(Go.Entry(i.id)) } }
                }
            }
        }
        groups.forEach { (v, list) ->
            val name = desk.nameOf(v.vault.id)
            item("g" + v.vault.id) {
                Row(Modifier.fillMaxWidth().padding(end = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                    WallHead(if (desk.client.isDirect(v.vault.id) && name != "Everyone at home") "With $name" else name, Modifier.weight(1f))
                    FacesOf(desk.inVault(v.vault.id).map { it.name })
                }
            }
            items(list.take(5), { "g" + v.vault.id + it.id }) { EntryRow(it, copies = false) }
            if (list.size > 5) item("m" + v.vault.id) { TextButton({ look.sieve = Sieve(vaultId = v.vault.id) }, Modifier.padding(start = 8.dp)) { Text("All ${list.size}") } }
        }
        item("every") {
            Row(Modifier.fillMaxWidth().padding(end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                val name = nameOfSieve(s)
                if (name != null) Box(Modifier.weight(1f)) { SieveHead(name, s) { look.sieve = Sieve() } }
                else {
                    WallHead(when (s.chip) { Show.Chip.Codes -> "One-time codes"; Show.Chip.All -> "Everything"; else -> s.chip.label }, Modifier.weight(1f))
                    if (picked) IconPress(Marks.Close, "Show everything") { look.sieve = Sieve() }
                }
                val kinds = Show.Chip.entries.map { c -> Choice(if (c == Show.Chip.All) "Everything" else if (c == Show.Chip.Codes) "One-time codes" else c.label, "chip-${c.name.lowercase()}", checked = s.chip == c && !s.picked) { look.sieve = Sieve(chip = c) } }
                MoreMenu("Folders, tags and vaults", kinds + sieveMenu(s, { look.sieve = it }) { newFolder = true }, "folder-row", Marks.Filter)
            }
        }
        items(all, { it.id }) { EntryRow(it, s.chip == Show.Chip.Codes, copies = false) }
        if (all.isEmpty()) item("nothing") { Small("Nothing here yet.", Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) }
    }
    if (finding) Find(look) { finding = false }
    if (newFolder) NewFolder { newFolder = false }
}

@Composable
private fun WallHead(text: String, modifier: Modifier = Modifier) = Text(text, modifier.padding(start = 20.dp, end = 12.dp, top = 22.dp, bottom = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)

// ---- Finding -------------------------------------------------------------------------------------------

/** Over everything, the box ready to type in. */
@Composable
private fun Find(look: Looking, onClose: () -> Unit) {
    val desk = desk
    val q = look.query.trim()
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    BackHandler { if (q.isNotEmpty()) look.query = "" else onClose() }
    val uses = remember(q) { desk.uses }
    val hits = remember(desk.items, q) {
        if (q.isNotEmpty()) Show.ranked(desk.client.search(q), q, uses).filter { !it.body.archived }.take(60)
        else desk.items.filter { !it.body.archived }.let { all -> Uses.often(all, uses, 8).ifEmpty { all.take(8) } }
    }
    val places = remember(q) { if (q.length > 2) Places.find(q) else emptyList() }
    Column(Modifier.fillMaxSize().background(ink.sheet).pointerInput(Unit) { }.testTag("find")) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            SearchBox(look.query, { look.query = it }, Modifier.weight(1f), focus, "Netflix, bank, passport…") { hits.firstOrNull()?.let { desk.copy(it) } }
            IconPress(Marks.Close, "Close", Modifier.testTag("find-close"), ink.text, 22.dp) { look.query = ""; onClose() }
        }
        LazyColumn(Modifier.weight(1f).testTag("item-list"), contentPadding = PaddingValues(bottom = 84.dp)) {
            items(hits, { it.id }) { EntryRow(it, query = q) }
            items(places, { it.label }) { t -> LineRow(t.label, icon = t.icon, first = true, onClick = { onClose(); t.open(desk) }) }
            if (hits.isEmpty() && places.isEmpty()) item("nothing") {
                Big(null, "Nothing called “$q”", null, Modifier.testTag("empty")) { OutlinedButton({ onClose(); desk.go(Go.Edit(title = q)) }) { Text("Add it") } }
            }
        }
    }
}

// ---- Cards and IDs ---------------------------------------------------------------------------------------

private fun nameOn(i: Item) = i.body.text("cardholder").ifEmpty { listOf(i.body.text("firstName"), i.body.text("lastName")).filter { it.isNotEmpty() }.joinToString(" ") }
private fun dotted(l: Line?) = if (l == null) "" else if (l.id == "cardNumber") "•••• ${Show.last4(l.value)}" else "••••••••"

@Composable
private fun PlasticBox(hue: Color, height: Dp, modifier: Modifier, content: @Composable ColumnScope.() -> Unit) {
    CompositionLocalProvider(LocalContentColor provides Color.White) {
        Column(modifier.fillMaxWidth().height(height).shadow(6.dp, RoundedCornerShape(20.dp)).clip(RoundedCornerShape(20.dp)).background(hue).padding(horizontal = 20.dp, vertical = 16.dp), Arrangement.SpaceBetween, content = content)
    }
}

@Composable
private fun Plastic(item: Item, hue: Color, modifier: Modifier, onOpen: () -> Unit) {
    val lines = remember(item) { Show.linesOf(item) }
    val number = lines.firstOrNull { it.id == "cardNumber" || it.id == "documentNumber" }
    Box(modifier) {
        PlasticBox(hue, 196.dp, Modifier.clip(RoundedCornerShape(20.dp)).clickable(role = Role.Button, onClick = onOpen).testTag("item-${item.body.title}").semantics(true) { contentDescription = "${item.body.title}, ${Show.secondLine(item, kindLabel(item.body.kind))}" }) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
                Text(item.body.title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(Show.runsOut(item.body) ?: if (number?.id == "cardNumber") dotted(number) else "", fontSize = 13.5.sp)
            }
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(dotted(number), fontSize = 19.sp, letterSpacing = 1.1.sp)
                Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
                    Text(nameOn(item), Modifier.weight(1f, false), fontSize = 13.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    lines.firstOrNull { it.id == "expires" }?.let { Text(written(it), fontSize = 13.5.sp) }
                }
            }
        }
    }
}

internal val ON_CARD = setOf("cardNumber", "documentNumber", "cardCvv", "cardholder", "name", "expires")
internal fun isPlastic(item: Item) = item.body.kind in PLASTIC

/** The card itself: tap a part of it to copy that, turn it over for the code on the back. */
@Composable
internal fun CardFace(item: Item, lines: List<Line>) {
    val desk = desk
    var turned by remember(item.id) { mutableStateOf(false) }
    var shown by remember(item.id) { mutableStateOf(false) }
    val number = lines.firstOrNull { it.id == "cardNumber" || it.id == "documentNumber" }
    val back = lines.firstOrNull { it.id == "cardCvv" }
    val still = calm()
    val turn by animateFloatAsState(if (turned) 180f else 0f, if (still) snap() else tween(420, easing = EASE), label = "turn")
    SensitiveWhile(shown)

    @Composable
    fun part(line: Line?, text: String, size: Float = 14f) {
        if (line == null || text.isEmpty()) return Spacer(Modifier)
        Text(text, Modifier.clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "Copy ${line.label.lowercase()}") { desk.copy(item, line.id) }.testTag("detail-${line.id}-copy").heightIn(min = 40.dp).padding(vertical = 8.dp), fontSize = size.sp, letterSpacing = if (size > 15) 1.sp else 0.sp, maxLines = 1)
    }
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.fillMaxWidth().graphicsLayer { rotationY = turn; cameraDistance = 14f * density }) {
            if (turn <= 90f) PlasticBox(HUES[if (item.body.kind == "document") 2 else 0], 224.dp, Modifier) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(item.body.title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, fontSize = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (number != null) Eyelet(shown, "number", "detail-${number.id}-show", tint = Color.White) { shown = it }
                }
                Column {
                    part(number, if (number == null) "" else if (shown) Show.inFours(number.value) else if (number.id == "cardNumber") "•••• •••• •••• ${Show.last4(number.value)}" else dotted(number), 20f)
                    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
                        part(lines.firstOrNull { it.id == "cardholder" || it.id == "name" }, nameOn(item))
                        val until = lines.firstOrNull { it.id == "expires" }
                        part(until, until?.let { written(it) } ?: "")
                    }
                }
            } else PlasticBox(HUES[0], 224.dp, Modifier.graphicsLayer { rotationY = 180f }) {
                Box(Modifier.fillMaxWidth().height(40.dp).background(Color.Black.copy(alpha = 0.45f)))
                Column {
                    Text("Security code", fontSize = 13.5.sp)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        part(back, if (shown) back?.value ?: "" else "•••", 20f)
                        Eyelet(shown, "security code", "detail-cardCvv-show", tint = Color.White) { shown = it }
                    }
                }
            }
        }
        Small("Tap a part of the card to copy it")
        if (back != null) OutlinedButton({ turned = !turned; shown = false }, Modifier.fillMaxWidth().testTag("card-turn")) {
            Icon(Marks.Refresh, null, Modifier.size(18.dp))
            Text("Turn it over")
        }
    }
}
