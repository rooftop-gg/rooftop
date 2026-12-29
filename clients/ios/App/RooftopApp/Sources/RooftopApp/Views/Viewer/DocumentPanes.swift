import PDFKit
import QuickLook
import SwiftUI
import UIKit

/// A PDF: its pages one under the other, scrolled and zoomed by the system's reader.
struct PDFPane: UIViewRepresentable {
    let document: PDFDocument
    let model: ViewerModel

    func makeCoordinator() -> Coordinator { Coordinator(model) }
    func makeUIView(context: Context) -> PDFView {
        let view = FittedPDFView()
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = .clear
        view.pageBreakMargins = UIEdgeInsets(top: 6, left: 10, bottom: 6, right: 10)
        view.document = document
        context.coordinator.follow(view)
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) {}

    final class FittedPDFView: PDFView {
        private var width: CGFloat = 0
        override func layoutSubviews() {
            super.layoutSubviews()
            guard bounds.width != width, bounds.width > 0 else { return }
            width = bounds.width
            let fit = scaleFactorForSizeToFit
            guard fit > 0 else { return }
            minScaleFactor = fit
            maxScaleFactor = fit * ViewerGesture.mostZoom
            scaleFactor = fit
        }
    }

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        private let model: ViewerModel
        private weak var view: PDFView?
        init(_ model: ViewerModel) { self.model = model }

        func follow(_ view: PDFView) {
            self.view = view
            NotificationCenter.default.addObserver(self, selector: #selector(turned), name: .PDFViewPageChanged, object: view)
            let once = UITapGestureRecognizer(target: self, action: #selector(tapped)), twice = UITapGestureRecognizer(target: self, action: #selector(tappedTwice))
            twice.numberOfTapsRequired = 2
            once.require(toFail: twice)
            for tap in [once, twice] { tap.delegate = self; view.addGestureRecognizer(tap) }
            let model = model, all = view.document?.pageCount ?? 0
            Task { model.page = (1, all) }
        }
        @objc private func turned() {
            guard let view, let page = view.currentPage, let document = view.document else { return }
            model.page = (document.index(for: page) + 1, document.pageCount)
        }
        @objc private func tapped(_ tap: UITapGestureRecognizer) {
            // A link of the page keeps its own touch.
            if let view, view.areaOfInterest(for: tap.location(in: view)).contains(.linkArea) { return }
            if !UIAccessibility.isVoiceOverRunning { model.bars.toggle() }
        }
        @objc private func tappedTwice(_ tap: UITapGestureRecognizer) {
            guard let scroll = view?.firstScroll, let paper = scroll.delegate?.viewForZooming?(in: scroll) else { return }
            let calm = UIAccessibility.isReduceMotionEnabled, rest = scroll.minimumZoomScale
            guard scroll.zoomScale <= rest * 1.05 else { return scroll.setZoomScale(rest, animated: !calm) }
            // The point touched, in the middle of the screen.
            let at = tap.location(in: paper), zoom = rest * ViewerGesture.tapZoom
            let seen = CGSize(width: scroll.bounds.width / zoom, height: scroll.bounds.height / zoom)
            scroll.zoom(to: CGRect(x: at.x - seen.width / 2, y: at.y - seen.height / 2, width: seen.width, height: seen.height), animated: !calm)
        }
        /// The reader has a double touch of its own: this one goes first, or each would undo the other.
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            (gesture as? UITapGestureRecognizer)?.numberOfTapsRequired == 2 && (other as? UITapGestureRecognizer)?.numberOfTapsRequired == 2
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}

private extension UIView {
    var firstScroll: UIScrollView? { (self as? UIScrollView) ?? subviews.lazy.compactMap(\.firstScroll).first }
}

/// A text or some code, as it is written: it scrolls, and its words can be selected.
struct TextPane: UIViewRepresentable {
    let words: String
    let ink: UIColor
    let onTap: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onTap) }
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.backgroundColor = .clear
        view.indicatorStyle = .white
        view.alwaysBounceVertical = true
        view.textContainerInset = UIEdgeInsets(top: 18, left: 13, bottom: 18, right: 13)
        view.adjustsFontForContentSizeCategory = true
        let lines = NSMutableParagraphStyle()
        lines.lineSpacing = 5
        view.attributedText = NSAttributedString(string: words, attributes: [
            .font: UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular)),
            .foregroundColor: ink, .paragraphStyle: lines,
        ])
        view.accessibilityIdentifier = "viewer.text"
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped))
        tap.delegate = context.coordinator
        view.addGestureRecognizer(tap)
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {}

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        private let onTap: () -> Void
        init(_ onTap: @escaping () -> Void) { self.onTap = onTap }
        @objc func tapped(_ tap: UITapGestureRecognizer) {
            // A touch that lets go of a selection does only that.
            guard (tap.view as? UITextView)?.selectedRange.length == 0, !UIAccessibility.isVoiceOverRunning else { return }
            onTap()
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}

/// Rendered Markdown document sheet: safe parsed blocks, native text selection, zero HTML execution.
struct MarkdownPane: View {
    let words: String
    let palette: RooftopPalette
    let onTap: () -> Void

    private var blocks: [MdBlock] { MarkdownDoc.parse(words) }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                ForEach(Array(blocks.enumerated()), id: \.offset) { idx, block in
                    blockBody(block, first: idx == 0)
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 20)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
        }
        .contentShape(Rectangle())
        .onTapGesture {
            if !UIAccessibility.isVoiceOverRunning { onTap() }
        }
        .accessibilityIdentifier("viewer.markdown")
    }

    @ViewBuilder
    private func blockBody(_ block: MdBlock, first: Bool) -> some View {
        switch block {
        case .heading(let level, let children):
            let size: CGFloat = level == 1 ? 24 : level == 2 ? 20 : level == 3 ? 17 : 15
            VStack(alignment: .leading, spacing: 6) {
                Text(attributed(children, baseFont: .system(size: size, weight: .bold), color: level >= 4 ? palette.textSecondary : palette.textPrimary))
                    .lineSpacing(3)
                if level <= 2 {
                    Divider().overlay(palette.border)
                }
            }
            .padding(.top, first ? 0 : 8)
        case .paragraph(let children):
            Text(attributed(children, baseFont: .system(size: 15, weight: .regular), color: palette.textPrimary))
                .lineSpacing(5)
        case .code(let lang, let text):
            VStack(alignment: .leading, spacing: 0) {
                if let lang, !lang.isEmpty {
                    Text(lang.uppercased())
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                        .foregroundColor(palette.textMuted)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                    Divider().overlay(palette.border)
                }
                ScrollView(.horizontal, showsIndicators: true) {
                    Text(text)
                        .font(.system(size: 13, weight: .regular, design: .monospaced))
                        .foregroundColor(palette.textPrimary)
                        .lineSpacing(4)
                        .padding(12)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.bg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))
        case .quote(let lines):
            HStack(alignment: .top, spacing: 10) {
                Capsule()
                    .fill(palette.accent)
                    .frame(width: 3)
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        Text(attributed(line, baseFont: .system(size: 14, weight: .regular), color: palette.textSecondary))
                            .lineSpacing(4)
                    }
                }
                .padding(.vertical, 6)
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        case .list(let ordered, let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if let checked = item.checked {
                            Image(systemName: checked ? "checkmark.square.fill" : "square")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundColor(checked ? palette.success : palette.textMuted)
                        } else {
                            Text(ordered ? (item.marker ?? "1.") : "•")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundColor(palette.textMuted)
                                .frame(minWidth: 14, alignment: .leading)
                        }
                        Text(attributed(item.children, baseFont: .system(size: 15, weight: .regular), color: palette.textPrimary))
                            .lineSpacing(4)
                    }
                    .padding(.leading, CGFloat(item.indent) * 16)
                }
            }
        case .table(let align, let headers, let rows):
            ScrollView(.horizontal, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 0) {
                    tableRow(headers, align: align, header: true)
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        Divider().overlay(palette.border)
                        tableRow(row, align: align, header: false)
                    }
                }
                .background(palette.bg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))
            }
        case .hr:
            Divider().overlay(palette.border).padding(.vertical, 4)
        }
    }

    private func tableRow(_ cells: [[MdInline]], align: [MdAlign], header: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(Array(cells.enumerated()), id: \.offset) { idx, cell in
                let al = idx < align.count ? align[idx] : .left
                let frameAlign: Alignment = al == .center ? .center : al == .right ? .trailing : .leading
                Text(attributed(cell, baseFont: .system(size: 13, weight: header ? .semibold : .regular), color: palette.textPrimary))
                    .multilineTextAlignment(al == .center ? .center : al == .right ? .trailing : .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(minWidth: 92, alignment: frameAlign)
            }
        }
        .background(header ? palette.surfaceElevated : Color.clear)
    }

    private func attributed(_ items: [MdInline], baseFont: Font, color: Color) -> AttributedString {
        var out = AttributedString()
        append(items, to: &out, bold: false, italic: false, strike: false, baseFont: baseFont, color: color)
        return out
    }

    private func append(_ items: [MdInline], to out: inout AttributedString, bold: Bool, italic: Bool, strike: Bool, baseFont: Font, color: Color) {
        for item in items {
            switch item {
            case .text(let s):
                var part = AttributedString(s)
                var f = baseFont
                if bold { f = f.bold() }
                if italic { f = f.italic() }
                part.font = f
                part.foregroundColor = color
                if strike { part.strikethroughStyle = .single }
                out.append(part)
            case .code(let s):
                var part = AttributedString(" \(s) ")
                part.font = .system(size: 13, weight: bold ? .semibold : .regular, design: .monospaced)
                part.foregroundColor = palette.textPrimary
                part.backgroundColor = palette.surfaceElevated
                out.append(part)
            case .bold(let children):
                append(children, to: &out, bold: true, italic: italic, strike: strike, baseFont: baseFont, color: color)
            case .italic(let children):
                append(children, to: &out, bold: bold, italic: true, strike: strike, baseFont: baseFont, color: color)
            case .strike(let children):
                append(children, to: &out, bold: bold, italic: italic, strike: true, baseFont: baseFont, color: color)
            case .link(let label, let href):
                var part = AttributedString(label)
                part.font = bold ? baseFont.bold() : baseFont
                part.foregroundColor = palette.accentText
                part.underlineStyle = .single
                if let url = URL(string: href) { part.link = url }
                out.append(part)
            case .image(let alt):
                var part = AttributedString("[\(alt)]")
                part.font = .system(size: 13, weight: .medium)
                part.foregroundColor = palette.textSecondary
                part.backgroundColor = palette.surfaceElevated
                out.append(part)
            }
        }
    }
}

/// Word, Excel and the other kinds the system draws by itself.
struct SystemPane: UIViewControllerRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator(url) }
    func makeUIViewController(context: Context) -> QLPreviewController {
        let preview = QLPreviewController()
        preview.dataSource = context.coordinator
        return preview
    }
    func updateUIViewController(_ preview: QLPreviewController, context: Context) {}

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        private let url: URL
        init(_ url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
    }
}
