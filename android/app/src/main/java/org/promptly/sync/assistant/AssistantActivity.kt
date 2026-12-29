package org.promptly.sync.assistant

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.ContactsContract
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import org.promptly.sync.MainActivity
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.maps.Maps
import org.promptly.sync.maps.Nav
import org.promptly.sync.maps.Voice
import org.promptly.sync.talk.LOWER_MS
import org.promptly.sync.talk.LocalBlurred
import org.promptly.sync.talk.MainButton
import org.promptly.sync.talk.Motion
import org.promptly.sync.talk.Phase
import org.promptly.sync.talk.QuietButton
import org.promptly.sync.talk.Talk
import org.promptly.sync.talk.TalkActions
import org.promptly.sync.talk.TalkBody
import org.promptly.sync.talk.TalkCard
import org.promptly.sync.talk.TalkService
import org.promptly.sync.talk.TalkUi
import org.promptly.sync.talk.VoiceLook
import org.promptly.sync.talk.VoicePanel
import org.promptly.sync.talk.VoicePress
import org.promptly.sync.talk.blurBehind
import org.promptly.sync.talk.ink
import org.promptly.sync.talk.motionOf
import org.promptly.sync.talk.pressing
import org.promptly.sync.talk.status
import kotlin.concurrent.thread

/** What the assistant gesture opens (also the Quick Settings tile, the icon's
 *  Talk shortcut and the Talk notification). Normally a Talk conversation: you just
 *  talk, it answers, you talk over it to interrupt, and it carries on if the screen
 *  locks ([Talk]). If the server has no live Talk, or it's turned off in the
 *  settings, it's one question at a time over `/api/assistant`, as before.
 *  On a locked phone it asks you to unlock first, unless you let it answer there
 *  ("Hey Promptly", or a Bluetooth button). Then the server keeps everything private
 *  back, and it asks for the unlock when what you want needs one.
 *  How it looks is yours to pick on this phone ([VoicePanel]): the bar, or the light. */
class AssistantActivity : ComponentActivity() {
    /** What has to be sorted out before it can listen. */
    private enum class Gate { UNLOCK, NOT_LINKED, NO_MIC, OPEN }

    /** A Talk conversation, or one question at a time. */
    private enum class Mode { TALK, CLASSIC }

    private val gate = mutableStateOf(Gate.UNLOCK)
    private val mode = mutableStateOf(Mode.TALK)
    /** Why it's one question at a time this time, when Talk couldn't be used. */
    private val fellBack = mutableStateOf<String?>(null)
    @Volatile private var alive = true
    @Volatile private var busy = false
    @Volatile private var hearing = false
    private var unlocking = false
    private var picking = false
    private var askingMic = false
    private var pickingFor: JSONObject? = null
    /** Set when "Hey Promptly" opened the sheet: how loud the room was just before. */
    private var wakeFloor: Double? = null

    private val askMic = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        askingMic = false
        if (ok) begin() else gate.value = Gate.NO_MIC
    }

    private val contactPicker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        picking = false
        val wanted = pickingFor
        pickingFor = null
        val uri = result.data?.data
        if (result.resultCode == Activity.RESULT_OK && uri != null && wanted != null) {
            // Android lets the app read just this one, because you picked it.
            val number = runCatching {
                contentResolver.query(uri, arrayOf(ContactsContract.CommonDataKinds.Phone.NUMBER), null, null, null)?.use { row ->
                    if (row.moveToFirst()) row.getString(0) else null
                }
            }.getOrNull()
            if (number != null && PhoneActions.open(this, wanted, number.trim())) finish()
        }
    }

    // Whether the panel is up. It slides in once it's drawn, and out before it closes.
    private val raised = MutableTransitionState(false).apply { targetState = true }
    private var closed = false
    private val look = mutableStateOf(VoiceLook.BAR)

    override fun onCreate(savedInstanceState: Bundle?) {
        noWindowAnimation()
        super.onCreate(savedInstanceState)
        Nav.init(this)
        current = this
        look.value = Talk.look(this)
        enableEdgeToEdge()
        setContent { Panel() }
        arrive(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // You walked away from a picker and started again.
        picking = false
        arrive(intent)
    }

    private fun arrive(intent: Intent?) {
        // "Hey Promptly" opened it: it waits to hear you before anything else happens.
        wakeFloor = if (intent?.getBooleanExtra(WakeWord.EXTRA_WAKE, false) == true) intent.getDoubleExtra(WakeWord.EXTRA_FLOOR, 200.0) else null
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard == null || !keyguard.isKeyguardLocked) {
            begin()
            return
        }
        // "Hey Promptly" on a locked phone: unless you turned that off. Private
        // things still wait for an unlock, as with a headset's button.
        if (wakeFloor != null && WakeWord.whenLocked(this)) {
            setTurnScreenOn(true)
            begin(locked = true)
            return
        }
        // A car's or headset's voice button (Bluetooth's voice-recognition command
        // arrives as VOICE_COMMAND) on a locked phone: only if you allowed it in
        // Account -> Voice (owner decision 4). Private reads still need an unlock.
        if (intent?.action == Intent.ACTION_VOICE_COMMAND && Talk.bluetoothLocked(this)) {
            begin(locked = true)
            return
        }
        gate.value = Gate.UNLOCK
        unlock(then = ::begin, otherwise = ::finish)
    }

    /** Ask for the PIN, face or finger. */
    private fun unlock(then: () -> Unit, otherwise: () -> Unit) {
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard == null || !keyguard.isKeyguardLocked) return then()
        if (unlocking) return
        unlocking = true
        keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() {
                unlocking = false
                then()
            }

            override fun onDismissCancelled() {
                unlocking = false
                otherwise()
            }

            override fun onDismissError() {
                unlocking = false
                otherwise()
            }
        })
    }

    /** Over the lock screen no longer: lock the phone again and it's gone from it. */
    private fun unlocked() = setShowWhenLocked(false)

    private fun begin() = begin(locked = false)

    private fun begin(locked: Boolean) {
        look.value = Talk.look(this)
        // From here on it's your answers: lock the phone and they're gone. Started
        // locked, the sheet stays over the lock screen until you unlock.
        setShowWhenLocked(locked)
        if (Maps.server(this) == null) {
            gate.value = Gate.NOT_LINKED
            return
        }
        if (!Voice.allowed(this)) {
            askForMic()
            return
        }
        gate.value = Gate.OPEN
        fellBack.value = null
        if (Talk.live) {
            // A conversation that's still going: back to it.
            mode.value = Mode.TALK
            return
        }
        Talk.dismissEnded()
        // One engine (WP-T14): always Talk; one question at a time is only the
        // fallback when Talk can't start (an older server, a weak connection).
        mode.value = Mode.TALK
        startTalk()
    }

    private fun startTalk() {
        Talk.start(this, wakeFloor)
        // Only the once: Try again, or the next thing you ask, starts as the button does.
        wakeFloor = null
        // The notification that keeps it going after the screen locks may only start
        // while this is on screen; onResume does it when that's still to come.
        // Not while it's only waiting to hear you after "Hey Promptly": nothing has
        // started yet, and its media controls would take over a headset's buttons.
        // TalkPane starts it once you've spoken.
        if (!Talk.ui.value.waiting && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) TalkService.start(this)
    }

    override fun onResume() {
        super.onResume()
        look.value = Talk.look(this)
        if (gate.value == Gate.OPEN && mode.value == Mode.TALK && Talk.live && !Talk.ui.value.waiting) TalkService.start(this)
    }

    /** One question at a time over `/api/assistant`, once Talk has let go of the microphone. */
    private fun classic(why: String?) {
        if (getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true) {
            // This way doesn't know about the lock, so it only starts once you've unlocked.
            Talk.dismissEnded()
            gate.value = Gate.UNLOCK
            unlock(then = { gate.value = Gate.OPEN; classic(why) }, otherwise = ::finish)
            return
        }
        unlocked()
        mode.value = Mode.CLASSIC
        fellBack.value = why
        Talk.dismissEnded()
        Voice.newConversation()
        if (!Talk.live) {
            listen()
            return
        }
        thread(name = "assistant-wait") {
            val until = System.currentTimeMillis() + 3000
            while (Talk.live && System.currentTimeMillis() < until) Thread.sleep(50)
            runOnUiThread { if (alive && mode.value == Mode.CLASSIC) listen() }
        }
    }

    private fun askForMic() {
        askingMic = true
        askMic.launch(Manifest.permission.RECORD_AUDIO)
    }

    private fun work(job: () -> Unit) {
        if (busy) return
        busy = true
        Nav.hush()
        thread(name = "assistant") {
            try {
                job()
            } finally {
                busy = false
            }
        }
    }

    private fun listen() {
        hearing = true
        work { Voice.listenOnce(applicationContext) { alive && hearing } }
    }

    /** A tap on Yes or No answers it straight away, even while it's listening for one. */
    private fun tapped(words: String) {
        hearing = false
        Nav.hush()
        thread(name = "assistant") {
            while (busy) Thread.sleep(20)
            busy = true
            try {
                Voice.ask(applicationContext, null, words)
            } finally {
                busy = false
            }
        }
    }

    /** You said a name your server has no number for: choose them. */
    fun pickContact(action: JSONObject) {
        runOnUiThread {
            pickingFor = action
            picking = true
            contactPicker.launch(Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI))
        }
    }

    private fun noWindowAnimation() {
        if (Build.VERSION.SDK_INT >= 34) {
            overrideActivityTransition(OVERRIDE_TRANSITION_OPEN, 0, 0)
            overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, 0)
        } else {
            @Suppress("DEPRECATION") overridePendingTransition(0, 0)
        }
    }

    /** On screen: let the panel slide away first. Off screen: nothing to watch. */
    override fun finish() {
        if (closed) return
        if (!lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) {
            closeNow()
            return
        }
        closed = true
        raised.targetState = false
        window.decorView.postDelayed({
            closed = false
            closeNow()
        }, LOWER_MS.toLong())
    }

    private fun closeNow() {
        closed = true
        super.finish()
        if (Build.VERSION.SDK_INT < 34) {
            @Suppress("DEPRECATION") overridePendingTransition(0, 0)
        }
    }

    private fun dismiss() {
        alive = false
        Nav.hush()
        // Close ends the conversation; leaving the sheet (home, lock) doesn't.
        if (mode.value == Mode.TALK) Talk.end()
        finish()
    }

    override fun onStop() {
        super.onStop()
        // Gone from the screen, including when the phone locks: so is the answer.
        if (!unlocking && !picking && !askingMic && !isChangingConfigurations) {
            alive = false
            finish()
        }
    }

    override fun onDestroy() {
        alive = false
        if (current === this) current = null
        // "Hey Promptly" (if it's on) may have been waiting for this sheet to finish.
        if (!Talk.live) WakeWord.finished(this)
        super.onDestroy()
    }

    @Composable
    private fun Panel() {
        val dark = isSystemInDarkTheme()
        val talk by Talk.ui.collectAsState()
        val classic by Voice.state.collectAsState()
        val which = look.value
        val open = gate.value == Gate.OPEN
        val talking = open && mode.value == Mode.TALK
        val scroll = rememberScrollState()
        CompositionLocalProvider(LocalBlurred provides blurBehind(window, which == VoiceLook.LIGHT, raised.targetState)) {
            VoicePanel(
                look = which,
                dark = dark,
                raised = raised,
                motion = when {
                    talking -> motionOf(talk)
                    !open -> Motion.STILL
                    classic == Voice.State.HEARD -> Motion.LISTEN
                    classic == Voice.State.THINKING -> Motion.THINK
                    else -> Motion.STILL
                },
                loudness = { Talk.level },
                status = when {
                    talking -> status(talk)
                    !open -> "Promptly"
                    classic == Voice.State.HEARD -> "Listening"
                    classic == Voice.State.THINKING -> "Thinking"
                    else -> "Tap the line to ask."
                },
                voiceName = if (talking) pressing(talk).says else "Ask",
                onVoice = { if (talking) talkActions.voice() else if (open) listen() },
                onType = if (talking && talk.phase == Phase.LIVE) talkActions::text else null,
                onClose = ::dismiss,
                scroll = scroll,
            ) {
                when (gate.value) {
                    Gate.UNLOCK -> Words("Unlock your phone to ask Promptly", ink.said, color = ink.text)
                    Gate.NOT_LINKED -> Fix("Link this phone to your Promptly first.", "Link this phone") {
                        startActivity(Intent(this@AssistantActivity, MainActivity::class.java))
                        finish()
                    }
                    Gate.NO_MIC -> Fix("Promptly needs the microphone to hear you.", "Allow microphone", ::askForMic)
                    Gate.OPEN -> if (talking) TalkPane(talk, scroll) else Asking()
                }
            }
        }
    }

    /** Something to put right first, and the button that does. */
    @Composable
    private fun Fix(words: String, button: String, onClick: () -> Unit) {
        Words(words, ink.said, color = ink.text)
        Box(Modifier.padding(top = 14.dp, bottom = 4.dp)) { MainButton(button, onClick) }
    }

    private val talkActions = object : TalkActions {
        override fun close() = dismiss()
        override fun voice() {
            when (pressing(Talk.ui.value)) {
                VoicePress.STOP -> Talk.interrupt()
                VoicePress.MUTE, VoicePress.UNMUTE -> Talk.toggleMute()
                VoicePress.TALK -> Talk.pressTalk()
                VoicePress.DONE -> Talk.releaseTalk()
                VoicePress.NOTHING -> Unit
            }
        }
        override fun confirm(yes: Boolean) {
            Talk.confirm(yes)
        }
        override fun text(words: String) {
            Talk.text(words)
        }
        override fun openCard(card: TalkCard) {
            val url = card.url ?: return
            val full = if (url.startsWith("/")) (Maps.server(this@AssistantActivity) ?: return) + url else url
            if (!full.startsWith("https://") && !full.startsWith("http://")) return
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(full))) }
        }
        override fun oneAtATime() {
            Talk.end()
            classic("Weak connection, so it's one question at a time. Tap the line for each.")
        }
        override fun clearNotice() {
            Talk.clearNotice()
        }
        override fun unlock() {
            this@AssistantActivity.unlock(then = ::unlocked, otherwise = {})
        }
        override fun settings() {
            startActivity(Intent(this@AssistantActivity, AssistantSettingsActivity::class.java))
        }
    }

    @Composable
    private fun ColumnScope.TalkPane(ui: TalkUi, scroll: ScrollState) {
        // You spoke after "Hey Promptly": now it's a conversation, with its notification.
        LaunchedEffect(ui.waiting) {
            if (!ui.waiting && Talk.live && lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) TalkService.start(this@AssistantActivity)
        }
        // Unlocked, however that was done: it isn't for the lock screen any more.
        LaunchedEffect(ui.locked) { if (!PhoneActions.locked(this@AssistantActivity)) unlocked() }
        // What you asked needs it: ask straight away, so a glance or a finger is enough.
        LaunchedEffect(ui.unlock) { if (ui.unlock) talkActions.unlock() }
        LaunchedEffect(ui.phase, ui.problem) {
            if (ui.phase != Phase.ENDED) return@LaunchedEffect
            val problem = ui.problem
            when {
                problem == null -> {
                    // Said goodbye, went quiet for two minutes, or Close.
                    Talk.dismissEnded()
                    finish()
                }
                problem.fallback -> classic("${problem.show} One question at a time instead.")
            }
        }
        val problem = ui.problem
        if (ui.phase == Phase.ENDED && problem != null && !problem.fallback) {
            if (problem.code == "not_signed_in" || problem.code == "not_linked") {
                Fix(problem.show, "Link this phone") {
                    startActivity(Intent(this@AssistantActivity, MainActivity::class.java))
                    finish()
                }
            } else {
                Fix(problem.show, "Try again") {
                    Talk.dismissEnded()
                    startTalk()
                }
            }
            return
        }
        TalkBody(ui, talkActions, scroll)
    }

    /** One question at a time: the same panel, with a tap on the line for each. */
    @Composable
    private fun Asking() {
        val state by Voice.state.collectAsState()
        val reply by Voice.reply.collectAsState()
        val heard by Voice.heard.collectAsState()
        val question by Voice.question.collectAsState()
        val spoken by Voice.spoken.collectAsState()

        // Read back and waiting for a yes: listen once it's finished asking.
        LaunchedEffect(spoken) {
            if (question != null && alive) listen()
        }

        fellBack.value?.let { Words(it, Type.body, Modifier.padding(bottom = 6.dp), color = ink.dim) }
        val said = heard.orEmpty()
        if (said.isNotEmpty()) Words(said, Type.body, color = ink.dim)
        val answer = reply
        when {
            state == Voice.State.HEARD -> Words("Listening", ink.said, color = ink.dim)
            state == Voice.State.THINKING -> Words("Thinking", ink.said, color = ink.dim)
            answer != null -> {
                Words(answer, if (answer.length > 170) ink.saidLong else ink.said, Modifier.padding(top = 4.dp), color = ink.text)
                if (question == null) Words("Tap the line to ask again.", Type.body, Modifier.padding(top = 4.dp), color = ink.dim)
            }
            else -> Words("Tap the line to ask.", ink.said, color = ink.dim)
        }
        if (question != null && state != Voice.State.THINKING) {
            Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                MainButton("Yes") { tapped("yes") }
                QuietButton("No") { tapped("no") }
            }
        }
    }

    companion object {
        /** Where it was opened from ("tile", "shortcut"): for the record only. */
        const val EXTRA_FROM = "org.promptly.assistant.FROM"

        /** The sheet that's open right now, if any. */
        @Volatile var current: AssistantActivity? = null
            private set

        /** Something else is on screen now: the answer can finish in the background. */
        fun leave() {
            current?.let { sheet -> sheet.runOnUiThread { sheet.finish() } }
        }
    }
}
