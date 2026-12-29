// Where everything is, and what a person might look for by name.
package org.promptly.sync.passwords.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.vector.ImageVector

internal class Tool(val label: String, val icon: ImageVector, val words: String, val go: Go? = null, val place: Place? = null) {
    fun open(desk: Desk) = if (place != null) desk.at(place) else desk.go(go!!)
}

/** Settings and tools a person might look for by name: typing it in the search box finds them too. */
internal object Places {
    private val ALL = listOf(
        Tool("Make a password", Marks.Dice, "generator password maker random", Go.Generator),
        Tool("Send something once", Marks.Send, "sends secure send link", Go.Sends),
        Tool("Travel mode", Marks.Plane, "border hide", Go.Travel),
        Tool("What happened", Marks.Activity, "activity log history", Go.Activity),
        Tool("Bring in passwords", Marks.Download, "import csv 1password bitwarden chrome google", Go.Transfer),
        Tool("Save a backup", Marks.Upload, "export copy file", Go.ExportNow),
        Tool("Devices", Marks.Phone, "phone computer browser approve", Go.Devices),
        Tool("If I get locked out", Marks.Buoy, "recovery forgot trusted person sheet kit emergency", Go.LockedOut),
        Tool("Change my vault password", Marks.Lock, "vault password change secret key", Go.NewPassword),
        Tool("Look", Marks.Look, "layout list wallet icons theme", Go.Look),
        Tool("Open without the password", Marks.Finger, "fingerprint face biometrics lock", Go.Opening),
        Tool("Filling", Marks.Edit, "autofill chrome fill passkey", Go.Filling),
        Tool("Recently deleted", Marks.Trash, "trash bin undo restore", Go.Trash),
        Tool("Check-up", Marks.CheckUp, "security weak reused leaked duplicates", place = Place.Check),
        Tool("Family", Marks.Family, "shared vaults sharing people trusted", place = Place.Family),
    )

    fun find(query: String): List<Tool> {
        val q = query.trim().lowercase()
        return ALL.filter { t -> q in t.label.lowercase() || t.words.split(' ').any { it.startsWith(q) } }.take(4)
    }
}
