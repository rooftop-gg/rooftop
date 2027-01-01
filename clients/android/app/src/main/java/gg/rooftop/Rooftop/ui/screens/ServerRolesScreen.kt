package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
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
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.DeleteForever
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.Member
import gg.rooftop.Rooftop.core.model.ROLE_NAME_MAX
import gg.rooftop.Rooftop.core.model.ROLE_SWATCHES
import gg.rooftop.Rooftop.core.model.ROLES_MAX
import gg.rooftop.Rooftop.core.model.Role
import gg.rooftop.Rooftop.core.model.RolePerm
import gg.rooftop.Rooftop.core.model.RolePermGroup
import gg.rooftop.Rooftop.core.model.SERVER_ROLE_PERM_SPECS
import gg.rooftop.Rooftop.core.model.ServerChange
import gg.rooftop.Rooftop.core.model.actorPermMask
import gg.rooftop.Rooftop.core.model.canDeleteRole
import gg.rooftop.Rooftop.core.model.canManageRole
import gg.rooftop.Rooftop.core.model.canToggleRolePerm
import gg.rooftop.Rooftop.core.model.oneLine
import gg.rooftop.Rooftop.core.model.toggleRolePerm
import gg.rooftop.Rooftop.ui.ActiveSpaceState
import gg.rooftop.Rooftop.ui.components.DialogButton
import gg.rooftop.Rooftop.ui.components.PageHeader
import gg.rooftop.Rooftop.ui.i18n.FrStrings
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import gg.rooftop.Rooftop.ui.theme.parseHexColor

@Composable
fun ServerRolesScreen(
    space: ActiveSpaceState,
    strings: UiStrings,
    onBack: () -> Unit,
    onChange: (ServerChange, (String?) -> Unit) -> Unit,
    onSay: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val isFr = strings == FrStrings
    val me = space.members.firstOrNull { it.id == space.meMemberId }
    val roles = space.roles.sortedByDescending { it.position }

    var editingRoleId by remember { mutableStateOf<String?>(null) }
    var creating by remember { mutableStateOf(false) }

    val editingRole = editingRoleId?.let { id -> roles.firstOrNull { it.id == id } }
    if (creating || editingRole != null) {
        RoleEditorScreen(
            me = me,
            allRoles = roles,
            existing = editingRole,
            strings = strings,
            isFr = isFr,
            onBack = {
                creating = false
                editingRoleId = null
            },
            onChange = onChange,
            onSay = onSay,
        )
        return
    }

    val canCreate = roles.size < ROLES_MAX
    Column(modifier = Modifier.fillMaxSize().background(p.s0).statusBarsPadding().navigationBarsPadding()) {
        PageHeader(if (isFr) "Rôles" else "Roles", strings.back, onBack) {
            if (canCreate) {
                IconButton(onClick = { creating = true }) {
                    Icon(
                        Icons.Rounded.Add,
                        contentDescription = if (isFr) "Créer un rôle" else "Create role",
                        tint = p.accent,
                    )
                }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 10.dp),
        ) {
            if (canCreate) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(p.s1)
                        .clickable { creating = true }
                        .padding(horizontal = 14.dp, vertical = 13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(12.dp))
                    Text(
                        if (isFr) "Créer un rôle" else "Create a role",
                        color = p.accent,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                Spacer(Modifier.height(14.dp))
            }

            Column(modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.s1)) {
                roles.forEachIndexed { idx, role ->
                    if (idx > 0) HorizontalDivider(color = p.hairline, modifier = Modifier.padding(start = 42.dp))
                    val editable = canManageRole(me, role, roles)
                    val color = parseHexColor(role.color, p.t2)
                    val permCount = SERVER_ROLE_PERM_SPECS.count { (role.perms and it.bit) != 0 }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = editable) { editingRoleId = role.id }
                            .alpha(if (editable) 1f else 0.58f)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(12.dp)
                                .clip(CircleShape)
                                .background(color),
                        )
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                role.name,
                                color = p.t1,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                if (isFr) "$permCount permissions" else "$permCount permissions",
                                color = p.t3,
                                fontSize = 12.sp,
                            )
                        }
                        if (editable) {
                            Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.t3, modifier = Modifier.size(20.dp))
                        } else {
                            Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.t3, modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun RoleEditorScreen(
    me: Member?,
    allRoles: List<Role>,
    existing: Role?,
    strings: UiStrings,
    isFr: Boolean,
    onBack: () -> Unit,
    onChange: (ServerChange, (String?) -> Unit) -> Unit,
    onSay: (String) -> Unit,
) {
    val p = LocalRooftopPalette.current
    val heldMask = remember(me, allRoles) { actorPermMask(me, allRoles) }
    var name by remember(existing?.id) { mutableStateOf(existing?.name.orEmpty()) }
    var color by remember(existing?.id) { mutableStateOf(existing?.color ?: ROLE_SWATCHES.first().second) }
    var hoist by remember(existing?.id) { mutableStateOf(existing?.hoist ?: true) }
    var perms by remember(existing?.id) {
        mutableIntStateOf(existing?.perms ?: (RolePerm.DEFAULT_MEMBER and heldMask))
    }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var askDelete by remember { mutableStateOf(false) }

    val cleanName = oneLine(name, ROLE_NAME_MAX)
    val canSave = !busy && cleanName.isNotEmpty()
    val deletable = existing != null && canDeleteRole(me, existing, allRoles)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(p.s0)
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        PageHeader(
            title = if (existing == null) (if (isFr) "Nouveau rôle" else "New role") else existing.name,
            back = strings.back,
            onBack = { if (!busy) onBack() },
        ) {
            if (busy) {
                CircularProgressIndicator(color = p.accent, strokeWidth = 2.dp, modifier = Modifier.padding(end = 12.dp).size(18.dp))
            } else {
                DialogButton(strings.save, enabled = canSave) {
                    val change: ServerChange = if (existing == null) {
                        ServerChange.CreateRole(
                            name = cleanName,
                            color = color,
                            hoist = hoist,
                            perms = perms,
                            before = allRoles.mapTo(mutableSetOf()) { it.id },
                        )
                    } else {
                        ServerChange.UpdateRole(
                            id = existing.id,
                            name = cleanName,
                            color = color,
                            hoist = hoist,
                            perms = perms,
                        )
                    }
                    busy = true
                    error = null
                    onChange(change) { why ->
                        busy = false
                        if (why == null) {
                            onSay(if (isFr) "Rôle enregistré" else "Role saved")
                            onBack()
                        } else {
                            error = why
                        }
                    }
                }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 10.dp),
        ) {
            error?.let {
                Text(it, color = p.redHi, fontSize = 13.sp, modifier = Modifier.padding(bottom = 10.dp))
            }

            OutlinedTextField(
                value = name,
                onValueChange = { name = it.take(ROLE_NAME_MAX) },
                label = { Text(if (isFr) "Nom du rôle" else "Role name") },
                placeholder = { Text(if (isFr) "Modérateur" else "Moderator") },
                singleLine = true,
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
            )

            if (existing == null) {
                Spacer(Modifier.height(12.dp))
                Text(
                    if (isFr) "MODÈLE RAPIDE" else "QUICK PRESET",
                    color = p.t3,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(bottom = 6.dp),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PresetChip(if (isFr) "Membre" else "Member", !busy) {
                        perms = RolePerm.DEFAULT_MEMBER and heldMask
                    }
                    PresetChip(if (isFr) "Mod junior" else "Trial Mod", !busy) {
                        if (name.isBlank()) name = if (isFr) "Modérateur junior" else "Trial Mod"
                        color = "#00CCFF"
                        hoist = true
                        perms = RolePerm.DEFAULT_TRIAL_MOD and heldMask
                    }
                    PresetChip(if (isFr) "Modérateur" else "Moderator", !busy) {
                        if (name.isBlank()) name = if (isFr) "Modérateur" else "Moderator"
                        color = "#2E90FF"
                        hoist = true
                        perms = RolePerm.DEFAULT_MOD and heldMask
                    }
                }
            }

            Spacer(Modifier.height(16.dp))
            Text(
                if (isFr) "COULEUR" else "COLOR",
                color = p.t3,
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                ROLE_SWATCHES.forEach { (_, hex) ->
                    val selected = color.equals(hex, ignoreCase = true)
                    val swatch = parseHexColor(hex, p.accent)
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(swatch)
                            .border(
                                width = if (selected) 2.5.dp else 1.dp,
                                color = if (selected) p.t1 else p.hairlineStrong,
                                shape = CircleShape,
                            )
                            .clickable(enabled = !busy) { color = hex },
                        contentAlignment = Alignment.Center,
                    ) {
                        if (selected) {
                            Icon(Icons.Rounded.Check, contentDescription = null, tint = Color.Black, modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }

            Spacer(Modifier.height(16.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(p.s1)
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        if (isFr) "Afficher séparément" else "Display separately",
                        color = p.t1,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Medium,
                    )
                    Text(
                        if (isFr) "Regroupe les membres sous ce rôle dans la liste" else "Group members under this role in the list",
                        color = p.t3,
                        fontSize = 12.sp,
                    )
                }
                Switch(checked = hoist, enabled = !busy, onCheckedChange = { hoist = it })
            }

            listOf(
                RolePermGroup.VOICE_MOD to (if (isFr) "MODÉRATION & VOCAL" else "MODERATION & VOICE"),
                RolePermGroup.TEXT to (if (isFr) "SALONS TEXTE" else "TEXT CHANNELS"),
                RolePermGroup.GENERAL to (if (isFr) "GÉNÉRAL" else "GENERAL"),
            ).forEach { (group, heading) ->
                val specs = SERVER_ROLE_PERM_SPECS.filter { it.group == group }
                Spacer(Modifier.height(16.dp))
                Text(
                    heading,
                    color = p.t3,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(start = 4.dp, bottom = 6.dp),
                )
                Column(modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.s1)) {
                    specs.forEachIndexed { idx, spec ->
                        if (idx > 0) HorizontalDivider(color = p.hairline, modifier = Modifier.padding(start = 14.dp))
                        val isOn = (perms and spec.bit) != 0
                        val allowed = !busy && canToggleRolePerm(me, existing, allRoles, perms, spec.bit, !isOn)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .alpha(if (allowed) 1f else 0.5f)
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                if (isFr) spec.fr else spec.en,
                                color = p.t1,
                                fontSize = 14.sp,
                                modifier = Modifier.weight(1f).padding(end = 10.dp),
                            )
                            Switch(
                                checked = isOn,
                                enabled = allowed,
                                onCheckedChange = { next ->
                                    if (canToggleRolePerm(me, existing, allRoles, perms, spec.bit, next)) {
                                        perms = toggleRolePerm(perms, spec.bit, next)
                                    }
                                },
                            )
                        }
                    }
                }
            }

            if (deletable) {
                Spacer(Modifier.height(20.dp))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(p.s1)
                        .clickable(enabled = !busy) { askDelete = true }
                        .padding(horizontal = 14.dp, vertical = 13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.DeleteForever, contentDescription = null, tint = p.redHi, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(12.dp))
                    Text(
                        if (isFr) "Supprimer ce rôle" else "Delete this role",
                        color = p.redHi,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
            Spacer(Modifier.height(28.dp))
        }
    }

    if (askDelete && existing != null) {
        DeleteDialog(
            ask = if (isFr) "Supprimer le rôle « ${existing.name} » ?" else "Delete role \"${existing.name}\"?",
            about = if (isFr) "Les membres perdront ce rôle et ses permissions immédiatement." else "Members will immediately lose this role and its permissions.",
            label = if (isFr) "Supprimer" else "Delete",
            strings = strings,
            onDelete = { done ->
                onChange(ServerChange.DeleteRole(existing.id)) { why ->
                    done(why)
                    if (why == null) {
                        onSay(if (isFr) "Rôle supprimé" else "Role deleted")
                        onBack()
                    }
                }
            },
        ) { askDelete = false }
    }
}

@Composable
private fun PresetChip(label: String, enabled: Boolean, onClick: () -> Unit) {
    val p = LocalRooftopPalette.current
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(p.s2)
            .border(1.dp, p.hairlineStrong, RoundedCornerShape(999.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
    ) {
        Text(label, color = p.t1, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    }
}
