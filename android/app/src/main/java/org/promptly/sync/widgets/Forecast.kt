package org.promptly.sync.widgets

import org.json.JSONArray
import org.json.JSONObject
import org.promptly.sync.R
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit

/** What the sky does, as one picture and one word. */
enum class Sky(val word: String, val nightWord: String, val wet: Boolean = false) {
    CLEAR("Sunny", "Clear"), PARTLY("Mostly sunny", "Mostly clear"), CLOUDY("Cloudy", "Cloudy"), FOG("Foggy", "Foggy"),
    DRIZZLE("Drizzle", "Drizzle", true), RAIN("Rain", "Rain", true), SNOW("Snow", "Snow", true), STORM("Storms", "Storms", true);

    companion object {
        /** A WMO weather code (the server's `today/weather.sky`). */
        fun of(code: Int): Sky = when (code) {
            0 -> CLEAR
            1, 2 -> PARTLY
            45, 48 -> FOG
            in 51..57 -> DRIZZLE
            in 61..67, in 80..82 -> RAIN
            in 71..77, 85, 86 -> SNOW
            in 95..99 -> STORM
            else -> CLOUDY
        }
    }
}

/**
 * The week's forecast for Home as the phone keeps it: every hour of seven days,
 * so the widget goes on being right (the hour, the day) with no signal until
 * the forecast runs out. Pure: worked out from what was saved and the time now.
 */
class Forecast(
    /** When the server worked it out. */
    val at: Long,
    val zone: ZoneId,
    private val from: LocalDateTime,
    private val temps: List<Double?>,
    private val codes: List<Int?>,
    private val rain: List<Int?>,
    private val dayRows: List<Day>,
) {
    data class Hour(val at: LocalDateTime, val temp: Int, val sky: Sky, val rain: Int, val night: Boolean)
    data class Day(val date: LocalDate, val sky: Sky, val high: Int, val low: Int, val rain: Int = 0, val rise: LocalDateTime? = null, val set: LocalDateTime? = null)

    fun local(now: Long): LocalDateTime = LocalDateTime.ofInstant(Instant.ofEpochMilli(now), zone)

    private fun hour(i: Int): Hour? {
        val t = temps.getOrNull(i) ?: return null
        val c = codes.getOrNull(i) ?: return null
        val at = from.plusHours(i.toLong())
        return Hour(at, Math.round(t).toInt(), Sky.of(c), rain.getOrNull(i) ?: 0, night(at))
    }

    fun night(at: LocalDateTime): Boolean {
        val d = dayRows.firstOrNull { it.date == at.toLocalDate() }
        return if (d?.rise != null && d.set != null) at.plusMinutes(30).isBefore(d.rise) || !at.isBefore(d.set) else at.hour < 6 || at.hour >= 19
    }

    /** This hour and the ones after it, [n] at most; empty once the forecast has run out. */
    fun hours(now: Long, n: Int): List<Hour> {
        val i = ChronoUnit.HOURS.between(from, local(now).truncatedTo(ChronoUnit.HOURS)).toInt()
        return if (i < 0) emptyList() else (i until i + n).mapNotNull(::hour)
    }

    fun current(now: Long): Hour? = hours(now, 1).firstOrNull()

    /** Today and the days after it. */
    fun days(now: Long): List<Day> = local(now).toLocalDate().let { today -> dayRows.filter { !it.date.isBefore(today) } }

    /** The one thing worth knowing about the next hours: "Rain likely from 3 pm", "Dry again by 5 pm"; null when nothing changes. */
    fun ahead(now: Long, label: (LocalDateTime) -> String): String? {
        val next = hours(now, 13)
        val here = next.firstOrNull() ?: return null
        fun wet(h: Hour) = h.sky.wet && h.rain >= LIKELY
        if (wet(here)) return next.firstOrNull { !wet(it) }?.let { "Dry again by ${label(it.at)}" } ?: "Wet for hours yet"
        val storm = next.firstOrNull { wet(it) && it.sky == Sky.STORM }
        val rain = next.firstOrNull(::wet) ?: return null
        val first = if (storm != null && storm.at == rain.at) "Storms" else if (rain.sky == Sky.SNOW) "Snow" else "Rain"
        return "$first likely from ${label(rain.at)}"
    }

    /** Is the sun near the horizon: half an hour before it rises to half an hour after, the same at sunset. */
    fun dusk(now: Long): Boolean {
        val t = local(now)
        val d = dayRows.firstOrNull { it.date == t.toLocalDate() } ?: return false
        return listOfNotNull(d.rise, d.set).any { kotlin.math.abs(ChronoUnit.MINUTES.between(it, t)) <= 40 }
    }

    companion object {
        const val LIKELY = 50

        fun parse(j: JSONObject?): Forecast? = runCatching {
            if (j == null || !j.has("hours")) return null
            val h = j.getJSONObject("hours")
            fun JSONArray.nums(): List<Double?> = (0 until length()).map { if (isNull(it)) null else optDouble(it).takeIf { d -> !d.isNaN() } }
            fun time(o: JSONObject, k: String) = o.text(k)?.let { runCatching { LocalDateTime.parse(it) }.getOrNull() }
            Forecast(
                at = OffsetDateTime.parse(j.getString("at")).toInstant().toEpochMilli(),
                // The hours are counted at this one offset, clock change or not.
                zone = if (j.has("offset")) ZoneOffset.ofTotalSeconds(j.optInt("offset")) else ZoneId.systemDefault(),
                from = LocalDateTime.parse(h.getString("from")),
                temps = h.getJSONArray("temp").nums(),
                codes = h.getJSONArray("code").nums().map { it?.toInt() },
                rain = h.getJSONArray("rain").nums().map { it?.toInt() },
                dayRows = j.optJSONArray("days").objects().mapNotNull { d ->
                    val hi = d.num("high") ?: return@mapNotNull null
                    val lo = d.num("low") ?: return@mapNotNull null
                    Day(LocalDate.parse(d.getString("date")), Sky.of(d.intOr("code", 3)), Math.round(hi).toInt(), Math.round(lo).toInt(), d.intOr("rain"), time(d, "rise"), time(d, "set"))
                },
            )
        }.getOrNull()

        /** The picture for a sky, on the widget's own background or [onSky]. */
        fun icon(s: Sky, night: Boolean, onSky: Boolean): Int = when (s) {
            Sky.CLEAR -> if (night) { if (onSky) R.drawable.wx_clear_night_sky else R.drawable.wx_clear_night } else if (onSky) R.drawable.wx_clear_sky else R.drawable.wx_clear
            Sky.PARTLY -> if (night) { if (onSky) R.drawable.wx_partly_night_sky else R.drawable.wx_partly_night } else if (onSky) R.drawable.wx_partly_sky else R.drawable.wx_partly
            Sky.CLOUDY -> if (onSky) R.drawable.wx_cloudy_sky else R.drawable.wx_cloudy
            Sky.FOG -> if (onSky) R.drawable.wx_fog_sky else R.drawable.wx_fog
            Sky.DRIZZLE -> if (onSky) R.drawable.wx_drizzle_sky else R.drawable.wx_drizzle
            Sky.RAIN -> if (onSky) R.drawable.wx_rain_sky else R.drawable.wx_rain
            Sky.SNOW -> if (onSky) R.drawable.wx_snow_sky else R.drawable.wx_snow
            Sky.STORM -> if (onSky) R.drawable.wx_storm_sky else R.drawable.wx_storm
        }
    }
}
