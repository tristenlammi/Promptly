package org.promptly.sync.maps

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.ferrostar.LaneInfo
import uniffi.ferrostar.ManeuverModifier
import uniffi.ferrostar.ManeuverType
import uniffi.ferrostar.VisualInstruction
import uniffi.ferrostar.VisualInstructionContent

/** Lanes are shown only when they say something you can act on. */
class LaneRulesTest {
    private fun lane(active: Boolean, vararg ways: String, lit: String? = if (active) ways.last() else null) = LaneInfo(active, ways.toList(), lit)

    private fun instruction(lanes: List<LaneInfo>?, inPrimary: Boolean = false): VisualInstruction {
        val primary = VisualInstructionContent("Turn right", ManeuverType.TURN, ManeuverModifier.RIGHT, null, if (inPrimary) lanes else null, emptyList())
        val sub = if (lanes != null && !inPrimary) VisualInstructionContent("", ManeuverType.TURN, ManeuverModifier.RIGHT, null, lanes, emptyList()) else null
        return VisualInstruction(primary, null, sub, 200.0)
    }

    @Test
    fun some_lanes_to_be_in_and_some_not_are_shown() {
        assertTrue(LaneRules.worthShowing(listOf(lane(false, "straight"), lane(true, "straight", "right"), lane(true, "right"))))
    }

    @Test
    fun every_lane_going_your_way_is_still_shown() {
        // Three lanes all turning right: it tells you any lane will do.
        assertTrue(LaneRules.worthShowing(listOf(lane(true, "left", "right"), lane(true, "right"), lane(true, "right"))))
    }

    @Test
    fun one_lane_is_no_choice() {
        assertFalse(LaneRules.worthShowing(listOf(lane(true, "right"))))
        assertFalse(LaneRules.worthShowing(emptyList()))
    }

    @Test
    fun no_lane_to_be_in_is_nothing_to_follow() {
        assertFalse(LaneRules.worthShowing(listOf(lane(false, "left"), lane(false, "straight"), lane(false, "right"))))
    }

    @Test
    fun too_many_lanes_is_a_mistake_in_the_map() {
        val ten = List(9) { lane(false, "straight") } + lane(true, "right")
        assertTrue(LaneRules.worthShowing(ten))
        assertFalse(LaneRules.worthShowing(ten + lane(false, "straight")))
    }

    @Test
    fun a_lane_lit_for_a_way_it_does_not_go_is_wrong() {
        assertFalse(LaneRules.worthShowing(listOf(lane(false, "straight"), lane(true, "straight", lit = "right"))))
        // Capitals don't matter; a lane with no ways listed is taken on trust.
        assertTrue(LaneRules.worthShowing(listOf(lane(false, "straight"), lane(true, "Right", lit = "right"))))
        assertTrue(LaneRules.worthShowing(listOf(lane(false, "straight"), LaneInfo(true, emptyList(), "right"))))
    }

    @Test
    fun lanes_come_from_under_the_turn_or_on_it() {
        val lanes = listOf(lane(false, "straight"), lane(true, "right"))
        assertEquals(lanes, LaneRules.of(instruction(lanes)))
        assertEquals(lanes, LaneRules.of(instruction(lanes, inPrimary = true)))
        assertNull(LaneRules.of(instruction(null)))
        assertNull(LaneRules.of(instruction(listOf(lane(true, "right")))))
    }
}
