package org.promptly.sync

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.RowScope
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color

/** ``accent`` in design/tokens.json: fills and small marks. White on it is for large or bold words only. */
val Brand = Color(0xFFD97757)

/** ``accent-text`` there: the same colour for words, dark (or light) enough to read when they are small. */
@Composable
fun brandText(): Color = if (isSystemInDarkTheme()) Color(0xFFE08A6E) else Color(0xFFA84B2A)

/** Material writes a text button in the colour it fills others with; ours has its own for words.
 *  Files import these two under Material's names. */
@Composable
fun BrandTextButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) =
    TextButton(onClick, modifier, enabled, colors = ButtonDefaults.textButtonColors(contentColor = brandText()), content = content)

@Composable
fun BrandOutlinedButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) =
    OutlinedButton(onClick, modifier, enabled, colors = ButtonDefaults.outlinedButtonColors(contentColor = brandText()), content = content)
