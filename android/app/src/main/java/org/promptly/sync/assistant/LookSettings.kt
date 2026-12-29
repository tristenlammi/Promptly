package org.promptly.sync.assistant

import android.content.Context
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import org.promptly.sync.talk.Talk
import org.promptly.sync.talk.VoiceLook
import kotlin.math.PI
import kotlin.math.sin

/** The bar or the light, picked from a small picture of each. */
@Composable
fun LookSettings(context: Context) {
    var look by remember { mutableStateOf(Talk.look(context)) }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("How it looks", style = MaterialTheme.typography.titleMedium)
            Row(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                for ((which, name, detail) in LOOKS) {
                    LookChoice(name, detail, which, look == which, Modifier.weight(1f)) {
                        look = which
                        Talk.setLook(context, which)
                    }
                }
            }
        }
    }
}

private val LOOKS = listOf(
    Triple(VoiceLook.BAR, "The bar", "A small panel over what you're doing."),
    Triple(VoiceLook.LIGHT, "The light", "Large words to read from across the room."),
)

@Composable
private fun LookChoice(name: String, detail: String, which: VoiceLook, picked: Boolean, modifier: Modifier, pick: () -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    val ring = MaterialTheme.colorScheme.onSurface.copy(alpha = if (picked) 0.55f else 0.12f)
    Column(modifier.clip(shape).selectable(picked, role = Role.RadioButton, onClick = pick).padding(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Canvas(Modifier.fillMaxWidth().height(132.dp).clip(shape).border(if (picked) 2.dp else 1.dp, ring, shape)) {
            if (which == VoiceLook.BAR) bar() else light()
        }
        Text(name, Modifier.padding(top = 4.dp), style = MaterialTheme.typography.labelLarge)
        Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private val CLAY = Color(0xFFD97757)

private fun DrawScope.wall() = drawRect(Brush.verticalGradient(listOf(Color(0xFF55707F), Color(0xFF9DB0B0), Color(0xFF3F5A5E))))

private fun DrawScope.words(x: Float, y: Float, wide: Float, thick: Float, color: Color) =
    drawLine(color, Offset(x, y), Offset(x + wide, y), thick, StrokeCap.Round)

private fun DrawScope.bar() {
    wall()
    val gap = 8.dp.toPx()
    val top = size.height - 62.dp.toPx()
    drawRoundRect(Color.White, Offset(gap, top), Size(size.width - 2 * gap, 54.dp.toPx()), CornerRadius(16.dp.toPx()))
    val x = gap + 14.dp.toPx()
    words(x, top + 15.dp.toPx(), size.width * 0.5f, 4.dp.toPx(), Color(0xFF3A3835))
    words(x, top + 25.dp.toPx(), size.width * 0.32f, 4.dp.toPx(), Color(0xFFB9B5AE))
    val path = Path()
    val wide = size.width - 2 * x
    for (i in 0..60) {
        val u = i / 60f
        val y = top + 41.dp.toPx() + sin(PI.toFloat() * u) * 5.dp.toPx() * sin(u * 15)
        if (i == 0) path.moveTo(x, y) else path.lineTo(x + u * wide, y)
    }
    drawPath(path, CLAY, style = Stroke(1.8.dp.toPx(), cap = StrokeCap.Round))
}

private fun DrawScope.light() {
    wall()
    drawRect(Color(0xFF120D0B), alpha = 0.72f)
    val h = 58.dp.toPx()
    drawRect(
        Brush.radialGradient(listOf(Color(0xFFFFD9C2), CLAY, CLAY.copy(alpha = 0f)), Offset(size.width / 2, size.height + 12.dp.toPx()), size.width * 0.62f),
        Offset(0f, size.height - h * 1.4f), Size(size.width, h * 1.4f), alpha = 0.95f,
    )
    val x = 16.dp.toPx()
    words(x, size.height * 0.36f, size.width * 0.62f, 7.dp.toPx(), Color.White)
    words(x, size.height * 0.50f, size.width * 0.4f, 7.dp.toPx(), Color.White.copy(alpha = 0.6f))
}
