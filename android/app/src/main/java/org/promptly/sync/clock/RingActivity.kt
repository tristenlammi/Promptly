package org.promptly.sync.clock

import android.app.KeyguardManager
import android.content.Intent
import android.os.Bundle
import android.text.format.DateFormat
import android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.lifecycleScope
import java.time.LocalTime
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.promptly.sync.R
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.talk.calm

/** What fills the screen while it rings, over the lock screen: the time, what it's for, and
 *  what you can hit half asleep. An alarm is stopped by sliding, a timer by a tap.
 *
 *  Once a morning alarm is stopped, your day comes up ([MorningActivity]): at once if the phone
 *  is unlocked, or else as soon as you unlock it. Until then this page says good morning and
 *  the time, and nothing of yours. */
class RingActivity : ComponentActivity() {
    private var greeting by mutableStateOf(false)
    private var greeted = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(0), SystemBarStyle.dark(0))
        Ringer.init(this)
        // Also while nobody sees it: stopped from somewhere else with the screen off, it must be
        // gone, not close itself in front of the next alarm.
        lifecycleScope.launch {
            Clock.state.collect { s ->
                // Bright while it rings; the good morning may go dark by itself.
                if (Ringer.ringing(s)) window.addFlags(FLAG_KEEP_SCREEN_ON) else window.clearFlags(FLAG_KEEP_SCREEN_ON)
                if (!Ringer.ringing(s) && !greeting) finish()
            }
        }
        setContent {
            val s by Clock.state.collectAsState()
            val alarm = s.alarms.firstOrNull { it.ringing }
            val timer = s.timers.firstOrNull { it.ringing }
            // A page of its own for each: the handle of the next alarm starts at the beginning again.
            if (alarm != null) key(alarm.id) {
                Ringing(null, alarm.label.replaceFirstChar { it.uppercase() }.ifEmpty { "Alarm" }, "Snooze", { Clock.snooze(this, alarm.id) }, slides = true, behind = Ringer.behind(s)) { stopped(alarm.id) }
            } else if (timer != null) key(timer.id) {
                Ringing(timer.endsAt, timer.label.replaceFirstChar { it.uppercase() }.ifEmpty { "Timer" }, "1 more minute", { Clock.add(this, timer.id, 60_000) }, behind = Ringer.behind(s)) { Clock.cancelTimer(this, timer.id) }
            } else if (greeting) {
                Ringing(null, "Good morning", "Close", { finish() }, "Show my day") { unlock() }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        Ringer.seen(this, true)
    }

    override fun onPause() {
        super.onPause()
        Ringer.seen(this, false)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (Ringer.ringing(Clock.state.value)) greeting = false
    }

    private fun stopped(id: String) {
        val up = MorningActivity.wakes(LocalTime.now().hour) && MorningActivity.there(this)
        if (up && MorningActivity.locked(this)) {
            greeted = System.currentTimeMillis()
            greeting = true
        }
        Clock.stopAlarm(this, id)
        if (up && !greeting && Clock.state.value.let { s -> s.alarms.none { it.ringing } && s.timers.none { it.ringing } }) MorningActivity.open(this)
    }

    private fun unlock() {
        if (!MorningActivity.locked(this)) return day()
        getSystemService(KeyguardManager::class.java).requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = day()
        })
    }

    private fun day() {
        if (!greeting) return
        greeting = false
        MorningActivity.open(this)
        finish()
    }

    /** Unlocked some other way, with this page still there. */
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus || !greeting || MorningActivity.locked(this)) return
        if (System.currentTimeMillis() - greeted < 3 * 3_600_000L) day() else finish()
    }
}

private val Sans = FontFamily(Font(R.font.dm_sans_400), Font(R.font.dm_sans_500, FontWeight.Medium), Font(R.font.dm_sans_600, FontWeight.SemiBold))
private val Paper = Color(0xFFF5F2EE)
private val Dim = Color(0xFFB5ADA4)
private val Terracotta = Color(0xFFD97757)

/** [since]: when a timer ran out (it counts on from there); null for an alarm, which shows the time.
 *  [slides]: [stop] takes a slide, not a tap. [behind]: what comes up after this one. */
@Composable
internal fun Ringing(since: Long?, label: String, second: String, onSecond: () -> Unit, stop: String = "Stop", slides: Boolean = false, behind: String? = null, onStop: () -> Unit) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1000 - System.currentTimeMillis() % 1000)
            now = System.currentTimeMillis()
        }
    }
    val breath = if (calm()) 0.5f else rememberInfiniteTransition(label = "breath").animateFloat(0f, 1f, infiniteRepeatable(tween(2600), RepeatMode.Reverse), label = "breath").value
    Box(Modifier.fillMaxSize().background(Color(0xFF14110F))) {
        // A slow glow behind the time, like something waking up.
        Canvas(Modifier.fillMaxSize()) {
            val at = Offset(size.width / 2, size.height * 0.36f)
            val r = size.minDimension * (0.62f + 0.1f * breath)
            drawCircle(Brush.radialGradient(listOf(Terracotta.copy(alpha = 0.20f + 0.10f * breath), Color.Transparent), at, r), r, at)
        }
        BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding()) {
            // On its side there's no room for all of it under each other.
            val low = maxHeight < 480.dp
            val scale = LocalDensity.current.fontScale
            // The time is as large as the screen lets it be, whatever the phone's text size.
            val most = min(maxWidth.value * (if (low) 0.46f else 0.86f) / (if (since != null) 3.1f else 2.6f), if (low) maxHeight.value * 0.34f else maxHeight.value * 0.2f).coerceIn(48f, 128f) / scale
            val words: @Composable () -> Unit = {
                val context = LocalContext.current
                val big = if (since != null) "-" + Ringer.shown((now - since).coerceAtLeast(0) / 1000 * 1000) else DateFormat.format(if (DateFormat.is24HourFormat(context)) "HH:mm" else "h:mm", now).toString()
                Text(big, color = Paper, maxLines = 1, softWrap = false, style = TextStyle(fontFamily = Sans, fontSize = (if (big.length > 5) most * 0.76f else most).sp, lineHeight = (most * 1.1f).sp, letterSpacing = (-3).sp, fontFeatureSettings = "tnum"))
                Text(label, color = Dim, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center, style = TextStyle(fontFamily = Sans, fontWeight = FontWeight.Medium, fontSize = 22.sp, lineHeight = 28.sp), modifier = Modifier.padding(top = 4.dp))
                if (behind != null) Text(behind, color = Dim, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center, style = TextStyle(fontFamily = Sans, fontSize = 17.sp, lineHeight = 24.sp), modifier = Modifier.padding(top = 10.dp))
            }
            val buttons: @Composable () -> Unit = {
                Big(second, Color(0x1FFFFFFF), Paper, if (low) 72 else 84, onSecond)
                Spacer(Modifier.height(14.dp))
                if (slides) Slide("Slide to stop", "Stop the alarm", onStop) else Big(stop, Terracotta, Color.White, 72, onStop)
            }
            if (low) Row(Modifier.fillMaxSize().padding(horizontal = 32.dp, vertical = 16.dp), Arrangement.spacedBy(24.dp), Alignment.CenterVertically) {
                Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) { words() }
                Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) { buttons() }
            } else Column(Modifier.fillMaxSize().padding(horizontal = 24.dp, vertical = 28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Spacer(Modifier.weight(1f))
                words()
                Spacer(Modifier.weight(1.4f))
                buttons()
            }
        }
    }
}

private val Shape = RoundedCornerShape(20.dp)

@Composable
private fun Big(text: String, fill: Color, ink: Color, height: Int, onClick: () -> Unit) = Box(
    Modifier.widthIn(max = 420.dp).fillMaxWidth().clip(Shape).background(fill).clickable(role = Role.Button, onClick = onClick).heightIn(min = height.dp).padding(horizontal = 20.dp, vertical = 14.dp),
    contentAlignment = Alignment.Center,
) { Text(text, color = ink, textAlign = TextAlign.Center, style = TextStyle(fontFamily = Sans, fontWeight = FontWeight.SemiBold, fontSize = 20.sp)) }

/** A track with a handle: past three quarters it's done, before that it goes back. A tap only
 *  shows which way. For a screen reader, a switch or a keyboard it's a button like any other. */
@Composable
private fun Slide(text: String, says: String, onDone: () -> Unit) {
    val still = calm()
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val at = remember { Animatable(0f) }
    var done by remember { mutableStateOf(false) }
    BoxWithConstraints(
        Modifier.widthIn(max = 420.dp).fillMaxWidth().height(76.dp).clip(Shape).background(Color(0x1FFFFFFF)).semantics(mergeDescendants = true) {
            role = Role.Button
            contentDescription = says
            onClick(says) { onDone(); true }
        },
    ) {
        val knob = 88.dp
        val room = with(LocalDensity.current) { (maxWidth - knob - 12.dp).toPx() }
        val gone = (at.value / room).coerceIn(0f, 1f)
        Text(
            text, color = Paper.copy(alpha = (1 - gone * 1.8f).coerceAtLeast(0f)), textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis,
            style = TextStyle(fontFamily = Sans, fontWeight = FontWeight.SemiBold, fontSize = 20.sp), modifier = Modifier.align(Alignment.Center).fillMaxWidth().padding(start = knob + 14.dp, end = 16.dp).clearAndSetSemantics { },
        )
        // What's behind the handle fills up as it goes.
        Box(Modifier.fillMaxHeight().padding(6.dp).width(with(LocalDensity.current) { at.value.toDp() } + knob).background(Terracotta.copy(alpha = 0.35f), RoundedCornerShape(15.dp)))
        Box(
            Modifier.padding(6.dp).offset { IntOffset(at.value.roundToInt(), 0) }.width(knob).fillMaxHeight().background(Terracotta, RoundedCornerShape(15.dp))
                .pointerInput(room) {
                    detectTapGestures { if (!still) scope.launch { at.animateTo(room * 0.12f, tween(140)); at.animateTo(0f, spring(0.5f, 260f)) } }
                }
                .draggable(
                    rememberDraggableState { d -> if (!done) scope.launch { at.snapTo((at.value + d).coerceIn(0f, room)) } }, Orientation.Horizontal,
                    onDragStopped = { speed ->
                        if (at.value > room * 0.75f || (at.value > room * 0.4f && speed > 1800f)) {
                            done = true
                            haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                            if (!still) at.animateTo(room, tween(120))
                            onDone()
                        } else if (still) at.snapTo(0f) else at.animateTo(0f, spring(0.8f, 400f))
                    },
                ),
            Alignment.Center,
        ) { Icon(Icons.ChevronRight, null, Modifier.size(28.dp), tint = Color.White) }
    }
}
