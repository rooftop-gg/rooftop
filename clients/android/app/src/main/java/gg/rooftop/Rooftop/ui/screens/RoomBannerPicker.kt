package gg.rooftop.Rooftop.ui.screens

import android.graphics.BitmapFactory
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import gg.rooftop.Rooftop.ui.BANNER_HEIGHT
import gg.rooftop.Rooftop.ui.BANNER_WIDTH
import gg.rooftop.Rooftop.ui.centeredPicture
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.roomWordsFor
import gg.rooftop.Rooftop.ui.i18n.serverWordsFor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun RoomBannerPicker(strings: UiStrings, busy: Boolean, say: (String) -> Unit, save: (ByteArray) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val server = serverWordsFor(strings)
    val words = roomWordsFor(strings)
    var loading by remember { mutableStateOf(false) }
    var preview by remember { mutableStateOf<ByteArray?>(null) }
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { uri ->
        if (uri != null) scope.launch {
            loading = true
            preview = withContext(Dispatchers.IO) {
                centeredPicture(context.contentResolver, uri, BANNER_WIDTH, BANNER_HEIGHT)
            }
            loading = false
            if (preview == null) say(server.badPicture)
        }
    }
    Act(server.change, !busy && !loading) { picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) }
    val bytes = preview ?: return
    val image = remember(bytes) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size).asImageBitmap() }
    AlertDialog(
        onDismissRequest = { preview = null },
        title = { Text(words.banner) },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(words.desktop)
                Image(image, null, Modifier.fillMaxWidth().aspectRatio(8f))
                Text(words.mobile)
                Image(image, null, Modifier.fillMaxWidth(0.55f).aspectRatio(8f))
                Text("1600 × 200 · 8:1")
            }
        },
        dismissButton = { TextButton(onClick = { preview = null }) { Text(strings.cancel) } },
        confirmButton = {
            TextButton(enabled = !busy, onClick = {
                if (preview != null) { preview = null; save(bytes) }
            }) { Text(strings.save) }
        },
    )
}
