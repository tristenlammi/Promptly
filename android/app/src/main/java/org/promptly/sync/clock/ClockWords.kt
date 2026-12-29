package org.promptly.sync.clock

import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale

/** What was typed into the one box, understood. */
sealed interface Typed {
    data class Timer(val ms: Long, val name: String) : Typed

    /** [tomorrow]: not today, even if the time is still to come. */
    data class Alarm(val hour: Int, val minute: Int, val days: Set<DayOfWeek>, val name: String, val tomorrow: Boolean = false) : Typed
}

/**
 * Reading and writing times in words. No Android in here. The web page does the same
 * (`frontend/src/clock/words.ts`), and both are tested with `frontend/src/clock/words.cases.json`.
 */
object ClockWords {
    private val NUMBERS = mapOf(
        "one" to 1, "two" to 2, "three" to 3, "four" to 4, "five" to 5, "six" to 6, "seven" to 7, "eight" to 8, "nine" to 9, "ten" to 10, "eleven" to 11, "twelve" to 12,
        "fifteen" to 15, "twenty" to 20, "thirty" to 30, "forty" to 40, "fifty" to 50, "sixty" to 60, "ninety" to 90,
    )
    private const val UNIT = """(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)"""
    private val LENGTH = Regex("""(?<![\d:.])(\d+(?:[.,]\d+)?)\s*$UNIT(?![a-z])""")
    private val HALF_HOUR = Regex("""\b(?:half an hour|(?:a |1/2 )?half hour)\b""")
    private val AND_A_HALF = Regex("""\b(?:(an?|\d+)\s+(hours?|minutes?|mins?)\s+and\s+a\s+half|(\d+)\s+and\s+a\s+half\s+(hours?|minutes?|mins?))\b""")
    private val COUNTED = Regex("""\b(\d{1,2}):(\d\d):(\d\d)\b""")
    private val TIME = Regex("""(?<![\d:.])(\d{1,2})(?:[:.](\d\d))?\s*(a\.?m\.?|p\.?m\.?)?(?![\d:a-z])""")
    private const val FILLER = """(?:set|start|wake me(?: up)?|a|an|the|my|for|at|on|of|in|and|please|every|each|tomorrow|tonight|this|morning|afternoon|evening|day|days|daily|everyday|weekdays?|weekends?|o'?clock)"""
    private val FIRST = Regex("^$FILLER\\b\\s*")
    private val LAST = Regex("\\s*\\b$FILLER$")
    private val PAST = Regex("""\b(\d{1,2}|half|quarter)\s+(past|to)\s+(\d{1,2})\b""")

    // The start of a day's name is enough, but not "sunscreen" or "wedding".
    private val DAYS = listOf(
        DayOfWeek.MONDAY to "mon(?:days?)?", DayOfWeek.TUESDAY to "tue(?:s|sdays?)?", DayOfWeek.WEDNESDAY to "wed(?:s|nesdays?)?", DayOfWeek.THURSDAY to "thu(?:rs?|rsdays?)?",
        DayOfWeek.FRIDAY to "fri(?:days?)?", DayOfWeek.SATURDAY to "sat(?:urdays?)?", DayOfWeek.SUNDAY to "sun(?:days?)?",
    ).map { (d, r) -> d to Regex("\\b$r\\b") }
    val WEEKDAYS: Set<DayOfWeek> = DayOfWeek.entries.take(5).toSet()
    val WEEKEND: Set<DayOfWeek> = setOf(DayOfWeek.SATURDAY, DayOfWeek.SUNDAY)

    /** "eggs 7 min", "1h 20", "half an hour", "6:15 weekdays", "gym 6pm mon wed". Null: neither. */
    fun read(typed: String, twentyFour: Boolean = false): Typed? {
        val s = typed.lowercase(Locale.ROOT).trim().replace(Regex("[a-z]+")) { NUMBERS[it.value]?.toString() ?: it.value }
        return when (val t = timer(s) ?: if (LENGTH.containsMatchIn(s)) null else alarm(s, twentyFour)) {
            is Typed.Timer -> t.copy(name = asTyped(t.name, typed))
            is Typed.Alarm -> t.copy(name = asTyped(t.name, typed))
            null -> null
        }
    }

    /** With the capitals it was typed with. */
    private fun asTyped(name: String, typed: String): String {
        val at = typed.indexOf(name, ignoreCase = true)
        return (if (at < 0 || name.isEmpty()) name else typed.substring(at, at + name.length)).cap()
    }

    private fun timer(s: String): Typed.Timer? {
        var ms = 0.0
        var rest = s
        fun unit(u: String) = when (u[0]) { 'h' -> 3_600_000.0; 'm' -> 60_000.0; else -> 1000.0 }
        rest = COUNTED.replace(rest) { m ->
            ms += m.groupValues[1].toInt() * 3_600_000.0 + m.groupValues[2].toInt() * 60_000.0 + m.groupValues[3].toInt() * 1000.0
            " "
        }
        rest = AND_A_HALF.replace(rest) { m ->
            val n = m.groupValues[1].ifEmpty { m.groupValues[3] }
            ms += ((n.toIntOrNull() ?: 1) + 0.5) * unit(m.groupValues[2].ifEmpty { m.groupValues[4] })
            " "
        }
        rest = HALF_HOUR.replace(rest) { ms += 1_800_000.0; " " }
        // "an hour", "a minute"
        rest = Regex("""\ban?\s+(hour|minute)\b""").replace(rest) { m -> ms += unit(m.groupValues[1]); " " }
        // "1h 20": what follows the hours is minutes.
        rest = Regex("""(\d+)\s*(?:h|hrs?|hours?)\s*(?:and\s+)?(\d{1,2})(?!\s*[a-z:.\d])""").replace(rest) { m ->
            ms += m.groupValues[1].toInt() * 3_600_000.0 + m.groupValues[2].toInt() * 60_000.0
            " "
        }
        rest = LENGTH.replace(rest) { m -> ms += m.groupValues[1].replace(',', '.').toDouble() * unit(m.groupValues[2]); " " }
        val whole = Math.round(ms / 1000) * 1000
        return if (whole in 1000..Clock.LONGEST_MS) Typed.Timer(whole, name(rest)) else null
    }

    private fun alarm(typed: String, twentyFour: Boolean): Typed.Alarm? {
        val s = PAST.replace(typed) { m ->
            val n = when (val w = m.groupValues[1]) { "half" -> 30; "quarter" -> 15; else -> w.toInt() }
            val hour = m.groupValues[3].toInt()
            if (m.groupValues[2] == "past") "%d:%02d".format(hour, n) else "%d:%02d".format((hour + 11) % 12 + if (hour > 12) 12 else 0, 60 - n).replaceFirst(Regex("^0:"), "12:")
        }.replace(Regex("""\b(?:12 )?(?:noon|midday)\b"""), "12:00 pm").replace(Regex("""\b(?:12 )?midnight\b"""), "12:00 am")
        val m = TIME.find(s) ?: return null
        var hour = m.groupValues[1].toInt()
        val minute = m.groupValues[2].ifEmpty { "0" }.toInt()
        val half = m.groupValues[3].take(1)
        if (hour > 23 || minute > 59 || (half.isNotEmpty() && hour !in 1..12)) return null
        val late = Regex("""\b(?:tonight|evening|afternoon)\b""").containsMatchIn(s)
        val early = Regex("""\bmorning\b""").containsMatchIn(s)
        val written = m.groupValues[1].startsWith("0")
        hour = when {
            half == "p" -> hour % 12 + 12
            half == "a" -> hour % 12
            hour > 12 || hour == 0 || written -> hour
            late -> hour % 12 + 12
            twentyFour || early -> if (early) hour % 12 else hour
            // Nobody means four in the morning without saying so.
            hour in 1..4 -> hour + 12
            else -> hour
        }
        val rest = s.removeRange(m.range)
        val days = when {
            Regex("""\bweekdays?\b""").containsMatchIn(rest) -> WEEKDAYS
            Regex("""\bweekends?\b""").containsMatchIn(rest) -> WEEKEND
            Regex("""\b(?:every ?day|daily|each day)\b""").containsMatchIn(rest) -> DayOfWeek.entries.toSet()
            else -> DAYS.filter { (_, r) -> r.containsMatchIn(rest) }.map { it.first }.toSet()
        }
        var name = rest
        for ((_, r) in DAYS) name = r.replace(name, " ")
        return Typed.Alarm(hour, minute, days, name(name), Regex("""\btomorrow\b""").containsMatchIn(rest))
    }

    private fun name(rest: String): String {
        var n = rest.replace(Regex("""\b(?:timer|alarm)\b"""), " ").replace(Regex("""[,;:.!?]+"""), " ").trim().replace(Regex("""\s+"""), " ")
        while (true) {
            val less = LAST.replace(FIRST.replace(n, ""), "").trim()
            if (less == n) return n.take(60)
            n = less
        }
    }

    fun String.cap(): String = replaceFirstChar { it.titlecase(Locale.getDefault()) }

    // ------------------------------------------------------------ saying it
    /** "Weekdays", "Mon, Wed", "Once". */
    fun days(days: Set<DayOfWeek>, locale: Locale = Locale.getDefault()): String = when {
        days.isEmpty() -> "Once"
        days.size == 7 -> "Every day"
        days == WEEKDAYS -> "Weekdays"
        days == WEEKEND -> "Weekends"
        else -> days.sorted().joinToString(", ") { it.getDisplayName(TextStyle.SHORT, locale) }
    }

    /** "in 25 min", "in 13 h 45 min", then the day: "tomorrow", "on Friday". */
    fun ahead(at: Long, now: Long, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String {
        val min = ((at - now) + 59_999) / 60_000
        return when {
            min < 60 -> "in $min min"
            min < 1440 -> "in ${min / 60} h" + if (min % 60 > 0) " ${min % 60} min" else ""
            else -> {
                val day = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
                if (day == Instant.ofEpochMilli(now).atZone(zone).toLocalDate().plusDays(1)) "tomorrow" else "on " + day.dayOfWeek.getDisplayName(TextStyle.FULL, locale)
            }
        }
    }

    /** "7 minutes", "1 hour 20 minutes", "45 seconds". */
    fun length(ms: Long): String {
        val s = ms / 1000
        fun n(n: Long, w: String) = if (n == 0L) null else "$n $w${if (n == 1L) "" else "s"}"
        return listOfNotNull(n(s / 3600, "hour"), n(s / 60 % 60, "minute"), if (s >= 3600) null else n(s % 60, "second")).joinToString(" ").ifEmpty { "0 seconds" }
    }

    /** "7 min", "1 h 20 min": for a timer with no name. */
    fun short(ms: Long): String {
        val s = ms / 1000
        return listOfNotNull((s / 3600).takeIf { it > 0 }?.let { "$it h" }, (s / 60 % 60).takeIf { it > 0 }?.let { "$it min" }, (s % 60).takeIf { it > 0 && s < 3600 }?.let { "$it s" })
            .joinToString(" ").ifEmpty { "0 min" }
    }

    /** 1:05.3, for the stopwatch. */
    fun tenths(ms: Long): String {
        val t = ms / 100
        val h = t / 36_000
        return (if (h > 0) "%d:%02d".format(h, t / 600 % 60) else "${t / 600}") + ":%02d.%d".format(t / 10 % 60, t % 10)
    }
}
