// Before the vault: which server this phone belongs to, and getting your vault onto it. A new phone
// needs only the vault password (D150); another device's yes and the recovery sheet are behind
// "Other ways".
package org.promptly.sync.passwords.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.car.app.navigation.model.Step
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import org.promptly.sync.Api
import org.promptly.sync.Store
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.ApiError
import org.promptly.sync.passwords.core.DeviceJoin
import org.promptly.sync.passwords.core.JoinOffer
import org.promptly.sync.passwords.core.JoinRefusedError
import org.promptly.sync.passwords.core.SecretKeys
import org.promptly.sync.passwords.core.VaultApi
import org.promptly.sync.passwords.core.WrongPasswordError
import org.promptly.sync.passwords.core.calibrateKdf
import org.promptly.sync.passwords.core.parseKitQr
import org.promptly.sync.talk.calm

// ---- Connecting this phone to a server ---------------------------------------------------------------

/** The stored app password holds `assistant` on phones paired since that scope was added,
 *  and /devices/register accepts it. Older pairings get a 403, and no pairing gets nothing
 *  to send: both go through the browser, where a signed-in person approves the code. */
@Composable
internal fun ConnectScreen(onDone: () -> Unit) {
    val ctx = LocalContext.current
    val paired = remember { runCatching { Store(ctx).account }.getOrNull() }
    var server by remember { mutableStateOf(Pw.prefs.server ?: paired?.server ?: "") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var code by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun clean(s: String) = s.trim().trimEnd('/').let { if (it.contains("://")) it else "https://$it" }

    suspend fun viaBrowser(url: String) {
        val api = VaultApi(url, { null })
        val s = withContext(Dispatchers.IO) { runCatching { api.connectStart(Api.deviceName()) } }.getOrElse {
            error = errorText(it)
            return
        }
        code = s.code
        activityStart(ctx, "$url/passwords/connect?code=${Uri.encode(s.code)}")
        val deadline = System.currentTimeMillis() + 10 * 60_000
        while (System.currentTimeMillis() < deadline) {
            delay(2000)
            val r = withContext(Dispatchers.IO) { runCatching { api.connectPoll(s.id, s.pollSecret) } }.getOrNull() ?: continue
            if (r.status == "denied") {
                error = "You said no in the browser."
                break
            }
            if (r.token != null && r.deviceId != null) {
                Pw.connect(url, r.token, r.deviceId)
                return onDone()
            }
        }
        if (error == null) error = "No answer from the browser. Try again."
    }

    suspend fun connect() {
        val url = clean(server)
        val p = paired?.takeIf { clean(it.server) == url } ?: return viaBrowser(url)
        val r = withContext(Dispatchers.IO) { runCatching { VaultApi(url, { null }).registerDevice(VaultApi.basic(p.username, p.password), Api.deviceName()) } }
        val token = r.getOrNull()
        if (token != null) {
            Pw.connect(url, token.token, token.deviceId)
            return onDone()
        }
        val e = r.exceptionOrNull()
        // 401/403: this phone's app password can't do it. Anything else is a real error.
        if (e is ApiError && (e.status == 401 || e.status == 403)) viaBrowser(url) else error = errorText(e ?: IllegalStateException())
    }
    fun go() {
        if (busy || server.isBlank()) return
        busy = true
        error = null
        scope.launch {
            connect()
            code = null
            busy = false
        }
    }
    LockBox("Your passwords, on this phone", "Your vault lives on your own Promptly.") {
        OutlinedTextField(server, { server = it }, Modifier.fillMaxWidth().testTag("server"), label = { Text("Your Promptly address") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go), keyboardActions = KeyboardActions(onGo = { go() }))
        error?.let { ErrorCard(it) }
        code?.let {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), Arrangement.spacedBy(6.dp)) {
                    Text("Say yes in your browser")
                    Text(it, Modifier.testTag("connect-code"), style = MaterialTheme.typography.headlineSmall, fontFamily = FontFamily.Monospace)
                    Small("Sign in to Promptly there if it asks. It shows this same code.")
                }
            }
        }
        Button({ go() }, Modifier.fillMaxWidth().testTag("connect"), !busy && server.isNotBlank()) { Text(if (busy) "Connecting…" else "Connect") }
    }
}

fun activityStart(ctx: Context, url: String) {
    runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
}

// ---- Your vault, on this phone ---------------------------------------------------------------------------

private enum class In { Password, Others, Approve, Sheet, Create }

@Composable
internal fun JoinScreen(onDone: () -> Unit) {
    val client = Pw.client()!!
    var exists by remember { mutableStateOf<Boolean?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var way by remember { mutableStateOf(In.Password) }
    var forgot by remember { mutableStateOf(false) }
    var again by remember { mutableIntStateOf(0) }
    LaunchedEffect(again) {
        withContext(Dispatchers.IO) { runCatching { client.api.prelogin() } }.onSuccess {
            client.preview = it.preview
            exists = it.exists
            error = null
        }.onFailure { error = errorText(it) }
    }
    val back = { way = if (way == In.Others) In.Password else In.Others }
    // Asking a trusted person needs a vault that's there, not one that's open.
    val watch = if (exists == true) rememberBackIn(client, forgot) else null
    if (forgot && watch != null) return ForgotScreen(watch, { forgot = false; way = In.Sheet }, null, { forgot = false }) { onDone() }
    when {
        exists == null -> LockBox("Your vault", null) {
            val e = error
            if (e == null) Working("Looking…") else {
                ErrorCard(e)
                Button({ error = null; again++ }, Modifier.fillMaxWidth()) { Text("Try again") }
            }
        }
        exists == false -> CreateVault(onDone)
        way == In.Password -> PasswordJoin({ way = In.Others }, { forgot = true }, onDone)
        way == In.Others -> Step("Other ways", "join-others", back) {
            Lines {
                LineRow("Approve it from another device", Modifier.testTag("join-approve"), Marks.Phone, "One that opens your vault already", first = true) { way = In.Approve }
                LineRow("Use my recovery sheet", Modifier.testTag("join-kit"), Marks.Scroll, "With the key on it and your vault password") { way = In.Sheet }
            }
        }
        way == In.Approve -> ApproveJoin(back, onDone)
        else -> SheetJoin(back, onDone)
    }
}

/** A new phone needs only the vault password. The server counts the wrong ones, and locks after ten. */
@Composable
private fun PasswordJoin(onOthers: () -> Unit, onForgot: () -> Unit, onDone: () -> Unit) {
    val client = Pw.client()!!
    var offer by remember { mutableStateOf<Result<JoinOffer?>?>(null) }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var wrong by remember { mutableIntStateOf(0) }
    var opened by remember { mutableStateOf(false) }
    var tries by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    val still = calm()
    LaunchedEffect(tries) {
        while (true) {
            offer = withContext(Dispatchers.IO) { runCatching { client.joinOffer() } }
            // Allowed on another device in the meantime, or unlocked again: then it asks by itself.
            val o = offer!!.getOrNull()
            if (o != null && !o.locked) break
            delay(5000)
        }
    }
    fun go() {
        if (busy || password.isEmpty()) return
        busy = true
        error = null
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { client.joinWithPassword(password) } }
            busy = false
            r.onSuccess {
                Typed.password = password
                password = ""
                Pw.touch()
                opened = true
                if (!still) delay(360)
                onDone()
            }.onFailure {
                wrong++
                error = (it as? JoinRefusedError)?.message ?: errorText(it)
                val left = (it as? JoinRefusedError)?.left
                if (left != null && left <= 5) error = "That vault password isn't right. ${if (left == 1) "One more wrong one" else "$left more wrong ones"} and adding devices is locked."
                if ((it as? JoinRefusedError)?.locked == true) tries++
            }
        }
    }
    val o = offer
    val ready = o?.getOrNull()?.locked == false
    LaunchedEffect(ready) { if (ready) runCatching { focus.requestFocus() } }
    LockBox("Open your vault here", if (ready) "This phone only needs your vault password." else null, opened, wrong) {
        when {
            o == null -> Working("Looking…")
            o.isFailure -> {
                ErrorCard(errorText(o.exceptionOrNull()!!))
                Button({ offer = null; tries++ }, Modifier.fillMaxWidth()) { Text("Try again") }
            }
            o.getOrNull()?.locked == true -> Notice("Too many wrong passwords, so a new device can't be added with the password for now. Lift that in Passwords, Settings, Devices on a device you already use, or ask your admin. Your other devices still work.", Modifier.testTag("join-locked"), Tone.Danger)
            o.getOrNull() == null -> Notice("To need only your vault password here: on a device you already use, open Passwords, Settings, Devices, and type it there. This screen then asks for it by itself.", Modifier.testTag("join-none"))
            else -> {
                SecretField(password, { password = it }, "Vault password", "master-password", Modifier.fillMaxWidth().focusRequester(focus), onDone = { go() })
                Small("Not the one you sign in to Promptly with.")
                error?.let { ErrorCard(it) }
                Button({ go() }, Modifier.fillMaxWidth().testTag("join-open"), !busy && password.isNotEmpty()) { Text(if (busy) "Opening…" else "Open") }
            }
        }
        if (o != null) {
            if (ready) TextButton(onOthers, Modifier.testTag("join-others-open"), !busy) { Text("Other ways") } else OutlinedButton(onOthers, Modifier.fillMaxWidth().testTag("join-others-open")) { Text("Other ways") }
            TextButton(onForgot, Modifier.testTag("forgot-it"), !busy) { Text("Forgot it?", color = ink.textMuted) }
        }
    }
}

@Composable
private fun SheetJoin(onBack: () -> Unit, onDone: () -> Unit) {
    val ctx = LocalContext.current
    val client = Pw.client()!!
    var key by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun go() {
        if (busy || key.isBlank() || password.isEmpty()) return
        busy = true
        error = null
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { client.unlock(password, SecretKeys.parse(key)) } }
            busy = false
            r.onSuccess {
                Typed.password = password
                Pw.touch()
                onDone()
            }.onFailure { error = if (it is WrongPasswordError) "That vault password or Secret Key isn't right." else errorText(it) }
        }
    }
    Step("Your recovery sheet", "join-sheet", onBack) {
        VisibleSecretField(key, { key = it }, "Secret Key", "secret-key")
        Small("The long line on the sheet. It starts with PWK1.", Modifier.padding(horizontal = 4.dp))
        OutlinedButton({
            scanQr(ctx, { text ->
                val kit = parseKitQr(text)
                if (kit == null) error = "That square isn't from a recovery sheet." else {
                    key = kit.secretKey
                    error = if (kit.serverUrl.trimEnd('/') != client.api.baseUrl) "That sheet is for ${kit.serverUrl}, not this server." else null
                }
            }, { error = it })
        }, Modifier.testTag("scan-kit")) {
            Icon(Marks.Scan, null, Modifier.size(18.dp))
            Text("Scan the square on it")
        }
        SecretField(password, { password = it }, "Vault password", "master-password", onDone = { go() })
        error?.let { ErrorCard(it) }
        Button({ go() }, Modifier.fillMaxWidth().testTag("kit-unlock"), !busy && key.isNotBlank() && password.isNotEmpty()) { Text(if (busy) "Opening…" else "Open") }
    }
}

@Composable
private fun ApproveJoin(onBack: () -> Unit, onDone: () -> Unit) {
    val client = Pw.client()!!
    var join by remember { mutableStateOf<DeviceJoin?>(null) }
    var words by remember { mutableStateOf<List<String>?>(null) }
    var approved by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) {
        val j = withContext(Dispatchers.IO) { runCatching { client.requestDevice(Api.deviceName()) } }.getOrElse {
            error = errorText(it)
            return@LaunchedEffect
        }
        join = j
        while (!approved) {
            delay(2000)
            val s = withContext(Dispatchers.IO) { runCatching { j.poll() } }.getOrNull() ?: continue
            words = s.words
            if (s.status == "denied") {
                error = "Your other device said no."
                return@LaunchedEffect
            }
            if (s.status == DeviceJoin.REFUSED) {
                error = "What came back wasn't this account's Secret Key, so it wasn't saved. Don't type your vault password here, and tell your server's admin."
                return@LaunchedEffect
            }
            if (s.status == "approved" && s.secretKey != null) approved = true
        }
    }
    fun go() {
        if (busy || password.isEmpty()) return
        busy = true
        error = null
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { client.unlock(password) } }
            busy = false
            r.onSuccess {
                Typed.password = password
                Pw.touch()
                onDone()
            }.onFailure { error = errorText(it) }
        }
    }
    Step("Approve it from another device", "join-approving", onBack) {
        error?.let { ErrorCard(it) }
        if (approved) {
            Text("Approved. Now your vault password.")
            SecretField(password, { password = it }, "Vault password", "master-password", onDone = { go() })
            Button({ go() }, Modifier.fillMaxWidth().testTag("approve-unlock"), !busy && password.isNotEmpty()) { Text(if (busy) "Opening…" else "Open") }
            return@Step
        }
        val j = join
        if (j != null) {
            Text("On a device that opens your vault, look at Passwords. It says that this phone wants to join.")
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Its code is ")
                Text(j.code, Modifier.testTag("request-code"), style = MaterialTheme.typography.titleLarge, fontFamily = FontFamily.Monospace)
            }
            words?.let {
                Text("Both devices have to show these words:")
                WordsBox(it, "safety-words")
            }
            Small("Or scan this square there: Settings, Devices, A new device shows a square.", Modifier.padding(horizontal = 4.dp))
            QrImage(j.qrText, Modifier.testTag("request-qr"))
        }
        if (error == null) Working("Waiting for your other device…")
    }
}

// ---- Making a vault -------------------------------------------------------------------------------------------

private enum class Make { Explain, Password, Sheet, Next }

@Composable
private fun CreateVault(onDone: () -> Unit) {
    val client = Pw.client()!!
    var at by remember { mutableStateOf(Make.Explain) }
    var understood by remember { mutableStateOf(false) }
    val fields = remember { NewPassword() }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var key by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    fun make() {
        error = fields.problem()
        if (error != null || busy) return
        busy = true
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { client.setup(fields.password, calibrateKdf()) } }
            busy = false
            r.onSuccess {
                key = SecretKeys.encode(it)
                it.fill(0)
                fields.clear()
                // This has just said so; it's only news to who had a vault before.
                withContext(Dispatchers.IO) { runCatching { client.store.setMeta("join_told", JsonPrimitive(true)) } }
                Pw.touch()
                at = Make.Sheet
            }.onFailure { error = errorText(it) }
        }
    }
    when (at) {
        Make.Explain -> LockBox("A safe place for your passwords") {
            Text("One password opens your vault: your vault password. It's not the one you sign in to Promptly with, and it never leaves your phone.")
            Text("Your server only keeps things it can't read. Not even whoever runs it can open your vault, or look your vault password up for you. So keep it somewhere you'll find it.")
            if (client.preview) Notice("Good to know before you start: this is new, and nobody from outside has checked its security yet. Start with logins that matter less, and keep your passwords somewhere else as well for now.", tone = Tone.Warn)
            Row(Modifier.fillMaxWidth().clickable(role = Role.Checkbox) { understood = !understood }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Checkbox(understood, { understood = it }, Modifier.testTag("understood"))
                Text("I understand: if I forget it, nobody can look it up", Modifier.weight(1f))
            }
            Button({ at = Make.Password }, Modifier.fillMaxWidth().testTag("join-create"), understood) { Text("Continue") }
        }
        Make.Password -> {
            BackHandler(!busy) { at = Make.Explain }
            LockBox("Choose a vault password") {
                NewPasswordFields(fields, "new-master", "Vault password")
                error?.let { ErrorCard(it) }
                Button({ make() }, Modifier.fillMaxWidth().testTag("create-vault"), !busy && fields.filled) { Text(if (busy) "Making it…" else "Make my vault") }
                if (busy) Small("This takes a moment on purpose.")
            }
        }
        Make.Sheet -> Step("Your recovery sheet", "kit", null) {
            Text("A new phone or computer only needs your vault password. If that ever isn't enough, it needs this key too. So keep it.")
            SheetSteps(key) {
                withContext(Dispatchers.IO) { client.api.confirmKit() }
                at = Make.Next
            }
        }
        Make.Next -> LockBox("Your vault is ready", icon = Marks.Check, titleTag = "vault-ready") {
            fun go(vararg to: Go) {
                Trail.start()
                Trail.behind.addAll(to)
                onDone()
            }
            Lines {
                LineRow("Bring in my passwords", Modifier.testTag("first-transfer"), Marks.Download, "From your browser or another app", first = true) { go(Go.Transfer) }
                LineRow("Save my Promptly login", Modifier.testTag("first-promptly"), Marks.Key, "So it's filled in on your other devices") { SaveFirst.wanted = true; go() }
                LineRow("Name a trusted person", Modifier.testTag("first-trusted"), Marks.Buoy, "They can help you if you forget your vault password") { go(Go.Trusted) }
            }
            Button({ go() }, Modifier.fillMaxWidth().testTag("open-my-vault")) { Text("Open my vault") }
        }
    }
}

/** Right after the vault was made: the login you'd most hate to lose is a good first thing to save.
 *  Nothing's taken from this phone's stored app password but the name. */
internal object SaveFirst {
    var wanted = false

    fun open(desk: Desk) {
        if (!wanted) return
        wanted = false
        val url = desk.client.api.baseUrl
        val name = runCatching { Store(desk.activity).account }.getOrNull()?.takeIf { it.server.trimEnd('/') == url }?.username
        desk.go(Go.Edit(url = url, title = "Promptly", username = name ?: "", note = "This is the login you need to reach your server. Keep it somewhere outside this vault as well."))
    }
}
