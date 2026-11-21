package org.promptly.sync.maps

import androidx.test.core.app.ApplicationProvider
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.promptly.sync.maps.offline.MapTiles
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** "3D buildings": what it does to the map's style (the same as the web's
 *  `buildings3d.ts`), and the choice itself, off until asked for. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Buildings3dTest {
    private val context get() = ApplicationProvider.getApplicationContext<android.content.Context>()

    @After
    fun tidy() = Buildings3d.forgetForTests()

    /** The server's real style, pointed at the phone as the app does. */
    private fun style(flavor: String): String {
        val frontend = File(System.getProperty("pw.frontend") ?: "../frontend")
        return MapTiles.style(File(frontend, "public/map-assets/style-$flavor.json").readText())
    }

    private fun ids(style: String): List<String> = JSONObject(style).getJSONArray("layers").let { l -> List(l.length()) { l.getJSONObject(it).getString("id") } }

    private fun layer(style: String, id: String): JSONObject = JSONObject(style).getJSONArray("layers").let { l ->
        (0 until l.length()).map { l.getJSONObject(it) }.first { it.getString("id") == id }
    }

    @Test
    fun adds_one_layer_of_blocks_above_the_roads_and_below_the_names() {
        for ((flavor, dark) in listOf("light" to false, "dark" to true)) {
            val before = style(flavor)
            val after = Buildings3d.apply(before, dark)
            val now = ids(after)
            assertEquals(ids(before), now.filter { it != Buildings3d.LAYER })
            val at = now.indexOf(Buildings3d.LAYER)
            val layers = JSONObject(after).getJSONArray("layers")
            val types = List(layers.length()) { layers.getJSONObject(it).getString("type") }
            assertEquals("$flavor: just under the first name", types.indexOf("symbol") - 1, at)
            assertTrue(types.subList(0, at).none { it == "symbol" })
            assertTrue(types.subList(at + 1, types.size).all { it == "symbol" })
        }
    }

    @Test
    fun the_blocks_come_from_the_maps_own_heights_and_only_up_close() {
        val before = style("dark")
        val blocks = layer(Buildings3d.apply(before, true), Buildings3d.LAYER)
        val flat = layer(before, "buildings")
        assertEquals("fill-extrusion", blocks.getString("type"))
        assertEquals(flat.getString("source"), blocks.getString("source"))
        assertEquals(flat.getString("source-layer"), blocks.getString("source-layer"))
        assertEquals(flat.getJSONArray("filter").toString(), blocks.getJSONArray("filter").toString())
        assertEquals(Buildings3d.FROM_ZOOM, blocks.getDouble("minzoom"), 0.0)
        val paint = blocks.getJSONObject("paint")
        val height = JSONArray("""["coalesce",["get","height"],6]""").toString()
        assertEquals(
            JSONArray("""["interpolate",["linear"],["zoom"],14,0,15,$height]""").toString(),
            paint.getJSONArray("fill-extrusion-height").toString(),
        )
        assertEquals(
            JSONArray("""["interpolate",["linear"],["zoom"],14,0,15,["coalesce",["get","min_height"],0]]""").toString(),
            paint.getJSONArray("fill-extrusion-base").toString(),
        )
        assertEquals(0.6, paint.getDouble("fill-extrusion-opacity"), 0.0) // the web test pins the same
    }

    /** The same colours are pinned in the web's test (`buildings3d.test.ts`): change
     *  one and the other fails until it matches. */
    @Test
    fun the_blocks_are_the_agreed_shading_by_height_on_each_map() {
        val height = """["coalesce",["get","height"],6]"""
        fun colour(flavor: String, dark: Boolean) =
            layer(Buildings3d.apply(style(flavor), dark), Buildings3d.LAYER).getJSONObject("paint").getJSONArray("fill-extrusion-color").toString()
        assertEquals(
            JSONArray("""["interpolate",["linear"],$height,0,"#d6d1c8",120,"#f1ede6"]""").toString(),
            colour("light", false),
        )
        assertEquals(
            JSONArray("""["interpolate",["linear"],$height,0,"#5d5953",12,"#716c65",40,"#89847b",120,"#a49e94"]""").toString(),
            colour("dark", true),
        )
    }

    @Test
    fun the_flat_outlines_fade_as_the_blocks_rise_and_nothing_else_changes() {
        for ((flavor, dark) in listOf("light" to false, "dark" to true)) {
            val before = style(flavor)
            val after = Buildings3d.apply(before, dark)
            for (id in ids(before)) {
                if (id == "buildings") continue
                assertEquals("$flavor $id", layer(before, id).toString(), layer(after, id).toString())
            }
            assertEquals(
                JSONArray("""["interpolate",["linear"],["zoom"],14,0.5,15,0]""").toString(),
                layer(after, "buildings").getJSONObject("paint").getJSONArray("fill-opacity").toString(),
            )
            // Still the phone's own tiles, fonts and sprites: nothing new is fetched.
            assertEquals(JSONObject(before).getJSONObject("sources").toString(), JSONObject(after).getJSONObject("sources").toString())
            assertEquals(JSONObject(before).getString("glyphs"), JSONObject(after).getString("glyphs"))
            // No sky: the phone's map engine doesn't have one.
            assertFalse(JSONObject(after).has("sky"))
            assertTrue(JSONObject(after).has("light"))
        }
    }

    @Test
    fun a_style_already_done_or_with_no_buildings_comes_back_as_it_was() {
        val done = Buildings3d.apply(style("light"), false)
        assertSame(done, Buildings3d.apply(done, false))
        val bare = JSONObject(style("light")).apply {
            val layers = getJSONArray("layers")
            put("layers", JSONArray((0 until layers.length()).map { layers.getJSONObject(it) }.filter { it.getString("id") != "buildings" }))
        }.toString()
        assertSame(bare, Buildings3d.apply(bare, false))
    }

    @Test
    fun the_choice_is_off_until_asked_for_and_is_remembered() {
        assertFalse(Buildings3d.on(context))
        assertEquals("", Buildings3d.fileSuffix(Buildings3d.on(context)))
        Buildings3d.fromServer(context, true)
        assertTrue(Buildings3d.on(context))
        assertTrue(Buildings3d.now(context).value)
        assertEquals("-3d", Buildings3d.fileSuffix(true))
        // A fresh start reads what was kept.
        Buildings3d.forgetForTests()
        assertTrue(Buildings3d.on(context))
        Buildings3d.fromServer(context, false)
        Buildings3d.forgetForTests()
        assertFalse(Buildings3d.on(context))
    }
}
