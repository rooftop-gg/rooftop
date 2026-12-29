import SwiftUI

/// Independent per-stream audio control bar (mute toggle + 0-200% pure-SwiftUI slider + 100% reset pill) for watched screen shares.
struct StreamAudioVolumeBar: View {
    let volume: Double
    let muted: Bool
    let volumeLabel: String
    let muteLabel: String
    let unmuteLabel: String
    let resetLabel: String
    let overlayStyle: Bool
    let onToggleMute: () -> Void
    let onVolumeChange: (Double) -> Void

    @Environment(\.rooftopPalette) private var palette

    private var effectiveVolume: Double {
        muted ? 0 : min(max(volume, 0), 2)
    }

    private var effectivePercent: Int {
        Int((effectiveVolume * 100).rounded())
    }

    var body: some View {
        let isSilent = muted || effectivePercent == 0
        let fg: Color = overlayStyle ? .white : palette.textPrimary
        let silentFg: Color = overlayStyle ? Color(red: 1.0, green: 0.42, blue: 0.42) : palette.dangerText
        let trackBg: Color = overlayStyle ? Color.white.opacity(0.24) : palette.border
        let tickFg: Color = overlayStyle ? Color.white.opacity(0.6) : palette.textMuted

        HStack(spacing: 10) {
            Button(action: onToggleMute) {
                Image(systemName: isSilent ? "speaker.slash.fill" : "speaker.wave.2.fill")
                    .font(.icon(.subheadline, .semibold))
                    .foregroundColor(isSilent ? silentFg : fg)
                    .frame(width: 32, height: 32)
                    .background(
                        (isSilent ? silentFg.opacity(0.22) : (overlayStyle ? Color.white.opacity(0.14) : palette.surface)),
                        in: Circle()
                    )
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isSilent ? unmuteLabel : muteLabel)

            GeometryReader { geo in
                let width = max(geo.size.width, 1)
                let thumb: CGFloat = 20
                let travel = max(width - thumb, 1)
                let ratio = CGFloat(effectiveVolume / 2.0)
                let x = thumb / 2 + travel * ratio

                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(trackBg)
                        .frame(height: 5)

                    Capsule()
                        .fill(isSilent ? palette.danger.opacity(0.65) : palette.accent)
                        .frame(width: max(5, x), height: 5)

                    // Center 100 % unity gain mark.
                    Capsule()
                        .fill(tickFg)
                        .frame(width: 2, height: 13)
                        .position(x: width / 2, y: geo.size.height / 2)

                    Circle()
                        .fill(Color.white)
                        .shadow(color: Color.black.opacity(0.28), radius: 2, y: 1)
                        .frame(width: thumb, height: thumb)
                        .position(x: x, y: geo.size.height / 2)
                }
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            let clamped = min(max(value.location.x - thumb / 2, 0), travel)
                            let raw = Double(clamped / travel) * 2.0
                            onVolumeChange(Self.snapVolume(raw))
                        }
                )
            }
            .frame(height: 28)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(volumeLabel)
            .accessibilityValue("\(effectivePercent) %")
            .accessibilityIdentifier("stream-audio-volume")
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment:
                    onVolumeChange(min(2.0, ((effectiveVolume + 0.1) * 20).rounded() / 20))
                case .decrement:
                    onVolumeChange(max(0.0, ((effectiveVolume - 0.1) * 20).rounded() / 20))
                @unknown default:
                    break
                }
            }

            Button {
                onVolumeChange(1.0)
            } label: {
                Text("\(effectivePercent) %")
                    .font(.ui(.caption, .bold).monospacedDigit())
                    .foregroundColor(isSilent ? silentFg : fg)
                    .frame(minWidth: 46, minHeight: 28, alignment: .trailing)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!muted && effectivePercent == 100)
            .accessibilityLabel(resetLabel)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background {
            if overlayStyle {
                Capsule().fill(Color.black.opacity(0.74))
            } else {
                RoundedRectangle(cornerRadius: 12, style: .continuous).fill(palette.surfaceElevated)
            }
        }
        .overlay {
            if overlayStyle {
                Capsule().stroke(Color.white.opacity(0.18), lineWidth: 1)
            } else {
                RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.border, lineWidth: 1)
            }
        }
    }

    /// Snaps in 5 % steps and gently magnetizes to 100 % unity gain.
    static func snapVolume(_ raw: Double) -> Double {
        let clamped = min(max(raw, 0), 2)
        if abs(clamped - 1.0) <= 0.04 { return 1.0 }
        return (clamped * 20).rounded() / 20
    }
}
