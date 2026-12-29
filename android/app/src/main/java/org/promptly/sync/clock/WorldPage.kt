package org.promptly.sync.clock

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animate
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Press
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.look
import org.promptly.sync.talk.calm
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.abs
import kotlin.math.roundToInt

private const val DAY = 86_400_000f
private const val STEP = 15 * 60_000L

/** Everyone's day beside each other: drag any strip and they all move, or ask for an hour that suits everyone. */
@Composable
internal fun WorldPage(now: Now, cities: List<City>, onBack: () -> Unit, adding: Boolean = false) {
    val context = LocalContext.current
    val as24 = is24(context)
    val here = ZoneId.systemDefault()
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    val still = calm()
    var add by rememberSaveable { mutableStateOf(adding || cities.isEmpty()) }
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    // The strips' width, for how far a finger's movement goes.
    val wide = remember { floatArrayOf(1f) }
    // How far from now the strips have been dragged (ms).
    var moved by remember { mutableFloatStateOf(0f) }
    val shift = (moved / STEP).roundToInt() * STEP
    // Ahead, only on the quarter: nobody plans a call for 8:04.
    val at = if (shift == 0L) now.minute else Math.round((now.minute + moved.toDouble()) / STEP) * STEP
    val shown = cities.mapNotNull { c -> runCatching { c to ZoneId.of(c.zone) }.getOrNull() }
    val go: (Long) -> Unit = { to -> scope.launch { if (still) moved = to.toFloat() else animate(moved, to.toFloat(), animationSpec = moving700) { v, _ -> moved = v } } }
    LaunchedEffect(shift) { if (shift != 0L) haptic.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick) }

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().height(56.dp).padding(start = 6.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Press(Icons.ArrowLeft, "Back", onClick = onBack)
            Head("World clock", Modifier.weight(1f).padding(start = 6.dp))
            Press(if (add) Icons.Close else Icons.Plus, if (add) "Close the search" else "Add a city") { add = !add }
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(Modifier.widthIn(max = 640.dp).fillMaxWidth()) {
                AnimatedVisibility(add, enter = expandVertically(moving()) + fadeIn(moving()), exit = shrinkVertically(moving(240)) + fadeOut(moving(160))) {
                    Finder { p ->
                        Clock.cities(context) { it + City(p.zone, p.name) }
                        add = false
                    }
                }
                if (shown.isNotEmpty()) {
                    val best = remember(now.minute, cities) { Cities.suits(listOf(here) + shown.map { it.second }, now.minute) }
                    Row(Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Words(if (shift == 0L) "Drag to look ahead" else ahead(shift), Type.body, color = look.muted, lines = 2)
                        }
                        if (shift != 0L) Soft("Now") { go(0) }
                        else if (best != null) Soft(if (best.everyone) "Find an hour for everyone" else "Find the best hour") { go(best.at - now.minute) }
                    }
                    AnimatedVisibility(best != null && abs(best.at - at) < STEP / 2 && shift != 0L, enter = expandVertically(moving()) + fadeIn(moving()), exit = shrinkVertically(moving(200)) + fadeOut(moving(120))) {
                        Words(
                            "${clockTime(as24, at, here).replaceFirstChar { it.uppercase() }} here " + if (best?.everyone == true) "suits everyone." else "is the closest there is: nobody has it too bad.",
                            Type.strong, Modifier.padding(bottom = 12.dp),
                        )
                    }
                    val drag = rememberDraggableState { px -> moved = (moved - px / wide[0] * DAY).coerceIn(-3 * DAY, 3 * DAY) }
                    val pull = Modifier.onSizeChanged { wide[0] = it.width.toFloat().coerceAtLeast(1f) }.draggable(drag, Orientation.Horizontal, onDragStopped = { moved = shift.toFloat() })
                    val set: (Float) -> Boolean = { moved = it * 3_600_000f; true }
                    Zone("Here", null, here, at, here, shift, as24, pull, set)
                    Coming(shown, { it.first.zone + it.first.name }) { (c, zone) ->
                        val id = c.zone + c.name
                        Column {
                            Rule()
                            Zone(c.who.ifEmpty { c.name }, c.name.takeIf { c.who.isNotEmpty() }, zone, at, here, shift, as24, pull, set) { open = if (open == id) null else id }
                            AnimatedVisibility(open == id, enter = expandVertically(moving()) + fadeIn(moving()), exit = shrinkVertically(moving(240)) + fadeOut(moving(160))) {
                                Row(Modifier.padding(bottom = 16.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                                    NameBox(c.who, "Whose time is it?", Modifier.weight(1f)) { who -> Clock.cities(context) { l -> l.map { if (it == c) it.copy(who = who.trim()) else it } } }
                                    Press(Icons.Trash, "Remove ${c.name}", tint = look.muted) { Clock.cities(context) { it - c } }
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(40.dp))
            }
        }
    }
}

private val moving700 = androidx.compose.animation.core.tween<Float>(700, easing = EASE)

private fun ahead(shift: Long): String {
    val m = abs(shift) / 60_000
    val how = listOfNotNull((m / 60).takeIf { it > 0 }?.let { "$it h" }, (m % 60).takeIf { it > 0 }?.let { "$it min" }).joinToString(" ")
    return if (shift > 0) "In $how" else "$how ago"
}

@Composable
private fun Zone(name: String, place: String?, zone: ZoneId, at: Long, here: ZoneId, shift: Long, as24: Boolean, pull: Modifier, set: (Float) -> Boolean, onClick: (() -> Unit)? = null) {
    val hour = Cities.hour(zone, at)
    val day = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
    val ours = Instant.ofEpochMilli(at).atZone(here).toLocalDate()
    val which = if (day == ours) null else if (day == ours.plusDays(1)) "the next day" else if (day == ours.minusDays(1)) "the day before" else dayName(day, LocalDate.now())
    val (time, half) = clockParts(as24, at, zone)
    val under = listOfNotNull(place, Cities.mood(hour), which).joinToString(", ")
    val l = look
    Column(Modifier.fillMaxWidth().padding(vertical = 14.dp)) {
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).let { if (onClick != null) it.clickable(onClickLabel = "Name or remove", role = Role.Button, onClick = onClick) else it }.heightIn(min = 52.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Words(name, Type.head.copy(fontSize = 17.sp), lines = 1)
                Words(under, Type.body, color = l.muted, lines = 2)
            }
            Row {
                Words(time, digits(32), Modifier.alignByBaseline(), lines = 1)
                if (half.isNotEmpty()) Words(half, Type.body, Modifier.padding(start = 5.dp).alignByBaseline(), l.muted, 1)
            }
        }
        val night = if (l.dark) Color(0xFF131110) else Color(0xFF4B4540)
        val light = if (l.dark) Color(0xFF8C7F70) else Color(0xFFF1E4D3)
        Canvas(
            Modifier.padding(top = 8.dp).fillMaxWidth().height(40.dp).then(pull).semantics {
                contentDescription = "Move the time, $name"
                stateDescription = "$time $half, $under"
                progressBarRangeInfo = ProgressBarRangeInfo(shift / 3_600_000f, -24f..24f, 95)
                setProgress { set((it * 4).roundToInt() / 4f) }
            },
        ) {
            val stops = (0..48).map { i -> i / 48f to lerp(night, light, Cities.light(hour - 12 + i / 2f)) }.toTypedArray()
            drawRoundRect(Brush.horizontalGradient(*stops), cornerRadius = CornerRadius(12.dp.toPx()))
            val w = 3.dp.toPx()
            val halo = 1.5.dp.toPx()
            drawRoundRect(l.bg, Offset(size.width / 2 - w / 2 - halo, 5.dp.toPx() - halo), Size(w + 2 * halo, size.height - 10.dp.toPx() + 2 * halo), CornerRadius(w))
            drawRoundRect(l.accent, Offset(size.width / 2 - w / 2, 5.dp.toPx()), Size(w, size.height - 10.dp.toPx()), CornerRadius(w))
        }
    }
}

@Composable
private fun Finder(onPick: (Cities.Place) -> Unit) {
    var q by rememberSaveable { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    val as24 = is24(LocalContext.current)
    Column(Modifier.padding(bottom = 16.dp)) {
        BasicTextField(
            q, { q = it.take(60) }, Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = "Find a city or country" },
            textStyle = Type.body.copy(fontSize = 16.sp, color = look.text), singleLine = true, cursorBrush = SolidColor(look.text), keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
            decorationBox = { field ->
                Box(Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(14.dp)), Alignment.CenterStart) {
                    Canvas(Modifier.matchParentSize()) { drawRoundRect(BOX, cornerRadius = CornerRadius(14.dp.toPx())) }
                    Box(Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
                        if (q.isEmpty()) Words("City or country", Type.body.copy(fontSize = 16.sp), color = look.muted, lines = 1)
                        field()
                    }
                }
            },
        )
        val found = remember(q) { Cities.find(q) }
        val t = System.currentTimeMillis()
        for (p in found.take(8)) Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button) { onPick(p) }.heightIn(min = 52.dp).padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Words(p.name, Type.body, lines = 1)
                Words(p.country, Type.small, color = look.muted, lines = 1)
            }
            Words(clockTime(as24, t, ZoneId.of(p.zone)), Type.body, color = look.muted, lines = 1)
        }
        if (q.isNotBlank() && found.isEmpty()) Words("No city called that. Try a bigger one nearby, or the country.", Type.body, Modifier.padding(14.dp), look.muted)
    }
}

private val BOX = Color(0x14808080)
