package org.promptly.sync.maps

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The arrival bar's words: the traffic delay has a line of its own and is read aloud. */
class EtaBarTest {
    @Test
    fun the_delay_is_a_short_line_of_its_own_and_only_when_there_is_one() {
        assertNull(etaTraffic(null))
        assertNull(etaTraffic(0))
        assertEquals("+1 min traffic", etaTraffic(1))
        assertEquals("+12 min traffic", etaTraffic(12))
    }

    @Test
    fun a_screen_reader_hears_everything_on_the_bar() {
        assertEquals("Arriving 10:06 AM, 6 min, 3.7 km", etaSpoken("10:06 AM", "6 min", "3.7 km", null, false))
        assertEquals("Arriving 10:06 AM, 6 min, 3.7 km. Trip options", etaSpoken("10:06 AM", "6 min", "3.7 km", 0, true))
        assertEquals(
            "Arriving 10:06 AM, 6 min, 3.7 km, 1 minute more in traffic. Trip options",
            etaSpoken("10:06 AM", "6 min", "3.7 km", 1, true),
        )
        assertEquals(
            "Arriving 11:25 AM, 1 hr 25 min, 120 km, 12 minutes more in traffic",
            etaSpoken("11:25 AM", "1 hr 25 min", "120 km", 12, false),
        )
    }
}
