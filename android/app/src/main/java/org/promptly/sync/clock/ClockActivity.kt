package org.promptly.sync.clock

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.AlarmClock
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.promptly.sync.assistant.AssistantActivity
import org.promptly.sync.browser.ui.BrowserTheme
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Press
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.look
import org.promptly.sync.talk.calm
import org.promptly.sync.widgets.ClockWidgets
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID

/** Which of the pages a link, a notification or another app wants. */
internal enum class Room { CLOCK, WATCH, WORLD }

/** The Clock: one living face on one page, with your timers and alarms under it, and one box to
 *  type either into. What it shows and changes is [Clock]'s; what rings is [Ringer]'s. */
class ClockActivity : ComponentActivity() {
    private var asked by mutableStateOf<Intent?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        Ringer.init(this)
        if (savedInstanceState == null) asked = intent
        setContent { BrowserTheme(isSystemInDarkTheme()) { ClockScreen(asked) { asked = null } } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        asked = intent
    }

    companion object {
        /** Opens at the alarm with this id. */
        const val EXTRA_ALARM = "alarm"
        const val EXTRA_ROOM = "room"
        /** "clock", "timers" or "alarms": the widgets open at the part they show. */
        const val EXTRA_TAB = "tab"
    }
}

@Composable
private fun ClockScreen(asked: Intent?, taken: () -> Unit) {
    val context = LocalContext.current
    remember { Clock.load(context) }
    val s by Clock.state.collectAsStateWithLifecycle()
    val now = rememberNow()
    var room by rememberSaveable { mutableStateOf(Room.CLOCK) }
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    var part by remember { mutableStateOf<Pair<String, Long>?>(null) }

    LaunchedEffect(asked) {
        val i = asked ?: return@LaunchedEffect
        val at = i.getStringExtra(ClockActivity.EXTRA_TAB) ?: when (i.action) {
            AlarmClock.ACTION_SHOW_ALARMS -> "alarms"
            AlarmClock.ACTION_SHOW_TIMERS -> "timers"
            else -> null
        }
        if (at != null) {
            room = Room.CLOCK
            open = null
            part = at to System.nanoTime()
        }
        i.getStringExtra(ClockActivity.EXTRA_ROOM)?.let { r -> Room.entries.firstOrNull { it.name.equals(r, true) } }?.let { room = it }
        i.getStringExtra(ClockActivity.EXTRA_ALARM)?.let { room = Room.CLOCK; open = it }
        taken()
    }
    BackHandler(room != Room.CLOCK || open != null) { if (room != Room.CLOCK) room = Room.CLOCK else open = null }

    // Back in front of you after a while: whatever ran out meanwhile, and what other devices did.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        Clock.change(context)
        Clock.look?.invoke(context)
    }

    val still = calm()
    Box(Modifier.fillMaxSize().background(look.bg).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
        AnimatedContent(
            room == Room.WORLD,
            transitionSpec = {
                val way = if (targetState) 1 else -1
                (slideInHorizontally(move(still, 380)) { way * it / 5 } + fadeIn(move(still, 300))) togetherWith (slideOutHorizontally(move(still, 380)) { -way * it / 5 } + fadeOut(move(still, 200)))
            },
            label = "room",
        ) { world -> if (world) WorldPage(now, s.cities, onBack = { room = Room.CLOCK }) else Main(s, now, room, { room = it }, part, open) { open = it } }
    }
}

/** The way a page's two halves sit: under each other, or (on its side, on a tablet) beside. */
@Composable
private fun Main(s: ClockState, now: Now, room: Room, onRoom: (Room) -> Unit, part: Pair<String, Long>?, open: String?, onOpen: (String?) -> Unit) {
    val context = LocalContext.current
    val timers = s.timers.filterNot { it.hidden }
    val tones = tones()
    val colours = remember(timers.map { it.id }, tones) { spread(timers.map { it.id }, tones) }
    val asking = rememberAsking()
    var failed by remember { mutableIntStateOf(0) }

    val start: (Long, String) -> Unit = { ms, name ->
        lastWound = null
        Clock.startTimer(context, ms, name)
        asking.first()
    }
    val add: () -> Unit = {
        val a = ClockAlarm(UUID.randomUUID().toString(), "", 7, 0)
        Clock.save(context, a)
        onRoom(Room.CLOCK)
        onOpen(a.id)
        asking.first()
    }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val beside = maxWidth >= 600.dp && maxWidth > maxHeight || maxWidth >= 840.dp
        val low = maxHeight < 480.dp
        val scroll = rememberScrollState()
        val tops = remember { IntArray(3) } // on the screen: the page's, the timers', the alarms'
        val top = { i: Int -> Modifier.onGloballyPositioned { tops[i] = it.positionInRoot().y.toInt() } }
        LaunchedEffect(part) {
            val i = when (part?.first ?: return@LaunchedEffect) { "timers" -> 1; "alarms" -> 2; else -> 0 }
            withFrameNanos { }
            withFrameNanos { }
            if (i == 0) scroll.animateScrollTo(0) else scroll.animateScrollBy((tops[i] - tops[0]).toFloat())
        }
        val watch = room == Room.WATCH
        val still = calm()
        val wide = maxWidth

        val face: @Composable (Dp) -> Unit = { size ->
            AnimatedContent(watch, transitionSpec = { (fadeIn(move(still, 300)) + scaleIn(move(still, 340), 0.94f)) togetherWith (fadeOut(move(still, 160)) + scaleOut(move(still, 260), 0.96f)) }, label = "watch") { w ->
                if (w) Watch(s.watch, now, size, beside) else Living(s, timers, colours, now, size, onWorld = { onRoom(Room.WORLD) }) { m ->
                    lastWound = null
                    lastWound = Clock.startTimer(context, m * 60_000L).id
                    asking.first()
                }
            }
        }
        val lists: @Composable () -> Unit = {
            asking.Line()
            Head("Timers", top(1))
            Timers(now, timers, colours)
            if (timers.isNotEmpty()) Spacer(Modifier.height(4.dp))
        }
        val alarms: @Composable () -> Unit = {
            Head("Alarms", top(2).padding(top = 14.dp))
            if (s.alarms.isEmpty()) Words("None yet. Type a time below, or press the plus.", Type.body, Modifier.padding(bottom = 12.dp), look.muted)
            Alarms(now, s.alarms, open, onOpen)
        }
        val header: @Composable () -> Unit = {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(start = 20.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Head(if (watch) "Stopwatch" else "Clock", Modifier.weight(1f))
                Press(if (watch) Marks.Clock else Marks.Stopwatch, if (watch) "Back to the clock" else "Stopwatch") { onRoom(if (watch) Room.CLOCK else Room.WATCH) }
                Press(Icons.Plus, "New alarm", onClick = add)
            }
        }
        val room4bar = 104.dp

        if (beside) Column(Modifier.fillMaxSize()) {
            if (!low) header()
            Row(Modifier.weight(1f).fillMaxWidth(), Arrangement.Center) {
                BoxWithConstraints(Modifier.weight(1f).fillMaxHeight().padding(start = 20.dp, end = 12.dp), Alignment.Center) {
                    val half = this
                    Column(Modifier.verticalScroll(rememberScrollState())) { face(min(half.maxWidth, min(430.dp, (half.maxHeight - 120.dp).coerceAtLeast(200.dp)))) }
                }
                Column(Modifier.weight(1f).widthIn(max = 560.dp).fillMaxHeight()) {
                    if (low) header()
                    Column(Modifier.weight(1f).then(top(0)).under(scroll).verticalScroll(scroll).padding(horizontal = 20.dp)) {
                        lists()
                        Quick(s.recent, { start(it.ms, it.name) }, wrap = true, side = 0.dp)
                        alarms()
                        Spacer(Modifier.height(room4bar))
                    }
                }
            }
        } else Column(Modifier.fillMaxSize()) {
            header()
            Column(Modifier.weight(1f).then(top(0)).under(scroll).verticalScroll(scroll)) {
                Box(Modifier.fillMaxWidth().padding(horizontal = 20.dp), Alignment.TopCenter) { face(min(wide - 40.dp, 360.dp)) }
                Column(Modifier.padding(horizontal = 20.dp)) { lists() }
                Quick(s.recent, { start(it.ms, it.name) }, wrap = false, side = 20.dp)
                Column(Modifier.padding(horizontal = 20.dp)) { alarms() }
                Spacer(Modifier.height(room4bar))
                Spacer(Modifier.windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime).only(WindowInsetsSides.Bottom)))
            }
        }

        val end = if (beside) Alignment.BottomEnd else Alignment.BottomCenter
        // Out of the way while you're changing an alarm: it would cover what you're looking at.
        AnimatedVisibility(
            open == null, Modifier.align(end).let { if (beside) it.fillMaxWidth(0.5f) else it.fillMaxWidth() }, enter = slideInVertically(moving(300)) { it / 2 } + fadeIn(moving(240)), exit = slideOutVertically(moving(240)) { it / 2 } + fadeOut(moving(160)),
        ) { Box {
            // What scrolls under the box fades away instead of showing around it.
            Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Brush.verticalGradient(0f to look.bg.copy(alpha = 0f), 0.45f to look.bg)).windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime).only(WindowInsetsSides.Bottom)).height(92.dp))
            Ask(now, failed) { typed ->
                when (typed) {
                    is Typed.Timer -> start(typed.ms, typed.name)
                    is Typed.Alarm -> {
                        val a = toAlarm(typed)
                        // The same one again turns that one on, not a second beside it.
                        val same = s.alarms.firstOrNull { it.hour == a.hour && it.minute == a.minute && it.days == a.days && it.label.equals(a.label, true) }
                        Clock.save(context, a.copy(id = same?.id ?: a.id))
                        asking.first()
                    }
                    null -> failed++
                }
            }
        } }
    }
}

/** What scrolls away under the header fades instead of being cut off. */
private fun Modifier.under(scroll: ScrollState): Modifier = graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
    drawContent()
    val edge = 16.dp.toPx()
    val gone = (scroll.value / edge).coerceIn(0f, 1f)
    if (gone > 0f) drawRect(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 1 - gone), Color.Black), 0f, edge), size = size.copy(height = edge), blendMode = BlendMode.DstIn)
}

/** One colour each, kept while it runs even as others come and go. */
private val kept = HashMap<String, Int>()
private fun spread(ids: List<String>, tones: List<Color>): Map<String, Color> {
    kept.keys.retainAll(ids.toSet())
    for (id in ids) kept.getOrPut(id) { (tones.indices).minByOrNull { i -> kept.values.count { it == i } } ?: 0 }
    return ids.associateWith { tones[kept.getValue(it) % tones.size] }
}

internal fun toAlarm(t: Typed.Alarm, now: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault()): ClockAlarm {
    val a = ClockAlarm(UUID.randomUUID().toString(), t.name, t.hour, t.minute, t.days)
    val today = java.time.Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    return if (t.tomorrow && a.nextDay(now, zone) == today) a.copy(skip = today) else a
}

/** The face, the time in words, and where your people are. */
@Composable
private fun Living(s: ClockState, timers: List<ClockTimer>, colours: Map<String, Color>, now: Now, size: Dp, onWorld: () -> Unit, onSet: (Int) -> Unit) {
    val context = LocalContext.current
    val as24 = is24(context)
    var wind by remember { mutableStateOf<Winding?>(null) }
    val next = remember(s, now.minute) { s.nextAlarm(now.minute) }
    val nextWords = next?.let { (_, at) -> "Next alarm ${clockTime(as24, at)}, ${ClockWords.ahead(at, now.minute)}" } ?: "No alarms on"
    Column(Modifier.widthIn(max = 460.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Face(now, timers, colours, next?.second, "Clock, ${clockTime(as24, now.minute)}. $nextWords. Drag round the edge to set a timer.", { wind = it }, onSet, Modifier.size(size))
        val w = wind
        val big = if (w == null) clockTime(as24, now.minute) else if (w.minutes == 0) "Nothing" else ClockWords.length(w.minutes * 60_000L)
        val small = if (w == null) nextWords else if (w.minutes == 0) "Let go to leave it" else "Rings at ${clockTime(as24, now.second + w.minutes * 60_000L)}"
        Column(Modifier.fillMaxWidth().padding(top = 2.dp).clearAndSetSemantics { }, horizontalAlignment = Alignment.CenterHorizontally) {
            Words(big, Type.title.copy(fontSize = 22.sp, lineHeight = 28.sp, fontFeatureSettings = "tnum"), lines = 1)
            Words(small, Type.body.copy(textAlign = TextAlign.Center), Modifier.padding(top = 1.dp), look.muted, 2)
        }
        Row(
            Modifier.padding(top = 4.dp, bottom = 10.dp).clip(RoundedCornerShape(14.dp)).clickable(onClickLabel = "Open the world clock", role = Role.Button, onClick = onWorld).heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 6.dp),
            Arrangement.spacedBy(26.dp), Alignment.CenterVertically,
        ) {
            if (s.cities.isEmpty()) Words("Add a city", Type.body, color = look.muted, lines = 1)
            for (c in s.cities.take(if (roomy) 2 else 3)) Column(Modifier.weight(1f, fill = false), horizontalAlignment = Alignment.CenterHorizontally) {
                val zone = remember(c.zone) { runCatching { ZoneId.of(c.zone) }.getOrNull() } ?: return@Column
                Words(clockTime(as24, now.minute, zone), Type.head, lines = 1)
                Words(c.who.ifEmpty { c.name }, Type.body, color = look.muted, lines = 1)
            }
        }
    }
}

/** The stopwatch: large numbers, and laps that slide in under them. */
@Composable
private fun Watch(w: Stopwatch, now: Now, size: Dp, beside: Boolean) {
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().widthIn(max = 460.dp).padding(top = if (beside) 0.dp else 40.dp, bottom = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        val shown = ClockWords.tenths(w.shown(if (w.running) now.frame else now.second))
        val large = (size.value / (if (shown.length > 7) 5.6f else 4.3f)).coerceIn(44f, 88f)
        Words(shown, digits(1).copy(fontSize = (large / androidx.compose.ui.platform.LocalDensity.current.fontScale).sp, lineHeight = (large * 1.15f / androidx.compose.ui.platform.LocalDensity.current.fontScale).sp), lines = 1)
        Row(Modifier.padding(vertical = 22.dp), Arrangement.spacedBy(12.dp)) {
            Soft(if (w.running || w.ranMs == 0L) "Lap" else "Reset", Modifier.widthIn(min = 120.dp), tall = 56.dp, enabled = w.running || w.ranMs > 0) { Clock.lapOrReset(context) }
            Soft(if (w.running) "Stop" else if (w.ranMs > 0) "Go on" else "Start", Modifier.widthIn(min = 120.dp), fill = look.accent, ink = look.onAccent, tall = 56.dp, style = Type.head) { Clock.startStop(context) }
        }
        Column(Modifier.widthIn(max = 360.dp).fillMaxWidth()) {
            Coming(w.laps.mapIndexed { i, at -> Triple(w.laps.size - i, at, at - (w.laps.getOrNull(i + 1) ?: 0L)) }.take(99), { it.first.toString() }) { (n, at, took) ->
                Column {
                    Rule()
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        Words("Lap $n", Type.body, Modifier.weight(1f), look.muted, 1)
                        Words(ClockWords.tenths(at), Type.body.copy(fontFeatureSettings = "tnum"), color = look.muted, lines = 1)
                        Words(ClockWords.tenths(took), Type.strong.copy(fontFeatureSettings = "tnum", textAlign = TextAlign.End), Modifier.width(88.dp), lines = 1)
                    }
                }
            }
        }
    }
}

/** The one box. It says what it understood while you type, so there's nothing to guess at. */
@Composable
private fun Ask(now: Now, failed: Int, onSet: (Typed?) -> Unit) {
    val context = LocalContext.current
    val as24 = is24(context)
    val focus = LocalFocusManager.current
    var text by rememberSaveable { mutableStateOf("") }
    val typed = remember(text) { ClockWords.read(text, as24) }
    var help by remember { mutableStateOf(false) }
    val still = calm()
    LaunchedEffect(failed) { if (failed > 0) help = true }
    val says = when (typed) {
        is Typed.Timer -> "${typed.name.ifEmpty { "Timer" }}, ${ClockWords.length(typed.ms)}. Rings at ${clockTime(as24, now.second + typed.ms)}."
        is Typed.Alarm -> {
            val a = toAlarm(typed)
            val (time, half) = hourParts(as24, typed.hour, typed.minute)
            val day = if (typed.days.isEmpty()) a.next(now.minute)?.let { dayName(java.time.Instant.ofEpochMilli(it).atZone(ZoneId.systemDefault()).toLocalDate()) } else ClockWords.days(typed.days).replaceFirstChar { it.lowercase() }.let { if (typed.days.size in setOf(1, 3, 4, 6) || ',' in it) "every ${ClockWords.days(typed.days)}" else it }
            "${typed.name.ifEmpty { "Alarm" }}, ${"$time $half".trim()} $day."
        }
        null -> if (help && text.isNotBlank()) "Try “eggs 7 min” or “6:15 weekdays”." else null
    }
    val send = {
        onSet(typed)
        if (typed != null) {
            text = ""
            help = false
            focus.clearFocus()
        }
    }
    Column(
        Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime).only(WindowInsetsSides.Bottom)).padding(start = 16.dp, end = 16.dp, bottom = 12.dp), horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val shape = RoundedCornerShape(20.dp)
        Column(Modifier.widthIn(max = 560.dp).fillMaxWidth().shadow(12.dp, shape, ambientColor = Color(0x40000000), spotColor = Color(0x40000000)).background(look.surface, shape).border(1.dp, look.line, shape)) {
            AnimatedVisibility(says != null, enter = expandVertically(moving(240)) + fadeIn(moving(240)), exit = shrinkVertically(moving(180)) + fadeOut(moving(120))) {
                var last by remember { mutableStateOf("") }
                if (says != null) last = says
                Words(last, Type.body, Modifier.padding(start = 18.dp, end = 18.dp, top = 12.dp).semantics { liveRegion = LiveRegionMode.Polite }, look.muted, 2)
            }
            Row(Modifier.padding(start = 18.dp, end = 6.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                BasicTextField(
                    text, { text = it.take(80); help = false }, Modifier.weight(1f).semantics { contentDescription = "Set a timer or an alarm" }, textStyle = Type.body.copy(fontSize = 16.sp, color = look.text), singleLine = true, cursorBrush = SolidColor(look.text),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { if (text.isBlank()) focus.clearFocus() else send() }),
                    decorationBox = { field ->
                        Box(Modifier.heightIn(min = 48.dp), Alignment.CenterStart) {
                            if (text.isEmpty()) Words("Eggs 7 min, or 6:15 weekdays", Type.body.copy(fontSize = 16.sp), color = look.muted, lines = 1)
                            field()
                        }
                    },
                )
                AnimatedContent(text.isNotBlank(), transitionSpec = { (fadeIn(move(still, 160)) + scaleIn(move(still, 200), 0.8f)) togetherWith fadeOut(move(still, 100)) }, label = "send") { typing ->
                    if (!typing) Press(Icons.Mic, "Say it") { context.startActivity(Intent(context, AssistantActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    else Box(Modifier.size(48.dp).clip(RoundedCornerShape(14.dp)).clickable(role = Role.Button, onClick = send).semantics { contentDescription = "Set it" }, Alignment.Center) {
                        Box(Modifier.size(38.dp).background(if (typed != null) look.accent else SOFT, RoundedCornerShape(12.dp)), Alignment.Center) {
                            androidx.compose.material3.Icon(Marks.Up, null, Modifier.size(20.dp), tint = if (typed != null) look.onAccent else look.muted)
                        }
                    }
                }
            }
        }
    }
}

// ------------------------------------------------------------ what Android has to allow

/** Asks for what ringing needs, the first time there's something to ring, and says so in one
 *  line for as long as it's missing. */
private class Asking(private val missing: () -> Missing?, private val ask: () -> Unit) {
    fun first() { if (missing() == Missing.NOTES) ask() }

    @Composable
    fun Line() {
        val m = missing()
        AnimatedVisibility(m != null, enter = expandVertically(moving()) + fadeIn(moving()), exit = shrinkVertically(moving()) + fadeOut(moving())) {
            var last by remember { mutableStateOf(m) }
            if (m != null) last = m
            Row(Modifier.padding(vertical = 8.dp).fillMaxWidth().background(SOFT, RoundedCornerShape(16.dp)).padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                Words(last?.says.orEmpty(), Type.body, Modifier.weight(1f))
                Soft("Allow", fill = look.surface, onClick = ask)
            }
        }
    }
}

internal enum class Missing(val says: String) {
    NOTES("Nothing can ring until Promptly may show notifications."),
    EXACT("Nothing can ring on time until Promptly may set alarms."),
    CHANNEL("Ringing is turned off for Promptly in Android's settings."),
    SCREEN("Alarms can't light up the locked screen yet."),
}

internal fun missing(context: Context): Missing? {
    val notes = context.getSystemService(NotificationManager::class.java)
    Ringer.channels(context)
    return when {
        !notes.areNotificationsEnabled() -> Missing.NOTES
        Build.VERSION.SDK_INT >= 31 && !context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms() -> Missing.EXACT
        notes.getNotificationChannel(Ringer.CHANNEL_RING)?.importance == NotificationManager.IMPORTANCE_NONE -> Missing.CHANNEL
        Build.VERSION.SDK_INT >= 34 && !notes.canUseFullScreenIntent() -> Missing.SCREEN
        else -> null
    }
}

@Composable
private fun rememberAsking(): Asking {
    val context = LocalContext.current
    var now by remember { mutableStateOf(missing(context)) }
    val scope = rememberCoroutineScope()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        val was = now
        now = missing(context)
        // The Timers widget only starts a timer when it can ring.
        if (was != now) scope.launch { ClockWidgets.redraw(context) }
    }
    val settings = {
        val app = Uri.fromParts("package", context.packageName, null)
        val i = when (now) {
            Missing.EXACT -> Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, app)
            Missing.SCREEN -> Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, app)
            Missing.CHANNEL -> Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName).putExtra(Settings.EXTRA_CHANNEL_ID, Ringer.CHANNEL_RING)
            else -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        }
        runCatching { context.startActivity(i) }
        Unit
    }
    var tried by rememberSaveable { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        now = missing(context)
        scope.launch { ClockWidgets.redraw(context) }
        if (ok) Clock.change(context)
        else if (tried) settings()
        tried = true
    }
    return remember {
        Asking({ now }) {
            if (now == Missing.NOTES && Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) permission.launch(Manifest.permission.POST_NOTIFICATIONS)
            else settings()
        }
    }
}
