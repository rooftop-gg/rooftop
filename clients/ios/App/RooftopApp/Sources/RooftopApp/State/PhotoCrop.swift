import UIKit

/// Where the round frame sits on a photo. Counted in sides of the frame, so the screen, the small preview and the picture
/// sent all read the same numbers.
struct PhotoCrop: Equatable {
    /// The square picture sent, in pixels.
    static let side: CGFloat = 512
    static let zooms: ClosedRange<CGFloat> = 1...4

    /// The photo, upright.
    let photo: CGSize
    private(set) var zoom: CGFloat = 1
    /// How far the middle of the photo is from the middle of the frame.
    private(set) var shift: CGSize = .zero

    let banner: Bool
    var ratio: CGFloat { banner ? 3 : 1 }

    init(photo: CGSize, banner: Bool = false) {
        self.photo = photo
        self.banner = banner
    }

    /// The photo as drawn: at 1, its short side fills the frame.
    var drawn: CGSize {
        let short = max(min(photo.width, photo.height * ratio), 1)
        return CGSize(width: photo.width / short * zoom, height: photo.height / short * zoom)
    }

    mutating func move(to wanted: CGSize) {
        let most = CGSize(width: max(0, (drawn.width - 1) / 2), height: max(0, (drawn.height - 1 / ratio) / 2))
        shift = CGSize(width: min(max(wanted.width, -most.width), most.width), height: min(max(wanted.height, -most.height), most.height))
    }

    /// What is in the middle of the frame stays there.
    mutating func magnify(to wanted: CGFloat) {
        let next = min(max(wanted, Self.zooms.lowerBound), Self.zooms.upperBound)
        let by = next / zoom
        zoom = next
        move(to: CGSize(width: shift.width * by, height: shift.height * by))
    }

    mutating func recenter() {
        zoom = 1
        shift = .zero
    }

    /// Where the whole photo goes on a square of that side, for the frame to be the square.
    func place(on side: CGFloat) -> CGRect {
        let size = CGSize(width: drawn.width * side, height: drawn.height * side)
        return CGRect(x: (side - size.width) / 2 + shift.width * side, y: (side / ratio - size.height) / 2 + shift.height * side, width: size.width, height: size.height)
    }

    /// Only the framed pixels are sent.
    func cut(_ picture: UIImage) -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let whole = banner ? CGSize(width: 1200, height: 400) : CGSize(width: Self.side, height: Self.side)
        return UIGraphicsImageRenderer(size: whole, format: format).jpegData(withCompressionQuality: 0.9) { _ in
            // A photo with holes in it: JPEG has none.
            UIColor.black.setFill()
            UIRectFill(CGRect(origin: .zero, size: whole))
            picture.draw(in: place(on: whole.width))
        }
    }
}
