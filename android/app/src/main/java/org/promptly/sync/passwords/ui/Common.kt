package org.promptly.sync.passwords.ui

import android.os.Build
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.widget.Toast
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.InterceptPlatformTextInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.PlatformTextInputMethodRequest
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.promptly.sync.passwords.Biometrics
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.core.ApiError
import org.promptly.sync.passwords.core.BackIn
import org.promptly.sync.passwords.core.KeyChangedError
import org.promptly.sync.passwords.core.OfflineError
import org.promptly.sync.passwords.core.PasskeyPin
import org.promptly.sync.passwords.core.PinCheck
import org.promptly.sync.passwords.core.ProofKind
import org.promptly.sync.passwords.core.WrongPasswordError
import org.promptly.sync.talk.calm

/** Dialogs and menus are their own windows, so what PwTheme switches on doesn't reach them. */
@OptIn(ExperimentalComposeUiApi::class)
fun Modifier.exposeTags(): Modifier = semantics { testTagsAsResourceId = true }

fun errorText(e: Throwable): String = when (e) {
    is WrongPasswordError -> if (e.changedElsewhere) "That didn't open your vault, and your vault password or Secret Key was changed on another device since this phone last unlocked." else "That vault password isn't right."
    is OfflineError -> "The server can't be reached."
    is ApiError if e.status == 401 && e.detail != "vault_locked" -> "The server no longer knows this phone."
    is KeyChangedError -> e.message ?: "Someone's keys have changed."
    is ApiError -> when (e.status) {
        401 -> "Your session has ended. Try that again."
        403 -> e.detail ?: "The server won't allow that."
        429 -> "Too many tries. Wait ${e.retryAfter ?: 60} seconds and try again."
        else -> e.detail ?: "The server said no (${e.status})."
    }
    is OutOfMemoryError -> "This phone doesn't have enough free memory for this vault's settings."
    else -> e.message ?: "That didn't work."
}

/** Touches through an overlay don't count, and other apps' overlays go where Android allows. */
fun hardenWindow(activity: android.app.Activity) {
    activity.window.decorView.filterTouchesWhenObscured = true
    if (Build.VERSION.SDK_INT >= 31) activity.window.setHideOverlayWindows(true)
}

/** Asks the keyboard not to learn from what's typed in here. Compose has no option for it. */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun NoKeyboardLearning(content: @Composable () -> Unit) {
    InterceptPlatformTextInput(
        interceptor = { request, next ->
            next.startInputMethod(object : PlatformTextInputMethodRequest {
                override fun createInputConnection(outAttributes: EditorInfo): InputConnection {
                    val connection = request.createInputConnection(outAttributes)
                    outAttributes.imeOptions = outAttributes.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
                    return connection
                }
            })
        },
        content = content,
    )
}

private val sensitiveViews = java.util.WeakHashMap<View, Int>()

/** While a secret's on show, only accessibility tools can read this window (Android 14 on). */
@Composable
fun SensitiveWhile(shown: Boolean) {
    if (!shown || Build.VERSION.SDK_INT < 34) return
    val view = LocalView.current
    DisposableEffect(view) {
        sensitiveViews[view] = (sensitiveViews[view] ?: 0) + 1
        if (Build.VERSION.SDK_INT >= 34) view.setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_YES)
        onDispose {
            val left = (sensitiveViews[view] ?: 1) - 1
            sensitiveViews[view] = left
            if (left <= 0 && Build.VERSION.SDK_INT >= 34) view.setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_AUTO)
        }
    }
}

@Composable
fun SecretField(value: String, onChange: (String) -> Unit, label: String, tag: String, modifier: Modifier = Modifier.fillMaxWidth(), visible: Boolean = false, onDone: (() -> Unit)? = null) {
    SensitiveWhile(visible)
    NoKeyboardLearning {
        OutlinedTextField(
            value = value,
            onValueChange = onChange,
            label = { Text(label) },
            singleLine = true,
            visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false, imeAction = if (onDone != null) ImeAction.Done else ImeAction.Default),
            keyboardActions = KeyboardActions(onDone = { onDone?.invoke() }),
            modifier = modifier.testTag(tag),
        )
    }
}

/** A passkey PIN box: digits only, hidden, kept out of what the keyboard learns, and Done on the
 *  keyboard sends it. */
@Composable
fun PinField(value: String, onChange: (String) -> Unit, label: String, tag: String, onDone: () -> Unit, focus: FocusRequester? = null) {
    SensitiveWhile(false)
    NoKeyboardLearning {
        OutlinedTextField(
            value = value,
            onValueChange = { v -> onChange(v.filter { it in '0'..'9' }.take(PasskeyPin.MAX)) },
            label = { Text(label) },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, autoCorrectEnabled = false, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { onDone() }),
            modifier = Modifier.fillMaxWidth().testTag(tag).let { m -> if (focus != null) m.focusRequester(focus) else m },
        )
    }
}

/** What a typed passkey PIN came to. */
sealed class PinOutcome {
    data object Ok : PinOutcome()
    data class Wrong(val left: Int) : PinOutcome()
    data class Refused(val text: String) : PinOutcome()
    /** Five wrong: the vault's been locked. */
    data object LockedOut : PinOutcome()
}

/** Checks a passkey PIN, or saves the one being chosen. Off the main thread: Argon2 runs here. Five
 *  wrong in a row lock the vault. */
fun answerPasskeyPin(choosing: Boolean, pin: String, again: String): PinOutcome {
    val client = Pw.client() ?: return PinOutcome.LockedOut
    if (!client.unlocked) return PinOutcome.LockedOut
    val current = PasskeyPin.of(client)
    if (current == null) {
        PasskeyPin.problem(pin)?.let { return PinOutcome.Refused(it) }
        if (!choosing) return PinOutcome.Refused("Choose a passkey PIN first.")
        if (again != pin) return PinOutcome.Refused("Those two don't match.")
        PasskeyPin.save(client, PasskeyPin.make(pin))
        PasskeyPin.clearTries(client.store)
        return PinOutcome.Ok
    }
    // Set on another device while this was open: that one counts, and this is a try at it.
    return when (val r = PasskeyPin.check(client.store, current, pin)) {
        PinCheck.Ok -> PinOutcome.Ok
        is PinCheck.Wrong -> if (r.left > 0) PinOutcome.Wrong(r.left) else {
            Pw.lock("five wrong passkey PINs")
            PinOutcome.LockedOut
        }
    }
}

/** One fingerprint (or face) as the one proof for a passkey (A74). The prompt comes up by
 *  itself; its own other button is "Use PIN", and so is the button here if the prompt was closed.
 *  A new fingerprint since it was set up kills the key, so that goes to the PIN and says why. */
@Composable
fun PasskeyBiometricPane(activity: FragmentActivity, heading: String, detail: String?, onConfirmed: () -> Unit, onUsePin: () -> Unit, onCancel: () -> Unit) {
    var note by remember { mutableStateOf<String?>(null) }
    var dead by remember { mutableStateOf(false) }

    fun ask() {
        note = null
        Biometrics.confirm(activity, heading, detail, "Use PIN") { r ->
            r.onSuccess { onConfirmed() }.onFailure { e ->
                when {
                    e is Biometrics.Invalidated -> {
                        dead = true
                        note = e.message
                    }
                    e is Biometrics.Failed && e.otherWay -> onUsePin()
                    e is Biometrics.Failed && e.cancelled -> Unit
                    else -> note = e.message
                }
            }
        }
    }
    LaunchedEffect(Unit) { ask() }

    LockBox(heading, detail, icon = Marks.Finger) {
        note?.let { ErrorCard(it) }
        if (!dead) Button(onClick = { ask() }, modifier = Modifier.fillMaxWidth().testTag("passkey-biometric")) { Text("Use fingerprint") }
        OutlinedButton(onClick = onUsePin, modifier = Modifier.fillMaxWidth().testTag("passkey-use-pin")) { Text("Use PIN") }
        TextButton(onClick = onCancel, modifier = Modifier.testTag("cancel")) { Text("Cancel") }
    }
}

/** The passkey PIN: asked when the vault's open and this phone has no biometric unlock, or when
 *  "Use PIN" was chosen (A74). The box has the focus, and Done signs. The first time, it's chosen
 *  here, typed twice. */
@Composable
fun PasskeyPinPane(heading: String, detail: String?, choosing: Boolean, onConfirmed: () -> Unit, onCancel: () -> Unit) {
    var pin by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val left = remember { Pw.client()?.let { PasskeyPin.TRIES - PasskeyPin.tries(it.store) } ?: PasskeyPin.TRIES }
    var error by remember { mutableStateOf(if (!choosing && left < PasskeyPin.TRIES) PasskeyPin.triesText(left) else null) }
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }

    fun submit() {
        if (busy) return
        if (pin.isEmpty()) {
            error = if (choosing) "Choose a PIN first." else "Type your passkey PIN."
            return
        }
        if (choosing && again != pin) {
            error = "Those two don't match."
            pin = ""
            again = ""
            runCatching { focus.requestFocus() }
            return
        }
        busy = true
        error = null
        val typed = pin
        val second = again
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { answerPasskeyPin(choosing, typed, second) }.getOrElse { PinOutcome.Refused(errorText(it)) } }
            busy = false
            pin = ""
            again = ""
            when (r) {
                PinOutcome.Ok -> onConfirmed()
                is PinOutcome.Wrong -> error = PasskeyPin.triesText(r.left)
                is PinOutcome.Refused -> error = r.text
                // The vault's locked: the sheet goes back to its unlock screen, which says why.
                PinOutcome.LockedOut -> Unit
            }
            runCatching { focus.requestFocus() }
        }
    }

    LockBox(heading, detail, icon = Marks.Key) {
        if (choosing) Text("Choose a passkey PIN. You'll type it each time you use or make a passkey, on all your devices. 4 to 12 digits, and not an easy one like 1234.", Modifier.testTag("pin-choose"))
        PinField(pin, { pin = it }, if (choosing) "Choose a passkey PIN" else "Passkey PIN", "passkey-pin", { submit() }, focus)
        if (choosing) PinField(again, { again = it }, "Type it again", "passkey-pin-again", { submit() })
        error?.let { ErrorCard(it) }
        Button(onClick = { submit() }, enabled = !busy && pin.isNotEmpty(), modifier = Modifier.fillMaxWidth().testTag("passkey-pin-go")) { Text(if (busy) "Checking…" else "Continue") }
        TextButton(onClick = onCancel, enabled = !busy, modifier = Modifier.testTag("cancel")) { Text("Cancel") }
    }
}

/** A secret that's easier to get right when you can read it: a Secret Key, a 2FA secret, a
 *  private key. Shown, but typed like a password, and kept out of what the keyboard learns. */
@Composable
fun VisibleSecretField(value: String, onChange: (String) -> Unit, label: String, tag: String, modifier: Modifier = Modifier.fillMaxWidth(), singleLine: Boolean = true, minLines: Int = 1) {
    SensitiveWhile(value.isNotEmpty())
    NoKeyboardLearning {
        OutlinedTextField(
            value = value,
            onValueChange = onChange,
            label = { Text(label) },
            singleLine = singleLine,
            minLines = minLines,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
            modifier = modifier.testTag(tag),
        )
    }
}

/** The once-only fingerprint question is up. The vault is open by then, and a screen that shows
 *  the unlock pane only while it's locked would drop the question: it keeps the pane while this
 *  is true. Cleared when the question's answered or the pane goes. */
object BiometricOfferHold {
    var pending by mutableStateOf(false)
}

/** Vault password, with a biometric if it's set up. Shared by the app and the autofill
 *  and passkey sheets, so they unlock exactly the same way. `onProof` hears which of the two
 *  it was, before `onUnlocked`: that unlock is the one proof for what the sheet goes on to do
 *  (A74). After a vault password, a phone that could use a fingerprint and doesn't is asked,
 *  once, whether to. */
@Composable
fun UnlockPane(activity: FragmentActivity, heading: String, onUnlocked: () -> Unit, onCancel: (() -> Unit)? = null, onProof: ((ProofKind) -> Unit)? = null, inApp: Boolean = false) {
    var password by remember { mutableStateOf("") }
    var offer by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var removed by remember { mutableStateOf(false) }
    var rotatedOut by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    // After five wrong passkey PINs, only the vault password, and it says so.
    val pinLocked = remember { Pw.client()?.let { PasskeyPin.lockedOut(it.store) } == true }
    var canBio by remember { mutableStateOf(Biometrics.enrolled && Biometrics.available(ctx) && !pinLocked) }
    var opened by remember { mutableStateOf(false) }
    var wrong by remember { mutableIntStateOf(0) }
    var forgot by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    val still = calm()

    /** The lock opens before the screen behind it is there; nothing waits for it with motion off. */
    suspend fun open() {
        opened = true
        if (inApp && !still) delay(360)
        BiometricOfferHold.pending = false
        onUnlocked()
    }

    fun biometric() {
        error = null
        Biometrics.unlock(activity) { r ->
            r.onSuccess { secret ->
                busy = true
                BiometricOfferHold.pending = inApp
                scope.launch {
                    val done = withContext(Dispatchers.IO) { runCatching { Pw.client()!!.unlockWithSecret(secret) } }
                    secret.fill(0)
                    busy = false
                    done.onSuccess {
                        Pw.touch()
                        onProof?.invoke(ProofKind.BIOMETRIC)
                        open()
                    }.onFailure {
                        BiometricOfferHold.pending = false
                        // The password changed on another device: these keys are the old ones.
                        if (it is WrongPasswordError) {
                            Biometrics.forget()
                            canBio = false
                            error = "Your vault password has changed. Open it with the new one, then turn the fingerprint on again."
                        } else {
                            if (it is ApiError && it.status == 401) removed = true
                            error = errorText(it)
                        }
                    }
                }
            }.onFailure { e ->
                if (e is Biometrics.Invalidated) canBio = false
                if (!(e is Biometrics.Failed && e.cancelled)) error = e.message else runCatching { focus.requestFocus() }
            }
        }
    }

    fun submit() {
        if (password.isEmpty() || busy) return
        busy = true
        BiometricOfferHold.pending = inApp
        error = null
        scope.launch {
            val done = withContext(Dispatchers.IO) { runCatching { Pw.client()!!.unlock(password) } }
            busy = false
            done.onSuccess {
                if (inApp) Typed.password = password
                password = ""
                Pw.touch()
                onProof?.invoke(ProofKind.MASTER)
                // Once per phone: it has a fingerprint and isn't using it here.
                if (Biometrics.available(ctx) && !Biometrics.enrolled && !Pw.prefs.biometricOffered) {
                    Pw.prefs.biometricOffered = true
                    BiometricOfferHold.pending = true
                    offer = true
                } else {
                    open()
                }
            }.onFailure {
                BiometricOfferHold.pending = false
                wrong++
                // /session answers wrong proofs as WrongPasswordError, so a 401 here is the
                // device token itself: removed in Devices, or "sign out everywhere".
                if (it is ApiError && it.status == 401) removed = true
                if (it is WrongPasswordError && it.changedElsewhere) rotatedOut = true
                error = errorText(it)
            }
        }
    }

    LaunchedEffect(Unit) { if (canBio) biometric() else runCatching { focus.requestFocus() } }

    DisposableEffect(Unit) { onDispose { BiometricOfferHold.pending = false } }
    val client = Pw.client()
    val watch = if (inApp && client != null) rememberBackIn(client, forgot) else null
    if (forgot && watch != null) return ForgotScreen(watch, null, if (canBio) ({ forgot = false; biometric() }) else null, { forgot = false }) { scope.launch { open() } }
    if (offer) {
        BiometricOffer(activity) {
            BiometricOfferHold.pending = false
            onUnlocked()
        }
        return
    }

    LockBox(
        heading, open = opened, wrong = wrong,
        top = if (watch == null) null else {
            {
                val asked = watch.state?.request
                if (asked != null && watch.asked == null) BackInWarning(asked) { watch.stop() }
            }
        },
    ) {
        if (pinLocked) ErrorCard(PasskeyPin.LOCKED_TEXT)
        SecretField(password, { password = it }, "Vault password", "master-password", Modifier.fillMaxWidth().focusRequester(focus), onDone = { submit() })
        error?.let { ErrorCard(it) }
        if (rotatedOut) {
            Text("If it was the vault password, try the new one. If the Secret Key was changed, this phone holds the old one and has to be added again.", style = MaterialTheme.typography.bodyMedium)
            OutlinedButton(onClick = {
                Pw.forgetSecretKey()
                onUnlocked()
            }, modifier = Modifier.fillMaxWidth().testTag("rejoin")) { Text("Add this phone again") }
        }
        if (removed) {
            Text("This phone was removed from your account, or you signed out everywhere. Its encrypted copy is still here.", style = MaterialTheme.typography.bodyMedium)
            OutlinedButton(onClick = {
                // Back to connecting. The Secret Key and the offline copy stay.
                Pw.disconnect()
                onUnlocked()
            }, modifier = Modifier.fillMaxWidth().testTag("connect-again")) { Text("Connect this phone again") }
        }
        Button(onClick = { submit() }, enabled = !busy && password.isNotEmpty(), modifier = Modifier.fillMaxWidth().testTag("unlock")) { Text(if (busy) "Opening…" else "Open") }
        if (canBio) TextButton(onClick = { biometric() }, enabled = !busy, modifier = Modifier.fillMaxWidth().testTag("use-biometric")) {
            Icon(Marks.Finger, null, Modifier.size(20.dp))
            Text("Use my fingerprint")
        }
        if (onCancel != null) TextButton(onClick = onCancel, enabled = !busy, modifier = Modifier.testTag("unlock-cancel")) { Text("Cancel") }
        val mine = watch?.asked
        if (mine != null) Notice(
            if (mine.ready) "${mine.asked.helper} let you back in. Choose a new vault password." else if (System.currentTimeMillis() >= (BackIn.millis(mine.asked.opensAt) ?: Long.MAX_VALUE)) "${mine.asked.helper} can let you back in now." else "${mine.asked.helper} can let you back in ${momentText(mine.asked.opensAt)}.",
            Modifier.testTag("backin-mine"), action = "Look" to { forgot = true },
        )
        else if (watch != null) TextButton(onClick = { forgot = true }, enabled = !busy, modifier = Modifier.testTag("forgot-it")) { Text("Forgot it?", color = ink.textMuted) }
    }
}

/** "Use your fingerprint next time?", once, straight after a vault password unlock on a phone
 *  that has a fingerprint or face set up but doesn't use it here (A74). The vault password was
 *  typed a moment ago, which is what turning it on in Settings asks for too. Either answer goes on. */
@Composable
fun BiometricOffer(activity: FragmentActivity, onDone: () -> Unit) {
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    LockBox("Use your fingerprint next time?", "One touch then opens Passwords and signs you in with a passkey on this phone. Your vault password still works, and you can change this in Settings.", icon = Marks.Finger, titleTag = "bio-offer") {
        error?.let { ErrorCard(it) }
            Button(onClick = {
                val client = Pw.client()
                if (client == null || !client.unlocked) {
                    onDone()
                    return@Button
                }
                busy = true
                error = null
                val secret = client.currentUnlockSecret()
                Biometrics.enroll(activity, secret) { r ->
                    secret.fill(0)
                    busy = false
                    r.onSuccess { onDone() }.onFailure { e ->
                        if (e is Biometrics.Failed && e.cancelled) onDone() else error = e.message ?: "That didn't work. You can turn it on later in Settings."
                    }
                }
            }, enabled = !busy, modifier = Modifier.fillMaxWidth().testTag("bio-offer-on")) { Text("Turn on") }
            TextButton(onClick = onDone, enabled = !busy, modifier = Modifier.testTag("bio-offer-later")) { Text("Not now") }
    }
}

/** Ask again for one item (the item's "reprompt" setting, or turning on biometric unlock):
 *  a biometric if it's set up, otherwise the vault password, checked locally. */
@Composable
fun ConfirmIdentityPane(activity: FragmentActivity, heading: String, detail: String?, biometricFirst: Boolean, onConfirmed: () -> Unit, onCancel: () -> Unit) {
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    // Only with the key that dies when a new fingerprint's added. Without it, the password.
    var canBio by remember { mutableStateOf(biometricFirst && Biometrics.enrolled && Biometrics.available(ctx)) }

    fun bio() {
        Biometrics.confirm(activity, heading, detail) { r ->
            if (r.exceptionOrNull() is Biometrics.Invalidated) canBio = false
            r.onSuccess { onConfirmed() }.onFailure { e -> if (!(e is Biometrics.Failed && e.cancelled)) error = e.message }
        }
    }
    LaunchedEffect(Unit) { if (canBio) bio() }

    fun check() {
        if (busy || password.isEmpty()) return
        busy = true
        error = null
        scope.launch {
            val ok = withContext(Dispatchers.IO) { Pw.client()?.checkPassword(password) == true }
            busy = false
            if (ok) onConfirmed() else error = "That vault password isn't right."
        }
    }
    LockBox(heading, detail) {
        SecretField(password, { password = it }, "Vault password", "confirm-password", onDone = { check() })
        error?.let { ErrorCard(it) }
        Button(onClick = { check() }, enabled = !busy && password.isNotEmpty(), modifier = Modifier.fillMaxWidth().testTag("confirm")) { Text(if (busy) "Checking…" else "Go on") }
        if (canBio) TextButton(onClick = { bio() }, modifier = Modifier.fillMaxWidth().testTag("use-biometric")) {
            Icon(Marks.Finger, null, Modifier.size(20.dp))
            Text("Use my fingerprint")
        }
        TextButton(onClick = onCancel, modifier = Modifier.testTag("cancel")) { Text("Cancel") }
    }
}

fun toast(activity: android.content.Context, text: String) = Toast.makeText(activity, text, Toast.LENGTH_SHORT).show()
