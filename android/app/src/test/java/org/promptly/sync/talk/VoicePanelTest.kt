package org.promptly.sync.talk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** What the panel shows and what pressing it does, without drawing it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class VoicePanelTest {
    private val live = TalkUi(phase = Phase.LIVE)

    @Test
    fun the_bar_is_the_look_until_you_pick_the_light() {
        val context = RuntimeEnvironment.getApplication()
        assertEquals(VoiceLook.BAR, Talk.look(context))
        Talk.setLook(context, VoiceLook.LIGHT)
        assertEquals(VoiceLook.LIGHT, Talk.look(context))
        Talk.setLook(context, VoiceLook.BAR)
        assertEquals(VoiceLook.BAR, Talk.look(context))
    }

    @Test
    fun pressing_the_line_does_what_is_wanted_then() {
        assertEquals(VoicePress.STOP, pressing(live.copy(state = "speaking")))
        assertEquals(VoicePress.STOP, pressing(live.copy(state = "thinking")))
        assertEquals(VoicePress.MUTE, pressing(live))
        assertEquals(VoicePress.UNMUTE, pressing(live.copy(muted = true)))
        assertEquals(VoicePress.UNMUTE, pressing(live.copy(paused = true, state = "speaking")))
        val tap = live.copy(turnMode = "tap")
        assertEquals(VoicePress.TALK, pressing(tap))
        assertEquals(VoicePress.DONE, pressing(tap.copy(talking = true)))
        assertEquals(VoicePress.STOP, pressing(tap.copy(state = "speaking")))
        // Not connected yet, or over: nothing to press.
        assertEquals(VoicePress.NOTHING, pressing(TalkUi(phase = Phase.STARTING)))
        assertEquals(VoicePress.NOTHING, pressing(TalkUi(phase = Phase.ENDED)))
    }

    @Test
    fun the_line_never_looks_like_listening_when_it_is_not() {
        assertEquals(Motion.LISTEN, motionOf(live))
        assertEquals(Motion.STILL, motionOf(live.copy(muted = true)))
        assertEquals(Motion.STILL, motionOf(live.copy(paused = true)))
        assertEquals(Motion.STILL, motionOf(live.copy(turnMode = "tap")))
        assertEquals(Motion.LISTEN, motionOf(live.copy(turnMode = "tap", talking = true)))
        assertEquals(Motion.THINK, motionOf(live.copy(state = "thinking")))
        assertEquals(Motion.SPEAK, motionOf(live.copy(state = "speaking")))
        assertEquals(Motion.THINK, motionOf(live.copy(phase = Phase.RECONNECTING)))
        // "Hey Promptly" opened it: it's listening for you, on the phone only.
        assertEquals(Motion.LISTEN, motionOf(TalkUi(phase = Phase.STARTING, waiting = true)))
        assertEquals(Motion.STILL, motionOf(live.copy(phase = Phase.ENDED)))
    }

    @Test
    fun words_beside_the_line_only_when_it_cannot_say_it() {
        assertNull(aside(live, calm = false))
        assertNull(aside(live.copy(state = "thinking"), calm = false))
        // Animations off: nothing runs along the line, so it's said.
        assertEquals("Thinking", aside(live.copy(state = "thinking"), calm = true))
        assertEquals("Checking your calendar…", aside(live.copy(state = "thinking", tool = "Checking your calendar"), calm = false))
        val answered = listOf(Exchange(1, "timer", true, reply = "Done."))
        assertNull(aside(live.copy(state = "thinking", tool = "Working on it", exchanges = answered), calm = false))
        assertEquals("Muted. Tap the line to carry on.", aside(live.copy(muted = true), calm = false))
        assertEquals("Tap the line to talk.", aside(live.copy(turnMode = "tap"), calm = false))
    }

    @Test
    fun a_long_message_is_on_the_card_so_the_question_is_short() {
        val question = "Message Sam on Promptly: “Running late” Send it?"
        val x = Exchange(1, "tell sam", true, reply = "Moved. $question", spoken = 6, replyDone = true)
        val ask = PendingAsk(question, "a", 0, 0, Sending("Sam", "Running late", "Send Sam this?"))
        assertEquals("Moved. Send Sam this?" to 6, answerShown(x, ask))
        // Once it has started on the question, all of the short one is lit.
        assertEquals("Moved. Send Sam this?".let { it to it.length }, answerShown(x.copy(spoken = 7), ask))
        assertEquals("Moved. Send Sam this?".let { it to it.length }, answerShown(x.copy(spoken = x.reply.length), ask))
        // Any other question is shown as it's said.
        assertEquals(x.reply to 6, answerShown(x, ask.copy(sending = null)))
        assertEquals(x.reply to 6, answerShown(x, null))
    }

    @Test
    fun an_answer_lights_up_as_it_is_said() {
        val x = Exchange(1, "hi", true, reply = "Hello there.", spoken = 5)
        assertEquals("Hello there." to 5, answerShown(x, null))
        // Never spoken (a server that only sends words): all of it.
        assertEquals("Hello there." to 12, answerShown(x.copy(spoken = 0, replyDone = true), null))
        assertEquals("Hello there." to 0, answerShown(x.copy(spoken = 0, replyDone = true, interrupted = true), null))
        assertEquals("Hello there." to 12, answerShown(x.copy(spoken = 99), null))
    }

    @Test
    fun times_follow_the_phones_clock() {
        assertEquals("9:00 am", whenShown(DayRow("09:00", "", "x"), as24 = false))
        assertEquals("09:00", whenShown(DayRow("09:00", "", "x"), as24 = true))
        assertEquals("Thu 2:30 pm", whenShown(DayRow("14:30", "Thu", "x"), as24 = false))
        assertEquals("All day", whenShown(DayRow("all day", "", "x"), as24 = false))
        assertEquals("Thu all day", whenShown(DayRow("all day", "Thu", "x"), as24 = false))
        assertEquals("", whenShown(DayRow("", "", "x"), as24 = false))
        assertEquals("10:00", clock(600_000))
        assertEquals("0:01", clock(400))
        assertEquals("0:00", clock(0))
        assertEquals("1:05:09", clock(3_909_000))
    }

    @Test
    fun quiet_speech_still_moves_the_line() {
        assertEquals(0f, shownLevel(0.004f), 0f)
        assertTrue(shownLevel(0.03f) > 0.3f)
        assertEquals(1f, shownLevel(0.5f), 0f)
    }
}
