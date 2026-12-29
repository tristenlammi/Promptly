// What answers a touch: the bar at the bottom that says what was copied and when it will be gone,
// and the lines of an entry, which are copied by tapping them.
package org.promptly.sync.passwords.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.promptly.sync.look.Tokens
import org.promptly.sync.passwords.Clip
import org.promptly.sync.passwords.ClipState
import org.promptly.sync.passwords.Pw
import org.promptly.sync.passwords.SiteIconCache
import org.promptly.sync.passwords.core.Item
import org.promptly.sync.passwords.core.Line
import org.promptly.sync.passwords.core.Show
import org.promptly.sync.passwords.core.SiteIcons
import org.promptly.sync.passwords.core.Totp
import org.promptly.sync.passwords.core.TotpConfig
import org.promptly.sync.talk.calm

// ---- The bar at the bottom ----------------------------------------------------------------

private class Showing(val key: Any, val text: String, val icon: ImageVector?, val ring: Pair<Long, Long>?, val offer: Offer?, val stays: Long?)

/** Works without an open vault too: what was copied before it locked still has to be cleared. */
@Composable
internal fun Pill(modifier: Modifier = Modifier, desk: Desk? = null) {
    val ctx = LocalContext.current
    val held by Clip.state.collectAsState()
    val said = desk?.said
    val now = held
    val show = when {
        said != null -> Showing(said.at, said.text, if (said.bad) Marks.Alert else Marks.Check, null, said.offer, if (said.offer != null) 7000L else 5000L)
        now is ClipState.Held && now.until != null -> Showing(now.at, "${now.what} copied", null, now.at to now.until, desk?.next, null)
        now is ClipState.Held -> Showing(now.at, "${now.what} copied", Marks.Check, null, desk?.next, if (desk?.next != null) 7000L else 3000L)
        now is ClipState.Cleared -> Showing("cleared", "Clipboard cleared", Marks.Check, null, null, 3000L)
        now is ClipState.Stuck -> Showing("stuck", "What you copied is still on the clipboard", Marks.ClipX, null, Offer("Clear it now") { Clip.clear(ctx) }, null)
        else -> null
    }
    // Once it's been read only the ring stays: it mustn't lie over what they're doing for a minute.
    var small by remember { mutableStateOf(false) }
    LaunchedEffect(show?.key) {
        small = false
        if (show == null) return@LaunchedEffect
        delay(show.stays ?: 7000L)
        when {
            show.ring != null -> small = true
            show.stays == null -> Unit
            said != null -> desk.said = null
            else -> Clip.seen()
        }
    }
    val last = remember { mutableStateOf<Showing?>(null) }
    if (show != null) last.value = show
    val still = calm()
    val c = ink
    AnimatedVisibility(
        show != null, modifier,
        enter = if (still) EnterTransition.None else slideInVertically(tween(Tokens.MOTION_SLOW, easing = EASE)) { it } + fadeIn(),
        exit = if (still) ExitTransition.None else slideOutVertically(tween(Tokens.MOTION_BASE)) { it / 2 } + fadeOut(tween(Tokens.MOTION_BASE)),
    ) {
        val s = last.value ?: return@AnimatedVisibility
        CompositionLocalProvider(LocalContentColor provides c.onToast) {
            Row(
                Modifier.padding(horizontal = 12.dp, vertical = 10.dp).shadow(10.dp, RoundedCornerShape(26.dp)).clip(RoundedCornerShape(26.dp)).background(c.toast).testTag("pill")
                    .semantics { liveRegion = LiveRegionMode.Polite }.let { if (small) it.clickable(onClickLabel = "Clear it now") { Clip.clear(ctx) }.semantics { contentDescription = s.text } else it }
                    .heightIn(min = 48.dp).padding(start = if (small) 13.dp else 16.dp, end = if (small) 13.dp else if (s.offer != null) 6.dp else 18.dp),
                Arrangement.spacedBy(11.dp), Alignment.CenterVertically,
            ) {
                if (s.ring != null) RunningRing(s.ring.first, s.ring.second, "Cleared from the clipboard soon") else if (s.icon != null) Icon(s.icon, null, Modifier.size(19.dp))
                if (!small) {
                    Text(s.text, Modifier.weight(1f, fill = false).padding(vertical = 8.dp), fontWeight = FontWeight.Medium)
                    s.offer?.let { o ->
                        Box(
                            Modifier.clip(RoundedCornerShape(20.dp)).background(Color.White.copy(alpha = 0.13f)).clickable(role = Role.Button) { o.run() }.testTag("pill-go").heightIn(min = 40.dp).padding(horizontal = 14.dp),
                            contentAlignment = Alignment.Center,
                        ) { Text(o.label, fontWeight = FontWeight.SemiBold, maxLines = 1) }
                    }
                }
            }
        }
    }
}

// ---- Codes from the clock ---------------------------------------------------------------------

/** `left`: from 1 to 0. */
internal class Coded(val code: String, val left: Float, val seconds: Int)

/** Null when the setup key can't make a code. */
@Composable
internal fun codeOf(cfg: TotpConfig): Coded? {
    fun now(): Coded? {
        val at = System.currentTimeMillis() + (Pw.client()?.serverTimeOffsetMs ?: 0)
        return runCatching { Coded(Totp.code(cfg, at), Totp.secondsLeft(cfg, at).toFloat() / Totp.periodOf(cfg), Totp.secondsLeft(cfg, at)) }.getOrNull()
    }
    var c by remember(cfg.secret) { mutableStateOf(now()) }
    LaunchedEffect(cfg.secret) {
        while (true) {
            delay(1000 - (System.currentTimeMillis() % 1000))
            c = now()
        }
    }
    return c
}

internal fun spaced(code: String): String = if (code.length < 6) code else code.chunked((code.length + 1) / 2).joinToString("\u2009")

@Composable
internal fun CodeText(cfg: TotpConfig, tag: String = "totp-code", big: Boolean = false) {
    val c = codeOf(cfg)
    if (c == null) Small("Doesn't work", Modifier.testTag(tag))
    else Text(spaced(c.code), Modifier.testTag(tag), style = (if (big) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium).copy(fontFeatureSettings = "tnum"), maxLines = 1)
}

@Composable
internal fun CodeRing(cfg: TotpConfig) {
    codeOf(cfg)?.let { Ring(it.left, "${it.seconds} seconds left", color = ink.textMuted) }
}

// ---- A secret -------------------------------------------------------------------------------------

internal const val DOTS = "••••••••••"

/** Digits and signs in colours of their own, so an l and a 1 can be told apart. */
@Composable
internal fun coloured(text: String): AnnotatedString {
    val c = ink
    return remember(text, c) {
        buildAnnotatedString {
            for (ch in text) when {
                ch.isDigit() -> withStyle(SpanStyle(c.accentText)) { append(ch) }
                ch.isLetter() || ch.isWhitespace() -> append(ch)
                else -> withStyle(SpanStyle(c.successInk)) { append(ch) }
            }
        }
    }
}

/** Hold to look, or press to keep it showing. */
@Composable
internal fun Eyelet(shown: Boolean, name: String, tag: String, modifier: Modifier = Modifier, tint: Color = ink.textMuted, onShown: (Boolean) -> Unit) {
    val now by rememberUpdatedState(shown)
    val set by rememberUpdatedState(onShown)
    Box(
        modifier.size(48.dp).clip(RoundedCornerShape(12.dp)).testTag(tag)
            .semantics {
                role = Role.Button
                contentDescription = if (shown) "Hide $name" else "Show $name"
                onClick { set(!now); true }
            }
            .pointerInput(Unit) {
                awaitEachGesture {
                    awaitFirstDown().consume()
                    val was = now
                    val at = System.currentTimeMillis()
                    set(true)
                    val up = waitForUpOrCancellation()
                    if (up == null || System.currentTimeMillis() - at > 400) set(false) else set(!was)
                }
            },
        contentAlignment = Alignment.Center,
    ) { Icon(if (shown) Marks.EyeOff else Marks.Eye, null, Modifier.size(20.dp), tint = tint) }
}

// ---- A line of an entry -------------------------------------------------------------------------------

private val AS_ON_A_CARD = setOf("cardNumber")

internal fun written(line: Line): String = when {
    line.id in AS_ON_A_CARD -> Show.inFours(line.value)
    line.id == "expires" && Regex("\\d{4}-\\d\\d-\\d\\d").matches(line.value) -> Show.fullDate(line.value)
    else -> line.value
}

/** Tap it and it's copied. The eye shows it. */
@Composable
internal fun CopyLine(item: Item, line: Line, first: Boolean) {
    val desk = desk
    var shown by remember(item.id, line.id) { mutableStateOf(false) }
    var hit by remember { mutableIntStateOf(0) }
    LaunchedEffect(hit) {
        if (hit > 0) {
            delay(1000)
            hit = 0
        }
    }
    SensitiveWhile(shown)
    if (!first) HorizontalDivider()
    val tag = "detail-" + when (line.id) {
        "code" -> "totp"
        else -> line.id
    }
    Row(
        Modifier.fillMaxWidth().let { m -> if (line.still) m else m.clickable(onClickLabel = "Copy ${line.label.lowercase()}") { hit++; desk.copy(item, line.id) } }.testTag("$tag-copy").heightIn(min = 60.dp).padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Small(line.label)
            when {
                line.code -> item.body.totp?.let { CodeText(it, "totp-code", big = true) }
                line.secret && !shown -> Text(DOTS, Modifier.testTag(tag), letterSpacing = 1.5.sp)
                line.secret -> Text(if (line.long) AnnotatedString(written(line)) else coloured(written(line)), Modifier.testTag(tag), fontSize = 16.sp)
                else -> Text(written(line), Modifier.testTag(tag), fontSize = 16.sp, maxLines = if (line.id == "sshPublic") 3 else Int.MAX_VALUE, overflow = TextOverflow.Ellipsis)
            }
        }
        if (line.code) Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) { item.body.totp?.let { CodeRing(it) } }
        else if (line.secret) Eyelet(shown, line.label.lowercase(), "$tag-show") { shown = it }
        if (!line.still) Box(Modifier.size(width = 40.dp, height = 48.dp), contentAlignment = Alignment.Center) {
            Icon(if (hit > 0) Marks.Check else Marks.Copy, null, Modifier.size(18.dp), tint = if (hit > 0) ink.successInk else ink.textMuted)
        }
    }
}

/** An entry's coloured letter, or the site's own picture where that's been turned on. */
@Composable
internal fun EntryTile(item: Item, size: Dp = 40.dp) {
    val desk = desk
    val domain = remember(item, desk.iconVaults) { if (SiteIcons.show(item, desk.iconVaults)) SiteIcons.domainOf(item.body.urls.firstOrNull()?.url) else null }
    var image by remember(domain) { mutableStateOf(domain?.let { SiteIconCache.peek(it) }?.asImageBitmap()) }
    if (domain != null && image == null && !SiteIconCache.has(domain)) LaunchedEffect(domain) {
        image = withContext(Dispatchers.IO) { SiteIconCache.load(desk.client, domain) }?.asImageBitmap()
    }
    Letter(item.body.title, item.body.kind, size, image = image)
}
