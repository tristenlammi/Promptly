package org.promptly.sync.clock

import android.os.PowerManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import org.promptly.sync.browser.ui.look
import org.promptly.sync.talk.calm
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/** What time it is, for the screen. [frame] is read only while drawing, so a moving second hand
 *  never lays the page out again; [second] moves once a second, for the numbers. */
@Stable
class Now {
    var frame by mutableLongStateOf(System.currentTimeMillis())
    var second by mutableLongStateOf(System.currentTimeMillis())
    var minute by mutableLongStateOf(System.currentTimeMillis())

    fun at(ms: Long) {
        frame = ms
        if (ms / 1000 != second / 1000) second = ms
        if (ms / 60_000 != minute / 60_000) minute = ms
    }
}

/** Runs only while the page is in front of you: with the screen off, or another app on top,
 *  nothing ticks. The hand sweeps, or (animations off, saving power) steps once a second. */
@Composable
fun rememberNow(): Now {
    val now = remember { Now() }
    val still = calm()
    val context = LocalContext.current
    val life = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(still, life) {
        life.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            val saving = context.getSystemService(PowerManager::class.java)?.isPowerSaveMode == true
            while (true) {
                if (still || saving) {
                    now.at(System.currentTimeMillis())
                    delay(1000 - System.currentTimeMillis() % 1000)
                } else withFrameMillis { now.at(System.currentTimeMillis()) }
            }
        }
    }
    return now
}

/** The colours of the arcs, and of the dots in the list. */
@Composable
internal fun tones(): List<Color> = listOf(look.accent, look.text, Color(0xFF8A8178), Color(0xFFB9AFA5))

/** An arc on its way in, and to its own ring when another one ends. */
private class Coming(val grown: Animatable<Float, *>, val ring: Animatable<Float, *>)

/** What the finger is doing to the edge: whole minutes, and the same without rounding. */
class Winding(val minutes: Int, val turned: Float)

/**
 * The living clock. Around it, each running timer is an arc from the minute hand to where that
 * hand will be when it rings. Drag round the edge to wind up a new one.
 */
@Composable
fun Face(now: Now, timers: List<ClockTimer>, colours: Map<String, Color>, alarmAt: Long?, says: String, onWind: (Winding?) -> Unit, onSet: (Int) -> Unit, modifier: Modifier = Modifier) {
    val l = look
    val still = calm()
    val haptic = LocalHapticFeedback.current
    var wind by remember { mutableStateOf<Winding?>(null) }
    val winding by rememberUpdatedState(onWind)
    val set by rememberUpdatedState(onSet)
    val shown = timers.filterNot { it.over(now.minute) }.sortedBy { it.left(now.minute) }.take(Dial.RINGS)
    val coming = remember { mutableStateMapOf<String, Coming>() }
    var opened by remember { mutableStateOf(false) }
    for ((i, t) in shown.withIndex()) key(t.id) {
        val c = coming.getOrPut(t.id) { Coming(Animatable(if (still) 1f else 0f), Animatable(i.toFloat())) }
        // One just wound up is already where the finger left it.
        LaunchedEffect(t.id) { if (opened && now.frame - (t.endsAt - t.totalMs) < 400 && t.id == lastWound) c.grown.snapTo(1f) else c.grown.animateTo(1f, tween(if (opened) 420 else 700, easing = EASE)) }
        LaunchedEffect(t.id, i) { if (still) c.ring.snapTo(i.toFloat()) else c.ring.animateTo(i.toFloat(), spring(0.9f, 300f)) }
    }
    LaunchedEffect(shown.map { it.id }) {
        opened = true
        coming.keys.retainAll(shown.map { it.id }.toSet())
    }
    val rest by animateFloatAsState(if (wind != null) 0.25f else 1f, if (still) snap() else tween(200), label = "rest")
    val knob by animateFloatAsState(if (wind != null || timers.isEmpty()) 1f else 0f, if (still) snap() else tween(260), label = "knob")

    Canvas(
        modifier.aspectRatio(1f)
            .semantics {
                role = Role.Image
                contentDescription = says
                customActions = listOf(5, 10, 15, 30, 60).map { m -> CustomAccessibilityAction(if (m == 60) "Set a timer for 1 hour" else "Set a timer for $m minutes") { set(m); true } }
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    fun finger(at: Offset) = Dial.polar(at.x, at.y, size.width.toFloat())
                    if (!Dial.onEdge(finger(down.position).second)) return@awaitEachGesture
                    var w: Dial.Winding? = null
                    var last = -1
                    while (true) {
                        val e = awaitPointerEvent()
                        val c = e.changes.firstOrNull { it.id == down.id } ?: break
                        if (w == null && (c.position - down.position).getDistance() > viewConfiguration.touchSlop) {
                            if (c.isConsumed) break
                            // A page scrolled by its edge must not leave a timer behind.
                            val go = c.position - down.position
                            if (!Dial.winds(finger(down.position).first, Dial.hands(System.currentTimeMillis()).minute, go.x, go.y)) break
                            // A tap sets nothing: only a finger that moves winds.
                            w = Dial.Winding(Dial.hands(System.currentTimeMillis()).minute, finger(down.position).first)
                        }
                        if (w != null) {
                            w.to(finger(c.position).first)
                            c.consume()
                            if (w.minutes != last) {
                                last = w.minutes
                                haptic.performHapticFeedback(if (last % 5 == 0) HapticFeedbackType.SegmentTick else HapticFeedbackType.SegmentFrequentTick)
                            }
                            wind = Winding(w.minutes, w.turned).also(winding)
                        }
                        if (!c.pressed) {
                            val m = w?.minutes ?: 0
                            if (m > 0) {
                                haptic.performHapticFeedback(HapticFeedbackType.Confirm)
                                set(m)
                            }
                            break
                        }
                    }
                    wind = null
                    winding(null)
                }
            },
    ) {
        val u = size.width / Dial.SIZE
        val mid = Offset(size.width / 2, size.height / 2)
        val t = now.frame
        val h = Dial.hands(t)
        fun at(deg: Float, r: Float): Offset {
            val a = (deg - 90) * PI.toFloat() / 180
            return Offset(mid.x + r * u * cos(a), mid.y + r * u * sin(a))
        }
        drawCircle(l.surface, Dial.FACE * u, mid)
        drawCircle(l.line, Dial.FACE * u, mid, style = Stroke(1 * u))
        for (i in 0 until 60) {
            val hour = i % 5 == 0
            drawLine(l.text.copy(alpha = if (hour) 0.75f else 0.2f), at(i * 6f, if (hour) 117f else 122f), at(i * 6f, 127f), (if (hour) 2.5f else 1.5f) * u, StrokeCap.Round)
        }
        for (timer in shown.asReversed()) {
            val c = coming[timer.id] ?: continue
            if (timer.over(t)) continue // nothing left to go round
            val colour = colours[timer.id] ?: l.text
            val r = Dial.RING + c.ring.value * Dial.RING_STEP
            val arc = Dial.arc(timer.left(t))
            val a = rest * if (timer.paused) 0.35f else 1f
            // Over an hour: once round, faintly, for the hours, and the rest on top.
            if (arc.hours > 0) ring(colour.copy(alpha = 0.22f * a), mid, r * u, h.minute, 360f * c.grown.value, 5 * u)
            ring(colour.copy(alpha = a), mid, r * u, h.minute, arc.sweep.coerceAtLeast(0.5f) * c.grown.value, 5 * u)
        }
        wind?.let { w ->
            val round = w.turned % 360f
            if (w.turned >= 360f) ring(l.accent.copy(alpha = 0.3f), mid, Dial.RING * u, h.minute, 360f, 7 * u)
            ring(l.accent, mid, Dial.RING * u, h.minute, round.coerceAtLeast(0.5f), 7 * u)
            val inner = 127f * u
            drawArc(l.accent.copy(alpha = 0.12f), h.minute - 90, if (w.turned >= 360f) 360f else round, true, Offset(mid.x - inner, mid.y - inner), Size(inner * 2, inner * 2))
        }
        // The next alarm, if this face shows the hour it's in.
        if (alarmAt != null && alarmAt - t in 0 until 12 * Dial.HOUR) drawCircle(l.accent, 4.5f * u, at(Dial.hands(alarmAt).hour, 102f))

        rotate(h.hour, mid) { drawLine(l.text, mid, Offset(mid.x, mid.y - 68 * u), 7 * u, StrokeCap.Round) }
        rotate(h.minute, mid) { drawLine(l.text, mid, Offset(mid.x, mid.y - 100 * u), 4.5f * u, StrokeCap.Round) }
        rotate(h.second, mid) { drawLine(l.accent, Offset(mid.x, mid.y + 20 * u), Offset(mid.x, mid.y - 106 * u), 1.8f * u, StrokeCap.Round) }
        drawCircle(l.accent, 5.5f * u, mid)

        if (knob > 0f) {
            val k = at(h.minute + (wind?.turned ?: 0f), Dial.RING)
            drawCircle(l.bg, 13 * u * knob, k)
            drawCircle(l.accent, 9 * u * knob, k)
        }
    }
}

/** The timer the finger has just wound up. */
internal var lastWound: String? = null

private fun DrawScope.ring(colour: Color, mid: Offset, r: Float, from: Float, sweep: Float, width: Float) {
    if (sweep <= 0f) return
    val full = min(sweep, 360f)
    drawArc(colour, from - 90, full, false, Offset(mid.x - r, mid.y - r), Size(r * 2, r * 2), style = Stroke(width, cap = StrokeCap.Round))
}
