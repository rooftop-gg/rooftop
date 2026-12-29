import CryptoKit
import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import RooftopApp

final class RooftopAppTests: XCTestCase {
    func testAConversationShowsThePictureAndBannerOfItsRoom() throws {
        let rooms = try JSONDecoder().decode([Channel].self, from: Data(#"""
        [{"id":"v1-chat","name":"Lobby","kind":"text","image":"own"},
         {"id":"v1","name":"Lobby","kind":"voice","textId":"v1-chat","image":"room","banner":"wide"},
         {"id":"general","name":"general","kind":"text","image":"alone"},
         {"id":"bare","name":"bare","kind":"text","image":""}]
        """#.utf8))
        XCTAssertEqual(rooms.roomPicture("v1-chat"), "room")
        XCTAssertEqual(rooms.roomBanner("v1-chat"), "wide")
        XCTAssertEqual(rooms.roomPicture("general"), "alone")
        XCTAssertNil(rooms.roomPicture("bare"))
        XCTAssertNil(rooms.roomBanner("general"))
    }

    func testChannelSwipe() {
        XCTAssertEqual(MessageSwipe.action(dx: -90, dy: 2, start: 190, direct: false), .reply)
        XCTAssertEqual(MessageSwipe.action(dx: 90, dy: 2, start: 60, direct: false), .channels)
        XCTAssertEqual(MessageSwipe.action(dx: 90, dy: 2, start: 60, direct: true), .reply)
        XCTAssertNil(MessageSwipe.action(dx: -90, dy: 2, start: 190, direct: true))
        XCTAssertNil(MessageSwipe.action(dx: 90, dy: 2, start: 14, direct: false))
        XCTAssertNil(MessageSwipe.action(dx: -90, dy: 84, start: 190, direct: false))
        XCTAssertNil(MessageSwipe.action(dx: 40, dy: 2, start: 100, direct: false))
    }

    func testBottomBarSwipeDoesNotWrapOrStealVerticalScrolling() {
        XCTAssertEqual(AppTab.home.swiped(startY: 780, height: 800, dx: -60, dy: 2), .servers)
        XCTAssertEqual(AppTab.profile.swiped(startY: 780, height: 800, dx: 60, dy: 2), .messages)
        XCTAssertNil(AppTab.home.swiped(startY: 780, height: 800, dx: 60, dy: 0))
        XCTAssertNil(AppTab.profile.swiped(startY: 780, height: 800, dx: -60, dy: 0))
        XCTAssertNil(AppTab.home.swiped(startY: 600, height: 800, dx: -60, dy: 0))
        XCTAssertNil(AppTab.home.swiped(startY: 780, height: 800, dx: -60, dy: 40))
        XCTAssertNil(AppTab.home.swiped(startY: 780, height: 800, dx: -12, dy: 0))
    }

    // MARK: - DeviceIdentity (P-256 ECDSA + IEEE P1363 raw 64-byte signature)

    func testDeviceIdentityJWKAndSignatureRoundtrip() throws {
        let identity = DeviceIdentity.generateEphemeral()
        XCTAssertEqual(identity.publicKeyJWK.kty, "EC")
        XCTAssertEqual(identity.publicKeyJWK.crv, "P-256")
        XCTAssertEqual(Base64URL.decode(identity.publicKeyJWK.x)?.count, 32)
        XCTAssertEqual(Base64URL.decode(identity.publicKeyJWK.y)?.count, 32)

        let nonce = "rooftop-challenge-nonce-0123456789"
        let sig = try identity.signNonce(nonce)
        XCTAssertEqual(Base64URL.decode(sig)?.count, 64, "Signature must be raw 64-byte IEEE P1363 (r || s)")
        XCTAssertTrue(identity.verifyNonce(nonce, signatureBase64URL: sig))
        XCTAssertFalse(identity.verifyNonce("different-nonce", signatureBase64URL: sig))
    }

    // MARK: - Phone photos leave as JPEG

    @MainActor
    func testHeicPhotoLeavesAsJpeg() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 32), format: format).image { context in
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 64, height: 32))
        }
        let png = try XCTUnwrap(picture.pngData())
        let photo = try XCTUnwrap(AppModel.universalPhoto(data: png, filename: "IMG_0042.HEIC", mimeType: "image/heic"))
        XCTAssertEqual(Array(photo.data.prefix(2)), [0xFF, 0xD8])
        XCTAssertEqual(photo.filename, "IMG_0042.jpg")
        XCTAssertEqual([photo.width, photo.height], [64, 32])
        XCTAssertNil(AppModel.universalPhoto(data: png, filename: "plan.png", mimeType: "image/png"))
    }

    // MARK: - Calls

    func testTheScopeOfACallIsTheSameOnEveryApp() {
        let scope = RooftopConfig.voiceMlsScope(serverOrigin: "https://hub.rooftop.gg/", roomName: "voice-lobby")
        XCTAssertEqual(scope, "rooftop-voice-v1:22:https://hub.rooftop.gg:voice-lobby")
    }

    // MARK: - Persistent Post-Quantum Messaging E2EE (OpenMLS X-Wing + Vault + Attachments via Rust C-FFI)

    func testE2eeMessagingEngineTwoDeviceRoundtripVaultAndAttachment() throws {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("rooftop-ios-e2ee-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: tmp) }
        let origin = "https://hub.rooftop.gg"

        let storageKeyB64 = Data((0..<32).map { UInt8($0 &+ 1) }).base64EncodedString()
        let alice = try E2eeEngine(
            origin: origin,
            ownerID: "acc-alice",
            storageDir: tmp.appendingPathComponent("a").path,
            devicePrefix: "ios",
            withVault: true,
            storageKeyB64: storageKeyB64
        )
        let bob = try E2eeEngine(
            origin: origin,
            ownerID: "acc-bob",
            storageDir: tmp.appendingPathComponent("b").path,
            devicePrefix: "ios",
            withVault: true,
            storageKeyB64: storageKeyB64
        )
        // Production FFI must fail closed when no OS Keychain storage key is supplied.
        XCTAssertThrowsError(
            try E2eeEngine(
                origin: origin,
                ownerID: "acc-unsealed",
                storageDir: tmp.appendingPathComponent("u").path,
                devicePrefix: "ios",
                withVault: true,
                storageKeyB64: nil
            )
        )

        let aliceInit = try alice.onConnected()
        let bobInit = try bob.onConnected()
        XCTAssertEqual(aliceInit.count, 2)
        XCTAssertEqual(bobInit.count, 2)

        // Vault creation produces a 55-char recovery key and Ready state.
        let v0 = try alice.handleServerOp(["op": "vault", "vault": NSNull()])
        let aliceSt = try alice.status(isDM: true, target: "")
        XCTAssertEqual(aliceSt.vaultState, "ready")
        let recKey = try XCTUnwrap(aliceSt.recoveryKey)
        XCTAssertGreaterThanOrEqual(recKey.count, 55)
        XCTAssertEqual(v0.outboundOps.first?["op"]?.value as? String, "vault_put")

        // Attachment encrypt + decrypt roundtrip via Rust AES-256-GCM + SHA-256.
        let secretPayload = Data("HELLO_POST_QUANTUM_IOS_2027".utf8)
        let (ct, meta) = try E2eeEngine.encryptAttachment(data: secretPayload)
        XCTAssertNotEqual(ct, secretPayload)
        let plain = try E2eeEngine.decryptAttachment(
            ciphertext: ct,
            keyB64: meta.keyB64,
            ivB64: meta.ivB64,
            sha256Hex: meta.sha256Hex
        )
        XCTAssertEqual(plain, secretPayload)

        // Two-party DM X-Wing handshake + message encrypt/decrypt + matching Safety Code.
        let bobPub = bobInit[0].mapValues(\.value)
        let bobDeviceID = try XCTUnwrap(bobPub["deviceId"] as? String)
        let bobIdPub = try XCTUnwrap(bobPub["identityPub"] as? String)
        let bobKPs = try XCTUnwrap(bobPub["keyPackages"] as? [String])

        let enq = try alice.enqueueSend(isDM: true, target: "acc-bob", text: "Salut PQ depuis iOS!")
        XCTAssertEqual(enq.outboundOps.first?["op"]?.value as? String, "fetch_devices")
        let scope = try XCTUnwrap(enq.outboundOps.first?["scope"]?.value as? String)

        let fetchResp = try alice.handleServerOp([
            "op": "devices",
            "scope": scope,
            "target": "acc-bob",
            "devices": [[
                "ownerId": "acc-bob",
                "deviceId": bobDeviceID,
                "identityPub": bobIdPub,
                "keyPackage": bobKPs[0],
                "remainingKps": bobKPs.count - 1,
            ]],
        ])
        // Hardened KT gate: Alice MUST request `kt_proof` before emitting any `commit`.
        XCTAssertEqual(fetchResp.outboundOps.first?["op"]?.value as? String, "kt_proof")
        XCTAssertNil(fetchResp.outboundOps.first(where: { $0["op"]?.value as? String == "commit" }))

        // Build a valid 1-leaf RFC 6962 Ed25519 Key Transparency proof for Bob's device.
        let ktTs: UInt64 = 1_798_000_000_000
        let ktKey = Curve25519.Signing.PrivateKey()
        let ktPubB64 = ktKey.publicKey.rawRepresentation.base64EncodedString()
        let leafPreimage = "rooftop-kt-leaf-v1:\(origin.utf8.count):\(origin):0:\(ktTs):publish:\("acc-bob".utf8.count):acc-bob:\(bobDeviceID.utf8.count):\(bobDeviceID):\(bobIdPub.utf8.count):\(bobIdPub)"
        var leafInput = Data([0x00])
        leafInput.append(Data(leafPreimage.utf8))
        let leafHashHex = SHA256.hash(data: leafInput).map { String(format: "%02x", $0) }.joined()
        let sthTranscript = "rooftop-kt-sth-v1:\(origin.utf8.count):\(origin):1:\(ktTs):\(leafHashHex)"
        let sthSig = try ktKey.signature(for: Data(sthTranscript.utf8)).base64EncodedString()

        let ktResp = try alice.handleServerOp([
            "op": "kt_proof",
            "ownerId": "acc-bob",
            "sth": [
                "v": 1,
                "origin": origin,
                "treeSize": 1,
                "rootHashHex": leafHashHex,
                "timestamp": ktTs,
                "ktPubB64": ktPubB64,
                "sigB64": sthSig,
            ],
            "consistencyProof": [],
            "leaves": [[
                "leafIndex": 0,
                "ts": ktTs,
                "ownerId": "acc-bob",
                "deviceId": bobDeviceID,
                "event": "publish",
                "identityPub": bobIdPub,
                "leafHashHex": leafHashHex,
                "inclusionProof": [],
            ]],
        ])
        let commitOp = try XCTUnwrap(ktResp.outboundOps.first(where: { $0["op"]?.value as? String == "commit" }))
        let welcomeB64 = try XCTUnwrap(commitOp["welcome"]?.value as? String)

        let confirmed = try alice.handleServerOp([
            "op": "commit_ack",
            "scope": scope,
            "target": "acc-bob",
            "epoch": 1,
        ])
        let ready = try XCTUnwrap(confirmed.readySends.first)

        let bobCred = "\("acc-bob".utf8.count):acc-bob:\(bobDeviceID.utf8.count):\(bobDeviceID)"
        let bobWelcomeResp = try bob.handleServerOp([
            "op": "welcome",
            "scope": scope,
            "target": "acc-alice",
            "epoch": 1,
            "senderOwner": "acc-alice",
            "senderDevice": aliceSt.deviceId,
            "welcome": welcomeB64,
            "targetCredential": bobCred,
        ])
        // Bob must not join Alice's Welcome before verifying Alice's Key Transparency proof.
        XCTAssertFalse(bobWelcomeResp.stateChanged)
        XCTAssertEqual(bobWelcomeResp.outboundOps.first?["op"]?.value as? String, "kt_proof")
        XCTAssertEqual(bobWelcomeResp.outboundOps.first?["ownerId"]?.value as? String, "acc-alice")

        let alicePub = aliceInit[0].mapValues(\.value)
        let aliceIdPub = try XCTUnwrap(alicePub["identityPub"] as? String)
        let aliceKtKey = Curve25519.Signing.PrivateKey()
        let aliceKtPubB64 = aliceKtKey.publicKey.rawRepresentation.base64EncodedString()
        let aliceLeafPre = "rooftop-kt-leaf-v1:\(origin.utf8.count):\(origin):0:\(ktTs):publish:\("acc-alice".utf8.count):acc-alice:\(aliceSt.deviceId.utf8.count):\(aliceSt.deviceId):\(aliceIdPub.utf8.count):\(aliceIdPub)"
        var aliceLeafIn = Data([0x00])
        aliceLeafIn.append(Data(aliceLeafPre.utf8))
        let aliceLeafHash = SHA256.hash(data: aliceLeafIn).map { String(format: "%02x", $0) }.joined()
        let aliceSthTx = "rooftop-kt-sth-v1:\(origin.utf8.count):\(origin):1:\(ktTs):\(aliceLeafHash)"
        let aliceSthSig = try aliceKtKey.signature(for: Data(aliceSthTx.utf8)).base64EncodedString()
        let bobKtResp = try bob.handleServerOp([
            "op": "kt_proof",
            "ownerId": "acc-alice",
            "sth": [
                "v": 1,
                "origin": origin,
                "treeSize": 1,
                "rootHashHex": aliceLeafHash,
                "timestamp": ktTs,
                "ktPubB64": aliceKtPubB64,
                "sigB64": aliceSthSig,
            ],
            "consistencyProof": [],
            "leaves": [[
                "leafIndex": 0,
                "ts": ktTs,
                "ownerId": "acc-alice",
                "deviceId": aliceSt.deviceId,
                "event": "publish",
                "identityPub": aliceIdPub,
                "leafHashHex": aliceLeafHash,
                "inclusionProof": [],
            ]],
        ])
        XCTAssertTrue(bobKtResp.stateChanged)
        let decrypted = try bob.decryptEnvelope(
            isDM: true,
            target: "acc-alice",
            senderID: "acc-alice",
            envelope: ready.envelope.toDictionary(),
            msgID: 77
        )
        XCTAssertTrue(decrypted.ok)
        XCTAssertEqual(decrypted.text, "Salut PQ depuis iOS!")

        let aliceSess = try XCTUnwrap(alice.status(isDM: true, target: "acc-bob").session)
        let bobSess = try XCTUnwrap(bob.status(isDM: true, target: "acc-alice").session)
        XCTAssertEqual(aliceSess.safetyCode, bobSess.safetyCode)
        XCTAssertEqual(aliceSess.epoch, 1)

        // Signed DM toggle proof roundtrip across C-FFI.
        let toggleTs: UInt64 = 1_798_000_000_000
        let signedToggle = try bob.signDmToggle(target: "acc-alice", enabled: false, ts: toggleTs)
        XCTAssertTrue(try alice.verifyDmToggle(
            target: "acc-bob",
            actorAccount: "acc-bob",
            actorDevice: signedToggle.deviceId,
            enabled: false,
            ts: toggleTs,
            sigB64: signedToggle.sigB64
        ))

        // Wipe on logout removes local state cleanly.
        alice.wipeOnLogout()
    }

    // MARK: - SessionStore Cookie Jar, Epoch Guards & Persistent Feedback Draft

    func testSessionStoreCookieMergeExpiryAndPersistentFeedbackDraft() {
        let suiteName = "gg.rooftop.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = SessionStore(defaults: defaults, useKeychain: false)
        XCTAssertFalse(store.hasSessionCookie)

        let snap0 = store.snapshot()
        store.absorbSetCookies(
            ["rooftop_session=abc123; Path=/; HttpOnly; Secure", "rooftop_device=dev1; Path=/"],
            expectedAuth: snap0.authEpoch
        )
        XCTAssertTrue(store.hasSessionCookie)
        let header = store.currentCookieHeader() ?? ""
        XCTAssertTrue(header.contains("rooftop_session=abc123"))
        XCTAssertTrue(header.contains("rooftop_device=dev1"))

        // Stale signout epoch must NOT commit cookies after sign-out.
        let beforeSignout = store.snapshot()
        _ = store.replaceCookieHeader(nil)
        XCTAssertFalse(store.hasSessionCookie)
        let committed = store.commitSignInCookies(["rooftop_session": "stale"], expectedSignoutEpoch: beforeSignout.signoutEpoch)
        XCTAssertFalse(committed)
        XCTAssertFalse(store.hasSessionCookie)

        // Feedback draft persists cleanly across sheet reopenings.
        store.feedbackDraft = "Unmute button stays muted after CallKit interruption"
        XCTAssertEqual(store.feedbackDraft, "Unmute button stays muted after CallKit interruption")
        store.feedbackDraft = ""
        XCTAssertEqual(store.feedbackDraft, "")
    }

    // MARK: - Protocol URLs, Invite Parsing, Email Typo Suggestion, Themes

    func testRooftopConfigHelpers() {
        XCTAssertEqual(RooftopConfig.spaceBaseURL(slug: "hub", frontURL: "https://new.rooftop.gg"), "https://hub.rooftop.gg")
        XCTAssertEqual(RooftopConfig.spaceBaseURL(slug: "guild", frontURL: "https://new.rooftop.gg"), "https://guild.rooftop.gg")
        XCTAssertEqual(RooftopConfig.homeWebSocketURL(frontURL: "https://new.rooftop.gg").absoluteString, "wss://new.rooftop.gg/api/home")
        XCTAssertEqual(RooftopConfig.placeWebSocketURL(serverBase: "https://guild.rooftop.gg").absoluteString, "wss://guild.rooftop.gg/ws")
        XCTAssertEqual(RooftopConfig.audience(of: "https://hub.rooftop.gg/ws"), "hub.rooftop.gg")
        XCTAssertEqual(
            RooftopConfig.resolveMediaURL(serverBase: "https://hub.rooftop.gg", mediaURL: "/rtc"),
            "wss://hub.rooftop.gg/rtc"
        )
    }

    @MainActor
    func testInviteParsingAndEmailTypoDetection() {
        let parsed = AddServer.invitation("https://rooftop.gg/i/cyberclub#secret123")
        XCTAssertEqual(parsed?.slug, "cyberclub")
        XCTAssertEqual(parsed?.invite, "secret123")

        XCTAssertEqual(SignIn.emailFix("alex@gmal.com"), "alex@gmail.com")
        XCTAssertEqual(SignIn.emailFix("alex@hotmal.com"), "alex@hotmail.com")
        XCTAssertNil(SignIn.emailFix("alex@rooftop.gg"))
    }

    func testProtocolModelDecoding() throws {
        let msgJSON = """
        {
            "id": 42,
            "channel": "ch-general",
            "author": "u1",
            "name": "alex",
            "text": "hello native swiftui",
            "at": 1734789000000,
            "reactions": [{"emoji": "🔥", "by": ["u1", "u2"]}],
            "files": [{"id": "f1", "type": "image/jpeg", "name": "photo.jpg", "size": 2048}]
        }
        """
        let msg = try JSONDecoder().decode(ChannelMessage.self, from: Data(msgJSON.utf8))
        let item = msg.toChatItem()
        XCTAssertEqual(item.id, 42)
        XCTAssertEqual(item.authorName, "alex")
        XCTAssertEqual(item.reactions.first?.emoji, "🔥")
        XCTAssertEqual(item.reactions.first?.by, ["u1", "u2"])
        XCTAssertEqual(item.files.first?.isImage, true)

        let invJSON = """
        {
            "crates": [{"id": "c1", "kind": "early26_crate", "rewardType": "badge", "rewardId": "early26", "grantedAt": 1734789000000}],
            "badges": [{"id": "early26", "earnedAt": 1734789000000, "equipped": true}],
            "early26VoiceMs": 420000
        }
        """
        let inv = try JSONDecoder().decode(InventorySnapshot.self, from: Data(invJSON.utf8))
        XCTAssertEqual(inv.unopenedCount, 1)
        XCTAssertEqual(inv.badges.first?.id, "early26")
        XCTAssertEqual(inv.badges.first?.equipped, true)
        XCTAssertEqual(inv.early26VoiceMs, 420000)
    }

    func testAPinLineNeverCountsAsUnread() throws {
        let said = try JSONDecoder().decode(DirectNote.self, from: Data(#"{"id": 1, "from": "a", "text": "salut", "at": 1}"#.utf8))
        let pin = try JSONDecoder().decode(DirectNote.self, from: Data(#"{"id": 2, "from": "a", "text": "Ada a épinglé un message.", "at": 2, "system": true, "pin": true}"#.utf8))
        XCTAssertTrue(said.countsUnread)
        XCTAssertFalse(pin.countsUnread)
        let heard = try JSONDecoder().decode(DirectNote.self, from: Data(#"{"id": 3, "from": "a", "at": 3, "heard": {"id": "s1", "name": "Tada"}}"#.utf8))
        XCTAssertFalse(heard.countsUnread)
    }

    func testThemePalettesAndLocalization() {
        XCTAssertEqual(RooftopThemeChoice.system.resolve(systemColorScheme: .dark), .obsidian)
        XCTAssertEqual(RooftopThemeChoice.system.resolve(systemColorScheme: .light), .paper)
        XCTAssertTrue(RooftopPalette.palette(for: .paper).isLight)
        XCTAssertFalse(RooftopPalette.palette(for: .obsidian).isLight)
        XCTAssertTrue(RooftopLang.ar.isRTL)
        XCTAssertFalse(RooftopLang.fr.isRTL)
        XCTAssertEqual(L10n(.fr).tabHome, "Accueil")
        XCTAssertEqual(L10n(.en).tabHome, "Home")
    }

    func testBundledRooftopAssetsLoadAndMatchCanonicalParity() throws {
        // 1. Canonical brand PNGs rendered from src/public/assets/rooftop-*.svg
        for name in ["rooftop-logomark", "rooftop-logo-light", "rooftop-logo-dark", "rooftop-r-glyph"] {
            let img = try XCTUnwrap(RooftopAssets.uiImage(named: name), "Missing canonical brand asset: \(name)")
            XCTAssertGreaterThan(img.size.width, 0)
            XCTAssertGreaterThan(img.size.height, 0)
        }

        // 2. Pixel-probe canonical rooftop-logomark.png to guarantee the hollow R bowl and roof slash are violet (never solid white).
        let mark = try XCTUnwrap(RooftopAssets.uiImage(named: "rooftop-logomark")?.cgImage)
        XCTAssertEqual(mark.width, 512)
        XCTAssertEqual(mark.height, 512)
        var rgba = [UInt8](repeating: 0, count: 512 * 512 * 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let ctx = try XCTUnwrap(CGContext(
            data: &rgba,
            width: 512,
            height: 512,
            bitsPerComponent: 8,
            bytesPerRow: 512 * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        ctx.draw(mark, in: CGRect(x: 0, y: 0, width: 512, height: 512))
        func pixel(_ x: Int, _ y: Int) -> (r: UInt8, g: UInt8, b: UInt8, a: UInt8) {
            let i = (y * 512 + x) * 4
            return (rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3])
        }
        let bowl = pixel(252, 212)
        XCTAssertGreaterThan(bowl.b, 180, "R bowl hole must be violet, got \(bowl)")
        XCTAssertLessThan(bowl.r, 160, "R bowl hole must not be filled white, got \(bowl)")
        let slash = pixel(210, 206)
        XCTAssertGreaterThan(slash.b, 180, "Roof slash must be violet, got \(slash)")
        XCTAssertLessThan(slash.r, 160, "Roof slash must not be filled white, got \(slash)")
        let stem = pixel(175, 340)
        XCTAssertGreaterThan(stem.r, 240, "R stem must be white, got \(stem)")

        // 3. All 32 default gaming portraits (WebP) must decode cleanly on iOS
        for slot in 0..<RooftopAssets.avatarPresetCount {
            let avatar = try XCTUnwrap(RooftopAssets.avatarImage(slot: slot), "Failed to decode bundled WebP avatar-\(slot)")
            XCTAssertGreaterThan(avatar.size.width, 0)
        }

        // 4. All 64px collector badges + 4 3D WebP lootboxes
        for name in [
            "badge-early26", "badge-o4b", "badge-werewolf",
            "badge-early26-spin", "badge-o4b-spin", "badge-werewolf-spin",
            "lootbox-closed", "lootbox-cracked", "lootbox-open", "lootbox-open-empty",
        ] {
            let img = try XCTUnwrap(RooftopAssets.uiImage(named: name), "Missing bundled iOS asset: \(name)")
            XCTAssertGreaterThan(img.size.width, 0)
        }

        // 5. Golden avatarPresetSlot parity vectors matching Web src/app/avatar.ts 1:1
        let expectedSlots: [(String, Int)] = [
            ("Ayk", 13), ("Alexandre", 10), ("Sam", 17), ("Heri", 4),
            ("Support", 20), ("Rooftop", 22), ("Test User", 20), ("étoile", 4), ("", 0),
        ]
        for (name, expected) in expectedSlots {
            XCTAssertEqual(RooftopAssets.avatarPresetSlot(for: name), expected, "avatarPresetSlot drift for \(name)")
        }
        XCTAssertEqual(RooftopAssets.presetAvatarIndex(from: "preset:17"), 17)
        XCTAssertNil(RooftopAssets.presetAvatarIndex(from: "preset:32"))
        XCTAssertNil(RooftopAssets.presetAvatarIndex(from: "abcdef0123456789abcdef0123456789"))
        XCTAssertNil(RooftopConfig.fileURL(fileID: "preset:5", serverBase: nil, isHome: true))
    }

    @MainActor
    func testPushDeepLinkRoutesAllKeyFormats() {
        let suiteName = "gg.rooftop.push-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        app.account = AccountInfo(signedIn: true)
        app.homeConnected = true

        // Parser coverage for every server push key format (preserving https:// colons).
        XCTAssertEqual(
            AppModel.parsePushRoute("room:c-general:https://squad.rooftop.gg"),
            .room(channelID: "c-general", rawBase: "https://squad.rooftop.gg")
        )
        XCTAssertEqual(
            AppModel.parsePushRoute("tag:ch-general:99:https://hub.rooftop.gg"),
            .room(channelID: "ch-general", rawBase: "https://hub.rooftop.gg", messageID: 99)
        )
        XCTAssertEqual(
            AppModel.parsePushRoute("tag:ch-general:https://hub.rooftop.gg"),
            .room(channelID: "ch-general", rawBase: "https://hub.rooftop.gg")
        )
        XCTAssertEqual(
            AppModel.parsePushRoute("dm:g:squad-1"),
            .dm(targetID: "g:squad-1")
        )
        XCTAssertEqual(
            AppModel.parsePushRoute("call:user-7"),
            .call(targetID: "user-7")
        )
        XCTAssertEqual(
            AppModel.parsePushRoute("ask:user-9"),
            .friendRequests
        )
        XCTAssertEqual(
            AppModel.parsePushRoute("friend:user-10"),
            .dm(targetID: "user-10")
        )
        XCTAssertEqual(
            AppModel.parsePushRoute("friendvoice:Maya|https://hub.rooftop.gg|v-lobby"),
            .friendVoice(rawBase: "https://hub.rooftop.gg", roomID: "v-lobby")
        )

        app.openPushKey("dm:user-42")
        XCTAssertEqual(app.selectedTab, .messages)
        if case .direct(let id, _, let isGroup)? = app.pendingChatNavigation {
            XCTAssertEqual(id, "user-42")
            XCTAssertFalse(isGroup)
        } else {
            XCTFail("Expected .direct destination for dm: push key")
        }

        app.openPushKey("dm:g:squad-1")
        XCTAssertEqual(app.selectedTab, .messages)
        if case .direct(let id, _, let isGroup)? = app.pendingChatNavigation {
            XCTAssertEqual(id, "g:squad-1")
            XCTAssertTrue(isGroup)
        } else {
            XCTFail("Expected group .direct destination for dm:g: push key")
        }

        app.openPushKey("room:c-general:https://squad.rooftop.gg")
        XCTAssertEqual(app.selectedTab, .servers)
        if case .channel(let url, let chID, _)? = app.pendingChatNavigation {
            XCTAssertEqual(url, "https://squad.rooftop.gg")
            XCTAssertEqual(chID, "c-general")
        } else {
            XCTFail("Expected .channel destination for room: push key")
        }

        app.openPushKey("tag:ch-general:99:https://hub.rooftop.gg")
        XCTAssertEqual(app.selectedTab, .servers)
        if case .channel(let url, let chID, _)? = app.pendingChatNavigation {
            XCTAssertEqual(url, "https://hub.rooftop.gg")
            XCTAssertEqual(chID, "ch-general")
        } else {
            XCTFail("Expected .channel destination for tag: push key")
        }

        app.openPushKey("dm:g:squad-9")
        XCTAssertEqual(app.selectedTab, .messages)
        if case .direct(let id, _, let isGroup)? = app.pendingChatNavigation {
            XCTAssertEqual(id, "g:squad-9")
            XCTAssertTrue(isGroup)
        } else {
            XCTFail("Expected group .direct destination for dm:g: push key")
        }

        app.openPushKey("ask:user-7")
        XCTAssertEqual(app.selectedTab, .messages)

        app.openPushKey("room:ch-voice:https://hub.rooftop.gg")
        XCTAssertEqual(app.selectedTab, .servers)
        XCTAssertEqual(app.selectedSpaceSlug, "hub")

        app.handleIncomingURL(URL(string: "rooftop://dm/user-99")!)
        XCTAssertEqual(app.selectedTab, .messages)
        if case .direct(let id, _, let isGroup)? = app.pendingChatNavigation {
            XCTAssertEqual(id, "user-99")
            XCTAssertFalse(isGroup)
        } else {
            XCTFail("Expected .direct destination for rooftop://dm/ deep link")
        }

        // Cold-start queueing when Home WebSocket is not yet connected.
        app.homeConnected = false
        app.pendingChatNavigation = nil
        app.openPushKey("room:c-cold:https://squad.rooftop.gg")
        XCTAssertEqual(app.push.pendingOpenKey, "room:c-cold:https://squad.rooftop.gg")
    }

    func testRecentConversationsOrderMergesOfflineFriendsAndGroupsByRecency() throws {
        let alice = Person(id: "u-alice", name: "Alice", online: true, unread: 0, lastAt: 1_000)
        let bobOffline = Person(id: "u-bob", name: "Bob", online: false, unread: 0, lastAt: 5_000)
        let zoeUnread = Person(id: "u-zoe", name: "Zoe", online: false, unread: 2, lastAt: 500)
        let hidden = Person(id: "u-hidden", name: "Hidden", online: true, unread: 0, lastAt: 9_000)
        let groupJSON = #"{"id":"g:squad","name":"Squad","people":[],"unread":0,"lastAt":3000}"#
        let squad = try JSONDecoder().decode(GroupChat.self, from: Data(groupJSON.utf8))

        let ordered = MessagesView.orderRecentConversations(
            friends: [alice, bobOffline, zoeUnread, hidden],
            groups: [squad],
            localLastAt: ["u-alice": 6_000],
            activeCallIDs: [],
            pinnedIDs: ["g:squad"],
            hiddenIDs: ["u-hidden"]
        )
        // Pinned first (Squad), then strictly descending lastAt (Alice 6000 > offline Bob 5000 > older unread Zoe 500); hidden excluded.
        XCTAssertEqual(ordered.map(\.id), ["g:squad", "u-alice", "u-bob", "u-zoe"])

        // E2EE preview disk stripping never writes decrypted plaintext to disk.
        let e2eePrev = LastNotePreview(
            id: 42,
            from: "u-alice",
            fromName: "Alice",
            text: "secret",
            at: 10_000,
            kind: "text",
            e2ee: ["v": AnyCodable(1), "ct_b64": AnyCodable("abc")]
        )
        let stripped = e2eePrev.strippedForDisk()
        XCTAssertEqual(stripped.text, "")
        XCTAssertEqual(stripped.kind, "e2ee")
        XCTAssertNotNil(stripped.e2ee)

        // Smart compact timestamps (0 -> empty, today -> time, yesterday -> relative, 3d -> weekday).
        let now = Date(timeIntervalSince1970: 1_798_291_800) // 2026-12-26
        let fr = Locale(identifier: "fr_FR")
        XCTAssertEqual(MessagesView.formatConversationTime(0, now: now, locale: fr), "")
        XCTAssertFalse(MessagesView.formatConversationTime(Int64(now.timeIntervalSince1970 * 1000), now: now, locale: fr).isEmpty)
        XCTAssertFalse(MessagesView.formatConversationTime(Int64((now.timeIntervalSince1970 - 86_400) * 1000), now: now, locale: fr).isEmpty)
        XCTAssertFalse(MessagesView.formatConversationTime(Int64((now.timeIntervalSince1970 - 3 * 86_400) * 1000), now: now, locale: fr).isEmpty)
    }

    @MainActor
    func testMessagesViewRendersSotaListAndSnapshotsWhenRequested() throws {
        let suite = "gg.rooftop.messages-shot.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        app.lang = .fr
        app.myAccountID = "u-me"
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)

        let pinnedFriend = Person(
            id: "u-mat",
            name: "Mat",
            online: true,
            unread: 3,
            lastAt: nowMs - 120_000,
            lastPreview: LastNotePreview(id: 101, from: "u-mat", fromName: "Mat", text: "On se fait une game ce soir ?", at: nowMs - 120_000, kind: "text")
        )
        let draftFriend = Person(
            id: "u-heri",
            name: "Heri",
            online: true,
            unread: 0,
            lastAt: nowMs - 600_000,
            lastPreview: LastNotePreview(id: 102, from: "u-me", fromName: "Ayk", text: "Je regarde ça tout de suite", at: nowMs - 600_000, kind: "text")
        )
        let offlineFriend = Person(
            id: "u-ludus",
            name: "Ludus",
            online: false,
            unread: 0,
            lastAt: nowMs - 86_400_000,
            lastPreview: LastNotePreview(id: 103, from: "u-me", fromName: "Ayk", text: "Merci pour le retour sur les AirPods !", at: nowMs - 86_400_000, kind: "text")
        )
        let mutedE2ee = Person(
            id: "u-sara",
            name: "Sara",
            online: false,
            unread: 12,
            lastAt: nowMs - 3 * 86_400_000,
            lastPreview: LastNotePreview(id: 104, from: "u-sara", fromName: "Sara", text: "", at: nowMs - 3 * 86_400_000, kind: "e2ee", e2ee: ["v": AnyCodable(1)])
        )
        let squadJSON = #"{"id":"g:squad","name":"Squad soir","people":[{"id":"u-mat","name":"Mat"},{"id":"u-heri","name":"Heri"}],"unread":1,"lastAt":\#(nowMs - 300_000),"lastPreview":{"id":105,"from":"u-heri","fromName":"Heri","text":"📷 Photo","at":\#(nowMs - 300_000),"kind":"image","fileCount":2}}"#
        let squad = try JSONDecoder().decode(GroupChat.self, from: Data(squadJSON.utf8))

        app.friends = [pinnedFriend, draftFriend, offlineFriend, mutedE2ee]
        app.groups = [squad]
        app.dmPrefs = [
            "u-mat": DmPref(with: "u-mat", pinned: true),
            "u-sara": DmPref(with: "u-sara", muted: true),
        ]
        app.dmE2eeTargets = ["u-sara"]
        app.draftByTarget["dm:u-heri"] = "J'arrive dans 5 minutes sur le vocal"
        app.decryptedLastPreviews["u-sara"] = (noteID: 104, iv: "", text: "Message déchiffré localement sur l'appareil", kind: "text", fileCount: nil)

        // Regression: deleting a note clears/replaces lastPreview + decryptedLastPreviews; presence spread preserves held lastPreview; GIF note classifies as kind="gif".
        let checkApp = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        checkApp.myAccountID = "u-me"
        checkApp.friends = [pinnedFriend]
        checkApp.decryptedLastPreviews["u-mat"] = (noteID: 101, iv: "iv1", text: "secret", kind: "text", fileCount: nil)
        // Presence update without lastPreview preserves held preview when lastAt matches.
        var presenceOnly = pinnedFriend
        presenceOnly.lastPreview = nil
        presenceOnly.online = false
        checkApp.handleHomeEvent(.person(role: "friend", person: presenceOnly))
        XCTAssertEqual(checkApp.friends.first?.lastPreview?.id, 101)
        // Server unnoted with null preview clears lastPreview + decryptedLastPreviews.
        checkApp.handleHomeEvent(.unnoted(with: "u-mat", id: 101, lastAt: 0, hasPreview: true, lastPreview: nil))
        XCTAssertNil(checkApp.friends.first?.lastPreview)
        XCTAssertNil(checkApp.decryptedLastPreviews["u-mat"])
        // Live GIF note classifies as kind="gif" with empty raw URL text.
        let gifJSON = #"{"id":202,"from":"u-mat","text":"https://static.klipy.com/ii/abc/cat.gif#320x240","at":\#(nowMs)}"#
        let gifNote = try JSONDecoder().decode(DirectNote.self, from: Data(gifJSON.utf8))
        checkApp.handleHomeEvent(.note(with: "u-mat", note: gifNote))
        XCTAssertEqual(checkApp.friends.first?.lastPreview?.kind, "gif")
        XCTAssertEqual(checkApp.friends.first?.lastPreview?.text, "")
        // 11-language coverage check for new Messages strings.
        for lang in RooftopLang.allCases where lang != .en {
            let loc = L10n(lang)
            XCTAssertNotEqual(loc.t("Brouillon : ", "Draft: "), "Draft: ", "Missing Draft translation for \(lang)")
            XCTAssertNotEqual(loc.t("Message chiffré", "Encrypted message"), "Encrypted message", "Missing Encrypted message translation for \(lang)")
        }

        let root = MessagesView()
            .environmentObject(app)
            .preferredColorScheme(.dark)
        let host = UIHostingController(rootView: root)
        let size = CGSize(width: 393, height: 852)
        host.overrideUserInterfaceStyle = .dark
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = .dark
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.frame = window.bounds
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.6))
        host.view.layoutIfNeeded()

        let renderer = UIGraphicsImageRenderer(size: size)
        let img = renderer.image { ctx in
            host.view.layer.render(in: ctx.cgContext)
        }
        let png = try XCTUnwrap(img.pngData())
        XCTAssertGreaterThan(png.count, 5_000)

        if let outPath = ProcessInfo.processInfo.environment["ROOFTOP_MESSAGES_SHOT"], !outPath.isEmpty {
            try png.write(to: URL(fileURLWithPath: outPath))
        }
    }

    func testWidgetsSpeakTheLanguageOfTheAppAndKeepItAfterSigningOut() {
        let suiteName = "gg.rooftop.widget-tests.\(UUID().uuidString)"
        defer { UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName) }

        XCTAssertNil(WidgetSnapshotStore.language(suiteName: suiteName))
        WidgetSnapshotStore.saveLanguage(.zhTw, suiteName: suiteName)
        WidgetSnapshotStore.clear(suiteName: suiteName)
        XCTAssertEqual(WidgetSnapshotStore.language(suiteName: suiteName), .zhTw)
        XCTAssertEqual(WidgetWords(.fr).title(WidgetWords(.fr).inVoice), "EN VOCAL")
        // Latin America and Portugal may say it as Spain and Brazil do; every other language has its own words.
        let own = RooftopLang.allCases.filter { ![.es419, .ptPt].contains($0) }
        XCTAssertEqual(Set(own.map { WidgetWords($0).nobodyOnline }).count, own.count)
    }

    func testWidgetSnapshotStoreRoundtripAndClear() {
        let suiteName = "gg.rooftop.widget-tests.\(UUID().uuidString)"
        defer { UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName) }

        let empty = WidgetSnapshotStore.load(suiteName: suiteName)
        XCTAssertFalse(empty.signedIn)
        XCTAssertTrue(empty.liveRooms.isEmpty)

        let snap = RooftopWidgetSnapshot(
            signedIn: true,
            myName: "Alex",
            unreadCount: 4,
            onlineFriends: [WidgetFriendSummary(id: "u1", name: "Heri", status: "online")],
            liveRooms: [WidgetLiveRoomSummary(serverSlug: "hub", serverName: "Rooftop", channelId: "ch-v1", channelName: "Lobby", memberNames: ["Heri", "Sam"])]
        )
        WidgetSnapshotStore.save(snap, suiteName: suiteName)
        let loaded = WidgetSnapshotStore.load(suiteName: suiteName)
        XCTAssertTrue(loaded.signedIn)
        XCTAssertEqual(loaded.myName, "Alex")
        XCTAssertEqual(loaded.unreadCount, 4)
        XCTAssertEqual(loaded.onlineFriends.first?.name, "Heri")
        XCTAssertEqual(loaded.liveRooms.first?.channelName, "Lobby")

        WidgetSnapshotStore.clear(suiteName: suiteName)
        XCTAssertFalse(WidgetSnapshotStore.load(suiteName: suiteName).signedIn)
    }

    func testEveryLanguageIsLocalized() {
        let en = L10n(.en)
        for lang in RooftopLang.allCases where lang != .en {
            let loc = L10n(lang)
            XCTAssertNotEqual(loc.tabHome, en.tabHome, "tabHome missing translation for \(lang.rawValue)")
            XCTAssertNotEqual(loc.friends, en.friends, "friends missing translation for \(lang.rawValue)")
            XCTAssertNotEqual(loc.signOut, en.signOut, "signOut missing translation for \(lang.rawValue)")
            XCTAssertNotEqual(loc.t("Taille du texte", "Text size"), "Text size", "extra translation missing for \(lang.rawValue)")
        }
        XCTAssertTrue(L10n(.ar).lang.isRTL)
        XCTAssertEqual(RooftopLang.parse("zh-TW"), .zhTw)
        XCTAssertEqual(RooftopLang.parse("zh-Hant-TW"), .zhTw)
        XCTAssertEqual(RooftopLang.parse("zh-HK"), .zhTw)
        XCTAssertEqual(RooftopLang.parse("zh-CN"), .zh)
    }

    func testSessionStoreFontScaleClamping() {
        let suiteName = "gg.rooftop.font-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = SessionStore(defaults: defaults, useKeychain: false)
        XCTAssertEqual(store.fontScale, 1.0, accuracy: 0.001)
        store.fontScale = 1.15
        XCTAssertEqual(store.fontScale, 1.15, accuracy: 0.001)
        store.fontScale = 5.0
        XCTAssertEqual(store.fontScale, 1.30, accuracy: 0.001)
        store.fontScale = 0.1
        XCTAssertEqual(store.fontScale, 0.85, accuracy: 0.001)
    }

    @MainActor
    func testFeedbackDiagnosticsAndSharePayloadShape() {
        let suiteName = "gg.rooftop.fb-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())

        let diag = app.feedbackDiagnosticsSummary
        XCTAssertTrue(diag.contains("app=rooftop-ios-native"))
        XCTAssertTrue(diag.contains("version="))
        XCTAssertTrue(diag.contains("view=home"))

        let sampleFile = SharedIntakePayload.SharedFile(
            url: URL(fileURLWithPath: "/tmp/demo.pdf"),
            name: "demo.pdf",
            mimeType: "application/pdf",
            size: 12345
        )
        let payload = SharedIntakePayload(
            title: "Design Doc",
            texts: ["https://rooftop.gg"],
            files: [sampleFile],
            suggestedTarget: "dm:user-77"
        )
        XCTAssertEqual(payload.title, "Design Doc")
        XCTAssertEqual(payload.suggestedTarget, "dm:user-77")
        XCTAssertFalse(sampleFile.isImage)
        XCTAssertFalse(sampleFile.isVideo)
        XCTAssertEqual(sampleFile.size, 12345)
    }

    // MARK: - Zenhook Error Reporting Scrubber, Transient Filter, Crash Breadcrumb & Payload Shape

    func testErrorScrubberStripsSecretsAndFiltersTransientNoise() {
        let dirty = "POST https://hub.rooftop.gg/i/squad#secretKey99?tok=1 Bearer abcdefgh1234567890 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefgh1234567890 user@example.com AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF-GGGGG /var/mobile/Containers/Data/Application/1234/file.db"
        let clean = RooftopErrorScrubber.scrub(dirty)

        XCTAssertTrue(clean.contains("https://hub.rooftop.gg/i/squad"))
        XCTAssertFalse(clean.contains("secretKey99"))
        XCTAssertFalse(clean.contains("tok=1"))
        XCTAssertFalse(clean.contains("abcdefgh1234567890"))
        XCTAssertTrue(clean.contains("Bearer [redacted]"))
        XCTAssertFalse(clean.contains("user@example.com"))
        XCTAssertTrue(clean.contains("[email]"))
        XCTAssertFalse(clean.contains("AAAAA-BBBBB"))
        XCTAssertTrue(clean.contains("[recovery-key]"))
        XCTAssertFalse(clean.contains("/var/mobile/Containers"))

        XCTAssertEqual(RooftopErrorScrubber.sanitizeWhereTag("ios_push_reg!! /bad"), "ios_push_regbad")
        XCTAssertEqual(RooftopErrorScrubber.sanitizeWhereTag(""), "ios_unknown")

        let offline = NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet, userInfo: [NSLocalizedDescriptionKey: "The Internet connection appears to be offline."])
        XCTAssertTrue(RooftopErrorScrubber.isTransientNetwork(offline))
        let simApns = NSError(domain: NSCocoaErrorDomain, code: 3010, userInfo: [NSLocalizedDescriptionKey: "remote notifications are not supported in the simulator"])
        XCTAssertTrue(RooftopErrorScrubber.isTransientNetwork(simApns))
        let realFault = NSError(domain: "gg.rooftop.e2ee", code: 42, userInfo: [NSLocalizedDescriptionKey: "vault_decrypt_corrupted"])
        XCTAssertFalse(RooftopErrorScrubber.isTransientNetwork(realFault))
    }

    func testCrashBreadcrumbPersistsScrubsAndFlushesOnce() {
        let suiteName = "gg.rooftop.crash-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        IosDiagnosticsReporter.recordCrashBreadcrumb(
            name: "NSInvalidArgumentException",
            reason: "bad token for alice@example.com at /Users/dev/RooftopApp.swift",
            topFrame: "0 RooftopApp 0x100042 crashSite",
            defaults: defaults
        )

        var flushed: [(String, String)] = []
        IosDiagnosticsReporter.shared.flushPendingCrash(defaults: defaults) { whereTag, msg in
            flushed.append((whereTag, msg))
        }
        XCTAssertEqual(flushed.count, 1)
        XCTAssertEqual(flushed[0].0, "ios_exception")
        XCTAssertTrue(flushed[0].1.contains("NSInvalidArgumentException"))
        XCTAssertFalse(flushed[0].1.contains("alice@example.com"))
        XCTAssertTrue(flushed[0].1.contains("[email]"))
        XCTAssertFalse(flushed[0].1.contains("/Users/dev"))

        // Second flush must be empty (sent once only).
        var second: [(String, String)] = []
        IosDiagnosticsReporter.shared.flushPendingCrash(defaults: defaults) { whereTag, msg in
            second.append((whereTag, msg))
        }
        XCTAssertTrue(second.isEmpty)
    }

    func testMetricKitCrashDeduplicatesRepeatedAndMatchingNSException() {
        let suiteName = "gg.rooftop.mk-dedup.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let now = Date().timeIntervalSince1970
        IosDiagnosticsReporter.markExceptionDelivered(version: "3514", at: now, defaults: defaults)

        // Matching SIGABRT MetricKit payload for the same build & window is suppressed (no double-count).
        XCTAssertTrue(IosDiagnosticsReporter.shouldSkipMetricKitCrash(
            version: "3514", excType: "exc=6", sig: "sig=6", at: "RooftopApp+123",
            windowBegin: now - 3600, windowEnd: now + 60, defaults: defaults
        ))
        // Genuine native SIGSEGV crash reports once, then skips duplicate re-delivery.
        XCTAssertFalse(IosDiagnosticsReporter.shouldSkipMetricKitCrash(
            version: "3514", excType: "exc=1", sig: "sig=11", at: "RooftopApp+999",
            windowBegin: now - 3600, windowEnd: now + 60, defaults: defaults
        ))
        XCTAssertTrue(IosDiagnosticsReporter.shouldSkipMetricKitCrash(
            version: "3514", excType: "exc=1", sig: "sig=11", at: "RooftopApp+999",
            windowBegin: now - 3600, windowEnd: now + 60, defaults: defaults
        ))
    }

    func testReliableCrashFlushRetriesOfflineAndDetectsFoom() async {
        let suiteName = "gg.rooftop.foom-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        // Simulate foreground OOM/watchdog termination (no markEnteredBackground called).
        IosDiagnosticsReporter.markForegroundActive(view: "chat", inCall: true, version: "3250", defaults: defaults)
        IosDiagnosticsReporter.shared.promotePreviousForegroundTermination(defaults: defaults)

        // First flush fails (offline) -> must keep pending FOOM for retry.
        let offlineOk = await IosDiagnosticsReporter.shared.flushPendingCrashReliably(defaults: defaults) { _, _ in
            false
        }
        XCTAssertFalse(offlineOk)

        // Second flush succeeds (HTTP 2xx) -> delivers ios_foom with context and clears it.
        var delivered: [(String, String)] = []
        let onlineOk = await IosDiagnosticsReporter.shared.flushPendingCrashReliably(defaults: defaults) { whereTag, msg in
            delivered.append((whereTag, msg))
            return true
        }
        XCTAssertTrue(onlineOk)
        XCTAssertEqual(delivered.count, 1)
        XCTAssertEqual(delivered[0].0, "ios_foom")
        XCTAssertTrue(delivered[0].1.contains("view=chat"))
        XCTAssertTrue(delivered[0].1.contains("in_call=true"))

        // Clean backgrounding must NOT trigger FOOM on next launch.
        IosDiagnosticsReporter.markForegroundActive(view: "home", inCall: false, version: "3250", defaults: defaults)
        IosDiagnosticsReporter.markEnteredBackground(defaults: defaults)
        IosDiagnosticsReporter.shared.promotePreviousForegroundTermination(defaults: defaults)
        let afterClean = await IosDiagnosticsReporter.shared.flushPendingCrashReliably(defaults: defaults) { _, _ in true }
        XCTAssertFalse(afterClean)
    }

    @MainActor
    func testPushManagerBuffersEarlyErrorUntilSinkAttached() {
        let pm = PushManager.shared
        let prevSink = pm.onReportError
        defer { pm.onReportError = prevSink }

        pm.onReportError = nil
        let simErr = NSError(domain: NSCocoaErrorDomain, code: 3010, userInfo: [NSLocalizedDescriptionKey: "remote notifications are not supported in the simulator"])
        pm.didFailToRegisterForRemoteNotifications(error: simErr)
        let realErr = NSError(domain: "APNsTest", code: 5001, userInfo: [NSLocalizedDescriptionKey: "missing aps-environment entitlement"])
        pm.didFailToRegisterForRemoteNotifications(error: realErr)

        var received: [(String, String)] = []
        pm.onReportError = { whereTag, msg in
            received.append((whereTag, msg))
        }
        XCTAssertEqual(received.count, 1)
        XCTAssertEqual(received[0].0, "ios_push_reg")
        XCTAssertTrue(received[0].1.contains("missing aps-environment entitlement"))
    }

    func testImageDownsampleCapsLargePhotoAndKeepsSevenPhotosInCache() throws {
        // Synthesize a 3000x2000 PNG (~24 MB uncompressed RGBA) matching high-res phone camera uploads.
        let srcWidth = 3000
        let srcHeight = 2000
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: srcWidth,
            height: srcHeight,
            bitsPerComponent: 8,
            bytesPerRow: srcWidth * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            XCTFail("Failed to allocate CGContext")
            return
        }
        ctx.setFillColor(red: 0.42, green: 0.36, blue: 1.0, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: srcWidth, height: srcHeight))
        guard let cg = ctx.makeImage(), let pngData = UIImage(cgImage: cg).pngData() else {
            XCTFail("Failed to encode synthetic PNG")
            return
        }

        let inlineMax = RooftopImageDecoder.inlineChatMaxPixelSize
        guard let thumb = RooftopImageDecoder.downsample(data: pngData, maxPixelSize: inlineMax) else {
            XCTFail("Expected downsampled UIImage")
            return
        }
        let thumbW = thumb.cgImage?.width ?? Int(thumb.size.width * thumb.scale)
        let thumbH = thumb.cgImage?.height ?? Int(thumb.size.height * thumb.scale)
        XCTAssertLessThanOrEqual(max(thumbW, thumbH), Int(inlineMax))
        XCTAssertGreaterThan(min(thumbW, thumbH), 0)

        // Downsampled inline cost must stay far below 3 MB (vs 24 MB raw), so 7 photos never thrash the 40 MB cache.
        let thumbCost = RooftopImageDecoder.bitmapByteCost(of: thumb)
        XCTAssertLessThan(thumbCost, 3 * 1024 * 1024)

        let cache = RooftopImageCache.shared
        cache.removeAll()
        defer { cache.removeAll() }

        let urls = (1...7).compactMap { URL(string: "https://media.rooftop.gg/home/photo-\($0).jpg") }
        for u in urls {
            cache.insert(thumb, for: u, maxPixelSize: inlineMax)
        }
        for u in urls {
            XCTAssertNotNil(cache.image(for: u, maxPixelSize: inlineMax), "All 7 downsampled photos must remain cached")
        }

        // Inline thumbnail and full-screen lightbox cache keys must not collide.
        XCTAssertNil(cache.image(for: urls[0], maxPixelSize: RooftopImageDecoder.lightboxMaxPixelSize))
    }

    @MainActor
    func testDmAndChannelAuthorAvatarResolution() {
        let suiteName = "gg.rooftop.avatar-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        app.myAccountID = "r-taj"
        app.myAvatar = "135d49f7b8443b11b873bdffd2091fc5"
        app.myProfileColor = "#EAB308"
        app.friends = [
            Person(id: "a-ayk", name: "Ayk", avatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", online: true, color: "#22C55E"),
            Person(id: RooftopConfig.supportBotID, name: "Support Rooftop", avatar: nil, online: true, official: true),
        ]
        app.groups = [
            GroupChat(
                id: "g:squad",
                name: "Squad",
                people: [GroupMember(id: "r-guest", name: "Guest", avatar: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", rooftopTeam: nil)],
                unread: 0,
                lastAt: 0
            ),
        ]
        app.dmRequests = [
            DmRequest(from: "r-new", name: "Newbie", avatar: "cccccccccccccccccccccccccccccccc", preview: "hi", at: 0, unread: 1),
        ]

        // 1. Own DM message without persona keeps custom avatar and profile color instead of falling back to default preset.
        let selfDm = app.resolveChatAuthor(authorID: "r-taj", persona: nil, isHome: true, dmTargetID: "a-ayk")
        XCTAssertEqual(selfDm.avatarID, "135d49f7b8443b11b873bdffd2091fc5")
        XCTAssertEqual(selfDm.colorHex, "#EAB308")
        XCTAssertFalse(selfDm.isOfficial)

        // 2. Friend DM message without persona resolves friend's live avatar and color.
        let friendDm = app.resolveChatAuthor(authorID: "a-ayk", persona: nil, isHome: true, dmTargetID: "a-ayk")
        XCTAssertEqual(friendDm.avatarID, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        XCTAssertEqual(friendDm.colorHex, "#22C55E")
        XCTAssertFalse(friendDm.isOfficial)

        // 3. Group member and DM request avatars resolve cleanly too.
        XCTAssertEqual(
            app.resolveChatAuthor(authorID: "r-guest", persona: nil, isHome: true, dmTargetID: "g:squad").avatarID,
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        )
        XCTAssertEqual(
            app.resolveChatAuthor(authorID: "r-new", persona: nil, isHome: true, dmTargetID: "r-new").avatarID,
            "cccccccccccccccccccccccccccccccc"
        )

        // An account nobody knows is a member, never its internal id.
        XCTAssertEqual(app.memberName(for: "r-new"), "Newbie")
        XCTAssertEqual(app.memberName(for: "r-parti"), app.l10n.t("Membre", "Member"))

        // 4. Official Support Rooftop DM keeps its official flag.
        let supportDm = app.resolveChatAuthor(authorID: RooftopConfig.supportBotID, persona: nil, isHome: true, dmTargetID: RooftopConfig.supportBotID)
        XCTAssertTrue(supportDm.isOfficial)

        // 5. Default-profile persona (style/color only, no explicit avatar) inherits live account avatar.
        let defaultPersona = MessagePersona(id: "default", name: "sam", avatar: nil, color: "#F59E0B")
        let styledDm = app.resolveChatAuthor(authorID: "r-taj", persona: defaultPersona, isHome: true, dmTargetID: "a-ayk")
        XCTAssertEqual(styledDm.avatarID, "135d49f7b8443b11b873bdffd2091fc5")
        XCTAssertEqual(styledDm.colorHex, "#F59E0B")

        // 6. Explicit persona avatar overrides live avatar; RP alt persona without explicit avatar never leaks real account avatar.
        let explicitAlt = MessagePersona(id: "alt-1", name: "Kael", avatar: "preset:17", color: "#38BDF8")
        XCTAssertEqual(
            app.resolveChatAuthor(authorID: "r-taj", persona: explicitAlt, isHome: true, dmTargetID: "a-ayk").avatarID,
            "preset:17"
        )
        let plainAlt = MessagePersona(id: "alt-1", name: "Kael", avatar: nil, color: nil)
        XCTAssertNil(
            app.resolveChatAuthor(authorID: "r-taj", persona: plainAlt, isHome: true, dmTargetID: "a-ayk").avatarID
        )
    }

    func testTabBarUserAvatarRendererProducesOriginalRetinaIconsAndAspectFill() {
        TabBarUserAvatarRenderer.clearCache()
        let palette = RooftopPalette.palette(for: .obsidian)

        // Aspect-fill preserves aspect ratio for both landscape and portrait photos.
        let target = CGRect(x: 3, y: 3, width: 22, height: 22)
        let landscape = TabBarUserAvatarRenderer.aspectFillRect(imageSize: CGSize(width: 200, height: 100), targetRect: target)
        XCTAssertEqual(landscape.height, 22, accuracy: 0.01)
        XCTAssertEqual(landscape.width, 44, accuracy: 0.01)
        XCTAssertEqual(landscape.midX, target.midX, accuracy: 0.01)

        let portrait = TabBarUserAvatarRenderer.aspectFillRect(imageSize: CGSize(width: 100, height: 200), targetRect: target)
        XCTAssertEqual(portrait.width, 22, accuracy: 0.01)
        XCTAssertEqual(portrait.height, 44, accuracy: 0.01)
        XCTAssertEqual(portrait.midY, target.midY, accuracy: 0.01)

        // Rendered tab bar image keeps `.alwaysOriginal` mode at exact 28pt @3x (84x84px).
        let unselected = TabBarUserAvatarRenderer.render(
            name: "Ayk",
            sourceImage: nil,
            colorHex: "#6C5BFF",
            status: .online,
            selected: false,
            palette: palette,
            scale: 3.0
        )
        let selected = TabBarUserAvatarRenderer.render(
            name: "Ayk",
            sourceImage: nil,
            colorHex: "#6C5BFF",
            status: .online,
            selected: true,
            palette: palette,
            scale: 3.0
        )
        let busy = TabBarUserAvatarRenderer.render(
            name: "Ayk",
            sourceImage: nil,
            colorHex: "#6C5BFF",
            status: .busy,
            selected: true,
            palette: palette,
            scale: 3.0
        )
        let invisible = TabBarUserAvatarRenderer.render(
            name: "Ayk",
            sourceImage: nil,
            colorHex: "#6C5BFF",
            status: .invisible,
            selected: false,
            palette: palette,
            scale: 3.0
        )

        XCTAssertEqual(unselected.renderingMode, .alwaysOriginal)
        XCTAssertEqual(selected.renderingMode, .alwaysOriginal)
        XCTAssertEqual(selected.size, CGSize(width: 28, height: 28))
        XCTAssertEqual(selected.scale, 3.0, accuracy: 0.01)
        XCTAssertEqual(selected.cgImage?.width, 84)
        XCTAssertEqual(selected.cgImage?.height, 84)

        // Selection ring and status dot visibly change the rendered PNG bytes.
        XCTAssertNotEqual(unselected.pngData(), selected.pngData())
        XCTAssertNotEqual(selected.pngData(), busy.pngData())
        XCTAssertNotEqual(unselected.pngData(), invisible.pngData())
    }

    func testSpaceUnreadReconciliationAndCrossServerBadge() {
        let spaces = [
            SpaceEntry(slug: "squad", name: "Squad", unread: 9, mentions: 2),
            SpaceEntry(slug: "hub", name: "Rooftop", unread: 3, mentions: 1),
        ]
        let clearedReads: [String: ChannelRead] = [
            "ch-rooftop": ChannelRead(channel: "ch-rooftop", upTo: 50, unread: 0, tagged: 0),
            "ch-deploys": ChannelRead(channel: "ch-deploys", upTo: 70, unread: 0, tagged: 0),
        ]
        let reconciled = AppModel.reconcileSpacesWithActiveReads(
            spaces: spaces,
            activeSlug: "squad",
            reads: clearedReads
        )
        XCTAssertNil(reconciled.first(where: { $0.slug == "squad" })?.unread)
        XCTAssertNil(reconciled.first(where: { $0.slug == "squad" })?.mentions)
        XCTAssertEqual(reconciled.first(where: { $0.slug == "hub" })?.unread, 3)

        // Cross-server badge sums active server live reads + other servers' unread counts.
        let totalWithOther = AppModel.totalServerUnreadCount(
            spaces: reconciled,
            activeSlug: "squad",
            channelReads: clearedReads,
            serverConnected: true
        )
        XCTAssertEqual(totalWithOther, 3)

        let activeNewReads = ["ch-rooftop": ChannelRead(channel: "ch-rooftop", upTo: 50, unread: 2, tagged: 0)]
        let totalBoth = AppModel.totalServerUnreadCount(
            spaces: reconciled,
            activeSlug: "squad",
            channelReads: activeNewReads,
            serverConnected: true
        )
        XCTAssertEqual(totalBoth, 5)
    }

    func testPasteboardBehaviorSupportsTextURLsAndImages() {
        XCTAssertFalse(PasteboardBehavior.canPaste(hasStrings: false, hasURLs: false, hasImages: false, acceptsImages: true))
        XCTAssertTrue(PasteboardBehavior.canPaste(hasStrings: true, hasURLs: false, hasImages: false, acceptsImages: false))
        XCTAssertTrue(PasteboardBehavior.canPaste(hasStrings: false, hasURLs: true, hasImages: false, acceptsImages: false))
        XCTAssertTrue(PasteboardBehavior.canPaste(hasStrings: false, hasURLs: false, hasImages: true, acceptsImages: true))
        XCTAssertFalse(PasteboardBehavior.canPaste(hasStrings: false, hasURLs: false, hasImages: true, acceptsImages: false))
        XCTAssertNil(PasteboardBehavior.sanitizedText(""))
        XCTAssertNil(PasteboardBehavior.sanitizedText(nil))
        XCTAssertEqual(PasteboardBehavior.sanitizedText("https://rooftop.gg/i/hub"), "https://rooftop.gg/i/hub")
    }

    @MainActor
    func testE2eePlaintextInjectionBlockedOnIOS() {
        let suiteName = "gg.rooftop.e2ee-guard-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let store = SessionStore(defaults: defaults, useKeychain: false)
        let app = AppModel(store: store, identity: .generateEphemeral())
        app.lang = .en
        app.activeServerURL = "https://space.rooftop.gg"
        store.pinEncryptedChannels(["ch-secret"], for: app.activeServerURL)
        app.dmE2eeTargets = ["acc-bob"]

        let injectedChannelMsg = ChatItem(
            id: 101,
            authorID: "m-attacker",
            authorName: "Attacker",
            text: "forged channel plaintext",
            at: 1_798_000_000_000,
            files: [],
            reactions: [],
            reply: nil,
            edited: nil,
            isSystem: false,
            isCall: false,
            callDurationSec: nil,
            callMissed: false,
            isWizz: false,
            pinned: false,
            persona: nil,
            isEncrypted: false,
            e2eeEnvelope: nil,
            e2eeUnreadableReason: nil
        )
        let blockedCh = app.decryptChatItem(
            injectedChannelMsg,
            isDM: false,
            target: "ch-secret",
            isLive: true,
            isEdit: false
        )
        XCTAssertNotEqual(blockedCh.text, "forged channel plaintext")
        XCTAssertTrue(blockedCh.text.contains("Unencrypted message blocked"))

        let injectedDmMsg = ChatItem(
            id: 102,
            authorID: "acc-bob",
            authorName: "Bob",
            text: "forged dm plaintext",
            at: 1_798_000_001_000,
            files: [],
            reactions: [],
            reply: nil,
            edited: nil,
            isSystem: false,
            isCall: false,
            callDurationSec: nil,
            callMissed: false,
            isWizz: false,
            pinned: false,
            persona: nil,
            isEncrypted: false,
            e2eeEnvelope: nil,
            e2eeUnreadableReason: nil
        )
        let blockedDm = app.decryptChatItem(
            injectedDmMsg,
            isDM: true,
            target: "acc-bob",
            isLive: true,
            isEdit: false
        )
        XCTAssertNotEqual(blockedDm.text, "forged dm plaintext")
        XCTAssertTrue(blockedDm.text.contains("Unencrypted message blocked"))

        // Pre-opt-in historical DM messages remain readable when isLive == false.
        let historyDm = app.decryptChatItem(
            injectedDmMsg,
            isDM: true,
            target: "acc-bob",
            isLive: false,
            isEdit: false
        )
        XCTAssertEqual(historyDm.text, "forged dm plaintext")
    }

    // MARK: - Streaming GIF / Animated Image Engine (Zero Main-Thread Freeze, Bounded RAM)

    func testAnimatedImageStreamPreparesDownsampledFramesWithoutMaterializingAllFrames() throws {
        // Synthesize a 4-frame 640x360 GIF with explicit per-frame delays in memory.
        let raw = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(raw, UTType.gif.identifier as CFString, 4, nil) else {
            XCTFail("Failed to create GIF destination")
            return
        }
        let fileProps: [CFString: Any] = [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]]
        CGImageDestinationSetProperties(dest, fileProps as CFDictionary)
        let delays = [0.05, 0.12, 0.08, 0.20]
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 640, height: 360))
        for (idx, delay) in delays.enumerated() {
            let img = renderer.image { ctx in
                UIColor(hue: CGFloat(idx) * 0.25, saturation: 0.8, brightness: 0.9, alpha: 1).setFill()
                ctx.fill(CGRect(x: 0, y: 0, width: 640, height: 360))
            }
            let frameProps: [CFString: Any] = [
                kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFUnclampedDelayTime: delay]
            ]
            CGImageDestinationAddImage(dest, img.cgImage!, frameProps as CFDictionary)
        }
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        let gifData = raw as Data

        // 1. prepareStream reads all 4 frame delays and decodes ONLY downsampled Frame 0 (<= 240 px).
        let stream = try XCTUnwrap(AnimatedImageDecoder.prepareStream(gifData, maxPixelSize: 240))
        XCTAssertEqual(stream.frameCount, 4)
        XCTAssertEqual(stream.delays.count, 4)
        XCTAssertEqual(stream.delays[0], 0.05, accuracy: 0.015)
        XCTAssertEqual(stream.delays[1], 0.12, accuracy: 0.015)
        let f0W = stream.firstFrame.cgImage?.width ?? 0
        let f0H = stream.firstFrame.cgImage?.height ?? 0
        XCTAssertGreaterThan(f0W, 0)
        XCTAssertLessThanOrEqual(max(f0W, f0H), 240)

        // 2. On-demand decodeFrame produces downsampled subsequent frames cleanly.
        let frame2 = try XCTUnwrap(AnimatedImageDecoder.decodeFrame(source: stream.source, index: 2, maxPixelSize: 240))
        XCTAssertLessThanOrEqual(max(frame2.cgImage?.width ?? 0, frame2.cgImage?.height ?? 0), 240)

        // 3. Fallback decode() also enforces downsampling, and bitmapByteCost accounts for ALL frames.
        let animated = try XCTUnwrap(AnimatedImageDecoder.decode(gifData, maxPixelSize: 200))
        let frames = try XCTUnwrap(animated.images)
        XCTAssertEqual(frames.count, 4)
        let singleCost = RooftopImageDecoder.bitmapByteCost(of: frames[0])
        let totalCost = RooftopImageDecoder.bitmapByteCost(of: animated)
        XCTAssertEqual(totalCost, singleCost * 4)

        // 4. Compact compressed data cache stores and retrieves raw GIF bytes cleanly.
        let url = URL(string: "https://rooftop.gg/media/test-anim.gif")!
        let dataCache = RooftopAnimatedDataCache(countLimit: 4, totalCostLimit: 1024 * 1024)
        dataCache.insert(gifData, for: url)
        XCTAssertEqual(dataCache.data(for: url), gifData)

        // 5. Static single-frame assets (e.g. static WebP) preserve full inline chat resolution (780 px),
        //    and portrait 9:16 animated aspect-fill GIFs scale the cap so the short side stays sharp.
        let staticCap = AnimatedImageDecoder.effectiveMaxPixelSize(
            frameCount: 1,
            sourceSize: CGSize(width: 1200, height: 1600),
            baseMaxPixelSize: AnimatedImageDecoder.inlineGifMaxPixelSize,
            contentMode: .scaleAspectFill,
            targetPixelSize: CGSize(width: 780, height: 840)
        )
        XCTAssertEqual(staticCap, RooftopImageDecoder.inlineChatMaxPixelSize)

        let portraitGifCap = AnimatedImageDecoder.effectiveMaxPixelSize(
            frameCount: 24,
            sourceSize: CGSize(width: 900, height: 1600),
            baseMaxPixelSize: AnimatedImageDecoder.inlineGifMaxPixelSize,
            contentMode: .scaleAspectFill,
            targetPixelSize: CGSize(width: 780, height: 840)
        )
        XCTAssertEqual(portraitGifCap, AnimatedImageDecoder.aspectFillAnimatedCap)
    }

    func testAnimatedMediaLoaderCancelsOnlyWhenLastWaiterCancels() async {
        final class FetchTracker: @unchecked Sendable {
            private let lock = NSLock()
            var fetchCount = 0
            var cancelledCount = 0
            func recordStart() { lock.lock(); fetchCount += 1; lock.unlock() }
            func recordCancel() { lock.lock(); cancelledCount += 1; lock.unlock() }
        }

        let tracker = FetchTracker()
        let cache = RooftopAnimatedDataCache(countLimit: 4, totalCostLimit: 1024 * 1024)
        let loader = AnimatedMediaLoader(cache: cache) { _ in
            tracker.recordStart()
            do {
                try await Task.sleep(nanoseconds: 250_000_000)
                return Data("GIF89a-payload".utf8)
            } catch {
                tracker.recordCancel()
                throw error
            }
        }

        // Case A: Two waiters share one fetch; cancelling waiter 1 lets waiter 2 complete.
        let urlA = URL(string: "https://rooftop.gg/media/shared-a.gif")!
        let w1 = Task { await loader.data(for: urlA) }
        let w2 = Task { await loader.data(for: urlA) }
        try? await Task.sleep(nanoseconds: 40_000_000)
        w1.cancel()
        let res2 = await w2.value
        XCTAssertEqual(res2, Data("GIF89a-payload".utf8))
        XCTAssertEqual(tracker.fetchCount, 1)
        XCTAssertEqual(tracker.cancelledCount, 0)

        // Case B: Cancelling ALL waiters cancels the underlying download cleanly.
        let urlB = URL(string: "https://rooftop.gg/media/shared-b.gif")!
        let b1 = Task { await loader.data(for: urlB) }
        let b2 = Task { await loader.data(for: urlB) }
        try? await Task.sleep(nanoseconds: 40_000_000)
        b1.cancel()
        b2.cancel()
        _ = await b1.value
        _ = await b2.value
        try? await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertEqual(tracker.fetchCount, 2)
        XCTAssertEqual(tracker.cancelledCount, 1)
    }
}
