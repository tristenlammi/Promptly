package org.promptly.sync.talk

import android.text.format.DateFormat
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Press
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What the panel can ask for. */
interface TalkActions {
    fun close()
    /** The line (or the light) was pressed: see [pressing]. */
    fun voice()
    fun confirm(yes: Boolean)
    fun text(words: String)
    fun openCard(card: TalkCard)
    fun oneAtATime()
    fun clearNotice()
    fun unlock()
    fun settings()
}

/** What pressing the line does, which depends on what's going on. */
enum class VoicePress(val says: String) { STOP("Stop"), MUTE("Mute"), UNMUTE("Unmute"), TALK("Talk"), DONE("Done talking"), NOTHING("Listening") }

fun pressing(ui: TalkUi): VoicePress = when {
    ui.phase != Phase.LIVE && ui.phase != Phase.RECONNECTING -> VoicePress.NOTHING
    ui.muted || ui.paused -> VoicePress.UNMUTE
    ui.turnMode == "tap" && ui.talking -> VoicePress.DONE
    ui.state == "speaking" || ui.state == "thinking" -> VoicePress.STOP
    ui.turnMode == "tap" -> VoicePress.TALK
    else -> VoicePress.MUTE
}

fun motionOf(ui: TalkUi): Motion = when {
    ui.phase == Phase.ENDED || ui.phase == Phase.OFF || ui.muted || ui.paused -> Motion.STILL
    ui.phase == Phase.RECONNECTING || (ui.phase == Phase.STARTING && !ui.waiting) -> Motion.THINK
    ui.state == "thinking" -> Motion.THINK
    ui.state == "speaking" -> Motion.SPEAK
    ui.turnMode == "tap" && !ui.talking -> Motion.STILL
    else -> Motion.LISTEN
}

/** One short phrase for where things are (a screen reader hears it change). */
fun status(ui: TalkUi): String = when {
    ui.phase == Phase.STARTING -> if (ui.waiting) "Listening" else "Starting…"
    ui.phase == Phase.RECONNECTING -> "Reconnecting…"
    ui.phase == Phase.ENDED -> "Finished"
    ui.paused -> "Paused while another app uses the sound. Tap the line to carry on."
    ui.muted -> "Muted. Tap the line to carry on."
    ui.ask != null && ui.state == "listening" -> "Say yes or no, or tap one."
    ui.turnMode == "tap" && ui.talking -> "Listening. Tap the line when you're done."
    ui.turnMode == "tap" && ui.state == "listening" -> "Tap the line to talk."
    ui.state == "thinking" -> ui.tool?.let { "$it…" } ?: "Thinking"
    ui.state == "speaking" -> "Speaking"
    else -> "Listening"
}

/** The status when it needs saying in words. The line itself shows listening,
 *  thinking and speaking; with animations off, or captions, it can't. */
fun aside(ui: TalkUi, calm: Boolean): String? = when {
    ui.phase == Phase.RECONNECTING || ui.paused || ui.muted -> status(ui)
    ui.turnMode == "tap" && ui.state == "listening" && ui.ask == null -> status(ui)
    // Until there's an answer to look at.
    ui.state == "thinking" && (ui.tool != null || calm) && ui.exchanges.lastOrNull()?.reply.isNullOrEmpty() -> status(ui)
    else -> null
}

/** The answer as it's put on the screen. When words are waiting to be sent they're
 *  on the card, whole, so the question above it is the short one. */
fun answerShown(x: Exchange, ask: PendingAsk?): Pair<String, Int> {
    val long = ask?.question.orEmpty()
    val short = ask?.sending?.short.orEmpty()
    val at = if (long.isNotEmpty() && short.isNotEmpty()) x.reply.lastIndexOf(long) else -1
    val shown = if (at < 0) x.reply else x.reply.substring(0, at) + short
    val said = when {
        x.replyDone && !x.interrupted && x.spoken == 0 -> shown.length
        at in 0..x.spoken && at >= 0 -> shown.length
        else -> x.spoken.coerceIn(0, shown.length)
    }
    return shown to said
}

/** The talk on the panel: what you said, what it answers, and the real thing it's
 *  about (words to send, your day, a timer). Only the latest: it's a panel over
 *  what you're doing, not a chat. */
@Composable
fun ColumnScope.TalkBody(ui: TalkUi, actions: TalkActions, scroll: ScrollState) {
    val x = ui.exchanges.lastOrNull()
    if (ui.weak) Callout("Weak connection. Answers may lag.", "One question at a time", actions::oneAtATime)
    ui.notice?.let { Callout(it, "OK", actions::clearNotice) }

    val aside = aside(ui, calm())
    if (x == null || !ui.captions) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Words(aside ?: status(ui), ink.said, Modifier.weight(1f), color = ink.dim)
            if (x == null) Press(Icons.Settings, "Voice settings", tint = ink.dim, size = 20.dp, onClick = actions::settings)
        }
    } else {
        if (x.you.isNotEmpty()) {
            // Your words, large while you're saying them, then out of the way.
            Words(x.you, if (x.youFinal) Type.body else ink.said, color = if (x.youFinal) ink.dim else ink.text)
        }
        if (x.reply.isNotEmpty()) {
            val (shown, said) = answerShown(x, ui.ask)
            Answer(shown, said, x.interrupted, scroll)
        }
        aside?.let { Words(it, Type.body, Modifier.padding(top = 4.dp), color = ink.dim) }
    }

    if (ui.unlock) Arrive("unlock") { Box(Modifier.padding(top = 12.dp)) { MainButton("Unlock", actions::unlock) } }
    ui.ask?.let { Arrive(it.approvalId) { AskCard(it, actions) } }
    ui.timer?.let { Arrive(it.endsAt) { TimerCard(it) } }
    ui.cards.takeLast(2).forEach { card -> Arrive(card.key) { if (card.rows.isNotEmpty()) DayCard(card) else LinkCard(card, actions) } }

    // Something to answer or look at came in below: bring it up.
    LaunchedEffect(ui.ask?.approvalId, ui.timer?.endsAt, ui.cards.lastOrNull()?.key, ui.unlock) {
        if (ui.unlock || ui.ask != null || ui.timer != null || ui.cards.isNotEmpty()) {
            delay(60)
            scroll.animateScrollTo(scroll.maxValue)
        }
    }
}

/** What it's saying: each part brightens as it's said, and the panel follows it. */
@Composable
private fun Answer(shown: String, said: Int, interrupted: Boolean, scroll: ScrollState) {
    val style = if (shown.length > LONG) ink.saidLong else ink.said
    val full = ink.text
    val dim = ink.dim
    // From..to is the part that is brightening now.
    var from by remember { mutableStateOf(0) }
    val lit = remember { Animatable(1f) }
    var last by remember { mutableStateOf(said) }
    LaunchedEffect(said) {
        if (said == last) return@LaunchedEffect
        from = minOf(last, said)
        last = said
        lit.snapTo(0f)
        lit.animateTo(1f, tween(320))
    }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    var top by remember { mutableFloatStateOf(0f) }
    val above = with(LocalDensity.current) { 48.dp.toPx() }
    LaunchedEffect(said, layout) {
        val l = layout ?: return@LaunchedEffect
        if (said <= 0 || said >= shown.length || scroll.maxValue == 0 || scroll.maxValue == Int.MAX_VALUE) return@LaunchedEffect
        val line = l.getLineForOffset(said.coerceAtMost(l.layoutInput.text.length))
        scroll.animateScrollTo((top + l.getLineTop(line) - above).toInt().coerceIn(0, scroll.maxValue), tween(500))
    }
    Words(
        buildAnnotatedString {
            val b = said.coerceIn(0, shown.length)
            val a = from.coerceIn(0, b)
            withStyle(SpanStyle(color = full)) { append(shown.substring(0, a)) }
            withStyle(SpanStyle(color = lerp(dim, full, lit.value))) { append(shown.substring(a, b)) }
            withStyle(SpanStyle(color = dim)) { append(if (interrupted) " …" else shown.substring(b)) }
        },
        style,
        Modifier.padding(top = 4.dp).onGloballyPositioned { top = it.positionInParent().y },
    ) { layout = it }
}

@Composable
private fun Words(text: androidx.compose.ui.text.AnnotatedString, style: TextStyle, modifier: Modifier, onLayout: (TextLayoutResult) -> Unit) =
    androidx.compose.material3.Text(text, modifier, style = style, onTextLayout = onLayout)

/** Comes up into place once, when it's new. */
@Composable
private fun Arrive(key: Any, content: @Composable () -> Unit) {
    val still = calm()
    val up = remember(key) { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(key) { up.animateTo(1f, tween(380)) }
    Box(Modifier.graphicsLayer { alpha = up.value; translationY = (1 - up.value) * 8.dp.toPx() }) { content() }
}

@Composable
private fun Thing(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.padding(top = 12.dp).fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(ink.card).then(modifier).padding(horizontal = 16.dp, vertical = 14.dp),
    content = content,
)

@Composable
fun MainButton(text: String, onClick: () -> Unit) = Box(
    Modifier.clip(CircleShape).background(ink.accent).clickable(role = Role.Button, onClick = onClick).heightIn(min = 44.dp).widthIn(min = 76.dp).padding(horizontal = 20.dp),
    contentAlignment = Alignment.Center,
) { Words(text, Type.strong.copy(fontWeight = FontWeight.SemiBold), color = ink.onAccent) }

@Composable
fun QuietButton(text: String, onClick: () -> Unit) = Box(
    Modifier.clip(CircleShape).clickable(role = Role.Button, onClick = onClick).heightIn(min = 44.dp).padding(horizontal = 16.dp),
    contentAlignment = Alignment.Center,
) { Words(text, Type.strong, color = ink.dim) }

@Composable
fun Callout(text: String, button: String, onClick: () -> Unit) = Column(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
    Words(text, Type.body, color = ink.dim)
    Box(Modifier.graphicsLayer { translationX = -16.dp.toPx() }) { QuietButton(button, onClick) }
}

/** A change waiting for a yes. With words to send: who to, and every one of them. */
@Composable
private fun AskCard(ask: PendingAsk, actions: TalkActions) {
    var now by remember(ask.approvalId) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(ask.approvalId) {
        while (true) {
            now = System.currentTimeMillis()
            delay(100)
        }
    }
    val sending = ask.sending
    val buttons = @Composable {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            MainButton(if (sending != null) "Send" else "Yes") { actions.confirm(true) }
            QuietButton(if (sending != null) "Don't send" else "No") { actions.confirm(false) }
            Spacer(Modifier.weight(1f))
            // How long it waits: after that it's a no.
            Track(Modifier.widthIn(max = 44.dp)) { ((ask.expiresAt - now).coerceAtLeast(0).toFloat() / (ask.ttlMs + 3000).coerceAtLeast(1)) }
        }
    }
    if (sending == null) {
        Box(Modifier.padding(top = 12.dp)) { buttons() }
        return
    }
    Thing {
        Words("To ${sending.to}", Type.small, color = ink.dim)
        Box(Modifier.padding(top = 3.dp, bottom = 12.dp).heightIn(max = 170.dp).verticalScroll(rememberScrollState())) { Words(sending.text, Type.body, color = ink.text) }
        buttons()
    }
}

@Composable
private fun Track(modifier: Modifier = Modifier, left: () -> Float) {
    val under = ink.line
    val over = ink.dim
    Box(
        modifier.fillMaxWidth().height(4.dp).drawBehind {
            val r = CornerRadius(size.height / 2)
            drawRoundRect(under, cornerRadius = r)
            drawRoundRect(over, size = Size(size.width * left().coerceIn(0f, 1f), size.height), cornerRadius = r)
        },
    )
}

@Composable
private fun TimerCard(timer: TalkTimer) {
    var now by remember(timer) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(timer) {
        while (now < timer.endsAt) {
            delay(200)
            now = System.currentTimeMillis()
        }
    }
    val left = (timer.endsAt - now).coerceAtLeast(0)
    Thing {
        Words(timer.label.ifEmpty { "Timer" }, Type.small, color = ink.dim)
        Words(clock(left), TextStyle(fontFamily = Type.body.fontFamily, fontWeight = FontWeight.Medium, fontSize = 46.sp, lineHeight = 50.sp, fontFeatureSettings = "tnum"), color = ink.text)
        Track(Modifier.padding(top = 8.dp, bottom = 10.dp)) { left.toFloat() / timer.totalMs }
        if (!timer.own) Words("In your phone's clock app, which rings.", Type.small, color = ink.dim)
    }
}

/** 9:05, or 1:02:03. */
fun clock(ms: Long): String {
    val s = (ms + 999) / 1000
    val h = s / 3600
    val rest = String.format(Locale.ROOT, if (h > 0) "%02d:%02d" else "%d:%02d", s / 60 % 60, s % 60)
    return if (h > 0) "$h:$rest" else rest
}

@Composable
private fun DayCard(card: TalkCard) {
    val as24 = DateFormat.is24HourFormat(LocalContext.current)
    // The times keep their own column, however large the words are.
    val column = with(LocalDensity.current) { (if (card.rows.any { it.day.isNotEmpty() }) 104 else 72).sp.toDp() }
    Thing {
        Column(verticalArrangement = Arrangement.spacedBy(11.dp)) {
            // Whose weather it is: the forecast is for Home, wherever you are.
            if (card.kind == "weather") Words(card.title, Type.small, color = ink.dim)
            card.rows.forEach { row ->
                Row {
                    Words(whenShown(row, as24), Type.small, Modifier.widthIn(min = column).padding(top = 2.dp, end = 12.dp), color = ink.dim, lines = 1)
                    Words(row.title, Type.strong, color = ink.text, lines = 2)
                }
            }
            if (card.more > 0) Words("and ${card.more} more", Type.small, color = ink.dim)
        }
    }
}

/** "9:00 am", "Thu 14:30", "All day": your phone's own clock. */
fun whenShown(row: DayRow, as24: Boolean): String {
    val at = when {
        row.at == "all day" -> if (row.day.isEmpty()) "All day" else "all day"
        else -> runCatching { LocalTime.parse(row.at).format(DateTimeFormatter.ofPattern(if (as24) "HH:mm" else "h:mm a", Locale.ENGLISH)).lowercase(Locale.ENGLISH) }.getOrDefault("")
    }
    return listOf(row.day, at).filter { it.isNotEmpty() }.joinToString(" ")
}

/** Something to open: a route, an event, photos. */
@Composable
private fun LinkCard(card: TalkCard, actions: TalkActions) = Thing(Modifier.clickable(enabled = card.url != null, role = Role.Button) { actions.openCard(card) }) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Words(card.title, Type.strong, Modifier.weight(1f), color = ink.text, lines = 2)
        if (card.url != null) Icon(Icons.ArrowRight, null, Modifier.size(18.dp), tint = ink.dim)
    }
}

/** Longer than this is read, not glanced at. */
private const val LONG = 170
