package org.promptly.sync.clock

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Press
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.look
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.format.TextStyle
import java.time.temporal.WeekFields
import java.util.Locale

@Composable
internal fun Head(text: String, modifier: Modifier = Modifier) = Words(text, Type.head.copy(fontSize = 17.sp), modifier.padding(vertical = 10.dp).semantics { heading() }, lines = 1)

@Composable
internal fun Rule(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(1.dp).background(look.line))

/** Letters so large that a row has no room for its buttons beside them. */
internal val roomy: Boolean @Composable get() = LocalDensity.current.fontScale > 1.25f

/** A thing in a list that slides in when it's new, and closes up when it goes. */
@Composable
internal fun <T> Coming(items: List<T>, id: (T) -> String, row: @Composable (T) -> Unit) {
    // What has just gone stays until it has closed up.
    val held = remember { mutableStateOf(items) }
    var first by remember { mutableStateOf(true) }
    val now = items.map(id).toSet()
    val all = held.value.filter { id(it) !in now }.let { leaving ->
        if (leaving.isEmpty()) items else {
            val out = items.toMutableList()
            for (l in leaving) out.add(held.value.indexOf(l).coerceIn(0, out.size), l)
            out
        }
    }
    LaunchedEffect(items) {
        if (!first && held.value.any { id(it) !in now }) kotlinx.coroutines.delay(360)
        held.value = items
        first = false
    }
    for (item in all) key(id(item)) {
        val state = remember { androidx.compose.animation.core.MutableTransitionState(first) }
        state.targetState = id(item) in now
        AnimatedVisibility(state, enter = expandVertically(moving()) + fadeIn(moving()), exit = shrinkVertically(moving(280)) + fadeOut(moving(180))) { row(item) }
    }
}

// ------------------------------------------------------------ timers

@Composable
internal fun Timers(now: Now, timers: List<ClockTimer>, colours: Map<String, Color>, share: (@Composable (ClockTimer) -> Unit)? = null) {
    val context = LocalContext.current
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    Coming(timers, { it.id }) { t ->
        val left = t.left(now.second)
        val over = t.over(now.second)
        val name = t.label.ifEmpty { ClockWords.short(t.totalMs) }
        val whose = when {
            over && !t.ringing -> "Done"
            !t.mine -> "From ${t.owner}"
            t.device == Clock.WEB -> "From a browser"
            t.device.isNotEmpty() -> "On ${t.deviceName.ifEmpty { "another device" }}"
            t.group.isNotEmpty() -> "With ${t.groupName}"
            else -> null
        }
        Column {
            Rule()
            val dot = colours[t.id] ?: look.muted
            val words: @Composable (Modifier) -> Unit = { m ->
                Column(m) {
                    Words(name, Type.body, color = look.muted, lines = 2)
                    if (whose != null) Words(whose, Type.small, color = look.muted, lines = 1)
                }
            }
            val number: @Composable (Modifier) -> Unit = { m ->
                Words(
                    Ringer.shown(left), digits(28), m.alpha(if (t.paused) 0.45f else 1f).semantics { contentDescription = "$name, ${ClockWords.length(left / 1000 * 1000)} left" + if (t.paused) ", paused" else "" }, lines = 1,
                )
            }
            val buttons: @Composable () -> Unit = {
                if (t.mine) {
                    Soft("+1", name = "One more minute, $name") { Clock.add(context, t.id, 60_000) }
                    if (t.paused) Press(Icons.Play, "Go on, $name", size = 19.dp) { Clock.resume(context, t.id) }
                    else Press(Marks.Pause, "Pause $name", size = 19.dp, enabled = !over) { Clock.pause(context, t.id) }
                    Press(Icons.Close, "Stop $name", size = 21.dp) { Clock.cancelTimer(context, t.id) }
                } else Press(Icons.Close, "Hide $name", size = 21.dp) { Clock.hide(context, t.id) }
            }
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(enabled = t.mine, onClickLabel = if (open == t.id) "Close" else "Name and sharing") { open = if (open == t.id) null else t.id }
                    .heightIn(min = 68.dp).padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(10.dp).background(dot, CircleShape))
                Spacer(Modifier.width(14.dp))
                if (roomy) Column(Modifier.weight(1f)) {
                    number(Modifier)
                    words(Modifier)
                    Row(verticalAlignment = Alignment.CenterVertically) { buttons() }
                } else {
                    number(Modifier.widthIn(min = 96.dp))
                    Spacer(Modifier.width(8.dp))
                    words(Modifier.weight(1f))
                    buttons()
                }
            }
            AnimatedVisibility(open == t.id && t.mine, enter = expandVertically(moving()) + fadeIn(moving()), exit = shrinkVertically(moving(280)) + fadeOut(moving(180))) {
                Column(Modifier.padding(bottom = 14.dp), Arrangement.spacedBy(10.dp)) {
                    NameBox(t.label, "Name") { Clock.rename(context, t.id, it) }
                    share?.invoke(t)
                }
            }
        }
    }
}

/** The ones you'd most likely want: your last few, then the usual kitchen ones. */
@Composable
internal fun Quick(recent: List<QuickTimer>, onStart: (QuickTimer) -> Unit, wrap: Boolean, side: androidx.compose.ui.unit.Dp) {
    val all = (recent + USUAL).distinctBy { it.name.lowercase() to it.ms }.distinctBy { it.name.lowercase().ifEmpty { it.ms.toString() } }.take(6)
    val chips: @Composable () -> Unit = {
        for (q in all) {
            val text = listOf(q.name, ClockWords.short(q.ms)).filter { it.isNotEmpty() }.joinToString(" ")
            Soft(text, name = "Start a timer: $text") { onStart(q) }
        }
    }
    if (wrap) FlowRow2(chips) else Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = side), Arrangement.spacedBy(8.dp)) { chips() }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FlowRow2(content: @Composable () -> Unit) = FlowRow(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Arrangement.spacedBy(8.dp)) { content() }

private val USUAL = listOf(QuickTimer("Eggs", 7 * 60_000L), QuickTimer("Tea", 4 * 60_000L), QuickTimer("Rice", 12 * 60_000L), QuickTimer("Focus", 25 * 60_000L), QuickTimer("Nap", 20 * 60_000L))

// ------------------------------------------------------------ alarms

/** What an alarm row says under its time. */
internal fun alarmWords(a: ClockAlarm, now: Long): String {
    val next = a.next(now)
    val skips = a.skip != null && a.on && a.skip >= LocalDate.now()
    val rings = when {
        !a.on || next == null -> null
        a.snoozedTo != null && a.snoozedTo > now -> "snoozed, rings ${ClockWords.ahead(next, now)}"
        a.days.size == 1 && next - now > 86_400_000L -> null
        else -> ClockWords.ahead(next, now)
    }
    val days = if (a.days.isEmpty() && a.on) null else ClockWords.days(a.days)
    val first = listOfNotNull(a.label.ifEmpty { null }, days, if (skips) "not ${dayName(a.skip!!)}" else rings).joinToString(", ")
    return first.replaceFirstChar { it.uppercase() }
}

/** "tomorrow", "today", "on Friday". */
internal fun dayName(day: LocalDate, today: LocalDate = LocalDate.now()): String = when (day) {
    today -> "today"
    today.plusDays(1) -> "tomorrow"
    else -> "on " + day.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.getDefault())
}

@Composable
internal fun Alarms(now: Now, alarms: List<ClockAlarm>, open: String?, onOpen: (String?) -> Unit, more: (@Composable (ClockAlarm, (ClockAlarm) -> Unit) -> Unit)? = null) {
    val context = LocalContext.current
    // In order of time, but the one you're changing doesn't run off while you turn it.
    val order = remember { arrayOf(emptyList<String>()) }
    if (open == null || alarms.any { it.id !in order[0] }) order[0] = alarms.map { it.id }
    Coming(alarms.sortedBy { order[0].indexOf(it.id) }, { it.id }) { a ->
        val seen = remember { BringIntoViewRequester() }
        LaunchedEffect(open == a.id) {
            if (open != a.id) return@LaunchedEffect
            // While it unfolds, and once more when it has: all of it above the box below.
            repeat(3) {
                kotlinx.coroutines.delay(140)
                seen.bringIntoView()
            }
        }
        Column(Modifier.bringIntoViewRequester(seen).padding(bottom = if (open == a.id) 4.dp else 0.dp)) {
            Rule()
            val pale by androidx.compose.animation.core.animateFloatAsState(if (a.on) 1f else 0.5f, moving(220), label = "on")
            val (time, half) = hourParts(is24(context), a.hour, a.minute)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(
                    Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).clickable(onClickLabel = if (open == a.id) "Close" else "Change", role = Role.Button) { onOpen(if (open == a.id) null else a.id) }
                        .heightIn(min = 76.dp).padding(vertical = 8.dp).alpha(pale),
                    Arrangement.Center,
                ) {
                    Row {
                        Words(time, digits(30), Modifier.alignByBaseline(), lines = 1)
                        if (half.isNotEmpty()) Words(half, Type.body, Modifier.padding(start = 5.dp).alignByBaseline(), look.muted, 1)
                    }
                    Words(alarmWords(a, now.minute), Type.body, color = look.muted, lines = 2)
                    if (!a.ringsHere) Words("Rings on ${a.deviceName.ifEmpty { "another device" }}", Type.small, color = look.muted, lines = 1)
                }
                Toggle(a.on, a.label.ifEmpty { "$time $half".trim() }) { Clock.turn(context, a.id, it) }
            }
            AnimatedVisibility(open == a.id, enter = expandVertically(moving()) + fadeIn(moving()), exit = shrinkVertically(moving(280)) + fadeOut(moving(180))) {
                Editor(a, now, onDone = { onOpen(null) }, more)
            }
        }
    }
}

/** Changing an alarm, right under it. What you spin is set at once: there's nothing to lose by leaving. */
@Composable
private fun Editor(a: ClockAlarm, now: Now, onDone: () -> Unit, more: (@Composable (ClockAlarm, (ClockAlarm) -> Unit) -> Unit)?) {
    val context = LocalContext.current
    val as24 = is24(context)
    val focus = LocalFocusManager.current
    var hour by remember(a.id) { mutableIntStateOf(a.hour) }
    var minute by remember(a.id) { mutableIntStateOf(a.minute) }
    var settled by remember(a.id) { mutableStateOf(false) }
    val change: (ClockAlarm) -> Unit = { Clock.save(context, it) }
    LaunchedEffect(hour, minute) {
        if (!settled) {
            settled = true
            return@LaunchedEffect
        }
        // A wheel still turning isn't an answer yet.
        kotlinx.coroutines.delay(450)
        Clock.alarm(context, a.id) { it.copy(hour = hour, minute = minute, on = true, skip = null, snoozedTo = null) }
    }
    Column(Modifier.fillMaxWidth().padding(bottom = 16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        Box(Modifier.widthIn(max = 420.dp).fillMaxWidth(), Alignment.Center) {
            Box(Modifier.fillMaxWidth().height(wheelRow).background(SOFT, RoundedCornerShape(14.dp)))
            Row {
                if (as24) Wheel(24, hour, "Hour", { "%02d".format(it) }, 84.dp) { hour = it }
                else Wheel(12, hour % 12, "Hour", { if (it == 0) "12" else it.toString() }, 84.dp) { hour = it + if (hour >= 12) 12 else 0 }
                Wheel(60, minute, "Minute", { "%02d".format(it) }, 84.dp) { minute = it }
                if (!as24) Wheel(2, if (hour < 12) 0 else 1, "Morning or afternoon", { if (it == 0) "am" else "pm" }, 84.dp, loops = false) { hour = hour % 12 + it * 12 }
            }
        }
        Row(Modifier.widthIn(max = 420.dp).fillMaxWidth(), Arrangement.SpaceBetween) {
            for (d in week()) Day(d, d in a.days) { on -> change(a.copy(days = if (on) a.days + d else a.days - d, on = true, skip = null)) }
        }
        val next = a.nextDay(now.minute)
        if (a.on && a.days.isNotEmpty() && next != null) {
            val skipping = a.skip != null && a.skip >= LocalDate.now()
            Soft(if (skipping) "Ring ${dayName(a.skip!!)} after all" else "Skip it ${dayName(next)}", Modifier.fillMaxWidth()) { Clock.skipNext(context, a.id, !skipping) }
        }
        var sounds by remember { mutableStateOf(false) }
        Column(Modifier.fillMaxWidth()) {
            Choice("Sound", Sounds.of(a.sound).title) { sounds = true }
            more?.invoke(a, change)
        }
        if (sounds) SoundSheet(a.sound, { k -> Clock.alarm(context, a.id) { it.copy(sound = k) } }) { sounds = false }
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            NameBox(a.label, "Name", Modifier.weight(1f)) { Clock.alarm(context, a.id) { x -> x.copy(label = it) } }
            Press(Icons.Trash, "Delete alarm", tint = look.muted) { Clock.delete(context, a.id) }
            Soft("Done", fill = look.accent, ink = look.onAccent, tall = 48.dp, side = 20.dp) {
                focus.clearFocus() // keeps the name being typed
                Clock.alarm(context, a.id) { if (it.hour == hour && it.minute == minute) it else it.copy(hour = hour, minute = minute, on = true, skip = null, snoozedTo = null) }
                onDone()
            }
        }
    }
}

/** The week from the day it starts on where you live. */
internal fun week(): List<DayOfWeek> {
    val first = WeekFields.of(Locale.getDefault()).firstDayOfWeek
    return (0L..6L).map(first::plus)
}

@Composable
private fun Day(d: DayOfWeek, on: Boolean, onChange: (Boolean) -> Unit) {
    val fill by animateColorAsState(if (on) look.text else Color.Transparent, moving(200), label = "day")
    val ink by animateColorAsState(if (on) look.bg else look.muted, moving(200), label = "day")
    Box(
        Modifier.size(46.dp, 48.dp).toggleable(on, remember { androidx.compose.foundation.interaction.MutableInteractionSource() }, null, role = Role.Checkbox, onValueChange = onChange)
            .semantics { contentDescription = d.getDisplayName(TextStyle.FULL, Locale.getDefault()) },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(42.dp).background(fill, CircleShape), Alignment.Center) { Words(d.getDisplayName(TextStyle.NARROW, Locale.getDefault()), Type.strong, color = ink, lines = 1) }
    }
}

/** A name, saved when you leave the box. */
@Composable
internal fun NameBox(value: String, hint: String, modifier: Modifier = Modifier, onSave: (String) -> Unit) {
    var text by rememberSaveable(value) { mutableStateOf(value) }
    var focused by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    val line by animateColorAsState(if (focused) look.muted else look.line, moving(160), label = "line")
    BasicTextField(
        text, { text = it.take(60) },
        modifier.fillMaxWidth().onFocusChanged {
            if (focused && !it.isFocused && text.trim() != value) onSave(text)
            focused = it.isFocused
        }.semantics { contentDescription = hint },
        textStyle = Type.body.copy(fontSize = 16.sp, color = look.text), singleLine = true, cursorBrush = SolidColor(look.text),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
        decorationBox = { field ->
            Box(Modifier.heightIn(min = 48.dp).border(1.dp, line, RoundedCornerShape(14.dp)).padding(horizontal = 14.dp, vertical = 12.dp), Alignment.CenterStart) {
                if (text.isEmpty()) Words(hint, Type.body.copy(fontSize = 16.sp), color = look.muted, lines = 1)
                field()
            }
        },
    )
}

/** A line in the editor that opens something: "Sound, Dawn". */
@Composable
internal fun Choice(name: String, value: String, onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = onClick).heightIn(min = 48.dp).padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Words(name, Type.body, lines = 1)
    Spacer(Modifier.width(16.dp))
    Words(value, Type.body.copy(textAlign = androidx.compose.ui.text.style.TextAlign.End), Modifier.weight(1f), look.muted, 1)
    Icon(Icons.ChevronRight, null, Modifier.padding(start = 6.dp).size(18.dp), tint = look.muted)
}
