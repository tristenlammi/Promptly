package org.promptly.sync.maps

import uniffi.ferrostar.LaneInfo
import uniffi.ferrostar.VisualInstruction

/**
 * Which lanes are worth showing on the turn card. The map's lane data is patchy:
 * shown only when it says something you can act on, and never when it looks wrong.
 */
internal object LaneRules {
    /** More than this isn't a road, it's a mistake in the map (or a toll plaza). */
    const val MAX_LANES = 10

    /** The lanes for this instruction, or null when there's nothing useful to show. */
    fun of(instruction: VisualInstruction): List<LaneInfo>? {
        // The server's router sends lanes with the instruction under the turn, not on it.
        val lanes = instruction.subContent?.laneInfo?.takeIf { it.isNotEmpty() }
            ?: instruction.primaryContent.laneInfo?.takeIf { it.isNotEmpty() }
        return lanes?.takeIf(::worthShowing)
    }

    /**
     * Shown: two or more lanes (one lane is no choice), no more than [MAX_LANES],
     * at least one to be in, and every lane to be in really goes the way it's lit for.
     */
    fun worthShowing(lanes: List<LaneInfo>): Boolean {
        if (lanes.size < 2 || lanes.size > MAX_LANES) return false
        val follow = lanes.filter { it.active }
        if (follow.isEmpty()) return false
        return follow.all { lane ->
            val way = lane.activeDirection
            way == null || lane.directions.isEmpty() || lane.directions.any { it.equals(way, ignoreCase = true) }
        }
    }
}
