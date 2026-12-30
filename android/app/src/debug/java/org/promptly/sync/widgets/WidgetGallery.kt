package org.promptly.sync.widgets

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.drawable.BitmapDrawable
import android.os.Bundle
import android.widget.FrameLayout
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.mutablePreferencesOf
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.appwidget.ExperimentalGlanceRemoteViewsApi
import androidx.glance.appwidget.GlanceRemoteViews
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.launch
import org.json.JSONObject
import org.promptly.sync.clock.ClockState
import kotlin.math.roundToInt
import org.promptly.sync.clock.Clock as PhoneClock

/**
 * Debug builds only: the widgets as they're drawn, many sizes at once on one page,
 * with made-up data. Each is a real RemoteViews, laid out at exactly the size asked.
 *
 * adb shell am start -n org.promptly.app/org.promptly.sync.widgets.WidgetGallery --es show "clock 160x160 clock_face=orbit; timers 320x160 state=empty"
 *
 * `state=`: sample (default), empty, loading, unlinked, busy, ringing, paused; suggestions: off, said, wrong, gone (`n=1`: only so many). Anything else `key=value` is
 * one of the widget's own settings (`wg_background=glass`). `+` in a value is a space; `br` starts a new line.
 */
@OptIn(ExperimentalGlanceRemoteViewsApi::class)
class WidgetGallery : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setDecorFitsSystemWindows(false)
        // --es pin Month: ask the launcher to put that one on the home screen, with its own dialog.
        intent.getStringExtra("pin")?.let { kind ->
            android.appwidget.AppWidgetManager.getInstance(this).requestPinAppWidget(android.content.ComponentName(this, "org.promptly.sync.widgets.${kind}WidgetReceiver"), null, null)
            return finish()
        }
        val d = resources.displayMetrics.density
        val root = FrameLayout(this)
        root.background = BitmapDrawable(resources, wallpaper(540, 1200, (resources.configuration.uiMode and 0x30) == 0x20))
        // --es flat white|black: on one colour, for the pictures in the widget picker (widget_previews.py).
        intent.getStringExtra("flat")?.let { root.setBackgroundColor(if (it == "white") android.graphics.Color.WHITE else android.graphics.Color.BLACK) }
        setContentView(root)
        window.insetsController?.hide(android.view.WindowInsets.Type.systemBars())
        val pad = 14f
        var x = pad
        var y = intent.getFloatExtra("top", 30f)
        var tall = 0f
        val screen = resources.displayMetrics.widthPixels / d
        MainScope().launch {
            for (item in intent.getStringExtra("show").orEmpty().split(';').map { it.trim() }.filter { it.isNotEmpty() }) {
                if (item == "br") { x = pad; y += tall + pad; tall = 0f; continue }
                val parts = item.split(' ')
                val (w, h) = parts[1].split('x').map { it.toFloat() }
                if (x + w > screen - 2 && x > pad) { x = pad; y += tall + pad; tall = 0f }
                val opts = parts.drop(2).associate { it.substringBefore('=') to it.substringAfter('=').replace('+', ' ') }
                val views = GlanceRemoteViews().compose(this@WidgetGallery, DpSize(w.dp, h.dp), prefs(opts)) { Show(parts[0], opts, w, h) }.remoteViews
                val host = FrameLayout(this@WidgetGallery)
                host.addView(views.apply(this@WidgetGallery, host))
                root.addView(host, FrameLayout.LayoutParams((w * d).roundToInt(), (h * d).roundToInt()).apply { leftMargin = (x * d).roundToInt(); topMargin = (y * d).roundToInt() })
                x += w + pad
                tall = maxOf(tall, h)
            }
        }
    }

    private fun prefs(o: Map<String, String>) = mutablePreferencesOf().apply {
        if (o["state"] != "empty") {
            this[PeopleWidget.PEOPLE] = org.json.JSONArray(
                listOf("Sam Lee", "Mum", "Kate", "Leo", "Grandpa Joe", "Ana").take(o["n"]?.toInt() ?: 5).mapIndexed { i, n -> JSONObject().put("user_id", "0000000$i-0000-0000-0000-000000000000").put("name", n) },
            ).toString()
            this[CountdownWidget.TITLE] = "Beach holiday"
            this[CountdownWidget.DATE] = java.time.LocalDate.now().plusDays(o["days"]?.toLong() ?: 23).toString()
        }
        for ((k, v) in o) if (k !in listOf("state", "n", "days")) {
            if (v == "true" || v == "false") this[booleanPreferencesKey(k)] = v == "true" else this[stringPreferencesKey(k)] = v
        }
    }

    @androidx.compose.runtime.Composable
    private fun Show(kind: String, o: Map<String, String>, w: Float, h: Float) {
        val state = o["state"] ?: "sample"
        val now = System.currentTimeMillis()
        val prefs = prefs(o)
        if (state == "unlinked") return LinkMessage(this, Link.NOT_LINKED)
        if (state == "off" && kind != "suggestions") return LinkMessage(this, Link.OFF)
        val size = DpSize(w.dp, h.dp)
        val sample = Samples.clock(now)
        val clocks = when (state) {
            "empty" -> ClockState()
            "one" -> ClockState(sample.timers.take(1), sample.alarms.take(1))
            "paused" -> ClockState(listOf(sample.timers[0].copy(leftMs = 401_000)), sample.alarms.map { it.copy(on = false) })
            "ringing" -> ClockState(listOf(sample.timers[0].copy(ringing = true), sample.timers[1]), listOf(sample.alarms[0].copy(ringing = true)) + sample.alarms.drop(1))
            "busy" -> ClockState(
                sample.timers + sample.timers.map { it.copy(id = it.id + "b", label = "A rather long name for a timer", endsAt = it.endsAt + 4_000_000) } + sample.timers[0].copy(id = "p", leftMs = 90_000, label = ""),
                (0..6).map { sample.alarms[it % 3].copy(id = "x$it", hour = 5 + it * 2, label = if (it == 3) "A rather long name for an alarm" else sample.alarms[it % 3].label) },
            )
            else -> sample
        }
        val hub = when (state) {
            "empty" -> HubState(JSONObject(), now, null, 1)
            "loading" -> HubState()
            "old" -> HubState(Samples.hub().json.put("weather", Samples.weather(fetchedAt = now - 9 * 3_600_000)), now - 9 * 3_600_000, null, 1)
            "nohome" -> HubState(JSONObject().put("weather", JSONObject().put("state", "no_home")), now, null, 1)
            else -> Samples.hub()
        }
        val clock = clockOf(this)
        when (kind) {
            "clock" -> ClockWidget().Face(clocks, prefs, now)
            "timers" -> TimersWidget().Face(clocks, prefs, now)
            "alarms" -> AlarmsWidget().Face(clocks, prefs, now)
            "agenda" -> AgendaContent(notesOr(state) { Samples.calendarAndTasks() }, AgendaWidget.configOf(prefs), now, clock, w < AgendaWidget.WIDE.width.value, size)
            "tasks" -> TasksContent(notesOr(state) { Samples.calendarAndTasks() }, TasksWidget.configOf(prefs), now, clock, w < TasksWidget.WIDE.width.value, size)
            "notes" -> NotesContent(notesOr(state) { Samples.notes() }, NotesWidget.configOf(prefs), now, clock, size)
            "note" -> OneNoteContent(notesOr(state) { Samples.notes() }, if (state == "empty") null else o["id"] ?: Samples.LIST_ID, "Shopping", now, clock, 0, size)
            "photo" -> {
                val d = resources.displayMetrics.density
                val (pw, ph) = (w * d).roundToInt() to (h * d).roundToInt()
                PhotoContent(
                    when (state) {
                        "empty" -> PhotoView.Pick
                        "loading" -> PhotoView.Waiting("Summer")
                        "gone" -> PhotoView.Gone("Summer")
                        else -> PhotoView.Showing(PhotoRender.cut(PhotoRender.sample(pw, ph), PhotoShape.of(o["shape"]), pw, ph), "Biscuit", "", tapNext = false)
                    },
                    0,
                )
            }
            "suggestions" -> {
                val sec = hub.section("suggestions")
                val items = sec?.optJSONArray("items").objects()
                if (state == "off") hub.json.put("suggestions", JSONObject().put("state", "off"))
                o["n"]?.toInt()?.let { sec!!.put("items", org.json.JSONArray(items.take(it))) }
                val mine = when (state) {
                    "said" -> SuggestLogic.press(WidgetState(), sec, "s1", "accept", now)
                    "wrong" -> WidgetState(notices = listOf(Notice(SuggestLogic.noticeId("s1"), SuggestWords.refused("accept", "Dinner at Kate's", "Your calendar can't be changed right now."), now, SuggestLogic.AREA)))
                    "gone" -> WidgetState(notices = listOf(Notice(SuggestLogic.noticeId("x"), SuggestWords.refused("accept", "Lunch with Ana", "That suggestion isn't there any more."), now, SuggestLogic.AREA)))
                    else -> WidgetState()
                }
                androidx.compose.runtime.CompositionLocalProvider(LocalWidgetState provides mine) { SuggestionsWidget().Body(hub, prefs, now) }
            }
            else -> Widgets.ALL.map { it.widget() }.filterIsInstance<HubWidget>().first { it::class.java.simpleName.removeSuffix("Widget").equals(kind, true) }.Body(hub, prefs, now)
        }
    }

    private fun notesOr(state: String, some: () -> WidgetState): WidgetState = when (state) {
        "loading" -> WidgetState(loaded = true)
        "empty" -> WidgetState(snapshot = Snapshot(System.currentTimeMillis(), null, CalendarSection("", "", 7, emptyList(), emptyList()), TasksSection("", "x", emptyList(), emptyList()), null, NotesSection("", emptyList(), emptyList())), loaded = true)
        else -> some()
    }

    companion object {
        /** Something soft and colourful behind, as a wallpaper is. */
        fun wallpaper(w: Int, h: Int, dark: Boolean): Bitmap {
            val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val c = Canvas(b)
            val p = Paint(Paint.ANTI_ALIAS_FLAG)
            val (a, z) = if (dark) 0xFF232A3A.toInt() to 0xFF3B2A35.toInt() else 0xFFBFD3DC.toInt() to 0xFFE9CDB8.toInt()
            p.shader = LinearGradient(0f, 0f, w * 0.4f, h.toFloat(), a, z, Shader.TileMode.CLAMP)
            c.drawPaint(p)
            for ((cx, cy, col) in listOf(Triple(0.1f, 0.25f, if (dark) 0x80405A70 else 0xB0F3E2C4), Triple(0.95f, 0.5f, if (dark) 0x806B4256 else 0xA09DB9A8), Triple(0.2f, 0.9f, if (dark) 0x80463C66 else 0xB0D9A58C))) {
                p.shader = RadialGradient(cx * w, cy * h, w * 0.8f, col.toInt(), 0, Shader.TileMode.CLAMP)
                c.drawPaint(p)
            }
            return b
        }
    }
}

/** Debug builds only (adb): fills the widgets on a real home screen with made-up data.
 *  `am broadcast -n org.promptly.app/org.promptly.sync.widgets.WidgetSeed` (`--ez wallpaper true` paints one too;
 *  `--es server http://10.0.2.2:<port>`: a pretend server of your own, to see what a tap sends). */
class WidgetSeed : BroadcastReceiver() {
    /** The made-up events, tasks and notes as the server would send them. */
    private fun snapshot(): JSONObject {
        fun <T> List<T>.json(f: (T) -> JSONObject) = org.json.JSONArray(map(f))
        val s = Samples.calendarAndTasks().snapshot
        val cal = s.calendar!!
        val tasks = s.tasks!!
        val notes = Samples.notes().snapshot.notesSection!!
        fun note(n: NoteCard) = JSONObject().put("id", n.id).put("kind", n.kind).put("title", n.title).put("color", n.color).put("pinned", n.pinned).put("shared", n.shared)
            .put("voice", n.voice).put("image", n.image).put("text", n.text).put("left", n.left).put("total", n.total)
            .put("items", n.items.json { JSONObject().put("id", it.id).put("text", it.text).put("checked", it.checked).put("indent", it.indent) })
        return JSONObject()
            .put("calendar", JSONObject().put("etag", "s").put("from", cal.from).put("days", cal.days)
                .put("calendars", cal.calendars.json { JSONObject().put("id", it.id).put("name", it.name).put("color", it.color).put("hidden", it.hidden) })
                .put("events", cal.events.json { JSONObject().put("id", it.id).put("event_id", it.eventId).put("start", it.start).put("end", it.end).put("all_day", it.allDay).put("title", it.title).put("location", it.location).put("color", it.color).put("calendar_id", it.calendarId) }))
            .put("tasks", JSONObject().put("etag", "s").put("file_id", tasks.fileId)
                .put("lists", tasks.lists.json { JSONObject().put("id", it.id).put("name", it.name).put("color", it.color ?: JSONObject.NULL) })
                .put("tasks", tasks.tasks.json { JSONObject().put("id", it.id).put("title", it.title).put("due", it.due ?: JSONObject.NULL).put("time", it.time ?: JSONObject.NULL).put("list_id", it.listId).put("repeats", it.repeats) }))
            .put("notes", JSONObject().put("etag", "s").put("cards", notes.cards.json(::note)).put("notes", notes.notes.json(::note)))
    }

    override fun onReceive(ctx: Context, intent: Intent) {
        val now = System.currentTimeMillis()
        val pending = goAsync()
        Widgets.scope.launch {
            // A pretend account, so they draw as linked. Its server is the emulator's own test one.
            org.promptly.sync.Store(ctx).account = org.promptly.sync.Store.Account(intent.getStringExtra("server") ?: "http://10.0.2.2:8093", "sample", "none", "sample")
            HubStore.save(ctx, Samples.hub().json, now, null)
            WidgetStore.merge(ctx, snapshot(), now)
            PhoneClock.load(ctx)
            val s = Samples.clock(now)
            PhoneClock.change(ctx) { it.copy(timers = if (intent.getBooleanExtra("timers", true)) s.timers else emptyList(), alarms = s.alarms) }
            if (intent.getBooleanExtra("wallpaper", false)) {
                val m = ctx.resources.displayMetrics
                android.app.WallpaperManager.getInstance(ctx).setBitmap(WidgetGallery.wallpaper(m.widthPixels, m.heightPixels, (ctx.resources.configuration.uiMode and 0x30) == 0x20))
            }
            Widgets.redraw(ctx)
            pending.finish()
        }
    }
}
