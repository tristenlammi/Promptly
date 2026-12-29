package org.promptly.sync.clock

import android.os.Bundle
import android.text.format.DateFormat
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import org.promptly.sync.R

/** What fills the screen while it rings, over the lock screen: the time, what it's for, and
 *  two buttons you can hit half asleep. */
class RingActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(0), SystemBarStyle.dark(0))
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        Ringer.init(this)
        setContent {
            val s by Clock.state.collectAsStateWithLifecycle()
            val alarm = s.alarms.firstOrNull { it.ringing }
            val timer = s.timers.firstOrNull { it.ringing }
            LaunchedEffect(alarm == null && timer == null) { if (alarm == null && timer == null) finish() }
            if (alarm != null) {
                Ringing(null, alarm.label.replaceFirstChar { it.uppercase() }.ifEmpty { "Alarm" }, "Snooze", { Clock.snooze(this, alarm.id) }) { Clock.stopAlarm(this, alarm.id) }
            } else if (timer != null) {
                Ringing(timer.endsAt, timer.label.replaceFirstChar { it.uppercase() }.ifEmpty { "Timer" }, "1 more minute", { Clock.add(this, timer.id, 60_000) }) { Clock.cancelTimer(this, timer.id) }
            }
        }
    }
}

private val Sans = FontFamily(Font(R.font.dm_sans_400), Font(R.font.dm_sans_500, FontWeight.Medium), Font(R.font.dm_sans_600, FontWeight.SemiBold))
private val Paper = Color(0xFFF5F2EE)
private val Dim = Color(0xFFB5ADA4)
private val Terracotta = Color(0xFFD97757)

/** [since]: when a timer ran out (it counts on from there); null for an alarm, which shows the time. */
@Composable
internal fun Ringing(since: Long?, label: String, second: String, onSecond: () -> Unit, onStop: () -> Unit) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1000 - System.currentTimeMillis() % 1000)
            now = System.currentTimeMillis()
        }
    }
    val breath by rememberInfiniteTransition(label = "breath").animateFloat(0f, 1f, infiniteRepeatable(tween(2600), RepeatMode.Reverse), label = "breath")
    Box(Modifier.fillMaxSize().background(Color(0xFF14110F))) {
        // A slow glow behind the time, like something waking up.
        Canvas(Modifier.fillMaxSize()) {
            val at = Offset(size.width / 2, size.height * 0.36f)
            val r = size.minDimension * (0.62f + 0.1f * breath)
            drawCircle(Brush.radialGradient(listOf(Terracotta.copy(alpha = 0.20f + 0.10f * breath), Color.Transparent), at, r), r, at)
        }
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 24.dp, vertical = 28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.weight(1f))
            val context = LocalContext.current
            val big = if (since != null) "-" + Ringer.shown((now - since).coerceAtLeast(0) / 1000 * 1000) else DateFormat.format(if (DateFormat.is24HourFormat(context)) "H:mm" else "h:mm", now).toString()
            Text(big, color = Paper, maxLines = 1, softWrap = false, style = TextStyle(fontFamily = Sans, fontSize = 92.sp, lineHeight = 100.sp, letterSpacing = (-3).sp, fontFeatureSettings = "tnum"))
            Text(label, color = Dim, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center, style = TextStyle(fontFamily = Sans, fontWeight = FontWeight.Medium, fontSize = 22.sp, lineHeight = 28.sp), modifier = Modifier.padding(top = 4.dp))
            Spacer(Modifier.weight(1.4f))
            Big(second, Color(0x1FFFFFFF), Paper, 84, onSecond)
            Spacer(Modifier.padding(top = 14.dp))
            Big("Stop", Terracotta, Color.White, 64, onStop)
        }
    }
}

@Composable
private fun Big(text: String, fill: Color, ink: Color, height: Int, onClick: () -> Unit) = Box(
    Modifier.widthIn(max = 420.dp).fillMaxWidth().clip(CircleShape).background(fill).clickable(role = Role.Button, onClick = onClick).heightIn(min = height.dp).padding(horizontal = 20.dp, vertical = 14.dp),
    contentAlignment = Alignment.Center,
) { Text(text, color = ink, textAlign = TextAlign.Center, style = TextStyle(fontFamily = Sans, fontWeight = FontWeight.SemiBold, fontSize = 20.sp)) }
