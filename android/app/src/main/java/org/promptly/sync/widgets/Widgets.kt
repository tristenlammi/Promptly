package org.promptly.sync.widgets

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.state.getAppWidgetState
import androidx.glance.state.PreferencesGlanceStateDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.promptly.sync.Store
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

/** Is this phone linked to Promptly, as the widgets see it. */
enum class Link { LINKED, NOT_LINKED, REMOVED, OFF }

/** The widgets this app has, and what each needs from the snapshot. */
object Widgets {
    /** [needs]: snapshot sections; [hub]: `/api/widgets/glance` sections (the at-a-glance widgets). */
    class Kind(val receiver: Class<out GlanceAppWidgetReceiver>, val widget: () -> GlanceAppWidget, val needs: List<String>, val hub: List<String> = emptyList())

    val ALL: List<Kind> = listOf(
        Kind(AgendaWidgetReceiver::class.java, { AgendaWidget() }, listOf("calendar")),
        Kind(TasksWidgetReceiver::class.java, { TasksWidget() }, listOf("tasks")),
        // Notes (W1.3).
        Kind(NotesWidgetReceiver::class.java, { NotesWidget() }, listOf("notes")),
        Kind(OneNoteWidgetReceiver::class.java, { OneNoteWidget() }, listOf("notes")),
        // Photo: its pictures come from /api/widgets/photos (PhotoSync), not the snapshot.
        Kind(PhotoWidgetReceiver::class.java, { PhotoWidget() }, emptyList()),
        // At a glance (1.9.0): numbers from /api/widgets/glance, saved in HubStore.
        Kind(AppsWidgetReceiver::class.java, { AppsWidget() }, emptyList(), listOf("counts")),
        Kind(TalkWidgetReceiver::class.java, { TalkWidget() }, emptyList()),
        Kind(QuickAddWidgetReceiver::class.java, { QuickAddWidget() }, emptyList()),
        Kind(TodayWidgetReceiver::class.java, { TodayWidget() }, emptyList(), listOf("today", "weather")),
        // What Promptly noticed, each answered in one tap (SuggestionsWidget.kt).
        Kind(SuggestionsWidgetReceiver::class.java, { SuggestionsWidget() }, emptyList(), listOf("suggestions")),
        Kind(MacrosWidgetReceiver::class.java, { MacrosWidget() }, emptyList(), listOf("macros")),
        Kind(SocialWidgetReceiver::class.java, { SocialWidget() }, emptyList(), listOf("social")),
        Kind(PeopleWidgetReceiver::class.java, { PeopleWidget() }, emptyList()),
        Kind(MapsWidgetReceiver::class.java, { MapsWidget() }, emptyList(), listOf("maps")),
        Kind(OnTheWayWidgetReceiver::class.java, { OnTheWayWidget() }, emptyList(), listOf("trips")),
        Kind(CountdownWidgetReceiver::class.java, { CountdownWidget() }, emptyList()),
        Kind(HealthWidgetReceiver::class.java, { HealthWidget() }, emptyList(), listOf("health")),
        Kind(MailWidgetReceiver::class.java, { MailWidget() }, emptyList(), listOf("mail")),
        // Study: what's due today and the next lesson.
        Kind(StudyWidgetReceiver::class.java, { StudyWidget() }, emptyList(), listOf("study")),
        // The phone's own timers and alarms (`sync.clock.Clock`): nothing from the server.
        Kind(ClockWidgetReceiver::class.java, { ClockWidget() }, emptyList()),
        Kind(TimersWidgetReceiver::class.java, { TimersWidget() }, emptyList()),
        Kind(AlarmsWidgetReceiver::class.java, { AlarmsWidget() }, emptyList()),
        Kind(WeatherWidgetReceiver::class.java, { WeatherWidget() }, emptyList(), listOf("weather")),
        // Four apps where a glance is most of the use (AppWidgets.kt).
        Kind(HabitsWidgetReceiver::class.java, { HabitsWidget() }, emptyList(), listOf("habits")),
        Kind(MonthWidgetReceiver::class.java, { MonthWidget() }, emptyList(), listOf("month")),
        Kind(DinnerWidgetReceiver::class.java, { DinnerWidget() }, emptyList(), listOf("meals")),
        Kind(BudgetWidgetReceiver::class.java, { BudgetWidget() }, emptyList(), listOf("budget")),
    )

    /** For work that outlives a widget action (the redraw after a tick's moment). */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private fun ids(ctx: Context, k: Kind): IntArray =
        runCatching { AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, k.receiver)) }.getOrNull() ?: IntArray(0)

    /** One kind's widgets on the home screen, found by its own receiver. Not
     *  Glance's getGlanceIds/updateAll, which go by the widget's class name: two
     *  kinds sharing a name (R8 merged them in 1.9.0) got each other's drawing. */
    fun glanceIds(ctx: Context, receiver: Class<out GlanceAppWidgetReceiver>): List<androidx.glance.GlanceId> {
        val mgr = GlanceAppWidgetManager(ctx)
        val ids = runCatching { AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, receiver)) }.getOrNull() ?: IntArray(0)
        return ids.toList().mapNotNull { runCatching { mgr.getGlanceIdBy(it) }.getOrNull() }
    }

    /** Redraw one kind's widgets, each with that kind's own drawing. */
    suspend fun redrawKind(ctx: Context, k: Kind) {
        val ids = glanceIds(ctx, k.receiver)
        if (ids.isEmpty()) return
        val widget = k.widget()
        for (id in ids) runCatching { widget.update(ctx, id) }
    }

    /** Redraw one widget by its id, with its own kind's drawing. */
    suspend fun redrawId(ctx: Context, appWidgetId: Int) {
        val provider = runCatching { AppWidgetManager.getInstance(ctx).getAppWidgetInfo(appWidgetId)?.provider?.className }.getOrNull() ?: return
        val k = ALL.firstOrNull { it.receiver.name == provider } ?: return
        val gid = runCatching { GlanceAppWidgetManager(ctx).getGlanceIdBy(appWidgetId) }.getOrNull() ?: return
        runCatching { k.widget().update(ctx, gid) }
    }

    /** Is this kind on the home screen? */
    fun has(ctx: Context, receiver: Class<out GlanceAppWidgetReceiver>): Boolean = ALL.any { it.receiver == receiver && ids(ctx, it).isNotEmpty() }

    fun placed(ctx: Context): Boolean = ALL.any { ids(ctx, it).isNotEmpty() }

    /** The snapshot sections the widgets on the home screen need. */
    fun wanted(ctx: Context): List<String> = ALL.filter { ids(ctx, it).isNotEmpty() }.flatMap { it.needs }.distinct()

    /** The `/api/widgets/glance` sections the widgets on the home screen need. */
    fun hubWanted(ctx: Context): List<String> = ALL.filter { ids(ctx, it).isNotEmpty() }.flatMap { it.hub }.distinct()

    /** The notes the One note widgets show (the snapshot sends them whole). */
    suspend fun noteIds(ctx: Context): List<String> = runCatching {
        glanceIds(ctx, OneNoteWidgetReceiver::class.java).mapNotNull { id ->
            getAppWidgetState(ctx, PreferencesGlanceStateDefinition, id)[OneNoteWidget.NOTE_ID]?.takeIf { it.isNotBlank() }
        }.distinct()
    }.getOrDefault(emptyList())

    /**
     * The widget picker's previews, drawn from sample notes and events (never
     * your own): Android 15+ shows them instead of a plain icon. Set once per
     * app version — Android rate-limits it, so a refused try is made again at
     * the next start.
     */
    fun publishPreviews(ctx: Context) {
        if (android.os.Build.VERSION.SDK_INT < 35) return
        val app = ctx.applicationContext
        val prefs = app.getSharedPreferences("widgets", Context.MODE_PRIVATE)
        val version = org.promptly.sync.BuildConfig.VERSION_CODE
        if (prefs.getInt("previews_for", 0) == version) return
        scope.launch {
            val mgr = GlanceAppWidgetManager(app)
            // Each kind by itself: one the phone refuses for now doesn't keep the others waiting.
            val had = prefs.getStringSet("previews_done_$version", emptySet()).orEmpty()
            val done = had + ALL.filter { it.receiver.name !in had }.filter { k ->
                runCatching { mgr.setWidgetPreviews(k.receiver.kotlin) == GlanceAppWidgetManager.SET_WIDGET_PREVIEWS_RESULT_SUCCESS }.getOrDefault(false)
            }.map { it.receiver.name }
            prefs.edit().apply {
                if (done.size >= ALL.size) putInt("previews_for", version).remove("previews_done_$version") else putStringSet("previews_done_$version", done)
            }.apply()
        }
    }

    fun link(ctx: Context): Link {
        val store = Store(ctx)
        return when {
            !store.hasAccount -> Link.NOT_LINKED
            store.unlinked -> Link.REMOVED
            WidgetsOff.get(ctx) -> Link.OFF
            else -> Link.LINKED
        }
    }

    /** Draw every widget again from the saved copy (no network). */
    suspend fun redraw(ctx: Context) {
        // Photo widgets move on to their next photo when the half hour is up.
        runCatching { PhotoWidget.rotate(ctx, System.currentTimeMillis()) }
        WidgetStore.bump()
        HubStore.bump()
        for (k in ALL) runCatching { redrawKind(ctx, k) }
        Boundaries.schedule(ctx)
    }

    /** Redraw [ms] from now (a ticked task's moment of being struck through). */
    fun redrawLater(ctx: Context, ms: Long) {
        val app = ctx.applicationContext
        scope.launch {
            delay(ms)
            redraw(app)
        }
    }

    /** The phone was just linked again (MainActivity): start fresh. */
    fun linked(ctx: Context) {
        val app = ctx.applicationContext
        WidgetsOff.set(app, false)
        scope.launch {
            WidgetStore.wipe(app)
            HubStore.wipe(app)
            redraw(app)
        }
        if (placed(app)) {
            WidgetSync.periodic(app)
            WidgetSync.now(app)
        }
    }

    /** The phone was unlinked by hand: nothing of the account stays in the widgets. */
    fun unlinked(ctx: Context) {
        val app = ctx.applicationContext
        scope.launch {
            WidgetStore.wipe(app)
            HubStore.wipe(app)
            redraw(app)
        }
    }

    /** First widget added / last one removed. */
    fun onEnabled(ctx: Context) {
        WidgetSync.periodic(ctx)
        WidgetSync.now(ctx)
    }

    fun onDisabled(ctx: Context) {
        if (!placed(ctx)) {
            WidgetSync.cancel(ctx)
            Boundaries.cancel(ctx)
        }
    }

    /** After an app update: keep the schedule if there are widgets (WorkManager
     *  keeps it anyway; this covers a cleared app). */
    fun upgrade(ctx: Context) {
        publishPreviews(ctx)
        ClockWidgets.unlocked(ctx)
        if (placed(ctx)) {
            WidgetSync.periodic(ctx)
            val app = ctx.applicationContext
            scope.launch {
                WidgetStore.load(app) // the next redraw moment comes from the saved copy
                Boundaries.schedule(app)
            }
        }
    }
}

/**
 * Redraws with no network at the moments a widget's content changes on its
 * own: an event starting or ending, a timed task becoming overdue, and local
 * midnight (today becomes tomorrow). An inexact, non-waking alarm: it's
 * delivered when the phone is next awake, which is when anyone can see it.
 */
object Boundaries {
    private const val MIN_GAP = 60_000L
    private const val WINDOW = 10 * 60_000L

    /** The next moment after [now] worth a redraw. */
    fun next(snap: Snapshot, now: Long, zone: ZoneId): Long {
        val midnight = LocalDate.ofInstant(Instant.ofEpochMilli(now), zone).plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
        var best = midnight
        snap.calendar?.events?.forEach { e ->
            if (e.allDay) return@forEach
            for (s in listOf(e.start, e.end)) {
                val t = Agenda.instant(s) ?: continue
                if (t > now + 1000 && t < best) best = t
            }
        }
        val today = LocalDate.ofInstant(Instant.ofEpochMilli(now), zone).toString()
        snap.tasks?.tasks?.forEach { t ->
            if (t.due != today || t.time == null) return@forEach
            val at = runCatching { ZonedDateTime.of(LocalDate.parse(today), java.time.LocalTime.parse(t.time), zone).toInstant().toEpochMilli() }.getOrNull() ?: return@forEach
            if (at > now + 1000 && at < best) best = at
        }
        return maxOf(best, now + MIN_GAP)
    }

    /** The next full hour (everywhere's are on the quarter hour at least). */
    fun nextHour(now: Long, zone: ZoneId = ZoneId.systemDefault()): Long =
        Instant.ofEpochMilli(now).atZone(zone).truncatedTo(java.time.temporal.ChronoUnit.HOURS).plusHours(1).toInstant().toEpochMilli()

    private fun intent(ctx: Context): PendingIntent = PendingIntent.getBroadcast(
        ctx, 7301,
        Intent(ctx, WidgetEvents::class.java).setAction(WidgetEvents.ACTION_TICK),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    fun schedule(ctx: Context) {
        if (!Widgets.placed(ctx)) return
        val now = System.currentTimeMillis()
        var at = next(WidgetStore.state.value.snapshot, now, ZoneId.systemDefault())
        // … and when a Photo widget's next photo is due.
        val photo = PhotoWidget.nextAt(ctx)
        if (photo > 0) at = minOf(at, maxOf(photo, now + MIN_GAP))
        // … an alarm's moment or a timer running out, and the hour turning on the Weather widget.
        for (t in ClockWidgets.moments(ctx, now) + listOfNotNull(if (Widgets.has(ctx, WeatherWidgetReceiver::class.java)) nextHour(now) else null)) {
            if (t > now) at = minOf(at, maxOf(t, now + MIN_GAP))
        }
        // A plain set() may be put off by 20 minutes or more; a 10-minute window (the
        // shortest Android allows without the exact-alarm permission) keeps it close.
        ctx.getSystemService(AlarmManager::class.java)?.setWindow(AlarmManager.RTC, at, WINDOW, intent(ctx))
    }

    fun cancel(ctx: Context) {
        ctx.getSystemService(AlarmManager::class.java)?.cancel(intent(ctx))
    }
}

/**
 * Boot, the clock or time zone changing, our own boundary alarm, a Promptly
 * app being opened (SuiteLauncher sends [ACTION_LAUNCHED]) and a Promptly
 * notification arriving (Delegation sends [ACTION_NOTIFIED]).
 */
class WidgetEvents : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val ctx = context.applicationContext
        if (!Widgets.placed(ctx)) return
        if (intent.action == ACTION_NOTIFIED) {
            // Only a refresh in a few seconds; nothing to redraw yet.
            WidgetSync.notified(ctx)
            return
        }
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED -> {
                WidgetSync.periodic(ctx)
                WidgetSync.now(ctx)
            }
            ACTION_LAUNCHED -> WidgetSync.soon(ctx)
        }
        val pending = goAsync()
        Widgets.scope.launch {
            try {
                WidgetStore.load(ctx)
                Widgets.redraw(ctx)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val ACTION_TICK = "org.promptly.sync.widgets.TICK"
        const val ACTION_LAUNCHED = "org.promptly.app.action.LAUNCHED"
        const val ACTION_NOTIFIED = "org.promptly.app.action.NOTIFIED"
    }
}
