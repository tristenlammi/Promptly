package org.promptly.sync.widgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.datastore.preferences.core.mutablePreferencesOf
import androidx.glance.appwidget.provideContent
import org.promptly.sync.R
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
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
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

// ------------------------------------------------------------------ the app panel

/** One of Promptly's apps as the panel shows it. [path]: the page its own icon opens. */
data class PanelApp(val key: String, val label: String, val launcher: String, val path: String, val icon: Int)

object PanelApps {
    /** What a new panel shows: the everyday apps, in this order. */
    val DEFAULT = listOf("rooms", "calendar", "tasks", "notes", "photos", "maps", "porch", "mail")

    /** Never offered for hiding (its icon is the vault's way in, and Promptly is always there). */
    val KEEP_ICON = setOf("promptly", "passwords")

    private var cache: List<PanelApp>? = null

    /** Promptly, then every app the icon picker knows (android/gen_suite.py). */
    fun all(ctx: Context): List<PanelApp> {
        cache?.let { return it }
        val rows = listOf(arrayOf("promptly", "Promptly", Open.PROMPTLY)) + org.promptly.app.Apps.ALL.map { arrayOf(it[0], it[1], it[2]) }
        val out = rows.map { (key, label, launcher) ->
            PanelApp(key, label.removePrefix("P ").trim(), launcher, pathOf(ctx, launcher), iconOf(ctx, key))
        }
        cache = out
        return out
    }

    fun byKey(ctx: Context): Map<String, PanelApp> = all(ctx).associateBy { it.key }

    private fun pathOf(ctx: Context, launcher: String): String = runCatching {
        @Suppress("WrongConstant")
        val info = ctx.packageManager.getActivityInfo(ComponentName(ctx.packageName, launcher), PackageManager.GET_META_DATA or PackageManager.MATCH_DISABLED_COMPONENTS)
        info.metaData?.getString("org.promptly.app.PATH")
    }.getOrNull() ?: "/"

    /** The icon's white mark (its tile colour is the brand terracotta, drawn by the widget). */
    private fun iconOf(ctx: Context, key: String): Int {
        val res = ctx.resources
        val id = res.getIdentifier("fg_$key", "drawable", ctx.packageName)
        return if (id != 0) id else res.getIdentifier("fg_promptly", "drawable", ctx.packageName)
    }

    fun keys(prefs: Preferences): List<String> =
        prefs[AppsWidget.APPS]?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() } ?: DEFAULT

    /** Whether an app's own icon is on the home screen (the icon picker's switch). */
    fun iconOn(ctx: Context, launcher: String): Boolean {
        val pm = ctx.packageManager
        val name = ComponentName(ctx.packageName, launcher)
        return when (pm.getComponentEnabledSetting(name)) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
            PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> runCatching {
                @Suppress("WrongConstant")
                pm.getActivityInfo(name, PackageManager.MATCH_DISABLED_COMPONENTS).enabled
            }.getOrDefault(false)
            else -> false
        }
    }

    /** Take these apps' own icons off the home screen, the same switch "Choose apps" uses. */
    fun hideIcons(ctx: Context, apps: List<PanelApp>) {
        val pm = ctx.packageManager
        for (a in apps) {
            if (a.key in KEEP_ICON) continue
            runCatching {
                pm.setComponentEnabledSetting(ComponentName(ctx.packageName, a.launcher), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP)
            }
        }
    }
}

/** A grid of Promptly's apps you choose, each with its count (unread, due). */
class AppsWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode: androidx.glance.appwidget.PreviewSizeMode = SizeMode.Responsive(setOf(androidx.compose.ui.unit.DpSize(320.dp, 180.dp)))

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val known = PanelApps.byKey(ctx)
        val apps = PanelApps.keys(prefs).mapNotNull { known[it] }
        val counts = hub.section("counts")
        val s = space()
        // A row or a single place has no room to say "Promptly", nor for names.
        val titled = s.h >= 130f && s.w >= 90f
        val layout = layoutOf(prefs).let { if (s.h < 70f) it.copy(labels = false, rows = 1) else it }
        // The rows share all the room under the title, so there's never a
        // gap below the last row or a half-cut row at the bottom.
        val named = PanelGrid.of(apps.size, s.w, if (titled) s.under else s.h, layout)
        // A small one shows more of the apps without their names than with them.
        val grid = if (!layout.fit || !layout.labels || s.w >= 200f || named.cols * named.rows >= apps.size) named
        else PanelGrid.of(apps.size, s.w, if (titled) s.under else s.h, layout.copy(labels = false))
        val edit = openIntent(
            Intent(ctx, AppsConfigActivity::class.java)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, LocalWidgetId.current)
                .setData(Uri.parse("promptly-widget://apps-config")),
        )
        if (apps.isEmpty()) return Frame { Note(R.drawable.wg_edit, "Tap to choose apps", null, edit) }
        if (s.w < 80f && s.h < 80f) return Frame {
            // One place: the first app, as large as it goes.
            val a = apps.first()
            val tile = minOf(s.w, s.h, 72f)
            Box(GlanceModifier.fillMaxSize(), contentAlignment = Alignment.Center) { AppTile(a, counts?.intOr(a.key) ?: 0, tile) }
        }
        Frame {
            // No pencil: its settings are in the launcher's long-press menu.
            if (titled) Title("Promptly", openPage(ctx, Open.PROMPTLY, "/"))
            // It never scrolls (a scrolling widget takes the home screen's swipe
            // up). More apps than fit: the last place is "+3", opening Apps.
            val room = grid.cols * grid.rows
            val over = apps.size > room
            val cells: List<PanelApp?> = if (over) apps.take(room - 1) + listOf(null) else apps
            Column(GlanceModifier.defaultWeight().fillMaxWidth()) {
                for (row in cells.chunked(grid.cols)) {
                    Row(GlanceModifier.fillMaxWidth().height(grid.rowHeight.dp), verticalAlignment = Alignment.CenterVertically) {
                        for (a in row) {
                            if (a != null) AppCell(a, counts?.intOr(a.key) ?: 0, grid, GlanceModifier.defaultWeight())
                            else MoreCell(apps.size - (room - 1), grid, GlanceModifier.defaultWeight())
                        }
                        repeat(grid.cols - row.size) { Spacer(GlanceModifier.defaultWeight()) }
                    }
                }
            }
        }
    }

    /** The last place when there are more apps than fit: "+3", opening Promptly's Apps page. */
    @Composable
    private fun MoreCell(more: Int, grid: PanelGrid, modifier: GlanceModifier) {
        val ctx = LocalContext.current
        Column(
            modifier.clickable(openPage(ctx, Open.PROMPTLY, "/apps")).semantics { contentDescription = "$more more apps" },
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val tile = grid.tile
            Box(GlanceModifier.size((tile + 8).dp).padding(4.dp), contentAlignment = Alignment.Center) {
                Box(GlanceModifier.fillMaxSize().shape(WColors.surface, (tile * 0.32f).dp), contentAlignment = Alignment.Center) {
                    Text("+$more", style = WText.style(if (tile < 40) 13.sp else 16.sp, WColors.text, bold = true), maxLines = 1)
                }
            }
            if (grid.labels) {
                Spacer(GlanceModifier.height(2.dp))
                Text("More", style = WText.style(if (tile < 40) 10.sp else 11.sp).copy(textAlign = TextAlign.Center), maxLines = 1)
            }
        }
    }

    @Composable
    private fun AppCell(a: PanelApp, count: Int, grid: PanelGrid, modifier: GlanceModifier) {
        val ctx = LocalContext.current
        val go = openPage(ctx, a.launcher, a.path)
        Column(
            modifier.clickable(go).semantics { contentDescription = a.label + if (count > 0) ", $count new" else "" },
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val tile = grid.tile
            AppTile(a, count, tile + 8f)
            if (grid.labels) {
                Spacer(GlanceModifier.height(2.dp))
                Text(a.label, style = WText.style(if (tile < 40) 10.sp else 11.sp).copy(textAlign = TextAlign.Center), maxLines = 1)
            }
        }
    }

    /** The app's icon on terracotta, its count in the corner: [d] dp with the count's overhang. */
    @Composable
    private fun AppTile(a: PanelApp, count: Int, d: Float) {
        val tile = d - 8f
        val go = openPage(LocalContext.current, a.launcher, a.path)
        Box(GlanceModifier.size(d.dp).clickable(go).semantics { contentDescription = a.label + if (count > 0) ", $count new" else "" }, contentAlignment = Alignment.TopEnd) {
            Box(GlanceModifier.fillMaxSize().padding(4.dp), contentAlignment = Alignment.Center) {
                Box(GlanceModifier.fillMaxSize().shape(WColors.fill, (tile * 0.32f).dp), contentAlignment = Alignment.Center) {
                    Image(ImageProvider(a.icon), contentDescription = null, modifier = GlanceModifier.size((tile * 0.9f).dp))
                }
            }
            // Ink, not terracotta: it has to stand out on the icon.
            if (count > 0) Box(GlanceModifier.shape(WColors.text, 10.dp).padding(horizontal = 6.dp, vertical = 1.dp), contentAlignment = Alignment.Center) {
                Text(if (count > 99) "99+" else "$count", style = WText.style(11.sp, WColors.background, bold = true), maxLines = 1)
            }
        }
    }

    companion object {
        val APPS = stringPreferencesKey("panel_apps")
        /** "fit" (default: sized to fill the widget) or "choose" (columns, rows, size below). */
        val LAYOUT = stringPreferencesKey("panel_layout")
        val COLS = intPreferencesKey("panel_cols")
        val ROWS = intPreferencesKey("panel_rows")
        /** "small", "medium" or "large" (when choosing the layout yourself). */
        val ICON = stringPreferencesKey("panel_icon")
        val LABELS = booleanPreferencesKey("panel_labels")

        fun layoutOf(p: Preferences): PanelLayout = PanelLayout(
            fit = p[LAYOUT] != "choose",
            cols = (p[COLS] ?: 5).coerceIn(PanelLayout.MIN_COLS, PanelLayout.MAX_COLS),
            rows = (p[ROWS] ?: 3).coerceIn(PanelLayout.MIN_ROWS, PanelLayout.MAX_ROWS),
            icon = p[ICON] ?: "medium",
            labels = p[LABELS] ?: true,
        )
    }
}

class AppsWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = AppsWidget()
}

// ------------------------------------------------------------------ favourite people

/** The people you chose, as big circles: a tap opens them in Promptly, where
 *  Message and Call are one more tap. */
class PeopleWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode: androidx.glance.appwidget.PreviewSizeMode = SizeMode.Responsive(setOf(androidx.compose.ui.unit.DpSize(320.dp, 100.dp)))

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val people = peopleOf(prefs)
        val s = space()
        val edit = openIntent(
            Intent(ctx, PeopleConfigActivity::class.java)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, LocalWidgetId.current)
                .setData(Uri.parse("promptly-widget://people-config")),
        )
        if (people.isEmpty()) return Frame { Note(R.drawable.wg_people, "Your favourite people", "Tap to choose who's here.", edit) }
        val name = s.line(12f) + 3f
        // The faces fill the widget: the arrangement that makes them largest.
        val g = grid(people.size, s.w, s.h, name)
        Frame {
            Column(GlanceModifier.fillMaxSize()) {
                for (row in people.take(g.cols * g.rows).chunked(g.cols)) {
                    Row(GlanceModifier.fillMaxWidth().defaultWeight(), verticalAlignment = Alignment.CenterVertically) {
                        for (p in row) {
                            val id = p.optString("user_id")
                            val who = p.optString("name")
                            Column(
                                GlanceModifier.defaultWeight().clickable(openPage(ctx, Open.PROMPTLY, "/people/u/$id")).semantics { contentDescription = "$who: message or call" },
                                horizontalAlignment = Alignment.CenterHorizontally,
                            ) {
                                PersonCircle(id, who, g.face.toInt())
                                if (g.named) {
                                    Spacer(GlanceModifier.height(3.dp))
                                    Text(who.substringBefore(' '), style = WText.style(12.sp).copy(textAlign = TextAlign.Center), maxLines = 1)
                                }
                            }
                        }
                        repeat(g.cols - row.size) { Spacer(GlanceModifier.defaultWeight()) }
                    }
                }
            }
        }
    }

    /** The picker's preview: two made-up people. */
    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        val people = listOf("Sam", "Mum", "Kate", "Leo").mapIndexed { i, n -> JSONObject().put("user_id", "0000000$i-0000-0000-0000-000000000000").put("name", n) }
        val prefs = mutablePreferencesOf(PEOPLE to JSONArray(people).toString())
        provideContent { Body(Samples.hub(), prefs, Samples.now()) }
    }

    /** How the faces are laid out: [face] dp across, with a name under each when there's room. */
    data class Faces(val cols: Int, val rows: Int, val face: Float, val named: Boolean)

    companion object {
        val PEOPLE = stringPreferencesKey("people")
        const val MAX = 8

        fun grid(n: Int, w: Float, h: Float, name: Float): Faces {
            var best = Faces(1, 1, 0f, false)
            for (cols in 1..MAX) for (rows in 1..4) {
                if (cols * (rows - 1) >= n || cols > n) continue
                val named = h / rows >= 36f + name + 6f && w / cols >= 48f
                val face = minOf(w / cols - 8f, h / rows - 6f - if (named) name else 0f, 80f)
                // Everybody first, then the largest faces.
                val all = cols * rows >= n
                val bestAll = best.cols * best.rows >= n && best.face >= 32f
                if (face >= 32f && ((all && !bestAll) || (all == bestAll && if (all) face > best.face + 0.5f else cols * rows > best.cols * best.rows))) best = Faces(cols, rows, face, named)
            }
            return if (best.face > 0f) best else Faces(1, 1, minOf(w, h, 80f), false)
        }

        /** Only ids that look like ids: they go into a page address. */
        fun peopleOf(prefs: Preferences): List<JSONObject> = runCatching { JSONArray(prefs[PEOPLE] ?: "[]").objects() }.getOrDefault(emptyList())
            .filter { it.optString("user_id").matches(Regex("[0-9a-fA-F-]{36}")) }
            .take(MAX)
    }
}

class PeopleWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = PeopleWidget()
}

// ------------------------------------------------------------------ countdown

/** Days until a day you choose (a holiday, a birthday every year). Kept on the
 *  phone only; nothing from the server. */
class CountdownWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode: androidx.glance.appwidget.PreviewSizeMode = SizeMode.Responsive(setOf(androidx.compose.ui.unit.DpSize(150.dp, 150.dp)))
    override val needsAccount = false

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val cfg = configOf(prefs)
        val edit = openIntent(
            Intent(ctx, CountdownConfigActivity::class.java)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, LocalWidgetId.current)
                .setData(Uri.parse("promptly-widget://countdown-config")),
        )
        if (cfg == null) return Frame { Note(R.drawable.wg_calendar, "Countdown", "Tap to choose a day", edit) }
        val s = space()
        val today = Instant.ofEpochMilli(now).atZone(ZoneId.systemDefault()).toLocalDate()
        val n = daysUntil(cfg, today)
        val number = if (n == 0L) "Today" else kotlin.math.abs(n).toString()
        val unit = when {
            n == 0L -> ""
            n == 1L -> "day to go"
            n == -1L -> "day ago"
            n < 0 -> "days ago"
            else -> "days to go"
        }
        val date = today.plusDays(n).format(java.time.format.DateTimeFormatter.ofPattern(if (today.plusDays(n).year == today.year) "EEE d MMM" else "d MMM yyyy"))
        val said = if (n == 0L) "${cfg.title} is today" else "$number $unit: ${cfg.title}"
        val ems = number.length * 0.57f
        Frame(action = edit) {
            if (s.strip || (s.w >= s.h * 1.6f && s.w >= 150f)) {
                val em = minOf(s.h / 1.2f, s.w * 0.42f / ems, 84f)
                Row(GlanceModifier.fillMaxSize().semantics { contentDescription = said }, verticalAlignment = Alignment.CenterVertically) {
                    Text(number, style = WText.style(exactly(ctx, em), bold = true), maxLines = 1)
                    Spacer(GlanceModifier.width(14.dp))
                    Column(GlanceModifier.defaultWeight()) {
                        Words(cfg.title, bold = true, max = if (s.h >= 90f) 2 else 1)
                        Muted(listOf(unit, date).filter { it.isNotEmpty() }.joinToString(" · "), max = if (s.h >= 90f) 2 else 1)
                    }
                }
            } else if (s.tiny) {
                Column(GlanceModifier.fillMaxSize().semantics { contentDescription = said }, verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(number, style = WText.style(exactly(ctx, minOf(s.w / ems, 30f)), bold = true), maxLines = 1)
                    if (n != 0L && s.h >= 44f) Text(if (kotlin.math.abs(n) == 1L) "day" else "days", style = WText.style(exactly(ctx, 11f), WColors.muted), maxLines = 1)
                }
            } else {
                val lines = Fit.lines(cfg.title, 14f, s.w, 2, s.scale).coerceAtMost(if (s.h >= 100f) 2 else 1)
                val dated = s.h >= lines * s.line(14f) + 2 * s.line(12f) + 40f
                val room = s.h - lines * s.line(14f) - s.line(12f) * if (dated) 2 else 1
                Column(GlanceModifier.fillMaxSize().semantics { contentDescription = said }) {
                    Words(cfg.title, bold = true, max = lines)
                    Spacer(GlanceModifier.defaultWeight())
                    Text(number, style = WText.style(exactly(ctx, minOf(room / 1.42f, s.w / ems, 84f).coerceAtLeast(14f)), bold = true), maxLines = 1)
                    if (unit.isNotEmpty()) Muted(unit, max = 1)
                    if (dated) Muted(date, max = 1)
                }
            }
        }
    }

    /** The picker's preview: a made-up holiday. */
    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        val prefs = mutablePreferencesOf(TITLE to "Beach holiday", DATE to LocalDate.now().plusDays(23).toString())
        provideContent { Body(Samples.hub(), prefs, Samples.now()) }
    }

    data class Config(val title: String, val date: LocalDate, val yearly: Boolean)

    companion object {
        val TITLE = stringPreferencesKey("cd_title")
        val DATE = stringPreferencesKey("cd_date")
        val YEARLY = booleanPreferencesKey("cd_yearly")

        fun configOf(p: Preferences): Config? {
            val d = runCatching { LocalDate.parse(p[DATE]) }.getOrNull() ?: return null
            return Config(p[TITLE]?.ifBlank { null } ?: "the day", d, p[YEARLY] ?: false)
        }

        /** Days from [today] to the day; a yearly one counts to its next time round. */
        fun daysUntil(c: Config, today: LocalDate): Long {
            if (!c.yearly) return ChronoUnit.DAYS.between(today, c.date)
            var next = runCatching { c.date.withYear(today.year) }.getOrElse { LocalDate.of(today.year, 2, 28) }
            if (next.isBefore(today)) next = runCatching { c.date.withYear(today.year + 1) }.getOrElse { LocalDate.of(today.year + 1, 2, 28) }
            return ChronoUnit.DAYS.between(today, next)
        }
    }
}

class CountdownWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = CountdownWidget()
}
