package org.promptly.sync.browser.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.promptly.sync.browser.Browser
import org.promptly.sync.browser.Page
import org.promptly.sync.browser.Shield
import org.promptly.sync.browser.Sides
import org.promptly.sync.browser.SiteIcons
import org.promptly.sync.browser.core.Address
import kotlin.math.abs

/** The three marks, drawn as on the web (frontend/src/projects/SidesSwitch.tsx). */
private object Marks {
    private val Clay = Color(0xFFD97757)

    private fun mark(vararg parts: Pair<String, Color>, line: String? = null, ink: Color = Clay, width: Float = 46f) = lazy(LazyThreadSafetyMode.NONE) {
        ImageVector.Builder(defaultWidth = 14.dp, defaultHeight = 14.dp, viewportWidth = 512f, viewportHeight = 512f).apply {
            for ((d, c) in parts) addPath(PathParser().parsePathString(d).toNodes(), fill = SolidColor(c), pathFillType = PathFillType.EvenOdd)
            if (line != null) addPath(PathParser().parsePathString(line).toNodes(), stroke = SolidColor(ink), strokeLineWidth = width, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        }.build()
    }

    private const val BOX = "M119 0h274a119 119 0 0 1 119 119v274a119 119 0 0 1 -119 119h-274a119 119 0 0 1 -119 -119v-274a119 119 0 0 1 119 -119z"
    val Promptly by mark(
        BOX to Clay, "M178 112h24a20 20 0 0 1 20 20v248a20 20 0 0 1 -20 20h-24a20 20 0 0 1 -20 -20v-248a20 20 0 0 1 20 -20z" to Color.White,
        "M222 124h50a90 90 0 0 1 0 180h-50v-36h50a54 54 0 0 0 0-108h-50z" to Color.White,
    )
    val Projects by mark(BOX to Clay, "M164 92h104a122 122 0 0 1 0 244h-32v42a46 46 0 0 1-92 0V112a20 20 0 0 1 20-20z" to Color.White, line = "M236 164l50 50-50 50")
    val Browser by mark(
        BOX to Clay, ink = Color.White, width = 34f,
        line = "M113 256a143 143 0 1 0 286 0a143 143 0 1 0 -286 0 M196 256a60 143 0 1 0 120 0a60 143 0 1 0 -120 0 M113 256h286",
    )
}

/** Promptly | Projects | Browser: the same control, in the same place and size, as the page's. */
@Composable
fun SidesSwitch(modifier: Modifier = Modifier, onGo: (Sides.Side) -> Unit) {
    val l = look
    val projects = Browser.settings.projects
    Row(
        // Drawn 36dp high, and takes a finger over all the 48 it stands in.
        modifier.fillMaxHeight().drawBehind {
            val h = 36.dp.toPx()
            val at = Offset(0f, (size.height - h) / 2)
            val round = CornerRadius(8.dp.toPx())
            drawRoundRect(l.track, at, Size(size.width, h), round)
            drawRoundRect(l.line, at, Size(size.width, h), round, Stroke(1.dp.toPx()))
        }.padding(horizontal = 3.dp),
        Arrangement.spacedBy(2.dp), Alignment.CenterVertically,
    ) {
        Side("Promptly", Marks.Promptly, false, Modifier.weight(1f)) { onGo(Sides.Side.PROMPTLY) }
        if (projects) Side("Projects", Marks.Projects, false, Modifier.weight(1f)) { onGo(Sides.Side.PROJECTS) }
        Side("Browser", Marks.Browser, true, Modifier.weight(1f)) {}
    }
}

@Composable
private fun Side(name: String, mark: ImageVector, on: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val l = look
    // No ripple: it would still be fading when you come back.
    Box(modifier.fillMaxHeight().clickable(null, null, role = Role.Tab, onClick = onClick).semantics { selected = on }, Alignment.Center) {
        Row(
            Modifier.fillMaxWidth().height(30.dp).let { if (on) it.shadow(1.dp, RoundedCornerShape(6.dp)).background(l.lifted, RoundedCornerShape(6.dp)) else it },
            Arrangement.Center, Alignment.CenterVertically,
        ) {
            Image(mark, null, Modifier.size(14.dp))
            Spacer(Modifier.width(6.dp))
            Words(name, Type.tiny, color = if (on) l.text else l.muted, lines = 1)
        }
    }
}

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

/** The bar with the address, 56dp high. [wide]: back, forward and the switch fit in it too. */
@Composable
fun AddressBar(page: Page?, wide: Boolean, hands: BarHands, modifier: Modifier = Modifier, onSide: (Sides.Side) -> Unit = {}) {
    val l = look
    val tab = Browser.book.tab
    Box(modifier.fillMaxWidth().height(56.dp)) {
        Row(Modifier.fillMaxWidth().fillMaxHeight().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            val left = Browser.settings.buttonsLeft
            if (wide) {
                SidesSwitch(Modifier.width(if (Browser.settings.projects) 300.dp else 204.dp), onSide)
                Spacer(Modifier.width(4.dp))
                Press(Icons.ArrowLeft, "Back", enabled = page?.canBack == true) { page?.back() }
                Press(Icons.ArrowRight, "Forward", enabled = page?.canForward == true) { page?.forward() }
            } else if (left) {
                Press(Icons.More, "Menu", onClick = hands::menu)
                Count(Browser.book.side(tab?.private == true).size, hands::grid)
            } else Press(Icons.Plus, "New tab", onClick = hands::new)
            Pill(page, tab?.url, Modifier.weight(1f), hands)
            if (wide || left) Press(Icons.Plus, "New tab", onClick = hands::new)
            if (wide || !left) {
                Count(Browser.book.side(tab?.private == true).size, hands::grid)
                Press(Icons.More, "Menu", onClick = hands::menu)
            }
        }
        val at by animateFloatAsState(if (page?.loading == true) page.progress / 100f else 0f, label = "progress")
        if (page?.loading == true) Box(
            Modifier.fillMaxWidth().height(2.dp).align(if (Browser.settings.barAtTop || wide) Alignment.BottomStart else Alignment.TopStart)
                .drawBehind { drawRect(l.accent, Offset.Zero, Size(size.width * at, size.height)) },
        )
    }
}

@Composable
private fun Pill(page: Page?, url: String?, modifier: Modifier, hands: BarHands) {
    val l = look
    // A page that isn't on the web is never called what it calls itself: it could say anything.
    val shown = Address.searched(url) ?: Address.name(url).ifEmpty { if (url?.startsWith("moz-extension:") == true) "Ad blocker" else url.orEmpty().take(60) }
    Row(
        modifier.height(44.dp).clip(RoundedCornerShape(22.dp)).background(l.raised).swipes(hands)
            .combinedClickable(onClickLabel = "Search or type an address", onLongClickLabel = "Copy the address", onLongClick = hands::held, onClick = hands::type)
            .semantics { contentDescription = if (url == null) "Search or type an address" else "Address: $shown" },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (url == null) {
            Spacer(Modifier.width(16.dp))
            Icon(Icons.Search, null, Modifier.size(18.dp), tint = l.muted)
            Spacer(Modifier.width(10.dp))
            Words("Search or type an address", Type.body, Modifier.weight(1f), l.muted, 1)
        } else {
            ShieldButton(page, url, hands::shield)
            Row(Modifier.weight(1f), Arrangement.Center, Alignment.CenterVertically) {
                val bad = !Address.secure(url) && !Address.isHome(Address.host(url)) && page?.web == true
                if (Address.searched(url) != null) Icon(Icons.Search, null, Modifier.size(14.dp).padding(end = 2.dp), tint = l.muted)
                else if (bad) Icon(Icons.Warning, "Not a private connection", Modifier.size(14.dp), tint = l.warn)
                if (bad || Address.searched(url) != null) Spacer(Modifier.width(5.dp))
                Words(shown, Type.strong, lines = 1)
            }
            if (page?.loading == true) Press(Icons.Close, "Stop", tint = l.muted, size = 18.dp) { page.stop() }
            else Press(Icons.Reload, "Reload", tint = l.muted, size = 17.dp) { page?.reload() }
        }
    }
}

/** The shield, with how much was blocked on this page. */
@Composable
private fun ShieldButton(page: Page?, url: String, onClick: () -> Unit) {
    val l = look
    val on = Shield.guards(url)
    val n = page?.stopped ?: 0
    Row(
        Modifier.height(44.dp).widthIn(min = 48.dp).clip(RoundedCornerShape(22.dp)).clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "Shield"; stateDescription = if (!on) "Off on this site" else if (n == 1) "1 blocked" else "$n blocked" }.padding(start = 14.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(if (on) Icons.Shield else Icons.ShieldOff, null, Modifier.size(18.dp), tint = if (on) l.accentText else l.muted)
        if (on && n > 0) {
            Spacer(Modifier.width(4.dp))
            Words(if (n > 999) "${n / 1000}k" else "$n", Type.tiny, color = l.accentText, lines = 1)
        }
    }
}

@Composable
private fun Count(n: Int, onClick: () -> Unit) {
    val l = look
    Box(
        Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = if (n == 1) "Tabs: 1 open" else "Tabs: $n open" },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(22.dp).border(2.dp, l.text, RoundedCornerShape(6.dp)), contentAlignment = Alignment.Center) {
            androidx.compose.material3.Text(if (n > 99) ":)" else "$n", style = Type.tiny.copy(fontWeight = FontWeight.Bold, fontSize = 10.sp, lineHeight = 10.sp), color = l.text)
        }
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
