// Who may use one entry, whether it's really them, a link that opens once, and what taking somebody
// off can't do. The words are the web vault's (Sheets.tsx).
package org.promptly.sync.passwords.ui

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.ItemBody
import org.promptly.sync.passwords.core.KeyChangedError
import org.promptly.sync.passwords.core.Person
import org.promptly.sync.passwords.core.SecureSend
import org.promptly.sync.passwords.core.Show

/** Before the first thing goes to somebody: whether it's really them. The server hands out the
 *  keys, so only the two people can tell. */
@Composable
internal fun SameWords(person: Person, why: String = "", onLater: (() -> Unit)? = null, onDone: () -> Unit) {
    val desk = desk
    val scope = rememberCoroutineScope()
    var words by remember(person.id) { mutableStateOf<List<String>?>(null) }
    var error by remember(person.id) { mutableStateOf<String?>(null) }
    var busy by remember(person.id) { mutableStateOf(false) }
    LaunchedEffect(person.id) {
        withContext(Dispatchers.IO) { runCatching { withSession(desk.client) { desk.client.identityWordsFor(person.id) } } }.onSuccess { words = it }.onFailure { error = errorText(it) }
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Ask ${person.username} to open Family on their screen and read out their safety words. If they're the same as these, it's really ${person.username}.${if (why.isEmpty()) "" else " $why"}")
        val w = words
        if (error != null) ErrorCard(error!!) else if (w == null) Working("Looking…") else WordsBox(w, "their-words")
        Button({
            busy = true
            scope.launch {
                val r = withContext(Dispatchers.IO) { runCatching { desk.client.markVerified(person.id, w!!) } }
                busy = false
                r.onSuccess { onDone() }.onFailure { error = errorText(it) }
            }
        }, Modifier.fillMaxWidth().testTag("words-same"), !w.isNullOrEmpty() && !busy) { Text("They're the same") }
        if (onLater != null) TextButton(onLater, Modifier.fillMaxWidth().testTag("words-later"), !busy) { Text("Do this later") }
        Small("If they're different, stop. Somebody may be pretending to be ${person.username}.", Modifier.padding(horizontal = 4.dp))
    }
}

@Composable
internal fun KeyWarning(e: KeyChangedError, onUse: () -> Unit) {
    val desk = desk
    val scope = rememberCoroutineScope()
    Card(Modifier.fillMaxWidth().testTag("key-changed"), Tone.Danger) {
        Column(Modifier.padding(16.dp), Arrangement.spacedBy(10.dp)) {
            Text("${e.username.ifEmpty { "This person" }}'s keys aren't the ones you saw before. They may have started their vault again, or something may be wrong with the server. Ask them before going on.")
            OutlinedButton({
                scope.launch {
                    withContext(Dispatchers.IO) { runCatching { withSession(desk.client) { desk.client.acceptChangedKey(e.userId) } } }.onSuccess { onUse() }.onFailure { desk.say(errorText(it), bad = true) }
                }
            }, Modifier.testTag("accept-key")) { Text("I've asked, use the new keys") }
        }
    }
}

/** What came of sharing: where the entry is now, or what stands in the way. */
@Stable
internal class Sharing(private val desk: Desk) {
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
    var changedKey by mutableStateOf<KeyChangedError?>(null)

    fun share(item: Item, ids: List<String>, done: (Item) -> Unit) {
        if (busy) return
        busy = true
        error = null
        changedKey = null
        desk.scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { withSession(desk.client) { desk.client.shareItem(item.id, ids) } } }
            r.onSuccess {
                desk.moved(item.id, it.id)
                desk.reread()
                desk.loadPeople()
            }
            busy = false
            r.onSuccess(done).onFailure { if (it is KeyChangedError) changedKey = it else error = errorText(it) }
        }
    }
}

internal fun hasSecretToChange(b: ItemBody) = !b.password.isNullOrEmpty() || !b.str("wifiPassword").isNullOrEmpty()

/** Somebody was taken off: what that can't do. Asked by the desk: the entry has moved to another
 *  vault by now, and its page with it. */
internal fun Desk.changeToo(item: Item, names: List<String>) {
    val login = item.body.kind == "login"
    question = Question(
        "Change the password too",
        "${Show.andList(names)} can't open ${item.body.title} here any more. But ${if (names.size > 1) "they" else names[0]} may have seen the password, or remember it. Only a new one keeps them out.",
        if (login) "Change it now" else "Okay", if (login) "Later" else null,
    ) { if (login) change(listOf(item.id)) }
}

@Composable
internal fun ShareScreen(item: Item, onBack: () -> Unit, onOnce: () -> Unit) {
    val desk = desk
    val sharing = remember { Sharing(desk) }
    val before = desk.inVault(item.vaultId)
    val ready = desk.ready.sortedWith(compareBy({ !it.home }, { it.username.lowercase() }))
    val home = ready.filter { it.home }.map { it.id }
    val without = desk.people.filter { !it.hasVault && it.home }
    var picked by remember { mutableStateOf<Set<String>?>(null) }
    val was = before.map { it.id }.toSet()
    val on = picked ?: was
    var ask by remember { mutableStateOf<List<Person>>(emptyList()) }
    LaunchedEffect(Unit) { desk.loadPeople() }
    val nameOf = { id: String -> ready.firstOrNull { it.id == id }?.username ?: before.firstOrNull { it.id == id }?.name ?: "them" }

    fun go(checked: Boolean = false) {
        val strangers = ready.filter { it.id in on && it.id !in was && !desk.client.isVerified(it.id) }
        if (!checked && strangers.isNotEmpty()) {
            ask = strangers
            return
        }
        ask = emptyList()
        val off = before.filter { it.id !in on }.map { it.name }
        sharing.share(item, on.toList()) { moved ->
            if (off.isNotEmpty() && hasSecretToChange(item.body)) {
                onBack()
                desk.changeToo(moved, off)
            } else {
                desk.say(if (on.isEmpty()) "Only you can use ${item.body.title} now" else "${item.body.title} shared with ${Show.andList(on.map(nameOf))}")
                onBack()
            }
        }
    }
    ask.firstOrNull()?.let { p ->
        val next = { if (ask.size > 1) ask = ask.drop(1) else go(true) }
        Page("Is it really ${p.username}?", { ask = emptyList() }, "same-words") {
            SameWords(p, onLater = next, onDone = next)
        }
        return
    }
    Page("Who can use it", onBack, "share-sheet", sub = item.body.title) {
        if (ready.isEmpty()) Notice("Nobody else on this Promptly has set up Passwords yet. Once they have, you can share this with them here.")
        else Lines(Modifier.testTag("share-people")) {
            if (home.size > 1) SwitchRow("Everyone at home", home.all { it in on }, "share-home", first = true, lead = { Icon(Marks.People, null, Modifier.size(30.dp).padding(5.dp), tint = ink.textMuted) }) { v -> picked = if (v) on + home else on - home.toSet() }
            ready.forEachIndexed { n, p ->
                val waiting = before.firstOrNull { it.id == p.id }?.yes == false
                SwitchRow(p.username, p.id in on, "share-${p.username}", if (waiting) "Hasn't said yes to it yet" else null, first = n == 0 && home.size < 2, lead = { FaceOf(p.username) }) { v -> picked = if (v) on + p.id else on - p.id }
            }
        }
        if (without.isNotEmpty() && ready.isNotEmpty()) Small("${Show.andList(without.map { it.username })} ${if (without.size > 1) "haven't" else "hasn't"} set up Passwords yet.", Modifier.padding(horizontal = 4.dp))
        Small("Whoever you add can see and use it on their own devices, with its note, files and earlier passwords. Your server still can't read it. If you take someone off, change the password too: they may remember it.", Modifier.padding(horizontal = 4.dp))
        sharing.changedKey?.let { KeyWarning(it) { go(true) } }
        sharing.error?.let { ErrorCard(it) }
        if (ready.isNotEmpty()) Button({ go() }, Modifier.fillMaxWidth().testTag("share-save"), on != was && !sharing.busy) { Text(if (sharing.busy) "Sharing…" else "Save") }
        TextButton(onOnce, Modifier.fillMaxWidth().testTag("share-once")) {
            Icon(Marks.Send, null, Modifier.size(18.dp))
            Text("Send it once to someone else")
        }
    }
}

/** The people round a tile, for the second layout: a tap shares it, another takes it back. */
@Composable
internal fun WhoFaces(item: Item, onMore: () -> Unit, onOnce: () -> Unit) {
    val desk = desk
    val sharing = remember { Sharing(desk) }
    val before = desk.inVault(item.vaultId)
    val was = before.map { it.id }.toSet()
    val all = desk.ready.sortedWith(compareBy({ !it.home }, { it.username.lowercase() }))
    val shown = all.filter { it.home || it.id in was }.ifEmpty { all }.take(6)
    var last by remember { mutableStateOf(was) }
    var ask by remember { mutableStateOf<Person?>(null) }

    fun set(ids: Set<String>) {
        last = ids
        val off = before.filter { it.id !in ids }.map { it.name }
        sharing.share(item, ids.toList()) { moved ->
            if (off.isNotEmpty() && hasSecretToChange(item.body)) desk.changeToo(moved, off)
            else {
                val names = desk.ready.filter { it.id in ids }.map { it.username }
                desk.say(if (names.isEmpty()) "Only you can use ${item.body.title} now" else "${Show.andList(names)} can use ${item.body.title} now", Offer("Undo") { sharing.share(moved, was.toList()) { desk.said = null } })
            }
        }
    }
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterHorizontally) {
        Small(if (sharing.busy) "Sharing…" else if (was.isEmpty()) (if (shown.isEmpty()) "Only you can use this." else "Only you can use this. Tap someone to share it.") else if (desk.everyoneHome(was)) "Everyone at home can use this" else "${Show.andList(before.map { it.name })} can use this", Modifier.testTag("who"))
        Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(6.dp)) {
            shown.forEach { p ->
                val on = p.id in was
                Column(
                    Modifier.clip(RoundedCornerShape(14.dp)).toggleable(on, !sharing.busy, Role.Checkbox) {
                        if (on) set(was - p.id) else if (desk.client.isVerified(p.id)) set(was + p.id) else ask = p
                    }.testTag("face-${p.username}").padding(8.dp),
                    Arrangement.spacedBy(5.dp), Alignment.CenterHorizontally,
                ) {
                    Box(contentAlignment = Alignment.BottomEnd) {
                        Box(Modifier.alpha(if (on) 1f else 0.55f)) { FaceOf(p.username, 44.dp) }
                        if (on) Box(Modifier.size(18.dp).clip(CircleShape).background(ink.successInk), contentAlignment = Alignment.Center) { Icon(Marks.Check, null, Modifier.size(12.dp), tint = ink.sheet) }
                    }
                    Text(p.username, fontSize = 12.5.sp, maxLines = 1)
                }
            }
            if (all.size > shown.size) RoundOne(Marks.Plus, "More", "share-more", onMore)
            RoundOne(Marks.Send, "Once", "share-once", onOnce)
        }
        sharing.changedKey?.let { KeyWarning(it) { set(last) } }
        sharing.error?.let { ErrorCard(it) }
    }
    ask?.let { p ->
        AlertDialog({ ask = null }, {}, Modifier.exposeTags(), title = { Text("Is it really ${p.username}?") }, text = {
            val go = { ask = null; set(was + p.id) }
            SameWords(p, onLater = go, onDone = go)
        })
    }
}

@Composable
private fun RoundOne(icon: ImageVector, name: String, tag: String, onClick: () -> Unit) =
    Column(Modifier.clip(RoundedCornerShape(14.dp)).clickable(role = Role.Button, onClick = onClick).testTag(tag).padding(8.dp), Arrangement.spacedBy(5.dp), Alignment.CenterHorizontally) {
        Box(Modifier.size(44.dp).clip(CircleShape).background(ink.well), contentAlignment = Alignment.Center) { Icon(icon, null, Modifier.size(20.dp), tint = ink.textMuted) }
        Text(name, fontSize = 12.5.sp)
    }

// ---- A link that opens once ------------------------------------------------------------------------

@Composable
internal fun OnceScreen(item: Item, onBack: () -> Unit) {
    val desk = desk
    var link by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val share = rememberSharer()

    fun make() {
        busy = true
        error = null
        scope.launch {
            val r = withContext(Dispatchers.IO) {
                runCatching {
                    val now = desk.client.get(item.id) ?: item
                    val lines = Show.linesOf(now).filter { !it.code }.map { if (it.long) "${it.label}:\n${it.value}" else "${it.label}: ${it.value}" }
                    val url = now.body.urls.firstOrNull { it.url.isNotEmpty() }?.url
                    val made = withSession(desk.client) { SecureSend.create(desk.client.api, SecureSend.textPayload(now.body.title, (lines + listOfNotNull(url?.let { "Website: $it" })).joinToString("\n")), 1, 1, null) }
                    desk.client.recordSend(now.body.title, made.link, made.id)
                    made.link
                }
            }
            busy = false
            r.onSuccess {
                link = it
                desk.reread()
                desk.copyText("Link", it)
            }.onFailure { error = errorText(it) }
        }
    }
    Page("Send it once", onBack, "once-sheet") {
        Text("Anyone with this link can open ${item.body.title} one time, until tomorrow. Then it's gone.")
        val l = link
        if (l == null) Button({ make() }, Modifier.fillMaxWidth().testTag("once-make"), !busy) { Text(if (busy) "Making it…" else "Copy the link") }
        else {
            SensitiveWhile(true)
            Lines { Text(l, Modifier.padding(16.dp).testTag("send-link"), fontFamily = FontFamily.Monospace, fontSize = 13.sp) }
            Button({ share(l) }, Modifier.fillMaxWidth().testTag("once-share")) { Text("Send it now") }
            OutlinedButton({ desk.copyText("Link", l) }, Modifier.fillMaxWidth()) { Text("Copy the link again") }
            Small("Send it in a message only they read. Whoever opens it first is the one who sees it.", Modifier.padding(horizontal = 4.dp))
        }
        error?.let { ErrorCard(it) }
    }
}

/** Hands a link to whichever app they pick. */
@Composable
internal fun rememberSharer(): (String) -> Unit {
    val ctx = LocalContext.current
    return remember(ctx) { { text: String -> runCatching { ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null)) } } }
}
