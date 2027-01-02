package gg.rooftop.Rooftop.ui.screens

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.Login
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Feedback
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.NewReleases
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import gg.rooftop.Rooftop.ui.components.CameraQualityRow
import gg.rooftop.Rooftop.ui.components.rememberBoundedImageRequest
import gg.rooftop.Rooftop.core.model.PresenceStatus
import gg.rooftop.Rooftop.ui.ProfileChange
import gg.rooftop.Rooftop.ui.Soundbox
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.assets.RooftopAssets
import gg.rooftop.Rooftop.ui.i18n.APP_LANGUAGES
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.accountStringsFor
import gg.rooftop.Rooftop.ui.i18n.lookWordsFor
import gg.rooftop.Rooftop.ui.i18n.selfHostWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.voice.CameraQuality

/** The profile tab: one's card, changed in place, then the ways to the other pages. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProfileScreen(
    ui: RooftopUiState,
    frontUrl: String,
    strings: UiStrings,
    onSetPresence: (PresenceStatus) -> Unit,
    onChangeProfile: (ProfileChange, (Boolean) -> Unit) -> Unit,
    onUploadAvatar: (ByteArray, Boolean, (Boolean) -> Unit) -> Unit,
    onSay: (String) -> Unit,
    onOpenLoot: () -> Unit,
    onOpenLook: () -> Unit,
    onSetDefaultSpeaker: (Boolean) -> Unit,
    soundbox: Soundbox,
    onCameraQuality: (CameraQuality) -> Unit,
    onSetAllowVoiceInClips: (Boolean) -> Unit = {},
    onOpenFeedback: () -> Unit,
    onOpenWhatsNew: () -> Unit,
    onOpenAccount: () -> Unit,
    onSignInRooftop: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    val account = accountStringsFor(strings)
    val unopenedCrates = remember(ui.inventory) { ui.inventory?.crates?.count { it.openedAt == null } ?: 0 }

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(p.s0),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "card") {
            if (ui.ownServersOnly) {
                val own = selfHostWordsFor(strings)
                SettingsCardGroup {
                    SettingsRow(icon = Icons.AutoMirrored.Rounded.Login, title = own.signInRooftop, subtitle = own.onlyMine, onClick = onSignInRooftop)
                }
            } else {
                ProfileCard(ui, frontUrl, strings, onSetPresence, onChangeProfile, onUploadAvatar, onSay)
            }
        }

        // Inventory
        if (!ui.ownServersOnly) item {
            SettingsCardGroup {
                SettingsAssetRow(
                    assetUri = RooftopAssets.lootboxUri("closed"),
                    title = strings.lootAndBadges,
                    badge = if (unopenedCrates > 0) "$unopenedCrates" else null,
                    onClick = onOpenLoot,
                )
            }
        }

        // Appearance and language, the sound of calls, the account
        item {
            SettingsCardGroup {
                SettingsRow(
                    icon = Icons.Rounded.Palette,
                    title = lookWordsFor(strings).title,
                    trailingText = APP_LANGUAGES.firstOrNull { it.code == ui.language }?.label ?: ui.language,
                    onClick = onOpenLook,
                )
                HorizontalDivider(color = p.hairline, modifier = Modifier.padding(start = 52.dp))
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.AutoMirrored.Rounded.VolumeUp, contentDescription = null, tint = p.t2, modifier = Modifier.size(22.dp))
                    Spacer(Modifier.width(14.dp))
                    Text(strings.defaultSpeaker, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                    Switch(checked = ui.defaultSpeakerOn, onCheckedChange = onSetDefaultSpeaker)
                }
                HorizontalDivider(color = p.hairline, modifier = Modifier.padding(start = 52.dp))
                SoundboxVolumeRow(soundbox, strings)
                HorizontalDivider(color = p.hairline, modifier = Modifier.padding(start = 52.dp))
                CameraQualityRow(ui.cameraQuality, strings, onCameraQuality)
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Mic, contentDescription = null, tint = p.t2, modifier = Modifier.size(22.dp))
                    Spacer(Modifier.width(14.dp))
                    Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                        Text(strings.allowVoiceInRecordings, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                        Text(strings.allowVoiceInRecordingsHint, color = p.t3, fontSize = 12.sp, lineHeight = 16.sp)
                    }
                    Switch(checked = ui.allowVoiceInClips, onCheckedChange = onSetAllowVoiceInClips)
                }
                if (!ui.ownServersOnly) {
                    HorizontalDivider(color = p.hairline, modifier = Modifier.padding(start = 52.dp))
                    SettingsRow(
                        icon = Icons.Rounded.Lock,
                        title = account.title,
                        subtitle = account.subtitle,
                        onClick = onOpenAccount,
                    )
                }
            }
        }

        // Feedback, What's New
        item {
            SettingsCardGroup {
                SettingsRow(
                    icon = Icons.Rounded.Feedback,
                    iconTint = p.amber,
                    title = strings.feedback,
                    badge = if (ui.feedbackDraft.isNotBlank()) "1" else null,
                    onClick = onOpenFeedback,
                )
                HorizontalDivider(color = p.hairline, modifier = Modifier.padding(start = 52.dp))
                SettingsRow(
                    icon = Icons.Rounded.NewReleases,
                    title = strings.whatsNew,
                    onClick = onOpenWhatsNew,
                )
                HorizontalDivider(color = p.hairline, modifier = Modifier.padding(start = 52.dp))
                AboutRooftop(strings, ui.appVersion)
            }
        }

        // Single integer version always readable bottom-right
        item {
            Text(
                text = "Rooftop ${ui.appVersion}",
                color = p.t3,
                fontSize = 12.sp,
                textAlign = TextAlign.End,
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 12.dp),
            )
        }
    }

}

@Composable
internal fun SettingsCardGroup(content: @Composable () -> Unit) {
    val p = LocalRooftopPalette.current
    Surface(
        color = p.s1,
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier.fillMaxWidth().border(1.dp, p.hairline, RoundedCornerShape(16.dp)),
    ) {
        Column { content() }
    }
}

@Composable
private fun SettingsAssetRow(
    assetUri: String,
    title: String,
    badge: String? = null,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AsyncImage(
            model = rememberBoundedImageRequest(assetUri, maxPx = 128, crossfade = false),
            contentDescription = null,
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(26.dp).clip(RoundedCornerShape(6.dp)),
        )
        Spacer(Modifier.width(12.dp))
        Text(title, color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        if (!badge.isNullOrBlank()) {
            Box(modifier = Modifier.clip(CircleShape).background(p.accent).padding(horizontal = 7.dp, vertical = 2.dp)) {
                Text(badge, color = p.accentInk, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.width(4.dp))
        }
        Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.t3, modifier = Modifier.size(18.dp))
    }
}

@Composable
internal fun SettingsRow(
    icon: ImageVector,
    title: String,
    iconTint: Color? = null,
    titleColor: Color? = null,
    subtitle: String? = null,
    trailingText: String? = null,
    badge: String? = null,
    onClick: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = iconTint ?: p.t2, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(14.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = titleColor ?: p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) Text(subtitle, color = p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (!trailingText.isNullOrBlank()) {
            Text(trailingText, color = p.t3, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.width(4.dp))
        }
        if (!badge.isNullOrBlank()) {
            Box(modifier = Modifier.clip(CircleShape).background(p.accent).padding(horizontal = 7.dp, vertical = 2.dp)) {
                Text(badge, color = p.accentInk, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.width(4.dp))
        }
        Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.t3, modifier = Modifier.size(18.dp))
    }
}

@Composable
fun E2eeVaultCard(
    vaultState: String,
    recoveryKey: String?,
    isFrench: Boolean,
    onUnlockVault: (String, (Boolean, String?) -> Unit) -> Unit,
    onResetVault: ((Boolean, String?) -> Unit) -> Unit,
    onCopyNotice: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val ctx = LocalContext.current
    var revealKey by remember { mutableStateOf(false) }
    var recoveryInput by remember { mutableStateOf("") }
    var vaultError by remember { mutableStateOf<String?>(null) }
    var showResetConfirm by remember { mutableStateOf(false) }

    val stateColor = when (vaultState) {
        "ready" -> p.green
        "locked" -> p.amber
        else -> p.t3
    }
    val stateLabel = when (vaultState) {
        "ready" -> if (isFrench) "Déverrouillé" else "Unlocked"
        "locked" -> if (isFrench) "Verrouillé" else "Locked"
        else -> if (isFrench) "Initialisation…" else "Initializing…"
    }

    Surface(
        color = p.s1,
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier.fillMaxWidth().border(1.dp, p.hairline, RoundedCornerShape(16.dp)),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Rounded.Security, contentDescription = null, tint = p.green, modifier = Modifier.size(20.dp))
                Text(
                    text = if (isFrench) "Coffre de clés E2EE" else "E2EE Key Vault",
                    color = p.t1,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 15.sp,
                    modifier = Modifier.weight(1f),
                )
                Surface(
                    color = stateColor.copy(alpha = 0.16f),
                    shape = RoundedCornerShape(99.dp),
                ) {
                    Text(
                        text = stateLabel,
                        color = stateColor,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
            }

            Text(
                text = if (isFrench) {
                    "Les appels vocaux et vidéo sont chiffrés en post-quantique sur serveurs compatibles (OpenMLS X-Wing). Tes discussions chiffrées optionnelles et salons privés chiffrés utilisent ce coffre zéro-connaissance."
                } else {
                    "Voice and video calls are post-quantum encrypted on compatible servers (OpenMLS X-Wing). Opt-in encrypted DMs and encrypted private channels use this zero-knowledge vault."
                },
                color = p.t3,
                fontSize = 12.sp,
                lineHeight = 16.sp,
            )

            if (!recoveryKey.isNullOrBlank()) {
                Surface(
                    color = p.s2,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                if (isFrench) "Clé de récupération" else "Recovery Key",
                                color = p.t2,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = { revealKey = !revealKey }) {
                                Text(
                                    if (revealKey) (if (isFrench) "Masquer" else "Hide") else (if (isFrench) "Afficher" else "Reveal"),
                                    color = p.accentSoft,
                                    fontSize = 12.sp,
                                )
                            }
                        }
                        Text(
                            text = if (revealKey) recoveryKey else "•••••-•••••-•••••-•••••-•••••-•••••-•••••",
                            color = p.t1,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.sp,
                        )
                        TextButton(onClick = {
                            val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                            val clip = ClipData.newPlainText("Rooftop Recovery Key", recoveryKey).apply {
                                description.extras = PersistableBundle().apply {
                                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                        putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                                    } else {
                                        putBoolean("android.content.extra.IS_SENSITIVE", true)
                                    }
                                }
                            }
                            cm?.setPrimaryClip(clip)
                            onCopyNotice(if (isFrench) "Clé de récupération copiée" else "Recovery key copied")
                        }) {
                            Icon(Icons.Rounded.ContentCopy, contentDescription = null, tint = p.accentSoft, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(
                                if (isFrench) "Copier la clé de récupération" else "Copy recovery key",
                                color = p.accentSoft,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }
            }

            if (vaultState == "locked") {
                OutlinedTextField(
                    value = recoveryInput,
                    onValueChange = { recoveryInput = it },
                    label = { Text(if (isFrench) "Clé de récupération (55 caractères)" else "Recovery key (55 chars)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                vaultError?.let {
                    Text(it, color = p.redHi, fontSize = 12.sp)
                }
                Button(
                    onClick = {
                        vaultError = null
                        onUnlockVault(recoveryInput) { ok, err ->
                            if (ok) recoveryInput = "" else vaultError = err
                        }
                    },
                    enabled = recoveryInput.isNotBlank(),
                    colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = Color.White),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Rounded.Key, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(if (isFrench) "Déverrouiller le coffre" else "Unlock key vault")
                }
            }

            TextButton(onClick = { showResetConfirm = true }) {
                Text(
                    if (isFrench) "Réinitialiser le coffre de clés" else "Reset key vault",
                    color = p.redHi,
                    fontSize = 13.sp,
                )
            }
        }
    }

    if (showResetConfirm) {
        AlertDialog(
            onDismissRequest = { showResetConfirm = false },
            containerColor = p.s1,
            titleContentColor = p.t1,
            title = { Text(if (isFrench) "Réinitialiser le coffre ?" else "Reset key vault?", fontWeight = FontWeight.Bold) },
            text = {
                Text(
                    if (isFrench) "Une nouvelle clé de récupération sera créée pour les prochains messages chiffrés."
                    else "A new recovery key will be created for future encrypted messages.",
                    color = p.t2,
                    fontSize = 14.sp,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showResetConfirm = false
                        onResetVault { ok, err -> if (!ok) vaultError = err }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = p.redHi, contentColor = Color.White),
                ) { Text(if (isFrench) "Réinitialiser" else "Reset") }
            },
            dismissButton = {
                TextButton(onClick = { showResetConfirm = false }) {
                    Text(if (isFrench) "Annuler" else "Cancel", color = p.t2)
                }
            },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun E2eeVaultModalSheet(
    vaultState: String,
    recoveryKey: String?,
    isFrench: Boolean,
    onUnlockVault: (String, (Boolean, String?) -> Unit) -> Unit,
    onResetVault: ((Boolean, String?) -> Unit) -> Unit,
    onCopyNotice: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalRooftopPalette.current
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.s0) {
        Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 28.dp)) {
            E2eeVaultCard(
                vaultState = vaultState,
                recoveryKey = recoveryKey,
                isFrench = isFrench,
                onUnlockVault = onUnlockVault,
                onResetVault = onResetVault,
                onCopyNotice = onCopyNotice,
            )
        }
    }
}
