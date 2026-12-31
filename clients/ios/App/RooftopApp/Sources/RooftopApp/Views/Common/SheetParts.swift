import SwiftUI
import UIKit

// The pieces the windows that rise from the bottom share.

/// A window as tall as what it holds: its title and its cross stay, the rest scrolls once it no longer fits.
struct SheetPage<Content: View, Foot: View>: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    let title: String
    /// Work under way: the window stays.
    var held = false
    @ViewBuilder let content: Content
    /// What stays in sight under what scrolls.
    @ViewBuilder let foot: Foot

    @State private var height: CGFloat = 320
    @State private var footHeight: CGFloat = 0
    private static var head: CGFloat { 72 }

    private var tall: CGFloat { min(height + footHeight + Self.head, UIScreen.main.bounds.height * 0.92) }

    var body: some View {
        VStack(spacing: 0) {
            top
            ScrollView { measured(content, by: CardHeight.self) }
                .scrollDismissesKeyboard(.interactively)
                .onPreferenceChange(CardHeight.self) { next in
                    guard next > 0, abs(next - height) > 1 else { return }
                    var tx = Transaction()
                    tx.disablesAnimations = true
                    withTransaction(tx) { height = next }
                }
            measured(foot, by: FootHeight.self)
                .onPreferenceChange(FootHeight.self) { next in
                    guard abs(next - footHeight) > 1 else { return }
                    var tx = Transaction()
                    tx.disablesAnimations = true
                    withTransaction(tx) { footHeight = next }
                }
        }
        .background(palette.surface.ignoresSafeArea())
        .presentationDetents([.height(tall)])
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(held)
    }

    private var top: some View {
        HStack(spacing: 10) {
            Text(title)
                .font(.ui(.title3, .bold))
                .foregroundColor(palette.textPrimary)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.icon(.callout, .medium))
                    .foregroundColor(palette.textSecondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(held)
            .accessibilityLabel(app.l10n.t("Fermer", "Close"))
            .accessibilityIdentifier("sheet-close")
        }
        .padding(.leading, 18)
        .padding(.trailing, 8)
        .padding(.top, 20)
        .frame(height: Self.head)
    }

    private func measured<Part: View, Key: PreferenceKey>(_ part: Part, by key: Key.Type) -> some View where Key.Value == CGFloat {
        part
            .padding(.horizontal, 18)
            .padding(.bottom, 14)
            .background(GeometryReader { box in Color.clear.preference(key: key, value: box.size.height) })
    }
}

struct CardButton: View {
    enum Look { case main, soft, danger }

    @Environment(\.rooftopPalette) private var palette
    let label: String
    let symbol: String?
    let look: Look
    let busy: Bool
    let action: () -> Void

    init(_ label: String, _ symbol: String?, _ look: Look = .soft, busy: Bool = false, action: @escaping () -> Void) {
        (self.label, self.symbol, self.look, self.busy, self.action) = (label, symbol, look, busy, action)
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                if let symbol { Image(systemName: symbol).font(.icon(.callout, .semibold)) }
                Text(label).font(.ui(.subheadline, .semibold)).lineLimit(1).minimumScaleFactor(0.75)
            }
            .opacity(busy ? 0 : 1)
            .overlay { if busy { ProgressView() } }
            .foregroundColor(look == .soft ? palette.textPrimary : .white)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(look == .main ? palette.accent : look == .danger ? palette.danger : palette.surfaceHighlight, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }
}

/// The last row of a card: what one seldom does.
struct QuietButton: View {
    @Environment(\.rooftopPalette) private var palette
    let label: String
    let symbol: String
    let red: Bool
    let wide: Bool
    let action: () -> Void

    init(_ label: String, _ symbol: String, red: Bool = false, wide: Bool, action: @escaping () -> Void) {
        (self.label, self.symbol, self.red, self.wide, self.action) = (label, symbol, red, wide, action)
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: symbol).font(.icon(.footnote, .semibold))
                Text(label).font(.ui(.subheadline, .semibold)).lineLimit(1).fixedSize()
            }
            .foregroundColor(red ? palette.dangerText : palette.textSecondary)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

extension SheetPage where Foot == EmptyView {
    init(title: String, held: Bool = false, @ViewBuilder content: () -> Content) {
        self.init(title: title, held: held, content: content) { EmptyView() }
    }
}

/// What cannot be taken back is asked once, where it was pressed.
struct AskBox: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    let title: String
    let words: String?
    let yes: String
    let symbol: String?
    let look: CardButton.Look
    let busy: Bool
    let refused: String?
    let no: () -> Void
    let act: () -> Void

    init(_ title: String, _ words: String?, yes: String, symbol: String?, look: CardButton.Look = .danger, busy: Bool = false, refused: String? = nil, no: @escaping () -> Void, _ act: @escaping () -> Void) {
        (self.title, self.words, self.yes, self.symbol, self.look) = (title, words, yes, symbol, look)
        (self.busy, self.refused, self.no, self.act) = (busy, refused, no, act)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.ui(.headline, .bold)).foregroundColor(palette.textPrimary)
                if let words {
                    Text(words).font(.ui(.subheadline)).foregroundColor(palette.textSecondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            HStack(spacing: 10) {
                CardButton(app.l10n.cancel, symbol == nil ? nil : "xmark", action: no)
                CardButton(yes, symbol, look, busy: busy, action: act)
            }
            if let refused { Text(refused).font(.ui(.footnote)).foregroundColor(palette.dangerText) }
        }
        .padding(16)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(look == .danger ? palette.danger : palette.border, lineWidth: 1))
    }
}

/// A line to write on, under its name. What it holds never goes past what the server keeps.
struct SheetField: View {
    @Environment(\.rooftopPalette) private var palette
    let label: String
    @Binding var text: String
    var max = 1_000
    var lines = 1
    var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.ui(.caption)).foregroundColor(palette.textMuted).accessibilityHidden(true)
            TextField("", text: $text, axis: lines > 1 ? .vertical : .horizontal)
                .font(.ui(.callout))
                .foregroundColor(palette.textPrimary)
                .lineLimit(lines > 1 ? 1...lines : 1...1)
                .accessibilityLabel(label)
                .onChange(of: text) { now in
                    let kept = ServerText.cut(now, max)
                    if kept != now { text = kept }
                }
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
        .background(palette.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(focused ? palette.accent : palette.border, lineWidth: focused ? 1.5 : 1))
    }
}

/// One of a few, side by side.
struct SheetChoice<Value: Hashable>: View {
    @Environment(\.rooftopPalette) private var palette
    let options: [(value: Value, label: String, symbol: String)]
    @Binding var picked: Value

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options, id: \.value) { option in
                let on = option.value == picked
                Button { picked = option.value } label: {
                    HStack(spacing: 7) {
                        Image(systemName: option.symbol).font(.icon(.footnote, .medium))
                        Text(option.label).font(.ui(.subheadline, .semibold)).lineLimit(1).minimumScaleFactor(0.75)
                    }
                    .foregroundColor(on ? palette.textPrimary : palette.textSecondary)
                    .padding(.horizontal, 6)
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .background(on ? palette.surfaceHighlight : .clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(3)
        .background(palette.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

/// A small choice in a row of its own kind.
struct SheetChip: View {
    @Environment(\.rooftopPalette) private var palette
    let label: String
    var symbol: String?
    var on = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let symbol { Image(systemName: symbol).font(.icon(.caption, .semibold)) }
                Text(label).font(.ui(.subheadline, .semibold)).lineLimit(1)
            }
            .foregroundColor(on ? palette.textPrimary : palette.textSecondary)
            .padding(.horizontal, 13)
            .frame(minHeight: 32)
            .background(palette.surfaceElevated, in: Capsule())
            .overlay(Capsule().stroke(on ? palette.accent : palette.border, lineWidth: on ? 1.5 : 1))
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The name of a part of a window.
struct SheetHeading: View {
    @Environment(\.rooftopPalette) private var palette
    let label: String
    init(_ label: String) { self.label = label }

    var body: some View {
        Text(label).font(.ui(.footnote, .semibold)).foregroundColor(palette.textMuted).accessibilityAddTraits(.isHeader)
    }
}

struct CardHeight: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

private struct FootHeight: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}
