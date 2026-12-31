package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.HostingAccount
import gg.rooftop.Rooftop.core.model.HostingAuthMethods
import gg.rooftop.Rooftop.core.model.HostingSmtpSaveRequest
import gg.rooftop.Rooftop.core.model.HostingSnapshot
import gg.rooftop.Rooftop.ui.components.DialogButton
import gg.rooftop.Rooftop.ui.components.DialogCancel
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.i18n.FrStrings
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette

enum class HostingSubPage { AUTH, ACCOUNTS, HEALTH }

data class HostingActions(
    val fetch: ((Result<HostingSnapshot>) -> Unit) -> Unit,
    val saveAuth: (HostingAuthMethods, (Result<Unit>) -> Unit) -> Unit,
    val saveUploadLimit: (Int, (Result<Unit>) -> Unit) -> Unit,
    val saveSmtp: (HostingSmtpSaveRequest, (Result<Unit>) -> Unit) -> Unit,
    val clearSmtp: ((Result<Unit>) -> Unit) -> Unit,
    val testSmtp: (String, (Result<Unit>) -> Unit) -> Unit,
    val setBan: (String, Boolean, (Result<Unit>) -> Unit) -> Unit,
    val deleteAccount: (String, (Result<Unit>) -> Unit) -> Unit,
)

private fun t(strings: UiStrings, fr: String, en: String): String = if (strings == FrStrings) fr else en

private fun friendlyHostingError(strings: UiStrings, raw: String): String = when (raw.trim()) {
    "no_account_method" -> t(strings, "Garde au moins une méthode de connexion active.", "Keep at least one sign-in method enabled.")
    "not_configured" -> t(strings, "Enregistre le SMTP avant d'envoyer un test.", "Save SMTP before sending a test email.")
    "smtp_test_failed" -> t(strings, "L’envoi de l’e-mail test a échoué. Vérifie tes identifiants SMTP.", "Test email delivery failed. Check your SMTP credentials.")
    "invalid_host" -> t(strings, "Indique un serveur SMTP valide.", "Enter a valid SMTP host.")
    "invalid_port" -> t(strings, "Port SMTP invalide (1 à 65535).", "Invalid SMTP port (1 to 65535).")
    "invalid_from" -> t(strings, "Indique une adresse expéditrice valide.", "Enter a valid sender email address.")
    "invalid_to" -> t(strings, "Indique une adresse destinataire valide.", "Enter a valid recipient email.")
    "self_action" -> t(strings, "Impossible sur ton propre compte.", "Cannot perform this action on your own account.")
    "protected_owner" -> t(strings, "Le compte propriétaire est protégé.", "The owner account is protected.")
    "invalid_upload_limit" -> t(strings, "Limite invalide (1 à 10 240 Mo).", "Invalid limit (1 to 10,240 MB).")
    "owner_required", "forbidden" -> t(strings, "Réservé au propriétaire de ce VPS.", "Owner access required on this VPS.")
    "unauthorized" -> t(strings, "Session expirée : reconnecte-toi au serveur.", "Session expired: reconnect to this server.")
    else -> raw
}

@Composable
internal fun HostingSettingsSubScreen(
    page: HostingSubPage,
    strings: UiStrings,
    actions: HostingActions,
    onBack: () -> Unit,
    onSay: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val clipboard = LocalClipboardManager.current

    var snapshot by remember { mutableStateOf<HostingSnapshot?>(null) }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<Pair<Boolean, String>?>(null) }

    var smtpHost by remember { mutableStateOf("") }
    var smtpPort by remember { mutableStateOf("587") }
    var smtpSecurity by remember { mutableStateOf("starttls") }
    var smtpFrom by remember { mutableStateOf("") }
    var smtpUser by remember { mutableStateOf("") }
    var smtpPass by remember { mutableStateOf("") }
    var smtpShowPass by remember { mutableStateOf(false) }
    var smtpExpanded by remember { mutableStateOf(false) }
    var smtpTestTo by remember { mutableStateOf("") }
    var uploadLimitMb by remember { mutableStateOf("500") }

    var searchQuery by remember { mutableStateOf("") }
    var pendingDelete by remember { mutableStateOf<HostingAccount?>(null) }

    fun reload() {
        loading = true
        error = null
        actions.fetch { res ->
            loading = false
            res.onSuccess { snap ->
                snapshot = snap
                smtpHost = snap.smtp.host
                smtpPort = if (snap.smtp.port > 0) snap.smtp.port.toString() else "587"
                smtpSecurity = when {
                    snap.smtp.secure -> "tls"
                    snap.smtp.requireTLS == true -> "starttls"
                    snap.smtp.requireTLS == false || snap.smtp.port == 25 -> "plain"
                    else -> "starttls"
                }
                smtpFrom = snap.smtp.from
                smtpUser = snap.smtp.user
                smtpPass = ""
                uploadLimitMb = (snap.uploadLimit?.maxMb ?: 500).toString()
            }.onFailure { err ->
                error = friendlyHostingError(strings, err.message.orEmpty())
            }
        }
    }

    LaunchedEffect(Unit) { reload() }

    val title = when (page) {
        HostingSubPage.AUTH -> t(strings, "Connexion & SMTP", "Login & SMTP")
        HostingSubPage.ACCOUNTS -> t(strings, "Comptes locaux", "Local accounts")
        HostingSubPage.HEALTH -> t(strings, "Santé & mise à jour", "Health & update")
    }

    Column(modifier = Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding()) {
        PageHeader(title, strings.back, onBack) {
            if (loading || busy) {
                CircularProgressIndicator(color = p.accent, strokeWidth = 2.dp, modifier = Modifier.padding(end = 12.dp).size(18.dp))
            } else {
                IconButton(onClick = { reload() }) {
                    Icon(Icons.Rounded.Refresh, contentDescription = null, tint = p.t2)
                }
            }
        }

        val hostingScrollState = key(page) { rememberScrollState() }
        Column(modifier = Modifier.fillMaxSize().verticalScroll(hostingScrollState).padding(horizontal = 16.dp, vertical = 6.dp)) {
            notice?.let { (isErr, msg) ->
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 10.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(if (isErr) p.red.copy(alpha = 0.16f) else p.green.copy(alpha = 0.16f))
                        .padding(12.dp),
                ) {
                    Text(msg, color = if (isErr) p.redHi else p.green, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }

            val snap = snapshot
            if (snap == null) {
                if (error != null) {
                    Part(t(strings, "Erreur", "Error")) {
                        Text(error!!, color = p.redHi, fontSize = 14.sp, modifier = Modifier.padding(14.dp))
                        Rule()
                        IconRow(Icons.Rounded.Refresh, t(strings, "Réessayer", "Retry")) { reload() }
                    }
                } else {
                    Box(modifier = Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = p.accent)
                    }
                }
            } else when (page) {
                HostingSubPage.AUTH -> {
                    fun updateAuth(next: HostingAuthMethods) {
                        if (!next.emailPassword && !next.emailCode) {
                            notice = true to t(strings, "Garde au moins une méthode de connexion active.", "Keep at least one sign-in method enabled.")
                            return
                        }
                        busy = true
                        notice = null
                        actions.saveAuth(next) { res ->
                            busy = false
                            res.onSuccess {
                                notice = false to t(strings, "Méthodes de connexion enregistrées.", "Sign-in methods saved.")
                                reload()
                            }.onFailure { err ->
                                notice = true to friendlyHostingError(strings, err.message.orEmpty())
                            }
                        }
                    }

                    Part(t(strings, "Méthodes de connexion", "Sign-in methods")) {
                        Line(
                            t(strings, "E-mail + mot de passe", "Email + password"),
                            t(strings, "Fonctionne sans serveur SMTP.", "Works with zero SMTP."),
                        ) {
                            Switch(
                                checked = snap.authMethods.emailPassword,
                                enabled = !busy,
                                onCheckedChange = { updateAuth(snap.authMethods.copy(emailPassword = it)) },
                                modifier = Modifier.padding(end = 8.dp),
                            )
                        }
                        Rule()
                        Line(
                            t(strings, "Code par e-mail (6 chiffres)", "Email + 6-digit code"),
                            if (snap.smtp.configured) t(strings, "Envoie un code via ton SMTP.", "Sends a code via your SMTP.")
                            else t(strings, "Optionnel. Configure un SMTP ci-dessous.", "Optional. Configure SMTP below."),
                        ) {
                            Switch(
                                checked = snap.authMethods.emailCode,
                                enabled = !busy,
                                onCheckedChange = { updateAuth(snap.authMethods.copy(emailCode = it)) },
                                modifier = Modifier.padding(end = 8.dp),
                            )
                        }
                        Rule()
                        Line(
                            t(strings, "Clé d'accès (Passkey)", "Passkey"),
                            t(strings, "Connexion sans mot de passe.", "Passwordless sign-in."),
                        ) {
                            Switch(
                                checked = snap.authMethods.passkey,
                                enabled = !busy,
                                onCheckedChange = { updateAuth(snap.authMethods.copy(passkey = it)) },
                                modifier = Modifier.padding(end = 8.dp),
                            )
                        }
                    }

                    Part(
                        if (snap.smtp.configured) t(strings, "Serveur SMTP sortant", "Outgoing SMTP")
                        else t(strings, "Serveur SMTP (optionnel)", "Outgoing SMTP (optional)"),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (!snap.smtp.configured && !smtpExpanded) {
                                Text(
                                    t(
                                        strings,
                                        "Facultatif. Utile uniquement pour la connexion par code à 6 chiffres. Les mots de passe fonctionnent sans SMTP.",
                                        "Optional. Only needed for 6-digit email sign-in codes. Password sign-in works with zero SMTP.",
                                    ),
                                    color = p.t3,
                                    fontSize = 13.sp,
                                )
                                Act(t(strings, "Configurer un SMTP", "Configure SMTP"), !busy) {
                                    smtpExpanded = true
                                }
                            } else {
                            OutlinedTextField(
                                value = smtpHost,
                                onValueChange = { smtpHost = it },
                                label = { Text(t(strings, "Hôte SMTP", "SMTP host")) },
                                placeholder = { Text("smtp.resend.com") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            OutlinedTextField(
                                value = smtpPort,
                                onValueChange = { smtpPort = it.filter(Char::isDigit).take(5) },
                                label = { Text(t(strings, "Port", "Port")) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                listOf("starttls" to "STARTTLS", "tls" to "TLS", "plain" to t(strings, "Aucun", "Plain")).forEach { (id, lbl) ->
                                    val selected = smtpSecurity == id
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(if (selected) p.accent.copy(alpha = 0.24f) else p.s2)
                                            .clickable { smtpSecurity = id }
                                            .padding(vertical = 8.dp),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(lbl, color = if (selected) p.t1 else p.t3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                            OutlinedTextField(
                                value = smtpFrom,
                                onValueChange = { smtpFrom = it },
                                label = { Text(t(strings, "Adresse expéditrice", "From address")) },
                                placeholder = { Text("Rooftop <noreply@example.com>") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            OutlinedTextField(
                                value = smtpUser,
                                onValueChange = { smtpUser = it },
                                label = { Text(t(strings, "Utilisateur SMTP", "SMTP username")) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            OutlinedTextField(
                                value = smtpPass,
                                onValueChange = { smtpPass = it },
                                label = {
                                    Text(
                                        if (snap.smtp.hasPass) t(strings, "Mot de passe (enregistré)", "Password (saved)")
                                        else t(strings, "Mot de passe SMTP", "SMTP password"),
                                    )
                                },
                                visualTransformation = if (smtpShowPass) VisualTransformation.None else PasswordVisualTransformation(),
                                trailingIcon = {
                                    Text(
                                        if (smtpShowPass) t(strings, "Masquer", "Hide") else t(strings, "Voir", "Show"),
                                        color = p.accent,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.clickable { smtpShowPass = !smtpShowPass }.padding(horizontal = 8.dp),
                                    )
                                },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Act(t(strings, "Enregistrer le SMTP", "Save SMTP"), !busy) {
                                    busy = true
                                    notice = null
                                    actions.saveSmtp(
                                        HostingSmtpSaveRequest(
                                            host = smtpHost.trim(),
                                            port = smtpPort.toIntOrNull() ?: 587,
                                            secure = smtpSecurity == "tls",
                                            requireTLS = smtpSecurity == "starttls",
                                            user = smtpUser.trim(),
                                            pass = smtpPass,
                                            clearPass = false,
                                            from = smtpFrom.trim(),
                                        ),
                                    ) { res ->
                                        busy = false
                                        res.onSuccess {
                                            notice = false to t(strings, "Configuration SMTP enregistrée.", "SMTP settings saved.")
                                            reload()
                                        }.onFailure { err ->
                                            notice = true to friendlyHostingError(strings, err.message.orEmpty())
                                        }
                                    }
                                }
                                if (snap.smtp.configured) {
                                    Act(t(strings, "Effacer", "Clear"), !busy) {
                                        busy = true
                                        notice = null
                                        actions.clearSmtp { res ->
                                            busy = false
                                            res.onSuccess {
                                                smtpExpanded = false
                                                notice = false to t(strings, "Configuration SMTP effacée.", "SMTP settings cleared.")
                                                reload()
                                            }.onFailure { err ->
                                                notice = true to friendlyHostingError(strings, err.message.orEmpty())
                                            }
                                        }
                                    }
                                } else {
                                    Act(t(strings, "Masquer", "Hide"), !busy) {
                                        smtpExpanded = false
                                    }
                                }
                            }
                            if (snap.smtp.configured) {
                                OutlinedTextField(
                                    value = smtpTestTo,
                                    onValueChange = { smtpTestTo = it },
                                    label = { Text(t(strings, "Envoyer un test à", "Send test email to")) },
                                    placeholder = { Text("you@example.com") },
                                    singleLine = true,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Act(t(strings, "Envoyer le test", "Send test"), !busy) {
                                    busy = true
                                    notice = null
                                    actions.testSmtp(smtpTestTo.trim()) { res ->
                                        busy = false
                                        res.onSuccess {
                                            notice = false to "${t(strings, "E-mail de test envoyé à", "Test email sent to")} ${smtpTestTo.trim()}"
                                        }.onFailure { err ->
                                            notice = true to friendlyHostingError(strings, err.message.orEmpty())
                                        }
                                    }
                                }
                            }
                            }
                        }
                    }
                }

                HostingSubPage.ACCOUNTS -> {
                    OutlinedTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        placeholder = { Text(t(strings, "Rechercher par pseudo ou e-mail…", "Search by name or email…")) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
                    )
                    val q = searchQuery.trim().lowercase()
                    val list = snap.accounts.filter {
                        q.isEmpty() || it.name.lowercase().contains(q) || it.email.lowercase().contains(q)
                    }
                    Part("${t(strings, "Comptes sur ce VPS", "Accounts on this VPS")} (${snap.accounts.size})") {
                        if (list.isEmpty()) {
                            Text(
                                t(strings, "Aucun compte trouvé.", "No accounts found."),
                                color = p.t3,
                                fontSize = 14.sp,
                                modifier = Modifier.padding(14.dp),
                            )
                        }
                        list.forEachIndexed { i, acct ->
                            if (i > 0) Rule()
                            Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text(
                                        acct.name.ifBlank { acct.email },
                                        color = p.t1,
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    if (acct.role == "owner") Pill(t(strings, "Propriétaire", "Owner"), p.accent.copy(alpha = 0.2f), p.accentSoft)
                                    if (acct.online) Pill(t(strings, "En ligne", "Online"), p.green.copy(alpha = 0.18f), p.green)
                                    if (acct.banned) Pill(t(strings, "Banni", "Banned"), p.red.copy(alpha = 0.2f), p.redHi)
                                }
                                Text(acct.email, color = p.t3, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                if (acct.role != "owner") {
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Act(
                                            if (acct.banned) t(strings, "Débannir", "Unban") else t(strings, "Bannir", "Ban"),
                                            !busy,
                                        ) {
                                            busy = true
                                            notice = null
                                            actions.setBan(acct.id, !acct.banned) { res ->
                                                busy = false
                                                res.onSuccess {
                                                    notice = false to (if (!acct.banned) t(strings, "Compte banni.", "Account banned.") else t(strings, "Bannissement levé.", "Ban lifted."))
                                                    reload()
                                                }.onFailure { err ->
                                                    notice = true to friendlyHostingError(strings, err.message.orEmpty())
                                                }
                                            }
                                        }
                                        Act(t(strings, "Supprimer", "Delete"), !busy) { pendingDelete = acct }
                                    }
                                }
                            }
                        }
                    }
                }

                HostingSubPage.HEALTH -> {
                    val h = snap.health
                    Part(t(strings, "État du conteneur", "Container status")) {
                        Row(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(p.green))
                            Spacer(Modifier.width(8.dp))
                            Text(t(strings, "Serveur en ligne", "Server online"), color = p.t1, fontSize = 15.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                            Text("v${snap.version}", color = p.t3, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                        Rule()
                        ValueRow(t(strings, "En ligne", "Online"), "${h.online}", onClick = null)
                        Rule()
                        ValueRow(t(strings, "En vocal", "In voice"), "${h.voice}", onClick = null)
                        Rule()
                        ValueRow(t(strings, "Comptes locaux", "Local accounts"), "${h.accounts}", onClick = null)
                        Rule()
                        ValueRow(t(strings, "Moteur vocal", "Voice engine"), if (h.voiceReady) "OK" else t(strings, "Hors ligne", "Offline"), onClick = null)
                    }
                    Part(t(strings, "Taille max par fichier", "Max upload size")) {
                        Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                listOf(100, 500, 1024, 2048).forEach { preset ->
                                    val label = if (preset >= 1024) "${preset / 1024} GB" else "$preset MB"
                                    Act(label, !busy) { uploadLimitMb = preset.toString() }
                                }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                OutlinedTextField(
                                    value = uploadLimitMb,
                                    onValueChange = { uploadLimitMb = it.filter(Char::isDigit).take(5) },
                                    singleLine = true,
                                    label = { Text(t(strings, "Taille max en Mo", "Max size in MB")) },
                                    modifier = Modifier.weight(1f),
                                )
                                Act(t(strings, "Enregistrer", "Save"), !busy) {
                                    val maxMb = uploadLimitMb.trim().toIntOrNull()
                                    if (maxMb == null || maxMb !in 1..10_240) {
                                        notice = true to friendlyHostingError(strings, "invalid_upload_limit")
                                    } else {
                                        busy = true
                                        notice = null
                                        actions.saveUploadLimit(maxMb) { res ->
                                            busy = false
                                            res.onSuccess {
                                                notice = false to t(strings, "Limite de fichier mise à jour.", "Upload limit updated.")
                                                reload()
                                            }.onFailure { err ->
                                                notice = true to friendlyHostingError(strings, err.message.orEmpty())
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Part(t(strings, "Adresse & mise à jour Docker", "Address & Docker update")) {
                        CopyBlock(t(strings, "Adresse du serveur", "Server URL"), snap.url) {
                            clipboard.setText(AnnotatedString(snap.url))
                            onSay(t(strings, "Copié", "Copied"))
                        }
                        Rule()
                        CopyBlock(t(strings, "Commande de mise à jour", "Update command"), snap.upgradeCommand) {
                            clipboard.setText(AnnotatedString(snap.upgradeCommand))
                            onSay(t(strings, "Copié", "Copied"))
                        }
                    }
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }

    pendingDelete?.let { target ->
        AlertDialog(
            onDismissRequest = { if (!busy) pendingDelete = null },
            containerColor = p.s1,
            titleContentColor = p.t1,
            title = { Text(t(strings, "Supprimer ce compte ?", "Delete this account?"), fontWeight = FontWeight.Bold) },
            text = {
                Text(
                    t(
                        strings,
                        "Supprime définitivement ce compte local de ton VPS et révoque toutes ses sessions.",
                        "Permanently removes this local account from your VPS and revokes all of its sessions.",
                    ),
                    color = p.t2,
                    fontSize = 13.sp,
                )
            },
            confirmButton = {
                DialogButton(t(strings, "Supprimer", "Delete"), enabled = !busy, danger = true, strong = true) {
                    busy = true
                    notice = null
                    actions.deleteAccount(target.id) { res ->
                        busy = false
                        pendingDelete = null
                        res.onSuccess {
                            notice = false to t(strings, "Compte supprimé de ce VPS.", "Account deleted from this VPS.")
                            reload()
                        }.onFailure { err ->
                            notice = true to friendlyHostingError(strings, err.message.orEmpty())
                        }
                    }
                }
            },
            dismissButton = { DialogCancel(strings.cancel, enabled = !busy) { pendingDelete = null } },
        )
    }
}

@Composable
private fun Pill(label: String, bg: androidx.compose.ui.graphics.Color, fg: androidx.compose.ui.graphics.Color) {
    Box(
        modifier = Modifier
            .clip(CircleShape)
            .background(bg)
            .padding(horizontal = 7.dp, vertical = 2.dp),
    ) {
        Text(label, color = fg, fontSize = 10.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun CopyBlock(title: String, value: String, onCopy: () -> Unit) {
    val p = LocalRooftopPalette.current
    Column(modifier = Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, color = p.t3, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            Icon(
                Icons.Rounded.ContentCopy,
                contentDescription = null,
                tint = p.accent,
                modifier = Modifier.size(18.dp).clickable(onClick = onCopy),
            )
        }
        Text(value, color = p.t1, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
    }
}
