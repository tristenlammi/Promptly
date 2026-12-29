// Family: who shares what with you, your trusted person, and the shared vaults behind it. Whoever
// you share with is chosen from the people on this Promptly. Their keys come from the server, so
// safety words are compared to be sure it's really them.
package org.promptly.sync.passwords.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.promptly.sync.passwords.core.HelpAsked
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.KeyChangedError
import org.promptly.sync.passwords.core.MemberOut
import org.promptly.sync.passwords.core.Person
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.TrustedRow
import org.promptly.sync.passwords.core.VaultClient

private const val SHOWN = 6

val ROLE_TEXT = linkedMapOf("view" to "Can look", "fill" to "Can fill it in, not see it", "edit" to "Can change things", "manage" to "Can manage it")

/** A card about somebody: their face, what it's about, and what to do. */
@Composable
private fun About(id: String, name: String, title: String, tag: String, tone: Tone = Tone.Card, end: (@Composable () -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    Card(Modifier.fillMaxWidth().testTag(tag), tone) {
        Column(Modifier.padding(16.dp), Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                key(id) { FaceOf(name, 36.dp) }
                Text(title, Modifier.weight(1f).padding(start = 12.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
                end?.invoke()
            }
            content()
        }
    }
}

/** The trusted persons, on both sides. */
@Stable
internal class Trusted(private val desk: Desk) {
    var rows by mutableStateOf<List<TrustedRow>?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    val mine get() = rows.orEmpty().filter { it.ownerId == desk.client.userId }
    val theirs get() = rows.orEmpty().filter { it.personId == desk.client.userId }

    suspend fun load() {
        withContext(Dispatchers.IO) { runCatching { withSession(desk.client) { desk.client.trustedList() } } }.onSuccess {
            rows = it
            error = null
        }.onFailure { error = errorText(it) }
    }
}

@Composable
private fun rememberTrusted(): Trusted {
    val desk = desk
    val t = remember { Trusted(desk) }
    LaunchedEffect(desk.everything) { t.load() }
    return t
}

/** Said with names while they can be read at a glance. */
private fun notYet(who: List<String>) = "${if (who.size > 5) "${who.size} people here" else Show.andList(who)} ${if (who.size > 1) "haven't" else "hasn't"} set up Passwords yet."

@Composable
internal fun FamilyScreen(lock: @Composable () -> Unit, back: (() -> Unit)?) {
    val desk = desk
    val client = desk.client
    val trusted = rememberTrusted()
    var words by remember { mutableStateOf<List<String>>(emptyList()) }
    var adding by remember { mutableStateOf(false) }
    var everyone by rememberSaveable { mutableStateOf(false) }
    var person by remember { mutableStateOf<Person?>(null) }
    var making by remember { mutableStateOf<String?>(null) }
    // Each time somebody comes here, also when they're back before the last goodbye had faded.
    val here = Trail.place == Place.Family
    LaunchedEffect(here) {
        if (!here) return@LaunchedEffect
        words = withContext(Dispatchers.IO) { runCatching { client.myIdentityWords() }.getOrDefault(emptyList()) }
        desk.sync()
        desk.loadPeople()
    }
    if (adding) return AddSomeone { adding = false }
    person?.let { p -> return PersonScreen(p, trusted.mine.any { it.personId == p.id && it.state == "ready" }) { person = null } }

    val items = desk.items.filter { !it.body.archived }
    val count = { id: String -> items.count { i -> desk.inVault(i.vaultId).any { it.id == id } } }
    val without = desk.people.filter { !it.hasVault && it.home }
    val listed = desk.ready.sortedWith(compareBy({ count(it.id) == 0 }, { !it.home }, { it.username.lowercase() })).filter { p -> p.home || count(p.id) > 0 || trusted.mine.any { it.personId == p.id } }
    val shared = desk.vaults.filter { it.vault.kind == "shared" }
    val groups = shared.map { v -> Triple(v, desk.nameOf(v.vault.id), items.filter { it.vaultId == v.vault.id }) }
        // Made for sharing one login and empty again: nothing to see there. Shut because of new keys: KeyChanges says so.
        .filter { (it.third.isNotEmpty() || !client.isDirect(it.first.vault.id)) && it.first.vault.id !in desk.keysChanged }
        .sortedWith(compareBy({ it.second != "Everyone at home" }, { it.second.lowercase() }))

    Page("Family", back, "family", end = {
        TextButton({ adding = true }, Modifier.testTag("add-someone")) {
            Icon(Marks.AddPerson, null, Modifier.size(18.dp))
            Text("Add")
        }
        lock()
    }) {
        desk.help.forEach { HelpCard(it) }
        KeyChanges()
        desk.invited.forEach { key(it.vault.id) { Invitation(it) } }
        trusted.theirs.filter { it.state == "invited" }.forEach { TrustInvitation(it, trusted) }

        if (listed.isNotEmpty()) Lines(Modifier.testTag("family-people")) {
            val many = !everyone && listed.size > 8
            (if (many) listed.take(6) else listed).forEachIndexed { n, p ->
                val c = count(p.id)
                val helps = trusted.mine.any { it.personId == p.id && it.state == "ready" }
                LineRow(p.username, Modifier.testTag("person-${p.username}"), detail = if (c > 0) "$c shared with ${p.username}" else "Nothing shared yet", value = if (helps) "Trusted" else null, first = n == 0, lead = { FaceOf(p.username, 36.dp) }) { person = p }
            }
            if (many) LineRow("Show all ${listed.size} people", Modifier.testTag("people-all"), end = { Icon(Marks.Down, null, Modifier.padding(end = 8.dp).size(18.dp), tint = ink.textMuted) }) { everyone = true }
        } else Notice(if (desk.ready.isNotEmpty() || without.isNotEmpty()) "Share a login with somebody here: open it and tap Share." else "Nobody else here has set up Passwords yet. Once they have, you can share a login with a tap.")
        if (without.isNotEmpty()) Small(notYet(without.map { it.username }), Modifier.padding(horizontal = 4.dp))

        groups.forEach { (v, name, list) ->
            val named = !client.isDirect(v.vault.id)
            Row(Modifier.fillMaxWidth().testTag("shared-group"), verticalAlignment = Alignment.CenterVertically) {
                Section(if (named || name == "Everyone at home") name else "With $name", Modifier.weight(1f))
                if (named) TextButton({ desk.go(Go.SharedVault(v.vault.id)) }, Modifier.testTag("vault-$name")) { Text("Who can use it") }
            }
            if (list.isEmpty()) Notice("Nothing in it yet. Add something and choose $name under More choices.")
            else Lines {
                list.take(SHOWN).forEachIndexed { n, i -> LineRow(i.body.title, first = n == 0, lead = { EntryTile(i, 34.dp) }) { desk.go(Go.Entry(i.id)) } }
                if (list.size > SHOWN) LineRow("All ${list.size}") { desk.showVault(v.vault.id) }
            }
        }

        Lines {
            LineRow("Trusted person", Modifier.testTag("open-trusted"), Marks.Buoy, "Helps you back in if you forget your vault password", value = if (trusted.rows == null) null else trusted.mine.firstOrNull { it.state == "ready" }?.person ?: if (trusted.mine.isEmpty()) "Nobody yet" else "Not done yet", first = true) { desk.go(Go.Trusted) }
            LineRow("New shared vault", Modifier.testTag("new-vault"), Marks.Plus, "A place of its own for a lot of things, with who may do what") { making = if (shared.any { !client.isDirect(it.vault.id) }) "" else "Family" }
        }
        Section("Your safety words")
        Small("Somebody sharing with you for the first time sees these too. Read them out: the same words mean it's really you.", Modifier.padding(horizontal = 4.dp))
        WordsBox(words, "my-words")
    }
    making?.let { start ->
        NameDialog("New shared vault", start, "Name", "Make it", "new-vault-name", { making = null }, "For one login you don't need this: open it and tap Share. A shared vault is for many things together, where you say who may only look and who may change things. Your server can't read its name.") { name ->
            desk.act({ client.createSharedVault(name) }) { id ->
                desk.say("$name is there. Now say who can use it")
                desk.go(Go.SharedVault(id))
            }
        }
    }
}

@Composable
private fun AddSomeone(onBack: () -> Unit) {
    val desk = desk
    var who by remember { mutableStateOf<Person?>(null) }
    who?.let { p ->
        return Page("Is it really ${p.username}?", { who = null }, "same-words") {
            SameWords(p, onLater = onBack) {
                onBack()
                desk.say("Good. Open a login and tap Share to share it with ${p.username}", Offer("My vault") { desk.at(Place.Vault) })
            }
        }
    }
    Page("Add someone", onBack, "add-people", sub = "People with an account on your Promptly who have set up Passwords.") {
        val without = desk.people.filter { !it.hasVault && it.home }
        if (desk.ready.isEmpty()) Notice("Nobody yet. Ask them to open Passwords in their Promptly once and choose a vault password.")
        else Lines { desk.ready.sortedBy { it.username.lowercase() }.forEachIndexed { n, p -> LineRow(p.username, Modifier.testTag("add-${p.username}"), value = if (desk.client.isVerified(p.id)) "Checked" else null, first = n == 0, lead = { FaceOf(p.username) }) { who = p } } }
        if (without.isNotEmpty()) Small(notYet(without.map { it.username }), Modifier.padding(horizontal = 4.dp))
    }
}

@Composable
private fun PersonScreen(person: Person, helps: Boolean, onBack: () -> Unit) {
    val desk = desk
    var words by remember { mutableStateOf(false) }
    if (words) return Page("Is it really ${person.username}?", { words = false }, "same-words") { SameWords(person) { words = false; desk.say("Good, that's checked") } }
    val items = desk.items.filter { i -> !i.body.archived && desk.inVault(i.vaultId).any { it.id == person.id } }
    Page(person.username, onBack, "person-page") {
        if (items.isEmpty()) Notice("Nothing shared yet. Open a login and tap Share.")
        else Lines { items.forEachIndexed { n, i -> LineRow(i.body.title, first = n == 0, lead = { EntryTile(i, 34.dp) }) { onBack(); desk.go(Go.Entry(i.id)) } } }
        Lines {
            LineRow("Safety words", Modifier.testTag("person-words"), value = if (desk.client.isVerified(person.id)) "Checked" else "Not checked yet", first = true) { words = true }
            LineRow(if (helps) "Your trusted person" else "Make them my trusted person", detail = if (helps) null else "Can help you back in, and never sees your vault") { onBack(); desk.go(Go.Trusted) }
        }
    }
}

// ---- What others would like ---------------------------------------------------------------------------

/** Nobody's trusted yet at this point: the vault's name can't be read, and all that's shown is who
 *  the server says this is from, and the words to check that with them. */
@Composable
private fun Invitation(v: VaultClient.VaultInfo) {
    val desk = desk
    val client = desk.client
    val from = v.vault.grantedBy
    var info by remember { mutableStateOf<VaultClient.InviterInfo?>(null) }
    var words by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { if (from != null) info = withContext(Dispatchers.IO) { runCatching { withSession(client) { client.inviterInfo(from) } }.getOrNull() } }
    val i = info
    val odd = i != null && (i.twin || i.changed)
    val name = i?.username?.ifEmpty { null } ?: "Someone"
    About(from ?: "", name, "$name would like to share with you", "invitation", if (odd) Tone.Danger else Tone.Card) {
        Text(if (odd) "You know somebody called $name already, with other keys. This may not be who it says. Ask $name yourself before you say yes." else "Say yes once, and whatever $name shares with you shows up by itself.")
        if (words && i != null) {
            Text("Ask $name to open Family on their screen and read out their safety words. They should be:")
            WordsBox(i.words, "invite-words")
        }
        Flow {
            Button({
                desk.act({
                    if (odd && from != null) client.acceptChangedKey(from)
                    client.acceptVault(v.vault.id)
                }) {
                    desk.say("What $name shares with you is in your vault")
                    desk.scope.launch { desk.loadPeople() }
                }
            }, Modifier.testTag("invite-accept"), i != null && !desk.busy) { Text(if (odd) "I've asked, say yes" else "Yes") }
            OutlinedButton({ desk.act({ client.leaveVault(v.vault.id) }) { desk.say("You said no") } }, Modifier.testTag("invite-decline"), !desk.busy) { Text("No") }
            if (i != null && !words) TextButton({ words = true }, Modifier.testTag("invite-really")) { Text("Is it really $name?") }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Flow(content: @Composable () -> Unit) = FlowRow(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Arrangement.spacedBy(8.dp)) { content() }

/** Someone who shared with you has new keys. What they shared stays shut until you've looked. */
@Composable
private fun KeyChanges() {
    val desk = desk
    desk.keysChanged.values.distinctBy { it.userId }.forEach { e -> KeyWarning(e) { desk.sync { desk.scope.launch { desk.reread() } } } }
}

/** On the trusted person's side. Nothing of the other's vault is here, or ever comes here. */
@Composable
private fun HelpCard(h: HelpAsked) {
    val desk = desk
    val client = desk.client
    var comparing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun run(done: String, block: () -> Unit) = desk.act(block, { error = errorText(it) }) {
        comparing = false
        desk.say(done)
        desk.scope.launch { desk.listen() }
    }
    if (h.state == "given") return About(h.ownerId, h.owner, "${h.owner} can choose a new vault password now", "help-given") { Text("You're done. You never saw anything of ${h.owner}'s vault.") }
    val refuse = { run("${h.owner} isn't let in") { client.refuseHelp(h.id) } }
    About(h.ownerId, h.owner, "${h.owner} asks you to help them back in", "help-asked", Tone.Warn) {
        Text("From ${h.deviceName.ifEmpty { "a device" }}. Call ${h.owner} and ask whether it was really them. If it wasn't, say no. ${if (h.wait.over) "The wait is over." else "You can let them in ${momentText(java.time.Instant.ofEpochMilli(h.wait.opensAt).toString())}."}")
        if (h.wait.heardLate) Text("This phone only heard of it now, though it was asked days ago. Be extra sure that it's ${h.owner}.", fontWeight = FontWeight.Medium)
        if (!h.known) ErrorCard("You haven't said on this phone that you'd help ${h.owner}, so it can't.")
        if (!comparing) error?.let { ErrorCard(it) }
        Flow {
            if (h.wait.over && h.known) Button({ error = null; comparing = true }, Modifier.testTag("help-talk"), !desk.busy) { Text("I'm talking to ${h.owner}") }
            RiskButton({ refuse() }, Modifier.testTag("help-refuse"), !desk.busy) { Text("No, stop this") }
        }
    }
    if (comparing) AlertDialog({ comparing = false }, {}, Modifier.exposeTags(), title = { Text("Does ${h.owner} see these words?") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Ask ${h.owner} to read out the words on their screen, on the phone or beside you. A message isn't enough: somebody else could have written it.")
            WordsBox(h.words, "help-words")
            error?.let { ErrorCard(it) }
            Button({ run("${h.owner} can choose a new vault password now") { client.giveHelp(h.id, h.words) } }, Modifier.fillMaxWidth().testTag("help-give"), !desk.busy) { Text("They're the same, let ${h.owner} in") }
            RiskButton({ refuse() }, Modifier.fillMaxWidth().testTag("help-different"), !desk.busy) { Text("They're different, stop it") }
        }
    })
}

@Composable
private fun TrustInvitation(row: TrustedRow, trusted: Trusted) {
    val desk = desk
    var changed by remember { mutableStateOf<KeyChangedError?>(null) }
    fun run(done: String, block: () -> Unit) {
        changed = null
        desk.act(block, { if (it is KeyChangedError) changed = it else desk.say(errorText(it), bad = true) }) {
            desk.say(done)
            desk.scope.launch { trusted.load() }
        }
    }
    val yes = { run("You're ${row.owner}'s trusted person") { desk.client.trustedAccept(row) } }
    About(row.ownerId, row.owner, "${row.owner} would like you as their trusted person", "trust-invitation") {
        Text("If ${row.owner} forgets their vault password, you help them choose a new one. You never see anything in their vault, and there's nothing to do now but say yes.")
        changed?.let { KeyWarning(it) { yes() } }
        Flow {
            Button({ yes() }, Modifier.testTag("trust-yes"), !desk.busy) { Text("Yes") }
            OutlinedButton({ run("You said no") { desk.client.trustedEnd(row) } }, Modifier.testTag("trust-no"), !desk.busy) { Text("No") }
        }
    }
}

// ---- Your trusted person --------------------------------------------------------------------------------

@Composable
internal fun TrustedScreen() {
    val desk = desk
    val client = desk.client
    val trusted = rememberTrusted()
    var picking by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf<TrustedRow?>(null) }
    var changed by remember { mutableStateOf<KeyChangedError?>(null) }
    LaunchedEffect(Unit) { desk.loadPeople() }
    val mine = trusted.mine
    val free = desk.ready.filter { p -> mine.none { it.personId == p.id } }.sortedWith(compareBy({ !it.home }, { it.username.lowercase() }))

    fun invite(id: String, name: String) {
        changed = null
        desk.act({ client.trustedInvite(id) }, { if (it is KeyChangedError) changed = it else desk.say(errorText(it), bad = true) }) {
            picking = false
            desk.say("$name has been asked")
            desk.scope.launch { trusted.load() }
        }
    }
    fun end(r: TrustedRow) {
        val me = r.ownerId == client.userId
        desk.question = Question(
            if (me) "${r.person} isn't your trusted person any more?" else "Stop being ${r.owner}'s trusted person?",
            if (me) "They can't help you back in after this." else "You can't help ${r.owner} back in after this. They'll see that you stopped.", if (me) "Remove" else "Stop", danger = true,
        ) {
            desk.act({ client.trustedEnd(r) }) {
                desk.say(if (me) "${r.person} is removed" else "Done")
                desk.scope.launch { trusted.load() }
            }
        }
    }
    asking?.let { r ->
        return Page("Is it really ${r.person}?", { asking = null }, "same-words") {
            SameWords(Person(r.personId, r.person, true, false), "${r.person} is only ready to help you once you've done this.", { asking = null }) {
                asking = null
                desk.scope.launch {
                    withContext(Dispatchers.IO) { runCatching { withSession(client) { client.refreshTrusted() } } }
                    trusted.load()
                }
            }
        }
    }

    @Composable
    fun chooser() {
        if (free.isEmpty()) Notice("Nobody else here has set up Passwords yet. Your trusted person needs a vault of their own.")
        else Lines(Modifier.testTag("choose-trusted")) { free.forEachIndexed { n, p -> LineRow(p.username, Modifier.testTag("trust-${p.username}"), value = "Ask", first = n == 0, lead = { FaceOf(p.username) }) { invite(p.id, p.username) } } }
    }
    Page("Trusted person", { desk.back() }, "trusted", sub = "If you forget your vault password, they help you choose a new one. They never see your vault.") {
        trusted.error?.let { ErrorCard(it) }
        if (trusted.rows == null && trusted.error == null) Working("Looking…")
        if (trusted.rows != null && mine.isEmpty()) {
            Section("Who would you trust with that?")
            chooser()
        }
        changed?.let { e -> KeyWarning(e) { invite(e.userId, e.username) } }
        mine.forEach { r ->
            val old = r.state == "opened" || r.state == "ended"
            val verified = remember(trusted.rows) { client.isVerified(r.personId) }
            About(r.personId, r.person, r.person, "trusted-row", end = { MoreMenu("More for ${r.person}", listOf(Choice("Remove", "trusted-remove", Marks.Trash, danger = true) { end(r) }), "trusted-more") }) {
                if (old) {
                    Text("From before, ${r.person} can still read vaults that were opened to them. Removing them gives those vaults new keys. Change the passwords in them too.")
                    RiskButton({ end(r) }) { Text("Remove") }
                } else {
                    Text(
                        when {
                            r.state == "ready" -> "Everything's ready. ${r.person} can help you back in, 3 days after you ask."
                            r.state == "invited" -> "${r.person} hasn't said yes yet. They see it in Passwords, under Family."
                            verified -> "${r.person} said yes. This is finished as soon as this phone is online."
                            else -> "${r.person} said yes. Now make sure it's really ${r.person}."
                        },
                        Modifier.testTag("trusted-state"),
                    )
                    if (r.state != "ready" && !verified) {
                        val ask = { asking = r }
                        if (r.state == "accepted") Button(ask, Modifier.testTag("trusted-words")) { Text("Compare words") } else OutlinedButton(ask, Modifier.testTag("trusted-words")) { Text("Compare words") }
                    }
                }
            }
        }
        if (mine.isNotEmpty() && free.isNotEmpty()) {
            if (picking) chooser() else TextButton({ picking = true }) {
                Icon(Marks.AddPerson, null, Modifier.size(18.dp))
                Text("Add another")
            }
        }
        Section("How it goes")
        listOf(
            "You tap Forgot it on a device where you're signed in to Promptly, and ask them.",
            "All your devices tell you, and any of them can stop it, for 3 days. So nobody else can do this behind your back.",
            "Then you call each other and compare a few words, and you choose a new vault password.",
        ).forEachIndexed { n, t ->
            Row(Modifier.padding(horizontal = 4.dp), Arrangement.spacedBy(12.dp)) {
                Box(Modifier.size(26.dp).clip(CircleShape).background(ink.well), contentAlignment = Alignment.Center) { Text("${n + 1}", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                Text(t, Modifier.weight(1f))
            }
        }
        val helped = trusted.theirs.filter { it.state != "invited" }
        if (helped.isNotEmpty()) {
            Section("You help")
            Lines { helped.forEachIndexed { n, r -> LineRow(r.owner, first = n == 0, lead = { FaceOf(r.owner) }, end = { TextButton({ end(r) }) { Text("Stop") } }) } }
        }
        trusted.theirs.filter { it.state == "invited" }.forEach { TrustInvitation(it, trusted) }
    }
}

// ---- One shared vault -------------------------------------------------------------------------------------

@Composable
internal fun SharedVaultScreen(id: String) {
    val desk = desk
    val client = desk.client
    val v = desk.vaults.firstOrNull { it.vault.id == id }
    var members by remember { mutableStateOf<List<MemberOut>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var adding by remember { mutableStateOf(false) }
    var words by remember { mutableStateOf<MemberOut?>(null) }
    // Who the new key goes to, shown before it goes. Without somebody to remove it's only a new key.
    var removing by remember { mutableStateOf<Pair<MemberOut?, List<VaultClient.PlanEntry>>?>(null) }
    var toChange by remember { mutableStateOf<List<Item>?>(null) }
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(id, desk.everything, again) {
        withContext(Dispatchers.IO) { runCatching { withSession(client) { client.api.members(id) } } }.onSuccess {
            members = it
            error = null
        }.onFailure { error = errorText(it) }
    }
    if (v == null) return Page("Shared vault", { desk.back() }, "shared-vault") { if (desk.read) Notice("This isn't shared with you any more.") }
    val name = desk.nameOf(id)
    val manager = v.vault.role == "manage"
    toChange?.let { list ->
        return Page(if (list.isEmpty()) "Done" else "Change these passwords too", { toChange = null }, "to-change", sub = if (list.isEmpty()) "There was nothing with a password in it." else "They could read these. Change each one at its site when you can.") {
            if (list.isNotEmpty()) Lines {
                list.forEachIndexed { n, i ->
                    LineRow(i.body.title, Modifier.testTag("change-${i.body.title}"), first = n == 0, lead = { EntryTile(i, 34.dp) }, end = { if (i.body.kind == "login") OutlinedButton({ desk.change(listOf(i.id)) }, Modifier.padding(end = 6.dp)) { Text("Change it") } })
                }
            }
            OutlinedButton({ toChange = null }, Modifier.fillMaxWidth()) { Text(if (list.isEmpty()) "Okay" else "Later") }
        }
    }
    if (adding) return AddMember(id, members, { adding = false }) {
        adding = false
        again++
        desk.scope.launch { desk.loadPeople() }
    }
    words?.let { m -> return Page("Is it really ${m.username}?", { words = null }, "same-words") { SameWords(Person(m.userId, m.username, true, false)) { words = null; desk.say("Good, that's checked") } } }

    fun askRemove(m: MemberOut?) = desk.act({ client.rotationPlan(id, listOfNotNull(m?.userId)) }) { removing = m to it }
    fun leave(all: Boolean) {
        desk.question = Question(if (all) "Delete $name?" else "Leave $name?", if (all) "Everything in it goes, for everyone, and can't be brought back." else "You can't open what's in it after this.", if (all) "Delete it" else "Leave", danger = true) {
            desk.act({ if (all) client.deleteVault(id) else client.leaveVault(id) }) { desk.back() }
        }
    }
    Page(name, { desk.back() }, "shared-vault", sub = ROLE_TEXT[v.vault.role]?.replaceFirst("Can", "You can"), end = {
        MoreMenu("More for $name", listOfNotNull(Choice("Leave it", "leave-vault") { leave(false) }, if (manager) Choice("Delete it for everyone", "delete-vault", danger = true) { leave(true) } else null), "vault-more")
    }) {
        error?.let { ErrorCard(it) }
        client.keyChanges[id]?.let { e -> KeyWarning(e) { desk.sync { desk.scope.launch { desk.reread() } } } }
        if (manager && v.vault.rotateNeeded) Card(Modifier.fillMaxWidth(), Tone.Warn) {
            Column(Modifier.padding(16.dp), Arrangement.spacedBy(10.dp)) {
                Text("Somebody who could read this has gone, and it still has the key they knew. With a new one, they can't read anything new.")
                OutlinedButton({ askRemove(null) }, Modifier.testTag("rotate-needed")) { Text("Give it a new key") }
            }
        }
        Section("Who can use it")
        Lines {
            members.forEachIndexed { n, m ->
                val me = m.userId == client.userId
                val roles = if (manager) ROLE_TEXT.map { (r, t) -> Choice(t, "set-role-$r", checked = m.role == r) { desk.act({ client.api.setRole(id, m.userId, r) }) { again++ } } } else emptyList()
                LineRow(if (me) "${m.username}, you" else m.username, Modifier.testTag("member-${m.username}"), detail = (ROLE_TEXT[m.role] ?: m.role) + if (m.accepted) "" else ", hasn't said yes yet", first = n == 0, lead = { FaceOf(m.username, 36.dp) }, end = {
                    if (!me) MoreMenu("More for ${m.username}", roles + listOfNotNull(Choice("Safety words", "member-words", Marks.Key) { words = m }, if (manager) Choice("Take off", "member-remove", Marks.Close, danger = true) { askRemove(m) } else null), "member-role-${m.username}")
                })
            }
        }
        if (manager) OutlinedButton({ adding = true }, Modifier.testTag("add-person")) {
            Icon(Marks.Plus, null, Modifier.size(18.dp))
            Text("Add someone")
        }
        Lines {
            LineRow("What's in it", Modifier.testTag("vault-items"), first = true) { desk.showVault(id) }
            if (manager) VaultIconsRow(id, "icons-$name")
        }
    }
    removing?.let { (m, plan) ->
        AlertDialog(
            { removing = null },
            {
                Button({
                    removing = null
                    desk.act({ client.removeMembers(id, listOfNotNull(m?.userId), plan.filter { !it.known }.map { it.userId }) }) {
                        again++
                        if (m != null || it.isNotEmpty()) toChange = it
                    }
                }, Modifier.testTag("remove-yes")) { Text(if (m != null) "Take off" else "Give it a new key") }
            },
            Modifier.exposeTags(), { TextButton({ removing = null }) { Text("Cancel") } }, { Text(if (m != null) "Take ${m.username} off?" else "A new key") },
            {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Everything in it is locked again with a new key, on this phone. That can take a moment.")
                    if (m != null) Text("${m.username} may have copied or may remember what they could see. No new key changes that, so you get a list of passwords to change.")
                    Recipients(plan)
                }
            },
        )
    }
}

/** Who gets a say over which vaults show site icons. Off unless turned on, per vault. */
@Composable
internal fun VaultIconsRow(vaultId: String, tag: String, title: String = "Show the sites' own icons", first: Boolean = false) {
    val desk = desk
    SwitchRow(title, vaultId in desk.iconVaults, tag, "They're fetched through your server, which sees each site's name then", first) { on -> desk.act({ desk.client.setVaultIcons(vaultId, on) }) }
}

@Composable
private fun AddMember(vaultId: String, members: List<MemberOut>, onBack: () -> Unit, onAdded: () -> Unit) {
    val desk = desk
    var who by remember { mutableStateOf<Person?>(null) }
    var role by remember { mutableStateOf("view") }
    var checking by remember { mutableStateOf(false) }
    var changed by remember { mutableStateOf<KeyChangedError?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val free = desk.ready.filter { p -> members.none { it.userId == p.id } }
    fun add() {
        val p = who ?: return
        checking = false
        changed = null
        error = null
        desk.act({ desk.client.addMember(vaultId, p.id, role) }, { if (it is KeyChangedError) changed = it else error = errorText(it) }) {
            desk.say("${p.username} has been asked")
            onAdded()
        }
    }
    val p = who
    if (checking && p != null) return Page("Is it really ${p.username}?", { checking = false }, "same-words") { SameWords(p, onLater = { add() }) { add() } }
    Page("Add someone", onBack, "add-member") {
        if (free.isEmpty()) return@Page Notice("Everybody here who has set up Passwords is on it already.")
        Lines {
            // Once somebody is picked the others make way, so what's asked next is in sight. Another tap
            // on them brings the others back.
            (who?.let { listOf(it) } ?: free).forEachIndexed { n, x ->
                LineRow(x.username, Modifier.semantics { selected = who == x }.testTag("person-${x.username}"), first = n == 0, lead = { FaceOf(x.username) }, end = { Box(Modifier.size(40.dp), contentAlignment = Alignment.Center) { if (who == x) Icon(Marks.Check, null, Modifier.size(20.dp)) } }) { who = if (who == x) null else x }
            }
        }
        Pick("They", ROLE_TEXT.toList(), role, "add-role") { role = it }
        if (role == "fill") Small("That's a convenience, not a lock: their device holds the password to fill it in, so somebody determined could still get at it.", Modifier.padding(horizontal = 4.dp))
        changed?.let { KeyWarning(it) { add() } }
        error?.let { ErrorCard(it) }
        Button({ if (desk.client.isVerified(p!!.id)) add() else checking = true }, Modifier.fillMaxWidth().testTag("invite-person"), p != null && !desk.busy) { Text("Add ${p?.username ?: ""}".trim()) }
    }
}

/** Who gets the new key, shown before it goes. A server can add names to a list. */
@Composable
private fun Recipients(plan: List<VaultClient.PlanEntry>) {
    if (plan.isEmpty()) return Text("Only you will have the new key.", Modifier.testTag("recipients"))
    Column(Modifier.testTag("recipients")) {
        Text("The new key goes to you and:", fontWeight = FontWeight.Medium)
        plan.forEach { p ->
            val note = if (p.changed) " (their keys have changed, so this stops until you've checked)" else if (!p.known) " (you haven't shared with them before. Do you expect them here?)" else ""
            Text(p.username + note, Modifier.testTag("plan-${p.username}"))
        }
    }
}
