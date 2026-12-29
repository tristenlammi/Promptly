// Written by design/generate.mjs from design/tokens.json. Change it there, not here.
package org.promptly.sync.look

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Every colour of Promptly's look, once for light and once for dark. */
@Immutable
class Colours(
    /** Behind everything: the board, the window's edge. */
    val ground: Color,
    /** A page. */
    val sheet: Color,
    /** A card, a tile or a list on it. */
    val card: Color,
    /** What floats: menus, dialogs. */
    val over: Color,
    /** Sunk into a card: code, table heads. */
    val inset: Color,
    /** The same, stronger: tracks, waiting shapes. */
    val insetStrong: Color,
    /** Words. */
    val text: Color,
    /** Second lines and icons. */
    val textMuted: Color,
    /** Hints, counts, times. */
    val textSubtle: Color,
    /** What can't be used now. */
    val textDisabled: Color,
    /** The one accent, for fills and small marks. Never for a line around something. */
    val accent: Color,
    /** The accent under the pointer. */
    val accentHover: Color,
    /** Words in the accent's colour. */
    val accentText: Color,
    /** A tint of it. */
    val accentSoft: Color,
    /** Words on the accent. */
    val onAccent: Color,
    /** Under the pointer. */
    val hover: Color,
    /** Chosen or pressed: always grey. */
    val active: Color,
    /** Plain buttons, fields and tracks. */
    val well: Color,
    /** The part of a switch that lies on its track. */
    val thumb: Color,
    /** The thin edge of a card. */
    val border: Color,
    /** An edge that has to be seen. */
    val borderStrong: Color,
    /** Between two rows. */
    val line: Color,
    /** What is chosen or written in: grey. */
    val highlight: Color,
    /** The same as a tint. */
    val highlightSoft: Color,
    /** Where the keyboard is: grey. */
    val ring: Color,
    /** Marked text. */
    val selection: Color,
    /** Over the page, under a dialog. */
    val veil: Color,
    /** Scroll bars. */
    val scroll: Color,
    /** Scroll bars under the pointer. */
    val scrollHover: Color,
    /** Words and icons for what can't come back. */
    val dangerInk: Color,
    /** A red to put white words on. */
    val dangerFill: Color,
    /** A tint of it. */
    val dangerSoft: Color,
    /** Around a warning. */
    val dangerBorder: Color,
    /** Words and icons for something to look at. */
    val warningInk: Color,
    /** Marks and dots. */
    val warningFill: Color,
    /** A tint of it. */
    val warningSoft: Color,
    /** Around it. */
    val warningBorder: Color,
    /** Words and icons for what went well. */
    val successInk: Color,
    /** Marks and dots. */
    val successFill: Color,
    /** A tint of it. */
    val successSoft: Color,
    /** Around it. */
    val successBorder: Color,
    /** Words and icons that only tell. */
    val infoInk: Color,
    /** Marks and dots. */
    val infoFill: Color,
    /** A tint of it. */
    val infoSoft: Color,
    /** Around it. */
    val infoBorder: Color,
    /** The short message at the bottom: dark on both. */
    val toast: Color,
    /** Words on it. */
    val onToast: Color,
    /** Its one button. */
    val toastAction: Color,
    /** Marks for things without a picture. White letters read on each. */
    val tile1: Color,
    val tile2: Color,
    val tile3: Color,
    val tile4: Color,
    val tile5: Color,
    val tile6: Color,
)

object Tokens {
    val light = Colours(
        ground = Color(0xFFEFECE7),
        sheet = Color(0xFFFAF9F7),
        card = Color(0xFFFFFFFF),
        over = Color(0xFFFFFFFF),
        inset = Color(0xFFF2F0EC),
        insetStrong = Color(0xFFEBE8E3),
        text = Color(0xFF1A1A19),
        textMuted = Color(0xFF5F6672),
        textSubtle = Color(0xFF656973),
        textDisabled = Color(0xFFB0B3B9),
        accent = Color(0xFFD97757),
        accentHover = Color(0xFFC2613E),
        accentText = Color(0xFFA84B2A),
        accentSoft = Color(0x1FD97757),
        onAccent = Color(0xFFFFFFFF),
        hover = Color(0x0A000000),
        active = Color(0x12000000),
        well = Color(0x0E1A1A19),
        thumb = Color(0xFFFFFFFF),
        border = Color(0x2E7A695F),
        borderStrong = Color(0x577A695F),
        line = Color(0x217A695F),
        highlight = Color(0x571A1A19),
        highlightSoft = Color(0x0F1A1A19),
        ring = Color(0x801A1A19),
        selection = Color(0x3DD97757),
        veil = Color(0x661C1917),
        scroll = Color(0x477A695F),
        scrollHover = Color(0x7A7A695F),
        dangerInk = Color(0xFFC81E1E),
        dangerFill = Color(0xFFC81E1E),
        dangerSoft = Color(0x1ADC2626),
        dangerBorder = Color(0x61DC2626),
        warningInk = Color(0xFFB45309),
        warningFill = Color(0xFFD97706),
        warningSoft = Color(0x1FF59E0B),
        warningBorder = Color(0x61F59E0B),
        successInk = Color(0xFF047857),
        successFill = Color(0xFF059669),
        successSoft = Color(0x1F10B981),
        successBorder = Color(0x6110B981),
        infoInk = Color(0xFF2059B0),
        infoFill = Color(0xFF2F6FD0),
        infoSoft = Color(0x172F6FD0),
        infoBorder = Color(0x612F6FD0),
        toast = Color(0xFF2B2622),
        onToast = Color(0xFFF7F4F1),
        toastAction = Color(0xFFF2B49E),
        tile1 = Color(0xFFB9583A),
        tile2 = Color(0xFF96690F),
        tile3 = Color(0xFF5B7A3D),
        tile4 = Color(0xFF36797A),
        tile5 = Color(0xFF5A6CA3),
        tile6 = Color(0xFF90587F),
    )
    val dark = Colours(
        ground = Color(0xFF141110),
        sheet = Color(0xFF1C1917),
        card = Color(0xFF27231E),
        over = Color(0xFF2B2721),
        inset = Color(0xFF2E2A24),
        insetStrong = Color(0xFF36312A),
        text = Color(0xFFF5F5F4),
        textMuted = Color(0xFFA8A29E),
        textSubtle = Color(0xFFA19A93),
        textDisabled = Color(0xFF5E5750),
        accent = Color(0xFFD97757),
        accentHover = Color(0xFFE08A6E),
        accentText = Color(0xFFE08A6E),
        accentSoft = Color(0x24D97757),
        onAccent = Color(0xFFFFFFFF),
        hover = Color(0x0FFFFFFF),
        active = Color(0x1AFFFFFF),
        well = Color(0x12FFFFFF),
        thumb = Color(0x24FFFFFF),
        border = Color(0x2EA89484),
        borderStrong = Color(0x57A89484),
        line = Color(0x21A89484),
        highlight = Color(0x57F5F5F4),
        highlightSoft = Color(0x14F5F5F4),
        ring = Color(0x85F5F5F4),
        selection = Color(0x52D97757),
        veil = Color(0x8C000000),
        scroll = Color(0x4DA89484),
        scrollHover = Color(0x80A89484),
        dangerInk = Color(0xFFF87171),
        dangerFill = Color(0xFFDC2626),
        dangerSoft = Color(0x1FF87171),
        dangerBorder = Color(0x61F87171),
        warningInk = Color(0xFFFBBF24),
        warningFill = Color(0xFFF5B32A),
        warningSoft = Color(0x1FFBBF24),
        warningBorder = Color(0x61FBBF24),
        successInk = Color(0xFF34D399),
        successFill = Color(0xFF34D399),
        successSoft = Color(0x1F34D399),
        successBorder = Color(0x6134D399),
        infoInk = Color(0xFF7FB0F5),
        infoFill = Color(0xFF4F8FE8),
        infoSoft = Color(0x214F8FE8),
        infoBorder = Color(0x734F8FE8),
        toast = Color(0xFF3D362F),
        onToast = Color(0xFFF7F4F1),
        toastAction = Color(0xFFF2B49E),
        tile1 = Color(0xFFB9583A),
        tile2 = Color(0xFF96690F),
        tile3 = Color(0xFF5B7A3D),
        tile4 = Color(0xFF36797A),
        tile5 = Color(0xFF5A6CA3),
        tile6 = Color(0xFF90587F),
    )

    /** The accent, for what draws without Compose: notifications, bitmaps. */
    const val ACCENT = 0xFFD97757.toInt()

    /** Rows, and the thumb inside a switch. */
    val rRow = 8.dp
    /** Buttons and fields: softly rounded. */
    val rBtn = 10.dp
    /** An app's little square. */
    val rMark = 9.dp
    /** The box you write in: a button inside it follows its corner. */
    val rBox = 16.dp
    /** Cards and lists. */
    val rCard = 18.dp
    /** Dialogs. */
    val rDlg = 22.dp
    /** Tiles on the board, and a phone's sheets. */
    val rTile = 24.dp

    /** Buttons, fields, icon buttons. */
    val hControl = 44.dp
    /** A small button. On a phone the part that can be touched is still 44. */
    val hSmall = 34.dp
    /** One line in a list. */
    val hRow = 52.dp
    /** Two lines in a list. */
    val hRow2 = 60.dp
    /** The top of a page. */
    val hHead = 54.dp

    /** Second lines. Nothing is smaller, but a count is 11. */
    val tSmall = 13.5.sp
    /** Buttons, rows, most things. */
    val tBody = 15.sp
    /** Chat and longer reading. */
    val tRead = 15.sp
    /** The name of a page. */
    val tTitle = 22.sp
    /** Today, in words. */
    val tBrief = 23.sp

    /** Milliseconds. */
    const val MOTION_FAST = 120
    const val MOTION_BASE = 200
    const val MOTION_SLOW = 320
}
