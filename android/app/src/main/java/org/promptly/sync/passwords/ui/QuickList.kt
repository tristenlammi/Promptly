// The first layout: one list, a search box above it, and a copy button on every line.
package org.promptly.sync.passwords.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.Uses
import org.promptly.sync.passwords.core.newBody

/** What's shown of the vault. `name` is set for a folder, a tag, a vault or what's put away. */
internal data class Sieve(val chip: Show.Chip = Show.Chip.All, val folderId: String? = null, val tag: String? = null, val vaultId: String? = null, val archived: Boolean = false) {
    val picked get() = folderId != null || tag != null || vaultId != null || archived

    /** A code they may fill in but not see has no place among the codes. */
    fun takes(i: Item, fillOnly: Boolean): Boolean = i.body.archived == archived && (folderId == null || i.body.str("folderId") == folderId) && (tag == null || tag in i.body.tags) &&
        (vaultId == null || i.vaultId == vaultId) && Show.fits(i, chip) && !(fillOnly && chip == Show.Chip.Codes)
}

/** A folder, a tag or a vault that's gone takes its filter with it. */
internal fun Sieve.still(desk: Desk) = when {
    folderId != null -> desk.folders().any { it.id == folderId }
    tag != null -> tag in desk.tags()
    vaultId != null -> desk.vaults.any { it.vault.id == vaultId }
    else -> true
}

/** Outlasts opening an entry and coming back; not the lock. */
internal class Looking {
    var query by mutableStateOf("")
    var sieve by mutableStateOf(Sieve())
    val list = LazyListState()
}

@Composable
internal fun nameOfSieve(s: Sieve): String? {
    val desk = desk
    return when {
        s.folderId != null -> desk.folders().firstOrNull { it.id == s.folderId }?.body?.title ?: "Folder"
        s.tag != null -> s.tag
        s.vaultId != null -> desk.nameOf(s.vaultId).let { if (it == "Only you") "Only mine" else it }
        s.archived -> "Put away"
        else -> null
    }
}

/** What the filter button offers: only there for who has any of these. */
@Composable
internal fun sieveMenu(s: Sieve, set: (Sieve) -> Unit, newFolder: () -> Unit): List<Choice> {
    val desk = desk
    val folders = desk.folders()
    val tags = desk.tags()
    val shared = desk.vaults.filter { it.vault.kind != "personal" && !desk.client.isDirect(it.vault.id) }
    val out = ArrayList<Choice>()
    if (shared.isNotEmpty()) desk.vaults.filter { !desk.client.isDirect(it.vault.id) }.forEach { v ->
        val mine = v.vault.kind == "personal"
        out += Choice(if (mine) "Only mine" else v.displayName, "vault-row-${v.displayName}", if (mine) Marks.User else Marks.People, checked = s.vaultId == v.vault.id) { set(Sieve(vaultId = v.vault.id)) }
    }
    folders.forEach { f -> out += Choice(f.body.title, "folder-${f.body.title}", Marks.Folder, checked = s.folderId == f.id) { set(Sieve(folderId = f.id)) } }
    tags.forEach { t -> out += Choice(t, "tag-$t", Marks.Tag, checked = s.tag == t) { set(Sieve(tag = t)) } }
    if (desk.items.any { it.body.archived }) out += Choice("Put away", "filter-archived", Marks.Archive, checked = s.archived) { set(Sieve(archived = true)) }
    if (out.isNotEmpty()) out += Choice("New folder", "folder-new", Marks.FolderPlus, run = newFolder)
    return out
}

internal fun kindLabel(kind: String) = KIND_LABEL[kind] ?: "Entry"

/** One line of the list: open it by its words, copy with the button. */
@Composable
internal fun EntryRow(item: Item, codes: Boolean = false, query: String = "", copies: Boolean = true) {
    val desk = desk
    val hidden = desk.fillOnly(item.vaultId)
    val main = remember(item, hidden) { Show.mainLine(item, hidden) }
    var hit by remember(item.id) { mutableIntStateOf(0) }
    LaunchedEffect(hit) {
        if (hit > 0) {
            delay(1000)
            hit = 0
        }
    }
    // Held with a finger: everything it can give, without opening it.
    var held by remember(item.id) { mutableStateOf(false) }
    if (copies) Box {
        Choices(held, remember(item, hidden) {
            Show.linesOf(item, hidden).filter { !it.still }.take(4).map { l -> Choice("Copy ${l.label.lowercase()}", "hold-${l.id}", if (l.code) Marks.Timer else Marks.Copy) { desk.copy(item, l.id) } } +
                Choice("Open it", "hold-open", Marks.Next) { desk.go(Go.Entry(item.id)) }
        }) { held = false }
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).combinedClickable(onLongClickLabel = "Copy or open", onLongClick = if (copies) ({ held = true }) else null) { desk.go(Go.Entry(item.id)) }.testTag("item-${item.body.title}").padding(start = 16.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        EntryTile(item)
        Column(Modifier.weight(1f).padding(start = 12.dp, top = 6.dp, bottom = 6.dp)) {
            Text(marked(item.body.title.ifEmpty { "(no name)" }, query), maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium, fontSize = 16.sp)
            Small(Show.secondLine(item, kindLabel(item.body.kind)), Modifier.fillMaxWidth())
        }
        if (codes) item.body.totp?.let { cfg ->
            Row(
                Modifier.clip(RoundedCornerShape(12.dp)).clickable(onClickLabel = "Copy the code") { desk.copy(item, "code") }.testTag("code-${item.body.title}").heightIn(min = 48.dp).padding(horizontal = 10.dp),
                Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
            ) {
                // "Ask for my vault password first" counts here too: no numbers, and copying asks.
                if (item.body.reprompt) {
                    Text("••• •••", Modifier.semantics { contentDescription = "Asks for your vault password" }, color = ink.textMuted, letterSpacing = 1.sp)
                    Icon(Marks.Lock, null, Modifier.size(18.dp), tint = ink.textMuted)
                } else { CodeText(cfg); CodeRing(cfg) }
            }
        }
        else if (copies && main != null) IconPress(if (hit > 0) Marks.Check else Marks.Copy, "Copy the ${main.label.lowercase()} for ${item.body.title}", Modifier.testTag("copy-${item.body.title}"), if (hit > 0) ink.successInk else ink.textMuted) {
            hit++
            desk.copy(item, main.id)
        }
    }
}

/** What was typed, marked in what was found. */
@Composable
private fun marked(text: String, query: String): AnnotatedString {
    val at = if (query.isBlank()) -1 else text.indexOf(query.trim(), ignoreCase = true)
    val back = ink.insetStrong
    return remember(text, query, back) {
        if (at < 0) AnnotatedString(text) else buildAnnotatedString {
            append(text)
            addStyle(SpanStyle(background = back), at, at + query.trim().length)
        }
    }
}

@Composable
internal fun SearchBox(query: String, onQuery: (String) -> Unit, modifier: Modifier = Modifier, focus: FocusRequester? = null, hint: String = "Search", onGo: () -> Unit) {
    OutlinedTextField(
        query, onQuery, modifier.testTag("search").let { if (focus != null) it.focusRequester(focus) else it }.semantics { contentDescription = "Search your vault" },
        placeholder = { Text(hint) }, singleLine = true, leadingIcon = { Icon(Marks.Search, null, Modifier.size(20.dp), tint = ink.textMuted) },
        trailingIcon = if (query.isEmpty()) null else { { IconPress(Marks.Close, "Clear search", size = 18.dp) { onQuery("") } } },
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { onGo() }),
    )
}

/** Adding from here goes on with what they were looking at. */
internal fun addFrom(s: Sieve, query: String = ""): Go.Edit =
    Go.Edit(kind = if (s.chip == Show.Chip.Cards) "card" else if (s.chip == Show.Chip.Other) "note" else "login", title = query.trim().ifEmpty { null }, folderId = s.folderId, vaultId = s.vaultId)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun QuickList(look: Looking, notice: @Composable () -> Unit) {
    val desk = desk
    val q = look.query.trim()
    val s = look.sieve
    var newFolder by remember { mutableStateOf(false) }
    // Not on every count: a line mustn't jump away under the finger that copied it.
    val uses = remember(desk.items, q, s) { desk.uses }
    val found = remember(desk.items, q, s, desk.vaults) {
        val from = if (q.isEmpty()) desk.items else Show.ranked(desk.client.search(q), q, uses)
        from.filter { s.takes(it, desk.fillOnly(it.vaultId)) }
    }
    val often = remember(found) { if (q.isEmpty() && s == Sieve()) Uses.often(found, uses) else emptyList() }
    val rest = remember(found, often) { if (often.isEmpty()) found else { val on = often.mapTo(HashSet()) { it.id }; found.filter { it.id !in on } } }
    val places = remember(q) { if (q.length > 2) Places.find(q) else emptyList() }
    val name = nameOfSieve(s)
    val none = desk.read && found.isEmpty() && q.isEmpty() && s == Sieve()
    LaunchedEffect(q, s) { if (look.list.firstVisibleItemIndex > 0) look.list.scrollToItem(0) }
    BackHandler(q.isNotEmpty() || s != Sieve()) { if (q.isNotEmpty()) look.query = "" else look.sieve = Sieve() }

    Column(Modifier.fillMaxSize().testTag("quick-list")) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 6.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
            SearchBox(look.query, { look.query = it }, Modifier.weight(1f)) { (often + rest).firstOrNull()?.takeIf { q.isNotEmpty() }?.let { desk.copy(it) } }
            AddButton { desk.go(addFrom(s)) }
        }
        if (!none) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
            Show.Chip.entries.forEach { c -> FilterChip(s.chip == c && !s.picked, { look.sieve = Sieve(chip = c) }, { Text(c.label) }, Modifier.testTag("chip-${c.name.lowercase()}")) }
            MoreMenu("Folders, tags and vaults", sieveMenu(s, { look.sieve = it }) { newFolder = true }, "folder-row", Marks.Filter)
        }
        notice()
        if (name != null) SieveHead(name, s) { look.sieve = Sieve() }
        PullToRefreshBox(desk.syncing && desk.read, { desk.sync() }, Modifier.weight(1f)) {
            LazyColumn(Modifier.fillMaxSize().testTag("item-list"), look.list, contentPadding = PaddingValues(bottom = 84.dp)) {
                if (often.isNotEmpty()) item("often") { ListHead("Often used") }
                items(often, { "o" + it.id }) { EntryRow(it) }
                if (often.isNotEmpty() && rest.isNotEmpty()) item("rest") { ListHead("Everything else") }
                items(rest, { it.id }) { EntryRow(it, s.chip == Show.Chip.Codes, q) }
                if (none) item("none") { FirstDay() }
                else if (desk.read && found.isEmpty()) item("nothing") {
                    val codes = s.chip == Show.Chip.Codes && q.isEmpty()
                    Big(null, if (q.isNotEmpty()) "Nothing called “$q”" else if (codes) "No one-time codes yet" else "Nothing here yet", if (codes) "Add one to a login, and it's ready beside its password." else null, Modifier.testTag("empty")) {
                        if (!codes) OutlinedButton({ desk.go(addFrom(s, q)) }, Modifier.testTag("add-it")) { Text("Add it") }
                    }
                }
                if (places.isNotEmpty()) item("places") {
                    Column {
                        ListHead("In Settings")
                        places.forEach { t -> LineRow(t.label, icon = t.icon, first = true, onClick = { t.open(desk) }) }
                    }
                }
            }
        }
    }
    if (newFolder) NewFolder { newFolder = false }
}

@Composable
internal fun AddButton(onClick: () -> Unit) {
    Box(
        Modifier.size(52.dp).clip(RoundedCornerShape(14.dp)).background(ink.accent).clickable(role = Role.Button, onClick = onClick).testTag("new-item").semantics { contentDescription = "Add" },
        contentAlignment = Alignment.Center,
    ) { Icon(Marks.Plus, null, Modifier.size(24.dp), tint = ink.onAccent) }
}

@Composable
internal fun ListHead(text: String) = Text(text, Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 4.dp).semantics { heading() }, color = ink.textMuted, style = MaterialTheme.typography.labelMedium)

@Composable
internal fun SieveHead(name: String, s: Sieve, onAll: () -> Unit) {
    val desk = desk
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(name, Modifier.weight(1f).testTag("folder-now").semantics { heading() }, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        desk.folders().firstOrNull { it.id == s.folderId }?.takeIf { desk.client.canEdit(it.vaultId) }?.let { FolderTools(it, onAll) }
        IconPress(Marks.Close, "Show everything", Modifier.testTag("filter-all"), onClick = onAll)
    }
}

/** An empty vault: the two ways to fill it. */
@Composable
internal fun FirstDay() {
    val desk = desk
    Big(null, "Your vault is empty", "Bring in the passwords you have, or start with one.", Modifier.testTag("empty")) {
        Column(Modifier.widthIn(max = 280.dp).padding(top = 8.dp), Arrangement.spacedBy(8.dp)) {
            OutlinedButton({ desk.go(Go.Transfer) }, Modifier.fillMaxWidth().testTag("empty-transfer")) { Text("Bring in passwords") }
            TextButton({ desk.go(Go.Edit()) }, Modifier.fillMaxWidth().testTag("empty-add")) { Text("Add a login") }
        }
    }
}

// ---- Folders -------------------------------------------------------------------------------------

/** One box to type a name in. */
@Composable
internal fun NameDialog(title: String, start: String, label: String, yes: String, tag: String, onClose: () -> Unit, detail: String? = null, onName: (String) -> Unit) {
    var name by remember { mutableStateOf(start) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    val go = { if (name.isNotBlank()) { onClose(); onName(name.trim()) } }
    AlertDialog(
        onClose, { Button(go, Modifier.testTag("$tag-save"), name.isNotBlank()) { Text(yes) } }, Modifier.exposeTags(), { TextButton(onClose) { Text("Cancel") } }, { Text(title) },
        {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (detail != null) Text(detail)
                OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth().testTag(tag).focusRequester(focus), label = { Text(label) }, singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { go() }))
            }
        },
    )
}

@Composable
internal fun NewFolder(onClose: () -> Unit) {
    val desk = desk
    NameDialog("New folder", "", "Name", "Make it", "folder-name", onClose) { name ->
        desk.act({ desk.client.saveNew(desk.client.personalVaultId(), newBody("folder", name)) }) { desk.say("$name is made. Put things in it with Edit, More choices.") }
    }
}

/** Rename or delete a folder. The items in it stay, just out of the folder. */
@Composable
private fun FolderTools(folder: Item, onGone: () -> Unit) {
    val desk = desk
    var naming by remember { mutableStateOf(false) }
    val inside = desk.items.count { it.body.str("folderId") == folder.id }
    MoreMenu("More for ${folder.body.title}", listOf(
        Choice("Rename", "folder-rename", Marks.Edit) { naming = true },
        Choice("Delete the folder", "folder-delete", Marks.Trash, danger = true) {
            desk.question = Question("Delete ${folder.body.title}?", if (inside == 0) "There's nothing in it." else "What's in it stays, just out of the folder.", "Delete", danger = true) {
                desk.act({ desk.client.deleteFolder(folder.id) }) { onGone(); desk.say("${folder.body.title} is gone") }
            }
        },
    ), "folder-tools")
    if (naming) NameDialog("Rename ${folder.body.title}", folder.body.title, "Name", "Save", "folder-name", { naming = false }) { name -> desk.act({ desk.client.renameFolder(folder.id, name) }) }
}
