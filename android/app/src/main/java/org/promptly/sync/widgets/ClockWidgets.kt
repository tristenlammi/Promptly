package org.promptly.sync.widgets

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.SystemClock
import android.os.UserManager
import android.provider.AlarmClock
import android.text.SpannableString
import android.text.Spanned
import android.text.style.RelativeSizeSpan
import android.util.TypedValue
import android.widget.RemoteViews
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.AndroidRemoteViews
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.PreviewSizeMode
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.provideContent
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import java.util.concurrent.atomic.AtomicBoolean
import org.promptly.sync.R
import org.promptly.sync.clock.ClockState
import org.promptly.sync.clock.ClockTimer
import org.promptly.sync.clock.Ringer
import androidx.glance.unit.ColorProvider as GlanceColor
import kotlinx.coroutines.launch
import kotlin.math.min
import org.promptly.sync.clock.Clock as PhoneClock

/*
 * The Clock, Timers and Alarms widgets. Everything that moves (the hands, the
 * digits, a countdown) is drawn by the home screen itself (AnalogClock,
 * TextClock, Chronometer), so the app never wakes to keep time. What's running
 * comes from this phone's own timers and alarms (`org.promptly.sync.clock.Clock`):
 * nothing from the server, no account needed.
 */

/** A widget drawn from the phone's own timers and alarms. */
abstract class ClockBase : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val needsAccount = false

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        PhoneClock.load(context)
        super.provideGlance(context, id)
    }

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        Face(PhoneClock.state.collectAsState().value, prefs, now)
    }

    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        val now = Samples.now()
        provideContent { Face(Samples.clock(now), emptyPreferences(), now) }
    }

    @Composable
    abstract fun Face(state: ClockState, prefs: Preferences, now: Long)
}

/** Opening the Clock app at one of its pages; until it's there, the phone's own clock. */
object ClockApp {
    const val ACTIVITY = "org.promptly.sync.clock.ClockActivity"
    /** "clock", "alarms" or "timers". */
    const val TAB = "tab"

    fun there(ctx: Context): Boolean =
        runCatching { ctx.packageManager.getActivityInfo(ComponentName(ctx.packageName, ACTIVITY), PackageManager.MATCH_DISABLED_COMPONENTS).enabled }.getOrDefault(false)

    fun intent(ctx: Context, tab: String): Intent =
        if (there(ctx)) Intent().setClassName(ctx.packageName, ACTIVITY).putExtra(TAB, tab).setData(Uri.parse("promptly-widget://clock/$tab"))
        else Intent(if (tab == "timers") AlarmClock.ACTION_SHOW_TIMERS else AlarmClock.ACTION_SHOW_ALARMS)

    fun open(ctx: Context, tab: String): Action = openIntent(intent(ctx, tab))
}

/** Drawing these widgets again when a timer or an alarm changes. */
object ClockWidgets {
    private val KINDS = listOf(ClockWidgetReceiver::class.java, TimersWidgetReceiver::class.java, AlarmsWidgetReceiver::class.java)

    suspend fun redraw(ctx: Context) {
        HubStore.bump()
        for (k in Widgets.ALL) if (k.receiver in KINDS) runCatching { Widgets.redrawKind(ctx, k) }
        Boundaries.schedule(ctx)
    }

    private var drawn = -1
    private val waiting = AtomicBoolean()
    @Volatile private var owed = false

    /** After every change to the timers and alarms, whoever made it: the Clock app, the
     *  assistant, one that rang, another device. The clock calls this itself instead of the
     *  widgets listening, because a wake-up may start the app only to make one change. Returns
     *  at once, and does nothing when none of these is on the home screen. Before the phone's
     *  first unlock no widget can be drawn: it's kept for [unlocked]. */
    fun changed(ctx: Context, version: Int) {
        val app = ctx.applicationContext
        synchronized(this) {
            if (version == drawn) return
            if (!app.getSystemService(UserManager::class.java).isUserUnlocked) {
                owed = true
                return
            }
            drawn = version
        }
        if (KINDS.none { Widgets.has(app, it) }) return
        // Several changes at once are one drawing.
        if (waiting.getAndSet(true)) return
        Widgets.scope.launch {
            waiting.set(false)
            redraw(app)
        }
    }

    /** At the app's start once the phone is unlocked: what changed before that. */
    fun unlocked(ctx: Context) {
        if (!owed) return
        owed = false
        changed(ctx, PhoneClock.load(ctx).version)
    }

    /** When they next need drawing again by themselves, if any of them is on the home screen. */
    fun moments(ctx: Context, now: Long): List<Long> =
        if (KINDS.any { Widgets.has(ctx, it) }) ClockWords.moments(PhoneClock.load(ctx), now) else emptyList()
}

// ------------------------------------------------------------------ the moving parts

private fun RemoteViews.sized(id: Int, dp: Float) = apply { setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_DIP, dp) }

/** A clock in digits that keeps itself right. [layout]: one of `wc_time_*` / `wc_words_*`
 *  (Android picks the 12- or 24-hour form). */
fun textClock(ctx: Context, layout: Int, dp: Float, h12: CharSequence, h24: CharSequence = h12, zone: String? = null): RemoteViews =
    RemoteViews(ctx.packageName, layout).sized(R.id.wc_text, dp).apply {
        setCharSequence(R.id.wc_text, "setFormat12Hour", h12)
        setCharSequence(R.id.wc_text, "setFormat24Hour", h24)
        if (zone != null) setString(R.id.wc_text, "setTimeZone", zone)
    }

/** "10:42 am", the am smaller. */
fun smallAm(): CharSequence = SpannableString("h:mm a").apply { setSpan(RelativeSizeSpan(0.72f), 4, 6, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }

/** A countdown that runs by itself. */
fun countdown(ctx: Context, layout: Int, dp: Float, leftMs: Long): RemoteViews =
    RemoteViews(ctx.packageName, layout).sized(R.id.wc_count, dp).apply {
        setChronometerCountDown(R.id.wc_count, true)
        setChronometer(R.id.wc_count, SystemClock.elapsedRealtime() + leftMs, null, true)
    }

@Composable
private fun Ticking(rv: RemoteViews, modifier: GlanceModifier) = AndroidRemoteViews(rv, modifier)

// ------------------------------------------------------------------ Clock

/** The time: a dial, two balls in orbit, big digits, or the time in other places. */
class ClockWidget : ClockBase() {
    override val previewSizeMode: PreviewSizeMode = SizeMode.Responsive(setOf(DpSize(160.dp, 160.dp)))

    @Composable
    override fun Face(state: ClockState, prefs: Preferences, now: Long) {
        val glass = prefs[BACKGROUND] == "glass"
        when (val face = ClockFace.of(prefs[FACE])) {
            ClockFace.DIAL, ClockFace.ORBIT -> Round(face, glass, state, now)
            ClockFace.DIGITS -> Digits(prefs[BACKGROUND], state, now)
            ClockFace.WORLD -> World(Cities.of(prefs[CITIES], java.time.ZoneId.systemDefault()))
        }
    }

    /** A round face with nothing round it but the wallpaper; long ways, a card with the day beside it. */
    @Composable
    private fun Round(face: ClockFace, glass: Boolean, state: ClockState, now: Long) {
        val ctx = LocalContext.current
        val size = LocalSize.current
        val w = size.width.value
        val h = size.height.value
        val open = ClockApp.open(ctx, "clock")
        val wide = w >= 200 && w >= h * 1.55f
        if (!wide) {
            Box(GlanceModifier.fillMaxSize().clickable(open), contentAlignment = Alignment.Center) {
                Ticking(dial(ctx, face, min(w, h), glass, bare = false), GlanceModifier.size(min(w, h).dp))
            }
            return
        }
        Frame(action = open) {
            Row(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                val d = min(h - 2 * Fit.top(size), w * 0.48f)
                Ticking(dial(ctx, face, d, glass, bare = face == ClockFace.DIAL), GlanceModifier.size(d.dp))
                Spacer(GlanceModifier.width((d * 0.12f).coerceIn(10f, 22f).dp))
                DayBeside(w - 2 * Fit.side(size) - d - (d * 0.12f).coerceIn(10f, 22f), h - 2 * Fit.top(size), state, now)
            }
        }
    }

    /** The day, the date and the next alarm, in a column beside a face. */
    @Composable
    private fun DayBeside(w: Float, h: Float, state: ClockState, now: Long) {
        val ctx = LocalContext.current
        val next = state.nextAlarm(now)
        // "Wednesday" is about 5 ems across.
        val big = min(w / 5.1f, h * 0.3f).coerceIn(12f, 34f)
        val small = (big * 0.62f).coerceIn(11f, 18f)
        val lines = big * 1.25f + small * 1.4f
        val under = h >= lines + 30f
        // Low and wide: the alarm goes at the end of the row instead.
        val end = next != null && !under && w >= 210f
        Row(GlanceModifier.width(w.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(GlanceModifier.defaultWeight()) {
                Ticking(textClock(ctx, R.layout.wc_time_ink_start, big, "EEEE"), GlanceModifier.fillMaxWidth().height((big * 1.25f).dp))
                Ticking(textClock(ctx, R.layout.wc_words_soft_start, small, "d MMMM"), GlanceModifier.fillMaxWidth().height((small * 1.4f).dp))
                if (next != null && under) {
                    Spacer(GlanceModifier.height(6.dp))
                    NextAlarmLine(clockOf(ctx).time(next.second), small)
                }
            }
            if (end) NextAlarmLine(clockOf(ctx).time(next!!.second), 14f)
        }
    }

    @Composable
    private fun NextAlarmLine(time: String, dp: Float) {
        val ctx = LocalContext.current
        Row(GlanceModifier.clickable(ClockApp.open(ctx, "alarms")).semantics { contentDescription = "Next alarm $time" }, verticalAlignment = Alignment.CenterVertically) {
            Icon(R.drawable.wg_alarm, (dp * 1.15f).dp)
            Spacer(GlanceModifier.width(5.dp))
            Text(time, style = WText.style(exactly(ctx, dp), WColors.muted), maxLines = 1)
        }
    }

    private fun dial(ctx: Context, face: ClockFace, d: Float, glass: Boolean, bare: Boolean): RemoteViews {
        if (face == ClockFace.ORBIT) {
            return RemoteViews(ctx.packageName, if (glass) R.layout.wc_face_orbit_glass else R.layout.wc_face_orbit).sized(R.id.wc_text, d * 0.155f).apply {
                setCharSequence(R.id.wc_text, "setFormat12Hour", "h:mm")
                setCharSequence(R.id.wc_text, "setFormat24Hour", "HH:mm")
            }
        }
        if (d < 96f) return RemoteViews(ctx.packageName, if (glass) R.layout.wc_face_plain_glass else R.layout.wc_face_plain)
        return RemoteViews(ctx.packageName, if (bare) R.layout.wc_face_bare else if (glass) R.layout.wc_face_dial_glass else R.layout.wc_face_dial).apply {
            if (bare) return@apply
            // The date sits in the lower half, under the hands.
            sized(R.id.wc_text, d * 0.068f)
            setViewPadding(R.id.wc_text, 0, (d * 0.36f * ctx.resources.displayMetrics.density).toInt(), 0, 0)
            setCharSequence(R.id.wc_text, "setFormat12Hour", "EEE d")
            setCharSequence(R.id.wc_text, "setFormat24Hour", "EEE d")
        }
    }

    /** The time in digits, as big as the widget lets them be: one line, or hours over minutes. */
    @Composable
    private fun Digits(background: String?, state: ClockState, now: Long) {
        val ctx = LocalContext.current
        val size = LocalSize.current
        val w = size.width.value - 2 * Fit.side(size)
        val h = size.height.value - 2 * Fit.top(size)
        // On terracotta unless you've chosen otherwise.
        val filled = background == null || background == "fill"
        val strong = if (filled) R.layout.wc_time_white_center else R.layout.wc_time_ink_center
        val soft = if (filled) R.layout.wc_time_faint_center else R.layout.wc_time_soft_center
        val words = if (filled) R.layout.wc_words_white_center else R.layout.wc_words_soft_center
        val date = min(w, h) >= 120f || (w >= 170f && h >= 74f)
        val dateDp = (min(w, h) * 0.1f).coerceIn(12f, 17f)
        val room = h - if (date) dateDp * 1.5f + 3f else 0f
        Frame(fill = if (filled) WColors.fill else null, action = ClockApp.open(ctx, "clock")) {
            Column(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) {
                if (w >= h * 1.25f) {
                    val em = min(w / 2.75f, room / 1.02f)
                    Ticking(textClock(ctx, strong, em, "h:mm", "HH:mm"), GlanceModifier.fillMaxWidth().height((em * 1.02f).dp))
                } else {
                    // Two lines, close together: a line is a little shorter than its text size.
                    val em = min(w / 1.2f, room / 1.94f)
                    Ticking(textClock(ctx, strong, em, "hh", "HH"), GlanceModifier.fillMaxWidth().height((em * 0.97f).dp))
                    Ticking(textClock(ctx, soft, em, "mm"), GlanceModifier.fillMaxWidth().height((em * 0.97f).dp))
                }
                if (date) Spacer(GlanceModifier.height(3.dp))
                if (date) Ticking(textClock(ctx, words, dateDp, if (w >= 190f) "EEEE d MMMM" else "EEE d MMM"), GlanceModifier.fillMaxWidth().height((dateDp * 1.5f).dp))
            }
        }
    }

    /** Your time, then the other places: rows, or side by side when it's wide and low. */
    @Composable
    private fun World(cities: List<City>) {
        val ctx = LocalContext.current
        val size = LocalSize.current
        val scale = ctx.resources.configuration.fontScale
        val w = size.width.value - 2 * Fit.side(size)
        val h = size.height.value - 2 * Fit.top(size)
        Frame(action = ClockApp.open(ctx, "clock")) {
            if (h < 92f) {
                // Low: a column a place, home first.
                val n = (w / 74f).toInt().coerceIn(1, 5)
                Row(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                    for (c in listOf(City("", "Home")) + cities.take(n - 1)) Column(GlanceModifier.defaultWeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                        if (h >= 46f) Muted(c.name, max = 1)
                        val em = min(w / n / 2.75f, 26f)
                        Ticking(textClock(ctx, if (c.zone.isEmpty()) R.layout.wc_time_ink_center else R.layout.wc_time_soft_center, em, "h:mm", "HH:mm", c.zone.ifEmpty { null }), GlanceModifier.fillMaxWidth().height((em * 1.25f).dp))
                    }
                }
                return@Frame
            }
            val row = maxOf(Fit.line(14f, scale), 22f) + 8f
            val top = min(w / 3.6f, (h * 0.34f)).coerceIn(24f, 60f)
            val dateH = if (w >= 120f) 18f else 0f
            val n = ((h - top * 1.1f - dateH - 6f) / row).toInt().coerceIn(0, cities.size)
            Ticking(textClock(ctx, R.layout.wc_time_ink_start, top, "h:mm", "HH:mm"), GlanceModifier.fillMaxWidth().height((top * 1.1f).dp))
            if (dateH > 0) Ticking(textClock(ctx, R.layout.wc_words_soft_start, 13f, if (w >= 170f) "EEEE d MMMM" else "EEE d MMM"), GlanceModifier.fillMaxWidth().height(dateH.dp))
            Spacer(GlanceModifier.defaultWeight())
            for (c in cities.take(n)) {
                Row(GlanceModifier.fillMaxWidth().height(row.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(c.name, style = WText.style(exactly(ctx, min(14f * scale, (w - 66f - if (w >= 190f) 38f else 0f) / 4.7f).coerceAtLeast(12f))), maxLines = 1, modifier = GlanceModifier.defaultWeight())
                    // Its own day, so "tomorrow in Tokyo" reads right by itself.
                    if (w >= 190f) Ticking(textClock(ctx, R.layout.wc_words_soft_end, 12f, "EEE", zone = c.zone), GlanceModifier.width(38.dp).height(20.dp))
                    Ticking(textClock(ctx, R.layout.wc_time_ink_end, 14f, smallAm(), "HH:mm", c.zone), GlanceModifier.width(62.dp).height(22.dp))
                }
            }
        }
    }

    companion object {
        val FACE = stringPreferencesKey("clock_face")
        val CITIES = stringPreferencesKey("clock_cities")
    }
}

class ClockWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = ClockWidget()
}

// ------------------------------------------------------------------ Timers

/** The timers running now, counting down by themselves; pause, a minute more,
 *  stop. With none running, lengths to start with one tap. */
class TimersWidget : ClockBase() {
    override val previewSizeMode: PreviewSizeMode = SizeMode.Responsive(setOf(DpSize(320.dp, 160.dp)))

    @Composable
    override fun Face(state: ClockState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val size = LocalSize.current
        val shown = ClockWords.shown(state.timers, now)
        val timers = ClockWords.order(shown)
        val presets = ClockWords.presets(prefs[PRESETS])
        val w = size.width.value - 2 * Fit.side(size)
        val h = size.height.value - 2 * Fit.top(size)
        val open = ClockApp.open(ctx, "timers")
        val scale = ctx.resources.configuration.fontScale
        when {
            timers.isEmpty() && min(w, h) < 74f && maxOf(w, h) < 130f -> Frame(action = open) { Note(R.drawable.wg_timer, "Timers", null, open) }
            timers.isEmpty() -> Frame {
                val head = h >= 44f + Fit.line(14f, scale) + 6f
                if (head) Title("Timers", open) { Icon(R.drawable.wg_timer, 18.dp) }
                Presets(presets, w, h - if (head) Fit.line(14f, scale) + 6f else 0f)
            }
            // One, with the whole widget to itself.
            w < 190f || (timers.size == 1 && h < 150f) -> One(timers, presets, w, h, now, open)
            else -> Frame {
                val row = maxOf(44f, 30f * 1.2f + Fit.line(12f, scale)) + 10f
                val strip = 46f
                // Lengths to start another, once the timers have their room.
                val startMore = h >= row * timers.size + strip + 8f
                val n = Fit.count(List(timers.size) { row }, h - if (startMore) strip + 8f else 0f, Fit.more(scale)).coerceAtLeast(1)
                val room = h - (if (startMore) strip + 8f else 0f) - (if (timers.size > n) Fit.more(scale) else 0f)
                val tall = (room / n).coerceIn(row, row * 1.6f)
                Column(GlanceModifier.defaultWeight().fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    for (t in ClockWords.steady(shown, n)) TimerRow(t, w, tall, now, open)
                    if (timers.size > n) MoreLine("${timers.size - n} more", open)
                }
                if (startMore) Presets(presets, w, strip)
            }
        }
    }

    /** Round buttons, "5 min" each, as many as fit whole. */
    @Composable
    private fun Presets(all: List<Int>, w: Float, h: Float) {
        // The arrangement with the biggest buttons.
        var best = Triple(0f, 1, 1)
        for (rows in 1..3) for (cols in 2..8) {
            if (rows * cols > all.size && !(rows == 1 && cols == all.size)) continue
            val d = min(w / cols, h / rows) - 6f
            val fits = min(d, 64f)
            // Bigger is better, and so is offering more of them.
            if (d >= 34f && fits * (1 + rows * cols * 0.25f) > best.first * (1 + best.second * best.third * 0.25f)) best = Triple(fits, rows, cols)
        }
        val (d, rows, cols) = best
        if (d <= 0f) return
        Column(GlanceModifier.fillMaxWidth().height(h.dp), verticalAlignment = Alignment.CenterVertically) {
            for (r in all.take(rows * cols).chunked(cols)) {
                Row(GlanceModifier.fillMaxWidth().height((h / rows).coerceAtMost(d + 14f).dp), verticalAlignment = Alignment.CenterVertically) {
                    for (m in r) Box(GlanceModifier.defaultWeight(), contentAlignment = Alignment.Center) { PresetButton(m, d) }
                }
            }
        }
    }

    @Composable
    private fun PresetButton(minutes: Int, d: Float) {
        val ctx = LocalContext.current
        val (n, unit) = ClockWords.preset(minutes)
        Box(
            GlanceModifier.size(d.dp).shape(WColors.surface, 100.dp)
                // Not allowed to ring yet: the Clock says what's missing instead of a timer nobody hears.
                .clickable(if (Ringer.ready(ctx)) actionRunCallback<StartTimer>(actionParametersOf(StartTimer.MINUTES to minutes)) else ClockApp.open(ctx, "timers"))
                .semantics { contentDescription = "Start ${ClockWords.presetSaid(minutes)}" },
            contentAlignment = Alignment.Center,
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(if (d >= 40f || unit == "min") n else "${n}h", style = WText.style(exactly(ctx, d * 0.36f), bold = true), maxLines = 1)
                if (d >= 40f) Text(unit, style = WText.style(exactly(ctx, (d * 0.19f).coerceAtLeast(9f)), WColors.muted), maxLines = 1)
            }
        }
    }

    /** The timer that matters most, large; under it the others, or lengths to start, when it's tall. */
    @Composable
    private fun One(timers: List<ClockTimer>, presets: List<Int>, w: Float, h: Float, now: Long, open: Action) {
        val ctx = LocalContext.current
        val t = timers.first()
        val scale = ctx.resources.configuration.fontScale
        val soft = if (t.ringing) WColors.onColorSoft else WColors.muted
        val name = Fit.line(13f, scale)
        Frame(fill = if (t.ringing) WColors.fill else null) {
            if (h < 96f && w >= 170f) {
                // One home-screen row: the time on the left, its buttons on the right.
                val named = h >= name + 28f
                val em = min((w - 134f) / ClockWords.ems(t.left(now)), (h - if (named) name else 0f) / 1.17f).coerceIn(16f, 44f)
                Row(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                    Column(GlanceModifier.defaultWeight().clickable(open)) {
                        if (named) Text(ClockWords.name(t), style = WText.style(13.sp, soft), maxLines = 1)
                        Digits(t, em, w - 134f, now, center = false)
                    }
                    TimerButtons(t, 38f)
                }
                return@Frame
            }
            val buttons = h >= 92f && w >= 78f
            val center = !buttons && w < 100f
            val b = if (buttons) min((w - 8f) / 2f, 44f).coerceAtLeast(34f) else 0f
            val named = h - b - 8f >= name + 26f
            val em = min(w / ClockWords.ems(t.left(now)), (h - b - (if (buttons) 8f else 0f) - (if (named) name + 2f else 0f)) / 1.17f).coerceIn(12f, 64f)
            val left = h - b - name - em * 1.17f - 20f
            val others = timers.drop(1)
            val lineH = Fit.line(17f, scale) + Fit.line(12f, scale) + 8f
            // Room under the buttons for the other timers, or for starting one.
            val more = if (!buttons || t.ringing) 0 else (left / lineH).toInt().coerceIn(0, others.size)
            val start = others.isEmpty() && !t.ringing && buttons && left >= 54f
            Column(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                if (named) Row(GlanceModifier.fillMaxWidth().clickable(open), verticalAlignment = Alignment.CenterVertically) {
                    Text(ClockWords.name(t), style = WText.style(13.sp, soft).copy(textAlign = if (center) TextAlign.Center else TextAlign.Start), maxLines = 1, modifier = GlanceModifier.defaultWeight())
                    if (others.size > more && w >= 100f) Text("${others.size - more} more", style = WText.style(12.sp, soft), maxLines = 1)
                }
                Box(GlanceModifier.fillMaxWidth().clickable(open)) { Digits(t, em, w, now, center) }
                if (buttons) {
                    if (more == 0 && !start) Spacer(GlanceModifier.defaultWeight()) else Spacer(GlanceModifier.height(6.dp))
                    TimerButtons(t, b, spread = w < 3 * b + 12f)
                }
                if (more > 0) {
                    Spacer(GlanceModifier.defaultWeight())
                    for (o in others.take(more)) {
                        Column(GlanceModifier.fillMaxWidth().height(lineH.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
                            Digits(o, 17f, w, now, center = false)
                            Text(ClockWords.name(o), style = WText.style(12.sp, WColors.muted), maxLines = 1)
                        }
                    }
                } else if (start) {
                    Spacer(GlanceModifier.defaultWeight())
                    Presets(presets, w, min(left, 110f))
                }
            }
        }
    }

    @Composable
    private fun Digits(t: ClockTimer, em: Float, w: Float, now: Long, center: Boolean) {
        val ctx = LocalContext.current
        val m = GlanceModifier.fillMaxWidth().height((em * 1.17f).dp)
        val align = if (center) TextAlign.Center else TextAlign.Start
        when {
            t.ringing -> Text("Time's up", style = WText.style(exactly(ctx, min(em * 0.7f, w / 4.7f)), WColors.onFill, bold = true).copy(textAlign = align), maxLines = 1, modifier = GlanceModifier.fillMaxWidth())
            t.paused -> Text(ClockWords.left(t.left(now)), style = WText.style(exactly(ctx, em * 0.94f), WColors.muted, bold = true).copy(textAlign = align), maxLines = 1, modifier = GlanceModifier.fillMaxWidth())
            else -> Ticking(countdown(ctx, if (center) R.layout.wc_count_ink_center else R.layout.wc_count_ink, em, t.left(now)), m)
        }
    }

    /** One timer in a list: what's left, what it's for and when it rings, its buttons. */
    @Composable
    private fun TimerRow(t: ClockTimer, w: Float, h: Float, now: Long, open: Action) {
        val ctx = LocalContext.current
        val clock = clockOf(ctx)
        val inside: @Composable () -> Unit = {
            Row(GlanceModifier.fillMaxWidth().height((h - 6f).coerceAtMost(62f).dp).then(if (t.ringing) GlanceModifier.shape(WColors.fill, 16.dp).padding(horizontal = 10.dp) else GlanceModifier), verticalAlignment = Alignment.CenterVertically) {
                Column(GlanceModifier.defaultWeight().clickable(open)) {
                    Digits(t, min(30f, (w - 134f) / ClockWords.ems(t.left(now))), w - 154f, now, center = false)
                    val about = listOf(ClockWords.name(t), when { t.ringing -> ""; t.paused -> "Paused"; else -> "Ends ${clock.time(t.endsAt)}" }).filter { it.isNotBlank() }
                    Text(about.joinToString(" · "), style = WText.style(12.sp, if (t.ringing) WColors.onColorSoft else WColors.muted), maxLines = 1)
                }
                TimerButtons(t, 36f)
            }
        }
        Box(GlanceModifier.fillMaxWidth().height(h.dp), contentAlignment = Alignment.Center) { inside() }
    }

    /** Pause or go on, a minute more, stop. A ringing one: stop, or a minute more. */
    @Composable
    private fun TimerButtons(t: ClockTimer, d: Float, spread: Boolean = false) {
        // Somebody else's, shared with you: theirs to stop.
        if (!t.mine) return
        fun act(what: String): Action = actionRunCallback<ChangeTimer>(actionParametersOf(ChangeTimer.ID to t.id, ChangeTimer.WHAT to what))
        val name = ClockWords.name(t)
        val plain = if (t.ringing) WColors.fixed(androidx.compose.ui.graphics.Color(0x40FFFFFF)) else WColors.surface
        val ink = if (t.ringing) WColors.onFill else WColors.text
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (!t.ringing) {
                RoundIcon(if (t.paused) R.drawable.wg_play else R.drawable.wg_pause, (if (t.paused) "Go on with " else "Pause ") + name, act(if (t.paused) ChangeTimer.RESUME else ChangeTimer.PAUSE), d.dp, (d * 0.52f).dp)
                Spacer(GlanceModifier.width(6.dp))
            }
            Box(GlanceModifier.size(d.dp).shape(plain, 100.dp).clickable(act(ChangeTimer.MORE)).semantics { contentDescription = "One more minute for $name" }, contentAlignment = Alignment.Center) {
                Text("+1", style = WText.style(exactly(LocalContext.current, d * 0.38f), ink, bold = true), maxLines = 1)
            }
            if (!spread || t.ringing) {
                Spacer(GlanceModifier.width(6.dp))
                RoundIcon(R.drawable.wg_stop, "Stop $name", act(ChangeTimer.STOP), d.dp, (d * 0.52f).dp, if (t.ringing) WColors.onFill else plain, if (t.ringing) WColors.fill else ink)
            }
        }
    }

    companion object {
        /** Minutes to offer, "3,5,10". */
        val PRESETS = stringPreferencesKey("timer_presets")
    }
}

class TimersWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TimersWidget()
}

/** A tap on "5 min": a timer, started now on this phone. */
class StartTimer : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val m = parameters[MINUTES] ?: return
        if (m !in 1..24 * 60) return
        PhoneClock.load(context)
        PhoneClock.startTimer(context, m * 60_000L)
        ClockWidgets.redraw(context)
    }

    companion object {
        val MINUTES = ActionParameters.Key<Int>("minutes")
    }
}

/** Pause, go on, a minute more, stop. */
class ChangeTimer : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val id = parameters[ID] ?: return
        PhoneClock.load(context)
        when (parameters[WHAT]) {
            PAUSE -> PhoneClock.pause(context, id)
            RESUME -> PhoneClock.resume(context, id)
            MORE -> PhoneClock.add(context, id, 60_000)
            STOP -> PhoneClock.cancelTimer(context, id)
        }
        ClockWidgets.redraw(context)
    }

    companion object {
        val ID = ActionParameters.Key<String>("timer")
        val WHAT = ActionParameters.Key<String>("what")
        const val PAUSE = "pause"
        const val RESUME = "resume"
        const val MORE = "more"
        const val STOP = "stop"
    }
}

// ------------------------------------------------------------------ Alarms

/** The next alarm, large, with its switch; the others under it when there's room. */
class AlarmsWidget : ClockBase() {
    override val previewSizeMode: PreviewSizeMode = SizeMode.Responsive(setOf(DpSize(300.dp, 220.dp)))

    @Composable
    override fun Face(state: ClockState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val size = LocalSize.current
        val clock = clockOf(ctx)
        val scale = ctx.resources.configuration.fontScale
        val w = size.width.value - 2 * Fit.side(size)
        val h = size.height.value - 2 * Fit.top(size)
        val open = ClockApp.open(ctx, "alarms")
        val ringing = state.alarms.firstOrNull { it.ringing }
        val next = ringing?.let { it to now } ?: state.nextAlarm(now)
        if (state.alarms.isEmpty()) return Frame { Note(R.drawable.wg_alarm, "No alarms", "Tap to set one.", open) }
        Frame(fill = if (ringing != null) WColors.fill else null) {
            val ink = if (ringing != null) WColors.onFill else WColors.text
            val soft = if (ringing != null) WColors.onColorSoft else WColors.muted
            val under = if (w < 74f) 11f else if (w < 100f) 12f else 13f
            val about = Fit.line(under, scale)
            val rowH = maxOf(Fit.line(18f, scale) + Fit.line(12f, scale), 40f) + 8f
            val rest = if (ringing != null) emptyList() else ClockWords.rows(state, now, clock, without = next?.first?.id)
            val switch = w >= 150f && next != null && ringing == null
            val (time, half) = ClockWords.split(next?.let { (a, at) -> if (a.ringing) clock.time(java.time.LocalTime.of(a.hour, a.minute)) else clock.time(at) } ?: "No alarm set")
            // As tall as the hours can be, and still leave the list a row where there's room for one.
            val more = if (rest.size > 1) Fit.more(scale) else 0f
            val list = rest.isNotEmpty() && h >= 20f * LINE + about + 9f + rowH + more && w >= 130f
            val heroRoom = if (list) (h - rowH - more - 9f).coerceAtMost(h * 0.42f + about) else h
            val icon = !list && h >= 104f
            // The hours at 0.56 em a letter, "am" at half that size.
            val ems = time.length * 0.56f + if (half.isEmpty()) 0f else 0.15f + half.length * 0.33f
            val em = if (next == null) min(18f, w / 6.3f) else min((w - if (switch) 58f else 0f) / ems, (heroRoom - about - (if (icon) 28f else 0f)) / LINE).coerceIn(15f, 52f)
            val heroH = em * LINE + about
            if (icon) {
                Icon(R.drawable.wg_alarm, 22.dp, if (ringing != null) WColors.onFill else WColors.mark)
                Spacer(GlanceModifier.defaultWeight())
            } else if (!list) Spacer(GlanceModifier.defaultWeight())
            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(GlanceModifier.defaultWeight().clickable(open)) {
                    Hours(time, half, em, if (next == null) soft else ink)
                    if (heroRoom >= heroH - 2f) Text(
                        next?.let { (a, at) -> ClockWords.next(a, at, now, clock) } ?: if (w < 190f) "Tap to set one." else "Turn one on, or tap to add one.",
                        style = WText.style(under.sp, soft), maxLines = 1,
                    )
                }
                if (switch) AlarmSwitch(next!!.first.id, "$time $half".trim(), true)
            }
            if (!list) {
                if (!icon) Spacer(GlanceModifier.defaultWeight())
                return@Frame
            }
            Spacer(GlanceModifier.height(9.dp))
            val room = h - heroH - 9f
            val n = Fit.count(rest.map { rowH }, room, Fit.more(scale)).coerceAtLeast(1)
            // What's left over goes between the rows.
            val tall = ((room - if (rest.size > n) Fit.more(scale) else 0f) / n).coerceIn(rowH, rowH * 1.5f)
            for (r in rest.take(n)) {
                Column(GlanceModifier.fillMaxWidth().height(tall.dp)) {
                    Divider()
                    Row(GlanceModifier.fillMaxWidth().defaultWeight(), verticalAlignment = Alignment.CenterVertically) {
                        Column(GlanceModifier.defaultWeight().clickable(open)) {
                            val (t, am) = ClockWords.split(r.time)
                            Hours(t, am, 18f * scale, if (r.on) ink else soft, bold = r.on)
                            if (r.about.isNotBlank()) Text(r.about, style = WText.style(12.sp, soft), maxLines = 1)
                        }
                        AlarmSwitch(r.id, r.time, r.on)
                    }
                }
            }
            if (rest.size > n) MoreLine("${rest.size - n} more", open)
        }
    }

    /** "6:30" with a small "am" after it. */
    @Composable
    private fun Hours(time: String, half: String, em: Float, color: GlanceColor, bold: Boolean = true) {
        val ctx = LocalContext.current
        Row(GlanceModifier.semantics { contentDescription = "$time $half".trim() }, verticalAlignment = Alignment.Bottom) {
            Text(time, style = WText.style(exactly(ctx, em), color, bold = bold), maxLines = 1)
            if (half.isNotEmpty()) {
                val small = (em * 0.5f).coerceAtLeast(min(em * 0.72f, 11f))
                // Lifted by the difference between the two lines' room under the letters.
                Text(half, style = WText.style(exactly(ctx, small), color, bold = bold), maxLines = 1, modifier = GlanceModifier.padding(start = (em * 0.12f).dp, bottom = ((em - small) * 0.24f).dp))
            }
        }
    }

    @Composable
    private fun AlarmSwitch(id: String, time: String, on: Boolean) = Box(
        GlanceModifier.width(50.dp).height(40.dp).clickable(actionRunCallback<TurnAlarm>(actionParametersOf(TurnAlarm.ID to id, TurnAlarm.ON to !on)))
            .semantics { contentDescription = "Alarm at $time is ${if (on) "on. Tap to turn it off" else "off. Tap to turn it on"}" },
        contentAlignment = Alignment.CenterEnd,
    ) { Icon(if (on) R.drawable.wg_switch_on else R.drawable.wg_switch_off, 42.dp, tint = null) }

    private companion object {
        /** A line of text is this many times its size, with the room Android puts round it. */
        const val LINE = 1.34f
    }
}

class AlarmsWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = AlarmsWidget()
}

class TurnAlarm : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val id = parameters[ID] ?: return
        PhoneClock.load(context)
        PhoneClock.turn(context, id, parameters[ON] ?: return)
        ClockWidgets.redraw(context)
    }

    companion object {
        val ID = ActionParameters.Key<String>("alarm")
        val ON = ActionParameters.Key<Boolean>("on")
    }
}
