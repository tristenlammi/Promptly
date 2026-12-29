package org.promptly.sync.clock

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.provider.AlarmClock
import android.widget.Toast
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId
import java.util.Calendar
import java.util.UUID

/**
 * Other apps setting timers and alarms in Promptly, Android's own way ([AlarmClock]). Android asks
 * you which clock to use; only apps with the SET_ALARM permission reach this, and nothing of
 * yours goes back to them.
 *
 * An app may ask for it to be done without showing anything (`SKIP_UI`); then one line says
 * what was set. When Promptly isn't allowed to ring yet, the Clock opens and says so instead.
 *
 * Promptly itself never comes through here: it changes [Clock] directly, and what it hands to
 * another clock app (while it can't ring itself) goes through [elsewhere], which leaves
 * Promptly out. Otherwise that would come straight back.
 */
class AskedActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Ringer.init(this)
        val show = if (savedInstanceState == null) answer(this, intent) else null
        show?.let { startActivity(it) }
        finish()
    }

    companion object {
        /** Do what was asked. Returns the page to show, or null when there's nothing to. */
        fun answer(ctx: Context, asked: Intent): Intent? {
            val clock = { tab: String -> Intent(ctx, ClockActivity::class.java).putExtra(ClockActivity.EXTRA_TAB, tab) }
            val quiet = asked.getBooleanExtra(AlarmClock.EXTRA_SKIP_UI, false)
            val name = asked.getStringExtra(AlarmClock.EXTRA_MESSAGE).orEmpty().filterNot(Char::isISOControl).trim().take(60)
            when (asked.action) {
                AlarmClock.ACTION_SET_TIMER -> {
                    val seconds = asked.getIntExtra(AlarmClock.EXTRA_LENGTH, 0)
                    if (seconds !in 1..86_400 || full(ctx)) return clock("timers")
                    Clock.startTimer(ctx, seconds * 1000L, name)
                    if (!quiet || !Ringer.ready(ctx)) return clock("timers")
                    say(ctx, "${name.ifEmpty { "Timer" }}, ${ClockWords.length(seconds * 1000L)}")
                }
                AlarmClock.ACTION_SET_ALARM -> {
                    val hour = asked.getIntExtra(AlarmClock.EXTRA_HOUR, -1)
                    val minute = asked.getIntExtra(AlarmClock.EXTRA_MINUTES, 0)
                    if (hour !in 0..23 || minute !in 0..59 || full(ctx)) return clock("alarms")
                    val a = put(ctx, ClockAlarm(UUID.randomUUID().toString(), name, hour, minute, days(asked)))
                    if (!quiet || !Ringer.ready(ctx)) return clock("alarms").putExtra(ClockActivity.EXTRA_ALARM, a.id)
                    val now = System.currentTimeMillis()
                    val at = a.next(now) ?: return null
                    say(ctx, "${name.ifEmpty { "Alarm" }}, ${clockTime(is24(ctx), at)} ${if (a.days.isEmpty()) dayName(Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()).toLocalDate()) else ClockWords.days(a.days).replaceFirstChar { it.lowercase() }}")
                }
                // Only what is ringing: which timers are running is nobody else's business.
                AlarmClock.ACTION_DISMISS_TIMER -> Clock.load(ctx).timers.filter { it.ringing }.forEach { Clock.cancelTimer(ctx, it.id) }
                AlarmClock.ACTION_SNOOZE_ALARM -> {
                    val min = asked.getIntExtra(AlarmClock.EXTRA_ALARM_SNOOZE_DURATION, 0)
                    Clock.load(ctx).alarms.filter { it.ringing }.forEach { Clock.snooze(ctx, it.id, if (min in 1..60) min * 60_000L else Clock.SNOOZE_MS) }
                }
                AlarmClock.ACTION_SHOW_TIMERS -> return clock("timers")
                AlarmClock.ACTION_SHOW_ALARMS -> return clock("alarms")
            }
            return null
        }

        /** The same one again turns that one on, not a second beside it. */
        fun put(ctx: Context, a: ClockAlarm): ClockAlarm {
            val same = Clock.load(ctx).alarms.firstOrNull { it.ringsHere && it.hour == a.hour && it.minute == a.minute && it.days == a.days && it.label.equals(a.label, true) }
            val it = same?.copy(on = true, skip = a.skip) ?: a
            Clock.save(ctx, it)
            return it
        }

        private fun days(asked: Intent): Set<DayOfWeek> = runCatching {
            // Android counts from Sunday = 1.
            asked.getIntegerArrayListExtra(AlarmClock.EXTRA_DAYS).orEmpty().filter { it in Calendar.SUNDAY..Calendar.SATURDAY }.map { DayOfWeek.of(if (it == Calendar.SUNDAY) 7 else it - 1) }.toSet()
        }.getOrDefault(emptySet())

        /** An app gone wrong can't fill the clock. */
        private fun full(ctx: Context) = Clock.load(ctx).let { it.timers.size >= 40 || it.alarms.size >= 100 }

        private fun say(ctx: Context, words: String) = Toast.makeText(ctx, words, Toast.LENGTH_LONG).show()

        /** The same request, for a clock app that isn't Promptly; null when there's none. */
        fun elsewhere(ctx: Context, asked: Intent): Intent? {
            val others = ctx.packageManager.queryIntentActivities(asked, 0).filter { it.activityInfo.exported && it.activityInfo.packageName != ctx.packageName }
            // The one that came with the phone first: asking which would stop the assistant halfway.
            val it = others.maxByOrNull { (it.activityInfo.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_SYSTEM) != 0 } ?: return null
            return Intent(asked).setClassName(it.activityInfo.packageName, it.activityInfo.name)
        }
    }
}
