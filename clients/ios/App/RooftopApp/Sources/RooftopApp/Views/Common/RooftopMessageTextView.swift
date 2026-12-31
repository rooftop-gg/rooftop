import Foundation
import SwiftUI

/// Canonical iOS SwiftUI base message text renderer shared across room chat, DMs, and live style previews.
/// Executes `RooftopMarkdown.format()` (verified against `shared/format.cases.json`) and layers
/// `persona.style` via `RooftopChatStyleEngine.resolveStyleForView()` (verified against
/// `shared/text-style-contract.json`), matching Web, Desktop Rust GPUI, and Android Compose.
public struct RooftopMessageTextView: View {
    public let raw: String
    public let persona: MessagePersona?
    public let styleView: ChatStyleView
    public let roomBg: String?
    public let fontScale: Double
    public let isFrench: Bool
    private let mentionTarget: ((String) -> (name: String, id: String?)?)?
    private let onMention: ((String) -> Void)?
    public let onCopyCode: (String) -> Void

    @Environment(\.rooftopPalette) private var palette
    @State private var revealedSpoilers: Set<Int> = []
    /// How much the iPhone's own text size enlarges a message, on top of the size chosen in the app.
    @ScaledMetric(relativeTo: .subheadline) private var systemScale: CGFloat = 1
    private var textScale: Double { fontScale * Double(systemScale) }

    public init(
        raw: String,
        persona: MessagePersona? = nil,
        styleView: ChatStyleView = .full,
        roomBg: String? = nil,
        fontScale: Double = 1.0,
        isFrench: Bool = true,
        mentionTarget: ((String) -> (name: String, id: String?)?)? = nil,
        onMention: ((String) -> Void)? = nil,
        onCopyCode: @escaping (String) -> Void = { _ in }
    ) {
        self.raw = raw
        self.persona = persona
        self.styleView = styleView
        self.roomBg = roomBg
        self.fontScale = fontScale
        self.isFrench = isFrench
        self.mentionTarget = mentionTarget
        self.onMention = onMention
        self.onCopyCode = onCopyCode
    }

    public static func chatSurfaces(for palette: RooftopPalette, roomBg: String? = nil) -> [String] {
        switch palette.id {
        case .obsidian:
            return RooftopChatStyleEngine.chatTextSurfaces(s0: "#111216", s1: "#181A20", s2: "#20232C", accent: "#6554FA", roomBg: roomBg)
        case .onyx:
            return RooftopChatStyleEngine.chatTextSurfaces(s0: "#000000", s1: "#0D0D11", s2: "#16161D", accent: "#6D5CFF", roomBg: roomBg)
        case .sumi:
            return RooftopChatStyleEngine.chatTextSurfaces(s0: "#1A1D1E", s1: "#222628", s2: "#2A2F32", accent: "#6E95AB", roomBg: roomBg)
        case .ruri:
            return RooftopChatStyleEngine.chatTextSurfaces(s0: "#10172C", s1: "#16203B", s2: "#1D2A4C", accent: "#4470EE", roomBg: roomBg)
        case .hinoki:
            return RooftopChatStyleEngine.chatTextSurfaces(s0: "#1B1713", s1: "#241E19", s2: "#2E2620", accent: "#C7925B", roomBg: roomBg)
        case .paper:
            return RooftopChatStyleEngine.chatTextSurfaces(s0: "#F4F2ED", s1: "#FFFFFF", s2: "#ECE9E2", accent: "#5645E8", roomBg: roomBg)
        }
    }

    public static func font(for chatFont: ChatFont, size: CGFloat, bold: Bool, italic: Bool) -> Font {
        let scaled = size * CGFloat(chatFont.scale)
        var f: Font
        switch chatFont {
        case .modern:
            return .ui(size: scaled, weight: bold ? .bold : .regular, italic: italic)
        case .chronicle:
            f = .system(size: scaled, weight: bold ? .bold : .regular, design: .serif)
        case .terminal:
            f = .system(size: scaled, weight: bold ? .bold : .regular, design: .monospaced)
        case .msn:
            f = .system(size: scaled, weight: bold ? .bold : .regular, design: .rounded)
        case .impact:
            f = .system(size: scaled, weight: bold ? .black : .heavy, design: .default)
        }
        if italic { f = f.italic() }
        return f
    }

    public var body: some View {
        let surfaces = Self.chatSurfaces(for: palette, roomBg: roomBg)
        let resolved = RooftopChatStyleEngine.resolveStyleForView(
            persona?.style,
            primaryHex: persona?.color,
            view: styleView,
            isLight: palette.isLight,
            surfaces: surfaces
        )
        let blocks: [RooftopMarkdown.Block] = RooftopMarkdown.hasFormat(raw)
            ? RooftopMarkdown.format(raw)
            : [.para([.text(raw)])]
        let (firstWords, lastWords) = RooftopMarkdown.wordBlockEnds(blocks)
        let spoilerCounter = SpoilerCounter()

        let content = VStack(alignment: .leading, spacing: 5) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { idx, block in
                let openGlyph = (idx == firstWords) ? resolved.frameOpen : ""
                let closeGlyph = (idx == lastWords) ? resolved.frameClose : ""
                renderBlock(
                    block,
                    openGlyph: openGlyph,
                    closeGlyph: closeGlyph,
                    resolved: resolved,
                    surfaces: surfaces,
                    spoilerCounter: spoilerCounter
                )
            }
        }
        .fontWidth(resolved.font == .impact ? .condensed : .standard)
        .tint(palette.accentText)
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == "rooftop-mention" {
                onMention?(url.lastPathComponent)
                return .handled
            }
            if url.scheme == "rooftop-spoiler", let host = url.host, let idx = Int(host) {
                revealedSpoilers.insert(idx)
                return .handled
            }
            let ofRooftop = url.host.map { $0.lowercased() }.map { $0 == "rooftop.gg" || $0.hasSuffix(".rooftop.gg") } ?? false
            // iOS hands an app's own links to the browser: opened here. One to a message (`m=`) opens its room, not yet at that message.
            if url.scheme?.lowercased() == "rooftop"
                || (ofRooftop && (url.path.hasPrefix("/i/") || url.path.hasPrefix("/u/") || url.path == "/join")) {
                NotificationCenter.default.post(name: RooftopEvents.openURL, object: url)
                return .handled
            }
            return .systemAction
        })

        if let pill = resolved.pill {
            content
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(Color(hexString: pill.pillBg) ?? palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .stroke(Color(hexString: pill.border) ?? palette.border, lineWidth: 1)
                )
        } else {
            content
        }
    }

    @ViewBuilder
    private func renderBlock(
        _ block: RooftopMarkdown.Block,
        openGlyph: String,
        closeGlyph: String,
        resolved: ResolvedMessageStyle,
        surfaces: [String],
        spoilerCounter: SpoilerCounter
    ) -> some View {
        let baseSize = CGFloat(15.0 * textScale)
        let defaultColor = resolved.pill.flatMap { Color(hexString: $0.pillText) } ?? palette.textPrimary

        switch block {
        case .para(let nodes):
            Text(buildInlineAttributed(
                nodes,
                openGlyph: openGlyph,
                closeGlyph: closeGlyph,
                baseSize: baseSize,
                baseBold: false,
                baseColor: defaultColor,
                resolved: resolved,
                surfaces: surfaces,
                spoilerCounter: spoilerCounter
            ))
            .tracking(CGFloat(resolved.font.letterSpacingEm) * baseSize)
            .fixedSize(horizontal: false, vertical: true)

        case .heading(let level, let nodes):
            let hSize: CGFloat = level == 1 ? CGFloat(20.0 * textScale) : (level == 2 ? CGFloat(17.5 * textScale) : CGFloat(15.5 * textScale))
            Text(buildInlineAttributed(
                nodes,
                openGlyph: openGlyph,
                closeGlyph: closeGlyph,
                baseSize: hSize,
                baseBold: true,
                baseColor: defaultColor,
                resolved: resolved,
                surfaces: surfaces,
                spoilerCounter: spoilerCounter
            ))
            .tracking(CGFloat(resolved.font.letterSpacingEm) * hSize)
            .fixedSize(horizontal: false, vertical: true)

        case .subtext(let nodes):
            let subSize = CGFloat(12.0 * textScale)
            Text(buildInlineAttributed(
                nodes,
                openGlyph: openGlyph,
                closeGlyph: closeGlyph,
                baseSize: subSize,
                baseBold: false,
                baseColor: palette.textMuted,
                resolved: resolved,
                surfaces: surfaces,
                spoilerCounter: spoilerCounter
            ))
            .fixedSize(horizontal: false, vertical: true)

        case .list(_, let items):
            VStack(alignment: .leading, spacing: 3) {
                ForEach(Array(items.enumerated()), id: \.offset) { ii, item in
                    let itemOpen = (ii == 0) ? openGlyph : ""
                    let itemClose = (ii == items.count - 1) ? closeGlyph : ""
                    let marker = item.marker ?? (item.indent == 0 ? "•" : "◦")
                    let markerColor = resolved.expressive ? (Color(hexString: resolved.accent) ?? palette.textPrimary) : palette.textMuted
                    let markerFont: Font = resolved.expressive
                        ? RooftopMessageTextView.font(for: resolved.font, size: baseSize, bold: resolved.bold, italic: resolved.italic)
                        : .ui(size: baseSize, weight: .semibold)
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if !itemOpen.isEmpty {
                            Text(itemOpen)
                                .font(markerFont)
                                .foregroundColor(Color(hexString: resolved.frameColor) ?? markerColor)
                        }
                        Text(marker)
                            .font(markerFont)
                            .foregroundColor(markerColor)
                        Text(buildInlineAttributed(
                            item.children,
                            openGlyph: "",
                            closeGlyph: itemClose,
                            baseSize: baseSize,
                            baseBold: false,
                            baseColor: defaultColor,
                            resolved: resolved,
                            surfaces: surfaces,
                            spoilerCounter: spoilerCounter
                        ))
                        .tracking(CGFloat(resolved.font.letterSpacingEm) * baseSize)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.leading, CGFloat(item.indent * 16))
                }
            }

        case .quote(let nodes):
            // Draw the quote bar as a leading overlay so the shape never claims vertical space
            // inside VStack/LazyVStack and squeezes or truncates following paragraphs.
            Text(buildInlineAttributed(
                nodes,
                openGlyph: openGlyph,
                closeGlyph: closeGlyph,
                baseSize: baseSize,
                baseBold: false,
                baseColor: palette.textSecondary,
                resolved: resolved,
                surfaces: surfaces,
                spoilerCounter: spoilerCounter
            ))
            .tracking(CGFloat(resolved.font.letterSpacingEm) * baseSize)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, 11)
            .padding(.vertical, 2)
            .overlay(alignment: .leading) {
                RoundedRectangle(cornerRadius: 4)
                    .fill(palette.textMuted)
                    .frame(width: 3)
                    .padding(.vertical, 2)
            }

        case .codeblock(let code, let lang):
            codeBlockCard(code: code, lang: lang)
        }
    }

    @ViewBuilder
    private func codeBlockCard(code: String, lang: String?) -> some View {
        let tokens = RooftopMarkdown.highlightCode(code, lang: lang)
        let highlighted: AttributedString = {
            var attr = AttributedString()
            for tok in tokens {
                var part = AttributedString(tok.text)
                part.font = .system(size: CGFloat(12.5 * textScale), weight: tok.kind == .keyword ? .semibold : .regular, design: .monospaced)
                switch tok.kind {
                case .plain: part.foregroundColor = palette.textPrimary
                case .keyword: part.foregroundColor = Color(hex: 0xC792EA) // design-ok: syntax highlight token
                case .string: part.foregroundColor = Color(hex: 0xA5E075) // design-ok: syntax highlight token
                case .comment:
                    part.foregroundColor = palette.textMuted
                    part.font = Font.system(size: CGFloat(12.5 * textScale), design: .monospaced).italic()
                case .number: part.foregroundColor = Color(hex: 0xF78C6C) // design-ok: syntax highlight token
                case .type: part.foregroundColor = Color(hex: 0x82AAFF) // design-ok: syntax highlight token
                }
                attr.append(part)
            }
            return attr
        }()

        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text((lang?.isEmpty == false ? lang! : "code").uppercased())
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .foregroundColor(palette.textMuted)
                Spacer()
                Button {
                    onCopyCode(code)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "doc.on.doc")
                            .font(.icon(size: 10, weight: .semibold))
                        Text(isFrench ? "Copier" : "Copy")
                            .font(.ui(size: 11, weight: .semibold))
                    }
                    .foregroundColor(palette.textSecondary)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(palette.surfaceHighlight.opacity(0.6))

            ScrollView(.horizontal, showsIndicators: false) {
                Text(highlighted)
                    .padding(10)
            }
        }
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))
    }

    private static let mentionRegex: NSRegularExpression? = try? NSRegularExpression(pattern: #"(?<![\p{L}\p{N}_])(@[\p{L}\p{N}_.\-]{1,32})"#)

    private final class SpoilerCounter {
        var next = 0
    }

    private struct ActiveMdState {
        var bold = false
        var italic = false
        var underline = false
        var strike = false
        var hiddenSpoilerIndex: Int? = nil
        var revealedSpoiler = false
    }

    private func buildInlineAttributed(
        _ nodes: [RooftopMarkdown.Inline],
        openGlyph: String,
        closeGlyph: String,
        baseSize: CGFloat,
        baseBold: Bool,
        baseColor: Color,
        resolved: ResolvedMessageStyle,
        surfaces: [String],
        spoilerCounter: SpoilerCounter
    ) -> AttributedString {
        var out = AttributedString()
        let frameColor = Color(hexString: resolved.frameColor) ?? palette.accent

        if !openGlyph.isEmpty {
            var pre = AttributedString(openGlyph)
            pre.font = Self.font(for: resolved.font, size: baseSize, bold: true, italic: false)
            pre.foregroundColor = frameColor
            out.append(pre)
        }

        func appendColorized(_ piece: String, md: ActiveMdState) {
            guard !piece.isEmpty else { return }
            let effBold = baseBold || md.bold || resolved.bold
            let effItalic = md.italic || resolved.italic
            let effUnderline = md.underline || resolved.underline
            let effStrike = md.strike || resolved.strike
            let pieceFont = Self.font(for: resolved.font, size: baseSize, bold: effBold, italic: effItalic)

            if !resolved.expressive || resolved.mode == .plain || resolved.mode == .pill {
                var part = AttributedString(piece)
                part.font = pieceFont
                part.foregroundColor = baseColor
                if effUnderline {
                    part.underlineStyle = resolved.underline
                        ? Text.LineStyle(pattern: .solid, color: Color(hexString: resolved.accent))
                        : .single
                }
                if effStrike { part.strikethroughStyle = .single }
                if md.revealedSpoiler { part.backgroundColor = palette.surfaceHighlight }
                out.append(part)
                return
            }

            let stylePalette = RooftopChatStyleEngine.resolveStylePalette(persona?.style, primaryHex: persona?.color)
            let runs = RooftopChatStyleEngine.colorizeRun(
                piece,
                mode: resolved.mode,
                primary: resolved.primary,
                secondary: resolved.secondary,
                isLight: palette.isLight,
                surfaces: surfaces,
                palette: stylePalette
            )
            for run in runs {
                var part = AttributedString(run.text)
                part.font = pieceFont
                part.foregroundColor = run.color.flatMap { Color(hexString: $0) } ?? baseColor
                if effUnderline {
                    part.underlineStyle = resolved.underline
                        ? Text.LineStyle(pattern: .solid, color: Color(hexString: resolved.accent))
                        : .single
                }
                if effStrike { part.strikethroughStyle = .single }
                if md.revealedSpoiler { part.backgroundColor = palette.surfaceHighlight }
                out.append(part)
            }
        }

        func appendPlainWithMentions(_ piece: String, md: ActiveMdState) {
            guard !piece.isEmpty else { return }
            let effBold = baseBold || md.bold || resolved.bold
            let effItalic = md.italic || resolved.italic
            let effUnderline = md.underline || resolved.underline
            let effStrike = md.strike || resolved.strike

            let rpSegs = resolved.rp
                ? RooftopChatStyleEngine.parseRpSegments(piece)
                : [RpSegment(kind: .normal, text: piece)]

            for seg in rpSegs {
                switch seg.kind {
                case .ooc:
                    var part = AttributedString(seg.text)
                    part.font = .system(size: baseSize * 0.92, weight: effBold ? .bold : .regular)
                    part.foregroundColor = palette.textMuted
                    if md.revealedSpoiler { part.backgroundColor = palette.surfaceHighlight }
                    out.append(part)
                case .action:
                    var part = AttributedString(seg.text)
                    part.font = Self.font(for: resolved.font, size: baseSize, bold: effBold, italic: true)
                    part.foregroundColor = palette.textSecondary
                    if md.revealedSpoiler { part.backgroundColor = palette.surfaceHighlight }
                    out.append(part)
                case .normal:
                    if let regex = Self.mentionRegex {
                        let nsText = seg.text as NSString
                        let matches = regex.matches(in: seg.text, range: NSRange(location: 0, length: nsText.length))
                        var cursor = 0
                        for m in matches {
                            var r = m.range(at: 1)
                            guard r.location >= cursor else { continue }
                            let candidate = mentionTarget?(nsText.substring(from: r.location + 1))
                            if let candidate { r.length = 1 + candidate.name.utf16.count }
                            if r.location > cursor {
                                appendColorized(nsText.substring(with: NSRange(location: cursor, length: r.location - cursor)), md: md)
                            }
                            let mention = nsText.substring(with: r)
                            var part = AttributedString(mention)
                            if let candidate, let id = candidate.id, !["everyone", "here", "tous", "ici"].contains(candidate.name.lowercased()) {
                                part.link = URL(string: "rooftop-mention://profile")?.appendingPathComponent(id, isDirectory: false)
                            }
                            part.font = Self.font(for: resolved.font, size: baseSize, bold: true, italic: effItalic)
                            part.foregroundColor = palette.accentText
                            part.backgroundColor = palette.accentSoft
                            if effUnderline {
                    part.underlineStyle = resolved.underline
                        ? Text.LineStyle(pattern: .solid, color: Color(hexString: resolved.accent))
                        : .single
                }
                            if effStrike { part.strikethroughStyle = .single }
                            out.append(part)
                            cursor = r.location + r.length
                        }
                        if cursor < nsText.length {
                            appendColorized(nsText.substring(from: cursor), md: md)
                        }
                    } else {
                        appendColorized(seg.text, md: md)
                    }
                }
            }
        }

        func appendTextLeaf(_ chunk: String, md: ActiveMdState) {
            guard !chunk.isEmpty else { return }
            if let spIdx = md.hiddenSpoilerIndex {
                var part = AttributedString(chunk)
                part.font = Self.font(for: resolved.font, size: baseSize, bold: baseBold || md.bold || resolved.bold, italic: md.italic || resolved.italic)
                part.foregroundColor = palette.textMuted
                part.backgroundColor = palette.textMuted
                part.link = URL(string: "rooftop-spoiler://\(spIdx)")
                out.append(part)
                return
            }

            // The links of `shared/links.ts`: http and https only, without the punctuation that follows them.
            var cursor = chunk.startIndex
            for link in MessageLinks.find(in: chunk) {
                appendPlainWithMentions(String(chunk[cursor..<link.range.lowerBound]), md: md)
                var linkPart = AttributedString(String(chunk[link.range]))
                linkPart.font = Self.font(for: resolved.font, size: baseSize, bold: baseBold || md.bold || resolved.bold, italic: md.italic || resolved.italic)
                linkPart.foregroundColor = palette.accentText
                linkPart.underlineStyle = .single
                linkPart.link = link.url
                out.append(linkPart)
                cursor = link.range.upperBound
            }
            appendPlainWithMentions(String(chunk[cursor...]), md: md)
        }

        func walk(_ list: [RooftopMarkdown.Inline], md: ActiveMdState) {
            for node in list {
                switch node {
                case .text(let s):
                    appendTextLeaf(s, md: md)
                case .code(let s):
                    var part = AttributedString(s)
                    part.font = .system(size: baseSize * 0.9, design: .monospaced)
                    if let spIdx = md.hiddenSpoilerIndex {
                        part.foregroundColor = palette.textMuted
                        part.backgroundColor = palette.textMuted
                        part.link = URL(string: "rooftop-spoiler://\(spIdx)")
                    } else {
                        part.foregroundColor = palette.textPrimary
                        part.backgroundColor = palette.surfaceHighlight
                    }
                    out.append(part)
                case .marked(let mark, let children):
                    var next = md
                    switch mark {
                    case .bold: next.bold = true
                    case .italic: next.italic = true
                    case .underline: next.underline = true
                    case .strike: next.strike = true
                    case .spoiler:
                        let idx = spoilerCounter.next
                        spoilerCounter.next += 1
                        if revealedSpoilers.contains(idx) {
                            next.hiddenSpoilerIndex = nil
                            next.revealedSpoiler = true
                        } else {
                            next.hiddenSpoilerIndex = idx
                            next.revealedSpoiler = false
                        }
                    }
                    walk(children, md: next)
                }
            }
        }

        walk(nodes, md: ActiveMdState())

        if !closeGlyph.isEmpty {
            var post = AttributedString(closeGlyph)
            post.font = Self.font(for: resolved.font, size: baseSize, bold: true, italic: false)
            post.foregroundColor = frameColor
            out.append(post)
        }
        return out
    }
}
