package org.promptly.sync.clock

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.util.UUID

/** A timer. Running: it rings at [endsAt] (wall clock, ms). Paused: [leftMs] is what was left.
 *  [ringing] from the moment it runs out until it's stopped. */
data class ClockTimer(
    val id: String,
    val label: String,
    val totalMs: Long,
    val endsAt: Long,
    val leftMs: Long? = null,
    val ringing: Boolean = false,
) {
    val paused: Boolean get() = leftMs != null
    fun left(now: Long): Long = (leftMs ?: (endsAt - now)).coerceAtLeast(0)
}

/** An alarm. [days] empty: it rings once, then turns itself off. [skip]: the one day a
 *  repeating alarm is quiet ("not tomorrow"). [snoozedTo]: when it rings again (ms). */
data class ClockAlarm(
    val id: String,
    val label: String,
    val hour: Int,
    val minute: Int,
    val days: Set<DayOfWeek> = emptySet(),
    val on: Boolean = true,
    val skip: LocalDate? = null,
    val snoozedTo: Long? = null,
    val ringing: Boolean = false,
    /** When it's set to ring (ms), worked out at every change: what [Clock] goes by to
     *  tell an alarm that's due from one that was missed while the phone was off. */
    val at: Long? = null,
) {
    /** When it rings next after [now] (ms), or null while it's off. */
    fun next(now: Long, zone: ZoneId = ZoneId.systemDefault()): Long? {
        if (!on) return null
        snoozedTo?.let { if (it > now) return it }
        val at = LocalTime.of(hour, minute)
        val today = LocalDateTime.ofInstant(java.time.Instant.ofEpochMilli(now), zone).toLocalDate()
        for (ahead in 0L..14L) {
            val day = today.plusDays(ahead)
            if (day == skip || (days.isNotEmpty() && day.dayOfWeek !in days)) continue
            val ms = day.atTime(at).atZone(zone).toInstant().toEpochMilli()
            if (ms > now) return ms
        }
        return null
    }
}

data class ClockState(
    val timers: List<ClockTimer> = emptyList(),
    val alarms: List<ClockAlarm> = emptyList(),
    /** Moves on every change, so a widget redraws. */
    val version: Int = 0,
) {
    /** The alarm that rings next, with when. */
    fun nextAlarm(now: Long): Pair<ClockAlarm, Long>? =
        alarms.mapNotNull { a -> a.next(now)?.let { a to it } }.minByOrNull { it.second }
}

/**
 * The timers and alarms of this phone, for the Clock app, the voice assistant and the
 * widgets. All of them read [state] (after [load]) and change it with the functions here;
 * [ringer] sets the phone's own wake-up for whatever rings next, so nothing depends on the
 * server or a connection. Kept in ``files/clock/clock.json``.
 */
object Clock {
    /** Later than this (the phone was off), an alarm was missed instead of ringing now. */
    const val LATE_MS = 10 * 60_000L
    const val SNOOZE_MS = 10 * 60_000L

    private val lock = Any()
    private val _state = MutableStateFlow(ClockState())
    val state: StateFlow<ClockState> = _state
    private var loaded = false

    /** What the phone's own clock was ahead of its time since starting, when this was last
     *  saved: how far timers move when somebody changes the time. */
    private var offset: Long? = null

    /** Told after every change: sets the wake-ups, the notification and the widgets. */
    @Volatile var ringer: ((Context, ClockState) -> Unit)? = null

    /** Told what was missed while the phone was off: "Alarm for 6:30 am", … */
    @Volatile var missed: ((Context, List<ClockAlarm>, List<ClockTimer>) -> Unit)? = null

    /** Where it can be read before the phone's first unlock, so an alarm still rings after
     *  the phone restarted itself in the night. */
    private fun file(ctx: Context) = File(ctx.applicationContext.createDeviceProtectedStorageContext().filesDir, "clock/clock.json")

    fun load(ctx: Context): ClockState = synchronized(lock) {
        if (!loaded) {
            val saved = runCatching { JSONObject(file(ctx).readText()) }.getOrNull()
            _state.value = saved?.let { runCatching { parse(it) }.getOrNull() } ?: ClockState()
            offset = saved?.let { if (it.isNull("offset")) null else it.optLong("offset") }
            loaded = true
        }
        _state.value
    }

    /** Change something. Whatever has run out by [now] starts ringing first. */
    fun change(ctx: Context, now: Long = System.currentTimeMillis(), how: (ClockState) -> ClockState = { it }): ClockState {
        val lateAlarms = mutableListOf<ClockAlarm>()
        val lateTimers = mutableListOf<ClockTimer>()
        val state = synchronized(lock) {
            val was = load(ctx)
            val made = plan(how(settle(was, now, lateAlarms, lateTimers)), now)
            if (made == was) return@synchronized was
            val next = made.copy(version = was.version + 1)
            write(ctx, next)
            next
        }
        ringer?.invoke(ctx.applicationContext, state)
        if (lateAlarms.isNotEmpty() || lateTimers.isNotEmpty()) missed?.invoke(ctx.applicationContext, lateAlarms, lateTimers)
        return state
    }

    private fun write(ctx: Context, next: ClockState) {
        offset = System.currentTimeMillis() - android.os.SystemClock.elapsedRealtime()
        val f = file(ctx)
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, "clock.json.tmp")
        tmp.writeText(json(next).put("offset", offset).toString())
        if (!tmp.renameTo(f)) {
            f.delete()
            tmp.renameTo(f)
        }
        _state.value = next
    }

    /** Due now: it rings. Due long ago: it was missed. */
    internal fun settle(s: ClockState, now: Long, lateAlarms: MutableList<ClockAlarm>, lateTimers: MutableList<ClockTimer>): ClockState = s.copy(
        timers = s.timers.mapNotNull { t ->
            when {
                t.ringing || t.paused || t.endsAt > now -> t
                now - t.endsAt <= LATE_MS -> t.copy(ringing = true)
                else -> null.also { lateTimers += t }
            }
        },
        alarms = s.alarms.map { a ->
            val at = a.at
            when {
                !a.on || a.ringing || at == null || at > now -> a
                now - at <= LATE_MS -> a.copy(ringing = true, snoozedTo = null)
                else -> a.copy(on = a.days.isNotEmpty(), snoozedTo = null).also { lateAlarms += a }
            }
        },
    )

    private fun plan(s: ClockState, now: Long): ClockState = s.copy(alarms = s.alarms.map { a -> if (a.ringing) a else a.copy(at = a.next(now)) })

    /** The time or the time zone was changed. Timers keep the time they had left, alarms
     *  keep their time on the clock. */
    fun timeChanged(ctx: Context) {
        synchronized(lock) {
            val s = load(ctx)
            val moved = offset?.let { System.currentTimeMillis() - android.os.SystemClock.elapsedRealtime() - it } ?: 0L
            write(ctx, s.copy(
                timers = s.timers.map { if (it.paused || it.ringing) it else it.copy(endsAt = it.endsAt + moved) },
                alarms = s.alarms.map { a ->
                    val now = System.currentTimeMillis()
                    val due = a.at != null && a.at <= now && now - a.at <= LATE_MS
                    a.copy(snoozedTo = a.snoozedTo?.plus(moved), at = if (a.ringing || due) a.at else null)
                },
            ))
        }
        change(ctx)
    }

    // ------------------------------------------------------------ timers
    fun startTimer(ctx: Context, ms: Long, label: String = "", now: Long = System.currentTimeMillis()): ClockTimer {
        val t = ClockTimer(UUID.randomUUID().toString(), label.trim().take(60), ms, now + ms)
        change(ctx, now) { it.copy(timers = it.timers + t) }
        return t
    }

    fun pause(ctx: Context, id: String, now: Long = System.currentTimeMillis()) = timer(ctx, id, now) { if (it.paused || it.ringing) it else it.copy(leftMs = it.left(now)) }

    fun resume(ctx: Context, id: String, now: Long = System.currentTimeMillis()) = timer(ctx, id, now) { t -> t.leftMs?.let { t.copy(endsAt = now + it, leftMs = null) } ?: t }

    /** More (or, below zero, less) time. A ringing timer stops ringing and runs on. */
    fun add(ctx: Context, id: String, ms: Long, now: Long = System.currentTimeMillis()) = timer(ctx, id, now) { t ->
        val left = (t.left(now) + ms).coerceAtLeast(1000)
        t.copy(totalMs = maxOf(t.totalMs, left), endsAt = now + left, leftMs = if (t.paused) left else null, ringing = false)
    }

    /** Stop it and take it away, ringing or not. */
    fun cancelTimer(ctx: Context, id: String) = change(ctx) { s -> s.copy(timers = s.timers.filterNot { it.id == id }) }

    private fun timer(ctx: Context, id: String, now: Long, how: (ClockTimer) -> ClockTimer) =
        change(ctx, now) { s -> s.copy(timers = s.timers.map { if (it.id == id) how(it) else it }) }

    // ------------------------------------------------------------ alarms
    /** Add an alarm, or replace the one with its id. */
    fun save(ctx: Context, alarm: ClockAlarm) = change(ctx) { s ->
        s.copy(alarms = (s.alarms.filterNot { it.id == alarm.id } + alarm).sortedWith(compareBy({ it.hour }, { it.minute })))
    }

    /** Stop it ringing. One that isn't on certain days is off after that. */
    fun stopAlarm(ctx: Context, id: String) = alarm(ctx, id) { it.copy(ringing = false, snoozedTo = null, on = it.on && it.days.isNotEmpty()) }

    fun snooze(ctx: Context, id: String, ms: Long = SNOOZE_MS, now: Long = System.currentTimeMillis()) =
        change(ctx, now) { s -> s.copy(alarms = s.alarms.map { if (it.id == id) it.copy(ringing = false, on = true, snoozedTo = now + ms) else it }) }

    fun turn(ctx: Context, id: String, on: Boolean) = alarm(ctx, id) { it.copy(on = on, skip = null, snoozedTo = null, ringing = false) }

    fun delete(ctx: Context, id: String) = change(ctx) { s -> s.copy(alarms = s.alarms.filterNot { it.id == id }) }

    fun alarm(ctx: Context, id: String, how: (ClockAlarm) -> ClockAlarm) =
        change(ctx) { s -> s.copy(alarms = s.alarms.map { if (it.id == id) how(it) else it }) }

    // ------------------------------------------------------------ the file
    fun json(s: ClockState): JSONObject = JSONObject().put("version", s.version)
        .put("timers", JSONArray(s.timers.map {
            JSONObject().put("id", it.id).put("label", it.label).put("total", it.totalMs).put("ends", it.endsAt).put("left", it.leftMs ?: JSONObject.NULL).put("ringing", it.ringing)
        }))
        .put("alarms", JSONArray(s.alarms.map {
            JSONObject().put("id", it.id).put("label", it.label).put("hour", it.hour).put("minute", it.minute).put("days", JSONArray(it.days.map(DayOfWeek::getValue).sorted()))
                .put("on", it.on).put("skip", it.skip?.toString() ?: JSONObject.NULL).put("snoozed", it.snoozedTo ?: JSONObject.NULL).put("ringing", it.ringing)
                .put("at", it.at ?: JSONObject.NULL)
        }))

    fun parse(j: JSONObject): ClockState {
        fun JSONArray?.each(): List<JSONObject> = this?.let { a -> (0 until a.length()).mapNotNull(a::optJSONObject) }.orEmpty()
        return ClockState(
            timers = j.optJSONArray("timers").each().map {
                ClockTimer(it.getString("id"), it.optString("label"), it.getLong("total"), it.getLong("ends"), if (it.isNull("left")) null else it.getLong("left"), it.optBoolean("ringing"))
            },
            alarms = j.optJSONArray("alarms").each().map { a ->
                val days = a.optJSONArray("days")
                ClockAlarm(
                    a.getString("id"), a.optString("label"), a.getInt("hour"), a.getInt("minute"),
                    days?.let { d -> (0 until d.length()).map { DayOfWeek.of(d.getInt(it)) }.toSet() }.orEmpty(),
                    a.optBoolean("on", true), if (a.isNull("skip")) null else LocalDate.parse(a.getString("skip")),
                    if (a.isNull("snoozed")) null else a.getLong("snoozed"), a.optBoolean("ringing"),
                    if (a.isNull("at")) null else a.getLong("at"),
                )
            },
            version = j.optInt("version"),
        )
    }
}
