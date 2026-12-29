package org.promptly.sync.clock

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.provider.AlarmClock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.DayOfWeek
import java.util.Calendar

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AskedTest {
    private val ctx get() = RuntimeEnvironment.getApplication()

    @Before
    fun empty() {
        Clock.change(ctx) { it.copy(timers = emptyList(), alarms = emptyList()) }
    }

    @Test
    fun another_app_sets_a_timer() {
        val shown = AskedActivity.answer(ctx, Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, 420).putExtra(AlarmClock.EXTRA_MESSAGE, "Eg\ngs"))
        assertEquals("timers", shown?.getStringExtra(ClockActivity.EXTRA_TAB))
        assertEquals("Eggs" to 420_000L, Clock.state.value.timers.single().let { it.label to it.totalMs })
        // Nonsense opens the page and sets nothing.
        AskedActivity.answer(ctx, Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, 90_000))
        AskedActivity.answer(ctx, Intent(AlarmClock.ACTION_SET_TIMER))
        assertEquals(1, Clock.state.value.timers.size)
    }

    @Test
    fun another_app_sets_an_alarm_once() {
        val ask = Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, 6).putExtra(AlarmClock.EXTRA_MINUTES, 30)
            .putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, arrayListOf(Calendar.SUNDAY, Calendar.MONDAY, 99))
        repeat(2) { AskedActivity.answer(ctx, ask) }
        val a = Clock.state.value.alarms.single()
        assertEquals(setOf(DayOfWeek.SUNDAY, DayOfWeek.MONDAY), a.days)
        assertTrue(a.on)
        AskedActivity.answer(ctx, Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR, 25))
        assertEquals(1, Clock.state.value.alarms.size)
    }

    @Test
    fun only_what_rings_can_be_stopped_by_another_app() {
        Clock.startTimer(ctx, 600_000, "Mine")
        AskedActivity.answer(ctx, Intent(AlarmClock.ACTION_DISMISS_TIMER))
        assertEquals(listOf("Mine"), Clock.state.value.timers.map { it.label })
    }

    @Test
    fun what_promptly_hands_on_never_comes_back() {
        val ask = Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, 60)
        // Promptly answers these itself, and is the only clock here.
        assertEquals(AskedActivity::class.java.name, ctx.packageManager.queryIntentActivities(ask, 0).single().activityInfo.name)
        assertNull(AskedActivity.elsewhere(ctx, ask))
        val other = ComponentName("com.other.clock", "com.other.clock.Set")
        shadowOf(ctx.packageManager).apply {
            addOrUpdateActivity(ActivityInfo().apply {
                packageName = other.packageName; name = other.className; exported = true
                applicationInfo = ApplicationInfo().apply { packageName = other.packageName }
            })
            addIntentFilterForActivity(other, IntentFilter(AlarmClock.ACTION_SET_TIMER).apply { addCategory(Intent.CATEGORY_DEFAULT) })
        }
        val sent = AskedActivity.elsewhere(ctx, ask)!!
        assertEquals(other, sent.component)
        assertEquals(60, sent.getIntExtra(AlarmClock.EXTRA_LENGTH, 0))
    }
}
