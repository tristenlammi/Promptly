package org.promptly.sync.clock

import android.content.Context
import android.text.format.DateFormat
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.snapping.rememberSnapFlingBehavior
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import org.promptly.sync.browser.ui.DmSans
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.look
import org.promptly.sync.talk.calm
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The few things all of the Clock's screens are made of. */
internal object Marks {
    private fun icon(vararg paths: String) = lazy(LazyThreadSafetyMode.NONE) {
        ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f).apply {
            for (p in paths) addPath(PathParser().parsePathString(p).toNodes(), stroke = SolidColor(Color.Black), strokeLineWidth = 2f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        }.build()
    }

    val Stopwatch by icon("M12 9v4l2.5 1.5", "M4 13.5a8 8 0 1 0 16 0a8 8 0 1 0 -16 0", "M10 2h4", "M12 2v3.5")
    val Clock by icon("M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0", "M12 7v5l3.5 2")
    val Pause by icon("M9 5v14", "M15 5v14")
    val Up by icon("M12 19V5", "M5 12l7-7 7 7")
}

/** A time as this phone writes it: "4:45 pm" or "16:45". */
fun clockTime(twentyFour: Boolean, at: Long, zone: ZoneId = ZoneId.systemDefault()): String {
    val (time, half) = clockParts(twentyFour, at, zone)
    return if (half.isEmpty()) time else "$time $half"
}

/** The time, and "am" or "pm" on a phone that uses them. */
fun clockParts(twentyFour: Boolean, at: Long, zone: ZoneId = ZoneId.systemDefault()): Pair<String, String> {
    val t = Instant.ofEpochMilli(at).atZone(zone)
    return if (twentyFour) t.format(DateTimeFormatter.ofPattern("HH:mm")) to "" else t.format(DateTimeFormatter.ofPattern("h:mm")) to t.format(DateTimeFormatter.ofPattern("a", Locale.getDefault())).lowercase()
}

fun hourParts(twentyFour: Boolean, hour: Int, minute: Int): Pair<String, String> =
    if (twentyFour) "%02d:%02d".format(hour, minute) to "" else "%d:%02d".format((hour + 11) % 12 + 1, minute) to if (hour < 12) "am" else "pm"

internal fun is24(context: Context) = DateFormat.is24HourFormat(context)

/** Large numbers that don't jump about as they change. */
internal fun digits(size: Int, weight: FontWeight = FontWeight.Normal) =
    TextStyle(fontFamily = DmSans, fontWeight = weight, fontSize = size.sp, lineHeight = (size * 1.15f).sp, letterSpacing = (-0.03).em, fontFeatureSettings = "tnum")

internal val EASE = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)

/** [ms] of movement, or none for somebody who turned animations off. */
@Composable
internal fun <T> moving(ms: Int = 340): FiniteAnimationSpec<T> = move(calm(), ms)

internal fun <T> move(still: Boolean, ms: Int): FiniteAnimationSpec<T> = if (still) snap() else tween(ms, easing = EASE)

internal val SOFT: Color @Composable get() = if (look.dark) look.raised else Color(0xFFEBE8E3)

/** A softly rounded button that gives a little when pressed. */
@Composable
internal fun Soft(
    text: String, modifier: Modifier = Modifier, name: String? = null, fill: Color = SOFT, ink: Color = look.text, tall: Dp = 44.dp, side: Dp = 16.dp, enabled: Boolean = true,
    style: TextStyle = Type.strong, onClick: () -> Unit,
) {
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    val scale by androidx.compose.animation.core.animateFloatAsState(if (pressed && !calm()) 0.96f else 1f, spring(stiffness = Spring.StiffnessMediumLow), label = "press")
    Box(
        modifier.graphicsLayer { scaleX = scale; scaleY = scale }.clip(RoundedCornerShape(14.dp)).background(if (enabled) fill else fill.copy(alpha = 0.5f))
            .clickable(touch, ripple(), enabled, role = Role.Button, onClick = onClick).heightIn(min = tall).padding(horizontal = side, vertical = 8.dp)
            .then(if (name != null) Modifier.semantics { contentDescription = name } else Modifier),
        contentAlignment = Alignment.Center,
    ) { Words(text, style, if (name != null) Modifier.clearAndSetSemantics { } else Modifier, if (enabled) ink else ink.copy(alpha = 0.5f), 1) }
}

/** On and off, in black and white: terracotta is for what's running. */
@Composable
internal fun Toggle(on: Boolean, name: String, onChange: (Boolean) -> Unit) {
    val track by animateColorAsState(if (on) look.text else if (look.dark) Color(0xFF4A443C) else Color(0xFFDCD8D2), moving(220), label = "track")
    val x by animateDpAsState(if (on) 21.dp else 3.dp, if (calm()) snap() else spring(0.7f, 500f), label = "thumb")
    Box(
        Modifier.size(56.dp, 48.dp).clip(RoundedCornerShape(14.dp)).toggleable(on, remember { MutableInteractionSource() }, null, role = Role.Switch, onValueChange = onChange).semantics { contentDescription = name },
        contentAlignment = Alignment.CenterEnd,
    ) {
        Box(Modifier.size(46.dp, 28.dp).background(track, CircleShape)) {
            Box(Modifier.offset(x = x, y = 3.dp).size(22.dp).shadow(1.dp, CircleShape).background(if (on && look.dark) look.bg else Color.White, CircleShape))
        }
    }
}

private val ROW = 50.dp

/** A wheel to spin. With a screen reader it's one thing that goes up and down. */
@Composable
internal fun Wheel(count: Int, value: Int, name: String, shown: (Int) -> String, wide: Dp, loops: Boolean = true, onChange: (Int) -> Unit) {
    val rounds = if (loops) 400 else 1
    val first = if (loops) count * (rounds / 2) + value else value
    val state = rememberLazyListState(first)
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val changed by rememberUpdatedState(onChange)
    // Big letters need taller rows, or they'd be cut.
    val row = ROW * LocalDensity.current.fontScale.coerceIn(1f, 1.4f)
    val middle by remember(state) {
        derivedStateOf {
            val info = state.layoutInfo
            val centre = (info.viewportStartOffset + info.viewportEndOffset) / 2
            info.visibleItemsInfo.minByOrNull { kotlin.math.abs(it.offset + it.size / 2 - centre) }?.index ?: first
        }
    }
    LaunchedEffect(state) {
        snapshotFlow { middle }.distinctUntilChanged().drop(1).collect {
            haptic.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
            changed(it % count)
        }
    }
    // Set from elsewhere (typed, or a screen reader).
    LaunchedEffect(value) { if (middle % count != value && !state.isScrollInProgress) state.scrollToItem(if (loops) count * (rounds / 2) + value else value) }
    val stay = remember {
        // The page behind doesn't move with it.
        object : NestedScrollConnection {
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource) = available
            override suspend fun onPostFling(consumed: Velocity, available: Velocity) = available
        }
    }
    LazyColumn(
        Modifier.width(wide).height(row * 3).nestedScroll(stay)
            .clearAndSetSemantics {
                contentDescription = name
                stateDescription = shown(middle % count)
                progressBarRangeInfo = ProgressBarRangeInfo((middle % count).toFloat(), 0f..(count - 1).toFloat(), (count - 2).coerceAtLeast(0))
                setProgress { to -> scope.launch { state.scrollToItem((middle - middle % count) + Math.round(to).coerceIn(0, count - 1)) }; true }
            }
            .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .drawWithContent {
                drawContent()
                drawRect(Brush.verticalGradient(0f to Color.Transparent, 0.36f to Color.Black, 0.64f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
            },
        state, contentPadding = PaddingValues(vertical = row), flingBehavior = rememberSnapFlingBehavior(state),
    ) {
        items(count * rounds) { i ->
            Box(Modifier.width(wide).height(row).clickable(remember { MutableInteractionSource() }, null) { scope.launch { state.animateScrollToItem(i) } }, contentAlignment = Alignment.Center) {
                Words(shown(i % count), digits(30), lines = 1)
            }
        }
    }
}

internal val wheelRow: Dp @Composable get() = ROW * LocalDensity.current.fontScale.coerceIn(1f, 1.4f)
