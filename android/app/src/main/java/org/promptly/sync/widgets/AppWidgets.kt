package org.promptly.sync.widgets

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.PreviewSizeMode
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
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
import org.json.JSONObject
import org.promptly.sync.R
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.format.TextStyle
import java.time.temporal.WeekFields
import kotlin.math.min

/*
 * Habits, Month, Dinner and Budget: four apps where a glance is most of the use.
 * Their sections come with the other at-a-glance ones (`widgets/glance.py`), from
 * the apps' data, not their screens. Each says `state: none` when you haven't
 * started that app.
 */

private fun preview(w: Int, h: Int): PreviewSizeMode = SizeMode.Responsive(setOf(DpSize(w.dp, h.dp)))

private fun day(s: String?): LocalDate? = runCatching { LocalDate.parse(s) }.getOrNull()

private fun today(now: Long, clock: Clock): LocalDate = Instant.ofEpochMilli(now).atZone(clock.zone).toLocalDate()

// ------------------------------------------------------------------ Habits

/** One habit today. [value] of [target] for a counted one. */
data class HabitRow(
    val id: String, val name: String, val emoji: String, val color: String?, val type: String,
    val target: Double, val value: Double, val done: Boolean, val said: String?, val icon: Int? = null,
) {
    val part: Double get() = if (done) 1.0 else if (target > 0) (value / target).coerceIn(0.0, 0.99) else 0.0
    /** A tap ticks these; a timed one, or one you're avoiding, opens the app. */
    val taps: Boolean get() = type == "yes_no" || (type == "count" && !done)
}

object HabitsLogic {
    /** Today's habits with what was tapped on this phone and hasn't been sent yet. */
    fun rows(section: JSONObject, ops: List<Op>): List<HabitRow> {
        val day = section.text("day")
        return section.optJSONArray("habits").objects().map { h ->
            var r = HabitRow(
                h.optString("id"), h.text("name") ?: "Habit", h.text("emoji") ?: "", h.text("color"), h.optString("type", "yes_no"),
                h.num("target") ?: 1.0, h.num("value") ?: 0.0, h.optBoolean("done"), h.text("said"), HabitPictures.all[h.text("icon")],
            )
            for (op in ops) {
                if (op.type != Op.HABIT || op.body.optString("habit_id") != r.id || op.body.optString("day") != day) continue
                r = if (op.body.has("done")) op.body.optBoolean("done").let { r.copy(done = it, value = if (it) r.target else 0.0) }
                else (r.value + op.body.optInt("add", 1)).let { r.copy(value = it, done = it >= r.target) }
            }
            r
        }
    }

    /** The [n] there's room for: yours in your own order, what's still to do first when not all
     *  fit. One ticked just now stays put, so the next tap hits what you aimed at. */
    fun first(all: List<HabitRow>, section: JSONObject, n: Int): List<HabitRow> {
        if (all.size <= n) return all
        val before = rows(section, emptyList()).filter { it.done }.map { it.id }.toSet()
        return all.sortedBy { it.id in before }.take(n)
    }

    /** Is the section's day over? Then its ticks are yesterday's, and today's aren't here yet. */
    fun over(section: JSONObject, now: Long): Boolean =
        section.text("until")?.let { runCatching { OffsetDateTime.parse(it).toInstant().toEpochMilli() <= now }.getOrNull() } ?: false

    /** The server's answer to a tap, into the saved section. */
    fun patch(section: JSONObject, habit: JSONObject): Boolean {
        if (section.text("day") != habit.text("day")) return false
        val h = section.optJSONArray("habits").objects().firstOrNull { it.optString("id") == habit.optString("id") } ?: return false
        h.put("value", habit.opt("value")).put("done", habit.optBoolean("done"))
        return true
    }

    /** How the circles lie: every one of them, and under the names how it's going ("26 of the
     *  last 30 days") when a cell is wide enough and the circles stay as large as that needs.
     *  [told]: over how many lines. */
    fun lay(n: Int, w: Float, h: Float, name: Float, line: Float): Pair<PeopleWidget.Faces, Int> {
        val plain = PeopleWidget.grid(n, w, h, name)
        for (told in 1..2) {
            val best = (1..min(n, PeopleWidget.MAX)).filter { w / it >= line * (if (told == 1) 9f else 4.1f) }.map { cols ->
                val rows = (n + cols - 1) / cols
                PeopleWidget.Faces(cols, rows, minOf(w / cols - 8f, h / rows - 6f - name - told * line, 80f), true)
            }.maxByOrNull { it.face } ?: continue
            if (best.face >= min(44f, plain.face)) return best to told
        }
        return plain to 0
    }

    /** Over two lines, broken where it reads well. Always two, so the circles stay level. */
    fun two(said: String): String = listOf(" last ", " in ").firstNotNullOfOrNull { at -> said.indexOf(at).takeIf { it > 0 } }
        ?.let { said.take(it) + "\n" + said.drop(it + 1) } ?: "$said\n "
}

/** Today's habits as circles that fill: a tap ticks one, or adds one more. */
class HabitsWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(320, 160)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val sec = hub.section("habits")
        val open = openPage(ctx, Open.HABITS, sec?.text("url") ?: "/app/open/habits")
        val state = LocalWidgetState.current
        if (sec == null || sec.text("state") == "none" || HabitsLogic.over(sec, now)) return Frame {
            if (sec?.text("state") == "none") Note(R.drawable.wg_habit, "No habits yet", "Add one in P Habits to tick it off here.", open)
            else Note(R.drawable.wg_habit, "Getting today's habits…", null, open)
        }
        val all = HabitsLogic.rows(sec, state.ops)
        if (all.isEmpty()) return Frame { Note(R.drawable.wg_habit, "Nothing today", "No habits are due.", open) }
        val done = all.count { it.done }
        val left = all.size - done
        val ring: @Composable (Float) -> Unit = { d ->
            Image(ImageProvider(Draw.ring(done / all.size.toDouble(), (d * 3).toInt().coerceIn(72, 240))), contentDescription = null, modifier = GlanceModifier.size(d.dp))
        }
        val file = sec.text("file_id")
        val day = sec.text("day")
        if (s.strip) {
            // One row: as many circles as there's room for.
            val d = min(s.h, 46f)
            val n = min(all.size, (s.w / (d + 12f)).toInt().coerceIn(1, 9))
            return Frame {
                Row(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                    for (r in HabitsLogic.first(all, sec, n)) Box(GlanceModifier.defaultWeight(), contentAlignment = Alignment.Center) { HabitCircle(r, d, file, day, open) }
                }
            }
        }
        if (s.small) return Small(s, R.drawable.wg_habit, if (left == 0) null else "$left", if (left == 0) "All done" else "to go", "$done of ${all.size} done", null, open, picture = ring)
        val label = s.line(11f) + 4f
        val room = s.under - footerRoom(hub, now, s)
        // Everyone's circles as large as they go, names under them when there's room.
        val (lies, told) = HabitsLogic.lay(all.size, s.w, room, label, if (all.any { it.said != null }) s.line(10.5f) else Float.MAX_VALUE)
        val (cols, lines, d, named) = lies
        val notice = state.notices.lastOrNull { it.area == "habits" }
        Frame {
            Title("Habits", open) { Muted(if (s.w < 100f) "$done/${all.size}" else if (left == 0) "All done" else "$done of ${all.size}", size = 13.sp, max = 1) }
            Column(GlanceModifier.defaultWeight().fillMaxWidth()) {
                for (row in HabitsLogic.first(all, sec, cols * lines).chunked(cols)) {
                    Row(GlanceModifier.fillMaxWidth().defaultWeight(), verticalAlignment = Alignment.CenterVertically) {
                        for (r in row) Column(GlanceModifier.defaultWeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                            HabitCircle(r, d, file, day, open)
                            if (named) {
                                Spacer(GlanceModifier.height(3.dp))
                                Text(r.name, style = WText.style(11.sp, if (r.done) WColors.muted else WColors.text).copy(textAlign = TextAlign.Center), maxLines = 1)
                                if (told > 0) Text(if (told == 2) HabitsLogic.two(r.said ?: "") else r.said ?: "", style = WText.style(10.5.sp, WColors.muted).copy(textAlign = TextAlign.Center), maxLines = told)
                            }
                        }
                        repeat(cols - row.size) { Spacer(GlanceModifier.defaultWeight()) }
                    }
                }
            }
            Footer(notice, staleLabel(hub.fetchedAt, now, clockOf(ctx)))
        }
    }

    /** One habit: its line picture in a ring that fills, white on solid colour once it's done.
     *  An older one with an emoji nothing means the same as keeps that. */
    @Composable
    private fun HabitCircle(r: HabitRow, d: Float, file: String?, day: String?, open: androidx.glance.action.Action) {
        val tap = if (!r.taps || file == null || day == null) open else actionRunCallback<TapHabit>(
            actionParametersOf(TapHabit.FILE to file, TapHabit.HABIT to r.id, TapHabit.DAY to day, TapHabit.COUNT to (r.type == "count"), TapHabit.DONE to !r.done, TapHabit.LABEL to r.name),
        )
        val said = when {
            r.done && r.type == "yes_no" -> "Undo: ${r.name}"
            r.done -> "${r.name}, done"
            r.type == "count" -> "${r.name}, ${NumberWords.short(r.value)} of ${NumberWords.short(r.target)}. Add one"
            r.type == "yes_no" -> "Tick off ${r.name}"
            else -> "Open ${r.name}"
        } + (r.said?.let { ". $it" } ?: "")
        Box(GlanceModifier.size(d.dp).clickable(tap).semantics { contentDescription = said }, contentAlignment = Alignment.Center) {
            Image(ImageProvider(Draw.habit(r.color, r.part, r.done, (d * 3).toInt().coerceIn(90, 192))), contentDescription = null, modifier = GlanceModifier.size(d.dp))
            if (r.icon != null) Icon(r.icon, (d * 0.46f).dp, if (r.done) WColors.onColor else WColors.text)
            else if (r.done) Icon(R.drawable.wg_check, (d * 0.48f).dp, WColors.onColor)
            else Text(r.emoji.ifBlank { r.name.take(1).uppercase() }, style = WText.style(exactly(LocalContext.current, d * if (r.emoji.isBlank()) 0.4f else 0.42f), bold = r.emoji.isBlank()), maxLines = 1)
        }
    }
}

class HabitsWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = HabitsWidget()
}

/** A tap on a habit: shown at once, sent after the moment in which a second tap undoes it. */
class TapHabit : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val file = parameters[FILE] ?: return
        val habit = parameters[HABIT] ?: return
        val day = parameters[DAY] ?: return
        WidgetStore.tapHabit(context, file, habit, day, if (parameters[COUNT] == true) null else parameters[DONE] ?: true, parameters[LABEL].orEmpty(), System.currentTimeMillis())
        Widgets.redraw(context)
        WidgetSync.now(context, delayMs = WidgetStore.STRUCK_MS + 1_000)
    }

    companion object {
        val FILE = ActionParameters.Key<String>("file")
        val HABIT = ActionParameters.Key<String>("habit")
        val DAY = ActionParameters.Key<String>("day")
        val COUNT = ActionParameters.Key<Boolean>("count")
        val DONE = ActionParameters.Key<Boolean>("done")
        val LABEL = ActionParameters.Key<String>("label")
    }
}

object NumberWords {
    /** 2.0 → "2", 2.5 → "2.5". */
    fun short(v: Double): String = if (v == Math.floor(v)) v.toLong().toString() else "%.1f".format(v)
}

// ------------------------------------------------------------------ Month

object MonthLogic {
    /** The weeks of [today]'s month, whole weeks from [first] (the phone's first day of a week). */
    fun weeks(today: LocalDate, first: java.time.DayOfWeek): List<List<LocalDate>> {
        val one = today.withDayOfMonth(1)
        val start = one.minusDays(((one.dayOfWeek.value - first.value + 7) % 7).toLong())
        val end = one.plusMonths(1)
        return generateSequence(start) { it.plusWeeks(1) }.takeWhile { it < end }.map { w -> (0L..6L).map { w.plusDays(it) } }.toList()
    }
}

/** The month with a dot in each event's colour under its day; what's coming beside it when there's room. */
class MonthWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(320, 220)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val clock = clockOf(ctx)
        val today = today(now, clock)
        val sec = hub.section("month")
        val days = sec?.optJSONObject("days") ?: JSONObject()
        val next = sec?.optJSONArray("next").objects().filter { e -> day(e.text("day"))?.let { it >= today } == true }
        val open = openPage(ctx, Open.CALENDAR, "/calendar")
        val weeks = MonthLogic.weeks(today, WeekFields.of(clock.locale).firstDayOfWeek)
        val name = today.month.getDisplayName(TextStyle.FULL_STANDALONE, clock.locale).replaceFirstChar { it.uppercase() }
        if (s.tiny || (s.tile && s.w < 130f)) return Frame(action = open) {
            Column(GlanceModifier.fillMaxSize().semantics { contentDescription = "Open P Calendar" }, verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) {
                if (s.h >= 40f) Text(today.dayOfWeek.getDisplayName(if (s.tiny) TextStyle.SHORT else TextStyle.FULL, clock.locale), style = WText.style(exactly(ctx, if (s.tiny) 11f else 13f), WColors.mark, bold = true), maxLines = 1)
                Text("${today.dayOfMonth}", style = WText.style(exactly(ctx, min(s.h * if (s.tiny) 0.44f else 0.52f, 52f)), bold = true), maxLines = 1)
                if (s.h >= 52f) Dots(days, today, 6f)
            }
        }
        if (s.h < 118f) return Frame {
            // Low: this week.
            val week = weeks.first { today in it }
            val letters = s.h >= 24f + s.line(11f)
            Column(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                if (letters) Letters(week, clock)
                WeekRow(week, today, days, min(s.h - if (letters) s.line(11f) else 0f, 48f), s.w / 7, false)
            }
        }
        // The list beside the month, when the month keeps room to breathe.
        val beside = s.w >= 330f && s.w > s.h * 1.3f && next.isNotEmpty()
        val gridW = if (beside) min(s.w * 0.56f, s.h * 1.25f).coerceAtLeast(196f) else s.w
        val head = s.title + s.line(11f)
        val cell = ((s.h - head) / weeks.size)
        // A tall one has room for what's coming under it.
        val snug = min(cell, (gridW / 7 * 1.2f).coerceIn(24f, 46f))
        val below = !beside && next.isNotEmpty() && (cell - snug) * weeks.size >= s.line(13f) + s.line(11f) + 16f
        val row = if (below) snug else cell
        Frame {
            Row(GlanceModifier.fillMaxSize()) {
                Column(GlanceModifier.width(gridW.dp).fillMaxHeight()) {
                    Title(name, open) { HeadButton(R.drawable.wg_add, "New event", openPage(ctx, Open.CALENDAR, "/calendar?new=1&date=$today")) }
                    Letters(weeks[0], clock)
                    for (w in weeks) WeekRow(w, today, days, row, gridW / 7, true)
                    if (below) {
                        Spacer(GlanceModifier.height(8.dp))
                        Coming(next, today, clock, s, s.h - head - row * weeks.size - 8f)
                    }
                }
                if (beside) {
                    Spacer(GlanceModifier.width(18.dp))
                    Column(GlanceModifier.defaultWeight().fillMaxHeight()) {
                        Title("Coming up", open)
                        Coming(next, today, clock, s, s.under)
                    }
                }
            }
        }
    }

    @Composable
    private fun Letters(week: List<LocalDate>, clock: Clock) {
        Row(GlanceModifier.fillMaxWidth()) {
            for (d in week) Text(
                d.dayOfWeek.getDisplayName(TextStyle.NARROW, clock.locale),
                modifier = GlanceModifier.defaultWeight(), style = WText.style(11.sp, WColors.muted, bold = true).copy(textAlign = TextAlign.Center), maxLines = 1,
            )
        }
    }

    @Composable
    private fun WeekRow(week: List<LocalDate>, today: LocalDate, days: JSONObject, h: Float, w: Float, month: Boolean) {
        val ctx = LocalContext.current
        val dots = h >= 24f
        val d = min(min(h - if (dots) 7f else 0f, w - 2f), 34f)
        val size = exactly(ctx, (d * 0.52f).coerceIn(9f, 16f))
        Row(GlanceModifier.fillMaxWidth().height(h.dp)) {
            for (day in week) {
                val now = day == today
                val n = days.optJSONArray(day.toString())?.length() ?: 0
                Column(
                    GlanceModifier.defaultWeight().fillMaxHeight().clickable(openPage(ctx, Open.CALENDAR, "/calendar?date=$day"))
                        .semantics { contentDescription = "${day.dayOfMonth}" + (if (now) ", today" else "") + if (n > 0) ", something on" else "" },
                    horizontalAlignment = Alignment.CenterHorizontally, verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(GlanceModifier.size(d.dp).then(if (now) GlanceModifier.shape(WColors.fill, 100.dp) else GlanceModifier), contentAlignment = Alignment.Center) {
                        Text("${day.dayOfMonth}", style = WText.style(size, if (now) WColors.onFill else if (month && day.month != today.month) WColors.line else WColors.text, bold = now), maxLines = 1)
                    }
                    if (dots) Dots(days, day, 5f)
                }
            }
        }
    }

    /** Up to three dots in the colours of a day's events. */
    @Composable
    private fun Dots(days: JSONObject, day: LocalDate, h: Float) {
        val colors = days.optJSONArray(day.toString()).strings().take(3)
        if (colors.isEmpty()) return Spacer(GlanceModifier.height(h.dp))
        Image(ImageProvider(Draw.dots(colors)), contentDescription = null, modifier = GlanceModifier.width((h * (colors.size * 1.4f - 0.4f)).dp).height(h.dp))
    }

    @Composable
    private fun Coming(next: List<JSONObject>, today: LocalDate, clock: Clock, s: Space, room: Float) {
        val ctx = LocalContext.current
        val row = s.line(13f) + s.line(11f) + 8f
        val n = Fit.count(next.map { row }, room, 0f)
        Rows(next.take(n)) { e ->
            Row(GlanceModifier.fillMaxWidth().height(rowHeight(n, row, room).dp).clickable(openPage(ctx, Open.CALENDAR, e.text("url") ?: "/calendar")), verticalAlignment = Alignment.CenterVertically) {
                Box(GlanceModifier.width(3.dp).height((row - 10f).dp).shape(WColors.fixed(e.text("color") ?: "#8a817a"), 2.dp)) {}
                Spacer(GlanceModifier.width(8.dp))
                Column(GlanceModifier.defaultWeight()) {
                    Words(e.text("title") ?: "Event", size = 13.sp)
                    Muted(listOfNotNull(day(e.text("day"))?.let { clock.day(it, today) }, e.text("time")).joinToString(" · "), size = 11.sp, max = 1)
                }
            }
        }
    }
}

class MonthWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = MonthWidget()
}

// ------------------------------------------------------------------ Dinner

/** What's for dinner, then the days after it, from the plan in P Recipes. */
class DinnerWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(240, 180)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val clock = clockOf(ctx)
        val today = today(now, clock)
        val sec = hub.section("meals")
        val url = sec?.text("url")
        val open = openPage(ctx, Open.RECIPES, url ?: "/app/open/mealplan")
        if (sec == null || sec.text("state") == "none") return Frame {
            if (sec == null) Note(R.drawable.wg_dinner, "Getting your meals…", null, open)
            else Note(R.drawable.wg_dinner, "What's for dinner?", "Plan a week in P Recipes and it shows here.", open)
        }
        val days = sec.optJSONArray("days").objects().mapNotNull { d -> day(d.text("day"))?.let { it to d.optJSONArray("meals").objects() } }.filter { it.first >= today }
        fun main(meals: List<JSONObject>) = meals.firstOrNull { it.optString("slot") == "dinner" } ?: meals.lastOrNull()
        val tonight = days.firstOrNull { it.first == today }?.second.orEmpty()
        val dinner = main(tonight)
        val dish = dinner?.text("title") ?: "Nothing planned"
        val at = when {
            dinner == null || dinner.optString("slot") == "dinner" -> "Tonight"
            s.w < 100f -> "Today"
            else -> "Today, " + dinner.optString("slot")
        }
        val after = days.filter { it.first > today }
        val tomorrow = after.firstOrNull { it.first == today.plusDays(1) }?.let { main(it.second) }?.text("title")
        if (s.tile) return Frame(action = open) {
            // The dish is the thing to read: as large as two lines of it can be.
            Icon(R.drawable.wg_dinner, 22.dp)
            Spacer(GlanceModifier.defaultWeight())
            Words(if (dinner == null) "Nothing planned" else dish, size = 14.sp, bold = true, max = if (s.h >= 26f + 2 * s.line(14f)) 2 else 1)
        }
        if (s.small) return Small(s, R.drawable.wg_dinner, null, if (dinner == null) "No plan" else dish, dish, tomorrow?.let { "Tomorrow: $it" } ?: at, open)
        val groceries = url?.replace("?tab=plan", "?tab=groceries")
        val others = tonight.filter { it !== dinner }
        val sp = if (s.w < 100f) 14f else 20f
        val big = Fit.lines(dish, sp, s.w, 2, s.scale)
        val row = s.line(13f) + 8f
        val lead = 74f * s.scale.coerceIn(1f, 1.4f)
        val room = s.under - footerRoom(hub, now, s) - s.line(sp) * big - if (others.isNotEmpty()) s.line(12f) else 0f
        val n = Fit.count(after.map { row }, room - 10f, 0f)
        Frame {
            Title(at, open) { if (groceries != null) HeadButton(R.drawable.wg_cart, "Grocery list", openPage(ctx, Open.RECIPES, groceries)) }
            Column(GlanceModifier.defaultWeight().fillMaxWidth().clickable(open)) {
                Text(dish, style = WText.style(sp.sp, if (dinner == null) WColors.muted else WColors.text, bold = true), maxLines = big)
                if (others.isNotEmpty()) Muted(others.joinToString(" · ") { it.text("title") ?: "" }, max = 1)
                if (n > 0) {
                    Spacer(GlanceModifier.height(9.dp))
                    Divider()
                    Rows(after.take(n)) { (d, meals) ->
                        Row(GlanceModifier.fillMaxWidth().height(rowHeight(n, row, room - 10f).dp), verticalAlignment = Alignment.CenterVertically) {
                            val far = if (s.w < 150f) d.dayOfWeek.getDisplayName(TextStyle.SHORT, clock.locale) else clock.day(d, today).substringBefore(' ')
                            Text(far, modifier = GlanceModifier.width((if (s.w < 150f) lead * 0.55f else lead).dp), style = WText.style(12.sp, WColors.muted), maxLines = 1)
                            val m = main(meals)?.text("title")
                            Words(m ?: "–", size = 13.sp, color = if (m == null) WColors.muted else WColors.text)
                        }
                    }
                }
            }
            HubFooter(hub, now)
        }
    }
}

class DinnerWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = DinnerWidget()
}

// ------------------------------------------------------------------ Budget

/**
 * The one number: what's free to spend until payday, as the server worked it out
 * (`items/kinds/budget/money.py`), what that is a day, the bills before then, and a
 * plus that opens the box to type in. Nothing here is worked out on the phone.
 */
class BudgetWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(240, 180)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val clock = clockOf(ctx)
        val sec = hub.section("budget")
        val url = sec?.text("url")
        val open = openPage(ctx, Open.BUDGET, url ?: "/app/open/budget")
        if (sec == null || sec.text("state") == "none") return Frame {
            if (sec == null) Note(R.drawable.wg_wallet, "Getting your budget…", null, open)
            else Note(R.drawable.wg_wallet, "What's free to spend?", "Three questions in P Budget, and it shows here.", open)
        }
        // "left" is what a server from before the one number sends.
        val free = (sec.text("free") ?: sec.text("left"))?.trimStart('-', '−')
        if (free == null) return Frame { Note(R.drawable.wg_wallet, "What's free to spend?", "Tell P Budget when you're paid.", open) }
        val over = sec.optBoolean("over")
        val label = if (over) "Over by" else "Free to spend"
        val today = today(now, clock)
        val payday = day(sec.text("payday"))
        val late = sec.optBoolean("late")
        val until = payday?.let { if (late) "Pay was due ${clock.day(it, today)}" else if (it == today) "Payday is today" else "until ${if (it.isAfter(today.plusDays(6))) clock.day(it, today) else clock.day(it, today).lowercase()}" }
        val aDay = sec.text("a_day")?.takeIf { !over && !late && payday?.isAfter(today) == true }?.let { "$it a day" }
        val under = listOfNotNull(aDay, until).joinToString(" ").ifBlank { null }
        val short = whole(free)
        val add = url?.let { openPage(ctx, Open.BUDGET, "$it?do=add") }
        if (s.small) return Small(s, R.drawable.wg_wallet, short, label.lowercase(), if (over) "Over by $short" else "$short free to spend", under, open,
            end = add?.let { a -> { HeadButton(R.drawable.wg_add, "Add spending", a) } })
        val big = min(40f, s.w / (short.length * 0.6f)).coerceAtLeast(18f)
        val row = s.line(13f) + 9f
        val bills = sec.optJSONArray("bills").objects()
        val gone = sec.num("gone")?.toInt()
        val length = sec.num("length")?.toInt() ?: 0
        val dots = gone != null && length in 2..16 && s.w >= length * 11f && !late
        val room = s.under - footerRoom(hub, now, s)
        val fixed = big * 1.36f + s.line(13f)
        val dotted = dots && room >= fixed + 14f
        val rest = room - fixed - (if (dotted) 14f else 0f) - 8f
        val n = Fit.count(bills.map { row }, rest, 0f)
        Frame {
            Title(if (s.w < 100f) "Budget" else label, open) { if (add != null) HeadButton(R.drawable.wg_add, "Add spending", add) }
            Column(GlanceModifier.defaultWeight().fillMaxWidth().clickable(open)) {
                Text(short, style = WText.style(exactly(ctx, big), WColors.text, bold = true), maxLines = 1)
                if (under != null && room >= fixed) Muted(under, size = 13.sp, max = 1)
                if (dotted) {
                    Spacer(GlanceModifier.height(7.dp))
                    PayDots(gone!!, length)
                }
                if (n > 0) {
                    Spacer(GlanceModifier.height(8.dp))
                    Rows(bills.take(n)) { b ->
                        Row(GlanceModifier.fillMaxWidth().height(rowHeight(n, row, rest).dp), verticalAlignment = Alignment.CenterVertically) {
                            Words(b.text("name") ?: "Bill", size = 13.sp, modifier = GlanceModifier.defaultWeight())
                            if (s.w >= 170f * s.scale) {
                                Muted(day(b.text("date"))?.let { clock.day(it, today) } ?: "", max = 1)
                                Spacer(GlanceModifier.width(10.dp))
                            }
                            Words(b.text("amount") ?: "", size = 13.sp, bold = true)
                        }
                    }
                }
            }
            HubFooter(hub, now)
        }
    }
}

/** A dot for every day until payday: those gone are faint, payday is the last one.
 *  One picture: Glance takes no more than ten things in a row. */
@Composable
private fun PayDots(gone: Int, length: Int) {
    val d = LocalContext.current.resources.displayMetrics.density
    // A shape only: the colour is laid over it, so it follows the phone's light and dark.
    fun dots(n: Int, r: Float, alpha: (Int) -> Int): Bitmap = Bitmap.createBitmap((n * 11f * d).toInt(), (7 * d).toInt(), Bitmap.Config.ARGB_8888).also { pic ->
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        for (i in 0 until n) {
            paint.color = Color.argb(alpha(i), 0, 0, 0)
            Canvas(pic).drawCircle((i * 11f + 3.5f) * d, 3.5f * d, r * d, paint)
        }
    }
    Row {
        Image(ImageProvider(dots(length, 2.9f) { if (it < gone) 50 else 255 }), null, GlanceModifier.width((length * 11).dp).height(7.dp), colorFilter = androidx.glance.ColorFilter.tint(WColors.text))
        Image(ImageProvider(dots(1, 3.5f) { 255 }), null, GlanceModifier.width(11.dp).height(7.dp), colorFilter = androidx.glance.ColorFilter.tint(WColors.mark))
    }
}

/** "$1,358.20" without its cents. */
internal fun whole(money: String): String = if (money.length > 3 && money[money.length - 3] == '.') money.dropLast(3) else money

class BudgetWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = BudgetWidget()
}

// ------------------------------------------------------------------ their pictures

private fun Draw.color(hex: String?): Int = runCatching { Color.parseColor(hex) }.getOrDefault(0xFFD97757.toInt())

/** A habit's ring in its own colour: a tint inside, [part] of the edge, all of it once [done]. */
fun Draw.habit(hex: String?, part: Double, done: Boolean, px: Int): Bitmap {
    val b = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
    val c = Canvas(b)
    val col = color(hex)
    val p = Paint(Paint.ANTI_ALIAS_FLAG)
    val mid = px / 2f
    p.color = if (done) col else (col and 0xFFFFFF) or 0x2E000000
    c.drawCircle(mid, mid, mid, p)
    if (!done && part > 0) {
        val w = px * 0.09f
        p.style = Paint.Style.STROKE
        p.strokeWidth = w
        p.strokeCap = Paint.Cap.ROUND
        p.color = col
        c.drawArc(RectF(w / 2, w / 2, px - w / 2, px - w / 2), -90f, (360 * part).toFloat(), false, p)
    }
    return b
}

fun Draw.dots(colors: List<String>): Bitmap {
    val d = 15
    val step = 21
    val b = Bitmap.createBitmap(step * colors.size - (step - d), d, Bitmap.Config.ARGB_8888)
    val c = Canvas(b)
    val p = Paint(Paint.ANTI_ALIAS_FLAG)
    colors.forEachIndexed { i, hex ->
        p.color = color(hex)
        c.drawCircle(i * step + d / 2f, d / 2f, d / 2f, p)
    }
    return b
}
