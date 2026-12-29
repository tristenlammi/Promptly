package org.promptly.sync.clock

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.util.Log
import androidx.annotation.RawRes
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import org.promptly.sync.R
import org.promptly.sync.browser.ui.BottomSheet
import org.promptly.sync.browser.ui.Icons
import org.promptly.sync.browser.ui.Type
import org.promptly.sync.browser.ui.Words
import org.promptly.sync.browser.ui.look

/** What an alarm can sound like: our own, made by `android/gen_clock_sounds.py`. [key] is what's
 *  saved with the alarm and sent to other devices; one this version doesn't know is the first. */
enum class Sounds(val key: String, val title: String, @param:RawRes val file: Int) {
    CHIMES("", "Chimes", R.raw.clock_alarm),
    DAWN("dawn", "Dawn", R.raw.clock_dawn),
    MARIMBA("marimba", "Marimba", R.raw.clock_marimba),
    DROPS("drops", "Drops", R.raw.clock_drops),
    BELLS("bells", "Bells", R.raw.clock_bells),
    BIRDS("birds", "Birds", R.raw.clock_birds);

    companion object {
        fun of(key: String): Sounds = entries.firstOrNull { it.key == key } ?: CHIMES

        val HOW: AudioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

        fun player(context: Context, @RawRes file: Int, volume: Float, loops: Boolean): MediaPlayer? = runCatching {
            MediaPlayer().apply {
                setAudioAttributes(HOW)
                setDataSource(context, Uri.parse("android.resource://${context.packageName}/$file"))
                isLooping = loops
                setVolume(volume, volume)
                prepare()
                start()
            }
        }.onFailure { Log.w("PromptlyClock", "Couldn't play the sound", it) }.getOrNull()
    }
}

/** Choosing one: a tap plays it once and picks it. */
@Composable
internal fun SoundSheet(chosen: String, onPick: (String) -> Unit, onClose: () -> Unit) {
    val context = LocalContext.current
    val playing = remember { arrayOfNulls<MediaPlayer>(1) }
    DisposableEffect(Unit) { onDispose { playing[0]?.release() } }
    BottomSheet(onClose) {
        Column(Modifier.padding(horizontal = 12.dp)) {
            Head("Sound", Modifier.padding(start = 12.dp))
            val now = Sounds.of(chosen)
            for (s in Sounds.entries) Row(
                Modifier.fillMaxWidth().selectable(s == now, role = Role.RadioButton) {
                    onPick(s.key)
                    playing[0]?.release()
                    playing[0] = Sounds.player(context, s.file, 0.5f, false)
                }.heightIn(min = 52.dp).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Words(s.title, if (s == now) Type.strong else Type.body, Modifier.weight(1f), lines = 1)
                if (s == now) Icon(Icons.Check, null, Modifier.size(20.dp), tint = look.text)
            }
            Words("A tap plays it at your alarm volume.", Type.body, Modifier.padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 12.dp), look.muted)
        }
    }
}
