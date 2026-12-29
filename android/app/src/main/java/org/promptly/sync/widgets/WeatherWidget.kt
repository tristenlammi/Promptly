package org.promptly.sync.widgets

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.PreviewSizeMode
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ColumnScope
import androidx.glance.layout.ContentScale
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.unit.ColorProvider
import org.promptly.sync.R
import java.time.LocalDate
import java.time.LocalDateTime
import kotlin.math.min

/**
 * Home's weather: now; now and the next hours; the week too, as the widget
 * grows. On the sky as it is (day, dusk, night, cloud, rain) unless a plain or
 * see-through background is chosen. Draws from the saved forecast, so the hour
 * and the day stay right with no signal, and says so once it's old.
 */
class WeatherWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode: PreviewSizeMode = SizeMode.Responsive(setOf(DpSize(320.dp, 170.dp)))

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val size = LocalSize.current
        val j = hub.section("weather")
        val f = Forecast.parse(j)
        val here = f?.current(now)
        if (f == null || here == null) return Frame {
            when {
                j?.text("state") == "no_home" -> Note(R.drawable.wx_partly, "Where's Home?", "Save your Home in P Maps to see its weather here.", openPage(ctx, Open.MAPS, "/maps"), mark = null)
                j?.text("state") == "off" -> Note(R.drawable.wx_cloudy, "The weather is off", "It's turned off on this Promptly.", null, mark = null)
                f != null -> Note(R.drawable.wx_cloudy, "This forecast has run out", "Tap to get a new one.", actionRunCallback<RefreshNow>(), mark = null)
                hub.fetchedAt == 0L -> Note(R.drawable.wx_partly, "Getting the weather…", null, actionRunCallback<RefreshNow>(), mark = null)
                else -> Note(R.drawable.wx_cloudy, "No forecast just now", "Tap to try again.", actionRunCallback<RefreshNow>(), mark = null)
            }
        }
        val sky = prefs[BACKGROUND].let { it == null || it == "fill" }
        val ink = WeatherInk(sky)
        val w = size.width.value - 2 * Fit.side(size)
        val h = size.height.value - 2 * Fit.top(size)
        val scale = ctx.resources.configuration.fontScale
        val today = f.days(now).firstOrNull()
        val open = openPage(ctx, Open.PROMPTLY, "/today")
        Backdrop(if (sky) backdrop(f, here, now) else null, open) {
            when {
                h < 84f && w >= 150f -> Strip(here, today, f, now, w, h, ink)
                w < 84f || h < 84f -> Tiny(here, w, h, ink)
                else -> {
                    val hours = hourRowHeight(scale)
                    val head = if (w < 190f) 0f else maxOf(50f, Fit.line(13f, scale) * 2 + 6f)
                    val old = old(f, now, ctx)
                    if (w < 190f || h < head + hours + 6f) Square(here, today, f, now, w, h, ink, old)
                    else {
                        val dayRow = maxOf(Fit.line(13f, scale), 22f) + 5f
                        val oldH = if (old != null) Fit.line(11f, scale) + 4f else 0f
                        val left = h - head - hours - 14f - oldH
                        val days = f.days(now).drop(1).take((left / dayRow).toInt().coerceIn(0, 6))
                        // What's left over goes between the days.
                        val tall = if (days.isEmpty()) dayRow else (left / days.size).coerceIn(dayRow, dayRow * 1.4f)
                        Head(here, today, f, now, w, head, ink)
                        Spacer(if (days.isEmpty()) GlanceModifier.defaultWeight() else GlanceModifier.height(8.dp))
                        HourRow(f, now, w, ink)
                        if (days.isNotEmpty()) {
                            Spacer(GlanceModifier.defaultWeight())
                            Days(days, tall, w, ink)
                        }
                        if (old != null) Text(old, style = WText.style(11.sp, ink.soft), maxLines = 1, modifier = GlanceModifier.padding(top = 4.dp))
                    }
                }
            }
        }
    }

    /** "Forecast from 10:42" once it's a few hours old. */
    private fun old(f: Forecast, now: Long, ctx: Context): String? =
        if (now - f.at < OLD_MS) null else staleLabel(f.at, now, clockOf(ctx))?.replace("Updated", "Forecast from")

    @Composable
    private fun Backdrop(sky: Int?, action: Action, content: @Composable ColumnScope.() -> Unit) {
        if (sky == null) return Frame(action = action, content = content)
        val size = LocalSize.current
        Column(
            GlanceModifier.fillMaxSize().background(ImageProvider(sky), ContentScale.FillBounds).outline().clickable(action)
                .padding(horizontal = Fit.side(size).dp, vertical = Fit.top(size).dp),
        ) { content() }
    }

    private fun said(h: Forecast.Hour, d: Forecast.Day?): String =
        "${h.temp} degrees, ${weatherWord(h)}" + if (d != null) ", between ${d.low} and ${d.high} today" else ""

    @Composable
    private fun Degrees(t: Int, dp: Float, ink: WeatherInk, modifier: GlanceModifier = GlanceModifier) =
        Text("$t°", style = WText.style(exactly(LocalContext.current, dp), ink.text, bold = true), maxLines = 1, modifier = modifier)

    @Composable
    private fun Tiny(now: Forecast.Hour, w: Float, h: Float, ink: WeatherInk) {
        val d = min(w, h)
        val both: @Composable () -> Unit = {
            WeatherPic(now, min(d * 0.52f, 44f), ink)
            if (w > h * 1.35f) Spacer(GlanceModifier.width(6.dp))
            Degrees(now.temp, min(d * 0.36f, 30f), ink)
        }
        val said = GlanceModifier.fillMaxSize().semantics { contentDescription = said(now, null) }
        if (w > h * 1.35f) Row(said, verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) { both() }
        else Column(said, verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) { both() }
    }

    /** One home-screen row: now, what's coming, today's high and low. */
    @Composable
    private fun Strip(here: Forecast.Hour, today: Forecast.Day?, f: Forecast, now: Long, w: Float, h: Float, ink: WeatherInk) {
        val ctx = LocalContext.current
        Row(GlanceModifier.fillMaxSize().semantics { contentDescription = said(here, today) }, verticalAlignment = Alignment.CenterVertically) {
            WeatherPic(here, min(h, 42f), ink)
            Spacer(GlanceModifier.width(8.dp))
            Degrees(here.temp, min(h * 0.7f, 32f), ink)
            Spacer(GlanceModifier.width(10.dp))
            Column(GlanceModifier.defaultWeight()) {
                Text(f.ahead(now) { hourLabel(ctx, it) } ?: weatherWord(here), style = WText.style(13.sp, ink.text, bold = true), maxLines = 1)
                if (today != null && h >= 36f) Text("High ${today.high}°, low ${today.low}°", style = WText.style(12.sp, ink.soft), maxLines = 1)
            }
        }
    }

    @Composable
    private fun Square(here: Forecast.Hour, today: Forecast.Day?, f: Forecast, now: Long, w: Float, h: Float, ink: WeatherInk, old: String?) {
        val ctx = LocalContext.current
        val scale = ctx.resources.configuration.fontScale
        val line = Fit.line(13f, scale)
        val pic = (min(w, h) * 0.36f).coerceIn(30f, 54f)
        val em = min(w * 0.42f, h * 0.36f).coerceIn(26f, 58f)
        val words = ((h - maxOf(pic, em * 1.17f) - 2f) / line).toInt()
        Column(GlanceModifier.fillMaxSize().semantics { contentDescription = said(here, today) }) {
            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Degrees(here.temp, em, ink, GlanceModifier.defaultWeight())
                WeatherPic(here, pic, ink)
            }
            Spacer(GlanceModifier.defaultWeight())
            // Tall and narrow: the next days, a line each.
            val dayRow = maxOf(line, 22f) + 5f
            val days = f.days(now).drop(1).take(((h - maxOf(pic, em * 1.2f) - line * 4f - 10f) / dayRow).toInt().coerceIn(0, 6))
            if (days.isNotEmpty()) {
                Text(weatherWord(here), style = WText.style(13.sp, ink.text, bold = true), maxLines = 1)
                old?.let { Text(it, style = WText.style(12.sp, ink.soft), maxLines = 1) }
                if (today != null) Text("${today.high}°  ${today.low}°", style = WText.style(12.sp, ink.soft), maxLines = 1)
                Spacer(GlanceModifier.defaultWeight())
                Days(days, dayRow, w, ink)
                return@Column
            }
            val ahead = f.ahead(now) { hourLabel(ctx, it) }
            if (words >= 1) Text(weatherWord(here), style = WText.style(13.sp, ink.text, bold = true), maxLines = 1)
            // Two lines for what's coming, with room for them; the age of an old forecast goes first.
            if (words >= 3) (old ?: ahead)?.let { Text(it, style = WText.style(12.sp, ink.soft), maxLines = if (words >= 4) 2 else 1) }
            if (words >= 2 && today != null) Text("${today.high}°  ${today.low}°", style = WText.style(12.sp, ink.soft), maxLines = 1)
        }
    }

    @Composable
    private fun Head(here: Forecast.Hour, today: Forecast.Day?, f: Forecast, now: Long, w: Float, h: Float, ink: WeatherInk) {
        val ctx = LocalContext.current
        Row(GlanceModifier.fillMaxWidth().height(h.dp).semantics { contentDescription = said(here, today) }, verticalAlignment = Alignment.CenterVertically) {
            WeatherPic(here, min(h, 50f), ink)
            Spacer(GlanceModifier.width(8.dp))
            Degrees(here.temp, 40f, ink)
            Spacer(GlanceModifier.width(12.dp))
            Column(GlanceModifier.defaultWeight(), horizontalAlignment = Alignment.End) {
                Text(f.ahead(now) { hourLabel(ctx, it) } ?: weatherWord(here), style = WText.style(13.sp, ink.text, bold = true).copy(textAlign = TextAlign.End), maxLines = 2)
                if (today != null) Text(if (w >= 230f) "High ${today.high}°, low ${today.low}°" else "${today.high}°  ${today.low}°", style = WText.style(12.sp, ink.soft), maxLines = 1)
            }
        }
    }

    /** A day a row: its sky, the chance of rain when there is one, and its low and high as a bar in the week's. */
    @Composable
    private fun Days(days: List<Forecast.Day>, row: Float, w: Float, ink: WeatherInk) {
        val ctx = LocalContext.current
        val lo = days.minOf { it.low }
        val hi = days.maxOf { it.high }
        val clock = clockOf(ctx)
        val scale = ctx.resources.configuration.fontScale.coerceIn(1f, 1.4f)
        val bar = w - (44f + 24f + 40f + 34f + 34f) * scale
        Column(GlanceModifier.fillMaxWidth()) {
            for (d in days) Row(
                GlanceModifier.fillMaxWidth().height(row.dp).semantics { contentDescription = "${dayName(d.date, clock)}: ${d.sky.word}, between ${d.low} and ${d.high}" },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(dayName(d.date, clock), style = WText.style(13.sp, ink.text), maxLines = 1, modifier = GlanceModifier.width((44 * scale).dp))
                Icon(Forecast.icon(d.sky, false, ink.sky), 22.dp, tint = null)
                if (w >= 170f * scale) Text(if (d.rain >= 30) "${d.rain}%" else "", style = WText.style(11.sp, ink.rain, bold = true).copy(textAlign = TextAlign.Center), maxLines = 1, modifier = GlanceModifier.width((40 * scale).dp))
                if (bar < 40f) Spacer(GlanceModifier.defaultWeight())
                if (w >= 106f * scale + 24f) Text("${d.low}°", style = WText.style(13.sp, ink.soft).copy(textAlign = TextAlign.End), maxLines = 1, modifier = GlanceModifier.width((30 * scale).dp))
                if (bar >= 40f) Box(GlanceModifier.defaultWeight().padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                    Image(ImageProvider(range(d, lo, hi, bar.toInt(), ink.sky)), contentDescription = null, contentScale = ContentScale.FillBounds, modifier = GlanceModifier.fillMaxWidth().height(5.dp))
                }
                Text("${d.high}°", style = WText.style(13.sp, ink.text, bold = true).copy(textAlign = TextAlign.End), maxLines = 1, modifier = GlanceModifier.width((30 * scale).dp))
            }
        }
    }

    private fun dayName(d: LocalDate, clock: Clock): String = d.dayOfWeek.getDisplayName(java.time.format.TextStyle.SHORT, clock.locale)

    companion object {
        const val OLD_MS = 3 * 60 * 60 * 1000L

        /** The sky behind the words. */
        fun backdrop(f: Forecast, here: Forecast.Hour, now: Long): Int = when {
            here.sky.wet || here.sky == Sky.FOG -> if (here.night) R.drawable.wx_back_night_wet else R.drawable.wx_back_wet
            f.dusk(now) -> R.drawable.wx_back_dusk
            here.night -> R.drawable.wx_back_night
            here.sky == Sky.CLOUDY -> R.drawable.wx_back_cloud
            else -> R.drawable.wx_back_day
        }

        /** Blue when it's cold, through gold, to terracotta when it's hot. */
        fun warmth(t: Int): Int {
            val stops = listOf(-2 to 0xFF7FA8E0, 10 to 0xFF7FC4D6, 18 to 0xFFA9CF9A, 24 to 0xFFF2CB6C, 31 to 0xFFEF9D5B, 38 to 0xFFDD6B4D)
            if (t <= stops.first().first) return stops.first().second.toInt()
            for ((a, b) in stops.zipWithNext()) if (t <= b.first) {
                val k = (t - a.first).toFloat() / (b.first - a.first)
                return androidx.core.graphics.ColorUtils.blendARGB(a.second.toInt(), b.second.toInt(), k)
            }
            return stops.last().second.toInt()
        }

        private fun range(d: Forecast.Day, lo: Int, hi: Int, wDp: Int, onSky: Boolean): Bitmap {
            val h = 15
            val w = (wDp * 3).coerceIn(60, 900)
            val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val c = Canvas(b)
            val p = Paint(Paint.ANTI_ALIAS_FLAG)
            p.color = if (onSky) 0x40FFFFFF else 0x33888888
            c.drawRoundRect(0f, 0f, w.toFloat(), h.toFloat(), h / 2f, h / 2f, p)
            val span = (hi - lo).coerceAtLeast(1).toFloat()
            val a = (d.low - lo) / span * (w - h)
            val z = (d.high - lo) / span * (w - h) + h
            p.color = -1
            p.shader = LinearGradient(a, 0f, z, 0f, warmth(d.low), warmth(d.high), Shader.TileMode.CLAMP)
            c.drawRoundRect(a, 0f, z, h.toFloat(), h / 2f, h / 2f, p)
            return b
        }
    }
}

/** Words and pictures on the sky, or on a widget's own background. */
class WeatherInk(val sky: Boolean) {
    val text: ColorProvider = if (sky) WColors.onColor else WColors.text
    val soft: ColorProvider = if (sky) WColors.onColorSoft else WColors.muted
    val rain: ColorProvider = if (sky) WColors.fixed(Color(0xFFD3E9FB)) else androidx.glance.color.ColorProvider(day = Color(0xFF2F6F9F), night = Color(0xFF8FC1E8))
}

private fun weatherWord(h: Forecast.Hour) = if (h.night) h.sky.nightWord else h.sky.word

@Composable
private fun WeatherPic(h: Forecast.Hour, dp: Float, ink: WeatherInk, modifier: GlanceModifier = GlanceModifier) = Icon(Forecast.icon(h.sky, h.night, ink.sky), dp.dp, tint = null, modifier = modifier)

/** "3 pm" or "15:00", as the phone's clock says it. */
internal fun hourLabel(ctx: Context, t: LocalDateTime): String =
    if (android.text.format.DateFormat.is24HourFormat(ctx)) "%02d:00".format(t.hour) else "${(t.hour + 11) % 12 + 1} ${if (t.hour < 12) "am" else "pm"}"

fun hourRowHeight(scale: Float): Float = Fit.line(12f, scale) * 2 + 28f

/** This hour and the next ones side by side: when, the sky, how warm. */
@Composable
fun HourRow(f: Forecast, now: Long, w: Float, ink: WeatherInk) {
    val ctx = LocalContext.current
    val scale = ctx.resources.configuration.fontScale
    val hours = f.hours(now, (w / (44f * scale.coerceIn(1f, 1.35f))).toInt().coerceIn(3, 9))
    Row(GlanceModifier.fillMaxWidth()) {
        hours.forEachIndexed { i, h ->
            val at = if (i == 0) "Now" else hourLabel(ctx, h.at)
            Column(
                GlanceModifier.defaultWeight().semantics { contentDescription = "$at: ${h.temp} degrees, ${weatherWord(h)}" + if (h.rain >= 30) ", ${h.rain} percent chance of rain" else "" },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(at, style = WText.style(12.sp, if (i == 0) ink.text else ink.soft, bold = i == 0), maxLines = 1)
                WeatherPic(h, 24f, ink, GlanceModifier.padding(vertical = 1.dp))
                Text("${h.temp}°", style = WText.style(12.sp, ink.text, bold = true), maxLines = 1)
            }
        }
    }
}

class WeatherWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = WeatherWidget()
}
