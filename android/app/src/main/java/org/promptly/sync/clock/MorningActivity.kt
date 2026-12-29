package org.promptly.sync.clock

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.promptly.sync.ReadAloud
import org.promptly.sync.Store
import org.promptly.sync.browser.ui.BrowserTheme
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Press
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.look
import org.promptly.sync.talk.calm
import org.promptly.sync.widgets.Open
import org.promptly.sync.widgets.WidgetApi

/**
 * Your day, after the morning's alarm: the brief Today shows (`/api/widgets/briefing`), and a
 * button to have it read out. It never shows over the lock screen: [RingActivity] opens it
 * once the phone is unlocked. Nothing of it is kept on the phone.
 */
class MorningActivity : ComponentActivity() {
    private var speaking by mutableStateOf(false)
    private val voice by lazy { ReadAloud(this) { speaking = it } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            BrowserTheme(isSystemInDarkTheme()) {
                var day by remember { mutableStateOf<Day?>(null) }
                var tried by rememberSaveable { mutableIntStateOf(0) }
                LaunchedEffect(tried) {
                    day = null
                    day = withContext(Dispatchers.IO) { Day.fetch(this@MorningActivity) }
                }
                Morning(day, speaking, { if (speaking) voice.stop() else voice.read(it) }, { tried++ }, { Open.go(this, Open.PROMPTLY, "/today"); finish() }) { finish() }
            }
        }
    }

    override fun onStop() {
        super.onStop()
        voice.stop()
    }

    override fun onDestroy() {
        voice.close()
        super.onDestroy()
    }

    companion object {
        /** From four until noon, stopping an alarm is getting up. */
        fun wakes(hour: Int) = hour in 4..11

        /** Is there a brief to show after this alarm? Not before the phone's first unlock:
         *  whether it's linked can't be read yet, and then the alarm just stops. */
        fun there(context: Context): Boolean = runCatching {
            val s = Store(context)
            s.hasAccount && !s.unlinked
        }.getOrDefault(false)

        fun locked(context: Context) = context.getSystemService(KeyguardManager::class.java).isKeyguardLocked

        fun open(context: Context) = context.startActivity(Intent(context, MorningActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
    }
}

/** The brief as it came: a greeting and its lines, and the same as one piece to read out. */
internal class Day(val greeting: String, val lines: List<String>, val script: String, val failed: Boolean = false) {
    companion object {
        fun of(o: JSONObject): Day {
            val a = o.optJSONArray("sections")
            return Day(o.optString("greeting").ifBlank { "Good morning" }, (0 until (a?.length() ?: 0)).mapNotNull { a!!.optJSONObject(it)?.optString("text")?.ifBlank { null } }, o.optString("script"))
        }

        fun fetch(context: Context): Day = runCatching { of(WidgetApi(Store(context).account!!).briefing()) }.getOrElse { Day("Good morning", emptyList(), "", failed = true) }
    }
}

@Composable
internal fun Morning(day: Day?, speaking: Boolean, onRead: (String) -> Unit, onAgain: () -> Unit, onToday: () -> Unit, onClose: () -> Unit) {
    val now = rememberNow()
    val still = calm()
    Box(Modifier.fillMaxSize().background(look.bg).safeDrawingPadding(), Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 560.dp).fillMaxSize()) {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(start = 24.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Words(clockTime(is24(androidx.compose.ui.platform.LocalContext.current), now.minute), Type.head.copy(fontFeatureSettings = "tnum"), Modifier.weight(1f), look.muted, 1)
                Press(Icons.Close, "Close", onClick = onClose)
            }
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
                if (day == null) return@Column
                val lines = if (day.failed) listOf("Couldn’t get your day just now.") else day.lines.ifEmpty { listOf("There’s nothing to tell you about today.") }
                for ((i, l) in (listOf(day.greeting) + lines).withIndex()) {
                    val seen = remember(day) { MutableTransitionState(still).apply { targetState = true } }
                    AnimatedVisibility(seen, enter = fadeIn(tween(420, i * 90)) + slideInVertically(tween(520, i * 90, EASE)) { it / 3 }) {
                        if (i == 0) Words(l, Type.title.copy(fontSize = 30.sp, lineHeight = 38.sp), Modifier.padding(top = 20.dp, bottom = 14.dp).semantics { heading() })
                        else Words(l, Type.body.copy(fontSize = 18.sp, lineHeight = 27.sp), Modifier.padding(vertical = 7.dp))
                    }
                }
            }
            if (day != null) Row(Modifier.fillMaxWidth().padding(24.dp), Arrangement.spacedBy(12.dp)) {
                if (day.failed) Soft("Try again", Modifier.weight(1f), fill = look.accent, ink = look.onAccent, tall = 56.dp, style = Type.head, onClick = onAgain)
                else {
                    Soft("Open Today", Modifier.weight(1f), tall = 56.dp, style = Type.head, onClick = onToday)
                    Soft(if (speaking) "Stop reading" else "Read it to me", Modifier.weight(1f), fill = look.accent, ink = look.onAccent, tall = 56.dp, style = Type.head) { onRead(day.script) }
                }
            }
        }
    }
}
