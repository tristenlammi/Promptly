package org.promptly.sync

import android.app.Activity
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener

/** Reads words out with the phone's own voice, for a page that shows them. [said] hears when
 *  it starts and stops. Call [close] when the page goes. */
class ReadAloud(private val page: Activity, private val said: (Boolean) -> Unit) {
    private var tts: TextToSpeech? = null

    fun read(text: String) {
        val go = { t: TextToSpeech ->
            t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) = page.runOnUiThread { said(true) }
                override fun onDone(utteranceId: String?) = page.runOnUiThread { said(false) }
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) = page.runOnUiThread { said(false) }
            })
            t.speak(text, TextToSpeech.QUEUE_FLUSH, null, "day")
        }
        tts?.let { return go(it).let { } }
        var made: TextToSpeech? = null
        made = TextToSpeech(page.applicationContext) { status -> if (status == TextToSpeech.SUCCESS) made?.let { go(it) } }
        tts = made
    }

    fun stop() {
        tts?.stop()
        said(false)
    }

    fun close() {
        tts?.stop()
        tts?.shutdown()
        tts = null
    }
}
