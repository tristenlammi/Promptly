// Forgot the vault password: the ways back in, asking a trusted person, and the wait. All of it works
// with the vault locked. The rules are in passwords/CRYPTO_SPEC.md section 14.
package org.promptly.sync.passwords.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.promptly.sync.Api
import org.promptly.sync.browser.ui.Sheet
import org.promptly.sync.passwords.Biometrics
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.BackIn
import org.promptly.sync.passwords.core.BackinAsked
import org.promptly.sync.passwords.core.BackinMine
import org.promptly.sync.passwords.core.StrengthCheck
import org.promptly.sync.passwords.core.VaultClient

/** "today at 6:20 pm", "Thursday at 6:20 pm". */
internal fun momentText(iso: String): String {
    val at = BackIn.millis(iso) ?: return "later"
    val then = java.time.Instant.ofEpochMilli(at).atZone(java.time.ZoneId.systemDefault())
    val time = then.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
    val days = ChronoUnit.DAYS.between(LocalDate.now(), then.toLocalDate())
    return when {
        days == 0L -> "today at $time"
        days == 1L -> "tomorrow at $time"
        days in 2..6 -> "${then.dayOfWeek.getDisplayName(java.time.format.TextStyle.FULL, java.util.Locale.getDefault())} at $time"
        else -> "${then.format(DateTimeFormatter.ofPattern("d MMMM"))} at $time"
    }
}

/** What the server says about being let back in, asked again every so often. */
@Stable
internal class BackInWatch(val client: VaultClient) {
    var state by mutableStateOf<BackinMine?>(null)
    var mine by mutableStateOf<VaultClient.BackinProgress?>(null)

    val asked get() = mine?.takeIf { it.asked.state == "waiting" || it.asked.state == "given" }

    suspend fun look() {
        val (s, m) = withContext(Dispatchers.IO) { runCatching { client.backinState() }.getOrNull() to runCatching { client.pollBackin() } }
        if (s != null) state = s
        m.onSuccess { mine = it }
    }

    suspend fun stop() {
        val id = state?.request?.id ?: mine?.asked?.id ?: return
        withContext(Dispatchers.IO) {
            client.stopBackin(id)
            runCatching { client.forgetBackin() }
        }
        look()
    }
}

@Composable
internal fun rememberBackIn(client: VaultClient, quick: Boolean): BackInWatch {
    val w = remember(client) { BackInWatch(client) }
    LaunchedEffect(client, quick) {
        while (true) {
            w.look()
            delay(if (quick) 4000 else 30_000)
        }
    }
    return w
}

/** Said on every device, opened or not: this may be somebody else, asking in your name. */
@Composable
internal fun BackInWarning(request: BackinAsked, modifier: Modifier = Modifier, onStop: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    Card(modifier.fillMaxWidth().testTag("backin-warning").semantics { liveRegion = LiveRegionMode.Assertive }, Tone.Danger) {
        Column(Modifier.padding(16.dp), Arrangement.spacedBy(12.dp)) {
            Text("${request.helper} was asked, from ${request.deviceName.ifEmpty { "another device" }}, to help you back in and choose a new vault password. Wasn't that you? Then stop it, and change your Promptly password.")
            error?.let { Text(it, color = ink.dangerInk) }
            OutlinedButton({
                busy = true
                scope.launch {
                    runCatching { onStop() }.onSuccess { error = null }.onFailure { error = errorText(it) }
                    busy = false
                }
            }, Modifier.testTag("backin-stop"), !busy) { Text("Stop it") }
        }
    }
}

// ---- Pages without a vault ------------------------------------------------------------------------

/** One step of getting in: a name at the top, the way back, and what to do. */
@Composable
internal fun Step(title: String, tag: String, onBack: (() -> Unit)?, content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.fillMaxSize().background(ink.sheet).safeDrawingPadding()) { Page(title, onBack, tag, content = content) }

private enum class Way { Ways, Sheet, Device, None }

/** `onKit`: this phone has no key yet, and the sheet can bring it. `fingerprint`: it still opens
 *  without the password. */
@Composable
internal fun ForgotScreen(watch: BackInWatch, onKit: (() -> Unit)?, fingerprint: (() -> Unit)?, onBack: () -> Unit, onOpen: () -> Unit) {
    var page by remember { mutableStateOf(Way.Ways) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    watch.asked?.let { return WaitingScreen(watch, it, onBack, onOpen) }
    val back = { if (page == Way.Ways) onBack() else page = Way.Ways }
    when (page) {
        Way.None -> Step("Start again", "forgot-none", back) {
            Text("Without your vault password, your trusted person or a device that still opens, nobody can open this vault. Not you, and not whoever runs your server.")
            Text("You can delete it and make a new, empty one. Do that on a computer: open Passwords in a browser there, then Forgot it, None of these.")
            Button(back, Modifier.fillMaxWidth()) { Text("Look again") }
        }
        Way.Sheet -> Step("Your recovery sheet", "forgot-sheet", back) {
            Text("Look at the page you printed or saved when you made your vault. There's a line on it for your vault password. If you wrote it there, go back and type it.")
            Text("The long key on the sheet doesn't open your vault without that password. It's for a new device, when the password alone isn't enough.")
            if (onKit != null) OutlinedButton(onKit, Modifier.fillMaxWidth()) { Text("Use the key on my sheet here") }
            Button(onBack, Modifier.fillMaxWidth()) { Text("Type my vault password") }
        }
        Way.Device -> Step("A device that still opens", "forgot-device", back) {
            Text("If another phone or a computer opens your vault with a fingerprint, a passkey or Windows Hello, you can choose a new vault password there. Open Passwords on it, then Settings, Change my vault password, I forgot it.")
            if (fingerprint != null) Button(fingerprint, Modifier.fillMaxWidth()) { Text("Use my fingerprint") }
        }
        Way.Ways -> Step("Getting back in", "forgot", back) {
            val helpers = watch.state?.helpers ?: emptyList()
            Text("Nobody can look your vault password up, not even whoever runs the server. There are still ${if (helpers.isEmpty()) "two" else "three"} ways back in.")
            Lines {
                helpers.forEachIndexed { n, h ->
                    LineRow("Ask ${h.name}", Modifier.testTag("forgot-ask-${h.name}"), detail = "${h.name} is your trusted person", first = n == 0, lead = { FaceOf(h.name, 32.dp) }, onClick = {
                        if (busy || watch.state?.request != null) return@LineRow
                        busy = true
                        error = null
                        scope.launch {
                            withContext(Dispatchers.IO) { runCatching { watch.client.askBackin(h, Api.deviceName()) } }.onFailure { error = errorText(it) }
                            watch.look()
                            busy = false
                        }
                    })
                }
                LineRow("Use my recovery sheet", Modifier.testTag("forgot-kit"), Marks.Scroll, "If you wrote your vault password on it", first = helpers.isEmpty(), onClick = { page = Way.Sheet })
                LineRow("Use a device that still opens", Modifier.testTag("forgot-open-device"), Marks.Finger, "With a fingerprint, a passkey or Windows Hello", onClick = { page = Way.Device })
            }
            if (busy) Working("Asking…")
            watch.state?.request?.let { r -> Notice("${r.helper} has been asked already, from ${r.deviceName.ifEmpty { "another device" }}. Go on there.") }
            error?.let { ErrorCard(it) }
            TextButton({ page = Way.None }) { Text("None of these") }
        }
    }
}

@Composable
internal fun Working(text: String) = Row(Modifier.padding(4.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.4.dp, color = ink.textMuted)
    Text(text, color = ink.textMuted)
}

/** Asked, and waiting. Then the words to compare, and a new vault password. */
@Composable
private fun WaitingScreen(watch: BackInWatch, mine: VaultClient.BackinProgress, onBack: () -> Unit, onOpen: () -> Unit) {
    val r = mine.asked
    val over = System.currentTimeMillis() >= (BackIn.millis(r.opensAt) ?: Long.MAX_VALUE)
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var stopping by remember { mutableStateOf(false) }
    val fields = remember { NewPassword() }
    if (mine.ready) return Step("Choose a new vault password", "backin-finish", onBack) {
        Text("${r.helper} let you back in. Your old vault password and your old recovery sheet stop working, and your other devices ask for the new password once.")
        NewPasswordFields(fields, "new-master")
        error?.let { ErrorCard(it) }
        Button({
            error = fields.problem()
            if (error != null || busy) return@Button
            busy = true
            scope.launch {
                val done = withContext(Dispatchers.IO) { runCatching { watch.client.finishBackin(fields.password).fill(0) } }
                busy = false
                done.onSuccess {
                    fields.clear()
                    Biometrics.forget()
                    Pw.touch()
                    onOpen()
                }.onFailure { error = errorText(it) }
            }
        }, Modifier.fillMaxWidth().testTag("backin-open"), !busy && fields.filled) { Text(if (busy) "Opening…" else "Open my vault") }
    }
    Step(if (over) "Call ${r.helper}" else "${r.helper} has been asked", "backin-waiting", onBack) {
        if (over) {
            Text("The wait is over. Call ${r.helper}, or go to them, and read out these words. If they see the same ones in Passwords, under Family, they can let you back in.")
            WordsBox(mine.words, "backin-words")
            Working("Waiting for ${r.helper}…")
        } else {
            Big(Marks.Buoy, momentText(r.opensAt).replaceFirstChar { it.uppercase() }, "From then ${r.helper} can let you back in, and you choose a new vault password. Keep using this phone: only here it goes on.")
            Small("All your devices were told, so you can stop it if this wasn't you. If you remember your password in the meantime, just type it.", Modifier.padding(horizontal = 4.dp))
        }
        error?.let { ErrorCard(it) }
        Button(onBack, Modifier.fillMaxWidth()) { Text("Okay") }
        TextButton({ stopping = true }, Modifier.fillMaxWidth().testTag("backin-stop-mine")) { Text("Stop asking") }
    }
    if (stopping) AlertDialog(
        { stopping = false }, { RiskButton({ stopping = false; scope.launch { runCatching { watch.stop() }.onFailure { error = errorText(it) } } }, Modifier.testTag("backin-stop-yes")) { Text("Stop it") } }, Modifier.exposeTags(),
        { TextButton({ stopping = false }) { Text("Keep waiting") } }, { Text("Stop this?") }, { Text("You'd have to ask ${r.helper} again and wait from the start.") },
    )
}

// ---- Choosing a vault password ---------------------------------------------------------------------------

/** The same two boxes and the same rule wherever that happens. */
@Stable
internal class NewPassword {
    var password by mutableStateOf("")
    var again by mutableStateOf("")
    val filled get() = password.isNotEmpty() && again.isNotEmpty()

    /** What's wrong with it, or null. */
    fun problem(): String? = StrengthCheck.vaultPassword(password) ?: if (password != again) "Those two aren't the same." else null
    fun clear() {
        password = ""
        again = ""
    }
}

@Composable
internal fun NewPasswordFields(f: NewPassword, tag: String, label: String = "New vault password") {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SecretField(f.password, { f.password = it }, label, tag)
        if (f.password.isEmpty()) Small("Four or five random words are strong and easy to remember.", Modifier.padding(horizontal = 4.dp)) else StrengthLine(f.password)
        SecretField(f.again, { f.again = it }, "Type it again", "$tag-again")
    }
}
