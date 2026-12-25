package org.promptly.sync.browser.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.promptly.sync.R

/** Promptly's own colours (frontend/src/index.css), and its font. */
@Immutable
class Look(
    val dark: Boolean, val bg: Color, val surface: Color, val raised: Color, val hover: Color, val line: Color, val text: Color, val muted: Color,
    /** Under the switch, and the side of it that is showing: always the lighter of the two. */
    val track: Color, val lifted: Color, val accent: Color, val accentText: Color, val onAccent: Color, val danger: Color, val good: Color, val warn: Color,
)

private val Light = Look(
    false, Color(0xFFFAF9F7), Color(0xFFFFFFFF), Color(0xFFF2F0EC), Color(0x0F000000), Color(0x1A000000), Color(0xFF1A1A19), Color(0xFF5F6672),
    Color(0xFFF2F0EC), Color.White, Color(0xFFD97757), Color(0xFFA84B2A), Color.White, Color(0xFFC81E1E), Color(0xFF047857), Color(0xFFB45309),
)
private val Dark = Look(
    true, Color(0xFF1C1917), Color(0xFF27231E), Color(0xFF2E2A24), Color(0x14FFFFFF), Color(0x2EA89484), Color(0xFFF5F5F4), Color(0xFFA8A29E),
    Color(0xFF1C1917), Color(0xFF433D35), Color(0xFFD97757), Color(0xFFD97757), Color.White, Color(0xFFF87171), Color(0xFF34D399), Color(0xFFFBBF24),
)

/** A private tab looks different at a glance, in light and dark alike. */
private val Private = Look(
    true, Color(0xFF17151C), Color(0xFF24212D), Color(0xFF2E2A39), Color(0x14FFFFFF), Color(0x33A79FC4), Color(0xFFF4F3F7), Color(0xFFABA5BC),
    Color(0xFF17151C), Color(0xFF413B51), Color(0xFFA594E0), Color(0xFFB9ABEB), Color(0xFF17151C), Color(0xFFF87171), Color(0xFF34D399), Color(0xFFFBBF24),
)

val LocalLook = staticCompositionLocalOf { Light }
val look: Look @Composable get() = LocalLook.current

val DmSans = FontFamily(
    Font(R.font.dm_sans_400, FontWeight.Normal), Font(R.font.dm_sans_500, FontWeight.Medium),
    Font(R.font.dm_sans_600, FontWeight.SemiBold), Font(R.font.dm_sans_700, FontWeight.Bold),
)

object Type {
    val title = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.SemiBold, fontSize = 20.sp, lineHeight = 26.sp)
    val head = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 22.sp)
    val body = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.Normal, fontSize = 15.sp, lineHeight = 21.sp)
    val strong = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.Medium, fontSize = 15.sp, lineHeight = 21.sp)
    val small = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.Normal, fontSize = 13.sp, lineHeight = 18.sp)
    val tiny = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.Medium, fontSize = 12.sp, lineHeight = 16.sp)
}

fun lookOf(dark: Boolean, private: Boolean): Look = if (private) Private else if (dark) Dark else Light

@Composable
fun BrowserTheme(dark: Boolean, private: Boolean = false, content: @Composable () -> Unit) {
    val l = lookOf(dark, private)
    val scheme = (if (l.dark) darkColorScheme() else lightColorScheme()).copy(
        primary = l.accent, onPrimary = l.onAccent, secondary = l.accent, background = l.bg, onBackground = l.text, surface = l.surface, onSurface = l.text,
        onSurfaceVariant = l.muted, outline = l.line, error = l.danger, surfaceContainerHigh = l.surface, surfaceContainerLow = l.surface, surfaceContainer = l.surface,
    )
    MaterialTheme(colorScheme = scheme) {
        CompositionLocalProvider(LocalLook provides l, LocalContentColor provides l.text, content = content)
    }
}

// ---- The few parts everything is made of

@Composable
fun Words(text: String, style: TextStyle = Type.body, modifier: Modifier = Modifier, color: Color = look.text, lines: Int = Int.MAX_VALUE) =
    Text(text, modifier, color = color, style = style, maxLines = lines, overflow = TextOverflow.Ellipsis)

/** An icon that is a button: 48dp to touch, however small it is drawn. */
@Composable
fun Press(icon: ImageVector, name: String, modifier: Modifier = Modifier, tint: Color = look.text, enabled: Boolean = true, size: Dp = 22.dp, onClick: () -> Unit) {
    Box(
        modifier.size(48.dp).clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = name },
        contentAlignment = Alignment.Center,
    ) { Icon(icon, null, Modifier.size(size), tint = if (enabled) tint else tint.copy(alpha = 0.32f)) }
}

enum class Kind { MAIN, PLAIN, RISK }

@Composable
fun Act(text: String, modifier: Modifier = Modifier, kind: Kind = Kind.PLAIN, enabled: Boolean = true, onClick: () -> Unit) {
    val l = look
    Surface(
        onClick, modifier.heightIn(min = 48.dp), enabled = enabled, shape = RoundedCornerShape(12.dp),
        color = (if (kind == Kind.MAIN) l.accent else l.raised).copy(alpha = if (enabled) 1f else 0.5f),
        contentColor = if (kind == Kind.MAIN) l.onAccent else if (kind == Kind.RISK) l.danger else l.text,
    ) {
        Row(Modifier.padding(horizontal = 18.dp, vertical = 12.dp), Arrangement.Center, Alignment.CenterVertically) { Text(text, style = Type.strong.copy(fontWeight = FontWeight.SemiBold)) }
    }
}

/** A line of a list: icon, words, and something at the end. */
@Composable
fun Line(
    title: String, modifier: Modifier = Modifier, icon: ImageVector? = null, text: String? = null, tint: Color = look.text, enabled: Boolean = true,
    lead: (@Composable () -> Unit)? = null, end: (@Composable RowScope.() -> Unit)? = null, onClick: (() -> Unit)? = null,
) {
    Row(
        modifier.fillMaxWidth().let { if (onClick != null) it.clickable(enabled = enabled, onClick = onClick) else it }.heightIn(min = 52.dp).padding(horizontal = 20.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (lead != null) {
            lead()
            Spacer(Modifier.width(16.dp))
        } else if (icon != null) {
            Icon(icon, null, Modifier.size(20.dp), tint = if (tint == look.text) look.muted else tint)
            Spacer(Modifier.width(18.dp))
        }
        Column(Modifier.weight(1f)) {
            Words(title, Type.body, color = if (enabled) tint else tint.copy(alpha = 0.4f), lines = 2)
            if (!text.isNullOrEmpty()) Words(text, Type.small, color = look.muted, lines = 3)
        }
        end?.invoke(this)
    }
}

/** A line with a switch: the whole line turns it. */
@Composable
fun Flip(title: String, on: Boolean, modifier: Modifier = Modifier, icon: ImageVector? = null, text: String? = null, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    val l = look
    Line(
        title, modifier.toggleable(on, remember { MutableInteractionSource() }, ripple(), enabled, Role.Switch, onChange), icon, text, enabled = enabled,
        end = {
            Spacer(Modifier.width(12.dp))
            Switch(
                on, null, enabled = enabled,
                colors = SwitchDefaults.colors(checkedTrackColor = l.accent, checkedThumbColor = Color.White, uncheckedTrackColor = l.raised, uncheckedThumbColor = l.muted, uncheckedBorderColor = l.line),
            )
        },
    )
}

@Composable
fun Part(text: String, modifier: Modifier = Modifier) = Words(text, Type.tiny, modifier.padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 6.dp).semantics { heading() }, look.muted)

@Composable
fun Card(modifier: Modifier = Modifier, content: @Composable () -> Unit) =
    Surface(modifier, shape = RoundedCornerShape(16.dp), color = look.surface, contentColor = look.text, border = BorderStroke(1.dp, look.line)) { content() }

/** The first letter of a site on its colour, for sites without a picture: the desktop app's tiles. */
private val TILES = listOf(0xFFB9583A, 0xFF96690F, 0xFF5B7A3D, 0xFF36797A, 0xFF5A6CA3, 0xFF90587F).map { Color(it) }

@Composable
fun Tile(name: String, size: Dp = 24.dp, modifier: Modifier = Modifier) {
    val color = remember(name) { TILES[Math.floorMod(name.fold(7) { n, c -> n * 31 + c.code }, TILES.size)] }
    Box(modifier.size(size).clip(RoundedCornerShape(size / 4)).background(color), contentAlignment = Alignment.Center) {
        val px = with(androidx.compose.ui.platform.LocalDensity.current) { (size * 0.52f).toSp() }
        Text((name.firstOrNull { it.isLetterOrDigit() } ?: '•').uppercase(), style = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.Bold, fontSize = px, lineHeight = px), color = Color.White)
    }
}
