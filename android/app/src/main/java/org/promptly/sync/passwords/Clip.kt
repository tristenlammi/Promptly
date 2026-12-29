// What was copied, for how long it's still on the clipboard, and whether it's really gone (D196).
// Android lets an app write to the clipboard at any time, so clearing works from behind another
// app too. What it doesn't allow is reading it from there: then it's cleared by time alone. A
// phone that puts Promptly to sleep stops its timers, so an alarm stands behind them.
package org.promptly.sync.passwords

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

sealed class ClipState {
    abstract val what: String

    /** Still there, on purpose. `until` is null for something that isn't a secret. */
    data class Held(override val what: String, val at: Long, val until: Long?) : ClipState()
    data class Cleared(override val what: String) : ClipState()

    /** It should be gone and isn't: the phone didn't allow it. */
    data class Stuck(override val what: String) : ClipState()
}

object Clip {
    private val main = Handler(Looper.getMainLooper())
    private val said = MutableStateFlow<ClipState?>(null)
    val state: StateFlow<ClipState?> get() = said

    /** Ours, for as long as it's there: to leave alone what somebody copied after it. */
    private var held: String? = null
    private var clearing: Runnable? = null

    private const val DUE = "clip_due"

    private fun put(context: Context, label: String, value: String, secret: Boolean) {
        val clip = ClipData.newPlainText(label, value)
        // Keeps the keyboard and the clipboard's own preview off it. EXTRA_IS_SENSITIVE is API 33;
        // older phones ignore it.
        if (secret) clip.description.extras = PersistableBundle().apply {
            putBoolean(if (Build.VERSION.SDK_INT >= 33) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE", true)
        }
        context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
        clearing?.let { main.removeCallbacks(it) }
        clearing = null
        held = null
    }

    /** Copy a secret, and clear it after the set time. */
    fun copySecret(context: Context, label: String, value: String) {
        val app = context.applicationContext
        put(app, label, value, true)
        val seconds = Pw.prefs.clipboardSeconds
        val now = System.currentTimeMillis()
        if (seconds <= 0) {
            alarm(app, null)
            said.value = ClipState.Held(label, now, null)
            return
        }
        held = value
        val until = now + seconds * 1000L
        said.value = ClipState.Held(label, now, until)
        clearing = Runnable { clear(app) }.also { main.postDelayed(it, seconds * 1000L) }
        alarm(app, until + 1500)
    }

    fun copyPlain(context: Context, label: String, value: String) {
        put(context.applicationContext, label, value, false)
        alarm(context.applicationContext, null)
        said.value = ClipState.Held(label, System.currentTimeMillis(), null)
    }

    /** The time is up, or the person asked. True when it's gone. */
    fun clear(context: Context): Boolean {
        val app = context.applicationContext
        val cm = app.getSystemService(ClipboardManager::class.java)
        val what = said.value?.what ?: ""
        // Readable only while the app is in front. If something else is there now, it's theirs.
        val now = runCatching { cm.primaryClip?.getItemAt(0)?.text?.toString() }.getOrNull()
        val mine = held
        val replaced = now != null && mine != null && now != mine
        val gone = replaced || runCatching { cm.clearPrimaryClip() }.isSuccess
        clearing?.let { main.removeCallbacks(it) }
        clearing = null
        if (gone) {
            held = null
            alarm(app, null)
        }
        said.value = if (replaced) null else if (gone) ClipState.Cleared(what) else ClipState.Stuck(what)
        return gone
    }

    /** The line that said it has been read. */
    fun seen() {
        if (said.value !is ClipState.Stuck) said.value = null
    }

    /** Clear what a stopped Promptly left behind: from the alarm, and whenever the vault opens. */
    fun overdue(context: Context) {
        val due = Pw.prefs.prefs.getLong(DUE, 0)
        if (due != 0L && System.currentTimeMillis() >= due - 1500) clear(context)
    }

    /** Only the time is noted, never what was copied. */
    private fun alarm(context: Context, at: Long?) {
        Pw.prefs.prefs.edit().apply { if (at == null) remove(DUE) else putLong(DUE, at) }.apply()
        val am = context.getSystemService(AlarmManager::class.java) ?: return
        val go = PendingIntent.getBroadcast(context, 71, Intent(context, ClipAlarm::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        runCatching {
            when {
                at == null -> am.cancel(go)
                Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms() -> am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, go)
                else -> am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, go)
            }
        }
    }
}

class ClipAlarm : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        Pw.init(context)
        Clip.overdue(context)
    }
}
