import SwiftUI

/// Whose bubble a message is in. Between two only: a group and a room stay flat, as on the web (`chat-lines.ts` `is1to1Dm`).
enum DmSide: CaseIterable {
    case mine, theirs
}

extension RooftopPalette {
    /// What tints one's own bubble, over `surfaceElevated`.
    var bubbleTint: Color { accent.opacity(isLight ? 0.13 : 0.20) }

    /// What lies on a bubble stands out from it as it does from the page. One's own is tinted already: a second wash is
    /// lighter there, or the words on it could not be read.
    func onBubble(_ side: DmSide) -> RooftopPalette {
        RooftopPalette(
            id: id, isLight: isLight, bg: bg, surface: surface, surfaceElevated: surfaceHighlight, surfaceHighlight: surfaceHighlight,
            border: border, textPrimary: textPrimary, textSecondary: textSecondary, textMuted: textMuted, accent: accent,
            accentSoft: side == .mine ? accent.opacity(0.10) : accentSoft, accentText: accentText,
            success: success, warning: warning, danger: danger, dangerText: dangerText
        )
    }
}
