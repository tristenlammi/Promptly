package org.promptly.sync.talk

import android.os.Build
import android.provider.Settings
import android.view.Window
import android.view.WindowManager
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import kotlinx.coroutines.flow.distinctUntilChanged
import org.promptly.sync.browser.ui.DmSans
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Press
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.lookOf
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.sin

/** The two ways the assistant can look; you pick in Phone assistant.
 *  [BAR] floats over what you're doing and is only as tall as the answer.
 *  [LIGHT] has no panel: the screen dims, the words are large, and a warm light
 *  rises along the bottom edge with your voice. */
enum class VoiceLook { BAR, LIGHT }

/** What the line (or the light) is doing. */
enum class Motion { LISTEN, THINK, SPEAK, STILL }

/** The colours and type of whichever look is on. */
@Immutable
class VoiceInk(
    val text: Color, val dim: Color, val card: Color, val line: Color, val accent: Color, val onAccent: Color,
    /** What you're saying, and what it answers. */
    val said: TextStyle,
    /** An answer too long to read that large. */
    val saidLong: TextStyle,
)

private fun words(size: Int, line: Int) = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.Medium, fontSize = size.sp, lineHeight = line.sp, letterSpacing = (-0.012).em)

fun inkOf(look: VoiceLook, dark: Boolean): VoiceInk {
    val l = lookOf(dark, private = false)
    return when (look) {
        VoiceLook.BAR -> VoiceInk(l.text, l.muted, if (dark) Color(0xFF36312A) else l.raised, l.text.copy(alpha = 0.09f), l.accent, l.onAccent, words(19, 26), words(17, 25))
        VoiceLook.LIGHT -> VoiceInk(
            Color.White, Color.White.copy(alpha = 0.7f), Color(0xFF2B2623), Color.White.copy(alpha = 0.18f), l.accent, l.onAccent, words(27, 34), words(21, 29),
        )
    }
}

val LocalInk = staticCompositionLocalOf { inkOf(VoiceLook.BAR, false) }
val ink: VoiceInk @Composable get() = LocalInk.current

/** Turned off in Android's settings ("Remove animations"). */
@Composable
fun calm(): Boolean {
    val context = LocalContext.current
    return remember { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
}

/** Speech is quiet as numbers go (about 0.02 to 0.15): spread it over 0..1. */
fun shownLevel(rms: Float): Float = ((rms - 0.006f) / 0.12f).coerceIn(0f, 1f).pow(0.6f)

/** What drives the line and the light. Read only while drawing, so a moving line
 *  never lays the panel out again. */
@Stable
class Pulse {
    var t by mutableFloatStateOf(0f)
    var level by mutableFloatStateOf(0f)
}

@Composable
fun rememberPulse(motion: Motion, loudness: () -> Float): Pulse {
    val pulse = remember { Pulse() }
    val loud by rememberUpdatedState(loudness)
    val still = calm()
    LaunchedEffect(motion, still) {
        if (still) {
            pulse.level = if (motion == Motion.STILL) 0f else 0.45f
            return@LaunchedEffect
        }
        var last = 0L
        while (true) {
            withFrameNanos { now ->
                val dt = if (last == 0L) 0.016f else ((now - last) / 1e9f).coerceAtMost(0.1f)
                last = now
                pulse.t += dt
                val want = when (motion) {
                    Motion.LISTEN -> 0.2f + shownLevel(loud()) * 0.8f
                    Motion.SPEAK -> 0.2f + 0.3f * abs(sin(pulse.t * 1.7f))
                    Motion.THINK -> 0.04f
                    Motion.STILL -> 0f
                }
                pulse.level += (want - pulse.level) * (1f - exp(-dt * 7.5f))
            }
            // Muted: once it has settled there's nothing to draw.
            if (motion == Motion.STILL && pulse.level < 0.004f) {
                pulse.level = 0f
                break
            }
        }
    }
    return pulse
}

/** The voice as a line: it moves when you talk, runs along while it works, and
 *  calms down while it speaks. */
@Composable
fun VoiceLine(pulse: Pulse, motion: Motion, modifier: Modifier = Modifier) {
    val accent = if (motion == Motion.STILL) ink.dim else ink.accent
    val still = calm()
    val path = remember { Path() }
    Canvas(modifier) {
        val side = 8.dp.toPx()
        val mid = size.height / 2
        val stroke = Stroke(2.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        if (motion == Motion.THINK && !still) {
            drawLine(accent.copy(alpha = 0.28f), Offset(side, mid), Offset(size.width - side, mid), stroke.width, StrokeCap.Round)
            val long = 44.dp.toPx()
            val x = side + (sin(pulse.t * 3.2f) + 1) / 2 * (size.width - 2 * side - long)
            drawLine(accent, Offset(x, mid), Offset(x + long, mid), stroke.width, StrokeCap.Round)
        } else {
            val tall = 15.dp.toPx() * pulse.level
            val step = 2.dp.toPx()
            path.rewind()
            var x = side
            while (x <= size.width - side) {
                val u = (x - side) / (size.width - 2 * side)
                val edge = sin(PI.toFloat() * u).let { it * it }
                val y = mid + edge * tall * (sin(u * 13 + pulse.t * 7) * 0.62f + sin(u * 23 - pulse.t * 5) * 0.38f)
                if (x == side) path.moveTo(x, y) else path.lineTo(x, y)
                x += step
            }
            drawPath(path, accent, style = stroke)
        }
    }
}

/** The voice as a light along the bottom of the screen. */
@Composable
fun VoiceGlow(pulse: Pulse, motion: Motion, modifier: Modifier = Modifier) {
    val still = calm()
    val soft = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
    val path = remember { Path() }
    Canvas(
        modifier.graphicsLayer {
            // Older phones can't blur a drawing: theirs is shaded instead.
            if (soft) renderEffect = BlurEffect(26.dp.toPx(), 26.dp.toPx())
        },
    ) {
        val out = 40.dp.toPx()
        val quiet = if (motion == Motion.STILL) 0.35f else 1f
        for ((i, c) in GLOW.withIndex()) {
            val (color, share) = c
            val up = (34.dp.toPx() + pulse.level * 96.dp.toPx()) * share
            path.rewind()
            path.moveTo(-out, size.height + out)
            var x = -out
            var top = size.height
            while (x <= size.width + out) {
                val u = (x + out) / (size.width + 2 * out)
                val shape = if (motion == Motion.THINK && !still) {
                    val d = (u - (sin(pulse.t * 2.4f) + 1) / 2) * 5
                    exp(-d * d) * 1.5f
                } else {
                    sin(PI.toFloat() * u).coerceAtLeast(0f).pow(0.7f)
                }
                val y = size.height + 14.dp.toPx() - up * shape * (1 + 0.16f * sin(u * 7 + pulse.t * 1.9f + i * 2))
                if (y < top) top = y
                path.lineTo(x, y)
                x += 8.dp.toPx()
            }
            path.lineTo(size.width + out, size.height + out)
            path.close()
            if (soft) drawPath(path, color, alpha = 0.85f * quiet)
            else drawPath(path, Brush.verticalGradient(listOf(color.copy(alpha = 0f), color), top, size.height), alpha = 0.85f * quiet)
        }
    }
}

private val GLOW = listOf(Color(0xFFD97757) to 1f, Color(0xFFF0B08E) to 0.62f, Color(0xFFFFE6D4) to 0.3f)

/** The assistant over whatever you were doing, in the look you picked.
 *
 *  [body] is what's said and shown, [voice] what the line does, [voiceName] what
 *  pressing it does (read out, with [status], by a screen reader). [onType] is null
 *  when there's nothing to type to. */
@Composable
fun VoicePanel(
    look: VoiceLook,
    dark: Boolean,
    raised: MutableTransitionState<Boolean>,
    motion: Motion,
    loudness: () -> Float,
    status: String,
    voiceName: String,
    onVoice: () -> Unit,
    onType: ((String) -> Unit)?,
    onClose: () -> Unit,
    scroll: ScrollState = rememberScrollState(),
    body: @Composable ColumnScope.() -> Unit,
) {
    val pulse = rememberPulse(motion, loudness)
    val controls: @Composable (Modifier) -> Unit = { m -> Controls(look, pulse, motion, status, voiceName, onVoice, onType, onClose, m) }
    CompositionLocalProvider(LocalInk provides inkOf(look, dark)) {
        BoxWithConstraints(Modifier.fillMaxSize().quietly(onClose), contentAlignment = Alignment.BottomCenter) {
            val tallest = maxHeight
            when (look) {
                VoiceLook.BAR -> Bar(raised, dark) {
                    Column(
                        Modifier.fillMaxWidth().heightIn(max = tallest * 0.56f).fading(scroll).verticalScroll(scroll).animateContentSize(tween(420, easing = SETTLE)).padding(start = 12.dp, end = 12.dp, top = 14.dp, bottom = 6.dp),
                        content = body,
                    )
                    controls(Modifier)
                }
                VoiceLook.LIGHT -> Light(raised, pulse, motion) {
                    Column(
                        Modifier.align(Alignment.CenterHorizontally).widthIn(max = 640.dp).fillMaxWidth().heightIn(max = tallest * 0.66f).fading(scroll).verticalScroll(scroll).padding(horizontal = 24.dp),
                        content = body,
                    )
                    controls(Modifier.align(Alignment.CenterHorizontally).widthIn(max = 640.dp).padding(start = 14.dp, end = 14.dp, top = 34.dp, bottom = 14.dp))
                }
            }
        }
    }
}

private val SETTLE = CubicBezierEasing(0.22f, 1f, 0.3f, 1f)

@Composable
private fun Bar(raised: MutableTransitionState<Boolean>, dark: Boolean, content: @Composable ColumnScope.() -> Unit) {
    AnimatedVisibility(
        raised,
        enter = slideInVertically(tween(RAISE_MS, easing = SETTLE)) { it / 2 } + scaleIn(tween(RAISE_MS, easing = SETTLE), 0.92f) + fadeIn(tween(RAISE_MS / 2)),
        exit = slideOutVertically(tween(LOWER_MS, easing = FastOutLinearInEasing)) { it / 2 } + scaleOut(tween(LOWER_MS), 0.96f) + fadeOut(tween(LOWER_MS)),
    ) {
        val shape = RoundedCornerShape(30.dp)
        Column(
            Modifier.windowInsetsPadding(WindowInsets.safeDrawing).padding(10.dp).widthIn(max = 520.dp).fillMaxWidth()
                .shadow(18.dp, shape).background(lookOf(dark, private = false).surface, shape).quietly { }.padding(horizontal = 8.dp, vertical = 6.dp),
            content = content,
        )
    }
}

@Composable
private fun BoxScope.Light(raised: MutableTransitionState<Boolean>, pulse: Pulse, motion: Motion, content: @Composable ColumnScope.() -> Unit) {
    AnimatedVisibility(raised, Modifier.matchParentSize(), enter = fadeIn(tween(RAISE_MS)), exit = fadeOut(tween(LOWER_MS))) {
        Box(Modifier.fillMaxSize().background(Color(0xFF120D0B).copy(alpha = if (LocalBlurred.current) 0.93f else 0.975f))) {
            VoiceGlow(pulse, motion, Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(300.dp))
            Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)).quietly { }, content = content)
        }
    }
}

/** Whether Android is blurring what's behind ([blurBehind]). Either way the light
 *  leaves next to nothing of it to see; without the blur it's darker still. */
val LocalBlurred = staticCompositionLocalOf { false }

/** Android 12 on can blur what's behind the light, unless it's saving power or
 *  you've turned that off. It comes in with the panel, and goes out with it. */
@Composable
fun blurBehind(window: Window, on: Boolean, raised: Boolean): Boolean {
    val able = remember { Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && window.windowManager.isCrossWindowBlurEnabled }
    val most = with(LocalDensity.current) { 56.dp.toPx() }
    val radius by animateFloatAsState(if (able && on && raised) most else 0f, if (calm()) snap() else tween(if (raised) RAISE_MS else LOWER_MS), label = "blur")
    LaunchedEffect(able) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !able) return@LaunchedEffect
        // A few steps are enough to look smooth, and each one costs the window a layout.
        snapshotFlow { radius.toInt() / 12 * 12 }.distinctUntilChanged().collect { r ->
            if (r > 0) window.addFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND) else window.clearFlags(WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
            window.attributes = window.attributes.apply { blurBehindRadius = r }
        }
    }
    // The clock and battery at the top: white over the light, whatever the phone's theme.
    val dark = isSystemInDarkTheme()
    LaunchedEffect(on, dark, raised) {
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark && !(on && raised)
            isAppearanceLightNavigationBars = !dark && !(on && raised)
        }
    }
    return able && on
}

/** Type, the voice, close. */
@Composable
private fun Controls(
    look: VoiceLook, pulse: Pulse, motion: Motion, status: String, voiceName: String,
    onVoice: () -> Unit, onType: ((String) -> Unit)?, onClose: () -> Unit, modifier: Modifier,
) {
    var typing by rememberSaveable { mutableStateOf(false) }
    if (onType == null && typing) typing = false
    // Over the light itself they need to be brighter than on a panel.
    val tint = if (look == VoiceLook.LIGHT) ink.text else ink.dim
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Press(Icons.Keyboard, if (typing) "Talk instead" else "Type instead", tint = tint, enabled = onType != null) { typing = !typing }
        if (typing && onType != null) {
            TypeHere(Modifier.weight(1f)) {
                typing = false
                onType(it)
            }
        } else {
            Box(
                Modifier.weight(1f).height(48.dp).clip(CircleShape)
                    .clickable(remember { MutableInteractionSource() }, indication = null, role = Role.Button, onClick = onVoice)
                    .semantics {
                        contentDescription = status
                        liveRegion = LiveRegionMode.Polite
                        onClick(voiceName) { onVoice(); true }
                    },
            ) {
                // The light is the voice; the bar draws a line.
                if (look == VoiceLook.BAR) VoiceLine(pulse, motion, Modifier.fillMaxSize())
            }
        }
        Press(Icons.Close, "Close", tint = tint, onClick = onClose)
    }
}

@Composable
private fun TypeHere(modifier: Modifier, onSend: (String) -> Unit) {
    var said by rememberSaveable { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    val style = TextStyle(fontFamily = DmSans, fontSize = 16.sp, color = ink.text)
    LaunchedEffect(Unit) { focus.requestFocus() }
    BasicTextField(
        said, { said = it }, modifier.focusRequester(focus).semantics { contentDescription = "Type instead" },
        textStyle = style, singleLine = true, cursorBrush = SolidColor(ink.accent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
        keyboardActions = KeyboardActions(onSend = { if (said.isNotBlank()) onSend(said) }),
        decorationBox = { field ->
            Box(Modifier.heightIn(min = 40.dp).background(ink.card, CircleShape).padding(horizontal = 16.dp), contentAlignment = Alignment.CenterStart) {
                if (said.isEmpty()) Words("Ask anything", style, color = ink.dim)
                field()
            }
        },
    )
}

/** A tap on the empty space around the panel, or one swallowed by the panel itself.
 *  Not a button, so a screen reader doesn't stop on it: there's Close for that. */
@Composable
private fun Modifier.quietly(onTap: () -> Unit): Modifier {
    val tapped by rememberUpdatedState(onTap)
    return pointerInput(Unit) { detectTapGestures { tapped() } }
}

/** What has scrolled away fades out rather than being cut. */
private fun Modifier.fading(scroll: ScrollState): Modifier = graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
    drawContent()
    val edge = 26.dp.toPx()
    val above = (scroll.value / edge).coerceIn(0f, 1f)
    val below = if (scroll.maxValue == Int.MAX_VALUE) 0f else ((scroll.maxValue - scroll.value) / edge).coerceIn(0f, 1f)
    if (above > 0f) drawRect(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 1 - above), Color.Black), 0f, edge), size = size.copy(height = edge), blendMode = BlendMode.DstIn)
    if (below > 0f) drawRect(
        Brush.verticalGradient(listOf(Color.Black, Color.Black.copy(alpha = 1 - below)), size.height - edge, size.height),
        Offset(0f, size.height - edge), size.copy(height = edge), blendMode = BlendMode.DstIn,
    )
}

const val RAISE_MS = 460
const val LOWER_MS = 170
