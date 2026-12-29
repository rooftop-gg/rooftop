package gg.rooftop.Rooftop.ui.screens

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Column
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.install.model.UpdateAvailability
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.updateWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull

internal enum class UpdateState { Idle, Checking, Current, Available, Failed, CannotOpen }

internal fun updateState(availability: Int?): UpdateState = when (availability) {
    UpdateAvailability.UPDATE_NOT_AVAILABLE -> UpdateState.Current
    UpdateAvailability.UPDATE_AVAILABLE,
    UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS -> UpdateState.Available
    else -> UpdateState.Failed
}

private suspend fun checkPlay(context: Context): UpdateState {
    val result = CompletableDeferred<Int?>()
    try {
        AppUpdateManagerFactory.create(context.applicationContext).appUpdateInfo.addOnCompleteListener { task ->
            result.complete(if (task.isSuccessful) task.result.updateAvailability() else null)
        }
    } catch (_: RuntimeException) {
        return UpdateState.Failed
    }
    return updateState(withTimeoutOrNull(15_000L) { result.await() })
}

private fun openPlay(context: Context): Boolean {
    // The test build has its own package suffix. Only the public app has a store listing.
    val url = Uri.parse("https://play.google.com/store/apps/details?id=gg.rooftop.Rooftop")
    return runCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, url).setPackage("com.android.vending"))
    }.recoverCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, url))
    }.isSuccess
}

@Composable
internal fun AboutRooftop(strings: UiStrings, version: String) {
    val words = updateWordsFor(strings)
    var visible by remember { mutableStateOf(false) }
    SettingsRow(icon = Icons.Rounded.Info, title = words.about, onClick = { visible = true })
    if (!visible) return

    val context = LocalContext.current
    val p = LocalRooftopPalette.current
    var state by remember { mutableStateOf(UpdateState.Idle) }
    LaunchedEffect(state) {
        if (state == UpdateState.Checking) state = checkPlay(context)
    }
    val status = when (state) {
        UpdateState.Idle -> null
        UpdateState.Checking -> strings.loading
        UpdateState.Current -> words.current
        UpdateState.Available -> words.available
        UpdateState.Failed -> words.failed
        UpdateState.CannotOpen -> words.cannotOpen
    }
    AlertDialog(
        onDismissRequest = { visible = false },
        containerColor = p.s1,
        title = { Text(words.about, color = p.t1) },
        text = {
            Column {
                Text("Rooftop $version", color = p.t1)
                if (status != null) Text(status, color = p.t2)
                if (state == UpdateState.Available || state == UpdateState.Failed) {
                    TextButton(onClick = { if (!openPlay(context)) state = UpdateState.CannotOpen }) {
                        Text(words.store, color = p.t1)
                    }
                }
            }
        },
        confirmButton = {
            if (state != UpdateState.Available && state != UpdateState.Checking) {
                TextButton(onClick = { state = UpdateState.Checking }) {
                    Text(if (state == UpdateState.Failed || state == UpdateState.CannotOpen) strings.retry else words.check, color = p.t1)
                }
            }
        },
        dismissButton = { TextButton(onClick = { visible = false }) { Text(strings.close, color = p.t2) } },
    )
}
