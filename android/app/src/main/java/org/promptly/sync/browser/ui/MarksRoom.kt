package org.promptly.sync.browser.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Clips
import org.promptly.sync.browser.Marks
import org.promptly.sync.browser.PromptlyApps
import org.promptly.sync.browser.core.Address
import org.promptly.sync.browser.core.Mark
import org.promptly.sync.browser.core.MarkTree

/** The Promptly folder isn't in the vault, so it has no id there. */
private const val APPS = "promptly"

@Composable
fun MarksRoom(onOpen: (String) -> Unit, onUnlock: () -> Unit, onSetUp: () -> Unit, onEdit: (String) -> Unit, onBack: () -> Unit) {
    val path = remember { mutableStateListOf<String>() }
    var words by remember { mutableStateOf("") }
    val at = path.lastOrNull()
    val tree = Marks.tree
    val open = Marks.state == Marks.State.OPEN
    LaunchedEffect(open) { if (open) Marks.touch() }
    LaunchedEffect(Unit) { if (Marks.state == Marks.State.LOCKED) onUnlock() else Marks.read { if (Marks.state == Marks.State.LOCKED) onUnlock() } }
    // A folder that was deleted on another device meanwhile.
    LaunchedEffect(tree) { path.removeAll { it != APPS && !MarkTree.isRoot(it) && tree[it] == null } }
    BackHandler(at != null) { path.removeAt(path.lastIndex) }
    val up = { if (at == null) onBack() else path.removeAt(path.lastIndex) }
    var naming by remember { mutableStateOf(false) }
    Room(
        when (at) {
            null -> "Bookmarks"
            APPS -> "Promptly"
            else -> tree.name(at)
        }, { up() }, { if (open && at != APPS) Press(Icons.FolderPlus, "New folder") { naming = true } },
    ) {
        if (at == APPS) return@Room Own()
        if (!open) {
            // Yours whether the vault is open or not.
            Line("Promptly", icon = Icons.Folder, text = "Your own apps", end = { Icon(Icons.ChevronRight, null, Modifier.size(18.dp), tint = look.muted) }) { path += APPS }
            when (Marks.state) {
                Marks.State.LOCKED -> Empty(Icons.Lock, "Your bookmarks are locked", "They are in your vault, the same as on your computer.") {
                    Spacer(Modifier.height(18.dp))
                    Act("Unlock", kind = Kind.MAIN, onClick = onUnlock)
                }
                Marks.State.NONE -> Empty(Icons.Star, "Bookmarks need Promptly Passwords", "They are kept in your vault, where only you can read them, and are the same on all your devices.") {
                    Spacer(Modifier.height(18.dp))
                    Act("Set up Passwords", kind = Kind.MAIN, onClick = onSetUp)
                }
                else -> Unit
            }
            return@Room
        }
        if (at == null) Field(words, "Search your bookmarks", Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) { words = it }
        val found = remember(words, tree) { if (words.isBlank()) null else tree.find(words) }
        val list = if (at == null && found != null) found else tree.inside(at ?: MarkTree.BAR)
        LazyColumn(Modifier.weight(1f)) {
            if (at == null && found == null) item(key = APPS) {
                Line("Promptly", icon = Icons.Folder, text = "Your own apps", end = { Icon(Icons.ChevronRight, null, Modifier.size(18.dp), tint = look.muted) }) { path += APPS }
            }
            items(list, key = { it.id }) { m -> Row(m, Modifier.animateItem(), onOpen, onEdit) { path += m.id } }
            if (at == null && found == null) items(tree.roots(), key = { it }) { r ->
                Line(tree.name(r), icon = Icons.Folder, text = count(tree.inside(r).size), end = { Icon(Icons.ChevronRight, null, Modifier.size(18.dp), tint = look.muted) }) { path += r }
            }
            if (list.isEmpty()) item(key = "none") {
                if (found != null) Empty(Icons.Star, "Nothing found", "") else if (at != null) Empty(Icons.FolderOpen, "Nothing in here", "")
                else if (tree.empty) Empty(Icons.Star, "No bookmarks yet", "On a page, open the menu and tap Bookmark.")
            }
        }
    }
    if (naming) NameSheet("New folder", "") { name ->
        naming = false
        if (name != null) Marks.add(at ?: MarkTree.BAR, name, null)
    }
}

private fun count(n: Int) = if (n == 0) "Empty" else if (n == 1) "1 bookmark" else "$n bookmarks"

@Composable
private fun Row(m: Mark, modifier: Modifier, onOpen: (String) -> Unit, onEdit: (String) -> Unit, onFolder: () -> Unit) {
    val context = LocalContext.current
    if (m.folder) Line(
        m.title.ifEmpty { "Folder" }, modifier, Icons.Folder, count(Marks.tree.inside(m.id).size),
        end = {
            More { close ->
                val pages = Marks.tree.inside(m.id).filter { !it.folder }
                if (pages.size in 1..30) Item(if (pages.size == 1) "Open in a new tab" else "Open all ${pages.size} in tabs", Icons.Plus) { close(); pages.forEach { Browser.open(it.url, false, behind = true) }; Browser.screen?.say(if (pages.size == 1) "Opened in a new tab" else "Opened ${pages.size} tabs") }
                Item("Rename or move", Icons.Pencil) { close(); onEdit(m.id) }
                Item("Delete", Icons.Trash, look.danger) { close(); Marks.remove(m) }
            }
        }, onClick = onFolder,
    ) else Line(
        m.title.ifEmpty { Address.name(m.url) }, modifier, text = Address.name(m.url), lead = { SiteIcon(m.url, 22.dp) },
        end = {
            More { close ->
                Item("Open in a new tab", Icons.Plus) { close(); Browser.open(m.url, false, behind = true); Browser.screen?.say("Opened in a new tab") }
                Item("Open in a private tab", Icons.EyeOff) { close(); Browser.open(m.url, true); Browser.screen?.closeRooms() }
                Item("Edit", Icons.Pencil) { close(); onEdit(m.id) }
                Item("Copy link", Icons.Copy) { close(); Clips.copy(context, m.url) }
                Item("Delete", Icons.Trash, look.danger) { close(); Marks.remove(m) }
            }
        },
    ) { onOpen(m.url) }
}

/** The person's own Promptly apps. */
@Composable
private fun androidx.compose.foundation.layout.ColumnScope.Own() {
    val context = LocalContext.current
    var all by remember { mutableStateOf<List<PromptlyApps.One>>(emptyList()) }
    LaunchedEffect(Unit) { Browser.io { PromptlyApps.all(context).let { Browser.ui { all = it } } } }
    LazyColumn(Modifier.weight(1f)) {
        items(all, key = { it.name }) { a -> Line(a.name, lead = { if (a.icon != null) Image(a.icon.asImageBitmap(), null, Modifier.size(28.dp)) else Tile(a.name, 28.dp) }) { a.open(context) } }
    }
}

@Composable
private fun NameSheet(title: String, first: String, onDone: (String?) -> Unit) {
    var name by remember { mutableStateOf(first) }
    BottomSheet({ onDone(null) }) { _ ->
        Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
            Words(title, Type.head)
            Spacer(Modifier.height(14.dp))
            Field(name, "Name") { name = it }
            Spacer(Modifier.height(16.dp))
            Act("Save", Modifier.fillMaxWidth(), Kind.MAIN, name.isNotBlank()) { onDone(name.trim()) }
        }
    }
}

/** One bookmark or folder: its name, address and place. */
@Composable
fun StarSheet(id: String, onClose: () -> Unit) {
    val m = Marks.tree[id]
    if (m == null) return LaunchedEffect(Unit) { onClose() }
    BottomSheet(onClose) { close ->
        var title by remember { mutableStateOf(m.title) }
        var url by remember { mutableStateOf(m.url) }
        var folder by remember { mutableStateOf(m.parent) }
        var picking by remember { mutableStateOf(false) }
        val good = m.folder || Address.ordinary(url.trim())
        Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
            Words(if (m.folder) "Folder" else "Bookmark", Type.head)
            Spacer(Modifier.height(14.dp))
            Field(title, "Name") { title = it }
            if (!m.folder) {
                Spacer(Modifier.height(10.dp))
                Field(url, "Address") { url = it }
                if (!good) Words("It has to begin with https:// or http://", Type.small, Modifier.padding(top = 6.dp), look.danger)
            }
        }
        Box {
            Line(Marks.tree.name(folder), icon = Icons.Folder, text = "In this folder", end = { Icon(Icons.ChevronDown, null, Modifier.size(18.dp), tint = look.muted) }) { picking = true }
            DropdownMenu(picking, { picking = false }, Modifier.heightIn(max = 360.dp), containerColor = look.surface) {
                for ((f, deep) in Marks.tree.folders(m.id.takeIf { m.folder })) Item("   ".repeat(deep) + Marks.tree.name(f), if (f == folder) Icons.Check else Icons.Folder) { picking = false; folder = f }
            }
        }
        HorizontalDivider(Modifier.padding(vertical = 6.dp), color = look.line)
        Row(Modifier.padding(horizontal = 20.dp, vertical = 6.dp)) {
            Act("Delete", Modifier.weight(1f), Kind.RISK) { close(); Marks.remove(m) }
            Spacer(Modifier.size(8.dp))
            Act("Save", Modifier.weight(1f), Kind.MAIN, good) {
                close()
                if (!m.folder) Browser.settings.markFolder = folder
                Marks.edit(m, title.trim(), if (m.folder) null else url.trim(), folder)
            }
        }
    }
}
