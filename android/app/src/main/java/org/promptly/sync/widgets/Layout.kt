package org.promptly.sync.widgets

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.ColumnScope
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.Text
import org.promptly.sync.R
import kotlin.math.min

/**
 * The room inside a widget's frame, and which of the four shapes it is. Every
 * widget draws all four, so it can be dragged to any size:
 * [tiny] (one place: an icon and a number), [tile] (two by two on a small phone:
 * an icon, the number, what it is), [strip] (one row: the same on a line) and,
 * when none of those, the whole thing.
 */
class Space(val w: Float, val h: Float, val scale: Float) {
    val strip = h < 84f && w >= 150f
    val tiny = !strip && (w < 62f || h < 62f)
    val tile = !strip && !tiny && ((w < 100f && h < 150f) || h < 84f)
    val small = strip || tiny || tile

    fun line(sp: Float) = Fit.line(sp, scale)
    /** Under a [Title]. */
    val under: Float get() = h - title - 2f
    val title: Float get() = maxOf(line(14f), 34f) + 6f
}

@Composable
fun space(): Space = spaceOf(LocalSize.current)

@Composable
fun spaceOf(s: androidx.compose.ui.unit.DpSize): Space {
    return Space(s.width.value - 2 * Fit.side(s), s.height.value - 2 * Fit.top(s), LocalContext.current.resources.configuration.fontScale)
}

/** A widget too small for its rows, in the shape [s] says. [value]: the number that
 *  matters and [label] what it counts; [title] and [sub]: the same said on a row,
 *  with a button at its [end]. [picture] takes the icon's place (a ring, a face). */
@Composable
fun Small(
    s: Space, icon: Int, value: String?, label: String, title: String, sub: String?, action: Action,
    picture: (@Composable (Float) -> Unit)? = null, end: (@Composable () -> Unit)? = null,
    fill: androidx.glance.unit.ColorProvider? = null, ink: androidx.glance.unit.ColorProvider = WColors.text, soft: androidx.glance.unit.ColorProvider = WColors.muted,
) {
    val ctx = LocalContext.current
    val said = GlanceModifier.fillMaxSize().semantics { contentDescription = title + (sub?.let { ". $it" } ?: "") }
    Frame(fill = fill, action = action) {
        when {
            s.strip -> Row(said, verticalAlignment = Alignment.CenterVertically) {
                val d = min(s.h, 40f)
                if (picture != null) picture(d) else Icon(icon, 24.dp)
                Spacer(GlanceModifier.width(10.dp))
                Column(GlanceModifier.defaultWeight()) {
                    Text(title, style = WText.style(14.sp, ink, bold = true), maxLines = 1)
                    if (sub != null && s.h >= s.line(14f) + s.line(12f)) Text(sub, style = WText.style(12.sp, soft), maxLines = 1)
                }
                if (end != null) {
                    Spacer(GlanceModifier.width(8.dp))
                    end()
                }
            }
            s.tiny -> Column(said, verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) {
                val number = value != null && s.h >= 44f
                val d = min(s.w, s.h)
                if (picture != null) picture(if (number) d * 0.58f else d) else Icon(icon, if (number) 22.dp else 28.dp)
                if (number) Text(value!!, style = WText.style(exactly(ctx, min(20f, s.w / (value.length * 0.58f)).coerceAtLeast(10f)), ink, bold = true), maxLines = 1)
            }
            else -> Column(said) {
                val em = min(28f, s.w / ((value?.length ?: 1) * 0.56f)).coerceAtLeast(13f)
                // The picture gives way to the words under it.
                val d = if (picture == null) 22f else min(s.h - (if (value != null) em * 1.4f else 0f) - s.line(12f) - 2f, 44f).coerceAtLeast(24f)
                if (picture != null) picture(d) else Icon(icon, d.dp)
                Spacer(GlanceModifier.defaultWeight())
                if (value != null) Text(value, style = WText.style(exactly(ctx, em), ink, bold = true), maxLines = 1)
                val left = s.h - d - (if (value != null) em * 1.34f else 0f)
                val lines = (left / s.line(12f)).toInt().coerceAtMost(if (value == null) 3 else 2)
                if (lines > 0) Text(label, style = WText.style(12.sp, if (value == null) ink else soft), maxLines = lines)
            }
        }
    }
}

/** One part of a widget: how tall it is, and how much it matters (0 first). */
class Part(val h: Float, val rank: Int, val draw: @Composable () -> Unit)

object Parts {
    /** At least this between two parts. */
    const val GAP = 3f

    /** The parts that fit in [room], the ones that matter most first, in their own order. */
    fun <T> fit(all: List<T>, room: Float, h: (T) -> Float, rank: (T) -> Int): List<T> {
        var left = room
        val keep = all.withIndex().sortedBy { rank(it.value) }.filter { (_, p) -> (h(p) <= left).also { fits -> if (fits) left -= h(p) } }.map { it.index }.toSet()
        return all.filterIndexed { i, _ -> i in keep }
    }
}

/** The parts that fit, one under another; what's left over goes between them, up to a point. */
@Composable
fun ColumnScope.Fitted(all: List<Part?>, room: Float) {
    val parts = Parts.fit(all.filterNotNull(), room + Parts.GAP, { it.h + Parts.GAP }, { it.rank })
    val gap = if (parts.size < 2) 0f else ((room - parts.sumOf { it.h.toDouble() }.toFloat()) / (parts.size - 1)).coerceIn(0f, 9f)
    parts.take(5).forEachIndexed { i, p ->
        if (i > 0 && gap >= 1f) Spacer(GlanceModifier.height(gap.dp))
        p.draw()
    }
    if (parts.size > 5) Column(GlanceModifier.fillMaxWidth()) {
        for (p in parts.drop(5).take(5)) {
            if (gap >= 1f) Spacer(GlanceModifier.height(gap.dp))
            p.draw()
        }
    }
}

/** How tall each of [n] rows is when they share [room]: at least [row], a third more at most. */
fun rowHeight(n: Int, row: Float, room: Float): Float = if (n <= 0) row else (room / n).coerceIn(row, row * 1.35f)

/** Rows in a column of any length (Glance allows ten children at a time). */
@Composable
fun <T> Rows(rows: List<T>, draw: @Composable (T) -> Unit) {
    for (few in rows.chunked(9)) Column(GlanceModifier.fillMaxWidth()) { for (r in few) draw(r) }
}

/** A thin bar, [part] of it filled. */
@Composable
fun Bar(part: Double, w: Float, said: String, color: androidx.glance.unit.ColorProvider = WColors.mark) {
    val fill = (w * part.coerceIn(0.0, 1.0).toFloat()).coerceAtLeast(if (part > 0) 6f else 0f)
    androidx.glance.layout.Box(GlanceModifier.fillMaxWidth().height(6.dp).shape(WColors.line, 100.dp).semantics { contentDescription = said }) {
        if (fill > 0f) androidx.glance.layout.Box(GlanceModifier.width(fill.dp).height(6.dp).shape(color, 100.dp)) {}
    }
}

/** A round tick: empty, or terracotta with a check. [h]: the height of its row, all of it to tap. */
@Composable
fun TickCircle(done: Boolean, said: String, action: Action, h: Float = Fit.CHECK, color: androidx.glance.unit.ColorProvider = WColors.muted) {
    val d = min(22f, h - 8f)
    androidx.glance.layout.Box(
        GlanceModifier.width((d + 10f).dp).height(h.dp).clickable(action).semantics { contentDescription = said },
        contentAlignment = Alignment.CenterStart,
    ) { Icon(if (done) R.drawable.wg_circle_done else R.drawable.wg_circle, d.dp, if (done) null else color) }
}
