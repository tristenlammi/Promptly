package org.promptly.sync.browser

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.IBinder
import org.promptly.sync.R
import org.promptly.sync.browser.core.Address

/** Sound and video in pages: goes on with the screen off or another app in front, with the
 *  phone's own controls. */
object Media {
    /** The page that plays, or last did. */
    var page: Page? = null
        private set

    /** Wide and high, of the video that fills the screen. */
    var shape: Pair<Int, Int>? = null

    private var service: MediaService? = null
    private var focus: AudioFocusRequest? = null

    fun changed(p: Page) {
        if (p.playing) {
            page?.takeIf { it !== p && it.playing }?.media?.pause()
            page = p
            listen()
            if (service == null) runCatching { Browser.app.startForegroundService(Intent(Browser.app, MediaService::class.java)) }
        } else if (page === p && p.media == null) {
            page = null
            quiet()
        }
        service?.show()
    }

    private val audio get() = Browser.app.getSystemService(AudioManager::class.java)

    private fun listen() {
        if (focus != null) return
        val f = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build())
            .setOnAudioFocusChangeListener { change ->
                // A phone call, or another app that plays.
                if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) page?.media?.pause()
                if (change == AudioManager.AUDIOFOCUS_LOSS) quiet()
            }.build()
        if (audio.requestAudioFocus(f) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) focus = f
    }

    private fun quiet() {
        focus?.let { audio.abandonAudioFocusRequest(it) }
        focus = null
    }

    internal fun bound(s: MediaService?) {
        service = s
    }
}

class MediaService : Service() {
    private lateinit var session: MediaSession

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        if (!Browser.ready) Browser.init(this)
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(CHANNEL, "Browser: sound and video", NotificationManager.IMPORTANCE_LOW))
        session = MediaSession(this, "browser")
        session.setCallback(object : MediaSession.Callback() {
            override fun onPlay() {
                Media.page?.media?.play()
            }

            override fun onPause() {
                Media.page?.media?.pause()
            }

            override fun onSkipToNext() {
                Media.page?.media?.nextTrack()
            }

            override fun onSkipToPrevious() {
                Media.page?.media?.previousTrack()
            }

            override fun onStop() {
                Media.page?.media?.pause()
                stopSelf()
            }
        })
        session.isActive = true
        Media.bound(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            PLAY -> Media.page?.media?.play()
            PAUSE -> Media.page?.media?.pause()
        }
        show(first = true)
        return START_NOT_STICKY
    }

    fun show(first: Boolean = false) {
        val p = Media.page
        val playing = p?.playing == true
        // The lock screen shows this. What a private tab plays stays between it and you.
        val private = p?.tab?.private == true
        val title = if (private || p == null) "Private tab" else p.mediaTitle.ifEmpty { p.tab?.title.orEmpty() }
        val from = if (private || p == null) "" else Address.name(p.url)
        session.setPlaybackState(
            PlaybackState.Builder().setActions(PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP)
                .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f).build(),
        )
        val open = PendingIntent.getActivity(this, 2, Intent(this, BrowserActivity::class.java).setAction(BrowserActivity.ACTION_TAB).putExtra(BrowserActivity.EXTRA_TAB, p?.id ?: 0), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val act = PendingIntent.getService(this, if (playing) 3 else 4, Intent(this, MediaService::class.java).setAction(if (playing) PAUSE else PLAY), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val icon = android.graphics.drawable.Icon.createWithResource(this, if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play)
        val n = Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_promptly_status).setContentTitle(title).setContentText(from)
            .setContentIntent(open).setOngoing(playing).setOnlyAlertOnce(true)
            .setVisibility(if (private) Notification.VISIBILITY_SECRET else Notification.VISIBILITY_PUBLIC)
            .addAction(Notification.Action.Builder(icon, if (playing) "Pause" else "Play", act).build())
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0)).build()
        if (playing || first) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        if (p == null) return stopSelf()
        if (!playing) {
            stopForeground(STOP_FOREGROUND_DETACH)
            getSystemService(NotificationManager::class.java).notify(ID, n)
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        Media.page?.media?.pause()
        stopSelf()
    }

    override fun onDestroy() {
        Media.bound(null)
        session.release()
        getSystemService(NotificationManager::class.java).cancel(ID)
        super.onDestroy()
    }

    private companion object {
        const val CHANNEL = "browser_media"
        const val ID = 71_002
        const val PLAY = "play"
        const val PAUSE = "pause"
    }
}
