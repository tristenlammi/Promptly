package org.promptly.sync.browser.ui

import androidx.compose.runtime.Composable

@Composable
fun MarksRoom(onOpen: (String) -> Unit, onBack: () -> Unit) = Room("Bookmarks", onBack) {
    Empty(Icons.Star, "Not yet", "")
}

@Composable
fun StarSheet(url: String, title: String, onClose: () -> Unit) = BottomSheet(onClose) { _ -> Words(title + url) }
