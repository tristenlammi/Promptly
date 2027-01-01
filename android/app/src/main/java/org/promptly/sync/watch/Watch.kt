package org.promptly.sync.watch

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.os.Bundle
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Credentials
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.promptly.sync.Api
import org.promptly.sync.BuildConfig
import org.promptly.sync.Refused
import org.promptly.sync.Store
import org.promptly.sync.Unlinked
import java.io.IOException
import java.util.concurrent.TimeUnit

/** How the last run ended, in the words the screen needs. */
enum class State {
    /** Nothing was tried yet. */
    NEW, FINE,

    /** No connection, or the server is down. Tried again by itself. */
    AWAY,

    /** Health Connect didn't answer. Tried again by itself. */
    BUSY,

    /** The phone was linked before it could bring readings: its person says so on the server. */
    NOT_ALLOWED,

    /** They never opened Health, so there is no file to put it in. */
    NO_HEALTH,

    /** The phone was removed from the account. */
    UNLINKED,

    /** The server said no for another reason: an older one, perhaps. */
    REFUSED,
}

/**
 * Watch and phone: what a watch, a scale or this phone put into Google's Health Connect, brought
 * to Health on the person's own server. Off until they turn it on ([WatchActivity]), only the
 * kinds they ticked, and only ever reading. What is read is never written to a log.
 */
object Watch {
    private const val PERIODIC = "watch"
    private const val SOON = "watch-soon"
    private const val EVERY_HOURS = 6L

    /** Opening the app several times in a row reads once. */
    private const val REST_MS = 10 * 60_000L

    /** Built with Health Connect in it. The Play build has it from the day its forms at Google are done (app/build.gradle.kts). */
    val HERE = BuildConfig.HEALTH

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val one = Mutex()
    private val running = MutableStateFlow(false)
    val busy: StateFlow<Boolean> get() = running

    class Prefs(context: Context) {
        private val p: SharedPreferences = context.applicationContext.getSharedPreferences("watch", Context.MODE_PRIVATE)

        var on: Boolean
            get() = p.getBoolean("on", false)
            set(v) = p.edit().putBoolean("on", v).apply()
        var kinds: Set<Kind>
            get() = p.getStringSet("kinds", null)?.let(Kind::of) ?: Kind.usual
            set(v) = p.edit().putStringSet("kinds", v.mapTo(HashSet()) { it.key }).apply()

        /** They have seen that there are kinds an older app didn't know ([Kind.added]). */
        var told: Boolean
            get() = p.getBoolean("told", false)
            set(v) = p.edit().putBoolean("told", v).apply()

        /** They asked for what is older than a month. */
        var history: Boolean
            get() = p.getBoolean("history", false)
            set(v) = p.edit().putBoolean("history", v).apply()

        /** How often Android's question ended without anything allowed. After the second it isn't asked any more. */
        var refusals: Int
            get() = p.getInt("refusals", 0)
            set(v) = p.edit().putInt("refusals", v).apply()
        var state: State
            get() = runCatching { State.valueOf(p.getString("state", null) ?: "NEW") }.getOrDefault(State.NEW)
            set(v) = p.edit().putString("state", v.name).apply()

        /** Epoch ms: last read and sent without trouble, and last tried. */
        var fine: Long
            get() = p.getLong("fine", 0)
            set(v) = p.edit().putLong("fine", v).apply()
        var tried: Long
            get() = p.getLong("tried", 0)
            set(v) = p.edit().putLong("tried", v).apply()

        /** Which server and person the [Book] is about. */
        var whose: String?
            get() = p.getString("whose", null)
            set(v) = p.edit().putString("whose", v).apply()

        fun clear() = p.edit().clear().apply()
    }

    /** From [org.promptly.sync.SyncApp]: reads when any of the app's screens opens, its launchers too. */
    fun init(app: Application) {
        if (!HERE) return
        if (Prefs(app).on) schedule(app)
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(a: Activity) = opened(app)
            override fun onActivityCreated(a: Activity, b: Bundle?) {}
            override fun onActivityStarted(a: Activity) {}
            override fun onActivityPaused(a: Activity) {}
            override fun onActivityStopped(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
            override fun onActivityDestroyed(a: Activity) {}
        })
    }

    private fun opened(app: Context) {
        val p = Prefs(app)
        if (!p.on || running.value || System.currentTimeMillis() - p.tried in 0 until REST_MS) return
        scope.launch { if (run(app)) soon(app) }
    }

    /** Somebody looks at Health on a page: the server asks this phone for what is new (a silent push). */
    fun asked(context: Context) {
        if (!HERE || !Prefs(context).on) return
        soon(context)
    }

    // ---- When

    private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    /** A few times a day, whenever Android wakes for something else anyway. */
    fun schedule(context: Context) {
        val gentle = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            PERIODIC, ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<WatchWorker>(EVERY_HOURS, TimeUnit.HOURS, 2, TimeUnit.HOURS).setConstraints(gentle).setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.MINUTES).build(),
        )
    }

    fun soon(context: Context) {
        WorkManager.getInstance(context).enqueueUniqueWork(
            SOON, ExistingWorkPolicy.KEEP,
            OneTimeWorkRequestBuilder<WatchWorker>().setConstraints(online).setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 2, TimeUnit.MINUTES).build(),
        )
    }

    fun start(context: Context, kinds: Set<Kind>) {
        val p = Prefs(context)
        p.kinds = kinds
        p.on = true
        schedule(context)
        now(context)
    }

    /** Nothing is read any more, and what was noted about what was sent goes. What Health has stays there. */
    suspend fun stop(context: Context) {
        val app = context.applicationContext
        val p = Prefs(app)
        p.on = false
        WorkManager.getInstance(app).apply { cancelUniqueWork(PERIODIC); cancelUniqueWork(SOON) }
        withContext(Dispatchers.IO) {
            one.withLock {
                Book(app).use { it.empty() }
                val had = p.kinds
                p.clear()
                p.kinds = had // the ticks stay as they were
            }
        }
    }

    /** The phone was unlinked: off, without waiting. */
    fun unlinked(context: Context) {
        if (HERE && Prefs(context).on) scope.launch { stop(context) }
    }

    fun choose(context: Context, kinds: Set<Kind>) {
        val app = context.applicationContext
        val p = Prefs(app)
        val off = p.kinds - kinds
        p.kinds = kinds
        if (off.isNotEmpty()) scope.launch { one.withLock { Book(app).use { b -> off.forEach(b::forget) } } }
    }

    /** Its person pressed a button. */
    fun now(context: Context) {
        val app = context.applicationContext
        scope.launch { if (run(app, ask = true)) soon(app) }
    }

    // ---- One run

    /** True when it is worth trying again by itself. One at a time, so that nothing overtakes. */
    suspend fun run(app: Context, ask: Boolean = false): Boolean = one.withLock {
        val p = Prefs(app)
        if (!HERE || !p.on) return false
        val account = Store(app).account
        if (account == null || Store(app).unlinked) {
            p.state = State.UNLINKED
            return false
        }
        if (HealthConnect.there(app) != HealthConnect.Companion.There.YES) return false
        running.value = true
        p.tried = System.currentTimeMillis()
        try {
            Book(app).use { book ->
                // Linked to somebody else since: nothing of before counts.
                val whose = "${account.server}|${account.username}"
                if (p.whose != whose) {
                    book.empty()
                    p.whose = whose
                }
                val names = Names(app)
                val went = Engine(HealthConnect(HealthConnect.client(app)), { send(account, it) }, book, Api.deviceName(), names::of).run(p.kinds, p.history, ask)
                p.state = if (went.again) State.BUSY else State.FINE
                if (!went.again) p.fine = System.currentTimeMillis()
                went.again
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Unlinked) {
            Store(app).unlinked = true // the backup and the widgets say so too
            p.state = State.UNLINKED
            false
        } catch (e: Refused) {
            p.state = refused(e.status)
            e.status == 429 || e.status == 408
        } catch (e: IOException) {
            p.state = State.AWAY
            true
        } catch (e: Exception) {
            p.state = State.BUSY
            true
        } finally {
            running.value = false
        }
    }

    internal fun refused(status: Int): State = when (status) {
        403 -> State.NOT_ALLOWED
        404 -> State.NO_HEALTH
        408, 429 -> State.AWAY
        else -> State.REFUSED
    }

    private val JSON = "application/json".toMediaType()

    /** No body of an answer is kept or shown: a status says enough. */
    internal fun send(a: Store.Account, body: JSONObject): Answer {
        val req = Request.Builder().url("${a.server}/api/items/k/health/import").header("Authorization", Credentials.basic(a.username, a.password))
            .post(body.toString().toRequestBody(JSON)).build()
        Api.http.newCall(req).execute().use { r ->
            val text = r.body.string()
            if (r.code == 401) throw Unlinked()
            if (r.code == 404 && !text.contains("Health app")) throw Refused(410, "This server can't take readings yet.")
            if (r.code in 400..499) throw Refused(r.code, "The server said no (${r.code}).")
            if (!r.isSuccessful) throw IOException("The server had a problem (${r.code}).")
            val o = JSONObject(text)
            return Answer(o.optInt("saved"), o.optInt("removed"), o.optString("mark").ifEmpty { null })
        }
    }

    /** Apps by the name the phone shows. */
    class Names(private val context: Context) {
        fun of(origin: String): String? = runCatching { context.packageManager.let { it.getApplicationLabel(it.getApplicationInfo(origin, 0)).toString() } }.getOrNull()
    }
}

/** In the background: only where the person allowed that too. Without it Health Connect says no, and it waits until the app is opened. */
class WatchWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext
        if (!Watch.HERE || !Watch.Prefs(app).on || HealthConnect.there(app) != HealthConnect.Companion.There.YES) return Result.success()
        val may = runCatching { Kind.BACKGROUND in HealthConnect.client(app).permissionController.getGrantedPermissions() }.getOrDefault(false)
        if (!may) return Result.success()
        return if (Watch.run(app) && runAttemptCount < 6) Result.retry() else Result.success()
    }
}
