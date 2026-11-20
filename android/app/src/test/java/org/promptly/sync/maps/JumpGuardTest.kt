package org.promptly.sync.maps

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.promptly.sync.maps.JumpGuard.Fix

/** A position you can't have reached is left out; a real change of place is believed. */
class JumpGuardTest {
    private val lat = -27.4650
    private val metresPerDegree = 110_540.0

    /** [metres] north of the start, at [seconds]. */
    private fun at(metres: Double, seconds: Double, accuracy: Double = 8.0) = Fix(lat + metres / metresPerDegree, 153.02, accuracy, (seconds * 1000).toLong())

    @Test
    fun ordinary_driving_is_kept() {
        val guard = JumpGuard()
        // 110 km/h, a fix a second.
        repeat(20) { assertTrue(guard.accept(at(it * 30.5, it.toDouble()))) }
    }

    @Test
    fun the_first_fix_is_always_kept() {
        assertTrue(JumpGuard().accept(at(0.0, 0.0)))
    }

    @Test
    fun one_fix_half_a_kilometre_away_is_left_out() {
        val guard = JumpGuard()
        assertTrue(guard.accept(at(0.0, 0.0)))
        assertTrue(guard.accept(at(15.0, 1.0)))
        assertFalse(guard.accept(at(520.0, 2.0)))
        // And the drive carries on from where it really was.
        assertTrue(guard.accept(at(45.0, 3.0)))
    }

    @Test
    fun the_edge_is_top_speed_plus_what_the_fixes_cannot_tell() {
        // One second apart, both good to 8 m: 70 + 8 + 8 + 30 = 116 m.
        val a = at(0.0, 0.0)
        assertTrue(JumpGuard.possible(a, at(115.0, 1.0)))
        assertFalse(JumpGuard.possible(a, at(117.0, 1.0)))
        // More time, or a vaguer fix, allows more.
        assertTrue(JumpGuard.possible(a, at(185.0, 2.0)))
        assertTrue(JumpGuard.possible(a, at(200.0, 1.0, accuracy = 95.0)))
        // Fixes that arrive out of order get no time allowance, not a negative one.
        assertTrue(JumpGuard.possible(at(0.0, 5.0), at(40.0, 4.0)))
    }

    @Test
    fun a_vague_fix_in_a_tunnel_is_not_thrown_out() {
        val guard = JumpGuard()
        assertTrue(guard.accept(at(0.0, 0.0)))
        assertTrue(guard.accept(at(180.0, 1.0, accuracy = 150.0)))
    }

    @Test
    fun after_a_long_gap_the_new_place_is_believed() {
        val guard = JumpGuard()
        assertTrue(guard.accept(at(0.0, 0.0)))
        // Ten seconds of nothing (a tunnel), then 2 km on: more than 70 m/s, but it's been a while.
        assertTrue(guard.accept(at(2000.0, 10.0)))
    }

    @Test
    fun fixes_that_agree_with_each_other_win_in_the_end() {
        val guard = JumpGuard()
        assertTrue(guard.accept(at(0.0, 0.0)))
        // The old fix was the wrong one: three in a row, 900 m away, moving sensibly.
        assertFalse(guard.accept(at(900.0, 1.0)))
        assertFalse(guard.accept(at(915.0, 2.0)))
        assertTrue(guard.accept(at(930.0, 3.0)))
        assertTrue(guard.accept(at(945.0, 4.0)))
    }

    @Test
    fun scattered_bad_fixes_never_add_up() {
        val guard = JumpGuard()
        assertTrue(guard.accept(at(0.0, 0.0)))
        // Each one is far from the last good fix and from each other.
        assertFalse(guard.accept(at(900.0, 1.0)))
        assertFalse(guard.accept(at(-900.0, 2.0)))
        assertFalse(guard.accept(at(900.0, 3.0)))
        assertFalse(guard.accept(at(-900.0, 4.0)))
        assertTrue(guard.accept(at(40.0, 5.0)))
    }

    @Test
    fun reset_forgets_where_you_were() {
        val guard = JumpGuard()
        assertTrue(guard.accept(at(0.0, 0.0)))
        guard.reset()
        assertTrue(guard.accept(at(5000.0, 1.0)))
    }
}
