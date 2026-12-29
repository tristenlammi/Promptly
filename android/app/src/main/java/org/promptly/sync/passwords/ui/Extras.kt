// What bringing files in needs, on every screen that does it.
package org.promptly.sync.passwords.ui

import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import kotlinx.serialization.json.JsonPrimitive
import org.promptly.sync.passwords.core.Imported
import org.promptly.sync.passwords.core.VaultClient
import org.promptly.sync.passwords.core.newBody

fun displayName(context: android.content.Context, uri: Uri): String =
    runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
    }.getOrNull() ?: uri.lastPathSegment ?: "file"

/** Import into the vault: folders by name, reusing any of the same name. */
fun saveImported(client: VaultClient, fresh: List<Imported>, onProgress: (Int, Int) -> Unit = { _, _ -> }) {
    val vault = client.personalVaultId()
    val folders = client.allItems(includeSystem = true).filter { it.body.kind == "folder" }.associate { it.body.title to it.id }.toMutableMap()
    for (name in fresh.mapNotNull { it.folder }.toSet()) {
        if (name !in folders) folders[name] = client.saveNew(vault, newBody("folder", name)).id
    }
    for ((i, it) in fresh.withIndex()) {
        val id = it.folder?.let { f -> folders[f] }
        client.saveNew(vault, if (id != null) it.body.with("folderId" to JsonPrimitive(id)) else it.body)
        onProgress(i + 1, fresh.size)
    }
    runCatching { client.sync() }
}
