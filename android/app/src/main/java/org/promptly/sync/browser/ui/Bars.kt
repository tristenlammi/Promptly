package org.promptly.sync.browser.ui

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Icon
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Page
import org.promptly.sync.browser.Shield
import org.promptly.sync.browser.SiteIcons
import org.promptly.sync.browser.core.Address
import kotlin.math.abs

@Composable
fun SiteIcon(url: String?, size: Dp = 20.dp, modifier: Modifier = Modifier) {
    SiteIcons.version
    val b = SiteIcons.of(url)
    if (b != null) Image(b.asImageBitmap(), null, modifier.size(size).clip(RoundedCornerShape(size / 5)))
    else if (url == null) Icon(Icons.Globe, null, modifier.size(size), tint = look.muted)
    else Tile(Address.name(url), size, modifier)
}

/** What the bar's gestures do. */
interface BarHands {
    fun type()
    fun grid()
    fun menu()
    fun shield()
    fun new()
    fun slide(by: Float)
    fun slid(velocity: Float)
    fun held()
}

/** Promptly's movement: `--ease-out` for what comes and goes, `--ease-spring` for what is pressed. */
val EaseOut = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)
private val EaseSpring = CubicBezierEasing(0.3f, 1.35f, 0.5f, 1f)
const val SLOW = 320

/** The bar itself, and the room the floating one keeps free under a page. */
val BAR = 62.dp
val DOCK_ROOM = 82.dp

/**
 * The bar of Promptly's phone apps, with the measures of the web's (`frame.css`, "A phone"): at the bottom
 * it floats, round and with a shadow; at the top it is a strip, as wide as the screen.
 */
@Composable
fun Dock(atTop: Boolean, modifier: Modifier = Modifier, gap: Dp = 6.dp, content: @Composable RowScope.() -> Unit) {
    val l = look
    val round = RoundedCornerShape(28.dp)
    val shade = Color(0xFF1C140E)
    Row(
        (if (atTop) modifier.fillMaxWidth().background(l.surface)
        else modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = DOCK_ROOM - BAR - 12.dp, bottom = 12.dp)
            .shadow(12.dp, round, ambientColor = shade, spotColor = shade).background(l.surface, round).border(1.dp, l.line, round)).height(BAR).padding(7.dp),
        Arrangement.spacedBy(gap), Alignment.CenterVertically, content,
    )
}

/** A grey button of the bar. */
@Composable
fun Face(icon: ImageVector, name: String, modifier: Modifier = Modifier, enabled: Boolean = true, tint: Color = look.muted, onClick: () -> Unit) =
    Faced(name, modifier, enabled, onClick) { Icon(icon, null, Modifier.size(21.dp), tint = if (enabled) tint else tint.copy(alpha = 0.4f)) }

@Composable
private fun Faced(name: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit, content: @Composable () -> Unit) {
    val touch = remember { MutableInteractionSource() }
    val down by touch.collectIsPressedAsState()
    val size by animateFloatAsState(if (down) 0.92f else 1f, tween(200, easing = EaseSpring), label = "press")
    Box(
        modifier.size(48.dp).graphicsLayer { scaleX = size; scaleY = size }.clip(RoundedCornerShape(15.dp)).background(look.well)
            .clickable(touch, ripple(), enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = name },
        contentAlignment = Alignment.Center,
    ) { content() }
}

/** The place in the bar to write in, or that opens one. */
@Composable
fun Modifier.boxed() = height(48.dp).clip(RoundedCornerShape(21.dp)).background(look.well)

/** The bar with the address. [wide]: back and forward fit in it too. */
@Composable
fun AddressBar(page: Page?, atTop: Boolean, wide: Boolean, hands: BarHands, modifier: Modifier = Modifier) {
    val tab = Browser.book.tab
    val left = Browser.settings.buttonsLeft
    val count = Browser.book.side(tab?.private == true).size
    Dock(atTop, modifier) {
        if (wide) {
            Face(Icons.ArrowLeft, "Back", enabled = page?.canBack == true) { page?.back() }
            Face(Icons.ArrowRight, "Forward", enabled = page?.canForward == true) { page?.forward() }
        } else if (left) {
            Face(Icons.Grid, "Menu", onClick = hands::menu)
            Count(count, hands::grid)
        } else Face(Icons.Plus, "New tab", onClick = hands::new)
        Pill(page, tab?.url, Modifier.weight(1f), hands)
        if (wide || left) Face(Icons.Plus, "New tab", onClick = hands::new)
        if (wide || !left) {
            Count(count, hands::grid)
            Face(Icons.Grid, "Menu", onClick = hands::menu)
        }
    }
}

@Composable
private fun Pill(page: Page?, url: String?, modifier: Modifier, hands: BarHands) {
    val l = look
    // A page that isn't on the web is never called what it calls itself: it could say anything.
    val shown = Address.searched(url) ?: Address.name(url).ifEmpty { if (url?.startsWith("moz-extension:") == true) "Ad blocker" else url.orEmpty().take(60) }
    val at by animateFloatAsState(if (page?.loading == true) page.progress / 100f else 0f, label = "progress")
    Row(
        modifier.boxed().drawWithContent {
            drawContent()
            // How far the page is, along the bottom of the box.
            if (page?.loading == true) drawRect(l.accent, Offset(0f, size.height - 2.dp.toPx()), Size(size.width * at, 2.dp.toPx()))
        }.swipes(hands)
            .combinedClickable(onClickLabel = "Search or type an address", onLongClickLabel = "Copy the address", onLongClick = hands::held, onClick = hands::type)
            .semantics { contentDescription = if (url == null) "Search or type an address" else "Address: $shown" },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (url == null) {
            Spacer(Modifier.width(15.dp))
            Icon(Icons.Search, null, Modifier.size(17.dp), tint = l.muted)
            Spacer(Modifier.width(9.dp))
            // Short: the bar has little room, and the box says the rest once it is open.
            Words("Search or go to", Type.body, Modifier.weight(1f), l.muted, 1)
        } else {
            ShieldButton(page, url, hands::shield)
            Row(Modifier.weight(1f), Arrangement.Center, Alignment.CenterVertically) {
                val bad = !Address.secure(url) && !Address.isHome(Address.host(url)) && page?.web == true
                if (Address.searched(url) != null) Icon(Icons.Search, null, Modifier.size(14.dp).padding(end = 2.dp), tint = l.muted)
                else if (bad) Icon(Icons.Warning, "Not a private connection", Modifier.size(14.dp), tint = l.warn)
                if (bad || Address.searched(url) != null) Spacer(Modifier.width(5.dp))
                // Smaller before it is cut, and an address loses its beginning: its end says whose it is.
                BasicText(
                    shown, style = Type.strong.copy(color = l.text), maxLines = 1, softWrap = false, autoSize = TextAutoSize.StepBased(12.sp, 15.sp, 0.5.sp),
                    overflow = if (Address.searched(url) != null) TextOverflow.Ellipsis else TextOverflow.StartEllipsis,
                )
            }
            if (page?.loading == true) Small(Icons.Close, "Stop") { page.stop() } else Small(Icons.Reload, "Reload") { page?.reload() }
        }
    }
}

/** A button inside the box: as high as the box, and narrow, so that the address keeps its room. */
@Composable
private fun Small(icon: ImageVector, name: String, onClick: () -> Unit) = Box(
    Modifier.width(36.dp).fillMaxHeight().clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = name }.padding(end = 4.dp),
    contentAlignment = Alignment.Center,
) { Icon(icon, null, Modifier.size(17.dp), tint = look.muted) }

/** The shield, with how much was blocked on this page. */
@Composable
private fun ShieldButton(page: Page?, url: String, onClick: () -> Unit) {
    val l = look
    val on = Shield.guards(url)
    val n = page?.stopped ?: 0
    Box(
        Modifier.width(40.dp).fillMaxHeight().clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "Shield"; stateDescription = if (!on) "Off on this site" else if (n == 1) "1 blocked" else "$n blocked" },
    ) {
        Icon(if (on) Icons.Shield else Icons.ShieldOff, null, Modifier.align(Alignment.Center).size(18.dp), tint = if (on) l.accentText else l.muted)
        if (on && n > 0) Words(
            if (n > 99) "99+" else "$n", Type.tiny.copy(fontWeight = FontWeight.SemiBold, fontSize = 10.sp, lineHeight = 10.sp),
            Modifier.align(Alignment.TopStart).padding(start = 27.dp, top = 9.dp).clearAndSetSemantics {}, l.accentText, 1,
        )
    }
}

@Composable
private fun Count(n: Int, onClick: () -> Unit) = Faced(if (n == 1) "Tabs: 1 open" else "Tabs: $n open", onClick = onClick) {
    val l = look
    Box(Modifier.size(21.dp).border(2.dp, l.muted, RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
        androidx.compose.material3.Text(if (n > 99) ":)" else "$n", style = Type.tiny.copy(fontWeight = FontWeight.Bold, fontSize = 10.sp, lineHeight = 10.sp), color = l.muted)
    }
}

/** Sideways over the address: the next tab. Up: all of them. Taps and holds go on as they were. */
private fun Modifier.swipes(hands: BarHands): Modifier = pointerInput(hands) {
    awaitEachGesture {
        val first = awaitFirstDown(false, PointerEventPass.Initial)
        val speed = VelocityTracker().apply { addPosition(first.uptimeMillis, first.position) }
        var x = 0f
        var y = 0f
        var side = false
        while (true) {
            val e = awaitPointerEvent(PointerEventPass.Initial)
            val c = e.changes.firstOrNull { it.id == first.id } ?: break
            speed.addPosition(c.uptimeMillis, c.position)
            if (!c.pressed) {
                if (side) {
                    c.consume()
                    hands.slid(speed.calculateVelocity().x)
                }
                break
            }
            val d = c.positionChange()
            x += d.x
            y += d.y
            if (!side && abs(x) > viewConfiguration.touchSlop && abs(x) > abs(y) * 1.4f) {
                side = true
                x = 0f
            }
            if (side) {
                c.consume()
                hands.slide(x)
            } else if (y < -viewConfiguration.touchSlop * 2.2f && -y > abs(x)) {
                c.consume()
                hands.grid()
                // Whatever the finger does after this belongs to the same swipe.
                while (awaitPointerEvent(PointerEventPass.Initial).changes.any { it.pressed && it.id == first.id }) Unit
                break
            }
        }
    }
}
