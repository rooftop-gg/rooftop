import SwiftUI
import UIKit

/// What a finger drew on a capture. Kept as shares of the picture, so that what is seen small is what leaves large.
struct ShotMarks: Equatable {
    enum Tool: Hashable { case circle, hide }

    struct Stroke: Equatable {
        let tool: Tool
        var points: [CGPoint]
    }

    private(set) var strokes: [Stroke] = []
    private var drawing = false

    var isEmpty: Bool { strokes.isEmpty }

    /// The finger moves on the picture, shown at `size`.
    mutating func draw(_ tool: Tool, at point: CGPoint, in size: CGSize) {
        guard size.width > 0, size.height > 0 else { return }
        let spot = CGPoint(x: min(max(point.x / size.width, 0), 1), y: min(max(point.y / size.height, 0), 1))
        if drawing, !strokes.isEmpty {
            strokes[strokes.count - 1].points.append(spot)
        } else {
            strokes.append(Stroke(tool: tool, points: [spot]))
            drawing = true
        }
    }

    mutating func lift() { drawing = false }
    mutating func undo() { if !strokes.isEmpty { strokes.removeLast() }; drawing = false }
    mutating func clear() { strokes = []; drawing = false }

    static func width(_ tool: Tool, in size: CGSize) -> CGFloat {
        (tool == .hide ? 20 : 4.5) * max(size.width, size.height) / 420
    }

    /// One touch marks too: its line goes back to where it starts.
    static func path(_ stroke: Stroke, in size: CGSize) -> Path {
        Path { path in
            guard let first = stroke.points.first else { return }
            path.move(to: CGPoint(x: first.x * size.width, y: first.y * size.height))
            for point in stroke.points.count > 1 ? Array(stroke.points.dropFirst()) : [first] {
                path.addLine(to: CGPoint(x: point.x * size.width, y: point.y * size.height))
            }
        }
    }

    static func color(_ tool: Tool) -> UIColor {
        tool == .hide ? .black : UIColor(red: 1, green: 0.23, blue: 0.19, alpha: 1)
    }

    /// The picture with its marks in it: nothing of what is hidden is left in what comes out. Nil when it could not be made.
    func burned(into image: UIImage) -> Data? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = image.scale
        format.opaque = true
        return UIGraphicsImageRenderer(size: image.size, format: format).image { paper in
            image.draw(in: CGRect(origin: .zero, size: image.size))
            paper.cgContext.setLineCap(.round)
            paper.cgContext.setLineJoin(.round)
            for stroke in strokes {
                paper.cgContext.setStrokeColor(Self.color(stroke.tool).cgColor)
                paper.cgContext.setLineWidth(Self.width(stroke.tool, in: image.size))
                paper.cgContext.addPath(Self.path(stroke, in: image.size).cgPath)
                paper.cgContext.strokePath()
            }
        }
        .jpegData(compressionQuality: 0.8)
    }
}
