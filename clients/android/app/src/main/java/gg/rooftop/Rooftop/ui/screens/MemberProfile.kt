package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import gg.rooftop.Rooftop.BuildConfig
import gg.rooftop.Rooftop.core.model.InventorySnapshot
import gg.rooftop.Rooftop.core.model.MediaUrls
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.core.model.isLocalTestAddress
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.components.AvatarView
import gg.rooftop.Rooftop.ui.components.RooftopBadgeIcon
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import java.net.URI

// Only an official server can attest to an account. A nickname or persona is never a request target.
internal fun verifiedHandle(base: String, member: Member): String? {
    if (!member.player || member.bot) return null
    val uri = runCatching { URI(base) }.getOrNull() ?: return null
    val host = uri.host?.lowercase() ?: return null
    val ours = uri.scheme == "https" && uri.userInfo == null && (host == "rooftop.gg" || host.endsWith(".rooftop.gg"))
    if (!ours && !(BuildConfig.DEBUG && isLocalTestAddress(base))) return null
    return member.accountHandle?.trim()?.takeIf { it.isNotEmpty() }
}

/** Canonical collectible badge IDs visible on a member's profile (matching iOS/Web/Desktop parity). */
internal fun memberProfileBadges(
    member: Member,
    isSelf: Boolean = false,
    inventory: InventorySnapshot? = null,
): List<String> {
    val seen = LinkedHashSet<String>()
    if (member.early26) seen.add("early26")
    if (member.o4b) seen.add("o4b")
    if (member.werewolf) seen.add("werewolf")
    if (isSelf) {
        inventory?.badges.orEmpty()
            .asSequence()
            .filter { it.equipped && it.id.isNotBlank() }
            .forEach { seen.add(it.id) }
    }
    return seen.toList()
}

/** Human-readable badge label for profile pills. */
internal fun memberBadgeLabel(badgeId: String): String = when (badgeId) {
    "early26" -> "Early '26"
    "o4b" -> "Out 4 Blood"
    "werewolf" -> "Werewolf"
    else -> badgeId.uppercase()
}

/** Non-default roles assigned to a member, ordered highest rank first. */
internal fun memberProfileRoles(member: Member, roles: List<Role>): List<Role> {
    if (member.roleIds.isEmpty() || roles.isEmpty()) return emptyList()
    val assigned = member.roleIds.toSet()
    return roles
        .asSequence()
        .filter { !it.isDefault && it.id in assigned }
        .sortedByDescending { it.position }
        .toList()
}

@Composable
internal fun ServerMembers(ui: RooftopUiState, strings: UiStrings, select: (String) -> Unit, close: () -> Unit) {
    val space = ui.activeSpace
    AlertDialog(
        onDismissRequest = close,
        title = { Text(strings.members) },
        text = {
            LazyColumn(Modifier.heightIn(max = 400.dp)) {
                items(space.members.filterNot { it.left }, key = { it.id }) { member ->
                    Row(
                        Modifier.fillMaxWidth().clickable { select(member.id) }.padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        AvatarView(name = member.name, imageUrl = MediaUrls.fileUrl(space.baseUrl, false, member.avatar), size = 36.dp)
                        Spacer(Modifier.width(10.dp))
                        Text(member.name, maxLines = 1, modifier = Modifier.weight(1f))
                        val rowBadges = memberProfileBadges(member)
                        if (rowBadges.isNotEmpty()) {
                            Spacer(Modifier.width(6.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                                rowBadges.forEach { badgeId ->
                                    RooftopBadgeIcon(badgeId = badgeId, size = 16.dp, animated = false)
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = close) { Text(strings.close) } },
    )
}
