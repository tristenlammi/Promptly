// The open vault: four places (or the wallet), what lies behind them, and what runs beside them:
// syncing, locking, the clipboard, the check-up.
package org.promptly.sync.passwords.ui

import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import org.promptly.sync.look.Tokens
import org.promptly.sync.passwords.AlertsCheck
import org.promptly.sync.passwords.ChangeQueue
import org.promptly.sync.passwords.ChromeSetup
import org.promptly.sync.passwords.Clip
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.ScopeConnect
import org.promptly.sync.passwords.core.ExportReminder
import org.promptly.sync.passwords.core.Survival
import org.promptly.sync.talk.calm

/** The vault password they just typed, until the first sync has used it: to see whether it's an easy
 *  one, and to leave the locked copy a new device needs. In memory only, and gone with the lock. */
internal object Typed {
    @Volatile
    var password: String? = null
}

@Composable
internal fun MainScreen(activity: PasswordsActivity) {
    val client = Pw.client()!!
    val scope = rememberCoroutineScope()
    val desk = remember(client) { Desk(activity, client, scope) }
    CompositionLocalProvider(LocalDesk provides desk) { Open(desk) }
}

@Composable
private fun Open(desk: Desk) {
    val client = desk.client
    val activity = desk.activity
    val look = remember { Looking() }
    val nags = remember { Nags(desk) }
    // Been through the gate since the last unlock, whatever the server now says. A server that keeps
    // saying no doesn't get to wall off what's on this phone.
    var kitSettled by remember { mutableStateOf(false) }

    remember {
        // An open form isn't come back to: what was in it waits as a draft.
        Trail.behind.removeAll { it is Go.Edit }
        // A password change in progress survives the vault locking, as leaving for the site's page can.
        Trail.behind.remove(Go.Change)
        if (ChangeQueue.active) Trail.behind.add(Go.Change)
        if (ScopeConnect.active && Go.Filling !in Trail.behind) Trail.behind.add(Go.Filling)
        client.onMoved = desk::moved
        Pw.beforeLock = { c ->
            Typed.password = null
            Draft.typing?.let { c.putNote("draft", it.toJson()) }
            Draft.typing = null
        }
        true
    }
    val shared = activity.shared.value
    LaunchedEffect(shared) {
        if (shared != null) {
            activity.shared.value = null
            Regex("https?://\\S+").find(shared)?.value?.let { desk.go(Go.Edit(url = it)) }
        }
    }
    val version by Pw.version.collectAsState()
    LaunchedEffect(version) { desk.reread() }
    LaunchedEffect(desk.everything, desk.vaults, look.sieve) { if (desk.read && !look.sieve.still(desk)) look.sieve = Sieve() }
    // Also when what's read turns out to be nothing, or an empty vault would be looked through forever.
    LaunchedEffect(desk.items, desk.read) { if (desk.read) desk.lookOver(after = 2000) }
    LaunchedEffect(Unit) {
        SaveFirst.open(desk)
        desk.readNotes()
    }
    LaunchedEffect(Unit) { runCatching { AlertsCheck.schedule(activity) } }
    val askNotifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(Unit) {
        // For new devices, invitations and somebody wanting in. Asked once.
        if (Build.VERSION.SDK_INT >= 33 && !Pw.prefs.prefs.getBoolean("asked_notifications", false)) {
            Pw.prefs.prefs.edit().putBoolean("asked_notifications", true).apply()
            askNotifications.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    val life = LocalLifecycleOwner.current
    LaunchedEffect(life) {
        life.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            Clip.overdue(activity)
            desk.sync { scope(desk, nags) }
            var n = 0
            while (true) {
                delay(30_000)
                desk.listen()
                if (++n % 2 == 0) desk.sync { scope(desk, nags) }
            }
        }
    }
    LaunchedEffect(desk.wanted) {
        desk.wanted?.let {
            look.query = ""
            look.sieve = it
            desk.wanted = null
        }
    }

    if (nags.kitNeeded && !kitSettled && Trail.behind.isEmpty()) return Box(Modifier.fillMaxSize().background(ink.sheet).safeDrawingPadding()) { KitGate(client) { kitSettled = true } }
    desk.asking?.let { (item, _) -> return ConfirmIdentityPane(activity, "Is it you?", "${item.body.title} asks first.", true, { desk.answered(true) }, { desk.answered(false) }) }

    val lock: @Composable () -> Unit = { IconPress(Marks.Lock, "Lock", Modifier.testTag("lock-now"), size = 22.dp) { Pw.lock("user") } }
    val still = calm()
    Box(Modifier.fillMaxSize().background(ink.sheet).safeDrawingPadding()) {
        Column(Modifier.fillMaxSize()) {
            val at = Trail.behind.lastOrNull()
            if (at != null && at !is Go.Edit || at == null && Trail.place != Place.Vault) Notices(nags, at, Trail.place)
            AnimatedContent(
                Triple(Trail.behind.size, at, Trail.place), Modifier.weight(1f),
                transitionSpec = {
                    val deeper = targetState.first - initialState.first
                    if (still || deeper == 0) fadeIn(tween(if (still) 0 else Tokens.MOTION_FAST)) togetherWith fadeOut(tween(if (still) 0 else Tokens.MOTION_FAST))
                    else {
                        val way = if (deeper > 0) 1 else -1
                        (slideInHorizontally(tween(Tokens.MOTION_SLOW, easing = EASE)) { way * it / 5 } + fadeIn(tween(Tokens.MOTION_BASE))) togetherWith
                            (slideOutHorizontally(tween(Tokens.MOTION_SLOW, easing = EASE)) { -way * it / 8 } + fadeOut(tween(Tokens.MOTION_FAST)))
                    }
                },
                label = "place",
            ) { (_, go, place) -> if (go != null) Behind(go) else Home(place, look, nags, lock) }
            if (at == null && !desk.wallet) Tabs()
        }
        Pill(Modifier.align(Alignment.BottomCenter).padding(bottom = if (Trail.behind.isEmpty() && !desk.wallet) 76.dp else 12.dp), desk)
    }
    desk.question?.let { q ->
        fun close(run: () -> Unit) {
            desk.question = null
            run()
        }
        AlertDialog(
            { close(q.onNo) },
            { if (q.danger) RiskButton({ close(q.onYes) }, Modifier.testTag("question-yes")) { Text(q.yes) } else Button({ close(q.onYes) }, Modifier.testTag("question-yes")) { Text(q.yes) } },
            Modifier.exposeTags(), q.no?.let { no -> { TextButton({ close(q.onNo) }, Modifier.testTag("question-no")) { Text(no) } } }, { Text(q.title) }, q.text?.let { t -> { Text(t) } },
        )
    }
}

/** After a sync: what the server or the vault itself wants looked at. */
private fun scope(desk: Desk, nags: Nags) {
    desk.scope.launch { nags.look() }
}

@Composable
private fun Home(place: Place, look: Looking, nags: Nags, lock: @Composable () -> Unit) {
    val desk = desk
    if (place == Place.Vault) return Column(Modifier.fillMaxSize()) {
        Header("Vault", null) {
            if (desk.wallet) {
                IconPress(Marks.Plus, "Add", Modifier.testTag("new-item"), size = 22.dp) { desk.go(addFrom(look.sieve)) }
                IconPress(Marks.Settings, "Settings", Modifier.testTag("tab-more"), size = 22.dp) { desk.at(Place.Settings) }
            }
            lock()
        }
        val notices: @Composable () -> Unit = { Notices(nags, null, Place.Vault) }
        if (desk.wallet) WalletHome(look, notices) else QuickList(look, notices)
    }
    // In the wallet, the other places lie behind it and Settings.
    val back: (() -> Unit)? = if (!desk.wallet) null else ({ desk.at(if (place == Place.Settings) Place.Vault else Place.Settings) })
    if (back == null) BackHandler { desk.at(Place.Vault) }
    when (place) {
        Place.Check -> CheckUpScreen(lock, back)
        Place.Family -> FamilyScreen(lock, back)
        else -> SettingsScreen(lock, back)
    }
}

@Composable
private fun Behind(go: Go) = when (go) {
    is Go.Entry -> EntryScreen(go.id)
    is Go.Edit -> EditScreen(go)
    is Go.SharedVault -> SharedVaultScreen(go.id)
    Go.Trusted -> TrustedScreen()
    Go.Look -> LookScreen()
    Go.Opening -> OpeningScreen()
    Go.NewPassword -> NewPasswordScreen()
    Go.LockedOut -> LockedOutScreen()
    Go.Protected -> ProtectedScreen()
    Go.Filling -> FillingScreen()
    Go.Tools -> ToolsScreen()
    Go.Generator -> GeneratorScreen()
    Go.Travel -> TravelScreen()
    Go.Trash -> TrashScreen()
    Go.Devices -> DevicesScreen()
    Go.Transfer -> TransferScreen()
    Go.Sends -> SendsScreen()
    Go.ExportNow -> BackupScreen()
    Go.Activity -> ActivityScreen()
    Go.Duplicates -> DuplicatesScreen()
    Go.Better -> BetterScreen()
    Go.Change -> ChangeScreen()
}

@Composable
private fun Tabs() {
    val desk = desk
    val c = ink
    val change = desk.toChange()?.size ?: 0
    val waiting = desk.invited.size + desk.help.count { it.state != "given" }
    Column {
        HorizontalDivider()
        Row(Modifier.fillMaxWidth().height(62.dp).selectableGroup()) {
            Place.entries.forEach { p ->
                val on = Trail.place == p
                val icon = when (p) {
                    Place.Vault -> Marks.Vault
                    Place.Check -> Marks.CheckUp
                    Place.Family -> Marks.Family
                    Place.Settings -> Marks.Settings
                }
                val count = if (p == Place.Check) change else if (p == Place.Family) waiting else 0
                Column(Modifier.weight(1f).fillMaxHeight().selectable(on, role = Role.Tab) { desk.at(p) }.testTag(p.tag), Arrangement.Center, Alignment.CenterHorizontally) {
                    Box {
                        Icon(icon, null, Modifier.size(23.dp), tint = if (on) c.text else c.textSubtle)
                        if (count > 0) Box(Modifier.align(Alignment.TopEnd).offset(x = 12.dp, y = (-5).dp).clip(CircleShape).background(c.accent).padding(horizontal = 5.dp).semantics { contentDescription = "$count waiting" }) {
                            Text(if (count > 99) "99" else "$count", color = c.onAccent, fontSize = 11.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    Text(p.label, Modifier.padding(top = 3.dp), fontSize = 12.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, color = if (on) c.text else c.textMuted)
                }
            }
        }
    }
}

// ---- What needs a look now -----------------------------------------------------------------------------

/** What the notices know. Asked again after a sync. */
@Stable
internal class Nags(private val desk: Desk) {
    var kitNeeded by mutableStateOf(false)
        private set
    var recovery by mutableStateOf(false)
        private set
    var weak by mutableStateOf(false)
        private set
    var told by mutableStateOf(true)
        private set
    var wanted by mutableStateOf(false)
        private set
    var chrome by mutableStateOf<String?>(null)
        private set
    var backup by mutableStateOf(false)
        private set

    private fun flag(key: String): Boolean? = (desk.client.store.getMeta(key) as? JsonPrimitive)?.booleanOrNull

    suspend fun look() {
        val client = desk.client
        class Seen(val kit: Boolean?, val recovery: Boolean, val weak: Boolean, val told: Boolean, val wanted: Boolean)
        val s = withContext(Dispatchers.IO) {
            runCatching {
                val typed = Typed.password
                if (typed != null) {
                    // The rule is for new ones; an old one that's easy to guess still gets named.
                    client.store.setMeta("weak_password", JsonPrimitive(!client.strongEnough(typed)))
                    // Now that what they decided on their other devices is known here too.
                    runCatching { withSession(client) { client.keepJoin(typed) } }.onSuccess {
                        Typed.password = null
                        if (it && flag("join_told") == null) client.store.setMeta("join_told", JsonPrimitive(false))
                    }
                }
                // Opened with a fingerprint, or with a password that's too easy to guess, there's no
                // copy, and a new device can't say why. So it's said here.
                runCatching { withSession(client) { client.api.joinStatus() } }.onSuccess { client.store.setMeta("join_wanted", JsonPrimitive(it.available && client.joinOn && !it.saved)) }
                val survival = runCatching { client.api.survival() }.getOrNull()
                Seen(
                    survival?.kitConfirmed, Survival.recoveryDue(survival?.kitConfirmedAt, client.recoveryChecked()), flag("weak_password") == true && flag("weak_later") != true, flag("join_told") != false,
                    flag("join_wanted") == true && flag("join_later") != true,
                )
            }.getOrNull()
        }
        if (s != null) {
            kitNeeded = s.kit == false
            recovery = s.recovery
            weak = s.weak
            told = s.told
            wanted = s.wanted
        }
        glance()
    }

    /** What this phone knows by itself. */
    fun glance() {
        val p = Pw.prefs
        if (p.exportSince == 0L) p.exportSince = System.currentTimeMillis()
        backup = ExportReminder.due(p.exportLast, p.exportSince, p.exportSnoozedUntil)
        chrome = if (p.chromeNoticeOff) null else ChromeSetup.notUsingUs(desk.activity).firstOrNull()
    }

    private fun note(key: String, v: Boolean) = desk.quietly { desk.client.store.setMeta(key, JsonPrimitive(v)) }
    fun weakLater() {
        weak = false
        note("weak_later", true)
    }

    fun heard() {
        told = true
        note("join_told", true)
    }

    fun joinLater() {
        wanted = false
        note("join_later", true)
    }

    fun chromeOff() {
        Pw.prefs.chromeNoticeOff = true
        chrome = null
    }

    fun backupLater() {
        Pw.prefs.exportSnoozedUntil = ExportReminder.snoozeUntil()
        backup = false
    }
}

@Composable
private fun Said(text: String, tag: String, action: Pair<String, () -> Unit>?, tone: Tone = Tone.Card, later: Pair<String, () -> Unit>? = null) {
    Card(Modifier.fillMaxWidth().testTag(tag).semantics { liveRegion = LiveRegionMode.Polite }, tone) {
        // A short one is one line, so the list moves down as little as it can.
        if (later == null && action != null && text.length < 70) return@Card Row(Modifier.padding(start = 16.dp, end = 6.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(text, Modifier.weight(1f))
            TextButton(action.second, Modifier.testTag("$tag-go")) { Text(action.first) }
        }
        Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 6.dp)) {
            Text(text, Modifier.padding(end = 8.dp))
            Row(Modifier.fillMaxWidth(), Arrangement.End) {
                if (later != null) TextButton(later.second, Modifier.testTag("$tag-later")) { Text(later.first, color = ink.textMuted) }
                if (action != null) TextButton(action.second, Modifier.testTag("$tag-go")) { Text(action.first) }
            }
        }
    }
}

/** One at a time and the most serious first. Everything else waits in its own place, so opening the
 *  vault to copy a password stays just that. */
@Composable
private fun Notices(nags: Nags, go: Go?, place: Place) {
    val desk = desk
    val ctx = LocalContext.current
    LifecycleResumeEffect(Unit) {
        nags.glance()
        onPauseOrDispose { }
    }
    val family = go == null && place == Place.Family
    val request = desk.backin?.request
    val asked = desk.help.firstOrNull { it.state != "given" }
    val changed = remember(desk.everything) { desk.client.keyChanges.values.firstOrNull() }
    val look = { desk.at(Place.Family) }
    val home = go == null && place == Place.Vault
    val offline: @Composable () -> Unit = { Said("Your server can't be reached. Everything here still works, and changes go along later.", "offline", "Try again" to { desk.sync() }) }

    val show: (@Composable () -> Unit)? = when {
        request != null -> ({ BackInWarning(request) { withContext(Dispatchers.IO) { withSession(desk.client) { desk.client.stopBackin(request.id) } }; desk.listen() } })
        desk.rollback -> ({ Said("The server is showing an older copy of a vault than this phone has seen. That can mean a restored backup, or something worse. Nothing was overwritten here.", "rollback", null, Tone.Danger) })
        asked != null && !family -> ({ Said("${asked.owner} asked you to help them back into their vault.", "help-notice", "Look" to look, Tone.Warn) })
        desk.requests.any { it.status == "pending" || it.status == "answered" } && go != Go.Devices -> ({ Said("A new device, ${desk.requests.first { it.status == "pending" || it.status == "answered" }.name}, wants to join your vault.", "notice-request", "Look" to { desk.go(Go.Devices) }, Tone.Warn) })
        changed != null && !family -> ({ Said("${changed.username.ifEmpty { "Someone" }}'s keys changed, so what they shared with you won't open.", "notice-keys", "Look" to look, Tone.Warn) })
        // The rest can wait until they're back at the list.
        !home -> if (desk.offline && go == null) offline else null
        desk.draft != null -> ({
            val d = desk.draft!!
            Said("You weren't done ${if (d.id != null) "changing" else "adding"} ${d.body.title.ifBlank { "something" }} when the vault locked.", "draft-notice", "Carry on" to { desk.go(Go.Edit(d.id?.takeIf { desk.client.get(it) != null }, d.body.kind, draft = true)) }, later = "Throw away" to {
                desk.question = Question("Throw it away?", "${d.body.title.ifBlank { "What you typed" }} isn't saved.", "Throw away", "Keep it", true) { desk.dropDraft() }
            })
        })
        desk.invited.isNotEmpty() -> ({ Said("${if (desk.invited.size > 1) "${desk.invited.size} people" else desk.nameById(desk.invited[0].vault.grantedBy)} would like to share with you.", "invite-notice", "Look" to look) })
        desk.offline -> offline
        nags.weak -> ({ Said("Your vault password is easy to guess, and it guards everything here.", "weak-notice", "Change it" to { desk.go(Go.NewPassword) }, Tone.Warn, "Not now" to nags::weakLater) })
        nags.chrome != null -> ({
            val pkg = nags.chrome!!
            Said("${ChromeSetup.label(pkg)} isn't using Passwords yet, so nothing shows on websites there. In its settings, pick “Autofill using another service” and start it again.", "notice-chrome", "Open its settings" to { ChromeSetup.open(ctx, pkg) }, later = "Don't ask again" to nags::chromeOff)
        })
        !nags.told -> ({ Said("A new phone or computer now needs only your vault password.", "join-notice", "See the setting" to { nags.heard(); desk.go(Go.Devices) }, later = "Fine" to nags::heard) })
        nags.wanted -> ({ Said("A new device can't be added with only your vault password yet. Type it once to allow that.", "join-wanted", "Type it" to { desk.go(Go.Devices) }, later = "Not now" to nags::joinLater) })
        nags.recovery -> ({ Said("Do you still have your recovery sheet?", "notice-recovery", "Check" to { desk.go(Go.LockedOut) }) })
        nags.backup -> ({ Said(ExportReminder.text(Pw.prefs.exportLast), "notice-export", "Save one" to { desk.go(Go.ExportNow) }, later = "Later" to nags::backupLater) })
        else -> null
    }
    if (show != null) Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) { show() }
}
