package org.promptly.sync.talk

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject

/** Debug builds only: plays the assistant's panel with no server, no microphone and
 *  made-up plans, through the real [TalkCore], to look at it on an emulator.
 *  `adb shell am start -n org.promptly.app/org.promptly.sync.talk.VoicePreviewActivity
 *  --es moment asks --es look light` (moments: listening, asks, day, timer, long, muted, idle). */
class VoicePreviewActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val moment = intent.getStringExtra("moment") ?: "asks"
        val look = if (intent.getStringExtra("look") == "light") VoiceLook.LIGHT else VoiceLook.BAR
        setContent {
            val raised = remember { MutableTransitionState(false).apply { targetState = true } }
            val stage = remember { Stage() }
            val ui by stage.core.ui.collectAsState()
            val scroll = rememberScrollState()
            var loud by remember { mutableStateOf(0f) }
            LaunchedEffect(Unit) { stage.play(moment) { loud = it } }
            CompositionLocalProvider(LocalBlurred provides blurBehind(window, look == VoiceLook.LIGHT && !intent.getBooleanExtra("plain", false), raised.targetState)) { VoicePanel(
                look, isSystemInDarkTheme(), raised, motionOf(ui), { loud }, status(ui), pressing(ui).says,
                onVoice = { if (pressing(ui) == VoicePress.STOP) stage.core.interrupt() else stage.core.toggleMute() },
                onType = stage.core::text, onClose = ::finish, scroll = scroll,
            ) {
                TalkBody(
                    ui,
                    object : TalkActions {
                        override fun close() = finish()
                        override fun voice() = Unit
                        override fun confirm(yes: Boolean) { stage.core.confirm(yes); stage.say("reply", "text" to if (yes) "Sent." else "Okay, I'll leave it.", "done" to true) }
                        override fun text(words: String) { stage.core.text(words) }
                        override fun openCard(card: TalkCard) = Unit
                        override fun oneAtATime() = Unit
                        override fun clearNotice() { stage.core.clearNotice() }
                        override fun unlock() = Unit
                        override fun settings() = Unit
                    },
                    scroll,
                )
            } }
        }
    }

    private class Stage {
        private lateinit var socket: TalkSocketListener
        private val quiet = object : Speaker {
            override fun push(pcm: ByteArray) = Unit
            override fun startReply() = Unit
            override fun stop(): Long? = null
            override fun playedMs(): Long? = null
            override val playing = false
            override fun duck() = Unit
            override fun unduck() = Unit
            override val ducked = false
            override fun endTone() = Unit
        }
        private val opener = object : SocketOpener {
            override fun open(query: Map<String, String>, listener: TalkSocketListener): TalkSocket {
                socket = listener
                return object : TalkSocket {
                    override fun sendText(text: String) = true
                    override fun sendBytes(bytes: ByteArray) = true
                    override fun close(code: Int) = Unit
                }
            }
        }
        private val ticker = ExecutorTicker()
        val core = TalkCore(ticker, quiet, { null }, { _, _ -> }, opener, { JSONObject() })

        fun say(type: String, vararg with: Pair<String, Any?>) {
            val o = JSONObject().put("type", type)
            with.forEach { (k, v) -> o.put(k, v) }
            socket.onText(o.toString())
        }

        private suspend fun ask(words: String, loud: (Float) -> Unit) {
            val parts = words.split(' ')
            for (i in parts.indices) {
                say("partial", "text" to parts.take(i + 1).joinToString(" "))
                loud(0.03f + (i * 7 % 5) * 0.02f)
                delay(230)
            }
            loud(0f)
        }

        private suspend fun answer(heard: String, sentences: List<String>, then: () -> Unit = {}) {
            say("heard", "text" to heard, "message_id" to "m")
            say("state", "state" to "thinking", "muted" to false)
            delay(1100)
            say("state", "state" to "speaking", "muted" to false)
            say("reply", "text" to sentences.joinToString(" "), "done" to true)
            then()
            var at = 0
            for (s in sentences) {
                at += s.length + 1
                say("spoken", "chars" to at.coerceAtMost(sentences.joinToString(" ").length))
                delay(s.length * 45L)
            }
            say("state", "state" to "listening", "muted" to false)
        }

        suspend fun play(moment: String, loud: (Float) -> Unit) {
            core.start()
            delay(150)
            socket.onOpen()
            say("ready", "session_id" to "s", "turn_mode" to "hands_free", "interrupt_mode" to "talk")
            say("state", "state" to "listening", "muted" to false)
            delay(700)
            when (moment) {
                "idle" -> Unit
                "listening" -> { ask("Move my dentist to Thursday and tell Sam", loud); loud(0.09f) }
                "muted" -> core.mute()
                "day" -> {
                    ask("What's on tomorrow?", loud)
                    answer("What's on tomorrow?", listOf("Three things.", "The car goes in at nine.")) {
                        val rows = JSONArray()
                        listOf("09:00" to "Car service", "12:30" to "Lunch with Priya", "17:00" to "Mia's swimming").forEach { (at, t) -> rows.put(JSONObject().put("at", at).put("day", "").put("title", t)) }
                        say("card", "kind" to "my_day", "meta" to JSONObject().put("rows", rows).put("more", 2))
                    }
                }
                "timer" -> {
                    ask("Ten minutes for the pasta", loud)
                    answer("Ten minutes for the pasta", listOf("Done, a timer for 10 minutes called pasta.")) {
                        say("action", "action" to JSONObject().put("type", "set_timer").put("seconds", 600).put("label", "Pasta"))
                    }
                }
                "long" -> {
                    ask("How do I get red wine out of a shirt?", loud)
                    answer(
                        "How do I get red wine out of a shirt?",
                        listOf(
                            "Blot it, don't rub.", "Pour cold water through the back of the stain.",
                            "Cover it with dish soap and a little hydrogen peroxide, if the shirt is white.",
                            "Leave it for half an hour, then wash it cold.", "Check it before you use the dryer, because heat sets the stain.",
                            "If it's wool or silk, skip the peroxide and take it to a cleaner.", "Salt helps while it's still wet: heap it on, wait, and brush it off.",
                        ),
                    )
                }
                else -> {
                    val words = "I've moved my dentist appointment to Thursday at 2."
                    val q = "Message Sam on Promptly: “$words” Send it?"
                    ask("Move my dentist to Thursday and tell Sam", loud)
                    answer("Move my dentist to Thursday and tell Sam", listOf("Moved.", q)) {
                        say("ask", "question" to q, "approval_id" to "a", "expires_in" to 20, "card" to JSONObject().put("to", "Sam").put("text", words).put("short", "Send Sam this?"))
                    }
                }
            }
        }
    }
}
