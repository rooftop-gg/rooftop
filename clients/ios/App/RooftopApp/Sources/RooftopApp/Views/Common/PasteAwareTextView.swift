import SwiftUI
import UIKit

/// Inline Aa writing style applied directly inside `PasteAwareTextView` via `NSAttributedString`
/// so users see live colors, gradients, pills, fonts, and RP spans inside the text field with zero preview bar.
public struct ComposerInlineStyle: Equatable {
    public let resolved: ResolvedMessageStyle
    public let surfaces: [String]
    public let isLight: Bool
    public let baseSize: CGFloat
    public let t1: UIColor
    public let t2: UIColor
    public let t3: UIColor

    public static let maxInlinePerCharCount = 600

    public init(
        resolved: ResolvedMessageStyle,
        surfaces: [String],
        isLight: Bool,
        baseSize: CGFloat = 17,
        t1: UIColor,
        t2: UIColor,
        t3: UIColor
    ) {
        self.resolved = resolved
        self.surfaces = surfaces
        self.isLight = isLight
        self.baseSize = baseSize
        self.t1 = t1
        self.t2 = t2
        self.t3 = t3
    }

    public static func uiFont(for chatFont: ChatFont, size: CGFloat, bold: Bool, italic: Bool) -> UIFont {
        let scaled = size * CGFloat(chatFont.scale)
        let base: UIFont
        switch chatFont {
        case .modern:
            let f = RooftopFont.uiFont(bold ? .bold : .regular, size: scaled, style: .body)
            if !italic { return f }
            let leaned = f.fontDescriptor.withMatrix(CGAffineTransform(a: 1, b: 0, c: 0.2, d: 1, tx: 0, ty: 0))
            return UIFont(descriptor: leaned, size: f.pointSize)
        case .chronicle:
            let weight: UIFont.Weight = bold ? .bold : .regular
            let raw = UIFont.systemFont(ofSize: scaled, weight: weight)
            let desc = raw.fontDescriptor.withDesign(.serif) ?? raw.fontDescriptor
            base = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont(descriptor: desc, size: scaled))
        case .terminal:
            let weight: UIFont.Weight = bold ? .bold : .regular
            base = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont.monospacedSystemFont(ofSize: scaled, weight: weight))
        case .msn:
            let weight: UIFont.Weight = bold ? .bold : .regular
            let raw = UIFont.systemFont(ofSize: scaled, weight: weight)
            let desc = raw.fontDescriptor.withDesign(.rounded) ?? raw.fontDescriptor
            base = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont(descriptor: desc, size: scaled))
        case .impact:
            let weight: UIFont.Weight = bold ? .black : .heavy
            let raw = UIFont.systemFont(ofSize: scaled, weight: weight)
            let desc = raw.fontDescriptor.withSymbolicTraits(.traitCondensed) ?? raw.fontDescriptor
            base = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont(descriptor: desc, size: scaled))
        }
        guard italic else { return base }
        if let italicDesc = base.fontDescriptor.withSymbolicTraits(base.fontDescriptor.symbolicTraits.union(.traitItalic)) {
            return UIFont(descriptor: italicDesc, size: base.pointSize)
        }
        let leaned = base.fontDescriptor.withMatrix(CGAffineTransform(a: 1, b: 0, c: 0.2, d: 1, tx: 0, ty: 0))
        return UIFont(descriptor: leaned, size: base.pointSize)
    }

    private static func uiColor(hex: String?, fallback: UIColor) -> UIColor {
        guard let color = Color(hexString: hex) else { return fallback }
        return UIColor(color)
    }

    public func typingAttributes() -> [NSAttributedString.Key: Any] {
        let font = Self.uiFont(for: resolved.font, size: baseSize, bold: resolved.bold, italic: resolved.italic)
        let fg: UIColor
        if let pill = resolved.pill {
            fg = Self.uiColor(hex: pill.pillText, fallback: t1)
        } else if resolved.mode != .plain {
            fg = Self.uiColor(hex: resolved.accent, fallback: t1)
        } else {
            fg = t1
        }
        var attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: fg,
        ]
        if let pill = resolved.pill {
            attrs[.backgroundColor] = Self.uiColor(hex: pill.pillBg, fallback: .clear)
        }
        if resolved.underline {
            attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
            attrs[.underlineColor] = Self.uiColor(hex: resolved.accent, fallback: fg)
        }
        if resolved.strike {
            attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        }
        if resolved.font.letterSpacingEm != 0 {
            attrs[.kern] = CGFloat(resolved.font.letterSpacingEm) * baseSize
        }
        return attrs
    }

    public func attributedText(for raw: String) -> NSAttributedString {
        guard resolved.expressive, !raw.isEmpty else {
            return NSAttributedString(string: raw, attributes: [
                .font: RooftopFont.uiFont(.regular, size: baseSize, style: .body),
                .foregroundColor: t1,
            ])
        }

        let normalFont = Self.uiFont(for: resolved.font, size: baseSize, bold: resolved.bold, italic: resolved.italic)
        let actionFont = Self.uiFont(for: resolved.font, size: baseSize, bold: false, italic: true)
        let oocFont = RooftopFont.uiFont(.regular, size: baseSize, style: .body)
        let accentColor = Self.uiColor(hex: resolved.accent, fallback: t1)
        let pillFg = resolved.pill.map { Self.uiColor(hex: $0.pillText, fallback: t1) }
        let pillBg = resolved.pill.map { Self.uiColor(hex: $0.pillBg, fallback: .clear) }
        let tailHex = resolved.mode == .gradient
            ? RooftopChatStyleEngine.adaptTextColor(resolved.secondary, isLight: isLight, surfaces: surfaces)
            : resolved.accent
        let tailColor = Self.uiColor(hex: tailHex, fallback: accentColor)
        let kern = resolved.font.letterSpacingEm != 0 ? CGFloat(resolved.font.letterSpacingEm) * baseSize : nil

        func makeNormalAttrs(color: UIColor) -> [NSAttributedString.Key: Any] {
            var attrs: [NSAttributedString.Key: Any] = [
                .font: normalFont,
                .foregroundColor: pillFg ?? color,
            ]
            if let pillBg {
                attrs[.backgroundColor] = pillBg
            }
            if resolved.underline {
                attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
                attrs[.underlineColor] = accentColor
            }
            if resolved.strike {
                attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            if let kern {
                attrs[.kern] = kern
            }
            return attrs
        }

        let out = NSMutableAttributedString()
        let perCharMode = resolved.mode == .altChar || resolved.mode == .gradient
        var remainingPerChar = Self.maxInlinePerCharCount

        for seg in RooftopChatStyleEngine.parseRpSegments(raw) {
            switch seg.kind {
            case .ooc:
                out.append(NSAttributedString(string: seg.text, attributes: [
                    .font: oocFont,
                    .foregroundColor: t3,
                ]))
            case .action:
                out.append(NSAttributedString(string: seg.text, attributes: [
                    .font: actionFont,
                    .foregroundColor: t2,
                ]))
            case .normal:
                if resolved.mode == .plain || resolved.mode == .pill {
                    out.append(NSAttributedString(string: seg.text, attributes: makeNormalAttrs(color: t1)))
                    continue
                }
                var head = seg.text
                var tail = ""
                if perCharMode {
                    if head.count > remainingPerChar {
                        let splitIndex = head.index(head.startIndex, offsetBy: max(0, remainingPerChar))
                        tail = String(head[splitIndex...])
                        head = String(head[..<splitIndex])
                        remainingPerChar = 0
                    } else {
                        remainingPerChar -= head.count
                    }
                }
                if !head.isEmpty {
                    let runs = RooftopChatStyleEngine.colorizeRun(
                        head,
                        mode: resolved.mode,
                        primary: resolved.primary,
                        secondary: resolved.secondary,
                        isLight: isLight,
                        surfaces: surfaces
                    )
                    for run in runs {
                        let col = run.color.map { Self.uiColor(hex: $0, fallback: t1) } ?? t1
                        out.append(NSAttributedString(string: run.text, attributes: makeNormalAttrs(color: col)))
                    }
                }
                if !tail.isEmpty {
                    out.append(NSAttributedString(string: tail, attributes: makeNormalAttrs(color: tailColor)))
                }
            }
        }
        return out
    }
}

/// Pure clipboard decision helpers (unit-tested without UIPasteboard side effects).
public enum PasteboardBehavior {
    public static func canPaste(
        hasStrings: Bool,
        hasURLs: Bool,
        hasImages: Bool,
        acceptsImages: Bool
    ) -> Bool {
        hasStrings || hasURLs || (acceptsImages && hasImages)
    }

    public static func sanitizedText(_ raw: String?) -> String? {
        guard let raw, !raw.isEmpty else { return nil }
        return raw
    }
}

/// Custom `UITextView` that always surfaces the native iOS Paste callout when text, URLs,
/// or images/screenshots are on `UIPasteboard.general`, and routes pasted images cleanly to
/// a SwiftUI callback instead of silently dropping them.
public final class PasteableUITextView: UITextView {
    public var acceptsImages: Bool = true
    public var onPasteImages: (([UIImage]) -> Void)?
    public var maxPastedImages: Int = 6

    public override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(UIResponderStandardEditActions.paste(_:)) {
            let pb = UIPasteboard.general
            return PasteboardBehavior.canPaste(
                hasStrings: pb.hasStrings,
                hasURLs: pb.hasURLs,
                hasImages: pb.hasImages,
                acceptsImages: acceptsImages
            )
        }
        return super.canPerformAction(action, withSender: sender)
    }

    public override func paste(_ sender: Any?) {
        let pb = UIPasteboard.general
        if acceptsImages && pb.hasImages, let images = pb.images, !images.isEmpty {
            onPasteImages?(Array(images.prefix(maxPastedImages)))
            // When copying a screenshot or photo from iOS, avoid also pasting a raw local/temp URL alongside it.
            if !pb.hasStrings {
                return
            }
        }
        if pb.hasStrings {
            super.paste(sender)
            return
        }
        if let url = pb.url {
            insertText(url.absoluteString)
            return
        }
        super.paste(sender)
    }
}

/// auto-sizing native iOS multiline text input with reliable text, URL, and image/screenshot paste.
/// Replaces SwiftUI `TextField(..., axis: .vertical)` and `TextEditor` (which fail to paste images and
/// inconsistently surface the Paste menu when empty or embedded in Forms).
public struct PasteAwareTextView: UIViewRepresentable {
    @Binding public var text: String
    @Binding public var isFocused: Bool

    public let placeholder: String
    public let textColor: UIColor
    public let placeholderColor: UIColor
    public let tintColor: UIColor
    public let font: UIFont
    public let minHeight: CGFloat
    public let maxHeight: CGFloat
    public let acceptsImages: Bool
    public let inlineStyle: ComposerInlineStyle?
    public let onPasteImages: (([UIImage]) -> Void)?

    public init(
        text: Binding<String>,
        isFocused: Binding<Bool> = .constant(false),
        placeholder: String,
        textColor: UIColor,
        placeholderColor: UIColor,
        tintColor: UIColor,
        font: UIFont,
        minHeight: CGFloat = 36,
        maxHeight: CGFloat = 120,
        acceptsImages: Bool = true,
        inlineStyle: ComposerInlineStyle? = nil,
        onPasteImages: (([UIImage]) -> Void)? = nil
    ) {
        self._text = text
        self._isFocused = isFocused
        self.placeholder = placeholder
        self.textColor = textColor
        self.placeholderColor = placeholderColor
        self.tintColor = tintColor
        self.font = font
        self.minHeight = minHeight
        self.maxHeight = maxHeight
        self.acceptsImages = acceptsImages
        self.inlineStyle = inlineStyle
        self.onPasteImages = onPasteImages
    }

    /// Shared UITextView input trait configuration: disables iOS smart quotes/dashes so bilingual
    /// keyboards never turn straight quotes into mismatched “ / » / « characters.
    public static func applyInputTraits(to textView: UITextView) {
        textView.autocapitalizationType = .sentences
        textView.autocorrectionType = .default
        textView.smartQuotesType = .no
        textView.smartDashesType = .no
    }

    public func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    public func makeUIView(context: Context) -> PasteableUITextView {
        let tv = PasteableUITextView()
        tv.delegate = context.coordinator
        tv.backgroundColor = .clear
        tv.font = font
        tv.textColor = textColor
        tv.tintColor = tintColor
        tv.isEditable = true
        tv.isSelectable = true
        tv.isScrollEnabled = false
        tv.alwaysBounceVertical = false
        tv.showsVerticalScrollIndicator = true
        tv.textContainerInset = UIEdgeInsets(top: 8, left: 4, bottom: 8, right: 4)
        tv.textContainer.lineFragmentPadding = 0
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.adjustsFontForContentSizeCategory = true
        Self.applyInputTraits(to: tv)
        tv.acceptsImages = acceptsImages
        tv.onPasteImages = onPasteImages

        let label = UILabel()
        label.text = placeholder
        label.font = font
        label.textColor = placeholderColor
        label.numberOfLines = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        label.isUserInteractionEnabled = false
        tv.addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: tv.topAnchor, constant: 8),
            label.leadingAnchor.constraint(equalTo: tv.leadingAnchor, constant: 4),
            label.trailingAnchor.constraint(lessThanOrEqualTo: tv.trailingAnchor, constant: -4),
        ])
        context.coordinator.placeholderLabel = label
        label.isHidden = !text.isEmpty
        return tv
    }

    public func updateUIView(_ tv: PasteableUITextView, context: Context) {
        context.coordinator.parent = self
        tv.acceptsImages = acceptsImages
        tv.onPasteImages = onPasteImages

        let styleChanged = context.coordinator.lastInlineStyle != inlineStyle
        context.coordinator.lastInlineStyle = inlineStyle

        if let inlineStyle, inlineStyle.resolved.expressive {
            tv.typingAttributes = inlineStyle.typingAttributes()
            if tv.markedTextRange == nil && (tv.text != text || styleChanged || context.coordinator.lastStyledText != text) {
                context.coordinator.applyInlineStyle(to: tv, raw: text, style: inlineStyle)
            }
        } else {
            context.coordinator.lastStyledText = nil
            if styleChanged || tv.text != text {
                let saved = tv.selectedRange
                tv.attributedText = NSAttributedString(string: text, attributes: [
                    .font: font,
                    .foregroundColor: textColor,
                ])
                let maxLen = (tv.text as NSString).length
                let loc = min(saved.location, maxLen)
                let len = min(saved.length, maxLen - loc)
                tv.selectedRange = NSRange(location: loc, length: len)
            }
            if tv.textColor != textColor {
                tv.textColor = textColor
            }
            if tv.font != font {
                tv.font = font
            }
            tv.typingAttributes = [
                .font: font,
                .foregroundColor: textColor,
            ]
        }
        if tv.tintColor != tintColor {
            tv.tintColor = tintColor
        }
        if let ph = context.coordinator.placeholderLabel {
            if ph.text != placeholder { ph.text = placeholder }
            if ph.textColor != placeholderColor { ph.textColor = placeholderColor }
            if ph.font != font { ph.font = font }
            ph.isHidden = !text.isEmpty
        }

        if isFocused && !tv.isFirstResponder {
            DispatchQueue.main.async {
                if !tv.isFirstResponder { tv.becomeFirstResponder() }
            }
        } else if !isFocused && tv.isFirstResponder {
            DispatchQueue.main.async {
                if tv.isFirstResponder { tv.resignFirstResponder() }
            }
        }
    }

    @available(iOS 16.0, *)
    public func sizeThatFits(_ proposal: ProposedViewSize, uiView: PasteableUITextView, context: Context) -> CGSize? {
        let width = max(proposal.width ?? uiView.bounds.width, 60)
        let fitting = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let clamped = ceil(min(max(fitting.height, minHeight), maxHeight))
        let shouldScroll = fitting.height > maxHeight + 1
        if uiView.isScrollEnabled != shouldScroll {
            uiView.isScrollEnabled = shouldScroll
        }
        return CGSize(width: width, height: clamped)
    }

    public final class Coordinator: NSObject, UITextViewDelegate {
        var parent: PasteAwareTextView
        weak var placeholderLabel: UILabel?
        var lastInlineStyle: ComposerInlineStyle?
        var lastStyledText: String?
        private var isApplyingStyle = false

        init(_ parent: PasteAwareTextView) {
            self.parent = parent
        }

        func applyInlineStyle(to textView: UITextView, raw: String, style: ComposerInlineStyle) {
            guard !isApplyingStyle, textView.markedTextRange == nil else { return }
            isApplyingStyle = true
            defer { isApplyingStyle = false }
            let saved = textView.selectedRange
            let styled = style.attributedText(for: raw)
            textView.attributedText = styled
            let maxLen = styled.length
            let loc = min(saved.location, maxLen)
            let len = min(saved.length, maxLen - loc)
            textView.selectedRange = NSRange(location: loc, length: len)
            textView.typingAttributes = style.typingAttributes()
            lastStyledText = raw
        }

        public func textViewDidChange(_ textView: UITextView) {
            guard !isApplyingStyle else { return }
            let current = textView.text ?? ""
            placeholderLabel?.isHidden = !current.isEmpty
            if let inlineStyle = parent.inlineStyle, inlineStyle.resolved.expressive, textView.markedTextRange == nil {
                applyInlineStyle(to: textView, raw: current, style: inlineStyle)
            }
            if parent.text != current {
                parent.text = current
            }
            textView.invalidateIntrinsicContentSize()
        }

        public func textViewDidBeginEditing(_ textView: UITextView) {
            if !parent.isFocused {
                DispatchQueue.main.async {
                    self.parent.isFocused = true
                }
            }
        }

        public func textViewDidEndEditing(_ textView: UITextView) {
            if parent.isFocused {
                DispatchQueue.main.async {
                    self.parent.isFocused = false
                }
            }
        }
    }
}
