package org.promptly.sync.maps

import kotlin.math.cos
import kotlin.math.hypot

/**
 * Throws out positions you can't have got to. A phone now and then reports one fix
 * hundreds of metres away (a reflection off a building, a stale fix from another
 * source); taken at face value it skips turns or sets off a new route. A fix is kept
 * when the distance from the last kept one is something a car could have covered in
 * the time between them, give or take what the two fixes admit they don't know.
 *
 * Coming out of a tunnel or a long gap is not a jump: after [GAP_MS] with nothing
 * kept, or once [AGREEING] fixes in a row agree with each other about the new place,
 * the new place is believed.
 */
internal class JumpGuard {
    data class Fix(val lat: Double, val lon: Double, val accuracy: Double, val atMs: Long)

    private var kept: Fix? = null
    private var doubted: Fix? = null
    private var agreeing = 0

    fun reset() {
        kept = null
        doubted = null
        agreeing = 0
    }

    /** True: use this fix. False: it's a jump, leave it out. */
    fun accept(fix: Fix): Boolean {
        val last = kept
        if (last == null || fix.atMs - last.atMs >= GAP_MS || possible(last, fix)) return keep(fix)
        // Not reachable from the last good fix. Is it at least consistent with the
        // last one we doubted? Enough of those in a row and it's where you really are.
        val before = doubted
        agreeing = if (before != null && possible(before, fix)) agreeing + 1 else 1
        doubted = fix
        return if (agreeing >= AGREEING) keep(fix) else false
    }

    private fun keep(fix: Fix): Boolean {
        kept = fix
        doubted = null
        agreeing = 0
        return true
    }

    companion object {
        /** Faster than any car on a road: 70 m/s is about 250 km/h. */
        const val TOP_SPEED = 70.0
        const val SLACK_METRES = 30.0
        const val GAP_MS = 10_000L
        const val AGREEING = 3

        /** Could a car get from [a] to [b] in the time between them? */
        fun possible(a: Fix, b: Fix): Boolean {
            val seconds = ((b.atMs - a.atMs).coerceAtLeast(0L)) / 1000.0
            return metres(a, b) <= TOP_SPEED * seconds + a.accuracy.coerceAtLeast(0.0) + b.accuracy.coerceAtLeast(0.0) + SLACK_METRES
        }

        fun metres(a: Fix, b: Fix): Double {
            val k = cos(Math.toRadians((a.lat + b.lat) / 2)) * 111_320.0
            return hypot((b.lon - a.lon) * k, (b.lat - a.lat) * 110_540.0)
        }
    }
}
