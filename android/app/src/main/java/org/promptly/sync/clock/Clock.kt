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
 *  [ringing] from the moment it runs out until it's stopped.
 *
 *  Your timers show on all your devices and ring on the one they were started on: [device] is
 *  empty for this phone. One started in a browser rings on your phones too, as the page may be
 *  long closed. [owner] is the name of whoever shared it with you: that one never rings here. */
data class ClockTimer(
    val id: String,
    val label: String,
    val totalMs: Long,
    val endsAt: Long,
    val leftMs: Long? = null,
    val ringing: Boolean = false,
    val device: String = "",
    val deviceName: String = "",
    val owner: String = "",
    /** The group it's shared with. */
    val group: String = "",
    val groupName: String = "",
    /** Somebody else's: this phone has said that it's done. */
    val told: Boolean = false,
    /** Somebody else's: put out of sight on this phone. */
    val hidden: Boolean = false,
    /** When it was last changed by hand (this phone's time), and whether the server has that. */
    val changed: Long = 0,
    val sent: Boolean = false,
    /** The server's number for the version this phone last had from it. */
    val rev: Int = 0,
    /** A rest between sets: a buzz and one short sound, then it's over by itself. */
    val soft: Boolean = false,
) {
    val paused: Boolean get() = leftMs != null
    val mine: Boolean get() = owner.isEmpty()
    val ringsHere: Boolean get() = mine && (device.isEmpty() || device == Clock.WEB)
    fun over(now: Long): Boolean = !paused && endsAt <= now
    fun left(now: Long): Long = (leftMs ?: (endsAt - now)).coerceAtLeast(0)
}

/** An alarm. [days] empty: it rings once, then turns itself off. [skip]: the one day a
 *  repeating alarm is quiet ("not tomorrow"). [snoozedTo]: when it rings again (ms). An alarm
 *  rings on one device: another phone of yours shows it ([device] isn't empty) and is silent. */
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
    /** Which of [Sounds]; empty is the usual one. */
    val sound: String = "",
    /** One of your home's routines, started when it rings. The server decides whether it may. */
    val routine: String = "",
    val routineName: String = "",
    val device: String = "",
    val deviceName: String = "",
    val changed: Long = 0,
    val sent: Boolean = false,
    val rev: Int = 0,
) {
    val ringsHere: Boolean get() = device.isEmpty()

    /** The day it would ring next if nothing were skipped, for "Skip tomorrow". */
    fun nextDay(now: Long, zone: ZoneId = ZoneId.systemDefault()): LocalDate? =
        copy(on = true, skip = null, snoozedTo = null).next(now, zone)?.let { java.time.Instant.ofEpochMilli(it).atZone(zone).toLocalDate() }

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

/** The stopwatch: [ranMs] before it was last started, [since] when that was (null: it's stopped).
 *  Kept with the rest, so it goes on when the app is closed. */
data class Stopwatch(val ranMs: Long = 0, val since: Long? = null, val laps: List<Long> = emptyList()) {
    val running: Boolean get() = since != null
    fun shown(now: Long): Long = ranMs + (since?.let { (now - it).coerceAtLeast(0) } ?: 0)
}

/** A place on the world clock. [who]: whose time it is, if you like ("Mum"). */
data class City(val zone: String, val name: String, val who: String = "")

/** A timer you've named before, to start again with one tap. */
data class QuickTimer(val name: String, val ms: Long)

/** Something taken away that the server hasn't been told about yet. */
data class Gone(val id: String, val alarm: Boolean, val changed: Long, val rev: Int = 0)

data class ClockState(
    val timers: List<ClockTimer> = emptyList(),
    val alarms: List<ClockAlarm> = emptyList(),
    /** Moves on every change, so a widget redraws. */
    val version: Int = 0,
    val watch: Stopwatch = Stopwatch(),
    val cities: List<City> = emptyList(),
    val recent: List<QuickTimer> = emptyList(),
    val citiesChanged: Long = 0,
    val citiesSent: Boolean = true,
    val citiesRev: Int = 0,
    val gone: List<Gone> = emptyList(),
) {
    /** Something the server hasn't heard about. */
    val unsent: Boolean get() = gone.isNotEmpty() || !citiesSent || timers.any { it.mine && !it.sent } || alarms.any { !it.sent }

    /** The alarm that rings next on this phone, with when. */
    fun nextAlarm(now: Long): Pair<ClockAlarm, Long>? =
        alarms.filter { it.ringsHere }.mapNotNull { a -> a.next(now)?.let { a to it } }.minByOrNull { it.second }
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

    /** A rest that was over longer ago than this isn't worth a buzz. */
    const val SOFT_LATE_MS = 15_000L

    /** The longest a page can ask for by itself ([SoftTimerActivity]). */
    const val SOFT_LONGEST_MS = 15 * 60_000L

    /** It rings for ten minutes ([RingService]); marked as ringing for longer than this, it isn't. */
    private const val STALE_MS = 15 * 60_000L

    /** [ClockTimer.device] of one started in a browser. */
    const val WEB = "web"

    private val lock = Any()
    private val _state = MutableStateFlow(ClockState())
    val state: StateFlow<ClockState> = _state
    private var loaded = false

    /** What the phone's own clock was ahead of its time since starting, when this was last
     *  saved: how far timers move when somebody changes the time. */
    private var offset: Long? = null

    /** Told after every change: sets the wake-ups, the notification and the widgets. */
    @Volatile var ringer: ((Context, ClockState) -> Unit)? = null

    /** Told after a change the server should hear about ([ClockSync]). */
    @Volatile var tell: ((Context) -> Unit)? = null

    /** Told when the clock is opened: has another device changed something? */
    @Volatile var look: ((Context) -> Unit)? = null

    /** Told when somebody's shared timer is done. */
    @Volatile var ended: ((Context, List<ClockTimer>) -> Unit)? = null

    /** Told when a soft timer is over. */
    @Volatile var softly: ((Context, ClockTimer) -> Unit)? = null

    /** Told which alarms began to ring that start something at home (not again after a snooze). */
    @Volatile var rang: ((Context, List<ClockAlarm>) -> Unit)? = null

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

    /** Change something. Whatever has run out by [now] starts ringing first. What you changed is
     *  marked for the server; [fromServer] is a change that came from there. */
    fun change(ctx: Context, now: Long = System.currentTimeMillis(), fromServer: Boolean = false, how: (ClockState) -> ClockState = { it }): ClockState {
        val lateAlarms = mutableListOf<ClockAlarm>()
        val lateTimers = mutableListOf<ClockTimer>()
        val done = mutableListOf<ClockTimer>()
        val soft = mutableListOf<ClockTimer>()
        var began = emptyList<ClockAlarm>()
        val state = synchronized(lock) {
            val was = load(ctx)
            val due = lapsed(was, settle(was, now, lateAlarms, lateTimers, done, soft))
            val changed = how(due)
            val made = plan(if (fromServer) changed else mark(due, changed, now), now)
            if (made == was) return@synchronized was
            val next = made.copy(version = was.version + 1)
            write(ctx, next)
            val before = was.alarms.associateBy { it.id }
            began = next.alarms.filter { it.ringing && it.routine.isNotEmpty() && before[it.id]?.let { b -> !b.ringing && b.snoozedTo == null } == true }
            next
        }
        ringer?.invoke(ctx.applicationContext, state)
        if (lateAlarms.isNotEmpty() || lateTimers.isNotEmpty()) missed?.invoke(ctx.applicationContext, lateAlarms, lateTimers)
        if (done.isNotEmpty()) ended?.invoke(ctx.applicationContext, done)
        soft.lastOrNull()?.let { softly?.invoke(ctx.applicationContext, it) }
        if (began.isNotEmpty()) rang?.invoke(ctx.applicationContext, began)
        if (state.unsent && !fromServer) tell?.invoke(ctx.applicationContext)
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

    /** What is different from before and was changed here: to be sent, with when. */
    internal fun mark(was: ClockState, s: ClockState, now: Long): ClockState {
        val timers = was.timers.associateBy { it.id }
        val alarms = was.alarms.associateBy { it.id }
        fun plain(t: ClockTimer) = t.copy(ringing = false, told = false, hidden = false, changed = 0, sent = false, rev = 0)
        fun plain(a: ClockAlarm) = a.copy(ringing = false, at = null, snoozedTo = null, changed = 0, sent = false, rev = 0)
        val kept = (s.timers.map { it.id } + s.alarms.map { it.id }).toSet()
        return s.copy(
            timers = s.timers.map { t -> if (!t.mine || timers[t.id]?.let(::plain) == plain(t)) t else t.copy(changed = now, sent = false) },
            alarms = s.alarms.map { a -> if (alarms[a.id]?.let(::plain) == plain(a)) a else a.copy(changed = now, sent = false) },
            gone = (s.gone + was.timers.filter { it.mine && it.id !in kept }.map { Gone(it.id, false, now, it.rev) } + was.alarms.filter { it.id !in kept }.map { Gone(it.id, true, now, it.rev) })
                .distinctBy { it.id }.filter { now - it.changed < KEEP_GONE_MS }.takeLast(200),
            citiesChanged = if (s.cities == was.cities) s.citiesChanged else now,
            citiesSent = if (s.cities == was.cities) s.citiesSent else false,
        )
    }

    /** What was missed while the phone was off is over everywhere, unless somebody changed it on
     *  another device since this phone last heard: so it's as old as what this phone knew. */
    private fun lapsed(was: ClockState, due: ClockState): ClockState {
        val kept = due.timers.map { it.id }.toSet()
        val on = was.alarms.associate { it.id to it.on }
        return due.copy(
            alarms = due.alarms.map { a -> if (on[a.id] == a.on) a else a.copy(changed = a.changed + 1, sent = false) },
            gone = due.gone + was.timers.filter { it.ringsHere && it.id !in kept }.map { Gone(it.id, false, it.changed + 1, it.rev) },
        )
    }

    /** As long as the server remembers what was stopped. */
    private const val KEEP_GONE_MS = 7 * 86_400_000L

    /** Due now: it rings. Due long ago: it was missed. */
    internal fun settle(
        s: ClockState, now: Long, lateAlarms: MutableList<ClockAlarm>, lateTimers: MutableList<ClockTimer>, done: MutableList<ClockTimer> = mutableListOf(),
        soft: MutableList<ClockTimer> = mutableListOf(),
    ): ClockState = s.copy(
        timers = s.timers.mapNotNull { t ->
            when {
                // Said once and gone; much later there's nothing left to say.
                t.soft && !t.paused && t.endsAt <= now -> null.also { if (t.ringsHere && now - t.endsAt <= SOFT_LATE_MS) soft += t }
                // The app was stopped while it rang, and only starts now: that was then.
                t.ringing && now - t.endsAt > STALE_MS -> null.also { lateTimers += t }
                t.ringing || t.paused || t.endsAt > now -> t
                // On another device, or somebody else's: it stays as done for a while, silently.
                !t.ringsHere -> if (now - t.endsAt > LATE_MS) null else if (t.mine || t.told) t else t.copy(told = true).also { done += it }
                now - t.endsAt <= LATE_MS -> t.copy(ringing = true)
                else -> null.also { lateTimers += t }
            }
        },
        alarms = s.alarms.map { a ->
            val at = a.at
            when {
                a.ringing && at != null && now - at > STALE_MS -> a.copy(on = a.days.isNotEmpty(), ringing = false, snoozedTo = null).also { lateAlarms += a }
                !a.on || !a.ringsHere || a.ringing || at == null || at > now -> a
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
                watch = s.watch.copy(since = s.watch.since?.plus(moved)),
                timers = s.timers.map { t -> t.copy(changed = t.changed + moved, endsAt = if (t.paused) t.endsAt else t.endsAt + moved) },
                gone = s.gone.map { it.copy(changed = it.changed + moved) },
                citiesChanged = s.citiesChanged + moved,
                alarms = s.alarms.map { a ->
                    val now = System.currentTimeMillis()
                    val due = a.at != null && a.at <= now && now - a.at <= LATE_MS
                    a.copy(changed = a.changed + moved, snoozedTo = a.snoozedTo?.plus(moved), at = if (a.ringing || due) a.at else null)
                },
            ))
        }
        change(ctx)
    }

    // ------------------------------------------------------------ timers
    /** The longest a timer can be. */
    const val LONGEST_MS = 24 * 3_600_000L

    fun startTimer(ctx: Context, ms: Long, label: String = "", now: Long = System.currentTimeMillis()): ClockTimer {
        val t = ClockTimer(UUID.randomUUID().toString(), label.trim().take(60), ms, now + ms)
        change(ctx, now) { s ->
            val again = QuickTimer(t.label.replaceFirstChar { it.uppercase() }, ms)
            s.copy(timers = s.timers + t, recent = if (t.label.isEmpty()) s.recent else (listOf(again) + s.recent.filterNot { it.name.equals(again.name, true) }).take(4))
        }
        return t
    }

    /** The rest a page on this phone started while the server couldn't be reached: the same timer,
     *  with the same [id], that the page tells the server about later. */
    fun rest(ctx: Context, id: String, ms: Long, label: String, now: Long = System.currentTimeMillis()) = change(ctx, now) { s ->
        val t = ClockTimer(id, label.trim().take(60), ms, now + ms, device = WEB, soft = true)
        // One at a time: the last one stands.
        s.copy(timers = s.timers.filterNot { it.id == id || it.soft && it.device == WEB } + t)
    }

    fun pause(ctx: Context, id: String, now: Long = System.currentTimeMillis()) = timer(ctx, id, now) { if (it.paused || it.ringing) it else it.copy(leftMs = it.left(now)) }

    fun resume(ctx: Context, id: String, now: Long = System.currentTimeMillis()) = timer(ctx, id, now) { t -> t.leftMs?.let { t.copy(endsAt = now + it, leftMs = null) } ?: t }

    /** More (or, below zero, less) time. A ringing timer stops ringing and runs on. */
    fun add(ctx: Context, id: String, ms: Long, now: Long = System.currentTimeMillis()) = timer(ctx, id, now) { t ->
        val left = (t.left(now) + ms).coerceAtLeast(1000)
        // Set for 7 and one more is a timer of 8, whenever you add it.
        t.copy(totalMs = maxOf(if (t.over(now)) 0 else t.totalMs + ms, t.totalMs, left), endsAt = now + left, leftMs = if (t.paused) left else null, ringing = false)
    }

    fun rename(ctx: Context, id: String, label: String) = timer(ctx, id, System.currentTimeMillis()) { it.copy(label = label.trim().take(60)) }

    /** Put somebody else's timer out of sight: it's theirs to stop. */
    fun hide(ctx: Context, id: String) = change(ctx) { s -> s.copy(timers = s.timers.map { if (it.id == id && !it.mine) it.copy(hidden = true) else it }) }

    /** Show it to a group you're in, or (null) only to you again. */
    fun share(ctx: Context, id: String, group: String?, name: String = "") =
        timer(ctx, id, System.currentTimeMillis()) { it.copy(group = group.orEmpty(), groupName = if (group == null) "" else name) }

    /** Stop it and take it away, ringing or not. */
    fun cancelTimer(ctx: Context, id: String) = change(ctx) { s -> s.copy(timers = s.timers.filterNot { it.id == id && it.mine }) }

    private fun timer(ctx: Context, id: String, now: Long, how: (ClockTimer) -> ClockTimer) =
        change(ctx, now) { s -> s.copy(timers = s.timers.map { if (it.id == id && it.mine) how(it) else it }) }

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

    /** Quiet on the next day it would ring, and on again after that; or not. */
    fun skipNext(ctx: Context, id: String, skip: Boolean, now: Long = System.currentTimeMillis()) =
        alarm(ctx, id) { it.copy(skip = if (skip) it.nextDay(now) else null, snoozedTo = null) }

    // ------------------------------------------------------------ the stopwatch and the cities
    fun watch(ctx: Context, how: (Stopwatch) -> Stopwatch) = change(ctx) { it.copy(watch = how(it.watch)) }

    fun startStop(ctx: Context, now: Long = System.currentTimeMillis()) =
        watch(ctx) { w -> if (w.running) w.copy(ranMs = w.shown(now), since = null) else w.copy(since = now) }

    /** While it runs: a lap. Stopped: back to nothing. */
    fun lapOrReset(ctx: Context, now: Long = System.currentTimeMillis()) =
        watch(ctx) { w -> if (w.running) w.copy(laps = listOf(w.shown(now)) + w.laps.take(998)) else Stopwatch() }

    fun cities(ctx: Context, how: (List<City>) -> List<City>) = change(ctx) { it.copy(cities = how(it.cities).distinctBy { c -> c.zone to c.name }.take(12)) }

    // ------------------------------------------------------------ the file
    fun json(s: ClockState): JSONObject = JSONObject().put("version", s.version)
        .put("timers", JSONArray(s.timers.map {
            JSONObject().put("id", it.id).put("label", it.label).put("total", it.totalMs).put("ends", it.endsAt).put("left", it.leftMs ?: JSONObject.NULL).put("ringing", it.ringing)
                .put("device", it.device).put("device_name", it.deviceName).put("owner", it.owner).put("group", it.group).put("group_name", it.groupName)
                .put("told", it.told).put("hidden", it.hidden).put("changed", it.changed).put("sent", it.sent).put("rev", it.rev).put("soft", it.soft)
        }))
        .put("alarms", JSONArray(s.alarms.map {
            JSONObject().put("id", it.id).put("label", it.label).put("hour", it.hour).put("minute", it.minute).put("days", JSONArray(it.days.map(DayOfWeek::getValue).sorted()))
                .put("on", it.on).put("skip", it.skip?.toString() ?: JSONObject.NULL).put("snoozed", it.snoozedTo ?: JSONObject.NULL).put("ringing", it.ringing)
                .put("at", it.at ?: JSONObject.NULL).put("sound", it.sound).put("routine", it.routine).put("routine_name", it.routineName)
                .put("device", it.device).put("device_name", it.deviceName).put("changed", it.changed).put("sent", it.sent).put("rev", it.rev)
        }))
        .put("watch", JSONObject().put("ran", s.watch.ranMs).put("since", s.watch.since ?: JSONObject.NULL).put("laps", JSONArray(s.watch.laps)))
        .put("cities", JSONArray(s.cities.map { JSONObject().put("zone", it.zone).put("name", it.name).put("who", it.who) }))
        .put("recent", JSONArray(s.recent.map { JSONObject().put("name", it.name).put("ms", it.ms) }))
        .put("cities_changed", s.citiesChanged).put("cities_sent", s.citiesSent).put("cities_rev", s.citiesRev)
        .put("gone", JSONArray(s.gone.map { JSONObject().put("id", it.id).put("alarm", it.alarm).put("changed", it.changed).put("rev", it.rev) }))

    fun parse(j: JSONObject): ClockState {
        fun JSONArray?.each(): List<JSONObject> = this?.let { a -> (0 until a.length()).mapNotNull(a::optJSONObject) }.orEmpty()
        return ClockState(
            timers = j.optJSONArray("timers").each().map {
                ClockTimer(it.getString("id"), it.optString("label"), it.getLong("total"), it.getLong("ends"), if (it.isNull("left")) null else it.getLong("left"), it.optBoolean("ringing"),
                    it.optString("device"), it.optString("device_name"), it.optString("owner"), it.optString("group"), it.optString("group_name"),
                    it.optBoolean("told"), it.optBoolean("hidden"), it.optLong("changed"), it.optBoolean("sent"), it.optInt("rev"), it.optBoolean("soft"))
            },
            alarms = j.optJSONArray("alarms").each().map { a ->
                val days = a.optJSONArray("days")
                ClockAlarm(
                    a.getString("id"), a.optString("label"), a.getInt("hour"), a.getInt("minute"),
                    days?.let { d -> (0 until d.length()).map { DayOfWeek.of(d.getInt(it)) }.toSet() }.orEmpty(),
                    a.optBoolean("on", true), if (a.isNull("skip")) null else LocalDate.parse(a.getString("skip")),
                    if (a.isNull("snoozed")) null else a.getLong("snoozed"), a.optBoolean("ringing"),
                    if (a.isNull("at")) null else a.getLong("at"),
                    a.optString("sound"), a.optString("routine"), a.optString("routine_name"), a.optString("device"), a.optString("device_name"),
                    a.optLong("changed"), a.optBoolean("sent"), a.optInt("rev"),
                )
            },
            version = j.optInt("version"),
            watch = j.optJSONObject("watch")?.let { w ->
                val laps = w.optJSONArray("laps")
                Stopwatch(w.optLong("ran"), if (w.isNull("since")) null else w.getLong("since"), laps?.let { l -> (0 until l.length()).map(l::getLong) }.orEmpty())
            } ?: Stopwatch(),
            cities = j.optJSONArray("cities").each().map { City(it.getString("zone"), it.getString("name"), it.optString("who")) },
            recent = j.optJSONArray("recent").each().map { QuickTimer(it.getString("name"), it.getLong("ms")) },
            citiesChanged = j.optLong("cities_changed"),
            citiesSent = j.optBoolean("cities_sent", true),
            citiesRev = j.optInt("cities_rev"),
            gone = j.optJSONArray("gone").each().map { Gone(it.getString("id"), it.optBoolean("alarm"), it.optLong("changed"), it.optInt("rev")) },
        )
    }
}
