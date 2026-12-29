package org.promptly.sync.clock

import java.time.Instant
import java.time.ZoneId
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot

/** The sums behind the clock's face. No Android in here. Degrees go clockwise from twelve; the
 *  face is 360 units wide whatever its size on the screen. */
object Dial {
    const val SIZE = 360f
    const val MIDDLE = SIZE / 2
    /** The face itself, and the first of the timers' arcs around it. */
    const val FACE = 136f
    const val RING = 148f
    const val RING_STEP = 9f
    /** As many arcs as fit around the face; the rest are in the list. */
    const val RINGS = 3
    const val HOUR = 3_600_000L

    data class Hands(val hour: Float, val minute: Float, val second: Float)

    fun hands(now: Long, zone: ZoneId = ZoneId.systemDefault()): Hands {
        val t = Instant.ofEpochMilli(now).atZone(zone)
        val second = (t.second + t.nano / 1e9f) * 6f
        val minute = (t.minute + second / 360f) * 6f
        return Hands((t.hour % 12 + minute / 360f) * 30f, minute, second)
    }

    /** How far round from the minute hand a timer's arc goes: it ends where the hand will be
     *  when it rings. [hours]: whole times round before that. */
    data class Arc(val sweep: Float, val hours: Int)

    fun arc(leftMs: Long): Arc {
        val left = leftMs.coerceAtLeast(0)
        return Arc((left % HOUR) / 10_000f, (left / HOUR).toInt())
    }

    /** Where a finger is: degrees from twelve, and how far from the middle in the face's units. */
    fun polar(x: Float, y: Float, width: Float): Pair<Float, Float> {
        val dx = x / width * SIZE - MIDDLE
        val dy = y / width * SIZE - MIDDLE
        return ((Math.toDegrees(atan2(dy, dx).toDouble()).toFloat() + 450f) % 360f) to hypot(dx, dy)
    }

    /** Only the edge winds: from the middle of the face you can still scroll the page. */
    fun onEdge(radius: Float) = radius in 104f..186f

    /** Whether a finger that went down at [finger] degrees and moved by ([dx], [dy]) means to
     *  wind. Near the minute hand, where the handle is, always. Elsewhere only sideways:
     *  up and down there is somebody scrolling the page. */
    fun winds(finger: Float, minuteHand: Float, dx: Float, dy: Float): Boolean {
        val off = abs(((finger - minuteHand) % 360f + 540f) % 360f - 180f)
        return off <= 25f || abs(dx) > abs(dy) * 1.2f
    }

    /** Winding up a timer: [turned] degrees from the minute hand, further than once round for
     *  more than an hour. Back at the hand it's nothing, and letting go there sets nothing. */
    class Winding(minuteHand: Float, finger: Float) {
        private var last = finger
        var turned = ((finger - minuteHand) % 360f + 360f) % 360f
            private set

        init {
            // Just behind the hand is a slip, not 59 minutes.
            if (turned > 350f) turned = 0f
        }

        val minutes: Int get() = Math.round(turned / 6f)

        fun to(finger: Float) {
            var d = finger - last
            if (d > 180f) d -= 360f
            if (d < -180f) d += 360f
            last = finger
            turned = (turned + d).coerceIn(0f, MOST)
        }

        private companion object {
            const val MOST = 12 * 360f
        }
    }
}
