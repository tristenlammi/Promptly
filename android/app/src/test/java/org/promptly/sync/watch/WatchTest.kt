package org.promptly.sync.watch

import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.time.LocalDate
import java.time.ZoneId

/** What is asked of Android, the link from the web, and what the screen says. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WatchTest {
    private val nothing = Does({}, {}, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {})
    private fun file(path: String) = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "app/src/$path").takeIf(File::exists) ?: File(it, "src/$path") }.first { it.exists() }.readText()

    @Test
    fun the_manifest_asks_for_exactly_what_the_switches_need_and_never_to_write() {
        val said = Regex("uses-permission[^>]*\"(android.permission.health[^\"]*)\"").findAll(file("health/AndroidManifest.xml")).map { it.groupValues[1] }.toList()
        assertEquals((Kind.permissions(Kind.entries) + Kind.BACKGROUND + Kind.HISTORY).sorted(), said.sorted())
        assertFalse(file("main/AndroidManifest.xml").contains("permission.health"))
        assertTrue(said.none { "WRITE" in it })
    }

    @Test
    fun eight_are_chosen_beforehand_and_only_those_are_asked_for() {
        assertEquals(listOf("Sleep", "Steps", "Heart rate", "Resting heart rate", "Heart rate variability", "Breathing rate", "Skin temperature", "Exercise"), Kind.usual.map { it.title })
        assertEquals(setOf("SLEEP", "STEPS", "HEART_RATE", "RESTING_HEART_RATE", "HEART_RATE_VARIABILITY", "RESPIRATORY_RATE", "SKIN_TEMPERATURE", "EXERCISE", "DISTANCE", "TOTAL_CALORIES_BURNED"), Kind.permissions(Kind.usual).map { it.substringAfter("READ_") }.toSet())
    }

    @Test
    fun the_policy_names_what_is_read() {
        val page = file("main/assets/privacy/android.html").lowercase()
        for (k in Kind.entries) assertTrue(k.title, k.title.lowercase() in page)
        assertTrue("id=\"health\"" in page)
    }

    @Test
    fun a_link_only_counts_for_this_apps_own_server() {
        fun p(u: String, saved: String? = "https://me.example") = WatchActivity.parse(Uri.parse(u), saved)
        assertNotNull(p("promptly://health/watch?server=https%3A%2F%2Fme.example&code=abcdefgh1234"))
        assertNull(p("promptly://health/watch?server=https%3A%2F%2Fother.example&code=abcdefgh1234"))
        assertNull(p("promptly://health/watch?server=https%3A%2F%2Fme.example&code=abcdefgh1234", null))
        assertNull(p("promptly://health/watch"))
        assertNull(p("promptly://health/other?server=https%3A%2F%2Fme.example&code=abcdefgh1234"))
    }

    @Test
    fun a_phone_without_skin_temperature_isnt_offered_it_and_misses_nothing() {
        val s = Seen(server = "me.example", on = true, canSkin = false, granted = Kind.permissions(Kind.usual) - Kind.SKIN.needs, state = State.FINE, fine = 1)
        assertFalse(Kind.SKIN in s.offered)
        assertTrue(s.lost.isEmpty())
        assertEquals(setOf(Kind.SKIN), s.copy(canSkin = true).lost)
    }

    @Test
    fun one_thing_to_do_at_a_time() {
        val ok = Seen(server = "me.example", on = true, granted = Kind.permissions(Kind.usual), state = State.FINE, fine = 1)
        assertNull(notice(ok, nothing))
        assertNull(notice(ok.copy(on = false), nothing))
        fun title(s: Seen) = notice(s, nothing)?.title
        assertEquals("Link this phone first", title(Seen()))
        assertEquals("Health Connect needs an update", title(ok.copy(there = HealthConnect.Companion.There.UPDATE)))
        assertEquals("Android doesn’t let Promptly read this any more", title(ok.copy(granted = emptySet())))
        assertNull("one that was taken away is said at its switch", title(ok.copy(granted = ok.granted - Kind.SLEEP.needs)))
        assertEquals("Android won’t ask again", title(ok.copy(on = false, granted = emptySet(), refusals = 2)))
        assertEquals("Your server says not yet", title(ok.copy(state = Watch.refused(403))))
        assertEquals("Open Health once", title(ok.copy(state = Watch.refused(404))))
        assertEquals("Can’t reach your server", title(ok.copy(state = State.AWAY)))
    }

    @Test
    fun it_says_how_it_really_goes_on() {
        val s = Seen(canBackground = true)
        assertTrue(pace(s.copy(granted = setOf(Kind.BACKGROUND))).startsWith("By itself"))
        assertTrue(pace(s).startsWith("Only when you open Promptly. Android"))
        assertTrue(pace(s.copy(canBackground = false)).endsWith("can’t do it while the app is closed."))
    }

    @Test
    fun when_it_was() {
        val zone = ZoneId.of("Australia/Sydney")
        val today = LocalDate.of(2026, 12, 30)
        fun at(d: LocalDate) = d.atTime(6, 40).atZone(zone).toEpochSecond()
        assertEquals("Today, 06:40", whenSaid(at(today), false, true, today, zone))
        assertEquals("Yesterday", whenSaid(at(today.minusDays(1)), true, true, today, zone))
        assertEquals("3 December", whenSaid(at(LocalDate.of(2026, 12, 3)), true, true, today, zone))
        assertEquals("just now", ago(0, 60_000))
        assertEquals("3 hours ago", ago(0, 3 * 3_600_000 + 5))
    }
}
