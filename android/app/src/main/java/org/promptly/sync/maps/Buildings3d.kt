package org.promptly.sync.maps

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * "3D buildings" (off unless you turn it on): the buildings in our own map drawn as
 * solid blocks from the heights the tiles already carry. One choice per person, kept
 * on the server (`/api/maps/config` → `buildings_3d`, `PUT /api/maps/look`) so the web
 * map and the phone agree; the phone keeps its own copy so it works with no signal.
 *
 * The style change is the same one the web makes (frontend `src/maps/buildings3d.ts`):
 * keep the two in step. The phone's map engine has no sky, so none is added here.
 */
object Buildings3d {
    const val LAYER = "buildings-3d"
    private const val FLAT_LAYER = "buildings"

    /** See-through enough that the road you're on, and the one you're about to turn
     *  into, still show behind a tall building while the map leans. One value for the
     *  whole layer, so the blocks stay clean (no walls showing through walls). */
    const val OPACITY = 0.6

    /** Nothing is raised further out than this, so a slow phone only pays up close. */
    const val FROM_ZOOM = 14.0

    /** Fully risen by here. */
    const val FULL_ZOOM = 15.0

    /** The height of a building the map has no height for (about two storeys). */
    const val DEFAULT_HEIGHT = 6

    /** [walls] is the wall colour by building height in metres, lowest first. */
    internal class Look(val walls: List<Pair<Int, String>>, val light: String, val intensity: Double)

    // Warm greys that sit in the styles we already have: not a new map. On the dark
    // map the ground is near black (#1f1f1f), so even a low house is a clear step
    // lighter than it, and taller buildings lighter again: most buildings are under
    // 15 m, so the shading has to start low or the whole city is one colour.
    internal val LIGHT = Look(listOf(0 to "#d6d1c8", 120 to "#f1ede6"), "#ffffff", 0.4)
    internal val DARK = Look(listOf(0 to "#5d5953", 12 to "#716c65", 40 to "#89847b", 120 to "#a49e94"), "#e6ebf5", 0.45)

    /**
     * [style] with buildings as blocks: one `fill-extrusion` layer above every road and
     * below every name (so labels stay readable, and the route and your arrow, which
     * the screens add on top of the style, are never behind a building), the flat
     * outlines fading out as the blocks rise. A style with no flat buildings layer, or
     * one already done, comes back as it was.
     */
    fun apply(style: String, dark: Boolean): String {
        val root = JSONObject(style)
        val layers = root.optJSONArray("layers") ?: return style
        var at = -1
        var firstName = -1
        for (i in 0 until layers.length()) {
            val layer = layers.optJSONObject(i) ?: continue
            when {
                layer.optString("id") == LAYER -> return style
                layer.optString("id") == FLAT_LAYER -> at = i
            }
            if (firstName < 0 && layer.optString("type") == "symbol") firstName = i
        }
        if (at < 0) return style
        val flat = layers.getJSONObject(at)
        val look = if (dark) DARK else LIGHT

        fun height() = JSONArray().put("coalesce").put(JSONArray().put("get").put("height")).put(DEFAULT_HEIGHT)
        fun base() = JSONArray().put("coalesce").put(JSONArray().put("get").put("min_height")).put(0)
        fun rise(to: Any) = JSONArray().put("interpolate").put(JSONArray().put("linear")).put(JSONArray().put("zoom"))
            .put(FROM_ZOOM).put(0).put(FULL_ZOOM).put(to)

        val paint = flat.optJSONObject("paint") ?: JSONObject().also { flat.put("paint", it) }
        val opacity = (paint.opt("fill-opacity") as? Number)?.toDouble() ?: 1.0
        paint.put("fill-opacity", rise(0).put(4, opacity))

        val blocks = JSONObject()
            .put("id", LAYER)
            .put("type", "fill-extrusion")
            .put("source", flat.optString("source"))
            .put("source-layer", flat.optString("source-layer"))
            .put("minzoom", FROM_ZOOM)
        flat.opt("filter")?.let { blocks.put("filter", JSONArray(it.toString())) }
        blocks.put(
            "paint",
            JSONObject()
                .put(
                    "fill-extrusion-color",
                    JSONArray().put("interpolate").put(JSONArray().put("linear")).put(height())
                        .also { ramp -> look.walls.forEach { (metres, colour) -> ramp.put(metres).put(colour) } },
                )
                .put("fill-extrusion-height", rise(height()))
                .put("fill-extrusion-base", rise(base()))
                .put("fill-extrusion-opacity", OPACITY)
                .put("fill-extrusion-vertical-gradient", true),
        )

        val to = if (firstName < 0) layers.length() else firstName
        val out = JSONArray()
        for (i in 0 until layers.length()) {
            if (i == to) out.put(blocks)
            out.put(layers.get(i))
        }
        if (to == layers.length()) out.put(blocks)
        root.put("layers", out)
        root.put(
            "light",
            JSONObject().put("anchor", "viewport").put("color", look.light).put("intensity", look.intensity)
                .put("position", JSONArray().put(1.3).put(210).put(35)),
        )
        return root.toString()
    }

    // ---- The choice ---------------------------------------------------------

    private const val PREFS = "maps_nav"
    private const val KEY = "buildings_3d"
    private const val UNSENT = "buildings_3d_unsent"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var state: MutableStateFlow<Boolean>? = null

    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun flow(context: Context): MutableStateFlow<Boolean> = synchronized(this) {
        state ?: MutableStateFlow(
            prefs(context).getBoolean(KEY, false),
        ).also { state = it }
    }

    /** On or off, and every change to it (from this phone or picked up from the server). */
    fun now(context: Context): StateFlow<Boolean> = flow(context)

    fun on(context: Context): Boolean = flow(context).value

    private fun keep(context: Context, on: Boolean) {
        prefs(context).edit().putBoolean(KEY, on).apply()
        flow(context).value = on
    }

    /** Chosen on this phone: kept here at once, and sent to the server for the web map
     *  and your other phones. With no signal it's sent the next time the map loads. */
    fun set(context: Context, on: Boolean) {
        val app = context.applicationContext
        keep(app, on)
        prefs(app).edit().putBoolean(UNSENT, true).apply()
        scope.launch { push(app) }
    }

    private fun push(app: Context): Boolean {
        val on = on(app)
        val sent = runCatching { Maps.send(app, "PUT", "/api/maps/look", JSONObject().put(KEY, on), 10) }.isSuccess
        // Only settled if it wasn't changed again while this was on its way.
        if (sent && on == on(app)) prefs(app).edit().putBoolean(UNSENT, false).apply()
        return sent
    }

    /** In step with the server: a choice made here that never got through is sent;
     *  otherwise what the server has (changed on the web, say) is taken. Quietly
     *  nothing with no signal. */
    suspend fun refresh(context: Context) = withContext(Dispatchers.IO) {
        val app = context.applicationContext
        if (prefs(app).getBoolean(UNSENT, false)) {
            push(app)
            return@withContext
        }
        runCatching { Maps.get(app, "/api/maps/config", 10) }.getOrNull()?.let { config ->
            if (config.has(KEY) && !prefs(app).getBoolean(UNSENT, false)) fromServer(app, config.optBoolean(KEY, false))
        }
    }

    internal fun fromServer(context: Context, on: Boolean) {
        if (on != on(context)) keep(context, on)
    }

    /** The saved style's file name for this choice: a different file, so the map
     *  reloads when the choice changes. */
    fun fileSuffix(on: Boolean): String = if (on) "-3d" else ""

    internal fun forgetForTests() = synchronized(this) { state = null }
}
