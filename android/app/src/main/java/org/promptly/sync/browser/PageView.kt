package org.promptly.sync.browser

import android.annotation.SuppressLint
import android.content.Context
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import android.widget.FrameLayout
import org.mozilla.geckoview.GeckoView
import org.mozilla.geckoview.PanZoomController
import kotlin.math.abs
import kotlin.math.roundToInt

/** The page, and the bars' hiding as it scrolls.
 *
 *  The engine's view always keeps one height, the whole screen: were it made taller each time
 *  the bars go, every page would be laid out again and jump. Instead the engine is told how much
 *  of it the bars can cover ([setBars]) and how much of that is free now ([place]), as in Firefox. */
@SuppressLint("ViewConstructor")
class PageView(context: Context) : FrameLayout(context) {
    interface Bars {
        /** How far the bars are away: 0 all there, 1 all gone. */
        fun moved(away: Float)

        /** The page is pulled down beyond its top: 0 to 1, and more. */
        fun pulled(by: Float)
        fun released(reload: Boolean)
    }

    val gecko = GeckoView(context)
    var bars: Bars? = null

    /** Pages that fill the screen by themselves, and a setting, keep the bars where they are. */
    var hides = true
        set(value) {
            field = value
            if (!value) settle(0f)
        }

    private var top = 0
    private var bottom = 0
    var away = 0f
        private set

    private var downX = 0f
    private var downY = 0f
    private var lastY = 0f
    private var mode = NOTHING
    private var many = false
    private var scrolls = 0
    private var handled = PanZoomController.INPUT_RESULT_UNHANDLED
    private var known = false
    private var pull = 0f
    private var speed: VelocityTracker? = null
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private val far = resources.displayMetrics.density * 96
    private var run: android.animation.ValueAnimator? = null

    init {
        // Said out loud, or Android leaves a view without an id out of what it tells the password manager.
        gecko.importantForAutofill = IMPORTANT_FOR_AUTOFILL_YES
        addView(gecko, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        gecko.setAutofillEnabled(true)
    }

    /** Pixels the bars take at the top and at the bottom while they are all there. */
    fun setBars(top: Int, bottom: Int) {
        if (this.top == top && this.bottom == bottom) return
        this.top = top
        this.bottom = bottom
        gecko.setDynamicToolbarMaxHeight(top + bottom)
        place()
    }

    private fun place() {
        // The page starts under the top bar, and slides up with it.
        gecko.translationY = top * (1 - away)
        gecko.setVerticalClipping(-((top + bottom) * away).roundToInt())
        bars?.moved(away)
    }

    fun set(value: Float) {
        val v = value.coerceIn(0f, 1f)
        if (v == away) return
        away = v
        place()
    }

    fun settle(to: Float) {
        run?.cancel()
        if (away == to) return
        run = android.animation.ValueAnimator.ofFloat(away, to).apply {
            duration = 320
            // Promptly's --ease-out.
            interpolator = android.view.animation.PathInterpolator(0.2f, 0.8f, 0.2f, 1f)
            addUpdateListener { set(it.animatedValue as Float) }
            start()
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun dispatchTouchEvent(e: MotionEvent): Boolean {
        watch(e)
        return super.dispatchTouchEvent(e)
    }

    // The engine gets every touch as it comes, and says for the first one whether the page
    // itself, something in it, or nothing at all can scroll with it.
    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = true

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        val moved = MotionEvent.obtain(e)
        // x and y have both in them: the clock's room above the page, and how far the bars moved it.
        moved.offsetLocation(-gecko.x, -gecko.y)
        if (e.actionMasked == MotionEvent.ACTION_DOWN) {
            known = false
            gecko.requestFocus()
            gecko.onTouchEventForDetailResult(moved).accept { r ->
                r ?: return@accept
                handled = r.handledResult()
                scrolls = r.scrollableDirections()
                over = r.overscrollDirections()
                known = true
            }
        } else gecko.onTouchEvent(moved)
        moved.recycle()
        return true
    }

    private var over = 0

    private fun watch(e: MotionEvent) {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                run?.cancel()
                downX = e.x
                downY = e.y
                lastY = e.y
                mode = NOTHING
                many = false
                pull = 0f
                speed = VelocityTracker.obtain()
            }
            MotionEvent.ACTION_POINTER_DOWN -> {
                many = true
                if (mode == PULL) end(false)
                mode = NOTHING
            }
            MotionEvent.ACTION_MOVE -> {
                speed?.addMovement(e)
                if (many || !known) {
                    lastY = e.y
                    return
                }
                val dy = e.y - lastY
                lastY = e.y
                if (mode == NOTHING) {
                    val x = abs(e.x - downX)
                    val y = abs(e.y - downY)
                    if (y > slop && y > x * 1.3f) mode = pick(e.y > downY) else if (x > slop) mode = SIDE
                }
                if (mode == BARS && hides) set(away - dy / (top + bottom).coerceAtLeast(1))
                if (mode == PULL) {
                    pull = (e.y - downY - slop).coerceAtLeast(0f)
                    bars?.pulled(pull / far / 1.6f)
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                val v = speed?.run { computeCurrentVelocity(1000); yVelocity } ?: 0f
                speed?.recycle()
                speed = null
                if (mode == PULL) end(e.actionMasked == MotionEvent.ACTION_UP && pull / far / 1.6f >= 1f)
                if (mode == BARS && hides) settle(if (v < -600) 1f else if (v > 600) 0f else if (away > 0.5f) 1f else 0f)
                mode = NOTHING
            }
        }
    }

    private fun end(reload: Boolean) {
        pull = 0f
        bars?.released(reload)
    }

    private fun pick(down: Boolean): Int {
        val pageTop = scrolls and PanZoomController.SCROLLABLE_FLAG_TOP == 0
        if (down && pageTop && away == 0f && handled != PanZoomController.INPUT_RESULT_HANDLED_CONTENT && handled != PanZoomController.INPUT_RESULT_IGNORED &&
            (handled == PanZoomController.INPUT_RESULT_UNHANDLED || over and PanZoomController.OVERSCROLL_FLAG_VERTICAL != 0)
        ) return PULL
        if (handled == PanZoomController.INPUT_RESULT_HANDLED) return BARS
        // Something in the page took the touch (a map, a list of its own): the bars stay, or come back.
        return if (away > 0f && down) BARS else SIDE
    }

    private companion object {
        const val NOTHING = 0
        const val BARS = 1
        const val PULL = 2
        const val SIDE = 3
    }
}
