import SwiftUI

/// Canonical server role permission bitmask and hierarchy policy matching `shared/roles.ts`
/// and Android `RolePermissions.kt` (`permsV2 = true`).
public enum RolePerm {
    public static let manageChannels = 1 << 0
    public static let manageRoles = 1 << 1
    public static let createInvite = 1 << 2
    public static let viewModLog = 1 << 3

    public static let sendMessages = 1 << 4
    public static let attachFiles = 1 << 5
    public static let pinMessages = 1 << 6
    public static let manageMessages = 1 << 7

    public static let connectSpeak = 1 << 8
    public static let streamVideo = 1 << 9
    public static let moderateVoice = 1 << 10
    public static let timeoutBan = 1 << 11
    public static let timeout = 1 << 13

    public static let all = manageChannels | manageRoles | createInvite | viewModLog |
        sendMessages | attachFiles | pinMessages | manageMessages |
        connectSpeak | streamVideo | moderateVoice | timeout | timeoutBan

    public static let defaultMember = createInvite | sendMessages | attachFiles | connectSpeak | streamVideo
    public static let defaultTrialMod = defaultMember | viewModLog | pinMessages | manageMessages | moderateVoice | timeout
    public static let defaultMod = defaultTrialMod | timeoutBan | manageChannels

    public static let nameMax = 32
    public static let rolesMax = 32

    public static let swatches: [(String, String)] = [
        ("Uncommon", "#1EFF00"),
        ("Artifact", "#E6CC80"),
        ("Heirloom", "#00CCFF"),
        ("Mythic", "#FF5468"),
        ("Rose", "#F48CBA"),
        ("Ambre", "#FBBF24"),
        ("Jade", "#2EE69C"),
        ("Acier", "#94A3B8"),
    ]

    public enum Group: CaseIterable {
        case voiceMod, text, general
    }

    public struct Spec: Identifiable {
        public let bit: Int
        public let fr: String
        public let en: String
        public let group: Group
        public var id: Int { bit }
    }

    public static let specs: [Spec] = [
        Spec(bit: moderateVoice, fr: "Modérer le vocal (muter, expulser)", en: "Moderate voice (mute, kick)", group: .voiceMod),
        Spec(bit: timeout, fr: "Mettre en pause", en: "Timeout members", group: .voiceMod),
        Spec(bit: timeoutBan, fr: "Exclure et bannir", en: "Kick & ban members", group: .voiceMod),
        Spec(bit: connectSpeak, fr: "Parler en vocal", en: "Connect & speak", group: .voiceMod),
        Spec(bit: streamVideo, fr: "Caméra et partage d'écran", en: "Camera & screen share", group: .voiceMod),
        Spec(bit: sendMessages, fr: "Envoyer des messages", en: "Send messages", group: .text),
        Spec(bit: attachFiles, fr: "Envoyer des fichiers", en: "Attach files", group: .text),
        Spec(bit: pinMessages, fr: "Épingler des messages", en: "Pin messages", group: .text),
        Spec(bit: manageMessages, fr: "Supprimer des messages", en: "Delete messages", group: .text),
        Spec(bit: manageChannels, fr: "Gérer les salons", en: "Manage channels", group: .general),
        Spec(bit: manageRoles, fr: "Gérer les rôles", en: "Manage roles", group: .general),
        Spec(bit: createInvite, fr: "Créer des invitations", en: "Create invites", group: .general),
        Spec(bit: viewModLog, fr: "Voir le journal de modération", en: "View moderation log", group: .general),
    ]

    public static func isServerOwner(_ actor: Member?) -> Bool {
        guard let actor else { return false }
        return actor.admin == true || actor.platformOwner == true || (actor.roleIds?.contains("owner") == true)
    }

    public static func highestRolePosition(actor: Member?, roles: [Role]) -> Int {
        guard let actor else { return -1 }
        if isServerOwner(actor) { return Int.max }
        let byID = Dictionary(uniqueKeysWithValues: roles.map { ($0.id, $0) })
        let held = (actor.roleIds ?? []).compactMap { byID[$0]?.position }.max()
        let defPos = roles.first(where: { $0.isDefault == true })?.position ?? 0
        return held ?? defPos
    }

    public static func actorPermMask(actor: Member?, roles: [Role]) -> Int {
        guard let actor else { return 0 }
        if isServerOwner(actor) { return all }
        let byID = Dictionary(uniqueKeysWithValues: roles.map { ($0.id, $0) })
        var mask = roles.first(where: { $0.isDefault == true })?.perms ?? defaultMember
        for rid in actor.roleIds ?? [] {
            guard let r = byID[rid] else { continue }
            if r.id == "admin" { return all }
            mask |= r.perms
        }
        return mask
    }

    public static func canManage(actor: Member?, target: Role, roles: [Role]) -> Bool {
        guard let actor else { return false }
        if target.id == "owner" { return false }
        if isServerOwner(actor) { return true }
        let held = actorPermMask(actor: actor, roles: roles)
        guard (held & manageRoles) != 0 else { return false }
        if target.id == "admin" { return false }
        return highestRolePosition(actor: actor, roles: roles) > target.position
    }

    public static func canDelete(actor: Member?, target: Role, roles: [Role]) -> Bool {
        target.isSystem != true && canManage(actor: actor, target: target, roles: roles)
    }

    /// Toggles `bit` without clearing unknown permission bits stored by the server.
    public static func toggle(_ currentPerms: Int, bit: Int, turnOn: Bool) -> Int {
        turnOn ? (currentPerms | bit) : (currentPerms & ~bit)
    }

    /// Prevents privilege escalation and self-lockout from `manageRoles`.
    public static func canToggle(
        actor: Member?,
        target: Role?,
        roles: [Role],
        currentPerms: Int,
        bit: Int,
        turnOn: Bool
    ) -> Bool {
        guard let actor else { return false }
        if let target, !canManage(actor: actor, target: target, roles: roles) { return false }
        if isServerOwner(actor) { return true }
        let held = actorPermMask(actor: actor, roles: roles)
        guard (held & manageRoles) != 0 else { return false }
        if turnOn && (held & bit) == 0 { return false }
        if !turnOn, let target, bit == manageRoles, (target.perms & manageRoles) != 0 {
            let nextPerms = toggle(currentPerms, bit: bit, turnOn: false)
            let simulated = roles.map { r -> Role in
                guard r.id == target.id else { return r }
                return Role(
                    id: r.id,
                    name: r.name,
                    color: r.color,
                    badge: r.badge,
                    icon: r.icon,
                    position: r.position,
                    hoist: r.hoist,
                    perms: nextPerms,
                    isDefault: r.isDefault,
                    isSystem: r.isSystem
                )
            }
            if (actorPermMask(actor: actor, roles: simulated) & manageRoles) == 0 { return false }
        }
        return true
    }
}

struct ServerRolesView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var showCreate = false

    private var me: Member? {
        app.members.first(where: { $0.id == app.myMemberID })
    }

    private var sortedRoles: [Role] {
        app.roles.sorted { $0.position > $1.position }
    }

    var body: some View {
        List {
            if sortedRoles.count < RolePerm.rolesMax {
                Section {
                    Button {
                        showCreate = true
                    } label: {
                        Label(app.l10n.t("Créer un rôle", "Create a role"), systemImage: "plus.circle.fill")
                            .foregroundColor(palette.accent)
                            .font(.ui(.body, .semibold))
                    }
                    .listRowBackground(palette.surface)
                }
            }

            Section(app.l10n.t("Rôles du serveur", "Server roles")) {
                ForEach(sortedRoles) { role in
                    let editable = RolePerm.canManage(actor: me, target: role, roles: sortedRoles)
                    let count = RolePerm.specs.filter { (role.perms & $0.bit) != 0 }.count
                    if editable {
                        NavigationLink {
                            RoleEditorView(existing: role)
                        } label: {
                            roleRow(role: role, permCount: count, locked: false)
                        }
                        .listRowBackground(palette.surface)
                    } else {
                        roleRow(role: role, permCount: count, locked: true)
                            .opacity(0.6)
                            .listRowBackground(palette.surface)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .screenGround()
        .navigationTitle(app.l10n.t("Rôles", "Roles"))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showCreate) {
            NavigationStack {
                RoleEditorView(existing: nil)
            }
        }
    }

    private func roleRow(role: Role, permCount: Int, locked: Bool) -> some View {
        HStack(spacing: 12) {
            Circle()
                .fill(Color(hexString: role.color) ?? palette.textMuted)
                .frame(width: 12, height: 12)
            VStack(alignment: .leading, spacing: 2) {
                Text(role.name)
                    .font(.ui(.body, .medium))
                    .foregroundColor(palette.textPrimary)
                Text("\(permCount) \(app.l10n.t("permissions", "permissions"))")
                    .font(.ui(.caption))
                    .foregroundColor(palette.textMuted)
            }
            Spacer()
            if locked {
                Image(systemName: "lock.fill")
                    .font(.system(size: 13))
                    .foregroundColor(palette.textMuted)
            }
        }
    }
}

private struct RoleEditorView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    let existing: Role?

    @State private var name = ""
    @State private var color = RolePerm.swatches.first?.1 ?? "#1EFF00"
    @State private var hoist = true
    @State private var perms = RolePerm.defaultMember
    @State private var initialized = false
    @State private var busy = false
    @State private var errorMessage: String?
    @State private var askDelete = false

    private var me: Member? {
        app.members.first(where: { $0.id == app.myMemberID })
    }

    private var heldMask: Int {
        RolePerm.actorPermMask(actor: me, roles: app.roles)
    }

    private var cleanName: String {
        ServerText.oneLine(name, RolePerm.nameMax)
    }

    var body: some View {
        List {
            if let errorMessage {
                Section {
                    Text(errorMessage)
                        .font(.ui(.footnote))
                        .foregroundColor(palette.danger)
                }
                .listRowBackground(palette.surface)
            }

            Section(app.l10n.t("Identité", "Identity")) {
                TextField(app.l10n.t("Nom du rôle", "Role name"), text: $name)
                    .onChange(of: name) { val in
                        if val.count > RolePerm.nameMax { name = String(val.prefix(RolePerm.nameMax)) }
                    }
                    .disabled(busy)
                    .listRowBackground(palette.surface)

                if existing == nil {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            presetButton(app.l10n.t("Membre", "Member")) {
                                perms = RolePerm.defaultMember & heldMask
                            }
                            presetButton(app.l10n.t("Mod junior", "Trial Mod")) {
                                if name.trimmingCharacters(in: .whitespaces).isEmpty {
                                    name = app.l10n.t("Modérateur junior", "Trial Mod")
                                }
                                color = "#00CCFF"
                                hoist = true
                                perms = RolePerm.defaultTrialMod & heldMask
                            }
                            presetButton(app.l10n.t("Modérateur", "Moderator")) {
                                if name.trimmingCharacters(in: .whitespaces).isEmpty {
                                    name = app.l10n.t("Modérateur", "Moderator")
                                }
                                color = "#2E90FF"
                                hoist = true
                                perms = RolePerm.defaultMod & heldMask
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .listRowBackground(palette.surface)
                }

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(RolePerm.swatches, id: \.1) { _, hex in
                            let selected = color.caseInsensitiveCompare(hex) == .orderedSame
                            Button {
                                color = hex
                            } label: {
                                ZStack {
                                    Circle()
                                        .fill(Color(hexString: hex) ?? palette.accent)
                                        .frame(width: 28, height: 28)
                                        .overlay(
                                            Circle()
                                                .stroke(selected ? palette.textPrimary : Color.clear, lineWidth: 2.5)
                                        )
                                    if selected {
                                        Image(systemName: "checkmark")
                                            .font(.system(size: 12, weight: .bold))
                                            .foregroundColor(.black)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                            .disabled(busy)
                        }
                    }
                    .padding(.vertical, 4)
                }
                .listRowBackground(palette.surface)

                Toggle(app.l10n.t("Afficher séparément", "Display separately"), isOn: $hoist)
                    .disabled(busy)
                    .listRowBackground(palette.surface)
            }

            ForEach(RolePerm.Group.allCases, id: \.self) { group in
                Section(groupTitle(group)) {
                    ForEach(RolePerm.specs.filter { $0.group == group }) { spec in
                        let isOn = (perms & spec.bit) != 0
                        let allowed = !busy && RolePerm.canToggle(
                            actor: me,
                            target: existing,
                            roles: app.roles,
                            currentPerms: perms,
                            bit: spec.bit,
                            turnOn: !isOn
                        )
                        Toggle(
                            app.l10n.t(spec.fr, spec.en),
                            isOn: Binding(
                                get: { (perms & spec.bit) != 0 },
                                set: { next in
                                    if RolePerm.canToggle(actor: me, target: existing, roles: app.roles, currentPerms: perms, bit: spec.bit, turnOn: next) {
                                        perms = RolePerm.toggle(perms, bit: spec.bit, turnOn: next)
                                    }
                                }
                            )
                        )
                        .disabled(!allowed)
                        .listRowBackground(palette.surface)
                    }
                }
            }

            if let existing, RolePerm.canDelete(actor: me, target: existing, roles: app.roles) {
                Section {
                    Button(role: .destructive) {
                        askDelete = true
                    } label: {
                        Label(app.l10n.t("Supprimer ce rôle", "Delete this role"), systemImage: "trash.fill")
                    }
                    .disabled(busy)
                    .listRowBackground(palette.surface)
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .screenGround()
        .navigationTitle(existing?.name ?? app.l10n.t("Nouveau rôle", "New role"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if existing == nil {
                ToolbarItem(placement: .cancellationAction) {
                    Button(app.l10n.cancel) { dismiss() }.disabled(busy)
                }
            }
            ToolbarItem(placement: .confirmationAction) {
                if busy {
                    ProgressView().tint(palette.accent)
                } else {
                    Button(app.l10n.save) { saveRole() }
                        .disabled(cleanName.isEmpty)
                }
            }
        }
        .alert(
            app.l10n.t("Supprimer ce rôle ?", "Delete this role?"),
            isPresented: $askDelete
        ) {
            Button(app.l10n.cancel, role: .cancel) {}
            Button(app.l10n.t("Supprimer", "Delete"), role: .destructive) {
                deleteRole()
            }
        } message: {
            Text(app.l10n.t("Les membres perdront ce rôle et ses permissions immédiatement.", "Members will immediately lose this role and its permissions."))
        }
        .onAppear {
            guard !initialized else { return }
            initialized = true
            if let existing {
                name = existing.name
                color = existing.color
                hoist = existing.hoist
                perms = existing.perms
            } else {
                perms = RolePerm.defaultMember & heldMask
            }
        }
    }

    private func groupTitle(_ group: RolePerm.Group) -> String {
        switch group {
        case .voiceMod: return app.l10n.t("Modération et vocal", "Moderation & voice")
        case .text: return app.l10n.t("Salons texte", "Text channels")
        case .general: return app.l10n.t("Général", "General")
        }
    }

    private func presetButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.ui(.caption, .semibold))
                .foregroundColor(palette.textPrimary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(palette.surfaceElevated, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    private func saveRole() {
        let targetName = cleanName
        guard !targetName.isEmpty else { return }
        let change: ServerChange
        if let existing {
            change = .updateRole(id: existing.id, name: targetName, color: color, hoist: hoist, perms: perms)
        } else {
            change = .createRole(name: targetName, color: color, hoist: hoist, perms: perms, before: Set(app.roles.map(\.id)))
        }
        busy = true
        errorMessage = nil
        Task {
            let err = await app.changeServer(change)
            busy = false
            if let err {
                errorMessage = err
            } else {
                app.showToast(app.l10n.t("Rôle enregistré", "Role saved"))
                dismiss()
            }
        }
    }

    private func deleteRole() {
        guard let existing else { return }
        busy = true
        errorMessage = nil
        Task {
            let err = await app.changeServer(.deleteRole(id: existing.id))
            busy = false
            if let err {
                errorMessage = err
            } else {
                app.showToast(app.l10n.t("Rôle supprimé", "Role deleted"))
                dismiss()
            }
        }
    }
}
