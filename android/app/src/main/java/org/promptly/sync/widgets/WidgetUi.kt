package org.promptly.sync.widgets

import android.content.Context
import android.os.Build
import android.text.format.DateFormat
import android.util.TypedValue
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ColumnScope
import androidx.glance.layout.ContentScale
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextDecoration
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider as GlanceColor
import org.promptly.sync.R
import java.time.ZoneId

/**
 * Promptly's look on the home screen, one family: warm stone neutrals, light
 * and dark (the launcher picks with the phone's theme), the same on every
 * Android version, so a widget looks like Promptly and not like the wallpaper.
 * Words are ink or grey. Terracotta is for fills (a button, a badge) and small
 * marks (a dot, an icon), never for words or outlines.
 */
object WColors {
    val background: GlanceColor = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFF1C1917))
    val surface: GlanceColor = ColorProvider(day = Color(0xFFF5F2EE), night = Color(0xFF2B2724))
    val text: GlanceColor = ColorProvider(day = Color(0xFF1C1917), night = Color(0xFFF5F5F4))
    val muted: GlanceColor = ColorProvider(day = Color(0xFF6B635C), night = Color(0xFFA8A29E))
    /** Small marks: an icon, a dot, what's happening now. */
    val mark: GlanceColor = ColorProvider(day = Color(0xFFD97757), night = Color(0xFFD97757))
    /** Filled buttons and tiles: the brand terracotta, light and dark alike (owner's choice, v0.38.1). */
    val fill: GlanceColor = ColorProvider(day = Color(0xFFD97757), night = Color(0xFFD97757))
    val onFill: GlanceColor = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFFFFFFFF))
    val late: GlanceColor = ColorProvider(day = Color(0xFFC0362C), night = Color(0xFFF28B82))
    val line: GlanceColor = ColorProvider(day = Color(0xFFE7E1DA), night = Color(0xFF3A3431))
    /** Words on a colour of their own (an event's, a person's, the sky). */
    val onColor: GlanceColor = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFFFFFFFF))
    val onColorSoft: GlanceColor = ColorProvider(day = Color(0xEBFFFFFF), night = Color(0xEBFFFFFF))

    fun fixed(hex: String?, fallback: Long = 0xFF4F7FE0): GlanceColor = fixed(parse(hex) ?: Color(fallback))
    fun fixed(c: Color): GlanceColor = ColorProvider(day = c, night = c)

    fun parse(hex: String?): Color? = runCatching {
        val h = hex?.trim()?.removePrefix("#") ?: return null
        when (h.length) {
            6 -> Color(("FF$h").toLong(16))
            8 -> Color(h.toLong(16))
            3 -> Color(("FF" + h.map { "$it$it" }.joinToString("")).toLong(16))
            else -> null
        }
    }.getOrNull()
}

object WText {
    fun style(size: TextUnit = 14.sp, color: GlanceColor = WColors.text, bold: Boolean = false, struck: Boolean = false) = TextStyle(
        color = color,
        fontSize = size,
        fontWeight = if (bold) FontWeight.Medium else FontWeight.Normal,
        textDecoration = if (struck) TextDecoration.LineThrough else TextDecoration.None,
    )
}

/** The phone's clock for drawing (12/24-hour from its settings). */
fun clockOf(ctx: Context): Clock = Clock(ZoneId.systemDefault(), DateFormat.is24HourFormat(ctx))

/** A text size of exactly [dp], whatever the phone's text size: for a number drawn
 *  as big as its room allows. Words keep following the phone's setting. */
fun exactly(ctx: Context, dp: Float): TextUnit {
    val m = ctx.resources.displayMetrics
    val px = dp * m.density
    @Suppress("DEPRECATION")
    return (if (Build.VERSION.SDK_INT >= 34) TypedValue.convertPixelsToDimension(TypedValue.COMPLEX_UNIT_SP, px, m) else px / m.scaledDensity).sp
}

/** A filled rounded shape. Android 12 and later round anything; before that it's a picture. */
fun GlanceModifier.shape(color: GlanceColor, radius: Dp): GlanceModifier =
    if (Build.VERSION.SDK_INT >= 31) background(color).cornerRadius(radius)
    else background(
        ImageProvider(when { radius >= 24.dp -> R.drawable.wg_round_100; radius >= 18.dp -> R.drawable.wg_round_22; radius >= 12.dp -> R.drawable.wg_round_14; else -> R.drawable.wg_round_10 }),
        ContentScale.FillBounds, ColorFilter.tint(color),
    )

/** The widget's own outline: as round as the phone makes its widgets. */
fun GlanceModifier.outline(): GlanceModifier =
    if (Build.VERSION.SDK_INT >= 31) appWidgetBackground().cornerRadius(android.R.dimen.system_app_widget_background_radius) else this

/** A widget's frame: rounded, its background (solid or see-through, or [fill]), edge padding. */
@Composable
fun Frame(fill: GlanceColor? = null, action: Action? = null, content: @Composable ColumnScope.() -> Unit) {
    val size = LocalSize.current
    val tap = if (action != null) GlanceModifier.clickable(action) else GlanceModifier
    Column(
        GlanceModifier.fillMaxSize().then(if (fill != null) GlanceModifier.shape(fill, 22.dp) else GlanceModifier.widgetBackground(glassChosen())).outline()
            .then(tap).padding(horizontal = Fit.side(size).dp, vertical = Fit.top(size).dp),
    ) { content() }
}

/** Each widget's own "Background" setting: "solid" (default) or "glass". */
val BACKGROUND = androidx.datastore.preferences.core.stringPreferencesKey("wg_background")

/** Whether this widget chose glass. Every widget keeps its settings as
 *  Preferences; the cast is only a guard. */
@Composable
fun glassChosen(): Boolean =
    (androidx.glance.currentState<Any?>() as? androidx.datastore.preferences.core.Preferences)?.get(BACKGROUND) == "glass"

/** Solid Promptly background, or see-through: an even tint (light in day,
 *  dark at night) the wallpaper shows through, with no rim or shine. */
fun GlanceModifier.widgetBackground(glass: Boolean): GlanceModifier =
    if (glass) background(ImageProvider(R.drawable.wg_glass)) else shape(WColors.background, 22.dp)

/** The round "+" in a widget's top corner. */
@Composable
fun AddButton(label: String, action: Action) = HeadButton(R.drawable.wg_add, label, action)

@Composable
fun Dot(color: GlanceColor, size: Dp = 8.dp) {
    Box(GlanceModifier.size(size).shape(color, 100.dp)) {}
}

@Composable
fun Icon(res: Int, size: Dp, tint: GlanceColor? = WColors.mark, label: String? = null, modifier: GlanceModifier = GlanceModifier) {
    Image(ImageProvider(res), contentDescription = label, modifier = modifier.size(size), colorFilter = tint?.let { ColorFilter.tint(it) })
}

@Composable
fun Muted(text: String, modifier: GlanceModifier = GlanceModifier, size: TextUnit = 12.sp, max: Int = 2) {
    Text(text, modifier = modifier, style = WText.style(size, WColors.muted), maxLines = max)
}

/**
 * The one way a widget says something instead of showing something: nothing yet,
 * nothing at all, not linked. An icon, a few words, a line of help where there's
 * room for it, and a tap that does something about it.
 */
@Composable
fun Note(icon: Int, title: String, hint: String? = null, action: Action? = null, modifier: GlanceModifier = GlanceModifier.fillMaxSize(), color: GlanceColor = WColors.text, soft: GlanceColor = WColors.muted, mark: GlanceColor? = WColors.mark, above: Float = 0f) {
    val ctx = LocalContext.current
    val size = LocalSize.current
    val scale = ctx.resources.configuration.fontScale
    val w = size.width.value - 2 * Fit.side(size)
    // [above]: what's drawn over it already, a heading or a row of buttons.
    val h = size.height.value - 2 * Fit.top(size) - above
    val tap = if (action != null) GlanceModifier.clickable(action) else GlanceModifier
    // Too small for words: the icon says which widget it is, and TalkBack the rest.
    val words = h >= 24f + Fit.line(13f, scale) + 6f && w >= 64f
    val lines = Fit.lines(title, 13f, w, 2, scale)
    val room = h - 24f - 6f - lines * Fit.line(13f, scale) - 2f
    val help = hint != null && room >= Fit.lines(hint, 12f, w, 4, scale) * Fit.line(12f, scale)
    Column(
        modifier.then(tap).semantics { contentDescription = title + (hint?.let { ". $it" } ?: "") },
        verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // Under a heading that says what this is, with little room: just the words.
        if (above > 0f && !words) return@Column Muted(title, max = 1)
        Icon(icon, 24.dp, mark)
        if (words) {
            Spacer(GlanceModifier.height(6.dp))
            Text(title, style = WText.style(13.sp, color, bold = true).copy(textAlign = TextAlign.Center), maxLines = 2)
            if (help) {
                Spacer(GlanceModifier.height(2.dp))
                Text(hint!!, style = WText.style(12.sp, soft).copy(textAlign = TextAlign.Center), maxLines = 4)
            }
        }
    }
}

/** Not linked / removed / turned off: one plain message, and a tap to fix it. */
@Composable
fun LinkMessage(ctx: Context, link: Link) {
    val (title, hint) = when (link) {
        Link.NOT_LINKED -> "Link this phone to Promptly" to "Tap to link it, the same as photo backup."
        Link.REMOVED -> "This phone was removed" to "Tap to link it again."
        Link.OFF -> "Widgets are off for this phone" to "Turn them on in Promptly, under Settings, Phones and apps, then tap here."
        Link.LINKED -> "" to ""
    }
    // Off: a tap checks again (after turning them back on); otherwise it opens linking.
    val tap = if (link == Link.OFF) actionRunCallback<RefreshNow>() else actionStartActivity(Open.link(ctx))
    Frame { Note(R.drawable.wg_link, title, hint, tap) }
}

/** A quiet line at the bottom: a notice (tap to clear) or "Updated 10:42" (tap to refresh). */
@Composable
fun Footer(notice: Notice?, stale: String?) {
    if (notice != null) {
        Row(
            GlanceModifier.fillMaxWidth().padding(top = 4.dp).clickable(actionRunCallback<DismissNotice>(actionParametersOf(DismissNotice.ID to notice.id))),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(notice.text, style = WText.style(11.sp, WColors.late), maxLines = 2)
        }
    } else if (stale != null) {
        Row(
            GlanceModifier.fillMaxWidth().padding(top = 4.dp).clickable(actionRunCallback<RefreshNow>()),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Muted("$stale · tap to refresh", size = 11.sp, max = 1)
        }
    }
}

@Composable
fun Divider() {
    Spacer(GlanceModifier.fillMaxWidth().height(1.dp).background(WColors.line))
}

@Composable
fun Gap(w: Dp) = Spacer(GlanceModifier.width(w))

class DismissNotice : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        parameters[ID]?.let { WidgetStore.dismiss(context, it) }
        Widgets.redraw(context)
    }

    companion object {
        val ID = ActionParameters.Key<String>("notice")
    }
}

class RefreshNow : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        WidgetSync.now(context)
    }
}

/** The round button at the end of a widget's title: smaller in a widget one place wide. */
@Composable
fun HeadButton(icon: Int, label: String, action: Action) {
    val d = if (androidx.glance.LocalSize.current.let { it.width.value < 116f && it.height.value > it.width.value }) 28 else 34
    RoundIcon(icon, label, action, size = d.dp, iconSize = (d * 0.56f).dp)
}
