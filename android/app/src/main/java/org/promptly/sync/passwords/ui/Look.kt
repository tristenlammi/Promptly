// How the vault looks on a phone: the colours, sizes and type of every Promptly app
// (look/Tokens.kt, made from design/tokens.json), and the parts its screens are built from. Some
// carry the names of Material's own parts on purpose: a screen in this package that says Button
// gets this one.
package org.promptly.sync.passwords.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog as MaterialDialog
import androidx.compose.material3.Checkbox as MaterialCheckbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch as MaterialSwitch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import org.promptly.sync.browser.ui.DmSans
import org.promptly.sync.browser.ui.LocalLook
import org.promptly.sync.browser.ui.lookOf
import org.promptly.sync.look.Colours
import org.promptly.sync.look.Tokens
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.talk.calm

internal val LocalInk = staticCompositionLocalOf { Tokens.light }
internal val ink: Colours @Composable get() = LocalInk.current

internal val EASE = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)

private fun type(size: Float, weight: FontWeight = FontWeight.Normal, line: Float = 1.4f, space: Float = 0f) =
    TextStyle(fontFamily = DmSans, fontWeight = weight, fontSize = size.sp, lineHeight = (size * line).sp, letterSpacing = space.em)

private val TYPE = Typography(
    headlineMedium = type(26f, FontWeight.SemiBold, 1.2f, -0.02f), headlineSmall = type(22f, FontWeight.SemiBold, 1.25f, -0.015f),
    titleLarge = type(20f, FontWeight.SemiBold, 1.3f, -0.01f), titleMedium = type(16f, FontWeight.SemiBold, 1.35f), titleSmall = type(15f, FontWeight.SemiBold, 1.35f),
    bodyLarge = type(16f), bodyMedium = type(15f), bodySmall = type(13.5f),
    labelLarge = type(15f, FontWeight.SemiBold, 1.3f), labelMedium = type(13.5f, FontWeight.Medium, 1.3f), labelSmall = type(12f, FontWeight.Medium, 1.3f),
)

/** The look of the rest of Promptly. Test tags reach UI Automator as ids. */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun PwTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val c = if (dark) Tokens.dark else Tokens.light
    // Whatever is still Material's own takes its colours from here.
    val scheme = (if (dark) darkColorScheme() else lightColorScheme()).copy(
        primary = c.accent, onPrimary = c.onAccent, secondary = c.accent, onSecondary = c.onAccent, background = c.sheet, onBackground = c.text, surface = c.sheet, onSurface = c.text,
        onSurfaceVariant = c.textMuted, outline = c.borderStrong, outlineVariant = c.line, error = c.dangerInk,
        primaryContainer = c.inset, onPrimaryContainer = c.text, secondaryContainer = c.active.compositeOver(c.sheet), onSecondaryContainer = c.text,
        tertiaryContainer = c.warningSoft.compositeOver(c.sheet), onTertiaryContainer = c.text, errorContainer = c.dangerSoft.compositeOver(c.sheet), onErrorContainer = c.text,
        surfaceContainerLowest = c.card, surfaceContainerLow = c.card, surfaceContainer = c.over, surfaceContainerHigh = c.over, surfaceContainerHighest = c.card, scrim = c.veil,
    )
    val shapes = Shapes(RoundedCornerShape(8.dp), RoundedCornerShape(Tokens.rRow), RoundedCornerShape(Tokens.rBox), RoundedCornerShape(Tokens.rCard), RoundedCornerShape(Tokens.rDlg))
    MaterialTheme(colorScheme = scheme, typography = TYPE, shapes = shapes) {
        CompositionLocalProvider(LocalInk provides c, LocalLook provides lookOf(dark, false)) {
            Surface(Modifier.fillMaxSize().semantics { testTagsAsResourceId = true }, color = c.sheet, contentColor = c.text) {
                CompositionLocalProvider(LocalTextStyle provides TYPE.bodyMedium, content = content)
            }
        }
    }
}

// ---- Buttons ---------------------------------------------------------------------------

private enum class Face { Main, Plain, Ghost, Risk }

@Composable
private fun Press(face: Face, onClick: () -> Unit, modifier: Modifier, enabled: Boolean, small: Boolean, content: @Composable RowScope.() -> Unit) {
    val c = ink
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    val scale by animateFloatAsState(if (pressed && !calm()) 0.97f else 1f, tween(Tokens.MOTION_FAST), label = "press")
    val fill = when (face) {
        Face.Main -> c.accent
        Face.Plain -> c.well
        Face.Risk -> c.dangerSoft
        Face.Ghost -> Color.Transparent
    }
    val words = when (face) {
        Face.Main -> c.onAccent
        Face.Risk -> c.dangerInk
        else -> c.text
    }
    Row(
        modifier.graphicsLayer { scaleX = scale; scaleY = scale; alpha = if (enabled) 1f else 0.45f }.clip(RoundedCornerShape(12.dp)).background(fill)
            .clickable(touch, ripple(), enabled, role = Role.Button, onClick = onClick).heightIn(min = if (small) 44.dp else 48.dp).padding(horizontal = if (face == Face.Ghost) 12.dp else 16.dp, vertical = 8.dp),
        Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(LocalContentColor provides words, LocalTextStyle provides TYPE.labelLarge.copy(fontWeight = if (face == Face.Main) FontWeight.SemiBold else FontWeight.Medium)) { content() }
    }
}

/** The one main thing on a screen. */
@Composable
fun Button(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) = Press(Face.Main, onClick, modifier, enabled, false, content)

@Composable
fun OutlinedButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) = Press(Face.Plain, onClick, modifier, enabled, false, content)

@Composable
fun TextButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) = Press(Face.Ghost, onClick, modifier, enabled, true, content)

@Composable
fun RiskButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) = Press(Face.Risk, onClick, modifier, enabled, false, content)

/** An icon that is a button: 48dp to touch, however small it's drawn. */
@Composable
internal fun IconPress(icon: ImageVector, name: String, modifier: Modifier = Modifier, tint: Color = ink.textMuted, size: Dp = 20.dp, onClick: () -> Unit) {
    Box(
        modifier.size(48.dp).clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = name },
        contentAlignment = Alignment.Center,
    ) { Icon(icon, null, Modifier.size(size), tint = tint) }
}

// ---- Boxes to type in, switches, chips --------------------------------------------------

@Composable
fun OutlinedTextField(
    value: String, onValueChange: (String) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, label: (@Composable () -> Unit)? = null, placeholder: (@Composable () -> Unit)? = null,
    leadingIcon: (@Composable () -> Unit)? = null, trailingIcon: (@Composable () -> Unit)? = null, supportingText: (@Composable () -> Unit)? = null, isError: Boolean = false,
    visualTransformation: VisualTransformation = VisualTransformation.None, keyboardOptions: KeyboardOptions = KeyboardOptions.Default, keyboardActions: KeyboardActions = KeyboardActions.Default,
    singleLine: Boolean = false, minLines: Int = 1, maxLines: Int = if (singleLine) 1 else Int.MAX_VALUE,
) {
    val c = ink
    val touch = remember { MutableInteractionSource() }
    val focused by touch.collectIsFocusedAsState()
    val line by animateColorAsState(if (focused) c.highlight else Color.Transparent, tween(Tokens.MOTION_FAST), label = "ring")
    val fill = c.well.compositeOver(c.sheet)
    TextField(
        value, onValueChange, modifier.drawBehind { drawRoundRect(line, cornerRadius = androidx.compose.ui.geometry.CornerRadius(14.dp.toPx()), style = Stroke(3.dp.toPx())) },
        enabled, textStyle = TYPE.bodyLarge, label = label, placeholder = placeholder, leadingIcon = leadingIcon, trailingIcon = trailingIcon, supportingText = supportingText, isError = isError,
        visualTransformation = visualTransformation, keyboardOptions = keyboardOptions, keyboardActions = keyboardActions, singleLine = singleLine, minLines = minLines, maxLines = maxLines,
        interactionSource = touch, shape = RoundedCornerShape(14.dp),
        colors = TextFieldDefaults.colors(
            focusedContainerColor = fill, unfocusedContainerColor = fill, disabledContainerColor = fill, errorContainerColor = fill,
            focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent, disabledIndicatorColor = Color.Transparent, errorIndicatorColor = Color.Transparent,
            focusedLabelColor = c.textMuted, unfocusedLabelColor = c.textMuted, focusedPlaceholderColor = c.textMuted, unfocusedPlaceholderColor = c.textMuted, cursorColor = c.text,
        ),
    )
}

@Composable
fun Switch(checked: Boolean, onCheckedChange: ((Boolean) -> Unit)?, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val c = ink
    MaterialSwitch(
        checked, onCheckedChange, modifier, enabled = enabled,
        colors = SwitchDefaults.colors(checkedTrackColor = c.accent, checkedThumbColor = Color.White, uncheckedTrackColor = c.insetStrong, uncheckedThumbColor = c.textMuted, uncheckedBorderColor = Color.Transparent),
    )
}

@Composable
fun Checkbox(checked: Boolean, onCheckedChange: ((Boolean) -> Unit)?, modifier: Modifier = Modifier) =
    MaterialCheckbox(checked, onCheckedChange, modifier, colors = CheckboxDefaults.colors(checkedColor = ink.accent, checkmarkColor = Color.White, uncheckedColor = ink.borderStrong))

/** Chosen is always grey. */
@Composable
fun FilterChip(selected: Boolean, onClick: () -> Unit, label: @Composable () -> Unit, modifier: Modifier = Modifier) {
    val c = ink
    val fill by animateColorAsState(if (selected) c.active else c.well, tween(Tokens.MOTION_FAST), label = "chip")
    Box(
        modifier.heightIn(min = 48.dp).clickable(remember { MutableInteractionSource() }, null, role = Role.Button, onClick = onClick).semantics { this.selected = selected },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.clip(RoundedCornerShape(Tokens.rBtn)).background(fill).let { if (selected) it.drawBehind { drawRoundRect(c.highlight, cornerRadius = androidx.compose.ui.geometry.CornerRadius(Tokens.rBtn.toPx()), style = Stroke(2.dp.toPx())) } else it }
                .heightIn(min = 34.dp).padding(horizontal = 12.dp),
            contentAlignment = Alignment.Center,
        ) {
            CompositionLocalProvider(LocalContentColor provides if (selected) c.text else c.textMuted, LocalTextStyle provides TYPE.labelMedium, content = label)
        }
    }
}

// ---- Cards, lists, dialogs ----------------------------------------------------------------

/** What colour a card has: nothing to say, something to look at, or something wrong. */
enum class Tone { Card, Quiet, Warn, Danger, Good }

@Composable
fun Card(modifier: Modifier = Modifier, tone: Tone = Tone.Card, content: @Composable ColumnScope.() -> Unit) {
    val c = ink
    val fill = when (tone) {
        Tone.Card -> c.card
        Tone.Quiet -> c.inset
        Tone.Warn -> c.warningSoft
        Tone.Danger -> c.dangerSoft
        Tone.Good -> c.successSoft
    }
    Surface(modifier, RoundedCornerShape(Tokens.rBox), fill, c.text, border = if (tone == Tone.Card) BorderStroke(1.dp, c.border) else null) { Column(content = content) }
}

@Composable
fun HorizontalDivider(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().heightIn(min = 1.dp, max = 1.dp).background(ink.line))

@Composable
fun AlertDialog(onDismissRequest: () -> Unit, confirmButton: @Composable () -> Unit, modifier: Modifier = Modifier, dismissButton: (@Composable () -> Unit)? = null, title: (@Composable () -> Unit)? = null, text: (@Composable () -> Unit)? = null) {
    val c = ink
    MaterialDialog(
        onDismissRequest, confirmButton, modifier, dismissButton, null, title, text, RoundedCornerShape(Tokens.rDlg), c.over, titleContentColor = c.text, textContentColor = c.textMuted, tonalElevation = 0.dp,
    )
}

/** The screen's name, with the way back. */
@Composable
internal fun Header(title: String, onBack: (() -> Unit)?, end: (@Composable RowScope.() -> Unit)? = null) {
    if (onBack != null) androidx.activity.compose.BackHandler(onBack = onBack)
    Row(Modifier.fillMaxWidth().heightIn(min = Tokens.hHead), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) IconPress(Marks.Back, "Back", Modifier.testTag("back"), ink.text, 22.dp, onBack)
        Text(title, Modifier.weight(1f).padding(start = if (onBack == null) 20.dp else 4.dp).semantics { heading() }, style = MaterialTheme.typography.headlineSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        end?.invoke(this)
    }
}

/** A page behind one of the four places: its name, and what's on it, which scrolls. */
@Composable
internal fun Page(title: String, onBack: (() -> Unit)?, tag: String = "page", sub: String? = null, end: (@Composable RowScope.() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().testTag(tag)) {
        Header(title, onBack, end)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 28.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            if (sub != null) Text(sub, Modifier.padding(horizontal = 4.dp), color = ink.textMuted)
            content()
        }
    }
}

@Composable
internal fun Section(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier.padding(start = 4.dp, end = 4.dp, top = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)

@Composable
internal fun Small(text: String, modifier: Modifier = Modifier, color: Color = ink.textMuted) = Text(text, modifier, color = color, style = MaterialTheme.typography.bodySmall)

/** A list: a white card, a hair of a line between two of them. */
@Composable
internal fun Lines(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Card(modifier.fillMaxWidth(), content = content)

/** A line of it. `end` is what stands on the right; without one, a line that leads on has an arrow. */
@Composable
internal fun LineRow(
    title: String, modifier: Modifier = Modifier, icon: ImageVector? = null, detail: String? = null, value: String? = null, danger: Boolean = false, first: Boolean = false,
    lead: (@Composable () -> Unit)? = null, end: (@Composable RowScope.() -> Unit)? = null, onClick: (() -> Unit)? = null,
) {
    val c = ink
    if (!first) HorizontalDivider()
    Row(
        modifier.fillMaxWidth().let { if (onClick != null) it.clickable(onClick = onClick) else it }.heightIn(min = 56.dp).padding(start = 16.dp, end = if (end != null) 6.dp else 14.dp, top = 9.dp, bottom = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (lead != null) {
            lead()
            Spacer(Modifier.width(12.dp))
        } else if (icon != null) {
            Icon(icon, null, Modifier.size(20.dp), tint = if (danger) c.dangerInk else c.textMuted)
            Spacer(Modifier.width(14.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(title, color = if (danger) c.dangerInk else c.text)
            if (!detail.isNullOrEmpty()) Small(detail)
        }
        if (value != null) Small(value, Modifier.padding(start = 10.dp))
        if (end != null) {
            Spacer(Modifier.width(8.dp))
            end()
        } else if (onClick != null) Icon(Marks.Next, null, Modifier.padding(start = 6.dp).size(16.dp), tint = c.textSubtle)
    }
}

/** A line with a switch: the whole line turns it. */
@Composable
internal fun SwitchRow(title: String, on: Boolean, tag: String, detail: String? = null, first: Boolean = false, enabled: Boolean = true, lead: (@Composable () -> Unit)? = null, onChange: (Boolean) -> Unit) {
    LineRow(
        title, Modifier.toggleable(on, remember { MutableInteractionSource() }, ripple(), enabled, Role.Switch, onChange).testTag(tag), detail = detail, first = first, lead = lead,
        end = { Switch(on, null, Modifier.padding(start = 10.dp, end = 8.dp), enabled) },
    )
}

/** Something to know, or that went wrong. */
@Composable
internal fun Notice(text: String, modifier: Modifier = Modifier, tone: Tone = Tone.Quiet, action: Pair<String, () -> Unit>? = null, actionTag: String = "notice-go") {
    Card(modifier.fillMaxWidth(), tone) {
        Row(Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp).heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(text, Modifier.weight(1f).padding(vertical = 3.dp))
            if (action != null) OutlinedButton(action.second, Modifier.padding(start = 8.dp).testTag(actionTag)) { Text(action.first) }
        }
    }
}

@Composable
fun ErrorCard(text: String) {
    Card(Modifier.fillMaxWidth(), Tone.Danger) { Text(text, Modifier.padding(horizontal = 16.dp, vertical = 12.dp).testTag("error")) }
}

/** The words two people compare. */
@Composable
internal fun WordsBox(words: List<String>, tag: String) {
    Card(Modifier.fillMaxWidth(), Tone.Quiet) { Text(words.joinToString(" "), Modifier.padding(16.dp).testTag(tag), style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Medium, lineHeight = 32.sp)) }
}

/** Opens and shuts in place. */
@Composable
internal fun Fold(open: Boolean, content: @Composable ColumnScope.() -> Unit) {
    if (calm()) {
        if (open) Column(verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
        return
    }
    AnimatedVisibility(open, enter = expandVertically(tween(Tokens.MOTION_SLOW, easing = EASE)) + fadeIn(), exit = shrinkVertically(tween(Tokens.MOTION_BASE)) + fadeOut()) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    }
}

// ---- Letters, faces, rings ------------------------------------------------------------------

private val Colours.tiles get() = listOf(tile1, tile2, tile3, tile4, tile5, tile6)

private val GLYPHS = mapOf(
    "note" to { Marks.Note }, "card" to { Marks.Card }, "document" to { Marks.Id }, "identity" to { Marks.User }, "wifi" to { Marks.Wifi }, "bank" to { Marks.Bank },
    "apikey" to { Marks.Key }, "ssh" to { Marks.Terminal }, "totp" to { Marks.Timer }, "passkey" to { Marks.Key }, "folder" to { Marks.Folder },
)

/** The coloured letter that stands for a login. The colour comes from its name, on the phone. */
@Composable
internal fun Letter(title: String, kind: String, size: Dp = 40.dp, modifier: Modifier = Modifier, image: androidx.compose.ui.graphics.ImageBitmap? = null) {
    val c = ink
    val hue = c.tiles[remember(title) { Show.hueOf(title) }]
    val back = hue.copy(alpha = 0.16f).compositeOver(c.card)
    val fore = lerp(c.text, hue, 0.72f)
    Box(modifier.size(size).clip(RoundedCornerShape(size * 0.28f)).background(back), contentAlignment = Alignment.Center) {
        val glyph = GLYPHS[kind]
        when {
            image != null -> androidx.compose.foundation.Image(image, null, Modifier.size(size * 0.62f))
            glyph != null -> Icon(glyph(), null, Modifier.size(size * 0.48f), tint = fore)
            else -> {
                val px = with(LocalDensity.current) { (size * 0.44f).toSp() }
                Text(Show.letterOf(title), color = fore, style = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.SemiBold, fontSize = px, lineHeight = px))
            }
        }
    }
}

@Composable
internal fun FaceOf(name: String, size: Dp = 30.dp) {
    val back = ink.tiles[remember(name) { Show.hueOf(name) }]
    Box(Modifier.size(size).clip(CircleShape).background(back), contentAlignment = Alignment.Center) {
        val px = with(LocalDensity.current) { (size * 0.42f).toSp() }
        Text(Show.letterOf(name).uppercase(), color = Color.White, style = TextStyle(fontFamily = DmSans, fontWeight = FontWeight.SemiBold, fontSize = px, lineHeight = px))
    }
}

@Composable
internal fun FacesOf(names: List<String>, size: Dp = 28.dp) {
    val under = ink.card
    Row(horizontalArrangement = Arrangement.spacedBy((-8).dp)) {
        names.take(3).forEach { n -> Box(Modifier.clip(CircleShape).background(under).padding(2.dp)) { FaceOf(n, size) } }
    }
}

/** How much is left, from 1 to 0. */
@Composable
internal fun Ring(left: Float, name: String, modifier: Modifier = Modifier, color: Color = LocalContentColor.current, size: Dp = 22.dp) {
    Canvas(modifier.size(size).semantics { contentDescription = name }) {
        val w = 2.6.dp.toPx()
        val inset = w / 2 + 1.dp.toPx()
        val box = Size(this.size.width - inset * 2, this.size.height - inset * 2)
        val at = androidx.compose.ui.geometry.Offset(inset, inset)
        drawArc(color.copy(alpha = 0.18f), 0f, 360f, false, at, box, style = Stroke(w))
        drawArc(color, -90f, 360f * left.coerceIn(0f, 1f), false, at, box, style = Stroke(w, cap = StrokeCap.Round))
    }
}

/** Runs from `from` to `until` by itself, without drawing anything else again. */
@Composable
internal fun RunningRing(from: Long, until: Long, name: String, color: Color = LocalContentColor.current) {
    val left = remember(from, until) { Animatable(((until - System.currentTimeMillis()).toFloat() / (until - from)).coerceIn(0f, 1f)) }
    LaunchedEffect(from, until) { left.animateTo(0f, tween((until - System.currentTimeMillis()).coerceAtLeast(0L).toInt(), easing = LinearEasing)) }
    Ring(left.value, name, color = color)
}

/** Big and in the middle: nothing here, or one thing to do. */
@Composable
internal fun Big(icon: ImageVector?, title: String, text: String?, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit = {}) {
    Column(modifier.fillMaxWidth().padding(PaddingValues(horizontal = 28.dp, vertical = 36.dp)), Arrangement.spacedBy(10.dp), Alignment.CenterHorizontally) {
        if (icon != null) Icon(icon, null, Modifier.size(38.dp), tint = ink.textMuted)
        Text(title, style = MaterialTheme.typography.titleLarge, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        if (text != null) Text(text, color = ink.textMuted, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        content()
    }
}

/** The lock that opens: its bow lifts as the vault does. */
@Composable
internal fun OpeningLock(open: Boolean, modifier: Modifier = Modifier, body: Color = Color.White) {
    val still = calm()
    val lift by animateFloatAsState(if (open) 1f else 0f, if (still) snap() else tween(420, easing = EASE), label = "lock")
    Canvas(modifier.size(36.dp)) {
        val u = size.width / 24f
        val stroke = Stroke(2f * u, cap = StrokeCap.Round)
        // The bow turns about its left foot and rises a little.
        val path = androidx.compose.ui.graphics.Path().apply {
            moveTo(7f * u, 11f * u)
            lineTo(7f * u, (7f - lift) * u)
            arcTo(androidx.compose.ui.geometry.Rect(7f * u, (2f - lift) * u, 17f * u, (12f - lift) * u), 180f, 180f - 24f * lift, false)
            if (lift < 0.5f) lineTo(17f * u, 11f * u)
        }
        drawPath(path, body, style = stroke)
        drawRoundRect(body, androidx.compose.ui.geometry.Offset(3f * u, 11f * u), Size(18f * u, 11f * u), androidx.compose.ui.geometry.CornerRadius(2.4f * u), stroke)
    }
}

/** Everything that asks before it opens: the lock, what it is, and one box, in the middle. The lock
 *  shakes its head at a wrong password. */
@Composable
internal fun LockBox(title: String, detail: String? = null, open: Boolean = false, wrong: Int = 0, top: (@Composable ColumnScope.() -> Unit)? = null, icon: ImageVector? = null, titleTag: String = "lock-title", content: @Composable ColumnScope.() -> Unit) {
    val shake = remember { Animatable(0f) }
    val still = calm()
    LaunchedEffect(wrong) {
        if (wrong == 0 || still) return@LaunchedEffect
        for (x in listOf(-9f, 8f, -5f, 3f, 0f)) shake.animateTo(x, tween(60))
    }
    Column(Modifier.fillMaxSize().background(ink.sheet).safeDrawingPadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        top?.invoke(this)
        Spacer(Modifier.weight(1f))
        Column(Modifier.widthIn(max = 340.dp).fillMaxWidth().padding(vertical = 20.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
            Box(Modifier.graphicsLayer { translationX = shake.value.dp.toPx() }.size(72.dp).clip(RoundedCornerShape(22.dp)).background(ink.accent), contentAlignment = Alignment.Center) {
                if (icon != null) Icon(icon, null, Modifier.size(34.dp), tint = ink.onAccent) else OpeningLock(open)
            }
            Text(title, Modifier.padding(top = 6.dp).testTag(titleTag).semantics { heading() }, style = MaterialTheme.typography.headlineSmall, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            if (detail != null) Text(detail, color = ink.textMuted, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
            content()
        }
        Spacer(Modifier.weight(1.3f))
    }
}

/** A menu's button and the menu, from one list. */
internal class Choice(val label: String, val tag: String = "", val icon: ImageVector? = null, val danger: Boolean = false, val checked: Boolean = false, val run: () -> Unit)

@Composable
internal fun MoreMenu(name: String, choices: List<Choice>, tag: String = "more", icon: ImageVector = Marks.More) {
    var open by remember { mutableStateOf(false) }
    if (choices.isEmpty()) return
    Box {
        IconPress(icon, name, Modifier.testTag(tag), ink.text) { open = true }
        Choices(open, choices) { open = false }
    }
}

@Composable
internal fun Choices(open: Boolean, choices: List<Choice>, onClose: () -> Unit) {
    val c = ink
    androidx.compose.material3.DropdownMenu(open, onClose, Modifier.exposeTags(), shape = RoundedCornerShape(Tokens.rBox), containerColor = c.over) {
        choices.forEach { ch ->
            androidx.compose.material3.DropdownMenuItem(
                { Text(ch.label, color = if (ch.danger) c.dangerInk else c.text) }, { onClose(); ch.run() }, Modifier.testTag(ch.tag),
                leadingIcon = ch.icon?.let { i -> { Icon(i, null, Modifier.size(18.dp), tint = if (ch.danger) c.dangerInk else c.textMuted) } },
                trailingIcon = if (ch.checked) { { Icon(Marks.Check, "Chosen", Modifier.size(18.dp)) } } else null,
            )
        }
    }
}
