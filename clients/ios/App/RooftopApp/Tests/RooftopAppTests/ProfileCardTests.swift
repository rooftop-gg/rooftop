import UIKit
import XCTest
@testable import RooftopApp

/// One's card, changed where it shows: what is sent, what is taken back, and how a photo is framed.
@MainActor
final class ProfileCardTests: XCTestCase {
    func testBannerCropAndClear() {
        var crop = PhotoCrop(photo: CGSize(width: 900, height: 1200), banner: true)
        XCTAssertEqual(crop.place(on: 900).minY, -450, accuracy: 0.001)
        crop.move(to: CGSize(width: 0, height: -100))
        XCTAssertEqual(crop.place(on: 900).maxY, 300, accuracy: 0.001)
        XCTAssertTrue(ProfileChange.banner(nil).patch["profileBanner"] is NSNull)
    }

    private func model() -> AppModel {
        let suite = "gg.rooftop.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        return AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
    }

    // MARK: - What is sent

    func testOnlyWhatChangedIsSent() {
        let each: [(ProfileChange, String)] = [(.name("Mia"), "name"), (.mood("Au calme"), "mood"), (.color("#18A866"), "color"), (.avatar("preset:3"), "avatar"), (.avatar(nil), "avatar")]
        for (change, key) in each {
            XCTAssertEqual(Set(change.patch.keys), ["id", key], "\(change)")
            XCTAssertTrue(JSONSerialization.isValidJSONObject(change.patch))
        }
        XCTAssertTrue(ProfileChange.avatar(nil).patch["avatar"] is NSNull, "the first picture comes back")
        XCTAssertEqual(ProfileChange.mood("").patch["mood"] as? String, "")
    }

    func testARefusalTakesBackThatChangeAlone() {
        let before = ProfileWorn(name: "Mia", mood: "", avatar: nil, color: "#5643F0")
        var worn = before
        worn.wear(.name("Admin"))
        worn.wear(.color("#18A866"))
        worn.undo(.name("Admin"), before)
        XCTAssertEqual(worn, ProfileWorn(name: "Mia", mood: "", avatar: nil, color: "#18A866"))
    }

    func testAnswersGoToTheChangesInOrder() {
        var saves = ProfileSaves()
        var said: [String] = []
        XCTAssertFalse(saves.answered(.refused), "a refusal of something else is not taken")
        _ = saves.ask(.name("A")) { said.append("name \($0)") }
        let color = saves.ask(.color("#18A866")) { said.append("color \($0)") }
        XCTAssertTrue(saves.answered(.refused))
        XCTAssertEqual(saves.waiting, [.color("#18A866")])
        saves.silent(color)
        saves.silent(color)
        XCTAssertEqual(said, ["name refused", "color silent"])
        _ = saves.ask(.mood("Zen")) { said.append("mood \($0)") }
        saves.allSilent()
        XCTAssertEqual(said.last, "mood silent")
        XCTAssertTrue(saves.waiting.isEmpty)
    }

    func testTheServersProfileDoesNotHideWhatIsStillOnItsWay() {
        let app = model()
        var answers: [ProfileSaves.Answer] = []
        _ = app.profileSaves.ask(.color("#18A866")) { answers.append($0) }
        _ = app.profileSaves.ask(.name("Mia B")) { answers.append($0) }
        app.handleHomeEvent(.profiles([UserProfile(name: "Mia", color: "#18A866")]))
        XCTAssertEqual(answers, [.made])
        XCTAssertEqual(app.myDisplayName, "Mia B")
        XCTAssertEqual(app.myColor, "#18A866")
        app.handleHomeEvent(.error(code: "bad"))
        XCTAssertEqual(answers, [.made, .refused])
    }

    func testNothingIsSaidToBeKeptWithoutTheServer() async {
        let app = model()
        app.myDisplayName = "Mia"
        let offline = await app.saveProfile(.name("Zoe"))
        XCTAssertNotNil(offline)
        // Connected, as far as the screen knows, but nothing can leave.
        app.homeConnected = true
        let unsent = await app.saveProfile(.name("Zoe"))
        XCTAssertNotNil(unsent)
        XCTAssertEqual(app.myDisplayName, "Mia")
        XCTAssertTrue(app.profileSaves.waiting.isEmpty)
        let picture = await app.saveAvatar(Data([1]))
        XCTAssertNotNil(picture)
    }

    // MARK: - The @handle

    func testATakenHandleKeepsTheFieldOpenAndSaysWhy() async {
        let edit = HandleEdit()
        edit.start("mia")
        edit.text = "zoe"
        await edit.save(now: "mia") { _ in throw SignInRefusal(.name, status: 409, data: Data(#"{"error":"taken"}"#.utf8)) }
        XCTAssertTrue(edit.open)
        XCTAssertFalse(edit.busy)
        XCTAssertEqual(edit.text, "zoe")
        XCTAssertEqual(edit.refusal?.why(L10n(.fr)), "Ce pseudo est déjà pris.")
        edit.text = "zoe2"
        XCTAssertNil(edit.refusal, "the reason leaves as soon as it is edited")
        await edit.save(now: "mia") { _ in }
        XCTAssertFalse(edit.open)
        XCTAssertNil(edit.refusal)
    }

    func testAHandleTheServerWouldRefuseIsNotSent() async {
        let edit = HandleEdit()
        var sent: [String] = []
        for bad in ["", "ab", "_zoé", "mia b"] {
            edit.start("mia")
            edit.text = bad
            await edit.save(now: "mia") { sent.append($0) }
            XCTAssertTrue(edit.open, bad)
            XCTAssertEqual(edit.refusal?.trouble, .chars, bad)
        }
        edit.start("mia")
        await edit.save(now: "mia") { sent.append($0) }
        XCTAssertFalse(edit.open, "the same one: nothing to ask")
        XCTAssertEqual(sent, [])
    }

    // MARK: - The words

    func testProfileLimitsArePreserved() {
        XCTAssertEqual(ProfileChange.nameMax, 32)
        XCTAssertEqual(ProfileChange.moodMax, 80)
        XCTAssertEqual(ServerText.oneLine(String(repeating: "😀", count: 20), ProfileChange.nameMax).utf16.count, 32)
    }

    func testTheCardIsSaidInEveryLanguage() {
        for lang in RooftopLang.allCases where lang != .en && lang != .fr {
            for en in ["See all 32 avatars", "Color of your card and name", "Custom color", "Crop your photo", "Recenter", "Other image", "Apply", "Copy my link", "Name cannot be empty.", "32 characters at most. Your @handle does not change."] {
                XCTAssertNotEqual(L10n(lang).t(en, en), en, "\(en) \(lang.rawValue)")
            }
        }
    }

    // MARK: - The picture and the colour

    func testTheAvatarWornAlwaysShows() {
        XCTAssertEqual(ProfileAvatars.shown(worn: 3, all: false), ProfileAvatars.few)
        XCTAssertEqual(ProfileAvatars.shown(worn: nil, all: false), ProfileAvatars.few)
        let other = ProfileAvatars.shown(worn: 21, all: false)
        XCTAssertEqual(other.count, 12)
        XCTAssertEqual(other.first, 21)
        XCTAssertEqual(ProfileAvatars.shown(worn: 21, all: true), Array(0..<32))
    }

    func testTheRainbowIsTheOneOfTheOtherApps() {
        // `hueColor`, `huePlace` and `bannerGradient`, shared/banners.ts.
        XCTAssertEqual(RooftopChatStyleEngine.hueColor(0), "#D62929")
        XCTAssertEqual(RooftopChatStyleEngine.hueColor(-1), RooftopChatStyleEngine.hueColor(0))
        XCTAssertEqual(RooftopChatStyleEngine.hueColor(2), RooftopChatStyleEngine.hueColor(1))
        for place in stride(from: 0.05, to: 1, by: 0.1) {
            XCTAssertEqual(RooftopChatStyleEngine.huePlace(RooftopChatStyleEngine.hueColor(place)), place, accuracy: 0.005)
        }
        let night = RooftopChatStyleEngine.bannerGradient("#5643F0")
        XCTAssertEqual(night.mid, "#5643F0")
        XCTAssertGreaterThanOrEqual(RooftopChatStyleEngine.contrast("#FFFFFF", night.bottom), 4.5)
    }

    // MARK: - The frame

    func testAPhotoIsFramedInItsMiddleFirst() {
        XCTAssertEqual(PhotoCrop(photo: CGSize(width: 2000, height: 1000)).place(on: 100), CGRect(x: -50, y: 0, width: 200, height: 100))
        XCTAssertEqual(PhotoCrop(photo: CGSize(width: 1000, height: 1000)).place(on: 512), CGRect(x: 0, y: 0, width: 512, height: 512))
    }

    func testTheFrameNeverLeavesThePhoto() {
        var crop = PhotoCrop(photo: CGSize(width: 2000, height: 1000))
        crop.move(to: CGSize(width: 9, height: 9))
        XCTAssertEqual(crop.shift, CGSize(width: 0.5, height: 0))
        XCTAssertEqual(crop.place(on: 100).minX, 0)
        crop.magnify(to: 2)
        XCTAssertEqual(crop.shift, CGSize(width: 1, height: 0), "what is in the middle stays there")
        crop.move(to: CGSize(width: -9, height: -9))
        XCTAssertEqual(crop.shift, CGSize(width: -1.5, height: -0.5))
        crop.magnify(to: 0.1)
        XCTAssertEqual(crop.zoom, 1)
        XCTAssertEqual(crop.shift, CGSize(width: -0.5, height: 0))
        crop.magnify(to: 50)
        XCTAssertEqual(crop.zoom, PhotoCrop.zooms.upperBound)
        crop.recenter()
        XCTAssertEqual(crop, PhotoCrop(photo: CGSize(width: 2000, height: 1000)))
    }

    func testThePictureSentIsTheSquareSeen() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let photo = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 100), format: format).image { draw in
            UIColor.red.setFill()
            draw.fill(CGRect(x: 0, y: 0, width: 100, height: 100))
            UIColor.blue.setFill()
            draw.fill(CGRect(x: 100, y: 0, width: 100, height: 100))
        }
        var crop = PhotoCrop(photo: photo.size)
        crop.move(to: CGSize(width: -1, height: 0))
        let sent = try XCTUnwrap(UIImage(data: crop.cut(photo))?.cgImage)
        XCTAssertEqual([sent.width, sent.height], [512, 512])
        var dot = [UInt8](repeating: 0, count: 4)
        let one = CGContext(data: &dot, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        one?.draw(sent, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        XCTAssertGreaterThan(dot[2], 200, "its right half")
        XCTAssertLessThan(dot[0], 60)
    }

    // MARK: - Personal profile links & progressive media

    func testFriendDeepLinkParserHandlesCanonicalAndShortRoutesAndRejectsUnsafeInputs() {
        XCTAssertEqual(AppModel.friendHandle(from: URL(string: "https://rooftop.gg/i/@Ayk")!), "Ayk")
        XCTAssertEqual(AppModel.friendHandle(from: URL(string: "https://rooftop.gg/i/%40a.b-c_d/")!), "a.b-c_d")
        XCTAssertEqual(AppModel.friendHandle(from: URL(string: "https://rooftop.gg/u/H%C3%A9ri")!), "Héri")
        XCTAssertEqual(AppModel.friendHandle(from: URL(string: "https://rooftop.gg/u/@Capponuts")!), "Capponuts")
        XCTAssertEqual(AppModel.friendHandle(from: URL(string: "rooftop://i/@Ayk")!), "Ayk")
        XCTAssertEqual(AppModel.friendHandle(from: URL(string: "rooftop://u/Ayk")!), "Ayk")
        XCTAssertEqual(AppModel.friendHandle(from: URL(string: "rooftop://rooftop.gg/i/@Ayk")!), "Ayk")
        XCTAssertNil(AppModel.friendHandle(from: URL(string: "https://example.com/u/Ayk")!))
        XCTAssertNil(AppModel.friendHandle(from: URL(string: "https://rooftop.gg/i/@bad%2Fslash")!))
        XCTAssertTrue(MessageLinks.hasItsOwnCard(URL(string: "https://rooftop.gg/u/H%C3%A9ri")!))
    }

    func testFriendDeepLinkDefersUntilHomeWelcomeAndConfirmsBeforeMutating() {
        let app = model()
        app.account = AccountInfo(signedIn: true, name: "Ayk", email: "a@example.com")
        app.homeConnected = false
        app.myAccountID = ""

        // Cold-start link before Home welcome must queue instead of dropping or failing.
        app.handleIncomingURL(URL(string: "https://rooftop.gg/i/%40H%C3%A9ri")!)
        XCTAssertNil(app.pendingChatNavigation)

        // When Home welcomes with Héri already a friend, replay opens the DM directly.
        app.homeConnected = true
        app.handleHomeEvent(.welcome(HomeWelcomePayload(
            me: "u_ayk",
            friends: [Person(id: "u_heri", name: "Héri", online: true)],
            asks: [Person(id: "u_cap", name: "Capponuts", online: false)],
            asked: [],
            blocked: [],
            dmPrivacy: nil,
            roomPrefs: [],
            dmPrefs: [],
            groups: [],
            spaces: [],
            hubLeft: false,
            uploadToken: nil,
            status: "online",
            mood: nil,
            moodEmoji: nil,
            avatar: nil,
            devices: [],
            dmRequests: [],
            inventory: InventorySnapshot(),
            profiles: [],
            dmE2ee: [],
            session: 1,
            spaceLayout: nil,
            spaceOrder: []
        )))
        XCTAssertEqual(app.selectedTab, .messages)
        XCTAssertEqual(app.pendingChatNavigation, .direct(targetID: "u_heri", title: "Héri", isGroup: false))

        // Clicking own link navigates to Profile tab instead of trying to add self.
        app.handleIncomingURL(URL(string: "https://rooftop.gg/u/Ayk")!)
        XCTAssertEqual(app.selectedTab, .profile)

        // External link for incoming ask MUST ask confirmation instead of auto-accepting (CSRF protection).
        app.handleIncomingURL(URL(string: "rooftop://u/Capponuts")!)
        XCTAssertEqual(app.pendingFriendLinkConfirm?.pseudo, "Capponuts")
        XCTAssertEqual(app.pendingFriendLinkConfirm?.incomingAskID, "u_cap")
        XCTAssertEqual(app.incomingAsks.count, 1)

        // External link for stranger MUST ask confirmation instead of auto-sending.
        app.handleIncomingURL(URL(string: "https://rooftop.gg/i/@a.b-c_d")!)
        XCTAssertEqual(app.pendingFriendLinkConfirm?.pseudo, "a.b-c_d")
        XCTAssertNil(app.pendingFriendLinkConfirm?.incomingAskID)
    }

    func testChatMediaSizingPreservesAspectRatioWithoutCropping() {
        let landscape = ChatMediaSizing.fittedSize(width: 1920, height: 1080, maxWidth: 260, maxHeight: 280)
        XCTAssertEqual(landscape.width, 260)
        XCTAssertEqual(landscape.height, 146)

        let portrait = ChatMediaSizing.fittedSize(width: 1080, height: 1920, maxWidth: 260, maxHeight: 280)
        XCTAssertEqual(portrait.height, 280)
        XCTAssertEqual(portrait.width, 158)

        let fallback = ChatMediaSizing.fittedSize(width: nil, height: nil, maxWidth: 260, maxHeight: 280)
        XCTAssertEqual(fallback, CGSize(width: 240, height: 160))

        // Extreme scrolling screenshot target dims keep width readable.
        let tall = ChatView.computeSmartTargetDims(width: 1080, height: 12_000)
        XCTAssertGreaterThanOrEqual(tall.width, 650)
        XCTAssertLessThanOrEqual(tall.height, 8192)
    }

    func testSmartUploadCompressionPreservesAlphaStripsWebpExifAndOrientsPastedPhotos() throws {
        // 1. Oversized opaque 3000x1500 PNG -> downscaled <= 2560 and encoded as JPEG.
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let bigOpaque = UIGraphicsImageRenderer(size: CGSize(width: 3000, height: 1500), format: fmt).image { ctx in
            UIColor.systemIndigo.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 3000, height: 1500))
            UIColor.systemOrange.setFill()
            ctx.fill(CGRect(x: 200, y: 200, width: 2600, height: 1100))
        }
        let bigPng = try XCTUnwrap(bigOpaque.pngData())
        let prepared = ChatView.prepareImageForUpload(bigPng, base: "shot")
        XCTAssertEqual(prepared.mime, "image/jpeg")
        XCTAssertEqual(prepared.name, "shot.jpg")
        XCTAssertEqual(prepared.width, 2560)
        XCTAssertEqual(prepared.height, 1280)

        // 2. Oversized transparent PNG -> strictly detects alpha & keeps PNG (never flattened to JPEG!).
        let alphaFmt = UIGraphicsImageRendererFormat()
        alphaFmt.scale = 1
        alphaFmt.opaque = false
        let bigAlpha = UIGraphicsImageRenderer(size: CGSize(width: 2800, height: 1400), format: alphaFmt).image { ctx in
            UIColor.systemTeal.setFill()
            ctx.fill(CGRect(x: 700, y: 300, width: 1400, height: 800))
        }
        let alphaPng = try XCTUnwrap(bigAlpha.pngData())
        let alphaPrepared = ChatView.prepareImageForUpload(alphaPng, base: "sticker")
        XCTAssertEqual(alphaPrepared.mime, "image/png", "transparent PNG must stay PNG, never lose alpha to JPEG")
        XCTAssertEqual(alphaPrepared.name, "sticker.png")
        XCTAssertEqual(alphaPrepared.width, 2560)
        XCTAssertEqual(alphaPrepared.height, 1280)
        let decodedAlphaCG = try XCTUnwrap(UIImage(data: alphaPrepared.data)?.cgImage)
        XCTAssertTrue(ChatView.cgImageHasMeaningfulAlpha(decodedAlphaCG), "corner pixels must remain transparent")

        // 3. Animated GIF passes through untouched.
        let gifStub = Data("GIF89a\u{01}\u{00}\u{01}\u{00}\u{00}\u{00}\u{00};".utf8)
        let gifOut = ChatView.prepareImageForUpload(gifStub, base: "anim")
        XCTAssertEqual(gifOut.mime, "image/gif")
        XCTAssertEqual(gifOut.data, gifStub)

        // 4. Animated WebP with EXIF chunk -> keeps animation AND strips EXIF/GPS chunk + VP8X EXIF bit!
        let animWebpWithExif = Data([
            0x52, 0x49, 0x46, 0x46, 40, 0, 0, 0,
            0x57, 0x45, 0x42, 0x50,
            0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0,
            0x0A, 0, 0, 0, 0, 0, 0, 0, 0, 0, // flags: 0x02 (ANIM) | 0x08 (EXIF)
            0x45, 0x58, 0x49, 0x46, 6, 0, 0, 0, // EXIF chunk (6 bytes)
            0x47, 0x50, 0x53, 0x21, 0x21, 0x21,
        ])
        XCTAssertTrue(ChatView.isAnimatedWebP(animWebpWithExif))
        let webpOut = ChatView.prepareImageForUpload(animWebpWithExif, base: "loop")
        XCTAssertEqual(webpOut.mime, "image/webp")
        XCTAssertTrue(ChatView.isAnimatedWebP(webpOut.data))
        XCTAssertNil(webpOut.data.range(of: Data("EXIF".utf8)), "EXIF chunk must be stripped from WebP")
        XCTAssertEqual(webpOut.data[20] & 0x0C, 0, "VP8X EXIF/XMP flags must be cleared")

        // 5. Pasted UIImage with .right (90 deg) orientation must encode upright (swapped W/H).
        let rawCG = try XCTUnwrap(UIGraphicsImageRenderer(size: CGSize(width: 80, height: 40), format: fmt).image { ctx in
            UIColor.systemBlue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 80, height: 40))
        }.cgImage)
        let rotated = UIImage(cgImage: rawCG, scale: 1, orientation: .right)
        let pastedOut = try XCTUnwrap(ChatView.encodePastedUIImage(rotated, base: "paste"))
        XCTAssertEqual(pastedOut.width, 40)
        XCTAssertEqual(pastedOut.height, 80)
    }
}
