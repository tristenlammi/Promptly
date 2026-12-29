// What a first run leads you through, and what could lose you this vault: the switches for filling,
// the survival warnings, the recovery sheet, and the lookalike warning.
package org.promptly.sync.passwords.ui

import android.os.Build
import android.view.autofill.AutofillManager
import androidx.car.app.navigation.model.Step
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.promptly.sync.look.Tokens
import org.promptly.sync.passwords.ChromeSetup
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.SecretKeys
import org.promptly.sync.passwords.core.Survival
import org.promptly.sync.passwords.core.SurvivalOut
import org.promptly.sync.passwords.core.VaultClient

// ---- Guided autofill setup (plan 5.2) ---------------------------------------------------

object SetupGuide {
    /** Is there anything left to lead someone through? Chrome only counts if it's installed. */
    fun allOn(ctx: android.content.Context): Boolean {
        val autofill = runCatching { ctx.getSystemService(AutofillManager::class.java).hasEnabledAutofillServices() }.getOrDefault(false)
        val credential = Build.VERSION.SDK_INT < 34 || ChromeSetup.credentialProviderEnabled(ctx) == true
        val chrome = ChromeSetup.installedChannels(ctx).all { ChromeSetup.state(ctx, it) == true }
        return autofill && credential && chrome
    }
}

/** Once, after a vault's first opened here. Going on ends it for good: it's all in Settings, Filling
 *  after that. Nothing here changes a setting by itself, it opens the page that does. */
@Composable
internal fun SetupGuideScreen(onDone: () -> Unit) {
    val ctx = LocalContext.current
    var fills by remember { mutableStateOf(false) }
    var passkeys by remember { mutableStateOf<Boolean?>(null) }
    var chrome by remember { mutableStateOf<Map<String, Boolean?>>(emptyMap()) }
    fun finish() {
        Pw.prefs.setupGuideDone = true
        onDone()
    }
    LifecycleResumeEffect(Unit) {
        fills = runCatching { ctx.getSystemService(AutofillManager::class.java).hasEnabledAutofillServices() }.getOrDefault(false)
        passkeys = ChromeSetup.credentialProviderEnabled(ctx)
        chrome = ChromeSetup.installedChannels(ctx).associateWith { ChromeSetup.state(ctx, it) }
        onPauseOrDispose { }
    }

    @Composable
    fun step(title: String, detail: String, done: Boolean, tag: String, first: Boolean, go: () -> Unit) = LineRow(title, Modifier.testTag("setup-$tag"), detail = if (done) "Done" else detail, first = first, lead = {
        Box(Modifier.size(28.dp).clip(CircleShape).background(if (done) ink.successSoft else ink.well), contentAlignment = Alignment.Center) { Icon(if (done) Marks.Check else Marks.Next, null, Modifier.size(16.dp), tint = if (done) ink.successInk else ink.textMuted) }
    }, end = { if (!done) OutlinedButton(go, Modifier.padding(end = 6.dp).testTag("setup-$tag-open")) { Text("Turn on") } })

    Step("Fill passwords in for you", "setup-guide", null) {
        Text("Passwords can fill them in, in your apps and on websites. Each button opens the right page of your phone's settings, and you come back here after.")
        val all = fills && (Build.VERSION.SDK_INT < 34 || passkeys == true) && chrome.values.all { it == true }
        Lines {
            step("Fill in for me", "Pick Passwords as this phone's autofill service", fills, "autofill", true) { openAutofillPicker(ctx) }
            if (Build.VERSION.SDK_INT >= 34) step("Passkeys", "Turn Passwords on under Passwords and accounts", passkeys == true, "credential", false) { ChromeSetup.openCredentialSettings(ctx) }
            for ((pkg, on) in chrome) step(ChromeSetup.label(pkg), "In its settings, pick “Autofill using another service” and start it again. Do the first line before this one", on == true, "chrome-$pkg", false) { ChromeSetup.open(ctx, pkg) }
        }
        Button({ finish() }, Modifier.fillMaxWidth().testTag("setup-finish")) { Text(if (all) "Done" else "Go on") }
        Small("You can do this later too, in Settings, Filling.", Modifier.padding(horizontal = 4.dp))
    }
}

// ---- Survival (plan 5.6) --------------------------------------------------------------------

/** What could lose you this vault, in plain words, with the way out beside it. */
@Composable
internal fun SurvivalPanel(client: VaultClient, onExport: () -> Unit) {
    var data by remember { mutableStateOf<SurvivalOut?>(null) }
    val lastSync = remember { runCatching { client.lastSync() }.getOrNull() }
    LaunchedEffect(Unit) { data = withContext(Dispatchers.IO) { runCatching { client.api.survival() }.getOrNull() } }
    val warnings = remember(data) { Survival.warnings(data, lastSync) }
    if (warnings.isEmpty()) return
    Column(Modifier.testTag("survival"), Arrangement.spacedBy(10.dp)) {
        for (w in warnings) Notice(w.text, Modifier.testTag("survival-${w.key}"), if (w.danger) Tone.Danger else Tone.Warn, if (w.export) "Save a backup" to onExport else null, "survival-export")
    }
}

/** The way past this is having the sheet: forgetting the password without a way back loses the vault.
 *  It's the server that keeps count, though, so one that can't or won't take the answer doesn't get to
 *  shut anyone out of what's on this phone. */
@Composable
internal fun KitGate(client: VaultClient, fresh: Boolean = false, again: Boolean = false, onDone: () -> Unit) {
    var refused by remember { mutableStateOf(false) }
    val key = remember { runCatching { client.encodedSecretKey() }.getOrNull() }
    // This phone can't read its own copy of the key, so there's nothing to show. No locking anyone out over it.
    if (key == null) {
        LaunchedEffect(Unit) { onDone() }
        return
    }
    Page(if (fresh) "Your new recovery sheet" else "Your recovery sheet", if (fresh) null else onDone, "kit-gate") {
        if (fresh) Notice("Your old sheet doesn't work any more. Keep this one instead.", tone = Tone.Warn)
        else if (!again) Text("You haven't saved it yet. A new device may ask for the key on it when your vault password alone isn't enough.")
        SheetSteps(key) {
            try {
                withContext(Dispatchers.IO) { withSession(client) { client.api.confirmKit() } }
                onDone()
            } catch (e: Exception) {
                refused = true
                throw e
            }
        }
        if (refused) TextButton(onDone, Modifier.fillMaxWidth().testTag("kit-gate-later")) { Text("Carry on for now") }
    }
}

/** The key, written down, and the proof that it was: its last group typed over. */
@Composable
internal fun ColumnScope.SheetSteps(key: String, onProven: suspend () -> Unit) {
    var proving by remember { mutableStateOf(false) }
    var typed by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    fun go() {
        if (busy) return
        if (!typed.trim().equals(SecretKeys.lastGroup(key), true)) {
            error = "That's not the last group. Look at your sheet again."
            return
        }
        busy = true
        error = null
        scope.launch {
            runCatching { onProven() }.onFailure { error = errorText(it) }
            busy = false
        }
    }
    if (proving) {
        Text("To be sure you can get to it: type the last group of the Secret Key, from your sheet.")
        VisibleSecretField(typed, { typed = it }, "Last group of your Secret Key", "kit-last-group")
        error?.let { ErrorCard(it) }
        Button({ go() }, Modifier.fillMaxWidth().testTag("kit-done"), !busy && typed.isNotBlank()) { Text("Done") }
        TextButton({ proving = false }, Modifier.fillMaxWidth()) { Text("Show it again") }
        return
    }
    SensitiveWhile(true)
    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(Tokens.rCard)).background(ink.inset).padding(16.dp)) {
        Text(key, Modifier.testTag("kit-secret-key"), fontFamily = FontFamily.Monospace, fontSize = 16.sp, lineHeight = 26.sp)
    }
    Text("Write it on paper, with a line for your vault password if you're afraid of forgetting that, and lock the page away. A screenshot isn't possible here, on purpose.")
    Small("Rather print it? Open Passwords in a browser on a computer, then Settings, If I get locked out.", Modifier.padding(horizontal = 4.dp))
    Button({ proving = true }, Modifier.fillMaxWidth().testTag("kit-safe")) { Text("It's somewhere safe") }
}

// ---- Lookalike warning (plan 5.13) ----------------------------------------------------------

/** The safe choice is on top and is the one that stands out. The other ignores presses for 600 ms,
 *  so a tap meant for whatever was on screen before this can't land on it (D45). */
@Composable
fun LookalikeWarning(page: String, looksLike: String, fills: List<String>, proceed: String, onNo: () -> Unit, onYes: () -> Unit) {
    var armed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(600)
        armed = true
    }
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp).testTag("lookalike"), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text("This could be phishing", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
        ErrorCard("$page looks like $looksLike, but it's a different site.")
        Text("Look at the address again. If you meant to go to $looksLike, close this and go there yourself.", style = MaterialTheme.typography.bodyMedium)
        if (fills.isNotEmpty()) Text("It will fill: ${fills.joinToString(", ")}.", style = MaterialTheme.typography.bodyMedium)
        Button(onClick = onNo, Modifier.fillMaxWidth().testTag("lookalike-no")) { Text("Don't fill") }
        OutlinedButton(onClick = onYes, enabled = armed, modifier = Modifier.fillMaxWidth().testTag("lookalike-yes")) { Text(proceed) }
    }
}
