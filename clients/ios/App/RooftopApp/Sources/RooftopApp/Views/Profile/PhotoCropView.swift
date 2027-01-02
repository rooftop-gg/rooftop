import SwiftUI

/// Framing one's photo, inside the card: drag, pinch, and see at once how it will look.
struct PhotoCropView<Repick: View>: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    let picture: UIImage
    let close: () -> Void
    @ViewBuilder let repick: () -> Repick

    @State private var crop: PhotoCrop
    /// Where the photo was when the finger, or the two, came down.
    @State private var movedFrom: CGSize?
    @State private var zoomedFrom: CGFloat?
    @State private var busy = false
    @State private var error: String?

    private static var frame: CGFloat { 208 }
    private static var small: CGFloat { 44 }

    init(picture: UIImage, banner: Bool = false, close: @escaping () -> Void, @ViewBuilder repick: @escaping () -> Repick) {
        self.picture = picture
        self.close = close
        self.repick = repick
        _crop = State(initialValue: PhotoCrop(photo: picture.size, banner: banner))
    }

    private var cropTitle: String {
        crop.banner ? app.l10n.t("Recadrer la bannière", "Crop banner") : app.l10n.t("Recadrer ta photo", "Crop your photo")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(cropTitle)
                    .font(.ui(.headline, .bold))
                    .foregroundColor(palette.textPrimary)
                Text(app.l10n.t("Glisse pour la centrer, pince pour zoomer.", "Drag to center it, pinch to zoom."))
                    .font(.ui(.caption))
                    .foregroundColor(palette.textMuted)
            }
            stage
            if !crop.banner {
                HStack(spacing: 12) {
                    photo(Self.small)
                        .frame(width: Self.small, height: Self.small)
                        .clipShape(Circle())
                    VStack(alignment: .leading, spacing: 1) {
                        Text(app.myShownName)
                            .font(.ui(.subheadline, .bold))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                        Text(app.l10n.t("Aperçu en vocal et dans le chat", "Preview in voice and chat"))
                            .font(.ui(.caption))
                            .foregroundColor(palette.textMuted)
                    }
                }
            }
            HStack(spacing: 10) {
                step("minus", app.l10n.t("Dézoomer", "Zoom out"), -0.25)
                Slider(value: Binding(get: { crop.zoom }, set: { crop.magnify(to: $0) }), in: PhotoCrop.zooms)
                    .tint(palette.accent)
                    .accessibilityLabel(app.l10n.t("Zoomer", "Zoom in"))
                step("plus", app.l10n.t("Zoomer", "Zoom in"), 0.25)
                Button(app.l10n.t("Recentrer", "Recenter")) { crop.recenter() }
                    .font(.ui(.footnote, .semibold))
                    .foregroundColor(palette.accentText)
                    .buttonStyle(.borderless)
            }
            if let error {
                Text(error).font(.ui(.footnote)).foregroundColor(palette.dangerText)
            }
            HStack(spacing: 8) {
                repick()
                Spacer(minLength: 0)
                ProfileButton(label: app.l10n.cancel, action: close)
                ProfileButton(label: app.l10n.t("Appliquer", "Apply"), main: true, busy: busy, action: apply)
            }
        }
        .disabled(busy)
    }

    private var stage: some View {
        ZStack {
            photo(Self.frame).opacity(0.35)
            if crop.banner {
                photo(Self.frame).clipped()
                    .overlay { Rectangle().stroke(Color.white, lineWidth: 2) }
            } else {
                photo(Self.frame).mask(Circle().frame(width: Self.frame, height: Self.frame))
                Circle().stroke(Color.white, lineWidth: 2).frame(width: Self.frame, height: Self.frame)
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: Self.frame + 12)
        .background(palette.bg)
        .environment(\.layoutDirection, .leftToRight)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .contentShape(Rectangle())
        // Before the page scrolls: a finger here moves the photo.
        .highPriorityGesture(drag.simultaneously(with: pinch))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(cropTitle)
        .accessibilityIdentifier("profile-crop")
    }

    /// The photo around a frame of that side, whose middle is the middle of the view.
    private func photo(_ side: CGFloat) -> some View {
        let at = crop.place(on: side)
        return Image(uiImage: picture)
            .resizable()
            .frame(width: at.width, height: at.height)
            .offset(x: at.midX - side / 2, y: at.midY - side / crop.ratio / 2)
            .frame(width: side, height: side / crop.ratio)
            // A photo is never the other way round, whatever the language.
            .environment(\.layoutDirection, .leftToRight)
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 1)
            .onChanged { finger in
                let by = CGSize(width: finger.translation.width / Self.frame, height: finger.translation.height / Self.frame)
                let from = movedFrom ?? CGSize(width: crop.shift.width - by.width, height: crop.shift.height - by.height)
                movedFrom = from
                crop.move(to: CGSize(width: from.width + by.width, height: from.height + by.height))
            }
            .onEnded { _ in movedFrom = nil }
    }

    private var pinch: some Gesture {
        MagnificationGesture()
            .onChanged { by in
                let from = zoomedFrom ?? crop.zoom
                zoomedFrom = from
                crop.magnify(to: from * by)
                // The two fingers also move it: from here, not from where the first one came down.
                movedFrom = nil
            }
            .onEnded { _ in zoomedFrom = nil }
    }

    private func step(_ symbol: String, _ label: String, _ by: CGFloat) -> some View {
        Button { crop.magnify(to: crop.zoom + by) } label: {
            Image(systemName: symbol)
                .font(.icon(size: 14, weight: .semibold))
                .foregroundColor(palette.textSecondary)
                .frame(width: 28, height: 36)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(label)
    }

    private func apply() {
        guard !busy else { return }
        busy = true
        error = nil
        let framed = crop
        let whole = picture
        Task {
            let square = await Task.detached { framed.cut(whole) }.value
            error = await app.saveAvatar(square, banner: framed.banner)
            busy = false
            if error == nil { close() }
        }
    }
}
