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
    private val lock = Any()
    private val _state = MutableStateFlow(ClockState())
    val state: StateFlow<ClockState> = _state
    private var loaded = false

    /** Told after every change: sets the wake-ups, the notification and the widgets. */
    @Volatile var ringer: ((Context, ClockState) -> Unit)? = null

    private fun file(ctx: Context) = File(ctx.applicationContext.filesDir, "clock/clock.json")

    fun load(ctx: Context): ClockState = synchronized(lock) {
        if (!loaded) {
            _state.value = runCatching { parse(JSONObject(file(ctx).readText())) }.getOrDefault(ClockState())
            loaded = true
        }
        _state.value
    }

    fun change(ctx: Context, how: (ClockState) -> ClockState): ClockState {
        val now = synchronized(lock) {
            val was = load(ctx)
            val made = how(was)
            if (made == was) return was
            val next = made.copy(version = was.version + 1)
            val f = file(ctx)
            f.parentFile?.mkdirs()
            val tmp = File(f.parentFile, "clock.json.tmp")
            tmp.writeText(json(next).toString())
            if (!tmp.renameTo(f)) {
                f.delete()
                tmp.renameTo(f)
            }
            _state.value = next
            next
        }
        ringer?.invoke(ctx.applicationContext, now)
        return now
    }

    // ------------------------------------------------------------ timers
    fun startTimer(ctx: Context, ms: Long, label: String = "", now: Long = System.currentTimeMillis()): ClockTimer {
        val t = ClockTimer(UUID.randomUUID().toString(), label.trim().take(60), ms, now + ms)
        change(ctx) { it.copy(timers = it.timers + t) }
        return t
    }

    fun pause(ctx: Context, id: String, now: Long = System.currentTimeMillis()) = timer(ctx, id) { if (it.paused || it.ringing) it else it.copy(leftMs = it.left(now)) }

    fun resume(ctx: Context, id: String, now: Long = System.currentTimeMillis()) = timer(ctx, id) { t -> t.leftMs?.let { t.copy(endsAt = now + it, leftMs = null) } ?: t }

    /** More (or, below zero, less) time. A ringing timer stops ringing and runs on. */
    fun add(ctx: Context, id: String, ms: Long, now: Long = System.currentTimeMillis()) = timer(ctx, id) { t ->
        val left = (t.left(now) + ms).coerceAtLeast(1000)
        t.copy(totalMs = maxOf(t.totalMs, left), endsAt = now + left, leftMs = if (t.paused) left else null, ringing = false)
    }

    /** Stop it and take it away, ringing or not. */
    fun cancelTimer(ctx: Context, id: String) = change(ctx) { s -> s.copy(timers = s.timers.filterNot { it.id == id }) }

    private fun timer(ctx: Context, id: String, how: (ClockTimer) -> ClockTimer) =
        change(ctx) { s -> s.copy(timers = s.timers.map { if (it.id == id) how(it) else it }) }

    // ------------------------------------------------------------ alarms
    /** Add an alarm, or replace the one with its id. */
    fun save(ctx: Context, alarm: ClockAlarm) = change(ctx) { s ->
        s.copy(alarms = (s.alarms.filterNot { it.id == alarm.id } + alarm).sortedWith(compareBy({ it.hour }, { it.minute })))
    }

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
                )
            },
            version = j.optInt("version"),
        )
    }
}
