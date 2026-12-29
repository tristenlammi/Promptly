// Where the vault meets the rest of Promptly, on a phone: the activity log, and the web vault's
// Connections screens. What the server hands over is compared with the vault here, and shown as text.
package org.promptly.sync.passwords.ui

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import org.promptly.sync.Api
import org.promptly.sync.Store
import org.promptly.sync.passwords.Clip
import org.promptly.sync.passwords.Links
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.ScopeConnect
import org.promptly.sync.passwords.core.ApiError
import org.promptly.sync.passwords.core.DriveFile
import org.promptly.sync.passwords.core.DriveFiles
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.PasskeyPin
import org.promptly.sync.passwords.core.PinCheck
import org.promptly.sync.passwords.core.SecurityEvent
import org.promptly.sync.passwords.core.SecurityEvents
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.VaultApi
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.WrongAccountError
import org.promptly.sync.passwords.core.parseInstant

/** The server's time, in this phone's zone and format. */
fun localTime(iso: String): String = parseInstant(iso)?.let {
    DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(it)
} ?: ""

/** A request that needs a live vault session: if it's ended while the keys are here, prove again once. */
fun <T> withSession(client: VaultClient, block: () -> T): T = try {
    block()
} catch (e: ApiError) {
    if (e.status != 401) throw e
    client.reprove()
    block()
}

/** The passkey PIN, set or changed here as well as the first time a passkey's used. Changing it
 *  takes the vault password or the PIN it replaces, and wrong PINs here count the same. */
@Composable
fun PasskeyPinSetting(client: VaultClient, onDone: () -> Unit) {
    var isSet by remember { mutableStateOf<Boolean?>(null) }
    var proof by remember { mutableStateOf("") }
    var pin by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var done by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { isSet = withContext(Dispatchers.IO) { PasskeyPin.of(client) != null } }

    fun save() {
        error = null
        done = null
        PasskeyPin.problem(pin)?.let {
            error = it
            return
        }
        if (pin != again) {
            error = "Those two aren't the same."
            return
        }
        busy = true
        val typedProof = proof
        val next = pin
        scope.launch {
            val r = withContext(Dispatchers.IO) {
                runCatching {
                    val current = PasskeyPin.of(client)
                    var ok = client.checkPassword(typedProof)
                    if (!ok && current != null && typedProof.isNotEmpty() && typedProof.all { it in '0'..'9' }) {
                        when (val c = PasskeyPin.check(client.store, current, typedProof)) {
                            PinCheck.Ok -> ok = true
                            is PinCheck.Wrong -> {
                                if (c.left == 0) {
                                    Pw.lock("five wrong passkey PINs")
                                    return@runCatching PasskeyPin.LOCKED_TEXT
                                }
                                return@runCatching "That isn't your vault password or your passkey PIN. ${c.left} ${if (c.left == 1) "try" else "tries"} left before your vault locks."
                            }
                        }
                    }
                    if (!ok) return@runCatching if (current != null) "That isn't your vault password or your passkey PIN." else "That vault password isn't right."
                    PasskeyPin.save(client, PasskeyPin.make(next))
                    PasskeyPin.clearTries(client.store)
                    null
                }.getOrElse { errorText(it) }
            }
            busy = false
            if (r != null) {
                error = r
            } else {
                done = if (isSet == true) "Passkey PIN changed." else "Passkey PIN set."
                isSet = true
                proof = ""
                pin = ""
                again = ""
            }
        }
    }

    val known = isSet ?: return Working("Looking…")
    Text(
        if (known) "Asked each time you sign in with a passkey or make one, on all your devices. Five wrong in a row locks your vault." else "Asked before a passkey is used. You're asked to choose one the first time, or you can do it here.",
        Modifier.padding(horizontal = 4.dp).testTag("passkey-pin-state"), color = ink.textMuted,
    )
    SecretField(proof, { proof = it }, if (known) "Vault password, or your passkey PIN now" else "Vault password", "passkey-pin-proof")
    PinField(pin, { pin = it }, "New passkey PIN", "passkey-pin-new", { save() })
    Small("4 to 12 digits, and not an easy one like 1234.", Modifier.padding(horizontal = 4.dp))
    PinField(again, { again = it }, "Type the new PIN again", "passkey-pin-again", { save() })
    error?.let { ErrorCard(it) }
    done?.let { Notice(it, Modifier.testTag("passkey-pin-done"), Tone.Good, "Done" to onDone) }
    Button({ save() }, Modifier.fillMaxWidth().testTag("passkey-pin-save"), !busy && proof.isNotEmpty() && pin.isNotEmpty() && again.isNotEmpty()) { Text(if (known) "Change passkey PIN" else "Set passkey PIN") }
}

// ---- Mail codes, and adding what a phone needs for them ----------------------------------------

@Composable
fun MailCodesSetting(client: VaultClient) {
    var on by remember { mutableStateOf(Pw.prefs.mailCodes) }
    // Back from the browser, maybe through an unlock: where it got to shows here.
    var needScope by remember { mutableStateOf(ScopeConnect.active) }
    var added by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun set(want: Boolean) {
        error = null
        if (!want) {
            on = false
            Pw.prefs.mailCodes = false
            needScope = false
        } else {
            busy = true
            scope.launch {
                val r = withContext(Dispatchers.IO) { runCatching { client.api.devices().firstOrNull { it.current }?.scopes } }
                busy = false
                r.onSuccess { scopes ->
                    if (scopes != null && "mail_codes" in scopes) {
                        on = true
                        Pw.prefs.mailCodes = true
                    } else {
                        needScope = true
                    }
                }.onFailure { error = errorText(it) }
            }
        }
    }
    Lines { SwitchRow("Codes from my email", on, "mail-codes", "Offers the code or sign-in link from Promptly Mail when a site asks for one", first = true, enabled = !busy) { set(it) } }
    Small("Your phone asks your server for your mail of the last ten minutes, and compares who sent it with the site itself. Your server isn't told which site, and nothing is filled in until you tap it.", Modifier.padding(horizontal = 4.dp))
    error?.let { ErrorCard(it) }
    if (needScope) MailScopePanel(client, "This phone was connected before email codes, so it isn't allowed to read them yet. Connecting it again adds that. Your vault and everything on this phone stay as they are.", turnsOnMail = true) {
        needScope = false
        added = true
        on = Pw.prefs.mailCodes
    }
    if (added) Notice("This phone is connected for your email now.", Modifier.testTag("mail-scope-done"), Tone.Good)
}

/** A device token's scopes are fixed when it's made, so this makes a new one and drops the old one:
 *  the app password if this phone has one that's allowed, or a code approved in a browser. */
@Composable
fun MailScopePanel(client: VaultClient, why: String, turnsOnMail: Boolean = false, onDone: () -> Unit) {
    val ctx = LocalContext.current
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val connecting by ScopeConnect.state.collectAsState()
    val code = (connecting as? ScopeConnect.State.Waiting)?.code

    // What the browser came to, which may have been while the vault was locked and this wasn't here.
    LaunchedEffect(connecting) {
        when (val c = connecting) {
            ScopeConnect.State.Done -> {
                ScopeConnect.clear()
                busy = false
                onDone()
            }
            is ScopeConnect.State.Failed -> {
                error = c.text
                ScopeConnect.clear()
                busy = false
            }
            else -> Unit
        }
    }

    suspend fun finish(token: String, deviceId: String, userId: String?) {
        withContext(Dispatchers.IO) { Pw.replaceDevice(token, deviceId, userId) }
        busy = false
        if (turnsOnMail) Pw.prefs.mailCodes = true
        onDone()
    }

    fun start() {
        busy = true
        error = null
        val url = client.api.baseUrl
        val anon = VaultApi(url, { null })
        scope.launch {
            val paired = runCatching { Store(ctx).account }.getOrNull()?.takeIf { it.server.trimEnd('/') == url }
            if (paired != null) {
                val r = withContext(Dispatchers.IO) { runCatching { anon.registerDevice(VaultApi.basic(paired.username, paired.password), Api.deviceName()) } }
                val made = r.getOrNull()
                if (made != null) {
                    try {
                        finish(made.token, made.deviceId, made.userId)
                        return@launch
                    } catch (_: WrongAccountError) {
                        // Paired as someone else. It's on to the browser, which can ask who this is.
                        error = "The account this phone's paired with isn't this vault's, so it keeps the connection it has. Approve this in your browser, signed in as the vault's owner."
                    }
                } else {
                    val e = r.exceptionOrNull()
                    if (e !is ApiError || (e.status != 401 && e.status != 403)) {
                        error = errorText(e ?: IllegalStateException())
                        busy = false
                        return@launch
                    }
                }
            }
            val started = withContext(Dispatchers.IO) { runCatching { anon.connectStart(Api.deviceName()) } }.getOrElse {
                error = errorText(it)
                busy = false
                return@launch
            }
            // Started first: leaving for the browser can lock the vault and take this screen with it.
            ScopeConnect.start(url, started.id, started.pollSecret, started.code, turnsOnMail)
            Links.open(ctx, "$url/passwords/connect?code=${Uri.encode(started.code)}")
        }
    }

    Card(Modifier.fillMaxWidth().testTag("mail-scope")) {
        Column(Modifier.padding(16.dp), Arrangement.spacedBy(10.dp)) {
            Text(why)
            error?.let { ErrorCard(it) }
            if (code != null) {
                Text("Say yes in your browser. This phone's code:")
                Text(code, Modifier.testTag("mail-scope-code"), style = MaterialTheme.typography.titleLarge, fontFamily = FontFamily.Monospace)
                Working("Waiting for your browser…")
            } else OutlinedButton({ start() }, Modifier.testTag("mail-scope-add"), !busy) { Text("Connect this phone again") }
        }
    }
}

// ---- Security emails (plan 5.8) ----------------------------------------------------------------

private fun dismissedOf(client: VaultClient): Set<String> =
    (runCatching { client.store.getMeta(SecurityEvents.DISMISSED_META) }.getOrNull() as? JsonArray)?.mapNotNullTo(LinkedHashSet()) { (it as? JsonPrimitive)?.content } ?: emptySet()

/** "Instagram says your password changed. Was that you?" Matched here, against the vault. */
@Composable
fun MailAlertsPanel(client: VaultClient, onChange: (Item) -> Unit, onOpen: (String) -> Unit) {
    val version by Pw.version.collectAsState()
    var events by remember { mutableStateOf<List<SecurityEvent>>(emptyList()) }
    var dismissed by remember { mutableStateOf(dismissedOf(client)) }
    var noScope by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(again) {
        withContext(Dispatchers.IO) { runCatching { withSession(client) { client.api.securityEvents() } } }
            .onSuccess {
                events = it
                noScope = false
            }
            // A nice extra, as on the web, and a server with nothing to say isn't a problem to report.
            .onFailure { noScope = it is ApiError && it.status == 403 }
    }
    val alerts = remember(events, version, dismissed) { SecurityEvents.alerts(events, runCatching { client.allItems() }.getOrDefault(emptyList())).filter { it.event.id !in dismissed } }
    if (noScope) {
        if (adding) {
            MailScopePanel(client, "Security emails are read from Promptly Mail, which this phone wasn't connected for. Connecting it again adds that. Your vault and everything on this phone stay as they are.") {
                adding = false
                again++
            }
        } else {
            TextButton(onClick = { adding = true }, Modifier.testTag("mail-alerts-add")) { Text("Look out for warnings in my email too") }
        }
    }
    if (alerts.isEmpty()) return
    Column(Modifier.testTag("mail-alerts"), Arrangement.spacedBy(10.dp)) {
        for (a in alerts) Card(Modifier.fillMaxWidth().testTag("mail-alert-${a.event.id}"), Tone.Warn) {
            Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 14.dp, bottom = 8.dp), Arrangement.spacedBy(6.dp)) {
                Text(a.text, Modifier.testTag("mail-alert-text"), fontWeight = FontWeight.Medium)
                Small("From ${a.event.fromDomain}, ${localTime(a.event.at)}. Subject: ${a.event.subject}", Modifier.testTag("mail-alert-from"))
                Flow {
                    if (client.canEdit(a.item.vaultId)) OutlinedButton({ onChange(a.item) }, Modifier.testTag("alert-change")) { Text("It wasn't me, change it") }
                    TextButton({
                        val next = dismissed + a.event.id
                        dismissed = next
                        scope.launch { withContext(Dispatchers.IO) { runCatching { client.store.setMeta(SecurityEvents.DISMISSED_META, JsonArray(next.toList().takeLast(200).map { JsonPrimitive(it) })) } } }
                    }, Modifier.testTag("alert-dismiss")) { Text("That was me") }
                    TextButton({ onOpen(a.item.id) }, Modifier.testTag("alert-open")) { Text("Look at the login") }
                }
            }
        }
    }
}

// ---- Plus addresses (plan 5.11) ------------------------------------------------------------------

@Composable
fun PlusAddressPanel(client: VaultClient, email: String, onEmail: (String) -> Unit, tag: String, onTag: (String) -> Unit, address: String) {
    var label by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var noScope by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val valid = email.indexOf('@') >= 1 && tag.isNotBlank()
    fun rule() {
        busy = true
        error = null
        label = null
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { withSession(client) { client.api.plusRule(address) } } }
            busy = false
            r.onSuccess { label = it ?: "its own label" }.onFailure {
                if (it is ApiError && it.status == 403) noScope = true else error = errorText(it)
            }
        }
    }
    OutlinedTextField(email, onEmail, label = { Text("Your email") }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("plus-email"))
    OutlinedTextField(tag, onTag, label = { Text("This site") }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("plus-tag"))
    error?.let { ErrorCard(it) }
    if (noScope) {
        MailScopePanel(client, "Labels are made in Promptly Mail, which this phone wasn't connected for. Connecting it again adds that. Your vault and everything on this phone stay as they are.") {
            noScope = false
            rule()
        }
    } else if (valid) {
        OutlinedButton(onClick = { rule() }, enabled = !busy, modifier = Modifier.testTag("plus-label")) { Text("Label its mail in Promptly Mail") }
    }
    label?.let { Notice("Mail to this address will be labelled $it", Modifier.testTag("plus-result"), Tone.Good) }
}

// ---- Documents from Files (plan 5.12) ------------------------------------------------------------

/** Move a scan from Files into the vault, then offer to bin the unencrypted original. */
@Composable
fun FromFilesPane(client: VaultClient, item: Item, onClose: () -> Unit) {
    BackHandler(onBack = onClose)
    var query by remember { mutableStateOf("") }
    var files by remember { mutableStateOf<List<DriveFile>>(emptyList()) }
    var loaded by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var moved by remember { mutableStateOf<DriveFile?>(null) }
    var checked by remember { mutableStateOf(false) }
    var trashed by remember { mutableStateOf(false) }
    var reminded by remember { mutableStateOf(false) }
    var remind by remember { mutableStateOf(item.body.str("expiresOn") ?: "") }
    val scope = rememberCoroutineScope()
    fun act(block: () -> Unit, done: () -> Unit) {
        error = null
        scope.launch {
            withContext(Dispatchers.IO) { runCatching { withSession(client) { block() } } }.onSuccess { done() }.onFailure { error = errorText(it) }
        }
    }
    val got = moved
    if (got != null) return Page("It's in your vault", onClose, "from-files") {
        Text("${got.name} is locked in here now. The original is still in Files, where your server can read it.", Modifier.testTag("files-moved"))
        error?.let { ErrorCard(it) }
        if (trashed) Notice("The original is in Files' Trash.", Modifier.testTag("files-trashed"), Tone.Good)
        else if (!checked) Notice("This phone couldn't read it back just now to check it, so the original stays. Open it from your vault first, and if it's right, delete the original in Files.", Modifier.testTag("files-unchecked"))
        else OutlinedButton({ act({ client.api.driveTrash(got.id) }) { trashed = true } }, Modifier.testTag("files-trash")) { Text("Move the original to the Trash") }
        Section("Does it run out?")
        Small("Your calendar isn't locked like your vault, so a reminder only says “Document expires soon”, not which one.", Modifier.padding(horizontal = 4.dp).testTag("files-remind-why"))
        DayBox("Remind me on", remind, "files-remind") { remind = it }
        val day = DriveFiles.validDay(remind)
        if (reminded) Notice("It's in your calendar.", Modifier.testTag("files-reminded"), Tone.Good)
        else OutlinedButton({ day?.let { d -> act({ client.api.reminder(d) }) { reminded = true } } }, Modifier.testTag("files-remind-add"), day != null) { Text("Add the reminder") }
        Button(onClose, Modifier.fillMaxWidth().testTag("files-done")) { Text("Done") }
    }
    Page("Add from Files", onClose, "from-files") {
        LaunchedEffect(query) {
            delay(200)
            withContext(Dispatchers.IO) { runCatching { withSession(client) { client.api.driveFiles(query) } } }
                .onSuccess {
                    files = it
                    loaded = true
                }
                .onFailure { error = errorText(it) }
        }
        OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().testTag("files-search"), label = { Text("Find a file") }, singleLine = true)
        error?.let { ErrorCard(it) }
        busy?.let { Box(Modifier.testTag("files-busy")) { Working(it) } }
        if (loaded && files.isEmpty()) Notice("Nothing found.", Modifier.testTag("files-empty"))
        else if (files.isNotEmpty()) Lines {
            files.forEachIndexed { n, f ->
                LineRow(f.name, Modifier.testTag("files-row-${f.name}"), Marks.Clip, "%.1f MB".format(f.sizeBytes / 1048576.0), first = n == 0) {
                    if (busy != null) return@LineRow
                    busy = "Locking ${f.name}…"
                    error = null
                    scope.launch {
                        // The original's only offered for the Trash once what's in the vault has been read back.
                        val r = withContext(Dispatchers.IO) {
                            runCatching {
                                withSession(client) { client.addFromFiles(item.id, f) { d, t -> busy = "Locking ${f.name}: $d of $t MB" } }
                                busy = "Checking ${f.name}…"
                                withSession(client) { client.fromFilesMatches(item.id, f) }
                            }
                        }
                        busy = null
                        r.onSuccess {
                            checked = it
                            moved = f
                        }.onFailure { error = errorText(it) }
                    }
                }
            }
        }
    }
}

/** On a document with a date. Its words are the server's, and the same for everything. */
@Composable
fun ExpiryReminderRow(client: VaultClient, item: Item, canEdit: Boolean) {
    val day = remember(item.body) { item.body.str("expiresOn")?.let { DriveFiles.validDay(it) } } ?: return
    if (item.body.bool("remindExpiry")) {
        Small("Your calendar reminds you on ${Show.fullDate(day)}.", Modifier.padding(horizontal = 4.dp).testTag("reminder-set"))
        return
    }
    if (!canEdit) return
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    OutlinedButton(onClick = {
        busy = true
        error = null
        scope.launch {
            val r = withContext(Dispatchers.IO) {
                runCatching {
                    withSession(client) { client.api.reminder(day) }
                    client.update(item.id, client.get(item.id)!!.body.withFlag("remindExpiry", true))
                    runCatching { client.sync() }
                }
            }
            busy = false
            r.onFailure { error = errorText(it) }
        }
    }, enabled = !busy, modifier = Modifier.testTag("reminder-add")) { Text("Remind me in my calendar") }
    Small("It only says “Document expires soon”, not which one: your calendar isn't locked like your vault.", Modifier.padding(horizontal = 4.dp).testTag("reminder-why"))
    error?.let { ErrorCard(it) }
}
