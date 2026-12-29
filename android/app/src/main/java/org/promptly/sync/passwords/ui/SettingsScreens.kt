// Settings: how the vault opens, moving in and out, the way back in, and the rare tools.
package org.promptly.sync.passwords.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.autofill.AutofillManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import org.promptly.sync.BuildConfig
import org.promptly.sync.look.Tokens
import org.promptly.sync.passwords.Biometrics
import org.promptly.sync.passwords.ChromeSetup
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.SmsCode
import org.promptly.sync.passwords.core.ActivityLog
import org.promptly.sync.passwords.core.ActivityOut
import org.promptly.sync.passwords.core.ApiError
import org.promptly.sync.passwords.core.DeviceOut
import org.promptly.sync.passwords.core.DeviceQr
import org.promptly.sync.passwords.core.DeviceRequestOut
import org.promptly.sync.passwords.core.Exporter
import org.promptly.sync.passwords.core.Generator
import org.promptly.sync.passwords.core.ImportResult
import org.promptly.sync.passwords.core.Imported
import org.promptly.sync.passwords.core.Importers
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.JoinStatus
import org.promptly.sync.passwords.core.Kdbx
import org.promptly.sync.passwords.core.NeedsPasswordError
import org.promptly.sync.passwords.core.SecureSend
import org.promptly.sync.passwords.core.SendOut
import org.promptly.sync.passwords.core.SendRecords
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.Survival
import org.promptly.sync.passwords.core.Totp
import org.promptly.sync.passwords.core.TrustedRow
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.newBody

private val LOCK_AFTER = listOf(0, 1, 5, 15, 30, 60, 240, -1)
private val CLEAR_AFTER = listOf(15, 30, 60, 120, 300)
private fun minutesText(n: Int) = when {
    n < 0 -> "Never"
    n == 0 -> "Leaving the app"
    n < 60 -> "$n min"
    n % 60 == 0 -> "${n / 60} h"
    else -> "${n / 60} h ${n % 60} min"
}

private fun secondsText(n: Int) = if (n < 60 || n % 60 != 0) "$n seconds" else "${n / 60} ${if (n == 60) "minute" else "minutes"}"

/** A line that opens a list to choose from. */
@Composable
private fun <T> PickRow(title: String, options: List<Pair<T, String>>, value: T, tag: String, first: Boolean = false, onPick: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        LineRow(title, Modifier.testTag(tag), value = options.firstOrNull { it.first == value }?.second ?: "", first = first) { open = true }
        Box(Modifier.align(Alignment.BottomEnd)) { Choices(open, options.map { (v, t) -> Choice(t, "$tag-$v", checked = v == value) { onPick(v) } }) { open = false } }
    }
}

/** Something that needs the vault password once more. */
@Composable
internal fun PasswordSheet(title: String, label: String, onClose: () -> Unit, text: String? = null, danger: Boolean = false, tag: String = "sheet", onGo: (String) -> Unit, onDone: () -> Unit) {
    val desk = desk
    var pw by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun go() {
        if (busy || pw.isEmpty()) return
        busy = true
        error = null
        desk.scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { onGo(pw) } }
            busy = false
            r.onSuccess {
                pw = ""
                onDone()
            }.onFailure { error = if (it is ApiError && it.status == 401) "That vault password isn't right." else errorText(it) }
        }
    }
    AlertDialog(
        { if (!busy) onClose() },
        { if (danger) RiskButton({ go() }, Modifier.testTag("$tag-go"), !busy && pw.isNotEmpty()) { Text(label) } else Button({ go() }, Modifier.testTag("$tag-go"), !busy && pw.isNotEmpty()) { Text(label) } },
        Modifier.exposeTags(), { TextButton(onClose, enabled = !busy) { Text("Cancel") } }, { Text(title) },
        {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (text != null) Text(text)
                SecretField(pw, { pw = it }, "Your vault password", "$tag-password", onDone = { go() })
                error?.let { ErrorCard(it) }
            }
        },
    )
}

private class NotRight : Exception("That vault password isn't right.")

private fun VaultClient.must(password: String) {
    if (!checkPassword(password)) throw NotRight()
}

/** Everything people come here for, one line each. */
@Composable
internal fun SettingsScreen(lock: @Composable () -> Unit, back: (() -> Unit)?) {
    val desk = desk
    val p = Pw.prefs
    var devices by remember { mutableStateOf<Int?>(null) }
    var helper by remember { mutableStateOf<String?>(null) }
    var after by remember { mutableIntStateOf(p.autoLockMinutes) }
    var clear by remember { mutableIntStateOf(p.clipboardSeconds) }
    LaunchedEffect(Unit) {
        withContext(Dispatchers.IO) {
            val d = runCatching { withSession(desk.client) { desk.client.api.devices().size } }.getOrNull()
            val h = runCatching { desk.client.trustedList().firstOrNull { it.ownerId == desk.client.userId && it.state == "ready" }?.person ?: "" }.getOrNull()
            withContext(Dispatchers.Main) {
                devices = d
                helper = h
            }
        }
    }
    Page("Settings", back, "settings", end = { lock() }) {
        if (desk.wallet) Lines {
            LineRow("Check-up", Modifier.testTag("tab-check"), Marks.CheckUp, value = desk.toChange()?.size?.takeIf { it > 0 }?.toString(), first = true) { desk.at(Place.Check) }
            LineRow("Family", Modifier.testTag("tab-family"), Marks.Family, value = desk.invited.size.takeIf { it > 0 }?.toString()) { desk.at(Place.Family) }
        }
        Section("Opening it")
        Lines {
            PickRow("Lock after", (LOCK_AFTER + after).distinct().sortedBy { if (it < 0) Int.MAX_VALUE else it }.map { it to minutesText(it) }, after, "lock-after", true) {
                after = it
                p.autoLockMinutes = it
                Pw.touch()
            }
            LineRow("Open without the password", Modifier.testTag("open-opening"), detail = "Your fingerprint or face") { desk.go(Go.Opening) }
            LineRow("Change my vault password", Modifier.testTag("change-password")) { desk.go(Go.NewPassword) }
        }
        Lines {
            LineRow("Bring in passwords", Modifier.testTag("open-transfer"), Marks.Download, first = true) { desk.go(Go.Transfer) }
            LineRow("Save a backup", Modifier.testTag("open-backup"), Marks.Upload) { desk.go(Go.ExportNow) }
            LineRow("Devices", Modifier.testTag("open-devices"), Marks.Phone, value = devices?.takeIf { it > 0 }?.toString()) { desk.go(Go.Devices) }
            LineRow("If I get locked out", Modifier.testTag("open-locked-out"), Marks.Buoy, value = helper?.ifEmpty { "Nobody yet" }) { desk.go(Go.LockedOut) }
            LineRow("Trash", Modifier.testTag("open-trash"), Marks.Trash, value = desk.trashed.takeIf { it > 0 }?.toString()) { desk.go(Go.Trash) }
        }
        Lines {
            LineRow("Look", Modifier.testTag("open-look"), Marks.Look, value = if (desk.wallet) "Wallet" else "Quick list", first = true) { desk.go(Go.Look) }
            PickRow("Clear what I copy after", (CLEAR_AFTER + clear).distinct().sortedBy { if (it <= 0) Int.MAX_VALUE else it }.map { it to if (it <= 0) "Never" else secondsText(it) }, clear, "clip-after") {
                clear = it
                p.clipboardSeconds = it
            }
            LineRow("Filling", Modifier.testTag("open-filling"), detail = "Apps, websites, codes and passkeys on this phone") { desk.go(Go.Filling) }
            LineRow("More tools", Modifier.testTag("open-tools"), detail = "Make a password, send once, travel mode and more") { desk.go(Go.Tools) }
            LineRow("How your vault is protected", Modifier.testTag("open-protected")) { desk.go(Go.Protected) }
        }
        if (desk.client.preview) Small("Passwords is still a preview: nobody outside has checked it yet. Keep a backup of anything you can't lose.", Modifier.padding(horizontal = 4.dp))
        var forget by remember { mutableStateOf(false) }
        TextButton({ forget = true }, Modifier.testTag("forget-device")) { Text("Take my vault off this phone") }
        Small("${desk.client.api.baseUrl.removePrefix("https://").removePrefix("http://")}, Promptly for Android ${BuildConfig.VERSION_NAME}", Modifier.padding(horizontal = 4.dp))
        if (forget) AlertDialog(
            { forget = false }, { RiskButton({ forget = false; Trail.start(); Pw.forgetDevice() }, Modifier.testTag("forget-confirm")) { Text("Take it off") } }, Modifier.exposeTags(), { TextButton({ forget = false }) { Text("Cancel") } }, { Text("Take your vault off this phone?") },
            { Text("The copy and the keys on this phone go. Your vault stays on your server, and you can open it here again with your vault password, if you allow that for new devices, or with your recovery sheet.") },
        )
    }
}

// ---- Look -------------------------------------------------------------------------------------------------

@Composable
internal fun LookScreen() {
    val desk = desk
    fun pick(layout: String) = desk.act({ desk.client.setLayout(layout) })
    Page("Look", { desk.back() }, "look") {
        Section("Your vault as")
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).selectableGroup(), Arrangement.spacedBy(12.dp)) {
            LayoutCard(!desk.wallet, "Quick list", "Everything in one line each. Type, tap, copied.", "layout-list", Modifier.weight(1f)) { pick("list") }
            LayoutCard(desk.wallet, "Wallet", "What you use every day as tiles, your cards in a stack.", "layout-wallet", Modifier.weight(1f)) { pick("wallet") }
        }
        Small("Goes along to your other devices.", Modifier.padding(horizontal = 4.dp))
        runCatching { desk.client.personalVaultId() }.getOrNull()?.let { id ->
            Section("Icons")
            Lines { VaultIconsRow(id, "icons-personal", first = true) }
            Small("Off, a site is a coloured letter, and nobody hears which sites you have.", Modifier.padding(horizontal = 4.dp))
        }
    }
}

@Composable
private fun LayoutCard(on: Boolean, title: String, detail: String, tag: String, modifier: Modifier, onPick: () -> Unit) {
    val c = ink
    Column(
        modifier.fillMaxHeight().clip(RoundedCornerShape(Tokens.rCard)).background(c.card).border(if (on) 2.dp else 1.dp, if (on) c.highlight else c.border, RoundedCornerShape(Tokens.rCard))
            .selectable(on, role = Role.RadioButton, onClick = onPick).testTag(tag).padding(12.dp),
        Arrangement.spacedBy(6.dp),
    ) {
        Canvas(Modifier.fillMaxWidth().height(84.dp)) {
            val u = size.width / 60
            fun bar(x: Float, y: Float, w: Float, h: Float, col: Color, r: Float = h / 2) = drawRoundRect(col, androidx.compose.ui.geometry.Offset(x * u, y * u), androidx.compose.ui.geometry.Size(w * u, h * u), androidx.compose.ui.geometry.CornerRadius(r * u))
            val hue = listOf(c.tile1, c.tile2, c.tile3)
            if (title == "Quick list") for (i in 0..2) {
                bar(4f, 3f + i * 11, 7f, 7f, hue[i], 2f)
                bar(15f, 4f + i * 11, 26f - i * 4, 2.2f, c.textSubtle)
                bar(15f, 7.6f + i * 11, 18f - i * 2, 1.8f, c.well)
                bar(50f, 5f + i * 11, 6f, 2.4f, c.well)
            } else {
                for (i in 0..5) bar(4f + (i % 3) * 11, 3f + (i / 3) * 12, 8f, 8f, hue[i % 3], 2.6f)
                bar(38f, 3f, 19f, 12f, c.textSubtle, 3f)
                bar(38f, 9f, 19f, 12f, c.textMuted, 3f)
                bar(4f, 28f, 24f, 2f, c.well)
                bar(32f, 28f, 24f, 2f, c.well)
            }
        }
        Text(title, fontWeight = FontWeight.Medium)
        Small(detail)
    }
}

// ---- Opening it -----------------------------------------------------------------------------------------------

@Composable
internal fun OpeningScreen() {
    val desk = desk
    val ctx = LocalContext.current
    val p = Pw.prefs
    var bio by remember { mutableStateOf(Biometrics.enrolled) }
    var asking by remember { mutableStateOf(false) }
    var screenOff by remember { mutableStateOf(p.lockOnScreenOff) }
    if (asking) return ConfirmIdentityPane(desk.activity, "Open with your fingerprint", "Your vault password first.", false, {
        asking = false
        val secret = desk.client.currentUnlockSecret()
        Biometrics.enroll(desk.activity, secret) { r ->
            secret.fill(0)
            r.onSuccess {
                bio = true
                desk.say("Your fingerprint opens your vault now")
            }.onFailure { e -> if (!(e is Biometrics.Failed && e.cancelled)) desk.say(e.message ?: "That didn't work.", bad = true) }
        }
    }, { asking = false })
    Page("Open without the password", { desk.back() }, "opening", sub = "Quicker, on this phone only. Your vault password always works too, and new devices ask for it.") {
        if (Biometrics.available(ctx)) Lines {
            SwitchRow("Fingerprint or face", bio, "biometric", "Whoever's is set up on this phone", first = true) { on ->
                if (on) asking = true else {
                    Biometrics.forget()
                    bio = false
                }
            }
        } else Notice("Set up a fingerprint or your face in your phone's own settings first.", Modifier.testTag("biometric-unavailable"))
        Lines {
            SwitchRow("Lock when the screen goes off", screenOff, "lock-screen-off", first = true) {
                screenOff = it
                p.lockOnScreenOff = it
            }
        }
    }
}

@Composable
internal fun NewPasswordScreen() {
    val desk = desk
    val fields = remember { NewPassword() }
    var current by remember { mutableStateOf("") }
    var forgot by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun run(block: () -> Unit) {
        busy = true
        desk.scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching(block) }
            busy = false
            r.onSuccess {
                // The fingerprint holds the old keys, so it has to be turned on again.
                Biometrics.forget()
                withContext(Dispatchers.IO) { runCatching { desk.client.store.setMeta("weak_password", JsonPrimitive(false)) } }
                current = ""
                fields.clear()
                desk.say("Your vault password is changed")
                desk.back()
            }.onFailure { error = if (it is ApiError && it.status == 401) "That vault password isn't right." else errorText(it) }
        }
    }
    fun change() {
        error = fields.problem()
        if (error != null || busy) return
        val next = fields.password
        if (!forgot) return run { desk.client.changePassword(current, next) }
        Biometrics.unlock(desk.activity, "A new vault password") { r ->
            r.onSuccess { secret -> run { try { desk.client.changeForgotten(secret, next) } finally { secret.fill(0) } } }
                .onFailure { e -> if (!(e is Biometrics.Failed && e.cancelled)) error = e.message }
        }
    }
    Page("Change my vault password", { desk.back() }, "new-password") {
        if (forgot) Notice("Choose a new one. This phone then asks for your fingerprint, to be sure it's you.")
        else SecretField(current, { current = it }, "Your vault password now", "current-master")
        NewPasswordFields(fields, "next-master")
        error?.let { ErrorCard(it) }
        Button({ change() }, Modifier.fillMaxWidth().testTag("change-submit"), !busy && (forgot || current.isNotEmpty()) && fields.filled) { Text("Change it") }
        if (busy) Working("Locking your vault with the new one…")
        Small("Your other devices ask for the new one the next time they open. Your fingerprint has to be turned on again. Nothing in your vault changes.", Modifier.padding(horizontal = 4.dp))
        if (forgot) TextButton({ forgot = false }) { Text("I remember it after all") }
        else if (Biometrics.enrolled) TextButton({ forgot = true; current = "" }, Modifier.testTag("forgot-with-finger")) { Text("I forgot it") }
        else Small("Forgot it? A device that opens with your fingerprint can choose a new one here. Or your trusted person can help, from the lock screen.", Modifier.padding(horizontal = 4.dp))
    }
}

// ---- If I get locked out ------------------------------------------------------------------------------------------

@Composable
internal fun LockedOutScreen() {
    val desk = desk
    val client = desk.client
    var rows by remember { mutableStateOf<List<TrustedRow>?>(null) }
    var due by remember { mutableStateOf(false) }
    var checking by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    var sheet by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        withContext(Dispatchers.IO) {
            val r = runCatching { withSession(client) { client.trustedList() } }.getOrDefault(emptyList())
            val s = runCatching { client.api.survival() }.getOrNull()
            val d = Survival.recoveryDue(s?.kitConfirmedAt, runCatching { client.recoveryChecked() }.getOrNull())
            withContext(Dispatchers.Main) {
                rows = r
                due = d
            }
        }
    }
    if (sheet) return KitGate(client, again = true) { sheet = false }
    val list = rows
    Page("If I get locked out", { desk.back() }, "locked-out", sub = "Nobody can look your vault password up, not even whoever runs this server. So set up a way back now.") {
        if (list == null) return@Page Working("Looking…")
        val mine = list.filter { it.ownerId == client.userId && it.state !in setOf("opened", "ended") }
        val ready = mine.firstOrNull { it.state == "ready" }
        Lines {
            LineRow(
                if (ready != null) "${ready.person} can help you back in" else if (mine.isNotEmpty()) "${mine[0].person} hasn't said yes yet" else "Name a trusted person", Modifier.testTag("open-trusted"), Marks.Buoy,
                if (ready != null) "After 3 days' wait, and you choose a new password. They never see your vault" else if (mine.isNotEmpty()) "See what's still needed" else "Somebody who can let you back in, without ever seeing your vault", first = true,
            ) { desk.go(Go.Trusted) }
            LineRow("Recovery sheet", Modifier.testTag("open-sheet"), Marks.Scroll, "The key for a new device, to keep on paper") { asking = true }
        }
        Card(Modifier.fillMaxWidth(), if (due) Tone.Warn else Tone.Quiet) {
            Column(Modifier.padding(16.dp), Arrangement.spacedBy(10.dp)) {
                Text(if (due) "It's been half a year. Do you still have the sheet, and still know your vault password?" else "Try it now and then: do you still have the sheet, and still know your vault password?")
                val go = { checking = true }
                if (due) Button(go, Modifier.testTag("recovery-check")) { Text("Check") } else OutlinedButton(go, Modifier.testTag("recovery-check")) { Text("Check") }
            }
        }
        Small("When nothing else works, you can start again with an empty vault. That's on your server's own page, under Passwords, Settings, If I get locked out.", Modifier.padding(horizontal = 4.dp))
    }
    if (asking) PasswordSheet("Your recovery sheet", "Show it", { asking = false }, onGo = { client.must(it) }) {
        asking = false
        sheet = true
    }
    if (checking) RecoveryCheck({ checking = false }) {
        checking = false
        due = false
    }
}

@Composable
internal fun RecoveryCheck(onClose: () -> Unit, onDone: () -> Unit) {
    val desk = desk
    PasswordSheet("Do they still work?", "I have the sheet, and this is it", onClose, "Find your sheet and see that you can still read it. Then type your vault password. It stays on this phone.", tag = "recovery", onGo = {
        if (!desk.client.checkPassword(it)) throw IllegalStateException("That vault password isn't right. If you've forgotten it, now's the time to sort that out: go to Change my vault password.")
        desk.client.noteRecoveryChecked()
    }) {
        desk.say("Good. You're asked again in half a year")
        onDone()
    }
}

// ---- How it's protected ------------------------------------------------------------------------------------------------

@Composable
internal fun ProtectedScreen() {
    val desk = desk
    val client = desk.client
    var words by remember { mutableStateOf<List<String>>(emptyList()) }
    var kdf by remember { mutableStateOf(client.currentKdf()) }
    var asking by remember { mutableStateOf<String?>(null) }
    var newSheet by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { words = withContext(Dispatchers.IO) { runCatching { client.myIdentityWords() }.getOrDefault(emptyList()) } }
    if (newSheet) return KitGate(client, fresh = true) { newSheet = false }
    val mb = (kdf?.m ?: 0) / 1024
    Page("How your vault is protected", { desk.back() }, "protected") {
        Text("Everything in it is locked on your own device before it goes anywhere. Your server keeps it, and can't read it. Neither can its admins, and no AI ever sees any of it.")
        Text("What the server does see: that you have a vault, how many things are in it, when they change, and who shares with whom.")
        if (client.preview) Text("It's a preview: nobody outside has checked how it's built yet. Keep a backup of anything you can't lose.")
        Section("Your safety words")
        Small("When somebody shares with you for the first time, they read these on their screen and you read them on yours. The same words mean nobody is in between.", Modifier.padding(horizontal = 4.dp))
        WordsBox(words, "identity-words")
        Section("Keys")
        if (client.kdfBelowMinimum()) Notice("Your server now asks for a stronger lock than this vault has. Make it stronger below.", tone = Tone.Warn)
        Lines(Modifier.testTag("key-settings")) {
            LineRow("Harder to guess at", Modifier.testTag("kdf-now"), detail = "Your password is stretched with $mb MB of memory, ${kdf?.t ?: 0} times over. More is safer, and opens slower on older devices.", first = true, end = {
                OutlinedButton({ asking = "memory" }, Modifier.padding(end = 6.dp).testTag("kdf-upgrade"), mb in 1..1023) { Text("Use ${mb * 2} MB") }
            })
            LineRow("A new Secret Key", detail = "For when somebody may have seen your recovery sheet. The old sheet stops working, and your other devices have to be added again.", end = {
                OutlinedButton({ asking = "key" }, Modifier.padding(end = 6.dp).testTag("rotate-key")) { Text("Make one") }
            })
        }
        Small("After either, your fingerprint has to be turned on again. If somebody has your vault password and an older copy of your vault, a new key doesn't stop them: change the passwords in it.", Modifier.padding(horizontal = 4.dp))
    }
    asking?.let { what ->
        val key = what == "key"
        PasswordSheet(if (key) "A new Secret Key" else "Harder to guess at", if (key) "Make a new one" else "Change it", { asking = null }, if (key) "Your old recovery sheet stops working. You save a new one right after this." else null, tag = "keys", onGo = { pw ->
            if (key) client.rotateSecretKey(pw).fill(0) else client.upgradeKdf(pw, client.currentKdf()?.let { it.copy(m = minOf(it.m * 2, 1048576)) })
        }) {
            Biometrics.forget()
            kdf = client.currentKdf()
            asking = null
            if (key) newSheet = true else desk.say("Your vault is harder to guess at now")
        }
    }
}

// ---- Filling, codes and passkeys on this phone -----------------------------------------------------------------------------

@Composable
internal fun FillingScreen() {
    val desk = desk
    val ctx = LocalContext.current
    val p = Pw.prefs
    var fills by remember { mutableStateOf(false) }
    var chrome by remember { mutableStateOf<Map<String, Boolean?>>(emptyMap()) }
    var passkeys by remember { mutableStateOf<Boolean?>(null) }
    var names by remember { mutableStateOf(p.namesWhileLocked) }
    var codes by remember { mutableStateOf(p.copyTotpAfterFill) }
    var pin by remember { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) {
        fills = runCatching { ctx.getSystemService(AutofillManager::class.java).hasEnabledAutofillServices() }.getOrDefault(false)
        chrome = ChromeSetup.installedChannels(ctx).associateWith { ChromeSetup.state(ctx, it) }
        passkeys = ChromeSetup.credentialProviderEnabled(ctx)
        onPauseOrDispose { }
    }
    if (pin) return Page("Passkey PIN", { pin = false }, "passkey-pin") { PasskeyPinSetting(desk.client) { pin = false } }

    @Composable
    fun step(title: String, on: Boolean, detail: String, tag: String, first: Boolean, go: () -> Unit) = LineRow(title, detail = if (on) "On" else detail, first = first, lead = {
        Icon(if (on) Marks.Check else Marks.Alert, null, Modifier.size(20.dp), tint = if (on) ink.successInk else ink.warningInk)
    }, end = { if (!on) OutlinedButton(go, Modifier.padding(end = 6.dp).testTag(tag)) { Text("Turn on") } })

    Page("Filling", { desk.back() }, "filling") {
        Section("In apps and on websites")
        Lines(Modifier.testTag("autofill-state")) {
            step("Fill my passwords in", fills, "Pick Passwords as this phone's autofill service", "autofill-enable", true) { openAutofillPicker(ctx) }
            if (Build.VERSION.SDK_INT >= 34) step("Passkeys", passkeys == true, "Turn Passwords on under Passwords and accounts", "credential-enable", false) { ChromeSetup.openCredentialSettings(ctx) }
            for ((pkg, on) in chrome) step(
                ChromeSetup.label(pkg), on == true,
                if (on == null) "This version doesn't say. Look in its settings, under Autofill services" else "It fills only from Google until you pick “Autofill using another service” in its settings, and start it again", "chrome-open-$pkg", false,
            ) { ChromeSetup.open(ctx, pkg) }
        }
        Small("Edge, Samsung Internet, Firefox and Brave have a setting of their own for this. Look there if nothing shows.", Modifier.padding(horizontal = 4.dp))
        Lines {
            SwitchRow("Show names while it's locked", names, "names-locked", "Which login it could fill, without opening your vault", first = true) {
                names = it
                p.namesWhileLocked = it
                if (desk.client.unlocked) org.promptly.sync.passwords.autofill.AutofillIndex.rebuild(ctx, desk.client)
            }
            SwitchRow("Copy the code after filling", codes, "copy-totp", "Ready to paste, for logins that ask for one") {
                codes = it
                p.copyTotpAfterFill = it
            }
        }
        MailCodesSetting(desk.client)
        Lines { LineRow("Passkey PIN", Modifier.testTag("open-passkey-pin"), detail = "Asked before a passkey is used", first = true) { pin = true } }
    }
}

internal fun openAutofillPicker(ctx: Context) {
    runCatching { ctx.startActivity(Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, Uri.parse("package:${ctx.packageName}"))) }
}

// ---- Trash -----------------------------------------------------------------------------------------------------------

@Composable
internal fun TrashScreen() {
    val desk = desk
    val client = desk.client
    val items = remember(desk.everything, desk.trashed) { runCatching { client.trash() }.getOrDefault(emptyList()).filter { !it.body.isSystem } }
    Page("Trash", { desk.back() }, "trash") {
        if (items.isEmpty()) return@Page Notice("Nothing here. What you delete stays for 30 days.", Modifier.testTag("trash-empty"))
        Lines {
            items.forEachIndexed { n, i ->
                LineRow(i.body.title, Modifier.testTag("trash-${i.body.title}"), detail = "Deleted ${dayText(i.updatedAt)}", first = n == 0, lead = { EntryTile(i) }, end = {
                    TextButton({ desk.act({ client.restoreItem(i.id) }) { desk.say("${i.body.title} is back"); desk.sync() } }, Modifier.testTag("trash-restore"), !desk.busy) { Text("Restore") }
                    IconPress(Marks.Trash, "Delete ${i.body.title} for good", Modifier.testTag("trash-purge")) {
                        desk.question = Question("Delete ${i.body.title} for good?", "Nobody can bring it back after this.", "Delete for good", danger = true) { desk.act({ client.purgeItem(i.id) }) { desk.say("Deleted for good"); desk.sync() } }
                    }
                })
            }
        }
        Small("Each one goes for good 30 days after you deleted it.", Modifier.padding(horizontal = 4.dp))
    }
}

// ---- Devices ----------------------------------------------------------------------------------------------------------------------

private val PLATFORM = mapOf("windows" to "Promptly for Windows", "android" to "Promptly for Android", "chromium" to "Browser", "firefox" to "Firefox", "web" to "Web browser")

@Composable
internal fun DevicesScreen() {
    val desk = desk
    val client = desk.client
    val ctx = LocalContext.current
    var devices by remember { mutableStateOf<List<DeviceOut>?>(null) }
    var requests by remember { mutableStateOf<List<DeviceRequestOut>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var again by remember { mutableIntStateOf(0) }
    // An approval holds the key its words were worked out from. It's never swapped for a newer
    // copy of the list: if the list stops agreeing with it, the answer is thrown away.
    var approval by remember { mutableStateOf<Pair<DeviceRequestOut, VaultClient.Approval>?>(null) }
    LaunchedEffect(again) {
        while (true) {
            withContext(Dispatchers.IO) { runCatching { withSession(client) { client.api.devices() to client.api.deviceRequests() } } }.onSuccess {
                devices = it.first
                requests = it.second.filter { r -> r.status == "pending" || r.status == "answered" }
                error = null
                if (approval?.second?.stillMatches(it.second) == false) {
                    approval = null
                    error = "That request changed or went away while you were looking, so it was thrown away. If it's still yours, start again."
                }
            }.onFailure { error = errorText(it) }
            delay(5000)
        }
    }
    fun look(r: DeviceRequestOut) = desk.act({ client.beginApproval(r.id, r.devicePub) }, { error = errorText(it) }) { approval = r to it }
    Page("Devices", { desk.back() }, "devices", sub = "A new phone or computer only needs your vault password.") {
        error?.let { ErrorCard(it) }
        requests.forEach { r ->
            Card(Modifier.fillMaxWidth().testTag("request-${r.code}"), Tone.Warn) {
                Row(Modifier.padding(start = 16.dp, top = 8.dp, end = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("${r.name} wants to join your vault.", Modifier.weight(1f))
                    TextButton({ look(r) }, Modifier.testTag("request-begin")) { Text("Look") }
                }
            }
        }
        val list = devices
        if (list == null) { if (error == null) Working("Looking…") } else if (list.isNotEmpty()) Lines {
            list.forEachIndexed { n, d ->
                LineRow(if (d.current) "${d.name}, this one" else d.name, Modifier.testTag("device-${d.name}"), Marks.Phone, (PLATFORM[d.platform] ?: d.platform) + (d.lastSeenAt?.let { ", last seen ${dayText(it)}" } ?: ""), first = n == 0, end = {
                    if (!d.current) TextButton({
                        desk.question = Question("Remove ${d.name}?", "It stops getting anything new. What's already on it stays there, locked with your vault password. If it's lost or stolen, change your vault password too.", "Remove", danger = true) {
                            desk.act({ client.api.revokeDevice(d.id) }) { desk.say("${d.name} removed"); again++ }
                        }
                    }, Modifier.testTag("device-revoke")) { Text("Remove") }
                })
            }
        }
        Section("New devices")
        JoinPanel()
        Lines {
            LineRow("A new device shows a square", Modifier.testTag("devices-scan"), Marks.Scan, "Scan it to let that one in", first = true) {
                // The square carries the request and the new device's key, so what's said yes to is what's
                // on that screen. A mismatch or an unknown request is refused.
                scanQr(ctx, { text -> desk.act({ client.requestForQr(text).let { it to client.beginApproval(it.id, it.devicePub) } }, { error = if (it is DeviceQr.Refused) it.message else errorText(it) }) { approval = it } }, { error = it })
            }
        }
    }
    approval?.let { (r, a) ->
        AlertDialog({ approval = null }, {}, Modifier.exposeTags(), title = { Text("Let ${r.name} in?") }, text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Only if you're setting up ${r.name} right now, and it shows the code ${r.code} and these words:")
                WordsBox(a.words, "approve-words")
                error?.let { ErrorCard(it) }
                Button({ desk.act({ client.finishApproval(a) }, { error = errorText(it) }) { approval = null; desk.say("${r.name} is in"); again++ } }, Modifier.fillMaxWidth().testTag("request-approve"), !desk.busy) { Text("They're the same, let it in") }
                RiskButton({ desk.act({ client.api.deviceRequestDeny(r.id) }, { error = errorText(it) }) { approval = null; desk.say("Refused"); again++ } }, Modifier.fillMaxWidth().testTag("request-deny"), !desk.busy) { Text("That's not me, refuse") }
            }
        })
    }
}

/** Whether the password alone is enough on a new device, and lifting a lock on that. */
@Composable
private fun JoinPanel() {
    val desk = desk
    val client = desk.client
    var state by remember { mutableStateOf<JoinStatus?>(null) }
    var on by remember { mutableStateOf(true) }
    var asking by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(again, desk.everything) {
        withContext(Dispatchers.IO) { runCatching { withSession(client) { client.api.joinStatus() to client.joinOn } } }.onSuccess {
            state = it.first
            on = it.second
        }
    }
    val s = state ?: return
    val works = on && s.saved
    // Decided, either way: nothing left to ask on the other screens.
    fun decided(text: String) {
        desk.quietly { client.store.setMeta("join_wanted", JsonPrimitive(false)) }
        desk.say(text)
        again++
    }
    s.lockedAt?.let { at ->
        Card(Modifier.fillMaxWidth(), Tone.Danger) {
            Column(Modifier.padding(16.dp), Arrangement.spacedBy(10.dp)) {
                Text("Locked since ${localTime(at)}: someone signed in to your Promptly account typed ten wrong vault passwords on a new device. If that wasn't you, change your Promptly password first.")
                OutlinedButton({ desk.act({ client.api.joinLift() }, { error = errorText(it) }) { decided("Unlocked") } }, Modifier.testTag("join-lift"), !desk.busy) { Text("It was me, unlock it") }
            }
        }
    }
    Lines(Modifier.testTag("join-panel")) {
        SwitchRow("Add devices with my vault password", works, "join-password", if (works) "A new phone or computer needs nothing else" else if (s.available) "Now a new one needs a yes from another device, or your recovery sheet" else "This server isn't set up for it", first = true, enabled = !desk.busy && (s.available || works)) {
            if (it) asking = true else desk.act({ client.setJoin(false) }, { e -> error = errorText(e) }) { decided("New devices ask another device now") }
        }
    }
    Small("For this, your server keeps your Secret Key, locked with your vault password and with a key that's in no backup. Someone who took the whole server would then have only your password left to guess, so a strong one matters. After ten wrong tries it locks, until you or an admin lifts that.", Modifier.padding(horizontal = 4.dp))
    error?.let { ErrorCard(it) }
    if (asking) PasswordSheet("Only my vault password", "Allow it", { asking = false }, "From now on you can add a phone or computer by signing in and typing your vault password.", onGo = { pw -> withSession(client) { client.setJoin(true, pw) } }) {
        asking = false
        decided("New devices need only your vault password")
    }
}

// ---- More tools ------------------------------------------------------------------------------------------------------------------------

@Composable
internal fun ToolsScreen() {
    val desk = desk
    val ctx = LocalContext.current
    var waiting by remember { mutableStateOf(false) }
    Page("More tools", { desk.back() }, "tools") {
        Lines {
            LineRow("Make a password", Modifier.testTag("open-generator"), Marks.Dice, "Any length, words, or by a site's rules", first = true) { desk.go(Go.Generator) }
            LineRow("Send something once", Modifier.testTag("open-sends"), Marks.Send, "A link that locks after it's been opened") { desk.go(Go.Sends) }
            LineRow("Take a code from a text message", Modifier.testTag("codes-sms"), Marks.Sms, if (waiting) "Waiting for the message…" else "Copies the code from the next one that comes in") {
                if (waiting) return@LineRow
                waiting = true
                SmsCode.start(desk.activity) { result ->
                    waiting = false
                    result.onSuccess { desk.copyText("Code from the message", it) }.onFailure { desk.say(it.message ?: "No code came in.", bad = true) }
                }
            }
            LineRow("Add codes with a square", Modifier.testTag("codes-scan"), Marks.Scan, "From a site, or everything from Google Authenticator") { scanQr(ctx, { addCodes(desk, it) }, { desk.say(it, bad = true) }) }
            LineRow("Travel mode", Modifier.testTag("open-travel"), Marks.Plane, "Takes what you choose off this phone for a while") { desk.go(Go.Travel) }
            LineRow("Put away", Modifier.testTag("open-archive"), Marks.Archive, "Kept, but out of the list") {
                desk.wanted = Sieve(archived = true)
                desk.at(Place.Vault)
            }
            LineRow("What happened", Modifier.testTag("open-activity"), Marks.Activity, "Sign-ins and changes, and from which device") { desk.go(Go.Activity) }
        }
    }
}

/** One code, or all of them at once from Google Authenticator's own square. */
internal fun addCodes(desk: Desk, text: String) = desk.act({
    val vault = desk.client.personalVaultId()
    val codes = if (text.startsWith("otpauth-migration:")) Totp.parseMigration(text).codes else listOf(Totp.parseOtpauth(text))
    codes.map { c -> desk.client.saveNew(vault, newBody("totp", c.issuer ?: c.label ?: "One-time code").withTotp(c).withText("username", c.label)) }
}) { made ->
    desk.say(if (made.size == 1) "${made[0].body.title} is in" else "${made.size} codes are in", Offer("Show") {
        desk.wanted = Sieve(chip = Show.Chip.Codes)
        desk.at(Place.Vault)
    })
    desk.sync()
}

@Composable
internal fun GeneratorScreen() {
    val desk = desk
    var mode by remember { mutableIntStateOf(0) }
    var opts by remember { mutableStateOf(Generator.PasswordOptions(20, true, true, true, true, true)) }
    var words by remember { mutableIntStateOf(5) }
    var between by remember { mutableStateOf("-") }
    var capital by remember { mutableStateOf(false) }
    var number by remember { mutableStateOf(false) }
    var pin by remember { mutableIntStateOf(6) }
    var letters by remember { mutableStateOf(false) }
    var site by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var tag by remember { mutableStateOf("") }
    var out by remember { mutableStateOf("") }
    var turn by remember { mutableIntStateOf(0) }
    LaunchedEffect(mode, opts, words, between, capital, number, pin, letters, site, email, tag, turn) {
        out = runCatching {
            when (mode) {
                0 -> Generator.forSite(site.trim().ifEmpty { null }, opts)
                1 -> Generator.passphrase(words, between, capital, number)
                2 -> Generator.pin(pin)
                else -> if (email.isNotBlank() && tag.isNotBlank()) Generator.plusAddress(email.trim(), tag) else Generator.username(letters)
            }
        }.getOrElse { it.message ?: "" }
    }

    @Composable
    fun slide(label: String, value: Int, range: IntRange, onChange: (Int) -> Unit) = Column {
        Text(label, Modifier.padding(horizontal = 4.dp), fontWeight = FontWeight.Medium)
        Slider(value.toFloat(), { onChange(it.toInt()) }, Modifier.testTag("gen-length").semantics { contentDescription = label }, valueRange = range.first.toFloat()..range.last.toFloat(), colors = SliderDefaults.colors(thumbColor = ink.accent, activeTrackColor = ink.accent, inactiveTrackColor = ink.insetStrong))
    }
    Page("Make a password", { desk.back() }, "generator") {
        SensitiveWhile(true)
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
            listOf("Random", "Words", "PIN", "Name").forEachIndexed { i, l -> FilterChip(mode == i, { mode = i }, { Text(l) }, Modifier.testTag("gen-mode-$i")) }
        }
        Lines {
            Row(Modifier.padding(start = 16.dp, end = 6.dp).heightIn(min = 60.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(if (mode == 3) AnnotatedString(out) else coloured(out), Modifier.weight(1f).padding(vertical = 12.dp).testTag("gen-output"), fontSize = 17.sp)
                IconPress(Marks.Refresh, "Another one", Modifier.testTag("gen-again")) { turn++ }
                IconPress(Marks.Copy, "Copy it", Modifier.testTag("gen-copy")) { desk.copyText(if (mode == 3) "Name" else if (mode == 2) "PIN" else "Password", out, mode != 3) }
            }
        }
        if (mode != 3) StrengthLine(out)
        when (mode) {
            0 -> {
                slide("${opts.length} characters", opts.length, 8..64) { opts = opts.copy(length = it) }
                Lines {
                    SwitchRow("Small letters", opts.lower, "gen-lower", first = true) { opts = opts.copy(lower = it) }
                    SwitchRow("Capital letters", opts.upper, "gen-upper") { opts = opts.copy(upper = it) }
                    SwitchRow("Numbers", opts.digits, "gen-digits") { opts = opts.copy(digits = it) }
                    SwitchRow("Signs", opts.symbols, "gen-symbols") { opts = opts.copy(symbols = it) }
                    SwitchRow("Leave out look-alikes", opts.avoidAmbiguous, "gen-ambiguous", "O and 0, l and 1") { opts = opts.copy(avoidAmbiguous = it) }
                }
                OutlinedTextField(site, { site = it }, Modifier.fillMaxWidth().testTag("gen-site"), label = { Text("For a site, by its own rules if they're known") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
            }
            1 -> {
                slide("$words words", words, 3..12) { words = it }
                OutlinedTextField(between, { between = it.take(3) }, Modifier.fillMaxWidth(), label = { Text("Between words") }, singleLine = true)
                Lines {
                    SwitchRow("Capital at the start", capital, "gen-capital", first = true) { capital = it }
                    SwitchRow("Add a number", number, "gen-number") { number = it }
                }
            }
            2 -> slide("$pin digits", pin, 4..12) { pin = it }
            3 -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(!letters, { letters = false }, { Text("Words") })
                    FilterChip(letters, { letters = true }, { Text("Letters") })
                }
                Section("Or your own address with a tag")
                Small("Its mail lands in your inbox, and shows you who passed it on. Your email provider has to support it.", Modifier.padding(horizontal = 4.dp))
                PlusAddressPanel(desk.client, email, { email = it }, tag, { tag = it }, out)
            }
        }
    }
}

/** Travel mode: chosen vaults come off this phone until you're back. */
@Composable
internal fun TravelScreen() {
    val desk = desk
    val client = desk.client
    var vaults by remember { mutableStateOf<List<VaultClient.VaultInfo>>(emptyList()) }
    var chosen by remember { mutableStateOf<Set<String>>(emptySet()) }
    var asking by remember { mutableStateOf(false) }
    LaunchedEffect(desk.everything, desk.vaults) { vaults = withContext(Dispatchers.IO) { runCatching { client.vaults() }.getOrDefault(emptyList()) } }
    val away = vaults.filter { it.vault.hidden }
    fun name(v: VaultClient.VaultInfo) = if (v.vault.kind == "personal") "What's only yours" else if (client.isDirect(v.vault.id)) "Shared with ${desk.nameOf(v.vault.id)}" else v.displayName
    Page("Travel mode", { desk.back() }, "travel", sub = "Takes what you choose off this phone, so somebody looking through it at a border can't find it, even if you open your vault for them.") {
        if (away.isNotEmpty()) {
            Notice("Off this phone: ${away.joinToString(", ") { name(it).replaceFirstChar { c -> if (it.vault.kind == "personal" || client.isDirect(it.vault.id)) c.lowercaseChar() else c } }}.", Modifier.testTag("travel-hidden"), Tone.Warn)
            Button({ asking = true }, Modifier.fillMaxWidth().testTag("travel-end")) { Text("Bring them back") }
        } else {
            Lines { vaults.filter { client.chosen(it.vault) }.forEachIndexed { n, v -> SwitchRow(name(v), v.vault.id in chosen, "travel-hide-${v.displayName}", first = n == 0) { on -> chosen = if (on) chosen + v.vault.id else chosen - v.vault.id } } }
            Button({
                desk.question = Question("Take them off this phone?", "They stay on your server, and come back when you turn travel mode off with your vault password.", "Take them off") {
                    desk.act({ client.setTravelHidden(chosen.toList()) }) { chosen = emptySet(); desk.say("They're off this phone") }
                }
            }, Modifier.fillMaxWidth().testTag("travel-start"), chosen.isNotEmpty() && !desk.busy) { Text("Take them off this phone") }
        }
        Small("It only helps if whoever looks can't reach your server, and if you don't turn it off for them.", Modifier.padding(horizontal = 4.dp))
    }
    if (asking) PasswordSheet("Bring them back", "Bring them back", { asking = false }, tag = "travel", onGo = { withSession(client) { client.endTravel(it) } }) {
        asking = false
        desk.scope.launch { desk.reread() }
        desk.say("Everything's back")
    }
}

@Composable
internal fun ActivityScreen() {
    val desk = desk
    var rows by remember { mutableStateOf<List<ActivityOut>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { withContext(Dispatchers.IO) { runCatching { withSession(desk.client) { desk.client.api.activity() } } }.onSuccess { rows = it }.onFailure { error = errorText(it) } }
    Page("What happened", { desk.back() }, "activity", sub = "It never says which logins.") {
        error?.let { ErrorCard(it) }
        val list = rows
        if (list == null) { if (error == null) Working("Looking…") } else if (list.isEmpty()) Notice("Nothing yet.", Modifier.testTag("activity-empty"))
        else Lines { list.forEachIndexed { i, r -> LineRow(ActivityLog.text(r.event), Modifier.testTag("activity-$i"), detail = localTime(r.at), first = i == 0) } }
    }
}

// ---- Bringing in and saving a copy --------------------------------------------------------------------------------------------------------

private class Source(val id: String, val name: String, val note: String?, vararg val steps: String)

private val SOURCES = listOf(
    Source("google", "Google or Chrome", null, "Open Chrome, then its settings, then Google Password Manager", "Choose the settings wheel, then Export passwords", "Choose the file it saved"),
    Source("1password", "1Password", null, "Open 1Password on a computer", "Choose File, Export, and your account", "Pick 1PUX, so notes and files come along", "Bring the file to this phone, and choose it"),
    Source("bitwarden", "Bitwarden", null, "Open Bitwarden, then Settings, Vault, Export vault", "Pick .json, or .json with a password", "Choose the file it saved"),
    Source("apple", "Apple Passwords", null, "Open Passwords on a Mac", "Choose File, Export All Passwords", "Bring the file to this phone, and choose it"),
    Source("proton", "Proton Pass", null, "Open Proton Pass, then Settings, Export", "Pick ZIP without PGP", "Choose the file it saved"),
    Source("firefox", "Firefox", null, "Open Passwords from Firefox's menu", "Choose the three dots, then Export passwords", "Choose the file it saved"),
)
private val OTHER = Source("other", "Another file", "LastPass, Dashlane, KeePass, Aegis, 2FAS, a Promptly backup, a Credential Exchange file, or any table saved as CSV. Export it there, then choose the file here.")

@Composable
internal fun Steps(steps: List<String>) = steps.forEachIndexed { n, t ->
    Row(Modifier.padding(horizontal = 4.dp), Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(26.dp).clip(CircleShape).background(ink.well), contentAlignment = Alignment.Center) { Text("${n + 1}", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
        Text(t, Modifier.weight(1f))
    }
}

@Composable
internal fun TransferScreen() {
    val desk = desk
    val client = desk.client
    val ctx = LocalContext.current
    var from by remember { mutableStateOf<Source?>(null) }
    var file by remember { mutableStateOf<Pair<String, ByteArray>?>(null) }
    var password by remember { mutableStateOf("") }
    var needs by remember { mutableStateOf<String?>(null) }
    var result by remember { mutableStateOf<ImportResult?>(null) }
    var fresh by remember { mutableStateOf<List<Imported>>(emptyList()) }
    var here by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var done by remember { mutableStateOf<Pair<Int, String>?>(null) }

    fun read(name: String, bytes: ByteArray, pw: String?) {
        val asked = needs
        busy = if (pw == null) "Reading…" else "Opening it. A KeePass file can take a while…"
        error = null
        needs = null
        // A file chooses how much memory its password takes. It gets half of what's free at most.
        runCatching {
            val memory = android.app.ActivityManager.MemoryInfo()
            ctx.getSystemService(android.app.ActivityManager::class.java).getMemoryInfo(memory)
            Kdbx.memoryLimit = memory.availMem / 2
        }
        desk.scope.launch {
            val r = withContext(Dispatchers.IO) {
                runCatching { Importers.importFile(name, bytes, pw).let { it to Importers.dedupe(it.items, runCatching { client.allItems().map { i -> i.body } }.getOrDefault(emptyList())) } }
            }
            busy = null
            r.onSuccess { (res, parts) ->
                result = res
                fresh = parts.first
                here = parts.second
                password = ""
                file = null
            }.onFailure { e ->
                if (e is NeedsPasswordError) needs = e.format else {
                    error = e.message ?: "That file can't be read."
                    // Most likely mistyped: the same file, once more.
                    if (pw != null) needs = asked
                }
            }
        }
    }
    fun take(name: String, bytes: ByteArray) {
        file = name to bytes
        password = ""
        result = null
        read(name, bytes, null)
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) desk.scope.launch {
            withContext(Dispatchers.IO) { runCatching { displayName(ctx, uri) to ctx.contentResolver.openInputStream(uri)!!.use { Importers.readLimited(it) } } }
                .onSuccess { (name, bytes) -> take(name, bytes) }.onFailure { error = (it as? IllegalArgumentException)?.message ?: "That file can't be opened." }
        }
    }
    fun save() {
        val list = fresh
        val format = result?.format ?: ""
        result = null
        busy = "Locking and saving…"
        desk.scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { saveImported(client, list) { d, t -> busy = "Saved $d of $t" } } }
            busy = null
            desk.reread()
            r.onSuccess {
                done = list.size to (Importers.AFTER_IMPORT[format] ?: "")
                desk.lookOver(after = 300)
            }.onFailure { error = errorText(it) }
        }
    }
    val back = {
        if (result != null || needs != null) {
            result = null
            needs = null
            file = null
            error = null
        } else if (from != null && done == null) from = null else desk.back()
    }
    Page("Bring in passwords", back, "transfer", sub = if (done == null && result == null) "They're read on this phone and locked before they go anywhere." else null) {
        error?.let { ErrorCard(it) }
        busy?.let { return@Page Box(Modifier.testTag("transfer-busy")) { Working(it) } }
        val res = result
        val d = done
        val source = from
        when {
            d != null -> {
                Big(Marks.Check, if (d.first == 1) "One is in" else "All ${d.first} are in", "Now delete the file you exported, and empty the bin. Anyone who finds it could read them all.", Modifier.testTag("transfer-message"))
                if (d.second.isNotEmpty()) Small(d.second, Modifier.padding(horizontal = 4.dp))
                Button({ desk.at(Place.Vault) }, Modifier.fillMaxWidth().testTag("import-show")) { Text("Show my vault") }
                TextButton({ desk.at(Place.Check) }, Modifier.fillMaxWidth()) { Text("See which ones to change") }
            }
            needs != null -> {
                SecretField(password, { password = it }, "This $needs file has a password", "import-password", onDone = { file?.let { (n, b) -> if (password.isNotEmpty()) read(n, b, password) } })
                Button({ file?.let { (n, b) -> read(n, b, password) } }, Modifier.fillMaxWidth().testTag("import-open"), password.isNotEmpty()) { Text("Open it") }
            }
            res != null -> {
                val notes = fresh.count { it.body.kind == "note" }
                Column(Modifier.padding(horizontal = 4.dp).testTag("import-preview"), Arrangement.spacedBy(4.dp)) {
                    Text(if (fresh.isEmpty()) "Nothing new in there" else "${fresh.size} ${if (fresh.size == 1) "is" else "are"} new", Modifier.testTag("import-summary"), style = MaterialTheme.typography.titleLarge)
                    Small("From ${res.format}." + (if (here > 0) " $here ${if (here == 1) "is here already and gets" else "are here already and get"} left alone." else "") + if (notes > 0) " $notes ${if (notes == 1) "comes in as a note" else "come in as notes"}." else "")
                }
                if (res.warnings.isNotEmpty()) Notice(res.warnings.take(10).joinToString("\n") + if (res.warnings.size > 10) "\nAnd ${res.warnings.size - 10} more." else "", tone = Tone.Warn)
                if (fresh.isNotEmpty()) Lines {
                    fresh.take(50).forEachIndexed { n, i -> LineRow(i.body.title, Modifier.testTag("import-row-${i.body.title}"), detail = i.body.username, first = n == 0) }
                    if (fresh.size > 50) LineRow("And ${fresh.size - 50} more")
                }
                if (fresh.isNotEmpty()) Button({ save() }, Modifier.fillMaxWidth().testTag("import-confirm")) { Text(if (fresh.size == 1) "Bring it in" else "Bring them in") }
                TextButton({ back() }, Modifier.fillMaxWidth()) { Text(if (fresh.isEmpty()) "Back" else "Not now") }
            }
            source != null -> {
                Section(source.name)
                source.note?.let { Text(it, Modifier.padding(horizontal = 4.dp)) }
                Steps(source.steps.toList())
                Button({ picker.launch(arrayOf("*/*")) }, Modifier.fillMaxWidth().testTag("import-pick")) { Text("Choose the file") }
            }
            else -> {
                Section("Where are they now?")
                Lines {
                    SOURCES.forEachIndexed { n, s -> LineRow(s.name, Modifier.testTag("import-from-${s.id}"), first = n == 0) { from = s } }
                    LineRow("Another file", Modifier.testTag("import-from-other"), detail = "LastPass, Dashlane, KeePass, a Promptly backup, any CSV") { from = OTHER }
                }
                Section("One-time codes from Google Authenticator")
                Small("In that app: Transfer accounts, Export. It shows a square. If it's on this phone too, take that picture with another one.", Modifier.padding(horizontal = 4.dp))
                OutlinedButton({ scanQr(ctx, { take("authenticator-transfer.txt", it.toByteArray()) }, { error = it }) }, Modifier.testTag("import-scan")) {
                    Icon(Marks.Scan, null, Modifier.size(18.dp))
                    Text("Scan it")
                }
            }
        }
    }
}

/** One locked file with everything in it, or the same in the clear for moving away. */
@Composable
internal fun BackupScreen() {
    val desk = desk
    val client = desk.client
    val ctx = LocalContext.current
    val fields = remember { NewPassword() }
    var master by remember { mutableStateOf("") }
    var typed by remember { mutableStateOf("") }
    var moving by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var text by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val made = text
        text = null
        if (uri != null && made != null) desk.scope.launch {
            withContext(Dispatchers.IO) {
                runCatching {
                    ctx.contentResolver.openOutputStream(uri, "wt")!!.use { it.write(made.first.toByteArray()) }
                    runCatching { client.api.noteExport() }
                }
            }.onSuccess {
                if (made.second) Pw.prefs.exportLast = System.currentTimeMillis()
                desk.say(if (made.second) "Saved. Keep it somewhere else than this phone" else "Saved. Delete it as soon as you're done")
                desk.back()
            }.onFailure { error = "That file couldn't be saved." }
        }
    }
    /** Someone at an open vault shouldn't be able to walk off with everything. */
    fun make(name: String, locked: Boolean, write: (List<Item>) -> String) {
        val pw = master
        busy = true
        error = null
        desk.scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { client.must(pw); write(client.exportable()) } }
            busy = false
            r.onSuccess {
                text = it to locked
                master = ""
                typed = ""
                fields.clear()
                saver.launch(name)
            }.onFailure { error = errorText(it) }
        }
    }
    val day = java.time.LocalDate.now()
    if (moving) return Page("Save without a lock", { moving = false; error = null }, "export-plain-page") {
        ErrorCard("Anyone who gets this file can read all your passwords. Delete it as soon as you're done, and empty the bin.")
        SecretField(master, { master = it }, "Your vault password", "export-master")
        OutlinedTextField(typed, { typed = it }, Modifier.fillMaxWidth().testTag("export-typed"), label = { Text("Type EXPORT to go on") }, singleLine = true)
        error?.let { ErrorCard(it) }
        val may = !busy && typed.trim() == "EXPORT" && master.isNotEmpty()
        RiskButton({ make("promptly-vault-$day.csv", false) { Exporter.plainCsv(it) } }, Modifier.fillMaxWidth().testTag("export-kind-csv"), may) { Text("Only logins, as CSV") }
        RiskButton({ make("promptly-vault-$day.json", false) { Exporter.plainJson(it) } }, Modifier.fillMaxWidth().testTag("export-kind-json"), may) { Text("Everything, as JSON") }
    }
    Page("Save a backup", { desk.back() }, "export-now", sub = "One locked file with everything in it. It opens with a password you choose now, even if this server is gone.") {
        SecretField(master, { master = it }, "Your vault password", "reminder-master")
        NewPasswordFields(fields, "reminder-password", "A password for this file")
        error?.let { ErrorCard(it) }
        Button({
            error = fields.problem()
            val pw = fields.password
            if (error == null) make("promptly-vault-backup-$day.json", true) { Exporter.encrypted(it, pw) }
        }, Modifier.fillMaxWidth().testTag("reminder-save"), !busy && master.isNotEmpty() && fields.filled) { Text("Save the file") }
        if (busy) Working("Locking it…")
        Small("To open it again: Bring in passwords, Another file. Things shared with you to fill only aren't in it.", Modifier.padding(horizontal = 4.dp))
        TextButton({ moving = true; error = null }, Modifier.testTag("export-plain")) { Text("Moving to another app") }
    }
}

// ---- Send something once ---------------------------------------------------------------------------------------------------------------------

private class Posting(val id: String, val link: String, val rooms: Boolean)

@Composable
internal fun SendsScreen() {
    val desk = desk
    val client = desk.client
    val ctx = LocalContext.current
    var list by remember { mutableStateOf<List<SendOut>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var making by remember { mutableStateOf(false) }
    var posting by remember { mutableStateOf<Posting?>(null) }
    var again by remember { mutableIntStateOf(0) }
    val records = remember(desk.everything) { runCatching { client.sendRecords() }.getOrDefault(emptyMap()) }
    LaunchedEffect(again) { withContext(Dispatchers.IO) { runCatching { withSession(client) { client.api.sends() } } }.onSuccess { list = it }.onFailure { error = errorText(it) } }
    if (making) return NewSend({ making = false }) { again++ }
    Page("Send something once", { desk.back() }, "sends", sub = "A link for a password or a file, for somebody without an account here. It locks after it's been opened, or after a few days.") {
        Button({ making = true }, Modifier.fillMaxWidth().testTag("send-new")) { Text("New link") }
        error?.let { ErrorCard(it) }
        val rows = list
        if (rows == null) { if (error == null) Working("Looking…") } else if (rows.isEmpty()) Notice("Nothing sent right now.")
        else Lines {
            rows.forEachIndexed { n, s ->
                val rec = records[s.id]
                val over = SendRecords.finished(s)
                // Written by anything that can write to your vault, so a link is checked before it's handed on.
                val good = rec != null && SendRecords.isLinkTo(s.id, rec.link, client.api.baseUrl)
                val more = listOfNotNull(
                    if (good && !over) Choice("Send it in Rooms", "send-rooms", Marks.People) { posting = Posting(s.id, rec!!.link, true) } else null,
                    if (good && !over) Choice("Send it by Mail", "send-mail", Marks.Mail) { posting = Posting(s.id, rec!!.link, false) } else null,
                    Choice(if (over) "Remove from the list" else "Stop the link", "send-delete", Marks.Trash, danger = true) { desk.act({ client.deleteSend(s.id) }) { desk.say("The link is gone"); again++ } },
                )
                val left = s.viewsLeft
                LineRow(
                    // Only your own vault knows what it's called. Sent elsewhere and not synced yet, it isn't known here.
                    rec?.title ?: "Sent from another device", Modifier.testTag("send-row"),
                    detail = if (over) "Finished" else if (rec != null && !good) "Its saved link doesn't point at this one, so it isn't offered here" else
                        "Works until ${localTime(s.expiresAt)}" + (if (left == null) "" else if (left == 1) ", opens once more" else ", opens $left more times") + if (s.hasPassword) ", with a password" else "",
                    first = n == 0, end = {
                        if (good && !over) IconPress(Marks.Copy, "Copy link", Modifier.testTag("send-copy-again")) { desk.copyText("Link", rec!!.link) }
                        MoreMenu("More for this link", more, "send-more")
                    },
                )
            }
        }
    }
    posting?.let { PostSend(it) { posting = null } }
}

@Composable
private fun NewSend(onBack: () -> Unit, onMade: () -> Unit) {
    val desk = desk
    val client = desk.client
    val ctx = LocalContext.current
    var title by remember { mutableStateOf("") }
    var text by remember { mutableStateOf("") }
    var file by remember { mutableStateOf<Uri?>(null) }
    var fileName by remember { mutableStateOf("") }
    var days by remember { mutableIntStateOf(7) }
    var views by remember { mutableStateOf("1") }
    var password by remember { mutableStateOf("") }
    var made by remember { mutableStateOf<String?>(null) }
    var locked by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            file = uri
            fileName = displayName(ctx, uri)
        }
    }
    fun make() {
        error = if (password.isNotEmpty() && password.length < 8) "Use at least 8 characters for the password, or leave it empty." else null
        if (error != null) return
        val uri = file
        val pw = password
        desk.act({
            val called = title.ifBlank { if (uri != null) fileName else "Text" }
            val payload = if (uri != null) SecureSend.filePayload(called, fileName, ctx.contentResolver.getType(uri), ctx.contentResolver.openInputStream(uri)!!.use { it.readBytes() }) else SecureSend.textPayload(called, text)
            SecureSend.create(client.api, payload, days, views.toIntOrNull(), pw.ifEmpty { null }).also { client.recordSend(called, it.link, it.id) }
        }, { error = errorText(it) }) {
            made = it.link
            locked = pw.isNotEmpty()
            password = ""
            text = ""
            onMade()
        }
    }
    made?.let { link ->
        return Page("Your link is ready", onBack, "send-made") {
            Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(Tokens.rCard)).background(ink.inset).padding(16.dp)) { Text(link, Modifier.testTag("send-link"), fontSize = 13.sp, fontFamily = FontFamily.Monospace) }
            Button({ desk.copyText("Link", link) }, Modifier.fillMaxWidth().testTag("send-copy")) { Text("Copy link") }
            if (locked) Notice("Tell them the password some other way, not in the same message as the link.", Modifier.testTag("send-password-note"))
            TextButton(onBack, Modifier.fillMaxWidth()) { Text("Done") }
        }
    }
    Page("A new link", onBack, "send-form") {
        OutlinedTextField(title, { title = it }, Modifier.fillMaxWidth().testTag("send-title"), label = { Text("What is it? They see this too") }, singleLine = true)
        if (file == null) OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth().testTag("send-text"), label = { Text("What to send") }, minLines = 3)
        Lines {
            if (file == null) LineRow("A file instead", Modifier.testTag("send-file"), Marks.Clip, "Up to 7 MB", first = true) { picker.launch(arrayOf("*/*")) }
            else LineRow(fileName, icon = Marks.Clip, first = true, end = { IconPress(Marks.Close, "Take the file off") { file = null } })
        }
        Pick("Lasts", listOf(1 to "1 day", 3 to "3 days", 7 to "7 days", 14 to "14 days", 30 to "30 days"), days, "send-days") { days = it }
        OutlinedTextField(views, { v -> views = v.filter { it.isDigit() }.take(4) }, Modifier.fillMaxWidth().testTag("send-views"), label = { Text("How many times it can open, empty for no limit") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
        SecretField(password, { password = it }, "A password, if you want one", "send-password")
        error?.let { ErrorCard(it) }
        Button({ make() }, Modifier.fillMaxWidth().testTag("send-create"), !desk.busy && (file != null || text.isNotBlank())) { Text("Make the link") }
        if (desk.busy) Working("Locking it…")
    }
}

/** The link, never what's behind it: there's no field to put a secret in, the record is checked
 *  to really be a link to this one, and the server writes the message around it. */
@Composable
private fun PostSend(p: Posting, onClose: () -> Unit) {
    val desk = desk
    val api = desk.client.api
    var who by remember { mutableStateOf<String?>(null) }
    var to by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { desk.loadPeople() }
    AlertDialog(onClose, {
        Button({
            if (!SendRecords.isLinkTo(p.id, p.link, api.baseUrl)) error = "That isn't a link to this one, so it wasn't sent."
            else desk.act({ if (p.rooms) api.sendViaRooms(p.id, p.link, who!!) else api.sendViaMail(p.id, p.link, to.trim()) }, { error = errorText(it) }) {
                desk.say(if (p.rooms) "Posted in Rooms" else "Queued in Mail")
                onClose()
            }
        }, Modifier.testTag("send-post-go"), !desk.busy && if (p.rooms) who != null else to.isNotBlank()) { Text("Send the link") }
    }, Modifier.exposeTags(), { TextButton(onClose, Modifier.testTag("send-post-cancel")) { Text("Cancel") } }, { Text(if (p.rooms) "Send in Rooms" else "Send by Mail") }, {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("The link passes through your Promptly server this way, and the link is enough to open it unless it has a password. Copying the link and sending it some other way is safer.")
            if (p.rooms) Pick("Who to", listOf("" to "Choose someone") + desk.people.map { it.id to it.username }, who ?: "", "send-post-who") { who = it.ifEmpty { null } }
            else OutlinedTextField(to, { to = it }, Modifier.fillMaxWidth().testTag("send-post-to"), label = { Text("Their email address") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
            error?.let { ErrorCard(it) }
        }
    })
}
