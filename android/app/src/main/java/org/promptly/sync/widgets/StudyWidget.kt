package org.promptly.sync.widgets

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import org.json.JSONObject
import org.promptly.sync.R

/*
 * Study at a glance: what's due for review today and the lesson that comes
 * next, a tap from either. Drawn from the `study` section of
 * `/api/widgets/glance` ([HubStore]) like the other at-a-glance widgets; its
 * taps open pages of P Study. Its own class by its own name (see the R8 note
 * in proguard-rules.pro): Glance tells widgets apart by class name.
 */

/** The words and the one button, worked out from the saved answer (pure, tested). */
object StudyWords {
    fun due(n: Int): String = when {
        n <= 0 -> "Nothing to review today"
        n == 1 -> "1 idea to review"
        else -> "$n ideas to review"
    }

    /** An honest line about the run of days, or nothing: no nagging about a broken one. */
    fun streak(days: Int, today: Boolean): String? = when {
        days >= 2 -> "$days days in a row"
        today -> "Studied today"
        else -> null
    }

    /** The one button: reviews first when any are due, else the next lesson, else Study itself. */
    fun action(s: JSONObject): Pair<String, String> {
        val review = s.text("review_url")
        val next = s.text("next_url")
        return when {
            s.intOr("due") > 0 && review != null -> "Review" to review
            next != null -> "Next lesson" to next
            else -> "Open Study" to (s.text("url") ?: "/study")
        }
    }
}

class StudyWidget : HubWidget() {
    override val sizeMode = SizeMode.Exact
    override val previewSizeMode: androidx.glance.appwidget.PreviewSizeMode = SizeMode.Responsive(setOf(androidx.compose.ui.unit.DpSize(240.dp, 180.dp)))

    @Composable
    override fun Body(hub: HubState, prefs: Preferences, now: Long) {
        val ctx = LocalContext.current
        val s = space()
        val open = openPage(ctx, Open.STUDY, "/study")
        val st = hub.section("study") ?: return Frame {
            if (hub.fetchedAt == 0L) Note(R.drawable.wg_study, "Getting your subjects…", null, open)
            else Note(R.drawable.wg_study, "Nothing to learn yet", "Start a subject in P Study and what's due shows here.", open)
        }
        val due = st.intOr("due")
        val subject = st.text("subject")
        val (label, path) = StudyWords.action(st)
        val go = openPage(ctx, Open.STUDY, path)
        val button: @Composable () -> Unit = { HeadButton(R.drawable.wg_play, label, go) }
        if (s.small) return Small(
            s, R.drawable.wg_study, if (due > 0) "$due" else null, if (due > 0) "to review" else st.text("next") ?: subject ?: "Nothing due",
            StudyWords.due(due), subject, go, end = button,
        )
        val percent = st.num("percent")
        val pill = s.w >= 110f && s.h >= 150f
        val room = s.under - footerRoom(hub, now, s) - if (pill) pillHeight(s.scale) else 0f
        Frame {
            Title("Study", open, if (pill) ({ Badge(due) }) else button)
            Column(GlanceModifier.defaultWeight().fillMaxWidth()) {
                Fitted(
                    listOf(
                        Part(s.line(15f), 0) { Words(StudyWords.due(due), size = 15.sp, bold = true, modifier = GlanceModifier.clickable(openPage(ctx, Open.STUDY, st.text("review_url") ?: st.text("url") ?: "/study"))) },
                        if (subject != null) Part(s.line(12f) + (if (percent != null) 10f else 0f), 1) {
                            Column(GlanceModifier.fillMaxWidth().clickable(openPage(ctx, Open.STUDY, st.text("next_url") ?: "/study"))) {
                                Muted(subject, max = 1)
                                if (percent != null) {
                                    Spacer(GlanceModifier.height(4.dp))
                                    Bar(percent / 100, s.w, "${percent.toInt()} percent done")
                                }
                            }
                        } else null,
                        st.text("next")?.let { n -> Part(s.line(13f), 2) { Words("Next: $n", size = 13.sp) } },
                        StudyWords.streak(st.intOr("streak"), st.optBoolean("today"))?.let { w -> Part(s.line(12f), 3) { Muted(w, max = 1) } },
                    ),
                    room,
                )
            }
            if (pill) Row(GlanceModifier.fillMaxWidth().padding(top = 8.dp)) { Pill(label, go) }
            HubFooter(hub, now)
        }
    }
}

class StudyWidgetReceiver : HubReceiver() {
    override val glanceAppWidget: GlanceAppWidget = StudyWidget()
}
