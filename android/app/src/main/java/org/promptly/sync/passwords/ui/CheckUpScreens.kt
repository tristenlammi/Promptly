// The check-up: one list, worst first, each login once. It's worked out on this phone and runs by
// itself; what's left to do is a minute per login.
package org.promptly.sync.passwords.ui

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.promptly.sync.look.Tokens
import org.promptly.sync.passwords.ChangeQueue
import org.promptly.sync.passwords.Links
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.CheckUp
import org.promptly.sync.passwords.core.Generator
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.ItemBody
import org.promptly.sync.passwords.core.PasswordChange
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.SiteDirectory
import org.promptly.sync.talk.calm

private var directory: SiteDirectory? = null

/** Which sites offer codes and passkeys. The list is the server's own copy, the same for everyone;
 *  what's in the vault is compared with it here. */
@Composable
private fun rememberBetter(): CheckUp.Better? {
    val desk = desk
    var dir by remember { mutableStateOf(directory) }
    LaunchedEffect(Unit) {
        if (dir == null) dir = withContext(Dispatchers.IO) { runCatching { desk.client.api.directory() }.getOrNull() }?.also { directory = it }
    }
    var out by remember { mutableStateOf<CheckUp.Better?>(null) }
    LaunchedEffect(desk.items, dir) { out = withContext(Dispatchers.Default) { CheckUp.better(desk.items.filter { !it.body.archived }, dir ?: SiteDirectory.EMPTY) } }
    return out
}

private fun names(items: List<Item>): String {
    val t = items.map { it.body.title }.distinct()
    return if (t.size > 3) "${t.take(2).joinToString(", ")} and ${t.size - 2} more" else Show.andList(t)
}

@Composable
internal fun CheckUpScreen(lock: @Composable () -> Unit, back: (() -> Unit)?) {
    val desk = desk
    val list = desk.toChange()
    val better = rememberBetter()
    var twice by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(desk.items) { twice = withContext(Dispatchers.Default) { runCatching { desk.client.duplicates().size }.getOrNull() } }
    if (list == null) return Page("Check-up", back, "check-up", end = { lock() }) { Working("Looking through your vault…") }
    val first = list.firstOrNull()
    Page(
        if (first == null) "Check-up" else "${list.size} ${if (list.size == 1) "password" else "passwords"} to change", back, "check-up",
        sub = if (first != null) "The worst is first. It takes about a minute each." else null, end = { lock() },
    ) {
        if (first != null) Button({ desk.change(list.map { it.item.id }) }, Modifier.fillMaxWidth().testTag("change-queue")) { Text("Start with ${first.item.body.title}", maxLines = 1, overflow = TextOverflow.Ellipsis) }
        MailAlertsPanel(desk.client, { desk.change(listOf(it.id)) }, { desk.go(Go.Entry(it)) })
        if (first != null) Lines(Modifier.animateContentSize(tween(if (calm()) 0 else Tokens.MOTION_SLOW)).testTag("to-change")) {
            list.forEachIndexed { n, f ->
                key(f.item.id) {
                    val waiting = f.item.body.str("pendingPassword") != null
                    LineRow(f.item.body.title, Modifier.testTag("to-change-${f.item.body.title}"), detail = if (waiting) "A new one is waiting" else CheckUp.reasonText(f), first = n == 0, lead = { EntryTile(f.item) }, end = {
                        OutlinedButton({ desk.change(listOf(f.item.id)) }, Modifier.padding(end = 6.dp).testTag("health-change-${f.item.body.title}")) { Text(if (waiting) "Finish" else "Change it") }
                    }) { desk.go(Go.Entry(f.item.id)) }
                }
            }
        } else Big(Marks.Check, "Nothing to change", if (desk.items.none { !it.body.str("password").isNullOrEmpty() }) "Once you've saved some logins, the ones to change are here." else if (desk.checkNote?.at != null) "Every password is strong, different, and in no known leak." else "Every password is strong and different.", Modifier.testTag("all-good"))

        if (better != null && (better.passkeys.isNotEmpty() || better.codes.isNotEmpty() || better.http.isNotEmpty())) {
            Section("Easier and safer, when you have time")
            Lines {
                var top = true
                @Composable
                fun row(some: Boolean, title: () -> String, detail: String, icon: ImageVector, tag: String) {
                    if (!some) return
                    LineRow(title(), Modifier.testTag(tag), icon, detail, first = top) { desk.go(Go.Better) }
                    top = false
                }
                row(better.passkeys.isNotEmpty(), { "${names(better.passkeys)} can use a passkey" }, "Then there's no password to type or steal", Marks.Finger, "better-passkeys")
                row(better.codes.isNotEmpty(), { "${names(better.codes.map { it.first })} can ask for a code too" }, "A second lock on the ones that matter", Marks.Timer, "better-codes")
                row(better.http.isNotEmpty(), { "${names(better.http)} ${if (better.http.size == 1) "has" else "have"} an open address" }, "Saved with http, so others on the way can read along", Marks.Globe, "better-http")
            }
        }
        Section("Also looked at")
        Lines { LineRow("Saved twice", Modifier.testTag("open-duplicates"), Marks.Copy, value = twice?.let { if (it == 0) "None" else "$it" }, first = true) { desk.go(Go.Duplicates) } }
        SurvivalPanel(desk.client) { desk.go(Go.ExportNow) }

        Section("How it's checked")
        Lines {
            var leaks by remember { mutableStateOf(Pw.prefs.leakCheck) }
            var today by remember { mutableStateOf(Pw.prefs.healthOptIn) }
            SwitchRow("Look for my passwords in known leaks", leaks, "leak-check", "Sends the first five characters of a scrambled form of each one, never the password", first = true) {
                leaks = it
                Pw.prefs.leakCheck = it
                if (it) desk.lookOver(full = true)
            }
            SwitchRow("Show the number on my Today page", today, "health-optin", "Your server gets the count only, never any names") {
                today = it
                Pw.prefs.healthOptIn = it
                if (it) desk.tellToday() else desk.quietly { withSession(desk.client) { desk.client.api.deleteHealth() } }
            }
        }
        val wait = desk.checking
        val at = desk.checkNote?.at
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            Small(
                (if (wait != null) "Looked at ${wait.first} of ${wait.second}" else if (at != null) "Checked ${dayText(java.time.Instant.ofEpochMilli(at).toString())}, on this phone. New leaks are looked for every day, without sending your passwords anywhere." else "Checked on this phone.") +
                    if (Pw.prefs.leakCheck && desk.noLeaks) " The list of leaks couldn't be reached just now." else "",
                Modifier.weight(1f).padding(start = 4.dp).testTag("health-checked"),
            )
            TextButton({ desk.lookOver(full = true) }, Modifier.testTag("health-again"), wait == null) { Text("Check again") }
        }
    }
}

@Composable
internal fun BetterScreen() {
    val desk = desk
    val ctx = LocalContext.current
    val better = rememberBetter()
    var passkey by remember { mutableStateOf<Item?>(null) }

    @Composable
    fun list(items: List<Pair<Item, (() -> Unit)?>>) = Lines {
        items.forEachIndexed { n, (i, how) ->
            LineRow(i.body.title, detail = i.body.username, first = n == 0, lead = { EntryTile(i) }, end = { OutlinedButton(how ?: { desk.go(Go.Entry(i.id)) }, Modifier.padding(end = 6.dp)) { Text(if (how != null) "How" else "Open") } }) { desk.go(Go.Entry(i.id)) }
        }
    }
    Page("Easier and safer", { desk.back() }, "better", sub = "Nothing here is wrong. These make signing in quicker, or harder for someone else.") {
        if (better == null) return@Page Working("Looking…")
        if (better.passkeys.isNotEmpty()) {
            Section("Can use a passkey")
            Small("There's no password to type or steal then.", Modifier.padding(horizontal = 4.dp))
            list(better.passkeys.map { i -> i to { passkey = i } })
        }
        if (better.codes.isNotEmpty()) {
            Section("Can ask for a code too")
            Small("Turn it on at the site, then add the square it shows to the login here.", Modifier.padding(horizontal = 4.dp))
            list(better.codes.map { (i, doc) -> i to webUrl(doc)?.let { u -> { Links.open(ctx, u); Unit } } })
        }
        if (better.http.isNotEmpty()) {
            Section("Saved with an open address")
            Small("The address begins with http. If the site also works with https, change it here.", Modifier.padding(horizontal = 4.dp))
            list(better.http.map { it to null })
        }
        if (better.passkeys.isEmpty() && better.codes.isEmpty() && better.http.isEmpty()) Notice("Nothing left here.")
        Small("Which sites offer what: 2FA Directory by 2factorauth (2fa.directory) and Passkeys Directory by 2factorauth (passkeys.2fa.directory). Leaks: Have I Been Pwned.", Modifier.padding(horizontal = 4.dp).testTag("health-credit"))
    }
    passkey?.let { i ->
        val href = i.body.urls.firstNotNullOfOrNull { webUrl(it.url) }
        AlertDialog(
            { passkey = null }, { if (href != null) Button({ passkey = null; Links.open(ctx, href) }) { Text("Open ${i.body.title}") } }, Modifier.exposeTags(), { TextButton({ passkey = null }) { Text("Close") } }, { Text("A passkey for ${i.body.title}") },
            { Text("Open the site, sign in as you do now, and choose “Add a passkey” in its security settings. Promptly offers to keep it.") },
        )
    }
}

/** Same site, same username, saved twice. */
@Composable
internal fun DuplicatesScreen() {
    val desk = desk
    var groups by remember { mutableStateOf<List<List<Item>>?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(desk.items) { groups = withContext(Dispatchers.IO) { runCatching { desk.client.duplicates() }.getOrDefault(emptyList()) } }
    fun merge(list: List<List<Item>>) {
        busy = "Putting them together…"
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { withSession(desk.client) { for (g in list) desk.client.mergeDuplicates(g) { d, t -> busy = "Moving files: $d of $t MB" } } } }
            busy = null
            desk.reread()
            r.onSuccess { desk.say("Done. The others are in Recently deleted for 30 days.") }.onFailure { desk.say(errorText(it), bad = true) }
        }
    }
    Page("Saved twice", { desk.back() }, "duplicates", sub = "The same site and the same username. Merging keeps the newest and puts other passwords in its history, so nothing is lost.") {
        val g = groups
        if (g == null) Working("Looking…")
        else if (g.isEmpty()) Big(Marks.Check, "Nothing is saved twice", null)
        else {
            Lines {
                g.forEachIndexed { n, l ->
                    LineRow(l[0].body.title, Modifier.testTag("duplicate-${l[0].body.title}"), detail = "${l[0].body.username ?: "No username"}, ${l.size} times", first = n == 0, lead = { EntryTile(l[0]) }, end = {
                        OutlinedButton({ merge(listOf(l)) }, Modifier.padding(end = 6.dp).testTag("duplicate-merge"), busy == null) { Text("Merge") }
                    }) { desk.go(Go.Entry(l[0].id)) }
                }
            }
            if (g.size > 1) OutlinedButton({
                desk.question = Question("Merge all ${g.size}?", "For each, the newest stays and the others go to Recently deleted.", "Merge them") { merge(g) }
            }, Modifier.fillMaxWidth(), busy == null) { Text("Merge all") }
        }
        busy?.let { Box(Modifier.testTag("duplicate-busy")) { Working(it) } }
    }
}

// ---- A new password, one question at a time --------------------------------------------------------------

/** One password, with the site, at the person's pace, or a list of them one after another. It's never a
 *  bot: each step is someone's tap. The site opens in the browser, where Android's autofill can offer
 *  the old and the new password, and where it doesn't the two are here to copy. */
@Composable
internal fun ChangeScreen() {
    val desk = desk
    var at by remember { mutableIntStateOf(ChangeQueue.at) }
    var done by remember { mutableStateOf<String?>(null) }
    val ids = ChangeQueue.ids
    fun leave() {
        ChangeQueue.clear()
        desk.back()
    }
    fun next() {
        done = null
        at += 1
        // Past the last one it leaves by itself, below. Once: twice would skip the page it was opened from.
        ChangeQueue.at = at
    }
    if (at >= ids.size) {
        LaunchedEffect(Unit) { leave() }
        return
    }
    done?.let { title ->
        val then = ids.drop(at + 1).firstNotNullOfOrNull { desk.client.get(it) }
        return Page("New password", { next(); if (at < ids.size) leave() }, "change-done") {
            Big(Marks.Check, "$title is safe", if (then == null) "The old password is in its history, just in case." else null)
            if (then != null) {
                Button({ next() }, Modifier.fillMaxWidth().testTag("change-next")) { Text("Next: ${then.body.title}", maxLines = 1, overflow = TextOverflow.Ellipsis) }
                TextButton({ leave() }, Modifier.fillMaxWidth().testTag("change-close")) { Text("That's enough for now") }
            } else Button({ leave() }, Modifier.fillMaxWidth().testTag("change-close")) { Text("Done") }
        }
    }
    key(ids[at]) { ChangeOne(ids[at], ids.size > 1, { done = it }, { next() }, { leave() }) }
}

@Composable
private fun ChangeOne(id: String, more: Boolean, onDone: (String) -> Unit, onNext: () -> Unit, onClose: () -> Unit) {
    val desk = desk
    val client = desk.client
    val ctx = LocalContext.current
    val item = remember(desk.everything) { client.get(id) }
    // A vault that's loading holds nothing for a moment, and a locked one nothing at all. Only what's
    // in the store says a login's really gone, or the queue would be lost to the moment (A56).
    val stored = remember(desk.everything) { runCatching { client.store.getItem(id) }.getOrNull() }
    if (!Pw.unlocked || (item == null && stored != null && !stored.deleted && !stored.purged)) return Page("New password", onClose) { Working("Looking…") }
    if (item == null || item.deleted || !client.canEdit(item.vaultId)) {
        LaunchedEffect(Unit) { onNext() }
        return
    }
    var passed by remember { mutableStateOf(desk.mayShow(item)) }
    if (!passed) {
        LaunchedEffect(Unit) { desk.guard(item) { passed = true } }
        return Page("New password", onClose) { Small("This one asks for your vault password first.") }
    }
    val pending = item.body.str("pendingPassword")
    // Back from the site, or begun another day: straight to the question.
    var asked by remember { mutableStateOf(pending != null) }
    var touched by remember { mutableStateOf(pending != null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val url = remember(item.body.urls) { PasswordChange.changePageUrl(item.body) }
    val host = Show.siteOf(item)
    val found = desk.toChange()?.firstOrNull { it.item.id == id }

    fun save(change: (ItemBody) -> ItemBody, done: () -> Unit = {}) {
        busy = true
        error = null
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { client.update(id, change(client.get(id)?.body ?: throw IllegalStateException("That login's gone."))) } }
            busy = false
            r.onSuccess {
                desk.reread()
                desk.sync()
                done()
            }.onFailure { error = errorText(it) }
        }
    }
    // Saved before anything else happens, so a failed change can't lose it.
    LaunchedEffect(Unit) { if (pending == null) save({ PasswordChange.withPending(it, Generator.forSite(host)) }) }

    // Nothing has been done with the new one yet, so nothing has to wait for an answer.
    fun notNow() {
        if (!touched && client.get(id)?.body?.str("pendingPassword") != null) save({ it.with("pendingPassword" to null) }, onClose) else onClose()
    }
    fun copyNew() {
        touched = true
        desk.copyText("New password", pending ?: return)
    }
    Page("New password", { notNow() }, "change-flow") {
        if (!asked) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                EntryTile(item)
                Column {
                    Text(item.body.title, Modifier.testTag("change-title"), fontWeight = FontWeight.SemiBold)
                    if (found != null) Small(CheckUp.reasonText(found))
                }
            }
            Lines {
                Column(Modifier.padding(16.dp), Arrangement.spacedBy(4.dp)) {
                    SensitiveWhile(true)
                    Small("New password, already saved here")
                    Text(if (pending == null) AnnotatedString("…") else coloured(pending), Modifier.testTag("change-waiting"), fontSize = 17.sp)
                }
            }
            Small("Sign in there as you do now, find where to change the password, and paste this one. If Passwords fills in for you on this phone, tap the password box there: it offers the old one and the new one.", Modifier.padding(horizontal = 4.dp).testTag("change-note"))
            Button({
                copyNew()
                asked = true
                if (url != null) Links.open(ctx, url)
            }, Modifier.fillMaxWidth().testTag("change-open"), pending != null) { Text(if (url != null) "Copy it and open $host" else "Copy it", maxLines = 1, overflow = TextOverflow.Ellipsis) }
            TextButton({ notNow() }, Modifier.fillMaxWidth().testTag("change-later")) { Text("Not now") }
        } else {
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
                EntryTile(item, 56.dp)
                Text("Did ${item.body.title} take the new password?", Modifier.testTag("change-asked").semantics { heading() }, style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
                Small("Both are kept until you say so.")
            }
            Lines {
                val old = item.body.password
                if (!old.isNullOrEmpty()) HiddenRow("The old one", old, "change-current", "Old password")
                if (pending != null) HiddenRow("The new one", pending, "change-new", "New password", old.isNullOrEmpty())
            }
            Button({ save(PasswordChange::commit) { desk.lookOver(after = 300); onDone(item.body.title) } }, Modifier.fillMaxWidth().testTag("change-yes"), !busy) { Text("Yes, it's changed") }
            OutlinedButton({ save(PasswordChange::drop) { desk.say("${item.body.title} keeps its old password"); onNext() } }, Modifier.fillMaxWidth().testTag("change-no"), !busy) { Text("No, keep the old one") }
            if (url != null) TextButton({ Links.open(ctx, url) }, Modifier.fillMaxWidth()) { Text("Open $host again", maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        error?.let { ErrorCard(it) }
        if (more) TextButton(onNext, Modifier.fillMaxWidth().testTag("change-skip"), !busy) { Text("Skip this one") }
    }
}
