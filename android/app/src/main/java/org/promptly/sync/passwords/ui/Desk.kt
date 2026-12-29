// What the screens of an open vault share: what's in it, who shares it, what the check-up knows,
// copying with its answer at the bottom, and where the person is. Nothing here outlasts the lock but
// the place they were at, which is ids only.
package org.promptly.sync.passwords.ui

import android.os.SystemClock
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import org.promptly.sync.passwords.ChangeQueue
import org.promptly.sync.passwords.Clip
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.BackinMine
import org.promptly.sync.passwords.core.CheckUp
import org.promptly.sync.passwords.core.DeviceRequestOut
import org.promptly.sync.passwords.core.HelpAsked
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.ItemBody
import org.promptly.sync.passwords.core.KeyChangedError
import org.promptly.sync.passwords.core.OfflineError
import org.promptly.sync.passwords.core.Person
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.Totp
import org.promptly.sync.passwords.core.Uses
import org.promptly.sync.passwords.core.VaultClient

internal val LocalDesk = staticCompositionLocalOf<Desk> { error("no desk") }
internal val desk: Desk @Composable get() = LocalDesk.current

/** The four places, and what lies behind them. Only ids: this stays while the vault is locked. */
internal enum class Place(val label: String, val tag: String) { Vault("Vault", "tab-items"), Check("Check-up", "tab-check"), Family("Family", "tab-family"), Settings("Settings", "tab-more") }

internal sealed class Go {
    data class Entry(val id: String) : Go()
    data class Edit(val id: String? = null, val kind: String = "login", val url: String? = null, val title: String? = null, val folderId: String? = null, val vaultId: String? = null, val draft: Boolean = false, val username: String? = null, val note: String? = null) : Go()
    data class SharedVault(val id: String) : Go()
    data object Trusted : Go()
    data object Look : Go()
    data object Opening : Go()
    data object NewPassword : Go()
    data object LockedOut : Go()
    data object Protected : Go()
    data object Filling : Go()
    data object Tools : Go()
    data object Generator : Go()
    data object Travel : Go()
    data object Trash : Go()
    data object Devices : Go()
    data object Transfer : Go()
    data object Sends : Go()
    data object ExportNow : Go()
    data object Activity : Go()
    data object Duplicates : Go()
    data object Better : Go()
    data object Change : Go()
}

/** Where they were, for when the vault opens again. */
internal object Trail {
    var place by mutableStateOf(Place.Vault)
    val behind = mutableStateListOf<Go>()

    fun start() {
        place = Place.Vault
        behind.clear()
    }
}

/** What was half typed when the vault locked. Sealed with the vault's own key before that key goes. */
internal class Draft(val id: String?, val vaultId: String?, val body: ItemBody) {
    fun toJson(): JsonObject = JsonObject(mapOf("id" to JsonPrimitive(id), "vaultId" to JsonPrimitive(vaultId), "body" to JsonObject(body.fields)))

    companion object {
        fun from(e: JsonElement?): Draft? {
            val o = e as? JsonObject ?: return null
            val text = { k: String -> (o[k] as? JsonPrimitive)?.contentOrNull }
            return Draft(text("id"), text("vaultId"), ItemBody((o["body"] as? JsonObject)?.toMap() ?: return null))
        }

        /** What the open form holds now, or null when there's nothing worth keeping. */
        @Volatile
        var typing: Draft? = null
    }
}

internal class Said(val text: String, val bad: Boolean, val offer: Offer?, val at: Long = System.nanoTime())
internal class Offer(val label: String, val run: () -> Unit)
internal class Member(val id: String, val name: String, val yes: Boolean)

/** A question that has to be answered before anything goes on. */
internal class Question(val title: String, val text: String?, val yes: String, val no: String? = "Cancel", val danger: Boolean = false, val onNo: () -> Unit = {}, val onYes: () -> Unit)

@Stable
internal class Desk(val activity: PasswordsActivity, val client: VaultClient, val scope: CoroutineScope) {
    // ---- What's in it -------------------------------------------------------------------
    var items by mutableStateOf<List<Item>>(emptyList())
        private set
    var everything by mutableStateOf<List<Item>>(emptyList())
        private set
    var trashed by mutableIntStateOf(0)
        private set
    var vaults by mutableStateOf<List<VaultClient.VaultInfo>>(emptyList())
        private set
    /** Who has new keys: what they shared stays shut until this person has looked. */
    var keysChanged by mutableStateOf<Map<String, KeyChangedError>>(emptyMap())
        private set
    var invited by mutableStateOf<List<VaultClient.VaultInfo>>(emptyList())
        private set
    var iconVaults by mutableStateOf<Set<String>>(emptySet())
        private set
    var read by mutableStateOf(false)
        private set
    var wallet by mutableStateOf(false)
        private set
    var uses by mutableStateOf<Map<String, Uses.Use>>(emptyMap())
        private set
    var draft by mutableStateOf<Draft?>(null)

    fun fillOnly(vaultId: String) = !client.canReveal(vaultId)
    fun folders() = everything.filter { it.body.kind == "folder" }
    fun tags() = items.flatMap { it.body.tags }.distinct().sorted()

    /** Reads it all again, off the main thread. */
    suspend fun reread() {
        class Seen(val all: List<Item>, val trash: Int, val vaults: List<VaultClient.VaultInfo>, val icons: Set<String>, val wallet: Boolean)
        val seen = withContext(Dispatchers.IO) {
            runCatching { Seen(client.allItems(includeSystem = true).sortedBy { it.body.title.lowercase() }, client.trash().count { !it.body.isSystem }, client.vaults(), client.iconVaults(), client.layout() == "wallet") }.getOrNull()
        } ?: return
        everything = seen.all
        items = seen.all.filter { !it.body.isSystem }
        trashed = seen.trash
        vaults = seen.vaults.filter { client.chosen(it.vault) && !it.vault.hidden }.sortedBy { if (it.vault.kind == "personal") 0 else 1 }
        invited = seen.vaults.filter { it.vault.kind == "shared" && !client.chosen(it.vault) }
        keysChanged = client.keyChanges.toMap()
        iconVaults = seen.icons
        wallet = seen.wallet
        read = true
        val key = seen.vaults.map { it.vault.id + client.chosen(it.vault) }.sorted().joinToString()
        if (key != askedFor) {
            askedFor = key
            scope.launch { loadPeople() }
        }
    }

    suspend fun readNotes() {
        val notes = withContext(Dispatchers.IO) { listOf("uses", "check", "people", "draft").map { runCatching { client.getNote(it) }.getOrNull() } }
        uses = Uses.from(notes[0])
        checkNote = notes[1]?.let { CheckUp.Note.from(it) } ?: checkNote
        if (people.isEmpty()) takePeople(notes[2])
        draft = Draft.from(notes[3])
    }

    fun dropDraft() {
        draft = null
        quietly { client.putNote("draft", JsonNull) }
    }

    // ---- Who can use what ---------------------------------------------------------------
    var people by mutableStateOf<List<Person>>(emptyList())
        private set
    private var members by mutableStateOf<Map<String, List<Member>>>(emptyMap())
    private var askedFor = ""

    suspend fun loadPeople() {
        val open = vaults.filter { it.vault.kind != "personal" }
        val got = withContext(Dispatchers.IO) {
            runCatching {
                val all = withSession(client) { client.api.people() }
                val me = client.userId
                all to open.associate { v -> v.vault.id to (runCatching { client.api.members(v.vault.id).filter { it.userId != me }.map { Member(it.userId, it.username, it.accepted) } }.getOrNull() ?: members[v.vault.id] ?: emptyList()) }
            }.getOrNull()
        } ?: return
        people = got.first.filter { it.id != client.userId }
        members = got.second
        quietly {
            client.putNote("people", buildJsonObject {
                put("people", JsonArray(people.map { p -> buildJsonObject { put("id", p.id); put("username", p.username); put("has_vault", p.hasVault); put("home", p.home) } }))
                put("members", JsonObject(members.mapValues { (_, l) -> JsonArray(l.map { m -> buildJsonObject { put("id", m.id); put("name", m.name); put("yes", m.yes) } }) }))
            })
        }
    }

    private fun takePeople(e: JsonElement?) {
        val o = e as? JsonObject ?: return
        fun JsonObject.text(k: String) = (this[k] as? JsonPrimitive)?.contentOrNull ?: ""
        fun JsonObject.yes(k: String) = (this[k] as? JsonPrimitive)?.booleanOrNull == true
        people = (o["people"] as? JsonArray)?.mapNotNull { it as? JsonObject }?.map { Person(it.text("id"), it.text("username"), it.yes("has_vault"), it.yes("home")) } ?: emptyList()
        members = (o["members"] as? JsonObject)?.mapValues { (_, l) -> (l as? JsonArray)?.mapNotNull { it as? JsonObject }?.map { Member(it.text("id"), it.text("name"), it.yes("yes")) } ?: emptyList() } ?: emptyMap()
    }

    val ready get() = people.filter { it.hasVault }
    val atHome get() = ready.filter { it.home }
    fun inVault(vaultId: String): List<Member> = members[vaultId] ?: emptyList()
    fun nameById(id: String?): String = people.firstOrNull { it.id == id }?.username ?: "Someone"

    fun everyoneHome(who: Collection<String>) = atHome.size > 1 && who.size == atHome.size && atHome.all { it.id in who }

    /** "Sam and Nia", "Everyone at home", or a shared vault's own name. */
    fun nameOf(vaultId: String): String {
        val v = vaults.firstOrNull { it.vault.id == vaultId } ?: return "Only you"
        if (v.vault.kind == "personal") return "Only you"
        if (!client.isDirect(vaultId)) return v.displayName
        val who = inVault(vaultId)
        if (everyoneHome(who.map { it.id })) return "Everyone at home"
        return if (who.isEmpty()) "Only you" else Show.andList(who.map { it.name })
    }

    // ---- The check-up ---------------------------------------------------------------------
    var checkNote by mutableStateOf<CheckUp.Note?>(null)
        private set
    var checking by mutableStateOf<Pair<Int, Int>?>(null)
        private set
    var noLeaks by mutableStateOf(false)
        private set
    private var checkJob: Job? = null
    private var told: String? = null

    /** Worst first. Null until the first look is done. */
    fun toChange(): List<CheckUp.Finding>? = checkNote?.let { n -> CheckUp.toChange(items.filter { client.canEdit(it.vaultId) && client.canReveal(it.vaultId) }, n) }

    fun lookOver(full: Boolean = false, after: Long = 0) {
        if (checkJob?.isActive == true && !full) return
        checkJob?.cancel()
        checkJob = scope.launch {
            delay(after)
            val list = items
            val note = checkNote ?: CheckUp.EMPTY
            if (full) checking = 0 to list.size
            val done = withContext(Dispatchers.IO) {
                runCatching {
                    val range: ((String) -> String)? = if (Pw.prefs.leakCheck) { p -> withSession(client) { client.api.breachRange(p) } } else null
                    CheckUp.run(list, note, range, full) { d, t ->
                        // Locked: not one more password is looked at.
                        check(client.unlocked)
                        if (full) checking = d to t
                    }.also { client.putNote("check", it.note.toJson()) }
                }.getOrNull()
            }
            checking = null
            if (done == null) return@launch
            checkNote = done.note
            noLeaks = Pw.prefs.leakCheck && !done.reached
            tellToday()
        }
    }

    /** Only the counts, and only for who turned that on. */
    fun tellToday() {
        if (!Pw.prefs.healthOptIn) return
        val c = CheckUp.counts(toChange() ?: return)
        if (told == c.toString()) return
        told = c.toString()
        quietly { withSession(client) { client.api.putHealth(c) } }
    }

    // ---- Being let back in, new devices ----------------------------------------------------
    var help by mutableStateOf<List<HelpAsked>>(emptyList())
        private set
    var backin by mutableStateOf<BackinMine?>(null)
        private set
    var requests by mutableStateOf<List<DeviceRequestOut>>(emptyList())
        private set

    /** What can't wait for a sync. */
    suspend fun listen() {
        withContext(Dispatchers.IO) {
            val h = runCatching { withSession(client) { client.helpAsked() } }.getOrNull()
            val b = runCatching { withSession(client) { client.backinState() } }.getOrNull()
            val r = runCatching { withSession(client) { client.api.deviceRequests() } }.getOrNull()
            withContext(Dispatchers.Main) {
                if (h != null) help = h
                if (b != null) backin = b
                if (r != null) requests = r
            }
        }
    }

    // ---- Syncing ------------------------------------------------------------------------------
    var syncing by mutableStateOf(false)
        private set
    var offline by mutableStateOf(false)
        private set
    var rollback by mutableStateOf(false)
        private set

    fun sync(after: () -> Unit = {}) {
        if (syncing) {
            // What happened since that one began, it may have missed.
            val before = waiting
            waiting = { before?.invoke(); after() }
            return
        }
        syncing = true
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { withSession(client) { client.sync() } } }
            syncing = false
            r.onSuccess {
                offline = it.offline
                if (it.rollback.isNotEmpty()) rollback = true
            }.onFailure { if (it is OfflineError) offline = true else say(errorText(it), bad = true) }
            listen()
            after()
            waiting?.let {
                waiting = null
                sync(it)
            }
        }
    }
    /** Asked for while one was running. */
    private var waiting: (() -> Unit)? = null

    // ---- Saying and doing ------------------------------------------------------------------------
    var said by mutableStateOf<Said?>(null)
    var question by mutableStateOf<Question?>(null)
    var busy by mutableStateOf(false)
        private set

    fun say(text: String, offer: Offer? = null, bad: Boolean = false) {
        said = Said(text, bad, offer)
    }

    /** Something that touches the vault, off the main thread; what went wrong is said out loud. */
    fun <T> act(block: () -> T, onError: ((Throwable) -> Unit)? = null, done: (T) -> Unit = {}) {
        if (busy) return
        busy = true
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { withSession(client, block) } }
            busy = false
            r.onSuccess {
                reread()
                done(it)
            }.onFailure { if (onError != null) onError(it) else say(errorText(it), bad = true) }
        }
    }

    fun quietly(block: () -> Unit) {
        scope.launch(Dispatchers.IO) { runCatching(block) }
    }

    // ---- Asking for the password once more ----------------------------------------------------------
    /** An entry set to ask first, and what to do once it's been answered. */
    var asking by mutableStateOf<Pair<Item, () -> Unit>?>(null)
        private set
    private var passed: Pair<String, Long>? = null

    fun mayShow(item: Item): Boolean = !item.body.reprompt || passed?.let { it.first == item.id && SystemClock.elapsedRealtime() - it.second < 60_000 } == true

    fun guard(item: Item, run: () -> Unit) {
        if (mayShow(item)) run() else asking = item to run
    }

    fun answered(yes: Boolean) {
        val a = asking ?: return
        asking = null
        if (!yes) return
        passed = a.first.id to SystemClock.elapsedRealtime()
        a.second()
    }

    // ---- Copying ---------------------------------------------------------------------------------------
    /** The next thing they'll want, for the line that says what was copied. */
    var next by mutableStateOf<Offer?>(null)
        private set

    fun copy(item: Item, lineId: String? = null) {
        val now = client.get(item.id) ?: item
        val hidden = fillOnly(now.vaultId)
        val line = (if (lineId == null) Show.mainLine(now, hidden) else Show.linesOf(now, hidden).firstOrNull { it.id == lineId }) ?: return
        guard(now) {
            val value = when {
                line.code -> now.body.totp?.let { runCatching { Totp.code(it, System.currentTimeMillis() + client.serverTimeOffsetMs) }.getOrNull() }
                line.id == "cardNumber" -> line.value.filterNot { it.isWhitespace() || it == '-' }
                else -> line.value
            }
            if (value == null) return@guard say("That code doesn't work. Check its setup key.", bad = true)
            next = Show.nextLine(now, line.id, hidden)?.let { n -> Offer("Copy ${n.label.lowercase()}") { copy(now, n.id) } }
            said = null
            // A note can hold anything, a PIN or a safe's code too, so it goes from the clipboard as a password does.
            if (line.secret || line.long) Clip.copySecret(activity, line.label, value) else Clip.copyPlain(activity, line.label, value)
            Pw.markUsed(now.id)
            uses = Uses.used(uses, now.id)
            val keep = uses
            quietly { client.putNote("uses", Uses.toJson(keep)) }
        }
    }

    fun copyText(label: String, value: String, secret: Boolean = true) {
        next = null
        said = null
        if (secret) Clip.copySecret(activity, label, value) else Clip.copyPlain(activity, label, value)
    }

    fun moved(from: String, to: String) {
        uses = Uses.moved(uses, from, to)
        val keep = uses
        quietly { client.putNote("uses", Uses.toJson(keep)) }
        val at = Trail.behind.indexOfFirst { it == Go.Entry(from) }
        if (at >= 0) Trail.behind[at] = Go.Entry(to)
    }

    // ---- Where they are ----------------------------------------------------------------------------------
    fun go(to: Go) {
        if (Trail.behind.lastOrNull() != to) Trail.behind.add(to)
    }

    fun at(place: Place) {
        Trail.behind.clear()
        Trail.place = place
    }

    /** A new password for these, one after another. */
    fun change(ids: List<String>) {
        ChangeQueue.start(ids)
        Trail.behind.remove(Go.Change)
        go(Go.Change)
    }

    /** The list, of only this vault. */
    var wanted by mutableStateOf<Sieve?>(null)

    fun showVault(id: String) {
        wanted = Sieve(vaultId = id)
        at(Place.Vault)
    }

    /** In place of the form that's open: what was just saved. */
    fun swap(to: Go) {
        Trail.behind.removeLastOrNull()
        go(to)
    }

    fun back() {
        Trail.behind.removeLastOrNull()
    }
}
