import ActivityKit
import RooftopWidgetShared
import SwiftUI
import WidgetKit

// MARK: - Palette

/// The dark colours of shared/design/tokens.json: a widget keeps them whatever the theme of the app. shared/design.test.ts holds them.
private enum WidgetTheme {
    static let bg = token(0x111216)
    static let surface = token(0x21222A)
    static let textPrimary = token(0xE8E9EF)
    static let textMuted = token(0xA6A9B8)
    static let accent = token(0x6554FA)
    static let live = token(0x34E58C)
    static let warning = token(0xFFB830)
    static let danger = token(0xD63042)

    private static func token(_ hex: UInt32) -> Color {
        Color(red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

private extension View {
    @ViewBuilder
    func rooftopWidgetBackground() -> some View {
        if #available(iOS 17.0, *) {
            containerBackground(for: .widget) {
                WidgetTheme.bg
            }
        } else {
            background(WidgetTheme.bg)
        }
    }
}

// MARK: - Home & Lock Screen Status Widget

private struct RooftopLiveEntry: TimelineEntry {
    let date: Date
    let snapshot: RooftopWidgetSnapshot
}

private struct RooftopLiveProvider: TimelineProvider {
    func placeholder(in context: Context) -> RooftopLiveEntry {
        RooftopLiveEntry(
            date: Date(),
            snapshot: RooftopWidgetSnapshot(signedIn: false, myName: "", unreadCount: 0, onlineFriends: [], liveRooms: [])
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (RooftopLiveEntry) -> Void) {
        completion(RooftopLiveEntry(date: Date(), snapshot: WidgetSnapshotStore.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<RooftopLiveEntry>) -> Void) {
        let now = Date()
        let entry = RooftopLiveEntry(date: now, snapshot: WidgetSnapshotStore.load())
        let refresh = Calendar.current.date(byAdding: .minute, value: 15, to: now) ?? now.addingTimeInterval(900)
        completion(Timeline(entries: [entry], policy: .after(refresh)))
    }
}

private struct RooftopLiveWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: RooftopLiveEntry

    private var snap: RooftopWidgetSnapshot { entry.snapshot }
    private var words: WidgetWords { .current }

    var body: some View {
        surface.environment(\.layoutDirection, words.lang.isRTL ? .rightToLeft : .leftToRight)
    }

    @ViewBuilder
    private var surface: some View {
        switch family {
        case .accessoryCircular:
            accessoryCircularView
        case .accessoryRectangular:
            accessoryRectangularView
        case .accessoryInline:
            accessoryInlineView
        case .systemSmall:
            smallHomeView
        default:
            mediumHomeView
        }
    }

    // MARK: Lock Screen Widgets

    private var accessoryCircularView: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 1) {
                Image(systemName: snap.liveRooms.isEmpty ? "bubble.left.and.bubble.right.fill" : "waveform")
                    .font(.icon(size: 15, weight: .bold))
                Text(snap.unreadCount > 0 ? "\(min(snap.unreadCount, 99))" : "\(snap.onlineFriends.count)")
                    .font(.ui(size: 13, weight: .bold))
                    .monospacedDigit()
            }
        }
        .widgetURL(URL(string: "rooftop://tab/home"))
    }

    private var accessoryRectangularView: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Image(systemName: snap.liveRooms.isEmpty ? "person.2.fill" : "waveform")
                    .font(.icon(.caption2, .bold))
                Text("Rooftop")
                    .font(.ui(.caption, .bold))
                if snap.unreadCount > 0 {
                    Text("· \(snap.unreadCount)")
                        .font(.ui(.caption2, .bold))
                        .monospacedDigit()
                }
            }
            if !snap.signedIn {
                Text(words.signIn)
                    .font(.ui(.caption2))
                    .foregroundStyle(.secondary)
            } else if let live = snap.liveRooms.first {
                Text(live.channelName)
                    .font(.ui(.caption, .semibold))
                    .lineLimit(1)
                Text("\(live.serverName) · \(live.memberNames.count)")
                    .font(.ui(.caption2))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else if !snap.onlineFriends.isEmpty {
                Text(snap.onlineFriends.prefix(2).map(\.name).joined(separator: ", "))
                    .font(.ui(.caption2))
                    .lineLimit(2)
            } else {
                Text(words.quiet)
                    .font(.ui(.caption2))
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetURL(primaryDestinationURL)
    }

    private var accessoryInlineView: some View {
        Group {
            if let live = snap.liveRooms.first {
                Label("\(live.channelName) (\(live.memberNames.count))", systemImage: "waveform")
            } else if snap.unreadCount > 0 {
                Label("Rooftop · \(snap.unreadCount)", systemImage: "bubble.left.fill")
            } else {
                Label("Rooftop · \(snap.onlineFriends.count)", systemImage: "person.2.fill")
            }
        }
        .widgetURL(primaryDestinationURL)
    }

    // MARK: Home Screen Small

    private var smallHomeView: some View {
        VStack(alignment: .leading, spacing: 8) {
            headerRow
            Spacer(minLength: 2)
            if !snap.signedIn {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Rooftop")
                        .font(.ui(.subheadline, .bold))
                        .foregroundStyle(WidgetTheme.textPrimary)
                    Text(words.signIn)
                        .font(.ui(.caption))
                        .foregroundStyle(WidgetTheme.textMuted)
                }
            } else if let room = snap.liveRooms.first {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(WidgetTheme.live)
                            .frame(width: 7, height: 7)
                        Text(words.title(words.inVoice))
                            .font(.ui(size: 10, weight: .heavy))
                            .foregroundStyle(WidgetTheme.live)
                    }
                    Text(room.channelName)
                        .font(.ui(.subheadline, .bold))
                        .foregroundStyle(WidgetTheme.textPrimary)
                        .lineLimit(1)
                    Text(room.memberNames.prefix(3).joined(separator: ", "))
                        .font(.ui(.caption2))
                        .foregroundStyle(WidgetTheme.textMuted)
                        .lineLimit(2)
                }
            } else if !snap.onlineFriends.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(snap.onlineFriends.prefix(3)) { friend in
                        HStack(spacing: 6) {
                            Circle()
                                .fill(statusColor(friend.status))
                                .frame(width: 7, height: 7)
                            Text(friend.name)
                                .font(.ui(.caption, .semibold))
                                .foregroundStyle(WidgetTheme.textPrimary)
                                .lineLimit(1)
                        }
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 3) {
                    Text(words.quiet)
                        .font(.ui(.subheadline, .semibold))
                        .foregroundStyle(WidgetTheme.textPrimary)
                    Text(words.open)
                        .font(.ui(.caption))
                        .foregroundStyle(WidgetTheme.textMuted)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .rooftopWidgetBackground()
        .widgetURL(primaryDestinationURL)
    }

    // MARK: Home Screen Medium

    private var mediumHomeView: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerRow
            if !snap.signedIn {
                Spacer(minLength: 0)
                HStack(spacing: 10) {
                    Image(systemName: "waveform.circle.fill")
                        .font(.icon(.title2))
                        .foregroundStyle(WidgetTheme.accent)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(words.open)
                            .font(.ui(.subheadline, .bold))
                            .foregroundStyle(WidgetTheme.textPrimary)
                        Text(words.what)
                            .font(.ui(.caption))
                            .foregroundStyle(WidgetTheme.textMuted)
                    }
                }
                Spacer(minLength: 0)
            } else {
                HStack(alignment: .top, spacing: 12) {
                    // Left column: Live voice rooms
                    VStack(alignment: .leading, spacing: 6) {
                        Text(words.title(words.inVoice))
                            .font(.ui(size: 10, weight: .bold))
                            .foregroundStyle(WidgetTheme.textMuted)
                        if snap.liveRooms.isEmpty {
                            Text(words.nobodyInVoice)
                                .font(.ui(.caption))
                                .foregroundStyle(WidgetTheme.textMuted)
                                .padding(.top, 2)
                        } else {
                            ForEach(snap.liveRooms.prefix(2)) { room in
                                Link(destination: roomURL(room)) {
                                    HStack(spacing: 6) {
                                        Circle()
                                            .fill(WidgetTheme.live)
                                            .frame(width: 7, height: 7)
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text(room.channelName)
                                                .font(.ui(.caption, .bold))
                                                .foregroundStyle(WidgetTheme.textPrimary)
                                                .lineLimit(1)
                                            Text("\(room.serverName) · \(room.memberNames.count)")
                                                .font(.ui(size: 10))
                                                .foregroundStyle(WidgetTheme.textMuted)
                                                .lineLimit(1)
                                        }
                                        Spacer(minLength: 0)
                                    }
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 6)
                                    .background(WidgetTheme.surface, in: RoundedRectangle(cornerRadius: 8))
                                }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    // Right column: Online friends
                    VStack(alignment: .leading, spacing: 6) {
                        Text(words.title(words.friends))
                            .font(.ui(size: 10, weight: .bold))
                            .foregroundStyle(WidgetTheme.textMuted)
                        if snap.onlineFriends.isEmpty {
                            Text(words.nobodyOnline)
                                .font(.ui(.caption))
                                .foregroundStyle(WidgetTheme.textMuted)
                                .padding(.top, 2)
                        } else {
                            ForEach(snap.onlineFriends.prefix(3)) { friend in
                                Link(destination: dmURL(friend.id)) {
                                    HStack(spacing: 6) {
                                        Circle()
                                            .fill(statusColor(friend.status))
                                            .frame(width: 7, height: 7)
                                        Text(friend.name)
                                            .font(.ui(.caption, .semibold))
                                            .foregroundStyle(WidgetTheme.textPrimary)
                                            .lineLimit(1)
                                        Spacer(minLength: 0)
                                    }
                                    .padding(.vertical, 2)
                                }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Spacer(minLength: 0)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .rooftopWidgetBackground()
        .widgetURL(URL(string: "rooftop://tab/home"))
    }

    private var headerRow: some View {
        HStack(spacing: 6) {
            ZStack {
                RoundedRectangle(cornerRadius: 6)
                    .fill(WidgetTheme.accent)
                    .frame(width: 20, height: 20)
                Image(systemName: "waveform")
                    .font(.icon(size: 11, weight: .bold))
                    .foregroundStyle(.white)
            }
            Text("Rooftop")
                .font(.ui(.caption, .bold))
                .foregroundStyle(WidgetTheme.textPrimary)
            Spacer(minLength: 0)
            if snap.unreadCount > 0 {
                Text("\(min(snap.unreadCount, 99))")
                    .font(.ui(size: 11, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(WidgetTheme.accent, in: Capsule())
            }
        }
    }

    private var primaryDestinationURL: URL {
        if let room = snap.liveRooms.first {
            return roomURL(room)
        }
        if let friend = snap.onlineFriends.first {
            return dmURL(friend.id)
        }
        return URL(string: "rooftop://tab/home")!
    }

    private func roomURL(_ room: WidgetLiveRoomSummary) -> URL {
        let slug = room.serverSlug.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? room.serverSlug
        let ch = room.channelId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? room.channelId
        let tokenQuery = WidgetSnapshotStore.widgetVoiceToken().map { "?w=\($0)" } ?? ""
        return URL(string: "rooftop://voice/\(slug)/\(ch)\(tokenQuery)") ?? URL(string: "rooftop://tab/home")!
    }

    private func dmURL(_ id: String) -> URL {
        let enc = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        return URL(string: "rooftop://dm/\(enc)") ?? URL(string: "rooftop://tab/messages")!
    }

    private func statusColor(_ status: String) -> Color {
        switch status.lowercased() {
        case "online", "active": return WidgetTheme.live
        case "away", "idle": return WidgetTheme.warning
        case "dnd", "busy": return WidgetTheme.danger
        default: return WidgetTheme.textMuted
        }
    }
}

struct RooftopLiveWidget: Widget {
    let kind: String = "RooftopLiveWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: RooftopLiveProvider()) { entry in
            RooftopLiveWidgetView(entry: entry)
        }
        .configurationDisplayName("Rooftop")
        .description(WidgetWords.current.gallery)
        .supportedFamilies([
            .systemSmall,
            .systemMedium,
            .accessoryCircular,
            .accessoryRectangular,
            .accessoryInline,
        ])
    }
}

// MARK: - Voice Call Live Activity (Dynamic Island & Lock Screen)

@available(iOS 16.2, *)
struct RooftopVoiceLiveActivity: Widget {
    private var words: WidgetWords { .current }

    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RooftopVoiceActivityAttributes.self) { context in
            // Lock Screen / Notification Banner
            HStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(statusTint(context.state).opacity(0.2))
                        .frame(width: 40, height: 40)
                    Image(systemName: statusIcon(context.state))
                        .font(.icon(size: 17, weight: .bold))
                        .foregroundStyle(statusTint(context.state))
                }
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(context.attributes.roomLabel)
                            .font(.ui(.subheadline, .bold))
                            .foregroundStyle(WidgetTheme.textPrimary)
                            .lineLimit(1)
                        if context.state.e2eeActive {
                            Image(systemName: "lock.shield.fill")
                                .font(.icon(.caption2))
                                .foregroundStyle(WidgetTheme.live)
                        }
                    }
                    Text("\(context.attributes.serverName) · \(context.state.participantCount)")
                        .font(.ui(.caption))
                        .foregroundStyle(WidgetTheme.textMuted)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(context.attributes.startedAt, style: .timer)
                        .font(.ui(.subheadline, .bold))
                        .monospacedDigit()
                        .foregroundStyle(WidgetTheme.live)
                    Text(stateLabel(context.state))
                        .font(.ui(.caption2))
                        .foregroundStyle(WidgetTheme.textMuted)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .activityBackgroundTint(WidgetTheme.bg)
            .activitySystemActionForegroundColor(WidgetTheme.textPrimary)
            .widgetURL(URL(string: "rooftop://voice/active"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 6) {
                        Image(systemName: statusIcon(context.state))
                            .font(.icon(size: 14, weight: .bold))
                            .foregroundStyle(statusTint(context.state))
                        VStack(alignment: .leading, spacing: 1) {
                            Text(context.attributes.roomLabel)
                                .font(.ui(.caption, .bold))
                                .lineLimit(1)
                            Text(context.attributes.serverName)
                                .font(.ui(.caption2))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                    .padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    HStack(spacing: 4) {
                        if context.state.e2eeActive {
                            Image(systemName: "lock.shield.fill")
                                .font(.icon(.caption2))
                                .foregroundStyle(WidgetTheme.live)
                        }
                        Text(context.attributes.startedAt, style: .timer)
                            .font(.ui(.caption, .bold))
                            .monospacedDigit()
                            .foregroundStyle(WidgetTheme.live)
                    }
                    .padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HStack(spacing: 8) {
                        Label("\(context.state.participantCount)", systemImage: "person.2.fill")
                            .font(.ui(.caption2, .semibold))
                        Spacer(minLength: 0)
                        Text(stateLabel(context.state))
                            .font(.ui(.caption2, .semibold))
                            .foregroundStyle(statusTint(context.state))
                    }
                    .padding(.horizontal, 8)
                    .padding(.top, 4)
                }
            } compactLeading: {
                Image(systemName: statusIcon(context.state))
                    .font(.icon(size: 12, weight: .bold))
                    .foregroundStyle(statusTint(context.state))
            } compactTrailing: {
                Text(context.attributes.startedAt, style: .timer)
                    .font(.ui(.caption2, .bold))
                    .monospacedDigit()
                    .foregroundStyle(WidgetTheme.live)
                    .frame(maxWidth: 44)
            } minimal: {
                Image(systemName: statusIcon(context.state))
                    .font(.icon(size: 12, weight: .bold))
                    .foregroundStyle(statusTint(context.state))
            }
            .widgetURL(URL(string: "rooftop://voice/active"))
            .keylineTint(statusTint(context.state))
        }
    }

    private func statusIcon(_ state: RooftopVoiceActivityAttributes.ContentState) -> String {
        if state.deafened { return "speaker.slash.fill" }
        if state.muted { return "mic.slash.fill" }
        return "waveform"
    }

    private func statusTint(_ state: RooftopVoiceActivityAttributes.ContentState) -> Color {
        if state.deafened { return WidgetTheme.warning }
        if state.muted { return WidgetTheme.danger }
        return WidgetTheme.live
    }

    private func stateLabel(_ state: RooftopVoiceActivityAttributes.ContentState) -> String {
        if state.deafened { return words.deafened }
        if state.muted { return words.muted }
        if state.speakingCount > 0 { return words.live }
        return words.connected
    }
}

// MARK: - Bundle

@main
struct RooftopWidgetsBundle: WidgetBundle {
    var body: some Widget {
        RooftopLiveWidget()
        if #available(iOS 16.2, *) {
            RooftopVoiceLiveActivity()
        }
    }
}
