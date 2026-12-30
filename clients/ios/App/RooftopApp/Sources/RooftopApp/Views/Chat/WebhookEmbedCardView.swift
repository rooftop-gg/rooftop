import SwiftUI

/// Renders structured incoming webhook rich cards (including `#deploys` workflow progress, fields, links, and footers).
public struct WebhookEmbedCardView: View {
    public let embed: WebhookEmbed
    public let webhookColor: String?
    public let serverBase: String?
    public let l10n: L10n

    @Environment(\.rooftopPalette) private var palette

    public init(embed: WebhookEmbed, webhookColor: String? = nil, serverBase: String? = nil, l10n: L10n) {
        self.embed = embed
        self.webhookColor = webhookColor
        self.serverBase = serverBase
        self.l10n = l10n
    }

    private func embedImageURL(_ raw: String?) -> URL? {
        guard let id = WebhookEmbed.safeFileID(raw),
              let base = serverBase, !base.isEmpty else { return nil }
        return RooftopConfig.fileURL(fileID: id, serverBase: base, isHome: false)
    }

    private var accentColor: Color {
        if let wf = embed.workflow {
            return workflowColor(for: wf.state)
        }
        if let rgb = embed.color, (0...0xFFFFFF).contains(rgb) {
            return Color(hex: UInt32(rgb))
        }
        if let hex = webhookColor, let parsed = Color(hexString: hex) {
            return parsed
        }
        return palette.accent
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            headerSection

            if let desc = embed.description?.trimmingCharacters(in: .whitespacesAndNewlines), !desc.isEmpty {
                Text(desc)
                    .font(.ui(.footnote))
                    .foregroundColor(palette.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let wf = embed.workflow {
                workflowSection(wf)
            }

            if let fields = embed.fields, !fields.isEmpty {
                fieldsSection(fields)
            }

            if let footer = embed.footer?.trimmingCharacters(in: .whitespacesAndNewlines), !footer.isEmpty {
                HStack(spacing: 6) {
                    if let authorURL = embedImageURL(embed.authorAvatar) {
                        CachedAsyncImage(url: authorURL, maxPixelSize: 64) { image in
                            image.resizable().scaledToFill()
                        } placeholder: {
                            palette.surfaceElevated
                        }
                        .frame(width: 18, height: 18)
                        .clipShape(Circle())
                        .overlay(Circle().stroke(palette.border, lineWidth: 0.75))
                    } else if embed.workflow != nil {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.icon(size: 10))
                            .foregroundColor(palette.textMuted)
                    }
                    Text(footer)
                        .font(.ui(.caption2))
                        .foregroundColor(palette.textMuted)
                        .lineLimit(2)
                }
            }
        }
        .padding(.leading, 16)
        .padding(.trailing, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .leading) {
            Rectangle()
                .fill(accentColor)
                .frame(width: 4)
        }
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(palette.border, lineWidth: 1)
        )
    }

    @ViewBuilder
    private var headerSection: some View {
        let title = embed.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let safeURL = embed.safeHTTPSURL
        let host = embed.safeDisplayHost
        let thumbURL = embedImageURL(embed.thumbnail)
        if !title.isEmpty || thumbURL != nil || embed.workflow != nil || safeURL != nil {
            HStack(alignment: .center, spacing: 8) {
                if let thumbURL {
                    CachedAsyncImage(url: thumbURL, maxPixelSize: 64) { image in
                        image.resizable().scaledToFill()
                    } placeholder: {
                        palette.surfaceElevated
                    }
                    .frame(width: 22, height: 22)
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .stroke(palette.border, lineWidth: 0.75)
                    )
                }
                VStack(alignment: .leading, spacing: 4) {
                    if !title.isEmpty {
                        Text(title)
                            .font(.ui(.subheadline, .semibold))
                            .foregroundColor(palette.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let wf = embed.workflow {
                        workflowBadge(wf)
                    }
                }
                Spacer(minLength: 4)
                if let safeURL, let host {
                    Link(destination: safeURL) {
                        HStack(spacing: 3) {
                            Text(host)
                                .font(.ui(.caption2, .semibold))
                                .lineLimit(1)
                            Image(systemName: "arrow.up.right")
                                .font(.icon(size: 9, weight: .bold))
                        }
                        .foregroundColor(palette.accent)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(palette.accentSoft, in: Capsule())
                    }
                }
            }
        }
    }

    private func workflowBadge(_ wf: WebhookWorkflow) -> some View {
        let tint = workflowColor(for: wf.state)
        return HStack(spacing: 4) {
            Image(systemName: workflowIcon(for: wf.state))
                .font(.icon(size: 10, weight: .bold))
            Text(workflowPillText(wf))
                .font(.ui(.caption2, .semibold))
                .lineLimit(1)
        }
        .foregroundColor(tint)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(tint.opacity(0.14), in: Capsule())
    }

    @ViewBuilder
    private func workflowSection(_ wf: WebhookWorkflow) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            if !wf.steps.isEmpty {
                // Segmented progress bar across all steps
                HStack(spacing: 3) {
                    ForEach(Array(wf.steps.enumerated()), id: \.offset) { _, step in
                        Capsule()
                            .fill(stepSegmentColor(step.state, workflowState: wf.state))
                            .frame(height: 4)
                    }
                }

                // Compact step rows
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(wf.steps.enumerated()), id: \.offset) { _, step in
                        HStack(spacing: 6) {
                            Image(systemName: stepIcon(for: step.state))
                                .font(.icon(size: 11, weight: .semibold))
                                .foregroundColor(stepIconColor(for: step.state))
                                .frame(width: 14)

                            Text(step.name)
                                .font(.ui(.caption, step.state == "running" || step.state == "failed" ? .semibold : .medium))
                                .foregroundColor(step.state == "skipped" || step.state == "pending" ? palette.textMuted : palette.textPrimary)
                                .lineLimit(1)

                            Spacer(minLength: 4)

                            let meta = stepMetaText(step)
                            if !meta.isEmpty {
                                Text(meta)
                                    .font(.ui(.caption2).monospacedDigit())
                                    .foregroundColor(step.state == "failed" ? palette.dangerText : palette.textMuted)
                                    .lineLimit(1)
                            }
                        }
                    }
                }
            }

            if let err = wf.error?.trimmingCharacters(in: .whitespacesAndNewlines), !err.isEmpty {
                Text(err)
                    .font(.system(.caption2, design: .monospaced))
                    .foregroundColor(palette.dangerText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
                    .background(palette.danger.opacity(0.12), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .stroke(palette.danger.opacity(0.35), lineWidth: 1)
                    )
            }
        }
    }

    private enum FieldRow {
        case single(WebhookEmbedField)
        case pair(WebhookEmbedField, WebhookEmbedField)
    }

    private func groupFields(_ fields: [WebhookEmbedField]) -> [FieldRow] {
        var rows: [FieldRow] = []
        var i = 0
        while i < fields.count {
            let current = fields[i]
            if current.inline == true, i + 1 < fields.count, fields[i + 1].inline == true {
                rows.append(.pair(current, fields[i + 1]))
                i += 2
            } else {
                rows.append(.single(current))
                i += 1
            }
        }
        return rows
    }

    @ViewBuilder
    private func fieldsSection(_ fields: [WebhookEmbedField]) -> some View {
        let rows = groupFields(fields)
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                switch row {
                case .single(let f):
                    fieldItem(f)
                case .pair(let left, let right):
                    HStack(alignment: .top, spacing: 12) {
                        fieldItem(left)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        fieldItem(right)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
    }

    private func fieldItem(_ field: WebhookEmbedField) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if !field.name.isEmpty {
                Text(field.name)
                    .font(.ui(.caption2, .semibold))
                    .foregroundColor(palette.textMuted)
            }
            if !field.value.isEmpty {
                Text(field.value)
                    .font(.ui(.footnote))
                    .foregroundColor(palette.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: - Formatting & Colors

    private func workflowColor(for state: String) -> Color {
        switch state.lowercased() {
        case "passed": return palette.success
        case "failed": return palette.dangerText
        case "cancelled": return palette.warning
        default: return palette.accent
        }
    }

    private func workflowIcon(for state: String) -> String {
        switch state.lowercased() {
        case "passed": return "checkmark.circle.fill"
        case "failed": return "xmark.circle.fill"
        case "cancelled": return "stop.circle.fill"
        default: return "arrow.triangle.2.circlepath"
        }
    }

    private func workflowPillText(_ wf: WebhookWorkflow) -> String {
        let total = wf.steps.reduce(0.0) { $0 + max(0, $1.seconds ?? 0) }
        switch wf.state.lowercased() {
        case "failed":
            if let failed = wf.steps.first(where: { $0.state == "failed" }), !failed.name.isEmpty {
                return "\(l10n.deployFailed) · \(failed.name)"
            }
            return l10n.deployFailed
        case "passed":
            let base = l10n.deployLive
            return total > 0 ? "\(base) · \(Self.formatDuration(total))" : base
        case "cancelled":
            let base = l10n.deployCancelled
            return total > 0 ? "\(base) · \(Self.formatDuration(total))" : base
        default:
            let doneCount = wf.steps.filter { $0.state == "done" }.count
            if let active = wf.steps.first(where: { $0.state == "running" }), !active.name.isEmpty {
                return "\(doneCount)/\(wf.steps.count) · \(active.name)"
            }
            return wf.steps.isEmpty ? l10n.deployRunning : "\(doneCount)/\(wf.steps.count)"
        }
    }

    private func stepSegmentColor(_ state: String, workflowState: String) -> Color {
        switch state.lowercased() {
        case "done":
            return workflowState.lowercased() == "passed" ? palette.success : palette.accent
        case "failed":
            return palette.danger
        case "running":
            return palette.warning
        default:
            return palette.surfaceHighlight
        }
    }

    private func stepIcon(for state: String) -> String {
        switch state.lowercased() {
        case "done": return "checkmark.circle.fill"
        case "failed": return "xmark.circle.fill"
        case "running": return "arrow.triangle.2.circlepath"
        case "skipped": return "minus.circle"
        default: return "circle"
        }
    }

    private func stepIconColor(for state: String) -> Color {
        switch state.lowercased() {
        case "done": return palette.success
        case "failed": return palette.dangerText
        case "running": return palette.warning
        default: return palette.textMuted
        }
    }

    private func stepMetaText(_ step: WebhookWorkflowStep) -> String {
        if step.state == "skipped" {
            return l10n.deployStepSkipped
        }
        if step.state == "running" {
            if let info = step.info, !info.isEmpty { return info }
            return l10n.deployStepRunning
        }
        var parts: [String] = []
        if let info = step.info, !info.isEmpty { parts.append(info) }
        if let sec = step.seconds, sec > 0 { parts.append(Self.formatDuration(sec)) }
        return parts.joined(separator: " · ")
    }

    public static func formatDuration(_ seconds: Double) -> String {
        if seconds < 1 {
            return String(format: "%.1fs", max(0.1, seconds))
        }
        let whole = Int(seconds.rounded())
        if whole < 60 {
            return "\(whole)s"
        }
        let mins = whole / 60
        let rem = whole % 60
        return rem == 0 ? "\(mins)m" : "\(mins)m \(rem)s"
    }
}
