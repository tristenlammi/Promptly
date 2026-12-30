package org.promptly.sync.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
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
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.Text
import org.json.JSONArray
import org.json.JSONObject
import org.promptly.sync.R
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.util.UUID

/*
 * Suggestions: what Promptly noticed in your email and contacts, as on Today, each
 * answered in one tap. One when the widget is small, up to five when it's tall. Drawn
 * from the `suggestions` section of `/api/widgets/glance` ([HubStore]) with what was
 * pressed on this phone laid over it, so an answered one goes at once, also with no
 * signal. A press is an outbox change ([Op.SUGGEST]) like a ticked habit.
 */

/** A suggestion answered here just now. [place]: where it stood in the list, so that what
 *  was done and its Undo take exactly that place. */
data class Said(val id: String, val item: JSONObject, val what: String, val at: Long, val place: Int, val undo: Boolean = true)

/** One line of the widget: a suggestion; one just answered ([said]); or, when the server
 *  said no to one that's gone since, only why ([notice]). */
data class SuggestRow(
    val id: String, val title: String, val why: String, val task: Boolean, val url: String,
    /** [why] without how Promptly knows, where there's no room for all of it. */
    val short: String = why,
    val said: String? = null, val done: Boolean = false, val undo: Boolean = false, val wrong: Boolean = false, val notice: String? = null,
)

/** The words, worked out from what the server sent (pure, tested). */
object SuggestWords {
    /** "Friday, 7:00 pm, from Kate's email": when it is, and how Promptly knows (as on Today). */
    fun because(item: JSONObject, today: LocalDate, clock: Clock, short: Boolean = false): String {
        val task = item.optString("kind") == "task"
        val day = date(item.text("day"))
        val whenDay = day?.let { dayName(it, today, clock) }?.let { if (task) "Due " + it.replaceFirst("To", "to") else it }
        val time = item.text("time")?.let { runCatching { clock.time(LocalTime.parse(it)) }.getOrNull() }
        val nights = if (task || day == null) 0 else date(item.text("end"))?.let { ChronoUnit.DAYS.between(day, it) } ?: 0
        val from = item.text("from")
        val how = if (item.optString("about") == "birthday") "birthday" else if (from != null) "from $from's email" else "from an email"
        return listOfNotNull(
            whenDay, time, if (nights > 0) "$nights night${if (nights == 1L) "" else "s"}" else null, if (task) item.text("note") else null, how.takeIf { !short },
        ).joinToString(", ")
    }

    /** "Today", "Tomorrow", "Friday", "Fri 15 Jan". */
    fun dayName(d: LocalDate, today: LocalDate, clock: Clock): String = when (ChronoUnit.DAYS.between(today, d)) {
        0L -> "Today"
        1L -> "Tomorrow"
        in 2L..6L -> d.dayOfWeek.getDisplayName(TextStyle.FULL, clock.locale)
        else -> DateTimeFormatter.ofPattern("EEE d MMM", clock.locale).format(d)
    }

    fun done(what: String, task: Boolean): String = if (what == "dismiss") "Put away" else if (task) "Added to Tasks" else "Added to your calendar"

    /** The server said no: what didn't happen, and why in its own words when it gave any. */
    fun refused(what: String, title: String, reason: String?): String {
        val why = reason?.trim()?.takeIf { it.isNotEmpty() && !it.startsWith("The server refused it") }?.let { it.trimEnd('.') + "." } ?: "Try again."
        return when (what) {
            "accept" -> "Couldn't add “$title”. $why"
            "dismiss" -> "Couldn't put “$title” away. $why"
            else -> "Couldn't undo “$title”. $why"
        }
    }

    /** The same under the suggestion itself, where its name is already. */
    fun here(refused: String): String = refused.replace(Regex("“.*”"), "it")

    fun count(n: Int): String = if (n == 1) "1 suggestion" else "$n suggestions"

    fun date(s: String?): LocalDate? = runCatching { LocalDate.parse(s) }.getOrNull()
}

/** What a press does, and what's on the list then (pure, tested). */
object SuggestLogic {
    const val AREA = "suggestions"
    /** How long "Added to your calendar" and its Undo take the suggestion's place. */
    const val SAID_MS = 5_000L
    /** Kept a while longer: an Undo that's still on the screen works, however late it's pressed. */
    private const val KEEP_MS = 10 * 60_000L

    fun noticeId(id: String) = "suggestion:$id"

    private fun lastOp(ops: List<Op>, id: String): Op? = ops.lastOrNull { it.type == Op.SUGGEST && it.body.optString("id") == id }
    private fun Op.undoes() = body.optString("do") == "undo"

    /** The answered ones still in their place. All of them go together, a moment after the
     *  last press: nothing moves under your finger while you're going down the list. */
    fun moment(said: List<Said>, now: Long): List<Said> {
        var next = now
        return said.sortedByDescending { it.at }.takeWhile { s -> (next - s.at in 0 until SAID_MS).also { next = s.at } }
    }

    /** What's waiting for an answer, as the server and this phone together know it. */
    private fun open(section: JSONObject, ops: List<Op>, today: LocalDate): List<JSONObject> {
        val items = section.optJSONArray("items").objects().toMutableList()
        // Undone here, and the server hasn't put it back yet.
        for (op in ops) if (op.type == Op.SUGGEST && op.undoes()) op.body.optJSONObject("item")?.let { put(items, it) }
        return items.filter { i -> SuggestWords.date(i.text("day"))?.let { it >= today } ?: true }
    }

    fun rows(section: JSONObject, state: WidgetState, now: Long, today: LocalDate, clock: Clock): List<SuggestRow> {
        fun row(i: JSONObject) = SuggestRow(i.optString("id"), i.text("title") ?: "Something", SuggestWords.because(i, today, clock), i.optString("kind") == "task", i.text("url") ?: "/today", SuggestWords.because(i, today, clock, short = true).ifEmpty { "From your email" })
        val notices = state.notices.filter { it.area == AREA }
        val moment = moment(state.said, now)
        val left = open(section, state.ops, today).filter { i ->
            val op = lastOp(state.ops, i.optString("id"))
            (op == null || op.undoes()) && moment.none { it.id == i.optString("id") }
        }
        val rows = left.map { i ->
            val no = notices.lastOrNull { it.id == noticeId(i.optString("id")) }
            row(i).let { if (no == null) it else SuggestWords.here(no.text).let { no -> it.copy(why = no, short = no, wrong = true) } }
        }.toMutableList()
        for (s in moment.sortedBy { it.place }) rows.add(s.place.coerceIn(0, rows.size), row(s.item).copy(said = SuggestWords.done(s.what, s.item.optString("kind") == "task"), done = s.what == "accept", undo = s.undo))
        // The ones that said no and aren't there to say it under.
        val gone = notices.filter { n -> left.none { noticeId(it.optString("id")) == n.id } }
        return gone.map { SuggestRow(it.id, it.text, "", false, "", notice = it.id) } + rows
    }

    /** A button. Pressed twice before the widget drew again is one press. */
    fun press(s: WidgetState, section: JSONObject?, id: String, what: String, now: Long, today: LocalDate = Instant.ofEpochMilli(now).atZone(ZoneId.systemDefault()).toLocalDate()): WidgetState {
        val op = lastOp(s.ops, id)
        if (section == null || (op != null && !op.undoes()) || moment(s.said, now).any { it.id == id }) return s
        val open = open(section, s.ops, today)
        val item = open.firstOrNull { it.optString("id") == id } ?: return s
        // Its place among what's on the widget now, the just answered ones included.
        val here = moment(s.said, now)
        val shown = open.map { it.optString("id") }.filter { i -> here.none { it.id == i } && lastOp(s.ops, i).let { it == null || it.undoes() } }.toMutableList()
        for (x in here.sortedBy { it.place }) shown.add(x.place.coerceIn(0, shown.size), x.id)
        val made = Op(UUID.randomUUID().toString(), Op.SUGGEST, JSONObject().put("id", id).put("do", what).put("item", item), now, (item.text("title") ?: "").take(80))
        return s.copy(
            ops = s.ops + made,
            said = s.said.filter { it.id != id && now - it.at in 0 until KEEP_MS } + Said(id, item, what, now, shown.indexOf(id)),
            notices = without(s.notices, id),
        )
    }

    fun undo(s: WidgetState, id: String, now: Long): WidgetState {
        val said = s.said.lastOrNull { it.id == id && it.undo } ?: return s
        val op = lastOp(s.ops, id)
        val rest = s.said.filter { it.id != id }
        // Not sent yet: it never happened. (Or it's on its way this very moment: then it's undone after.)
        if (op != null && !op.undoes()) return s.copy(ops = s.ops - op, said = rest, undone = s.undone + op.id)
        return s.copy(ops = s.ops + undoing(id, said.item, now), said = rest)
    }

    private fun undoing(id: String, item: JSONObject, now: Long) =
        Op(UUID.randomUUID().toString(), Op.SUGGEST, JSONObject().put("id", id).put("do", "undo").put("item", item), now, (item.text("title") ?: "").take(80))

    /** The server has done it. */
    fun sent(s: WidgetState, op: Op, answer: JSONObject): WidgetState {
        val id = op.body.optString("id")
        val ops = s.ops.filter { it.id != op.id }
        if (op.id in s.undone) return s.copy(ops = ops + undoing(id, op.body.optJSONObject("item") ?: JSONObject(), op.created), undone = s.undone - op.id)
        // It can't always say what it made; then there's nothing to take back.
        val said = if (op.body.optString("do") == "accept" && answer.has("undo") && !answer.optBoolean("undo")) s.said.map { if (it.id == id) it.copy(undo = false) else it } else s.said
        return s.copy(ops = ops, said = said)
    }

    /** The same in the saved list, so it doesn't flicker back before the next refresh. */
    fun patch(section: JSONObject, op: Op) {
        val items = section.optJSONArray("items").objects().filter { it.optString("id") != op.body.optString("id") }.toMutableList()
        if (op.undoes()) op.body.optJSONObject("item")?.let { put(items, it) }
        section.put("items", JSONArray(items))
    }

    /** By day, as the server sends them. */
    private fun put(items: MutableList<JSONObject>, item: JSONObject) {
        if (items.any { it.optString("id") == item.optString("id") }) return
        val at = items.indexOfFirst { it.optString("day") > item.optString("day") }
        items.add(if (at < 0) items.size else at, item)
    }

    private fun without(notices: List<Notice>, id: String): List<Notice> = if (notices.none { it.id == noticeId(id) }) notices else notices.filter { it.id != noticeId(id) }
}

/** How many there's room for, and how each is laid out, from the widget's size (pure, tested). */
class SuggestPlan(
    /** The buttons beside the words, or under them. */
    val beside: Boolean, val keys: Keys, val titled: Boolean,
    /** Lines the name and the reason may take. */
    val title: Int, val why: Int,
    val heights: List<Float>, val moreLine: Boolean,
    /** A little more at each side of a wide row, whose corners are round and close. */
    val side: Float,
) {
    /** WORDS: "Remind me" and "No thanks". PILL: "Remind me" and a cross. ROUND: two pictures. */
    enum class Keys { WORDS, PILL, ROUND }

    val n: Int get() = heights.size

    companion object {
        const val MAX = 5
        /** Every button is at least this to the finger, however small it looks. */
        const val KEY = 48f
        private const val GAP = 6f

        fun pill(label: String, scale: Float): Float = maxOf(KEY, label.length * 13f * scale * 0.56f + 28f)
        private fun words(label: String, scale: Float): Float = label.length * 13f * scale * 0.54f + 24f

        /** How wide the words are when [accept] and the cross stand beside them. */
        fun beside(w: Float, keys: Keys, accept: String, scale: Float): Float = w - KEY - 8f - if (keys == Keys.ROUND) KEY else pill(accept, scale)

        fun accept(r: SuggestRow): String = if (r.notice != null) "OK" else if (r.said != null) "Undo" else if (r.task) "Remind me" else "Add"

        /** All of why it's there, or the short of it when that takes more than [lines]. */
        fun says(r: SuggestRow, w: Float, lines: Int, scale: Float): String = if (Fit.lines(r.why, 11f, w, lines + 1, scale) > lines) r.short else r.why

        /** The lines under the name: one more for why something went wrong, which has to be read whole. */
        fun under(r: SuggestRow, why: Int): Int = if (r.wrong && why > 0) why + 1 else why

        /** Null: no room for even one with its buttons. [foot]: what the line at the bottom takes. */
        fun of(s: Space, rows: List<SuggestRow>, total: Int, foot: Float): SuggestPlan? {
            val k = s.scale
            val side = if (s.strip && s.w >= 220f) 6f else 0f
            val across = s.w - 2 * side
            val wide = beside(across, Keys.PILL, "Remind me", k) >= 130f * k
            val beside = wide || s.strip
            val keys = when {
                wide -> Keys.PILL
                s.strip -> Keys.ROUND.takeIf { beside(across, Keys.ROUND, "", k) >= 90f * k }
                pill("Remind me", k) + words("No thanks", k) <= s.w -> Keys.WORDS
                pill("Remind me", k) + KEY <= s.w -> Keys.PILL
                s.w >= KEY * 2 -> Keys.ROUND
                else -> null
            } ?: return null

            fun height(r: SuggestRow, title: Int, most: Int): Float {
                val why = under(r, most)
                val w = if (beside) beside(across, keys, accept(r), k) else s.w
                fun text(name: String, max: Int, sub: Int) = Fit.lines(name, 14f, w, max, k) * s.line(14f) + sub * s.line(12f)
                val sub = if (why == 0) 0 else Fit.lines(says(r, w, why, k), 12f, w, why, k)
                // One just answered keeps the height it had: the ones under it stay put.
                val text = if (r.notice != null) text(r.title, title + 2, 0) else maxOf(text(r.title, title, sub), if (r.said != null) text(r.said, title, minOf(why, 1)) else 0f)
                return if (beside) maxOf(KEY, text) + GAP else text + KEY + GAP / 2
            }
            // Its name on top, when that leaves room for a whole one under it.
            val one = 2 * s.line(14f) + s.line(12f)
            val titled = !s.strip && s.h - foot - s.title >= if (beside) maxOf(KEY, one) else one + KEY + GAP
            val room = s.h - foot - if (titled) s.title else 0f
            val most = if (s.strip) 1 else MAX
            // As much of each as fits, but never fewer of them for it.
            fun size(title: Int, why: Int) = Triple(title, why, rows.take(most).map { height(it, title, why) })
            fun fit(h: List<Float>) = Fit.count(h, room + GAP, 0f)
            // With very large text one row has room for the name alone.
            val sizes = listOfNotNull(if (s.strip && rows.none { it.wrong }) null else size(2, 2), size(2, 1), size(1, 1)).let { if (fit(it.last().third) > 0) it else listOf(size(1, 0)) }
            val n = fit(sizes.last().third)
            if (n == 0) return null
            val (title, why, heights) = sizes.first { fit(it.third) == n }
            val shown = heights.take(n)
            val free = room + GAP - shown.sum()
            val moreLine = total > n && free >= if (s.strip) s.line(11f) else Fit.more(k)
            // A little air between them, when there is any.
            val air = ((free - if (moreLine) Fit.more(k) else 0f) / n).coerceIn(0f, if (n == 1) 4f else 16f)
            return SuggestPlan(beside, keys, titled, title, why, shown.map { if (s.strip) s.h else it + air }, moreLine, side)
        }
    }
}

/** What Promptly noticed, one to five of them, each with its button and "No thanks". */
class SuggestionsWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode: PreviewSizeMode = SizeMode.Responsive(setOf(DpSize(330.dp, 280.dp)))

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val today = openPage(ctx, Open.PROMPTLY, "/today")
        val sec = hub.section("suggestions") ?: return Frame {
            if (hub.fetchedAt == 0L) Note(R.drawable.wg_spark, "Getting your suggestions…", null, today)
            else Note(R.drawable.wg_spark, "No suggestions yet", "Tap to open Today.", today)
        }
        if (sec.text("state") == "off") return Frame { Note(R.drawable.wg_spark, "Turn on Suggestions in Promptly", "Tap to open Today, where they're set up.", today) }
        val clock = clockOf(ctx)
        val rows = SuggestLogic.rows(sec, LocalWidgetState.current, now, Instant.ofEpochMilli(now).atZone(clock.zone).toLocalDate(), clock)
        if (rows.isEmpty()) return Frame { Note(R.drawable.wg_spark, "Nothing new", null, today) }
        val total = rows.size + sec.intOr("more")
        val plan = SuggestPlan.of(s, rows, total, if (s.strip) 0f else footerRoom(hub, now, s))
            ?: return Small(s, R.drawable.wg_spark, "$total", if (total == 1) "suggestion" else "suggestions", SuggestWords.count(total), rows.first().title, today)
        val more = total - plan.n
        Frame {
            if (plan.titled) Title("Suggestions", today, if (more > 0 && !plan.moreLine) ({ Muted("$more more", max = 1) }) else null)
            Column(GlanceModifier.defaultWeight().fillMaxWidth()) {
                rows.take(plan.n).forEachIndexed { i, r ->
                    if (plan.beside) Beside(r, plan, s, if (s.strip && plan.moreLine) "$more more" else null, plan.heights[i])
                    else Under(r, plan, s, plan.heights[i])
                }
                if (more > 0 && plan.moreLine && !s.strip) MoreLine("$more more", today)
            }
            if (!s.strip) HubFooter(hub, now)
        }
    }

    @Composable
    private fun Beside(r: SuggestRow, plan: SuggestPlan, s: Space, more: String?, h: Float) {
        Row(GlanceModifier.fillMaxWidth().height(h.dp).padding(horizontal = plan.side.dp), verticalAlignment = Alignment.CenterVertically) {
            // Room for the tick only where its words keep to one line.
            val tick = r.done && s.w - 2 * plan.side - 8f - SuggestPlan.pill("Undo", s.scale) - 30f >= 160f * s.scale
            Saying(r, plan, more, GlanceModifier.defaultWeight(), tick, SuggestPlan.beside(s.w - 2 * plan.side, plan.keys, SuggestPlan.accept(r), s.scale))
            Spacer(GlanceModifier.width(8.dp))
            Accept(r, plan.keys, s)
            if (r.said == null && r.notice == null) No(r, plan.keys)
        }
    }

    @Composable
    private fun Under(r: SuggestRow, plan: SuggestPlan, s: Space, h: Float) {
        Column(GlanceModifier.fillMaxWidth().height(h.dp)) {
            Saying(r, plan, null, GlanceModifier.fillMaxWidth(), r.done && s.w - 30f >= 160f * s.scale, s.w)
            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Accept(r, plan.keys, s)
                if (r.said == null && r.notice == null) {
                    if (plan.keys != SuggestPlan.Keys.WORDS) Spacer(GlanceModifier.defaultWeight())
                    No(r, plan.keys)
                }
            }
        }
    }

    /** What it is and how Promptly knows: a tap opens the email or the contact. */
    @Composable
    private fun Saying(r: SuggestRow, plan: SuggestPlan, more: String?, modifier: GlanceModifier, tick: Boolean, wide: Float) {
        val ctx = LocalContext.current
        if (r.said != null) return Row(modifier, verticalAlignment = Alignment.CenterVertically) {
            if (tick) {
                Icon(R.drawable.wg_circle_done, 20.dp, tint = null)
                Spacer(GlanceModifier.width(10.dp))
            }
            Column(GlanceModifier.defaultWeight()) {
                Words(r.said, max = plan.title)
                if (plan.why > 0) Muted(r.title, max = 1)
            }
        }
        if (r.notice != null) return Words(r.title, size = 13.sp, max = plan.title + 2, modifier = modifier)
        Column(modifier.clickable(openPage(ctx, launcher(r.url), r.url))) {
            Words(r.title, bold = true, max = plan.title)
            val lines = SuggestPlan.under(r, plan.why)
            if (lines > 0) Text(SuggestPlan.says(r, wide, lines, ctx.resources.configuration.fontScale), style = WText.style(12.sp, if (r.wrong) WColors.late else WColors.muted), maxLines = lines)
            if (more != null) Muted(more, size = 11.sp, max = 1)
        }
    }

    /** The one button. Quiet, as there can be five of them: grey, with its word in ink. */
    @Composable
    private fun Accept(r: SuggestRow, keys: SuggestPlan.Keys, s: Space) {
        if (r.said != null && !r.undo) return Spacer(GlanceModifier.height(SuggestPlan.KEY.dp))
        val label = SuggestPlan.accept(r)
        val tap = if (r.notice != null) actionRunCallback<DismissNotice>(actionParametersOf(DismissNotice.ID to r.notice)) else press(r, if (r.said != null) "undo" else "accept")
        val said = when {
            r.notice != null -> "OK"
            r.said != null -> "Undo: ${r.title}"
            r.task -> "Remind me: ${r.title}"
            else -> "Add to calendar: ${r.title}"
        }
        val round = keys == SuggestPlan.Keys.ROUND
        Box(
            GlanceModifier.width((if (round) SuggestPlan.KEY else SuggestPlan.pill(label, s.scale)).dp).height(SuggestPlan.KEY.dp).clickable(tap).semantics { contentDescription = said },
            contentAlignment = Alignment.CenterStart,
        ) {
            if (round) Box(GlanceModifier.size(38.dp).shape(WColors.surface, 100.dp), contentAlignment = Alignment.Center) {
                Icon(if (r.notice != null) R.drawable.wg_check else if (r.said != null) R.drawable.wg_undo else if (r.task) R.drawable.wg_bell else R.drawable.wg_add, 20.dp, WColors.text)
            } else Box(GlanceModifier.fillMaxWidth().height(maxOf(34f, s.line(13f) + 12f).dp).shape(WColors.surface, 100.dp), contentAlignment = Alignment.Center) {
                Text(label, style = WText.style(13.sp, bold = true), maxLines = 1)
            }
        }
    }

    @Composable
    private fun No(r: SuggestRow, keys: SuggestPlan.Keys) {
        val said = GlanceModifier.clickable(press(r, "dismiss")).semantics { contentDescription = "No thanks: ${r.title}" }
        if (keys == SuggestPlan.Keys.WORDS) Box(GlanceModifier.height(SuggestPlan.KEY.dp).padding(horizontal = 12.dp).then(said), contentAlignment = Alignment.Center) { Muted("No thanks", size = 13.sp, max = 1) }
        else Box(GlanceModifier.size(SuggestPlan.KEY.dp).then(said), contentAlignment = Alignment.CenterEnd) { Icon(R.drawable.wg_stop, 20.dp, WColors.muted) }
    }

    private fun press(r: SuggestRow, what: String): Action = actionRunCallback<TapSuggestion>(actionParametersOf(TapSuggestion.ID to r.id, TapSuggestion.DO to what))

    companion object {
        /** The app a suggestion's page belongs to. */
        fun launcher(url: String): String = when {
            url.startsWith("/mail") -> Open.MAIL
            url.startsWith("/apps/contacts") -> Open.CONTACTS
            else -> Open.PROMPTLY
        }
    }
}

class SuggestionsWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = SuggestionsWidget()
}

/** A button on the widget: done here at once, sent after the moment in which Undo takes it back. */
class TapSuggestion : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val id = parameters[ID] ?: return
        val what = parameters[DO] ?: return
        val now = System.currentTimeMillis()
        if (what == "undo") WidgetStore.undoSuggestion(context, id, now) else WidgetStore.answerSuggestion(context, id, what, now)
        Widgets.redraw(context)
        if (what != "undo") Widgets.redrawLater(context, SuggestLogic.SAID_MS)
        WidgetSync.now(context, delayMs = if (what == "undo") 0 else SuggestLogic.SAID_MS + 1_000)
    }

    companion object {
        val ID = ActionParameters.Key<String>("suggestion")
        val DO = ActionParameters.Key<String>("do")
    }
}
