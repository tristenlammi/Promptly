package org.promptly.sync.clock

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Log
import androidx.core.app.ServiceCompat
import org.promptly.sync.R

/**
 * The sound and the buzzing while an alarm or a timer rings. It goes by [Clock]: stopped
 * anywhere (the screen, the notification, a widget, "stop the timer"), it stops here. It
 * starts softly and gets louder, and gives up after ten minutes, leaving a note.
 */
class RingService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var player: MediaPlayer? = null
    private var playing: Int = 0
    private var known = emptySet<String>()
    private var gently = false
    private var focus: AudioFocusRequest? = null
    private var wake: PowerManager.WakeLock? = null
    private var volume = 0f

    private val louder = object : Runnable {
        override fun run() {
            volume = (volume + if (gently) 0.03f else 0.12f).coerceAtMost(1f)
            player?.setVolume(volume, volume)
            if (volume < 1f) main.postDelayed(this, 1000)
        }
    }

    private val giveUp = Runnable {
        val s = Clock.state.value
        val lines = s.alarms.filter { it.ringing }.map { it.label.ifEmpty { "Alarm" } } + s.timers.filter { it.ringing }.map { it.label.ifEmpty { "Timer" } }
        Ringer.missedNote(this, lines.map { l -> "${l.replaceFirstChar { it.uppercase() }}, ${Ringer.time(this, System.currentTimeMillis() - GIVE_UP_MS)}" }, "It rang for ten minutes")
        (s.alarms.filter { it.ringing }.map { it.id } + s.timers.filter { it.ringing }.map { it.id }).forEach { ClockEvents.stop(this, it) }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val s = Clock.load(this)
        // Another one starting while this rings lights the screen again, and gets its own ten minutes.
        val ids = (s.alarms.filter { it.ringing }.map { it.id } + s.timers.filter { it.ringing }.map { it.id }).toSet()
        val more = (ids - known).isNotEmpty()
        known = ids
        try {
            val note = Ringer.ringNote(this, s, first = playing == 0 || more && !Ringer.seen) // decides the number too
            ServiceCompat.startForeground(this, Ringer.noteRing, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } catch (e: IllegalStateException) {
            Log.w("PromptlyClock", "Couldn't ring in the background", e)
            stopSelf()
            return START_NOT_STICKY
        }
        val alarm = s.alarms.firstOrNull { it.ringing }
        if (alarm == null && s.timers.none { it.ringing }) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (more) {
            main.removeCallbacks(giveUp)
            main.postDelayed(giveUp, GIVE_UP_MS)
            val lock = wake ?: getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "promptly:clock").apply { setReferenceCounted(false) }.also { wake = it }
            lock.acquire(GIVE_UP_MS + 30_000)
        }
        sound(alarm?.let { Sounds.of(it.sound).file } ?: R.raw.clock_timer, alarm != null)
        // Not sticky: if the phone ends it, the next start of the app settles what's due.
        return START_NOT_STICKY
    }

    private fun sound(which: Int, alarm: Boolean) {
        if (playing == which) return
        val first = playing == 0
        playing = which
        gently = alarm
        val audio = getSystemService(AudioManager::class.java)
        // On a call, a soft sound in your ear is enough.
        val calling = audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION
        if (first) {
            focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(Sounds.HOW).build().also(audio::requestAudioFocus)
            buzz(calling)
        }
        player?.release()
        main.removeCallbacks(louder)
        volume = if (calling) 0.08f else if (alarm) 0.12f else 0.35f
        player = Sounds.player(this, which, volume, loops = true)
        if (!calling) main.postDelayed(louder, 1000)
    }

    private fun buzz(once: Boolean) {
        val v = getSystemService(Vibrator::class.java) ?: return
        val pattern = VibrationEffect.createWaveform(longArrayOf(0, 400, 250, 400, 1400), if (once) -1 else 0)
        if (Build.VERSION.SDK_INT >= 33) v.vibrate(pattern, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
        else @Suppress("DEPRECATION") v.vibrate(pattern, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        player?.release()
        player = null
        playing = 0
        getSystemService(Vibrator::class.java)?.cancel()
        focus?.let { getSystemService(AudioManager::class.java).abandonAudioFocusRequest(it) }
        wake?.takeIf { it.isHeld }?.release()
        super.onDestroy()
    }

    companion object {
        const val GIVE_UP_MS = 10 * 60_000L
    }
}
