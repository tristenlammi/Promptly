package org.promptly.sync.talk

import android.content.Context
import kotlinx.coroutines.flow.drop
import org.json.JSONArray
import org.json.JSONObject
import org.promptly.sync.clock.Clock
import org.promptly.sync.clock.ClockState
import org.promptly.sync.clock.Ringer
import java.time.Instant
import java.time.ZoneId

/** Promptly's own clock in a conversation: what it holds, told to the server for as long as
 *  you talk (it keeps none of it), so "how long is left" has an answer. */
object PhoneClock {
    /** Null when this phone can't ring by itself: then its own clock app is used. */
    fun now(context: Context): JSONObject? = if (Ringer.ready(context)) json(Clock.load(context), System.currentTimeMillis()) else null

    suspend fun follow(context: Context, core: TalkCore) {
        Clock.load(context)
        Clock.state.drop(1).collect { now(context)?.let(core::clock) }
    }

    fun json(s: ClockState, now: Long, zone: ZoneId = ZoneId.systemDefault()): JSONObject = JSONObject()
        .put("timers", JSONArray(s.timers.filter { it.mine }.map {
            JSONObject().put("id", it.id).put("label", it.label).put("left_s", it.left(now) / 1000.0).put("paused", it.paused).put("ringing", it.ringing)
        }))
        .put("alarms", JSONArray(s.alarms.map { a ->
            JSONObject().put("id", a.id).put("label", a.label).put("hour", a.hour).put("minute", a.minute)
                .put("days", JSONArray(a.days.map { it.value }.sorted())).put("ringing", a.ringing)
                .put("next", a.next(now, zone)?.let { Instant.ofEpochMilli(it).atZone(zone).toLocalDateTime().toString() } ?: JSONObject.NULL)
        }))
}
