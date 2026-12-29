package org.promptly.sync.widgets

import android.content.Context
import android.content.Intent
import android.provider.MediaStore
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
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.PreviewSizeMode
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ContentScale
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
import org.promptly.sync.assistant.AssistantActivity
import java.text.NumberFormat
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToLong

/*
 * The at-a-glance widgets. Each draws from the saved answer of
 * `/api/widgets/glance` ([HubStore]) in the shape its size gives it ([Space]); a
 * tap opens the page in the app it belongs to. Talk and Quick add show nothing of
 * yours and need no refresh.
 */

private fun preview(w: Int, h: Int): PreviewSizeMode = SizeMode.Responsive(setOf(DpSize(w.dp, h.dp)))

/** Room the "Updated 10:42" line takes at the bottom, when it's there. */
@Composable
internal fun footerRoom(hub: HubState, now: Long, s: Space): Float = Fit.footer(false, staleLabel(hub.fetchedAt, now, clockOf(LocalContext.current)) != null, s.scale)

// ------------------------------------------------------------------ Talk

/** One big microphone: a tap opens the assistant sheet and Talk starts from
 *  there (a tap is the only thing that starts the microphone). */
class TalkWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(110, 110)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val open = openIntent(
            Intent(ctx, AssistantActivity::class.java).putExtra(AssistantActivity.EXTRA_FROM, "widget")
                .setData(android.net.Uri.parse("promptly-widget://talk")),
        )
        Frame(action = open) {
            if (s.w >= s.h * 1.7f && s.w >= 120f) {
                val d = min(s.h, 56f)
                Row(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                    RoundIcon(R.drawable.wg_mic, "Talk to Promptly", open, size = d.dp, iconSize = (d * 0.52f).dp)
                    Spacer(GlanceModifier.width(12.dp))
                    Words(if (s.w >= 200f) "Talk to Promptly" else "Talk", size = 15.sp, bold = true)
                }
            } else {
                val named = s.h >= 84f + s.line(13f)
                val d = min(min(s.w, s.h - if (named) s.line(13f) + 8f else 0f), 96f)
                Column(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) {
                    RoundIcon(R.drawable.wg_mic, "Talk to Promptly", open, size = d.dp, iconSize = (d * 0.52f).dp)
                    if (named) {
                        Spacer(GlanceModifier.height(8.dp))
                        Words("Talk", size = 13.sp, bold = true)
                    }
                }
            }
        }
    }
}

class TalkWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TalkWidget()
}

// ------------------------------------------------------------------ Quick add

/** New note, new task, a photo (the phone's camera; backup brings it into
 *  Photos) and a voice note, one tap each: in a row, a square or a column. */
class QuickAddWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(320, 90)

    private class Quick(val icon: Int, val label: String, val action: Action)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val all = listOf(
            Quick(R.drawable.wg_note, "Note", openIntent(quickNote(ctx, list = false))),
            Quick(R.drawable.wg_task, "Task", openIntent(quickTask(ctx, null))),
            Quick(R.drawable.wg_camera, "Photo", openIntent(Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA))),
            Quick(R.drawable.wg_mic, "Voice note", openIntent(voiceNote(ctx))),
        )
        // The arrangement with the biggest buttons; too small for four: the note and the task, or one.
        val (cols, rows) = listOf(4 to 1, 2 to 2, 1 to 4, 2 to 1, 1 to 2, 1 to 1).firstOrNull { (c, r) -> min(s.w / c, s.h / r) >= 44f && (c * r < 4 || bigger(s, c, r)) } ?: (1 to 1)
        val cellW = s.w / cols
        val cellH = s.h / rows
        val named = cellH >= 44f + s.line(11f) + 6f && cellW >= 56f
        val d = min(cellW - 8f, cellH - 6f - if (named) s.line(11f) + 4f else 0f).coerceIn(34f, 60f)
        Frame {
            Column(GlanceModifier.fillMaxSize()) {
                for (row in all.take(cols * rows).chunked(cols)) {
                    Row(GlanceModifier.fillMaxWidth().defaultWeight(), verticalAlignment = Alignment.CenterVertically) {
                        for (q in row) Column(GlanceModifier.defaultWeight().clickable(q.action), horizontalAlignment = Alignment.CenterHorizontally) {
                            RoundIcon(q.icon, q.label, q.action, size = d.dp, iconSize = (d * 0.5f).dp)
                            if (named) {
                                Spacer(GlanceModifier.height(4.dp))
                                Text(q.label, style = WText.style(11.sp).copy(textAlign = TextAlign.Center), maxLines = 1)
                            }
                        }
                    }
                }
            }
        }
    }

    /** Of the ways to show all four, is this the one with the most room each? */
    private fun bigger(s: Space, c: Int, r: Int): Boolean = listOf(4 to 1, 2 to 2, 1 to 4).all { (c2, r2) -> min(s.w / c, s.h / r) >= min(s.w / c2, s.h / r2) }
}

class QuickAddWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = QuickAddWidget()
}

// ------------------------------------------------------------------ Today

/** The day at a glance: the weather, what's next and when to leave, what comes
 *  after it, tasks due, birthdays, and "Read me my day". */
class TodayWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(320, 200)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val open = openPage(ctx, Open.PROMPTLY, "/today")
        val t = hub.section("today") ?: return Frame {
            if (hub.fetchedAt == 0L) Note(R.drawable.wg_day, "Getting your day…", null, open)
            else Note(R.drawable.wg_day, "Nothing from Today yet", "Tap to open it.", open)
        }
        val next = t.optJSONObject("next")
        val due = t.intOr("tasks_due")
        val late = t.intOr("tasks_overdue")
        val tasks = listOfNotNull(
            if (due > 0) "$due task${if (due == 1) "" else "s"} due" else null,
            if (late > 0) "$late overdue" else null,
        ).joinToString(" · ")
        val leave = next?.text("leave_by")?.let { "Leave by $it" + (next.num("minutes")?.takeIf { s.w >= 190f }?.let { m -> " · ${m.toInt()} min drive" } ?: "") }
        val nextLine = next?.let { "${it.text("time") ?: ""}  ${it.text("title") ?: "Event"}".trim() }
        val read: @Composable () -> Unit = { HeadButton(R.drawable.wg_speaker, "Read me my day", openIntent(Intent(ctx, ReadDayActivity::class.java))) }
        if (s.small) {
            val n = due + late
            return Small(
                s, R.drawable.wg_day,
                value = next?.text("time") ?: if (n > 0) "$n" else null,
                label = next?.let { it.text("title") ?: "Event" } ?: if (n > 0) (if (n == 1) "task" else "tasks") else "Nothing else on",
                title = nextLine ?: if (n > 0) tasks else "Nothing else on today",
                sub = leave ?: tasks.takeIf { next != null && it.isNotEmpty() } ?: t.text("weather"),
                action = open, end = read,
            )
        }
        val f = Forecast.parse(hub.section("weather"))
        val sky = f?.current(now)
        val bdays = t.optJSONArray("birthdays").strings()
        val later = t.optJSONArray("later").objects()
        val soft = s.line(12f)
        val room = s.under - footerRoom(hub, now, s)
        Frame {
            val hello = t.text("greeting")?.takeIf { Fit.lines(it, 14f, s.w - 40f, 2, s.scale) == 1 } ?: "Today"
            Title(hello, open, read)
            Column(GlanceModifier.defaultWeight().fillMaxWidth().clickable(open)) {
                Fitted(
                    listOf(
                        if (f != null && sky != null) Part(maxOf(soft, 20f), 3) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Forecast.icon(sky.sky, sky.night, false), 20.dp, tint = null)
                                Spacer(GlanceModifier.width(6.dp))
                                Muted("${sky.temp}° · " + (f.ahead(now) { hourLabel(ctx, it) } ?: if (sky.night) sky.sky.nightWord else sky.sky.word), max = 1)
                            }
                        } else t.text("weather")?.let { w -> Part(soft, 3) { Muted(w, max = 1) } },
                        Part(s.line(15f) + (if (leave != null) soft else 0f), 0) {
                            Column {
                                if (nextLine != null) Words(nextLine, size = 15.sp, bold = true) else Words("Nothing else on today", size = 15.sp, bold = true)
                                if (leave != null) Muted(leave, max = 1)
                            }
                        },
                        *later.mapIndexed { i, e ->
                            Part(s.line(13f), 5 + i) { Words("${e.text("time") ?: ""}  ${e.text("title") ?: "Event"}".trim(), size = 13.sp) }
                        }.take(4).toTypedArray(),
                        if (tasks.isNotEmpty()) Part(s.line(13f), 1) {
                            Words(tasks, size = 13.sp, color = if (late > 0) WColors.late else WColors.text, modifier = GlanceModifier.clickable(openPage(ctx, Open.TASKS, "/apps/tasks")))
                        } else null,
                        if (bdays.isNotEmpty()) Part(s.line(13f), 2) { Words("🎂 " + bdays.joinToString(", ") + if (bdays.size == 1) "'s birthday" else "' birthdays", size = 13.sp) } else null,
                        // A tall one has room for the day's sky too.
                        if (f != null && s.w >= 190f) hourRowHeight(s.scale).let { h -> Part(h, 9) { HourRow(f, now, s.w, WeatherInk(false)) } } else null,
                    ),
                    room,
                )
            }
            HubFooter(hub, now)
        }
    }
}

class TodayWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TodayWidget()
}

// ------------------------------------------------------------------ Macros

/** The usual meal for about now, as the widget shows it: to log, or just logged. */
data class MealTap(val name: String, val sub: String, val undo: Boolean, val key: String?, val group: String?, val kcal: Double)

object MealLogic {
    /** How long a suggestion stays when the phone hears nothing: lunch isn't still "about now" at five. */
    const val FRESH_MS = 2 * 60 * 60 * 1000L
    /** How long "In, today" and its Undo stay after a tap. */
    const val UNDO_MS = 10 * 60 * 1000L

    /** Tapped here and not sent yet. */
    fun waiting(ops: List<Op>): Op? = ops.lastOrNull { it.type == Op.MEAL && it.body.has("key") }

    fun undoing(ops: List<Op>): Op? = ops.lastOrNull { it.type == Op.MEAL && it.body.has("undo") }

    fun tap(hub: HubState, ops: List<Op>, now: Long): MealTap? {
        waiting(ops)?.let { return MealTap(it.label, "In, today", true, it.body.optString("key"), null, it.body.optDouble("kcal", 0.0)) }
        val logged = hub.section("macros_logged")
        if (logged != null && undoing(ops) == null && now - logged.optLong("at") < UNDO_MS) {
            return MealTap(logged.optString("name"), "In, today", true, null, logged.text("group"), logged.optDouble("kcal", 0.0))
        }
        val u = hub.section("macros")?.optJSONObject("usual") ?: return null
        val name = u.text("name") ?: return null
        if (now - hub.fetchedAt > FRESH_MS) return null
        val kcal = u.num("kcal") ?: 0.0
        val about = if (u.optBoolean("guess")) "about " else ""
        return MealTap(name, "${u.text("why") ?: "Your usual"}, $about${NumberFormat.getIntegerInstance().format(kcal.roundToLong())}", false, u.text("key"), null, kcal)
    }

    /** What was tapped here counts in the numbers at once, before the server has heard. */
    fun more(ops: List<Op>): Double = (waiting(ops)?.body?.optDouble("kcal", 0.0) ?: 0.0) - (undoing(ops)?.body?.optDouble("kcal", 0.0) ?: 0.0)
}

/** Calories and protein today as two rings, one in the other, what's left of
 *  each, "Log food" into Ask, and the usual meal for this time: a tap logs it
 *  without opening anything, another takes it back. */
class MacrosWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(240, 160)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val m = hub.section("macros")
        val url = m?.text("url") ?: "/apps"
        val open = openPage(ctx, Open.MEALS, url)
        if (m == null) return Frame {
            if (hub.fetchedAt == 0L) Note(R.drawable.wg_food, "Getting today's numbers…", null, open)
            else Note(R.drawable.wg_food, "Nothing to count yet", "Set your targets in P Macros to see what's left today.", open)
        }
        val state = LocalWidgetState.current
        val meal = MealLogic.tap(hub, state.ops, now)
        val kcal = ((m.num("kcal") ?: 0.0) + MealLogic.more(state.ops)).coerceAtLeast(0.0)
        val protein = m.num("protein") ?: 0.0
        val kcalTarget = m.num("kcal_target")
        val proteinTarget = m.num("protein_target")
        val add: @Composable () -> Unit = { HeadButton(R.drawable.wg_add, "Log food", openPage(ctx, Open.MEALS, m.text("ask_url") ?: url)) }
        fun part(v: Double, t: Double?) = if (t != null && t > 0) v / t else 0.0
        val rings: @Composable (Float) -> Unit = { d ->
            Image(ImageProvider(Draw.rings(part(kcal, kcalTarget), part(protein, proteinTarget), (d * 3).toInt().coerceIn(96, 480))), contentDescription = null, modifier = GlanceModifier.size(d.dp))
        }
        val kcalSaid = said(kcal, kcalTarget, "calories")
        val proteinSaid = said(protein, proteinTarget, "g protein")
        if (s.small) return Small(
            s, R.drawable.wg_food,
            value = fmt((if (kcalTarget != null) abs(kcalTarget - kcal) else kcal)),
            label = kcalSaid.substringAfter(' '), title = kcalSaid, sub = proteinSaid, action = open, picture = rings, end = add,
        )
        val stat = s.line(14f) + s.line(12f)
        val wide = s.w >= 180f
        val notice = state.notices.lastOrNull { it.area == "macros" }
        // The usual meal has its own line when there's height for it and the rings.
        val line = meal != null && s.w >= 140f && s.h >= (if (wide) 120f else 170f)
        val used = (if (line) MEAL_ROW else 0f) + (if (notice != null) Fit.footer(true, false, s.scale) else 0f)
        val under = s.under - used
        Frame {
            if (wide) {
                Title("Macros", open, add)
                // The rings give way to the words beside them, down to a size that still reads.
                val words = maxOf(kcalSaid.length, proteinSaid.length) * 14f * 0.53f * s.scale + 30f
                val d = min(min(under, s.w * 0.42f), maxOf(s.w - words, 72f)).coerceIn(30f, 150f)
                val room = s.w - d - 30f
                fun short(of: String?) = of?.let { if (it.length * 12f * 0.52f * s.scale <= room) it else it.removeSuffix(" eaten").removeSuffix(" g") }
                Row(GlanceModifier.defaultWeight().fillMaxWidth().clickable(open), verticalAlignment = Alignment.CenterVertically) {
                    rings(d)
                    Spacer(GlanceModifier.width(16.dp))
                    Column(GlanceModifier.defaultWeight()) {
                        Stat(kcalSaid, short(of(kcal, kcalTarget, "eaten")), WColors.mark, under >= stat * 2 + 8f)
                        Spacer(GlanceModifier.height(if (under >= stat * 2 + 30f) 12.dp else 4.dp))
                        Stat(proteinSaid, short(of(protein, proteinTarget, "g eaten")), Draw.SECOND, under >= stat * 2 + 8f)
                    }
                }
            } else if (s.w < 100f) {
                // One place wide: the ring over its number.
                rings(s.w.coerceAtMost(s.h - s.line(24f) - s.line(12f) - 44f))
                Column(GlanceModifier.defaultWeight().fillMaxWidth().padding(top = 8.dp).clickable(open)) {
                    Text(kcalSaid.substringBefore(' '), style = WText.style(exactly(ctx, min(24f, s.w / 3.2f)), bold = true), maxLines = 1)
                    Muted(kcalSaid.substringAfter(' '), max = 1)
                }
                add()
            } else {
                val tall = s.h - used
                val both = tall >= 60f + stat + s.line(14f)
                val lines = s.line(14f) + s.line(12f)
                Row(GlanceModifier.defaultWeight().fillMaxWidth().clickable(open), verticalAlignment = Alignment.Top) {
                    rings(min(tall - lines - 8f, s.w - 42f).coerceIn(36f, 130f))
                    Spacer(GlanceModifier.defaultWeight())
                    add()
                }
                Column(GlanceModifier.fillMaxWidth().clickable(open)) {
                    Words(kcalSaid, bold = true)
                    if (both || tall >= 36f + lines) Muted(proteinSaid, max = 1)
                }
            }
            if (line && meal != null) MealRow(meal, m.text("file_id"), open)
            if (notice != null) Footer(notice, null)
        }
    }

    /** "Chicken wrap, your usual lunch" and its plus; just logged: "In, today" and Undo. */
    @Composable
    private fun MealRow(meal: MealTap, file: String?, open: Action) {
        val tap = if (file == null) open else actionRunCallback<TapMeal>(
            actionParametersOf(
                TapMeal.FILE to file, TapMeal.KEY to (meal.key ?: ""), TapMeal.GROUP to (meal.group ?: ""),
                TapMeal.UNDO to meal.undo, TapMeal.NAME to meal.name, TapMeal.KCAL to meal.kcal,
            ),
        )
        val label = if (meal.undo) "Undo: ${meal.name}, in today" else "I had it: ${meal.name}, today"
        Row(GlanceModifier.fillMaxWidth().height(MEAL_ROW.dp).padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(GlanceModifier.defaultWeight().clickable(open)) {
                Words(meal.name, size = 13.sp, bold = true)
                Muted(meal.sub, max = 1)
            }
            Spacer(GlanceModifier.width(8.dp))
            HeadButton(if (meal.undo) R.drawable.wg_undo else R.drawable.wg_add, label, tap)
        }
    }

    /** "960 calories left" next to its ring's colour, and what that's out of. */
    @Composable
    private fun Stat(words: String, of: String?, color: androidx.glance.unit.ColorProvider, more: Boolean) {
        Row(verticalAlignment = Alignment.Top) {
            Box(GlanceModifier.padding(top = 5.dp)) { Dot(color) }
            Spacer(GlanceModifier.width(8.dp))
            Column {
                Words(words, bold = true)
                if (more && of != null) Muted(of, max = 1)
            }
        }
    }

    private fun fmt(v: Double) = NumberFormat.getIntegerInstance().format(v.roundToLong())

    private fun of(v: Double, target: Double?, what: String): String? = if (target == null || target <= 0) null else "${fmt(v)} of ${fmt(target)} $what"

    private fun said(value: Double, target: Double?, unit: String): String {
        val left = target?.takeIf { it > 0 }?.let { it - value } ?: return "${fmt(value)} $unit"
        return if (left >= 0) "${fmt(left)} $unit left" else "${fmt(abs(left))} $unit over"
    }
}

private const val MEAL_ROW = 46f

class MacrosWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = MacrosWidget()
}

/** The usual meal on the Macros widget, tapped: in today at once, sent after the
 *  moment in which a second tap takes it back; after that the tap undoes it. */
class TapMeal : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val file = parameters[FILE] ?: return
        WidgetStore.tapMeal(
            context, file, parameters[KEY].orEmpty(), parameters[GROUP].orEmpty(), parameters[UNDO] ?: false,
            parameters[NAME].orEmpty(), parameters[KCAL] ?: 0.0, System.currentTimeMillis(),
        )
        Widgets.redraw(context)
        WidgetSync.now(context, delayMs = WidgetStore.STRUCK_MS + 1_000)
    }

    companion object {
        val FILE = ActionParameters.Key<String>("file")
        val KEY = ActionParameters.Key<String>("key")
        val GROUP = ActionParameters.Key<String>("group")
        val UNDO = ActionParameters.Key<Boolean>("undo")
        val NAME = ActionParameters.Key<String>("name")
        val KCAL = ActionParameters.Key<Double>("kcal")
    }
}

// ------------------------------------------------------------------ Rooms and Porch

/** Unread messages (who from, never what was said) and the newest Porch photo. */
class SocialWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(320, 160)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val sec = hub.section("social")
        val rooms = sec?.optJSONObject("rooms")
        val porch = sec?.optJSONObject("porch")
        val unread = rooms?.intOr("unread") ?: 0
        val new = porch?.intOr("new") ?: 0
        val openRooms = openPage(ctx, Open.ROOMS, "/rooms")
        val openPorch = openPage(ctx, Open.PORCH, porch?.text("url") ?: "/porch")
        if (sec == null) return Frame {
            if (hub.fetchedAt == 0L) Note(R.drawable.wg_chat, "Getting your messages…", null, openRooms) else Note(R.drawable.wg_chat, "No messages yet", "Tap to open P Rooms.", openRooms)
        }
        val items = rooms?.optJSONArray("items").objects()
        val fromPorch = "$new new" + (porch?.optJSONArray("from").strings().firstOrNull()?.let { " from $it" } ?: "")
        if (s.small) {
            val messages = if (unread == 1) "1 new message" else "$unread new messages"
            return if (unread == 0 && new > 0) Small(s, R.drawable.wg_people, "$new", "new on Porch", "$fromPorch on Porch", null, openPorch)
            else if (unread == 0) Small(s, R.drawable.wg_chat, null, "All caught up", "All caught up", "Nothing new on Rooms or Porch", openRooms)
            else Small(s, R.drawable.wg_chat, "$unread", messages.substringAfter(' '), messages, items.mapNotNull { it.text("name") }.joinToString(", "), openRooms)
        }
        val pic = hub.porch
        val foot = footerRoom(hub, now, s)
        // Side by side with the width for it; else Porch is a line under the messages.
        val sideways = s.w >= 230f
        val porchLine = !sideways && new > 0
        val row = s.line(14f) + 10f
        Frame {
            Row(GlanceModifier.defaultWeight().fillMaxWidth()) {
                Column(GlanceModifier.defaultWeight().fillMaxHeight()) {
                    Title("Rooms", openRooms) { Badge(unread) }
                    if (unread == 0) Muted("You're all caught up")
                    else {
                        val room = s.under - foot - if (porchLine) row + 6f else 0f
                        val (n, more) = Fit.list(items.map { row }, room, s.scale)
                        for (r in items.take(n)) {
                            Row(
                                GlanceModifier.fillMaxWidth().height(rowHeight(n, row, room - if (more) Fit.more(s.scale) else 0f).dp).clickable(openPage(ctx, Open.ROOMS, r.text("url") ?: "/rooms")),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Words(r.text("name") ?: "Message", modifier = GlanceModifier.defaultWeight())
                                Muted("${r.intOr("unread")}", size = 13.sp, max = 1)
                            }
                        }
                        if (more) MoreLine("${items.size - n} more", openRooms)
                    }
                }
                if (sideways) {
                    Spacer(GlanceModifier.width(18.dp))
                    Column(GlanceModifier.defaultWeight().fillMaxHeight().clickable(openPorch)) {
                        Title("Porch", openPorch) { Badge(new) }
                        if (pic != null && new > 0) {
                            Image(
                                ImageProvider(pic), contentDescription = "Newest Porch post",
                                modifier = GlanceModifier.fillMaxWidth().defaultWeight().cornerRadius(14.dp), contentScale = ContentScale.Crop,
                            )
                            Spacer(GlanceModifier.height(4.dp))
                        }
                        Muted(if (new == 0) "Nothing new" else fromPorch, max = if (pic == null) 3 else 1)
                    }
                }
            }
            if (porchLine) Row(GlanceModifier.fillMaxWidth().padding(top = 6.dp).clickable(openPorch), verticalAlignment = Alignment.CenterVertically) {
                Icon(R.drawable.wg_people, 16.dp)
                Spacer(GlanceModifier.width(6.dp))
                Words(fromPorch + if (s.w >= 170f) " on Porch" else "", size = 12.sp)
            }
            HubFooter(hub, now)
        }
    }
}

@Composable
fun Badge(n: Int) {
    if (n <= 0) return
    Box(GlanceModifier.shape(WColors.fill, 100.dp).padding(horizontal = 7.dp, vertical = 2.dp), contentAlignment = Alignment.Center) {
        Text(if (n > 99) "99+" else n.toString(), style = WText.style(11.sp, WColors.onFill, bold = true), maxLines = 1)
    }
}

class SocialWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = SocialWidget()
}

// ------------------------------------------------------------------ P Maps

/** Home and Work in today's traffic, and when to leave for the next event. */
class MapsWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(240, 170)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val m = hub.section("maps")
        val open = openPage(ctx, Open.MAPS, "/maps")
        val places = m?.optJSONArray("places").objects()
        val next = m?.optJSONObject("next")
        if (places.isEmpty() && next == null) return Frame {
            if (hub.fetchedAt == 0L) Note(R.drawable.wg_car, "Getting drive times…", null, open)
            else Note(R.drawable.wg_car, "Where's home?", "Save Home and Work in P Maps to see how long the drive is.", open)
        }
        fun time(p: JSONObject) = when {
            p.optBoolean("here") -> "You're here"
            else -> p.num("minutes")?.let { minutesLabel(it.toLong()) } ?: "—"
        }
        fun icon(p: JSONObject) = if (p.text("kind") == "work") R.drawable.wg_work else R.drawable.wg_home
        val leave = next?.let { "Leave by ${it.text("leave_by_label") ?: "—"}" + (it.num("minutes")?.takeIf { s.w >= 190f }?.let { n -> " · ${minutesLabel(n.toLong())}" } ?: "") }
        if (s.small) {
            // The one you'd drive to: not where you are.
            val p = places.firstOrNull { !it.optBoolean("here") && it.num("minutes") != null }
            val go = openPage(ctx, Open.MAPS, p?.text("url") ?: "/maps")
            val other = places.firstOrNull { it !== p && it.num("minutes") != null }
            return if (p != null) Small(
                s, icon(p), if (s.tiny) "${p.num("minutes")!!.toInt()}" else time(p), "to ${p.text("name")}", "${time(p)} to ${p.text("name")}",
                leave?.let { "$it to ${next.text("title")}" } ?: other?.let { "${time(it)} to ${it.text("name")}" } ?: if (p.optBoolean("traffic")) "In traffic now" else null, go,
            ) else Small(s, R.drawable.wg_car, next?.text("leave_by_label"), "leave for ${next?.text("title") ?: "the next one"}", next?.text("title") ?: "P Maps", leave, open)
        }
        val row = maxOf(s.line(14f), 24f) + 10f
        val nextH = if (next != null) s.line(14f) + s.line(12f) + 13f else 0f
        val room = s.under - footerRoom(hub, now, s)
        val showNext = next != null && room >= nextH + row * places.size.coerceAtMost(1)
        val n = Fit.count(places.map { row }, room - if (showNext) nextH else 0f, 0f)
        val tall = rowHeight(n, row, room - if (showNext) nextH else 0f)
        Frame {
            Title("P Maps", open)
            Column(GlanceModifier.defaultWeight().fillMaxWidth()) {
                for (p in places.take(n)) {
                    Row(
                        GlanceModifier.fillMaxWidth().height(tall.dp).clickable(openPage(ctx, Open.MAPS, p.text("url") ?: "/maps"))
                            .semantics { contentDescription = "Drive to ${p.text("name")}, ${time(p)}${if (p.optBoolean("traffic")) " in traffic" else ""}" },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(icon(p), 20.dp)
                        Spacer(GlanceModifier.width(10.dp))
                        Column(GlanceModifier.defaultWeight()) {
                            // Its picture says which one it is where the name has no room.
                            if (s.w >= 34f + 100f * s.scale) Words(p.text("name") ?: "")
                            if (p.optBoolean("traffic") && s.w >= 34f + 100f * s.scale && tall >= s.line(14f) + s.line(12f)) Muted("In traffic", max = 1)
                        }
                        Words(time(p), bold = true, color = if (p.optBoolean("here")) WColors.muted else WColors.text)
                    }
                }
                if (showNext) {
                    if (n > 0) {
                        Spacer(GlanceModifier.height(4.dp))
                        Divider()
                        Spacer(GlanceModifier.height(8.dp))
                    }
                    Column(GlanceModifier.fillMaxWidth().clickable(openPage(ctx, Open.MAPS, next!!.text("url") ?: "/maps"))) {
                        Words(next.text("title") ?: "Next event", bold = true)
                        Words(leave ?: "", size = 12.sp, color = if (next.optBoolean("soon")) WColors.late else WColors.muted)
                    }
                }
            }
            HubFooter(hub, now)
        }
    }
}

class MapsWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = MapsWidget()
}

// ------------------------------------------------------------------ Who's on their way

/** People sharing a trip with you, and how long until they get there
 *  (worked out on the phone from their arrival time, so it counts down). */
class OnTheWayWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(240, 130)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val trips = hub.list("trips")
        val clock = clockOf(ctx)
        val open = openPage(ctx, Open.MAPS, "/maps")
        if (trips.isEmpty()) return Frame {
            Note(R.drawable.wg_car, "Nobody's on their way", "When someone shares a trip with you, it shows here.", open)
        }
        fun at(iso: String?): String? = runCatching { clock.time(java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli()) }.getOrNull()
        fun name(t: JSONObject) = t.text("name") ?: "Someone"
        fun where(t: JSONObject) = name(t) + (t.text("destination")?.takeIf { s.w >= 170f || s.small }?.let { " → $it" } ?: "")
        fun left(t: JSONObject): String {
            val m = minutesUntil(t.text("eta"), now)
            return when {
                // Their phone has gone quiet: the arrival time is from before it did.
                t.text("state") == "stale" -> "Phone hasn't checked in since ${at(t.text("seen")) ?: "a while ago"}"
                m == null -> "On the way"
                m <= 1 -> "Arriving now"
                s.w < 100f && !s.small -> minutesLabel(m)
                else -> "${minutesLabel(m)} away" + (at(t.text("eta"))?.takeIf { s.w >= 190f }?.let { " · arrives $it" } ?: "")
            }
        }
        val circle: @Composable (JSONObject, Float) -> Unit = { t, d -> PersonCircle(t.text("user_id") ?: name(t), name(t), d.toInt()) }
        if (s.small) {
            val t = trips.first()
            val m = minutesUntil(t.text("eta"), now)?.takeIf { t.text("state") != "stale" }
            return Small(
                s, R.drawable.wg_car, m?.let { if (it <= 1) "Now" else if (s.tiny) "$it" else minutesLabel(it) }, if (m != null) name(t) else where(t),
                where(t), left(t), open, picture = { d -> circle(t, d) },
            )
        }
        val row = maxOf(s.line(14f) + s.line(12f), 38f) + 8f
        val room = s.under - footerRoom(hub, now, s)
        val more = Fit.more(s.scale)
        val n = Fit.count(trips.map { row }, room, more).coerceAtLeast(1)
        Frame {
            Title(if (s.w < 100f) "Coming" else "On their way", open)
            Column(GlanceModifier.defaultWeight().fillMaxWidth()) {
                for (t in trips.take(n)) {
                    Row(GlanceModifier.fillMaxWidth().height(rowHeight(n, row, room - if (trips.size > n) more else 0f).dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
                        val d = if (s.w < 100f) 24f else 36f
                        circle(t, d)
                        Spacer(GlanceModifier.width((d / 4).dp))
                        Column(GlanceModifier.defaultWeight()) {
                            Words(where(t), bold = true)
                            Muted(left(t), max = if (t.text("state") == "stale" && row >= 60f) 2 else 1)
                        }
                    }
                }
                if (trips.size > n) MoreLine("${trips.size - n} more", open)
            }
            HubFooter(hub, now)
        }
    }
}

class OnTheWayWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = OnTheWayWidget()
}

/** A person as a coloured circle with their initials. */
@Composable
fun PersonCircle(id: String, name: String, sizeDp: Int) {
    val c = WColors.fixed(String.format("#%06X", personColor(id) and 0xFFFFFF))
    Box(GlanceModifier.size(sizeDp.dp).shape(c, 100.dp), contentAlignment = Alignment.Center) {
        Text(initials(name), style = WText.style(exactly(LocalContext.current, sizeDp * 0.38f), WColors.onColor, bold = true), maxLines = 1)
    }
}

// ------------------------------------------------------------------ Health

/** Your weight and its line over the last weeks, "Log weight", and the next workout. */
class HealthWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(240, 170)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val h = hub.section("health")
        val url = h?.text("url") ?: "/apps"
        val open = openPage(ctx, Open.HEALTH, url)
        if (h == null) return Frame {
            if (hub.fetchedAt == 0L) Note(R.drawable.wg_health, "Getting your numbers…", null, open)
            else Note(R.drawable.wg_health, "No numbers yet", "Log your weight in P Health to see the trend here.", open)
        }
        val weight = h.text("weight")
        val change = h.text("change")
        val series = h.optJSONArray("series")?.let { a -> (0 until a.length()).map { if (a.isNull(it)) null else a.optDouble(it) } }.orEmpty()
        val workout = h.optJSONObject("workout")
        val next = workout?.let { w -> "${w.text("name") ?: "Workout"}" + listOfNotNull(dayWord(w.text("date"), now), w.text("time")?.let { clockTime(ctx, it) }).joinToString(" ").let { if (it.isEmpty()) "" else " · $it" } }
        val openWorkout = openPage(ctx, Open.WORKOUT, workout?.text("url") ?: "/apps")
        val add: @Composable () -> Unit = { HeadButton(R.drawable.wg_add, "Log weight", open) }
        if (s.small) return if (weight == null && next != null) Small(s, R.drawable.wg_health, null, next, next, "Next workout", openWorkout)
        else Small(
            s, R.drawable.wg_health, if (s.tiny) weight?.substringBefore(' ') else weight, change ?: "weight",
            listOfNotNull(weight ?: "Health", change).joinToString("  "), next?.let { "Next: $it" }, open, end = add,
        )
        val room = s.under
        val big = min(34f, s.w / 5.5f).coerceAtLeast(20f)
        val hero = big * 1.34f
        val workoutH = if (next != null) s.line(12f) + 8f else 0f
        val line = (room - hero - workoutH - 6f).coerceAtMost(200f)
        Frame {
            Title("Health", open, add)
            Column(GlanceModifier.defaultWeight().fillMaxWidth().clickable(open)) {
                if (weight != null) Row(verticalAlignment = Alignment.Bottom) {
                    Text(weight, style = WText.style(exactly(ctx, big), bold = true), maxLines = 1)
                    if (change != null && s.w >= weight.length * big * 0.55f + change.length * 7.5f * s.scale + 8f) {
                        Spacer(GlanceModifier.width(8.dp))
                        Muted(change, max = 1, modifier = GlanceModifier.padding(bottom = (big * 0.18f).dp))
                    }
                }
                if (line >= 24f) Draw.trend(series, (s.w * 3).toInt().coerceIn(120, 1200), (line * 3).toInt().coerceIn(60, 420))?.let { bmp ->
                    Image(ImageProvider(bmp), contentDescription = "Weight over the last weeks", modifier = GlanceModifier.fillMaxWidth().height(line.dp), contentScale = ContentScale.FillBounds)
                }
            }
            if (next != null && room >= hero + workoutH) Row(GlanceModifier.fillMaxWidth().padding(top = 8.dp).clickable(openWorkout), verticalAlignment = Alignment.CenterVertically) {
                Dot(WColors.mark, 6.dp)
                Spacer(GlanceModifier.width(8.dp))
                Words(next, size = 12.sp)
            }
        }
    }

    /** "17:30" as this phone's clock says it. */
    private fun clockTime(ctx: android.content.Context, t: String): String = runCatching {
        java.time.LocalTime.parse(t).atDate(java.time.LocalDate.now()).atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli().let { clockOf(ctx).time(it) }
    }.getOrDefault(t)

    private fun dayWord(date: String?, now: Long): String? {
        val d = runCatching { java.time.LocalDate.parse(date) }.getOrNull() ?: return null
        val today = java.time.Instant.ofEpochMilli(now).atZone(java.time.ZoneId.systemDefault()).toLocalDate()
        return when (java.time.temporal.ChronoUnit.DAYS.between(today, d)) {
            0L -> "today"
            1L -> "tomorrow"
            else -> d.dayOfWeek.getDisplayName(java.time.format.TextStyle.SHORT, java.util.Locale.getDefault())
        }
    }
}

class HealthWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = HealthWidget()
}

// ------------------------------------------------------------------ Mail

/** How many unread, and who the latest are from. */
class MailWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode = preview(240, 180)

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val m = hub.section("mail")
        val open = openPage(ctx, Open.MAIL, "/mail")
        val unread = m?.intOr("unread") ?: 0
        val items = m?.optJSONArray("items").objects()
        if (m == null) return Frame {
            if (hub.fetchedAt == 0L) Note(R.drawable.wg_mail, "Getting your mail…", null, open) else Note(R.drawable.wg_mail, "No mailbox yet", "Add a mailbox in P Mail to see it here.", open)
        }
        if (s.small) {
            val first = items.firstOrNull()?.let { "${it.text("from") ?: "Someone"}: ${it.text("subject") ?: ""}" }
            return if (unread == 0) Small(s, R.drawable.wg_mail, null, "No unread mail", "No unread mail", null, open)
            else Small(s, R.drawable.wg_mail, if (unread > 999) "999+" else "$unread", "unread", "$unread unread", first, open)
        }
        if (unread == 0) return Frame { Note(R.drawable.wg_mail, "No unread mail", null, open) }
        val row = s.line(14f) + s.line(12f) + 8f
        val room = s.under - footerRoom(hub, now, s)
        // The badge says how many there are; the "more" line only when there's room to
        // spare (there can be more unread than the server sends lines for).
        val n = Fit.count(items.map { row }, room, 0f)
        val more = unread > n && row * n + Fit.more(s.scale) <= room
        Frame {
            Title("Mail", open) { Badge(unread) }
            Column(GlanceModifier.defaultWeight().fillMaxWidth()) {
                for (it in items.take(n)) {
                    Column(
                        GlanceModifier.fillMaxWidth().height(rowHeight(n, row, room - if (more) Fit.more(s.scale) else 0f).dp).clickable(openPage(ctx, Open.MAIL, it.text("url") ?: "/mail")),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Words(it.text("from") ?: "Someone", bold = true)
                        Muted(it.text("subject") ?: "", max = 1)
                    }
                }
                if (more) MoreLine("${unread - n} more", open)
            }
            HubFooter(hub, now)
        }
    }
}

class MailWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = MailWidget()
}
