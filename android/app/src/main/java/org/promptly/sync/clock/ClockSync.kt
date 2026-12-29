package org.promptly.sync.clock

import android.content.Context
import android.os.UserManager
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import org.promptly.sync.Api
import org.promptly.sync.Store
import org.promptly.sync.maps.Maps
import org.promptly.sync.push.NativePush
import java.time.DayOfWeek
import java.time.LocalDate
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

/**
 * Your timers and alarms on your other devices. [Clock] stays the truth for what rings here:
 * this only tells the server what changed and takes in what other devices did, whenever there's
 * a connection. Without one, or without an account, everything on this phone works the same.
 *
 * What goes to the server is never the time of day, only how much time is *left* and how long
 * *ago* something was changed, so two clocks that disagree don't matter. The whole idea, with
 * what wins over what, is written down in `backend/app/clock/service.py`.
 *
 * What makes it look: a change here ([Clock.tell]), opening the Clock ([Clock.look]), the app
 * starting, and a silent push saying that another device changed something. There's no polling.
 *
 * Before the phone's first unlock your account can't be read, so nothing is sent; the alarm
 * rings, and the rest follows after the unlock. An alarm's routine at home isn't started then.
 */
object ClockSync {
    private const val TAG = "PromptlyClock"
    private const val WORK = "clock-sync"
    private const val PREFS = "clock_sync"

    /** Closer together than this it's the same ending, seen through a slow connection. */
    private const val SAME_MS = 3_000L

    /** A group you can show a timer to, or a routine an alarm can start. */
    data class Pick(val id: String, val name: String)

    private val io = Executors.newSingleThreadExecutor()
    private val waiting = AtomicBoolean()
    private val _groups = MutableStateFlow<List<Pick>>(emptyList())
    private val _routines = MutableStateFlow<List<Pick>>(emptyList())
    val groups: StateFlow<List<Pick>> = _groups
    val routines: StateFlow<List<Pick>> = _routines

    fun init(context: Context) {
        Clock.tell = ::soon
        Clock.look = ::soon
        Clock.rang = ::rang
        val app = context.applicationContext
        if (!linked(app)) return
        _groups.value = runCatching { picks(JSONArray(app.getSharedPreferences(PREFS, 0).getString("groups", "[]"))) }.getOrDefault(emptyList())
        val s = Clock.load(app)
        if (s.unsent || s.timers.isNotEmpty() || s.alarms.isNotEmpty()) soon(app)
    }

    private fun linked(app: Context) = app.getSystemService(UserManager::class.java).isUserUnlocked && Store(app).account != null

    /** Now, or as soon as the one that's under way is done. Several at once are one. */
    fun soon(context: Context) {
        val app = context.applicationContext
        if (!waiting.compareAndSet(false, true)) return
        io.execute {
            waiting.set(false)
            if (!run(app)) later(app)
        }
    }

    /** When there's a connection again (WorkManager waits for one). */
    private fun later(app: Context) = runCatching {
        val request = OneTimeWorkRequestBuilder<ClockSyncWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(app).enqueueUniqueWork(WORK, ExistingWorkPolicy.KEEP, request)
    }

    /** Say what changed and take in the answer. False: worth trying again later. */
    @Synchronized
    internal fun run(app: Context): Boolean {
        try {
            if (!linked(app)) return true
            val account = Store(app).account ?: return true
            val me = NativePush.phoneId(app).ifEmpty { return true }
            val whose = "${account.server}|${account.username}"
            val prefs = app.getSharedPreferences(PREFS, 0)
            if (prefs.getString("whose", null) != whose) {
                Clock.change(app, fromServer = true) { anew(it) }
                prefs.edit().clear().putString("whose", whose).apply()
            }
            repeat(3) {
                val sent = Clock.load(app)
                val answer = Maps.send(app, "POST", "/api/clock/sync", said(sent, me, Api.deviceName(), System.currentTimeMillis()), timeoutSeconds = 20)
                Clock.change(app, fromServer = true) { merged(it, sent, answer, me, System.currentTimeMillis()) }
                answer.optJSONArray("groups")?.let { g ->
                    _groups.value = picks(g)
                    prefs.edit().putString("groups", g.toString()).apply()
                }
                // Something was changed while it was under way.
                if (!changedSince(Clock.load(app), sent)) return true
            }
            return true
        } catch (e: Exception) {
            Log.i(TAG, "The other devices will hear later: ${e.message}")
            // An older server without a Clock, or a password it doesn't take: asking again won't help.
            return Regex("Server said 4(?!08|09|29)").containsMatchIn(e.message.orEmpty())
        }
    }

    private fun changedSince(s: ClockState, sent: ClockState): Boolean {
        val timers = sent.timers.associate { it.id to it.changed }
        val alarms = sent.alarms.associate { it.id to it.changed }
        val gone = sent.gone.map { it.id }.toSet()
        return s.timers.any { it.mine && !it.sent && timers[it.id] != it.changed } || s.alarms.any { !it.sent && alarms[it.id] != it.changed } ||
            s.gone.any { it.id !in gone } || !s.citiesSent && s.citiesChanged != sent.citiesChanged
    }

    /** Another account, or the first: what's set on this phone goes along, what came from
     *  the old one's other devices doesn't. */
    internal fun anew(s: ClockState): ClockState = s.copy(
        timers = s.timers.filter { it.ringsHere }.map { it.copy(sent = false, rev = 0, group = "", groupName = "") },
        alarms = s.alarms.filter { it.ringsHere }.map { it.copy(sent = false, rev = 0, routine = "", routineName = "") },
        gone = emptyList(), citiesSent = s.cities.isEmpty(), citiesRev = 0,
    )

    // ------------------------------------------------------------ what this phone says
    internal fun said(s: ClockState, me: String, name: String, now: Long): JSONObject {
        fun ago(at: Long) = (now - at).coerceAtLeast(0)
        fun gone(alarm: Boolean) = JSONArray(s.gone.filter { it.alarm == alarm }.map { JSONObject().put("id", it.id).put("ago_ms", ago(it.changed)).put("rev", it.rev) })
        val o = JSONObject().put("device", me).put("device_name", name.take(60)).put("soft", true)
            .put("timers", JSONArray(s.timers.filter { it.mine && !it.sent }.map { t ->
                JSONObject().put("id", t.id).put("label", t.label).put("total_ms", t.totalMs.coerceIn(1000, Clock.LONGEST_MS))
                    .put("left_ms", (t.leftMs ?: (t.endsAt - now)).coerceIn(-Clock.LONGEST_MS, Clock.LONGEST_MS)).put("paused", t.paused)
                    .put("device", t.device.ifEmpty { me }).put("group", t.group.ifEmpty { null } ?: JSONObject.NULL).put("ago_ms", ago(t.changed)).put("rev", t.rev).put("soft", t.soft)
            }))
            .put("alarms", JSONArray(s.alarms.filter { !it.sent }.map { a ->
                JSONObject().put("id", a.id).put("label", a.label).put("hour", a.hour).put("minute", a.minute).put("days", JSONArray(a.days.map(DayOfWeek::getValue).sorted()))
                    .put("on", a.on).put("skip", a.skip?.toString() ?: JSONObject.NULL).put("sound", a.sound).put("routine", a.routine.ifEmpty { null } ?: JSONObject.NULL)
                    .put("device", a.device.ifEmpty { me }).put("ago_ms", ago(a.changed)).put("rev", a.rev)
            }))
            .put("gone_timers", gone(false)).put("gone_alarms", gone(true))
        if (!s.citiesSent) o.put("cities", JSONObject().put("ago_ms", ago(s.citiesChanged)).put("rev", s.citiesRev)
            .put("places", JSONArray(s.cities.map { JSONObject().put("zone", it.zone).put("name", it.name.take(60)).put("who", it.who.take(60)) })))
        return o
    }

    // ------------------------------------------------------------ what it takes in
    /** [s] is the clock now, [sent] as it was when this phone spoke. What was changed here in
     *  between stays, and goes along next time. */
    internal fun merged(s: ClockState, sent: ClockState, answer: JSONObject, me: String, now: Long): ClockState {
        fun rows(name: String) = answer.optJSONArray(name)?.let { a -> (0 until a.length()).mapNotNull(a::optJSONObject) }.orEmpty()
        val stopped = answer.optJSONArray("gone")?.let { g -> (0 until g.length()).map(g::getString).toSet() }.orEmpty()
        val told = sent.gone.map { it.id }.toSet()
        val gone = s.gone.filter { it.id !in told }
        val goneHere = gone.map { it.id }.toSet()
        fun here(device: String) = if (device == me) "" else device

        val saidTimers = sent.timers.associate { it.id to it.changed }
        val myTimers = s.timers.associateBy { it.id }
        val timerRows = rows("timers").filter { it.getString("id") !in goneHere }
        val timers = timerRows.map { r ->
            val id = r.getString("id")
            val was = myTimers[id]
            val rev = r.optInt("rev")
            if (was != null && was.mine && !was.sent && saidTimers[id] != was.changed) return@map was.copy(rev = rev)
            val left = r.getLong("left_ms")
            val paused = r.optBoolean("paused")
            val ends = if (was != null && !was.paused && !paused && abs(was.endsAt - (now + left)) < SAME_MS) was.endsAt else now + left
            ClockTimer(
                id, r.optString("label"), r.getLong("total_ms"), ends, if (paused) left else null,
                ringing = was?.ringing == true && !paused && ends <= now,
                device = here(r.optString("device")), deviceName = r.optString("device_name"), owner = r.optString("owner"),
                group = r.optString("group"), groupName = r.optString("group_name"),
                told = was?.told == true && !paused && ends <= now, hidden = was?.hidden == true,
                changed = now - r.optLong("ago_ms"), sent = true, rev = rev, soft = r.optBoolean("soft"),
            )
        }
        val shown = timers.map { it.id }.toSet()
        // Not in the answer: stopped elsewhere, or over. What the server has never heard of stays,
        // and is sent again (it was put back from a backup, say): better one too many than an
        // alarm that never rings.
        val keptTimers = s.timers.filter { t -> t.id !in shown && t.id !in stopped && t.ringsHere }.map { it.copy(sent = false, rev = 0) }

        val saidAlarms = sent.alarms.associate { it.id to it.changed }
        val myAlarms = s.alarms.associateBy { it.id }
        val alarms = rows("alarms").filter { it.getString("id") !in goneHere }.map { r ->
            val id = r.getString("id")
            val was = myAlarms[id]
            val rev = r.optInt("rev")
            if (was != null && !was.sent && saidAlarms[id] != was.changed) return@map was.copy(rev = rev)
            val days = r.optJSONArray("days")
            val a = ClockAlarm(
                id, r.optString("label"), r.getInt("hour"), r.getInt("minute"), days?.let { d -> (0 until d.length()).map { DayOfWeek.of(d.getInt(it)) }.toSet() }.orEmpty(),
                r.optBoolean("on", true), if (r.isNull("skip")) null else LocalDate.parse(r.getString("skip")), sound = r.optString("sound"),
                routine = r.optString("routine"), routineName = r.optString("routine_name"), device = here(r.getString("device")), deviceName = r.optString("device_name"),
                changed = now - r.optLong("ago_ms"), sent = true, rev = rev,
            )
            // The same time as before: if it's ringing or snoozed on this phone, it still is.
            val same = was != null && was.hour == a.hour && was.minute == a.minute && was.days == a.days && was.on == a.on && was.skip == a.skip && was.device == a.device
            if (same) a.copy(ringing = was!!.ringing, snoozedTo = was.snoozedTo, at = was.at) else a
        }
        val listed = alarms.map { it.id }.toSet()
        val keptAlarms = s.alarms.filter { a -> a.id !in listed && a.id !in stopped && a.ringsHere }.map { it.copy(sent = false, rev = 0) }

        val c = answer.optJSONObject("cities")
        val mineStand = !s.citiesSent && s.citiesChanged != sent.citiesChanged
        val places = c?.optJSONArray("places")
        return s.copy(
            timers = (timers + keptTimers).sortedBy { t -> s.timers.indexOfFirst { it.id == t.id }.let { if (it < 0) Int.MAX_VALUE else it } },
            alarms = (alarms + keptAlarms).sortedWith(compareBy({ it.hour }, { it.minute })),
            gone = gone.map { g -> g.copy(rev = (rows("timers") + rows("alarms")).firstOrNull { it.getString("id") == g.id }?.optInt("rev") ?: g.rev) },
            cities = if (mineStand || places == null) s.cities else (0 until places.length()).map { places.getJSONObject(it) }.map { City(it.getString("zone"), it.getString("name"), it.optString("who")) },
            citiesChanged = if (mineStand || c == null) s.citiesChanged else now - c.optLong("ago_ms"),
            citiesSent = !mineStand && (c != null || s.cities.isEmpty()), citiesRev = c?.optInt("rev") ?: 0,
        )
    }

    private fun picks(a: JSONArray) = (0 until a.length()).mapNotNull(a::optJSONObject).map { o ->
        Pick(o.getString("id"), listOf(o.getString("name"), o.optString("home")).filter { it.isNotEmpty() }.joinToString(", "))
    }

    // ------------------------------------------------------------ an alarm and your home
    /** The routines an alarm may start; the server leaves out anything to do with a door. */
    suspend fun findRoutines(context: Context) = withContext(Dispatchers.IO) {
        val app = context.applicationContext
        if (linked(app)) runCatching { _routines.value = picks(Maps.get(app, "/api/clock/routines").getJSONArray("routines")) }
    }

    /** It began to ring: its routine starts, if the server still allows it. For ten minutes at most. */
    private fun rang(context: Context, alarms: List<ClockAlarm>) {
        val app = context.applicationContext
        if (!linked(app)) return
        val at = android.os.SystemClock.elapsedRealtime()
        for (a in alarms) kotlin.concurrent.thread(name = "clock-rang") {
            for (wait in longArrayOf(0, 5_000, 20_000, 60_000)) {
                Thread.sleep(wait)
                try {
                    val (code, text) = Maps.post(app, "/api/clock/alarms/${a.id}/rang", JSONObject().put("ago_ms", android.os.SystemClock.elapsedRealtime() - at).toString(), 15)
                    Log.i(TAG, "The routine: $code ${text.take(200)}")
                    return@thread
                } catch (e: Exception) {
                    Log.i(TAG, "The routine hasn't been asked for yet: ${e.message}")
                }
            }
        }
    }
}

/** Tells the server once there's a connection again. */
class ClockSyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) { if (ClockSync.run(applicationContext) || runAttemptCount > 8) Result.success() else Result.retry() }
}
