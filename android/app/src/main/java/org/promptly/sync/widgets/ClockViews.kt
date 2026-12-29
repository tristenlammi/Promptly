package org.promptly.sync.widgets

import org.promptly.sync.clock.ClockAlarm
import org.promptly.sync.clock.ClockState
import org.promptly.sync.clock.ClockTimer
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale

/*
 * What the Clock, Timers and Alarms widgets say, worked out from the phone's own
 * timers and alarms: pure functions, tested on their own.
 */

/** One line of a list of alarms. */
data class AlarmRow(val id: String, val time: String, val about: String, val on: Boolean, val ringing: Boolean)

object ClockWords {
    /** What a new Timers widget offers, in minutes. */
    val PRESETS = listOf(3, 5, 10, 15, 30, 60)
    /** What there is to choose from in its settings. */
    val CHOICES = listOf(1, 2, 3, 4, 5, 7, 10, 12, 15, 20, 25, 30, 45, 60, 90, 120)
    const val MAX_PRESETS = 8

    /** "5" and "min"; "1" and "hour"; "1½" and "hours". */
    fun preset(minutes: Int): Pair<String, String> = when {
        minutes == 60 -> "1" to "hour"
        minutes % 60 == 0 -> "${minutes / 60}" to "hours"
        minutes == 90 -> "1½" to "hours"
        else -> "$minutes" to "min"
    }

    /** For TalkBack: "5 minutes". */
    fun presetSaid(minutes: Int): String = preset(minutes).let { (n, unit) -> if (unit == "min") "$n minute" + (if (minutes == 1) "" else "s") else "$n $unit" }

    /** Only whole minutes the widget can start, in order, no more than fit. */
    fun presets(saved: String?): List<Int> =
        saved?.split(',')?.mapNotNull { it.trim().toIntOrNull() }?.filter { it in 1..24 * 60 }?.distinct()?.sorted()?.take(MAX_PRESETS)?.ifEmpty { null } ?: PRESETS

    /** "4:05", "1:02:09": what a paused timer has left. Rounded up, as a countdown reads. */
    fun left(ms: Long): String {
        val s = (ms + 999) / 1000
        return if (s >= 3600) "%d:%02d:%02d".format(Locale.ROOT, s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(Locale.ROOT, s / 60, s % 60)
    }

    /** How wide a countdown can get, in ems of its text size: "1:02:09" needs more room than "04:05". */
    fun ems(ms: Long): Float = when {
        ms >= 36_000_000 -> 4.0f
        ms >= 3_600_000 -> 3.45f
        // The phone's own countdown always writes the minutes in two digits: "04:05".
        else -> 2.75f
    }

    /** Not the ones you've hidden, nor one that's over on another device. */
    fun shown(timers: List<ClockTimer>, now: Long): List<ClockTimer> = timers.filterNot { it.hidden || (!it.ringsHere && it.over(now)) }

    /** Ringing ones first, then what runs out soonest; paused ones last. */
    fun order(timers: List<ClockTimer>): List<ClockTimer> =
        timers.sortedWith(compareBy({ if (it.ringing) 0 else if (it.paused) 2 else 1 }, { it.leftMs ?: it.endsAt }))

    /** The [n] that matter most, in the order they were started: pausing one doesn't move
     *  the buttons from under your finger. */
    fun steady(timers: List<ClockTimer>, n: Int): List<ClockTimer> = order(timers).take(n).toSet().let { keep -> timers.filter { it in keep } }

    /** What a timer is called: its name, else how long it was for. */
    fun name(t: ClockTimer): String = t.label.ifBlank {
        val m = t.totalMs / 60_000
        val s = t.totalMs / 1000 % 60
        when {
            s != 0L && m == 0L -> "$s seconds"
            s != 0L -> "$m min $s s"
            else -> minutesLabel(m)
        }
    }

    /** "Every day", "Weekdays", "Weekends", "Mon, Wed", or nothing for a one-off. */
    fun days(days: Set<DayOfWeek>, locale: Locale = Locale.getDefault()): String {
        val weekend = setOf(DayOfWeek.SATURDAY, DayOfWeek.SUNDAY)
        return when {
            days.isEmpty() -> ""
            days.size == 7 -> "Every day"
            days == weekend -> "Weekends"
            days == DayOfWeek.entries.toSet() - weekend -> "Weekdays"
            else -> days.sorted().joinToString(", ") { it.getDisplayName(TextStyle.SHORT, locale) }
        }
    }

    /** "6:30" and "am", so the am can be small; "06:30" and nothing. */
    fun split(time: String): Pair<String, String> = Regex("^([\\d:.]+)[\\s\u202f\u00a0]+(.+)$").find(time)?.destructured?.let { (a, b) -> a to b } ?: (time to "")

    /** The day an alarm rings next: "Today", "Tomorrow", "Wed 12". */
    fun day(at: Long, now: Long, clock: Clock): String {
        fun d(ms: Long) = Instant.ofEpochMilli(ms).atZone(clock.zone).toLocalDate()
        return clock.day(d(at), d(now))
    }

    /** Under the next alarm: "Tomorrow · Gym", "Snoozed · Gym", "Ringing now". */
    fun next(a: ClockAlarm, at: Long, now: Long, clock: Clock): String = listOf(
        when {
            a.ringing -> "Ringing now"
            a.snoozedTo == at -> "Snoozed"
            else -> day(at, now, clock)
        },
        a.label,
    ).filter { it.isNotBlank() }.joinToString(" · ")

    /** Every alarm but [without], soonest time of day first, as it reads in the list. */
    fun rows(state: ClockState, now: Long, clock: Clock, without: String? = null): List<AlarmRow> = state.alarms.filter { it.id != without }
        .sortedWith(compareBy({ !it.on }, { it.next(now, clock.zone) ?: Long.MAX_VALUE }, { it.hour }, { it.minute }))
        .map { a ->
            val on = a.next(now, clock.zone)
            val days = days(a.days, clock.locale)
            val about = listOf(a.label, if (a.skip != null && a.on && days.isNotEmpty()) "Next ${day(on ?: now, now, clock)}" else days.ifBlank { if (a.on && on != null) day(on, now, clock) else "" })
            AlarmRow(a.id, clock.time(LocalTime.of(a.hour, a.minute)), about.filter { it.isNotBlank() }.joinToString(" · "), a.on, a.ringing)
        }

    /** When these widgets next need drawing again: an alarm's moment, a timer running out. */
    fun moments(state: ClockState, now: Long): List<Long> =
        shown(state.timers, now).filter { !it.paused && !it.ringing }.map { it.endsAt } + listOfNotNull(state.nextAlarm(now)?.second)
}

/** The clock's faces, as saved in a widget's settings. */
enum class ClockFace(val key: String, val label: String, val about: String) {
    DIAL("dial", "Dial", "Hands and numbers, with a second hand"),
    ORBIT("orbit", "Orbit", "The hour and the minute going round as two balls"),
    DIGITS("digits", "Digits", "The time as big as it fits"),
    WORLD("world", "World", "Your time, and the time where they are");

    companion object {
        fun of(key: String?): ClockFace = entries.firstOrNull { it.key == key } ?: DIAL
    }
}

/** A place on the World clock. */
data class City(val zone: String, val name: String)

object Cities {
    const val MAX = 6

    /** "Los Angeles" from "America/Los_Angeles". */
    fun name(zone: String): String = zone.substringAfterLast('/').replace('_', ' ')

    fun valid(zone: String): Boolean = '/' in zone && !zone.startsWith("Etc/") && runCatching { ZoneId.of(zone) }.isSuccess

    /** The places chosen; with none, a few big ones that aren't home. */
    fun of(saved: String?, home: ZoneId): List<City> {
        val picked = saved?.split(',')?.map { it.trim() }?.filter(::valid)?.distinct()?.take(MAX).orEmpty()
        val zones = picked.ifEmpty { listOf("Europe/London", "America/New_York", "Asia/Tokyo", "Australia/Sydney", "America/Los_Angeles").filter { it != home.id }.take(4) }
        return zones.map { City(it, name(it)) }
    }

    /** Everywhere there is, for the settings' search ("new y" finds New York). */
    fun search(q: String): List<City> {
        val words = q.trim().lowercase(Locale.ROOT)
        val all = java.util.TimeZone.getAvailableIDs().filter { valid(it) && !it.startsWith("SystemV/") && !it.startsWith("US/") && !it.startsWith("Canada/") && !it.startsWith("Brazil/") && !it.startsWith("Mexico/") && !it.startsWith("Chile/") }
        return all.map { City(it, name(it)) }
            .filter { words.isBlank() || it.name.lowercase(Locale.ROOT).startsWith(words) || it.name.lowercase(Locale.ROOT).contains(" $words") }
            .distinctBy { it.name }.sortedBy { it.name }.take(30)
    }
}
