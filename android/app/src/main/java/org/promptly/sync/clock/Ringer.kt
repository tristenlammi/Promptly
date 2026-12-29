package org.promptly.sync.clock

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.text.format.DateFormat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.promptly.sync.R
import org.promptly.sync.widgets.ClockWidgets
import java.util.Calendar

/**
 * What makes [Clock] ring. After every change it sets the phone's own wake-ups for the next
 * alarm and the next timer, shows the running timers as a notification that counts down by
 * itself, and starts or stops [RingService].
 */
object Ringer {
    private const val TAG = "PromptlyClock"
    const val CHANNEL_RING = "clock_ring"
    const val CHANNEL_TIMERS = "clock_timers"
    const val CHANNEL_MISSED = "clock_missed"
    const val CHANNEL_SHARED = "clock_shared"
    const val CHANNEL_SOFT = "clock_soft"
    /** The ringing note. Android lights the screen for a new note only, never for a changed one,
     *  so another alarm joining gets the other number ([ringNote]'s `first`). */
    @Volatile var noteRing = 7401
        private set
    const val NOTE_TIMERS = 7402
    private const val NOTE_MISSED = 7403
    private const val NOTE_SHARED = 7404
    internal const val NOTE_SOFT = 7406

    const val RING = "org.promptly.clock.RING"
    const val STOP = "org.promptly.clock.STOP"
    const val SNOOZE = "org.promptly.clock.SNOOZE"
    const val MORE = "org.promptly.clock.MORE"
    const val PAUSE = "org.promptly.clock.PAUSE"
    const val RESUME = "org.promptly.clock.RESUME"
    const val HIDE = "org.promptly.clock.HIDE"
    const val ID = "id"

    /** At every start of the app, and before the phone's first unlock: cheap when there's nothing set. */
    fun init(context: Context) {
        Clock.ringer = ::apply
        Clock.missed = ::tellMissed
        Clock.ended = ::tellEnded
        Clock.softly = ::tellSoft
        val s = Clock.load(context)
        if (s.timers.isNotEmpty() || s.alarms.isNotEmpty()) Clock.change(context)
    }

    /** Can this phone ring by itself? Without notifications nobody could stop it, so
     *  timers and alarms then go to the phone's own clock app, as they used to. */
    fun ready(context: Context): Boolean {
        val notes = context.getSystemService(NotificationManager::class.java)
        channels(context)
        return exact(context) && notes.areNotificationsEnabled() &&
            notes.getNotificationChannel(CHANNEL_RING)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    private fun exact(context: Context) =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.S || context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

    internal fun apply(context: Context, s: ClockState) {
        wakeUps(context, s)
        timers(context, s)
        ClockWidgets.changed(context, s.version)
        if (ringing(s)) ring(context) else {
            context.stopService(Intent(context, RingService::class.java))
            context.getSystemService(NotificationManager::class.java).cancel(noteRing)
        }
    }

    // ------------------------------------------------------------ waking up
    private fun wakeUps(context: Context, s: ClockState) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        val alarm = s.alarms.filter { it.on && !it.ringing && it.ringsHere }.mapNotNull { it.at }.minOrNull()
        // What rings on another device is that one's to wake for; one shared with you gets a quiet word.
        val timer = s.timers.filter { !it.paused && !it.ringing && (it.ringsHere || !it.mine && !it.told && !it.hidden) }.minOfOrNull { it.endsAt }
        try {
            // An alarm clock to the phone: it rings on time in every power-saving mode, and
            // the phone shows it where it shows your next alarm.
            set(alarms, wake(context, "alarm"), alarm) { at, pi -> alarms.setAlarmClock(AlarmManager.AlarmClockInfo(at, open(context)), pi) }
            set(alarms, wake(context, "timer"), timer) { at, pi ->
                alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + (at - System.currentTimeMillis()).coerceAtLeast(0), pi)
            }
        } catch (e: SecurityException) {
            Log.w(TAG, "Alarms aren't allowed on this phone", e)
        }
    }

    private fun set(alarms: AlarmManager, pi: PendingIntent, at: Long?, how: (Long, PendingIntent) -> Unit) = if (at == null) alarms.cancel(pi) else how(at, pi)

    private fun wake(context: Context, what: String) = PendingIntent.getBroadcast(
        context, what.hashCode(), Intent(RING, null, context, ClockEvents::class.java).putExtra("what", what), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun ring(context: Context) = try {
        ContextCompat.startForegroundService(context, Intent(context, RingService::class.java))
    } catch (e: IllegalStateException) {
        // Not allowed to start in the background (only when it's late, after a restart):
        // the notification still tells you, and makes the phone's own sound.
        Log.w(TAG, "Couldn't start ringing", e)
        context.getSystemService(NotificationManager::class.java).let { val note = ringNote(context, Clock.state.value, first = true); it.notify(noteRing, note) }
    }

    // ------------------------------------------------------------ notifications
    fun channels(context: Context) {
        val notes = context.getSystemService(NotificationManager::class.java)
        notes.createNotificationChannels(listOf(
            NotificationChannel(CHANNEL_RING, "Alarms and timers ringing", NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(null, null) // RingService makes the sound
                enableVibration(false)
                setBypassDnd(true)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            },
            NotificationChannel(CHANNEL_TIMERS, "Running timers", NotificationManager.IMPORTANCE_LOW).apply {
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            },
            NotificationChannel(CHANNEL_MISSED, "Missed alarms", NotificationManager.IMPORTANCE_DEFAULT),
            NotificationChannel(CHANNEL_SHARED, "Timers shared with you", NotificationManager.IMPORTANCE_DEFAULT),
            // An ordinary notification to the phone, so it goes by silent, vibrate and do not disturb.
            NotificationChannel(CHANNEL_SOFT, "Rest is over", NotificationManager.IMPORTANCE_DEFAULT).apply {
                setSound(Uri.parse("android.resource://${context.packageName}/${R.raw.clock_soft}"), SOFTLY)
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 350, 150, 350)
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            },
        ))
    }

    private val SOFTLY = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

    /** A rest is over: one buzz, one short sound, and the note goes by itself. */
    private fun tellSoft(context: Context, t: ClockTimer) {
        channels(context)
        val notes = context.getSystemService(NotificationManager::class.java)
        // The last one's note is still there after a short rest: a new one makes the sound again.
        notes.cancel(NOTE_SOFT)
        notes.notify(NOTE_SOFT, NotificationCompat.Builder(context, CHANNEL_SOFT)
            .setSmallIcon(R.drawable.ic_promptly_status).setColor(0xFFD97757.toInt())
            .setContentTitle("Rest is over").setContentText(t.label.ifEmpty { null })
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setTimeoutAfter(20_000).setAutoCancel(true).setGroup(CHANNEL_SOFT).build())
    }

    private fun press(context: Context, action: String, id: String): PendingIntent = PendingIntent.getBroadcast(
        context, (action + id).hashCode(), Intent(action, null, context, ClockEvents::class.java).putExtra(ID, id), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** The Clock app's own screen. */
    private fun open(context: Context): PendingIntent = PendingIntent.getActivity(
        context, 0, Intent(context, ClockActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** The timers that are running: one line that counts down by itself. */
    private fun timers(context: Context, s: ClockState) {
        val notes = context.getSystemService(NotificationManager::class.java)
        val now = System.currentTimeMillis()
        val rest = s.timers.filterNot { it.ringing || it.hidden || (!it.ringsHere && it.over(now)) }.sortedWith(compareBy({ it.paused }, { it.left(now) }))
        val first = rest.firstOrNull() ?: return notes.cancel(NOTE_TIMERS)
        channels(context)
        val b = NotificationCompat.Builder(context, CHANNEL_TIMERS)
            .setSmallIcon(R.drawable.ic_promptly_status)
            .setColor(0xFFD97757.toInt())
            .setContentTitle(if (first.soft) "Rest" else first.label.replaceFirstChar { it.uppercase() }.ifEmpty { "Timer" })
            .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
            // Whose dinner it is stays off the lock screen if you keep things off it.
            .setVisibility(if (first.mine) NotificationCompat.VISIBILITY_PUBLIC else NotificationCompat.VISIBILITY_PRIVATE)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(open(context))
        val more = if (rest.size > 1) "and ${rest.size - 1} more" else null
        val where = if (!first.mine) " (${first.owner})" else if (!first.ringsHere) " on ${first.deviceName.ifEmpty { "your other device" }}" else ""
        if (first.paused) {
            b.setShowWhen(false).setContentText(listOfNotNull("Paused, ${shown(first.left(now))} left$where", more).joinToString(" "))
            if (first.mine) b.addAction(0, "Go on", press(context, RESUME, first.id))
        } else if (first.soft) {
            b.setWhen(first.endsAt).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true)
                .setContentText(first.label).setRequestPromotedOngoing(true)
                .addAction(0, "15 more seconds", press(context, MORE, first.id))
        } else {
            b.setWhen(first.endsAt).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true)
                .setContentText(listOfNotNull("${if (first.mine) "Rings" else "Done"} at ${time(context, first.endsAt)}$where", more).joinToString(", "))
                .setRequestPromotedOngoing(true)
            if (first.mine) b.addAction(0, "Pause", press(context, PAUSE, first.id)).addAction(0, "1 more minute", press(context, MORE, first.id))
        }
        if (first.mine) b.addAction(0, if (first.soft) "Skip" else "Stop", press(context, STOP, first.id)) else b.addAction(0, "Hide", press(context, HIDE, first.id))
        notes.notify(NOTE_TIMERS, b.build())
    }

    /** [RingActivity] is on the screen: the note goes into the shade instead of lying over it. */
    @Volatile var seen = false
        private set

    fun seen(context: Context, on: Boolean) {
        seen = on
        val s = Clock.load(context)
        if (on && ringing(s)) context.getSystemService(NotificationManager::class.java).notify(noteRing, ringNote(context, s))
    }

    fun ringing(s: ClockState) = s.timers.any { it.ringing } || s.alarms.any { it.ringing }

    /** What rings behind the one on the screen: "Also done: Tea". */
    fun behind(s: ClockState): String? {
        val timers = s.timers.filter { it.ringing }.let { if (s.alarms.any { a -> a.ringing }) it else it.drop(1) }
        return when (timers.size) {
            0 -> null
            1 -> "Also done: " + timers[0].label.replaceFirstChar { it.uppercase() }.ifEmpty { "another timer" }
            else -> "${timers.size} more timers are done"
        }
    }

    /** [first]: it only starts to ring, so the note has to wake the screen, whatever was
     *  on it before. */
    internal fun ringNote(context: Context, s: ClockState, first: Boolean = false): Notification {
        if (first) {
            seen = false
            context.getSystemService(NotificationManager::class.java).cancel(noteRing)
            noteRing = if (noteRing == 7401) 7405 else 7401
        }
        channels(context)
        val alarm = s.alarms.firstOrNull { it.ringing }
        val timer = s.timers.firstOrNull { it.ringing }
        val id = alarm?.id ?: timer?.id ?: ""
        val screen = PendingIntent.getActivity(
            context, 1, Intent(context, RingActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val b = NotificationCompat.Builder(context, CHANNEL_RING)
            .setSmallIcon(R.drawable.ic_promptly_status)
            .setColor(0xFFD97757.toInt())
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setShowWhen(false)
            .setContentIntent(screen)
            .setFullScreenIntent(screen.takeUnless { seen }, true)
            .setSilent(seen)
            // By itself: Android 16 bundles it with any other note of Promptly's in the shade, and
            // a bundled one is silenced and never lights the screen.
            .setGroup(CHANNEL_RING)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        if (alarm != null) {
            b.setContentTitle(alarm.label.replaceFirstChar { it.uppercase() }.ifEmpty { "Alarm" }).setContentText(time(context, System.currentTimeMillis()))
                .addAction(0, "Snooze", press(context, SNOOZE, id))
        } else {
            b.setContentTitle(timer?.label?.takeIf { it.isNotEmpty() }?.let { "${it.replaceFirstChar { c -> c.uppercase() }} timer" } ?: "Timer").setContentText(behind(s) ?: "Time's up")
                .addAction(0, "1 more minute", press(context, MORE, id))
        }
        return b.addAction(0, "Stop", press(context, STOP, id)).build()
    }

    private fun tellMissed(context: Context, alarms: List<ClockAlarm>, timers: List<ClockTimer>) = missedNote(
        context,
        alarms.map { "${it.label.replaceFirstChar { c -> c.uppercase() }.ifEmpty { "Alarm" }}, ${time(context, it.at ?: 0)}" } +
            timers.map { "${it.label.replaceFirstChar { c -> c.uppercase() }.ifEmpty { "Timer" }}, ${time(context, it.endsAt)}" },
        "Your phone was off",
    )

    /** Somebody's timer you share is done: said once, with the phone's ordinary sound. */
    private fun tellEnded(context: Context, timers: List<ClockTimer>) {
        val shown = timers.filterNot { it.hidden }.ifEmpty { return }
        channels(context)
        val t = shown.last()
        context.getSystemService(NotificationManager::class.java).notify(
            NOTE_SHARED,
            NotificationCompat.Builder(context, CHANNEL_SHARED)
                .setSmallIcon(R.drawable.ic_promptly_status).setColor(0xFFD97757.toInt())
                .setContentTitle(if (t.label.isEmpty()) "A shared timer is done" else "${t.label.replaceFirstChar { it.uppercase() }} is done")
                .setContentText(t.owner).setTimeoutAfter(30 * 60_000L)
                .setCategory(NotificationCompat.CATEGORY_REMINDER).setAutoCancel(true).setContentIntent(open(context)).build(),
        )
    }

    internal fun missedNote(context: Context, lines: List<String>, why: String) {
        if (lines.isEmpty()) return
        channels(context)
        val text = lines.joinToString("\n")
        context.getSystemService(NotificationManager::class.java).notify(
            NOTE_MISSED,
            NotificationCompat.Builder(context, CHANNEL_MISSED)
                .setSmallIcon(R.drawable.ic_promptly_status).setColor(0xFFD97757.toInt())
                .setContentTitle(if (lines.size == 1) "Missed" else "Missed ${lines.size}").setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text)).setSubText(why)
                .setCategory(NotificationCompat.CATEGORY_ALARM).setAutoCancel(true).setContentIntent(open(context)).build(),
        )
    }

    fun time(context: Context, at: Long): String = DateFormat.getTimeFormat(context).format(Calendar.getInstance().apply { timeInMillis = at }.time)

    /** 4:05, 1:20:00. */
    fun shown(ms: Long): String {
        val s = (ms + 999) / 1000
        return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(s / 60, s % 60)
    }
}

/** The wake-ups, the buttons on the notifications, and the phone restarting or changing its time. */
class ClockEvents : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        Ringer.init(context)
        val id = intent.getStringExtra(Ringer.ID)
        when (intent.action) {
            Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED -> Clock.timeChanged(context)
            Ringer.STOP -> id?.let { stop(context, it) }
            Ringer.SNOOZE -> id?.let { Clock.snooze(context, it) }
            Ringer.MORE -> id?.let { i -> Clock.add(context, i, if (Clock.load(context).timers.any { it.id == i && it.soft }) 15_000 else 60_000) }
            Ringer.PAUSE -> id?.let { Clock.pause(context, it) }
            Ringer.HIDE -> id?.let { Clock.hide(context, it) }
            Ringer.RESUME -> id?.let { Clock.resume(context, it) }
            // RING, a restart, an update: whatever is due rings, and the rest is set again.
            else -> Clock.change(context)
        }
    }

    companion object {
        fun stop(context: Context, id: String) {
            Clock.stopAlarm(context, id)
            Clock.cancelTimer(context, id)
        }
    }
}
