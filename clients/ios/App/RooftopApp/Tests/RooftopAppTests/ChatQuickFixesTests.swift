import Foundation
import XCTest
@testable import RooftopApp

final class ChatQuickFixesTests: XCTestCase {

    private func resolveSharedURL(_ fileName: String) throws -> URL {
        let testFile = URL(fileURLWithPath: #filePath)
        let repoRoot = testFile
            .deletingLastPathComponent() // RooftopAppTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // RooftopApp
            .deletingLastPathComponent() // App
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // clients
            .deletingLastPathComponent() // repo root
        let url = repoRoot.appendingPathComponent("shared").appendingPathComponent(fileName)
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path), "Missing shared fixture at \(url.path)")
        return url
    }

    // MARK: - 1. Rich cards (WebhookEmbed / #deploys)

    func testWebhookEmbedDecodesIntAndHexColorsWorkflowFieldsAndFooter() throws {
        let json = """
        {
            "id": 9001,
            "channel": "ch-deploys",
            "author": "wh:deploy",
            "name": "Deploy Bot",
            "text": "",
            "at": 1798000000000,
            "webhook": {
                "id": "wh-1",
                "color": "#22C55E",
                "avatar": "file-wh-avatar"
            },
            "embeds": [
                {
                    "title": "Deploy rooftop #2801",
                    "description": "Rolling out production build",
                    "url": "https://rooftop.gg/releases/2801",
                    "color": 6640890,
                    "icon": "rocket",
                    "fields": [
                        {"name": "Branch", "value": "main", "inline": true},
                        {"name": "Commit", "value": "abc1234", "inline": true},
                        {"name": "Target", "value": "hub.rooftop.gg"}
                    ],
                    "workflow": {
                        "state": "failed",
                        "steps": [
                            {"name": "Build", "state": "done", "seconds": 42.3, "info": "arm64"},
                            {"name": "Test", "state": "failed", "seconds": 12.0, "info": "2 failed"},
                            {"name": "Publish", "state": "skipped"}
                        ],
                        "error": "Exit code 1: unit test failure"
                    },
                    "footer": "git · main@abc1234",
                    "timestamp": "2026-12-25T08:00:00Z"
                },
                {
                    "title": "Hex color fallback",
                    "url": "javascript:alert(1)",
                    "color": "#ff8800"
                }
            ]
        }
        """

        let decoded = try JSONDecoder().decode(ChannelMessage.self, from: Data(json.utf8))
        let item = decoded.toChatItem()

        XCTAssertEqual(item.text, "")
        XCTAssertEqual(item.webhook, WebhookMeta(id: "wh-1", color: "#22C55E", avatar: "file-wh-avatar"))
        XCTAssertEqual(item.embeds.count, 2)

        let first = item.embeds[0]
        XCTAssertEqual(first.title, "Deploy rooftop #2801")
        XCTAssertEqual(first.description, "Rolling out production build")
        XCTAssertEqual(first.color, 0x6554FA)
        XCTAssertEqual(first.icon, "rocket")
        XCTAssertEqual(first.safeHTTPSURL?.absoluteString, "https://rooftop.gg/releases/2801")
        XCTAssertEqual(first.safeDisplayHost, "rooftop.gg")
        XCTAssertEqual(first.fields?.count, 3)
        XCTAssertEqual(first.fields?[0].inline, true)
        XCTAssertEqual(first.fields?[2].name, "Target")
        XCTAssertEqual(first.footer, "git · main@abc1234")
        XCTAssertEqual(first.timestamp, "2026-12-25T08:00:00Z")

        let wf = try XCTUnwrap(first.workflow)
        XCTAssertEqual(wf.state, "failed")
        XCTAssertEqual(wf.steps.count, 3)
        XCTAssertEqual(wf.steps[0].name, "Build")
        XCTAssertEqual(wf.steps[0].seconds ?? 0, 42.3, accuracy: 0.01)
        XCTAssertEqual(wf.steps[0].info, "arm64")
        XCTAssertEqual(wf.steps[1].state, "failed")
        XCTAssertEqual(wf.steps[2].state, "skipped")
        XCTAssertEqual(wf.error, "Exit code 1: unit test failure")

        let second = item.embeds[1]
        XCTAssertEqual(second.color, 0xFF8800)
        XCTAssertNil(second.safeHTTPSURL, "Non-HTTPS embed URLs must be rejected")
        XCTAssertNil(second.safeDisplayHost)

        // Duration formatting sanity checks
        XCTAssertEqual(WebhookEmbedCardView.formatDuration(0.4), "0.4s")
        XCTAssertEqual(WebhookEmbedCardView.formatDuration(42), "42s")
        XCTAssertEqual(WebhookEmbedCardView.formatDuration(120), "2m")
        XCTAssertEqual(WebhookEmbedCardView.formatDuration(125), "2m 5s")
    }

    @MainActor
    func testAppModelPreservesEmbedsAndWebhookAuthorMetadata() throws {
        let suiteName = "gg.rooftop.webhook-tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        app.activeServerURL = "https://hub.rooftop.gg"

        let webhook = WebhookMeta(id: "wh-deploy", color: "#34E58C", avatar: "wh-pic-1")
        let resolved = app.resolveChatAuthor(
            authorID: "wh:deploy",
            persona: nil,
            isHome: false,
            dmTargetID: nil,
            webhook: webhook
        )
        XCTAssertEqual(resolved.avatarID, "wh-pic-1")
        XCTAssertEqual(resolved.colorHex, "#34E58C")
        XCTAssertFalse(resolved.isOfficial)

        let runningJSON = """
        {
            "id": 77,
            "channel": "ch-deploys",
            "author": "wh:deploy",
            "name": "Deploys",
            "text": "",
            "at": 1798000001000,
            "webhook": {"id": "wh-deploy", "color": "#34E58C", "avatar": "wh-pic-1"},
            "embeds": [{"title": "Release #1", "workflow": {"state": "running", "steps": [{"name": "Build", "state": "running"}]}}]
        }
        """
        let runningMsg = try JSONDecoder().decode(ChannelMessage.self, from: Data(runningJSON.utf8))
        app.handlePlaceEvent(.message(serverURL: "https://hub.rooftop.gg", message: runningMsg))
        XCTAssertEqual(app.channelMessages["ch-deploys"]?.first?.embeds.first?.workflow?.state, "running")
        XCTAssertEqual(app.channelMessages["ch-deploys"]?.first?.webhook?.id, "wh-deploy")

        // Live edited update transitions embed workflow to passed while keeping webhook metadata
        let passedJSON = """
        {
            "id": 77,
            "channel": "ch-deploys",
            "author": "wh:deploy",
            "name": "Deploys",
            "text": "",
            "at": 1798000001000,
            "edited": 1798000015000,
            "embeds": [{"title": "Release #1", "workflow": {"state": "passed", "steps": [{"name": "Build", "state": "done", "seconds": 14}]}}]
        }
        """
        let passedMsg = try JSONDecoder().decode(ChannelMessage.self, from: Data(passedJSON.utf8))
        app.handlePlaceEvent(.edited(serverURL: "https://hub.rooftop.gg", channel: "ch-deploys", message: passedMsg))
        let updated = try XCTUnwrap(app.channelMessages["ch-deploys"]?.first)
        XCTAssertEqual(updated.embeds.first?.workflow?.state, "passed")
        XCTAssertEqual(updated.webhook?.id, "wh-deploy")
        XCTAssertEqual(updated.edited, 1798000015000)
    }

    // MARK: - 2. Emoji Catalog, CustomEmoji & L10n

    func testEmojiCatalogLoadsFromBundleMatchesSharedAndSearchesFrEn() throws {
        let catalog = EmojiCatalog.shared
        XCTAssertEqual(catalog.categories.count, 9, "Bundled catalog must contain all 9 Unicode categories")

        // Cross-check exact parity against canonical shared/emoji-catalog.json
        let sharedData = try Data(contentsOf: resolveSharedURL("emoji-catalog.json"))
        let sharedCategories = try EmojiCatalog.parse(data: sharedData)
        XCTAssertEqual(catalog.categories.count, sharedCategories.count)
        XCTAssertEqual(
            catalog.categories.map(\.id),
            sharedCategories.map(\.id)
        )
        XCTAssertEqual(
            catalog.categories.reduce(0) { $0 + $1.emojis.count },
            sharedCategories.reduce(0) { $0 + $1.emojis.count }
        )

        // FR & EN search (including diacritics)
        let fireEN = catalog.search("fire")
        XCTAssertTrue(fireEN.contains(where: { $0.glyph == "🔥" }), "EN search 'fire' should find 🔥")
        let fireFR = catalog.search("feu")
        XCTAssertTrue(fireFR.contains(where: { $0.glyph == "🔥" }), "FR search 'feu' should find 🔥")
        let heartFR = catalog.search("cœur")
        XCTAssertTrue(heartFR.contains(where: { $0.glyph == "❤️" }), "Accent/ligature FR search 'cœur' should find ❤️")
        let smileFR = catalog.search("sourire")
        XCTAssertTrue(smileFR.contains(where: { $0.glyph == "😀" }), "FR search 'sourire' should find 😀")
        XCTAssertTrue(catalog.search("   ").isEmpty)

        // Recents persistence in isolated UserDefaults
        let suiteName = "gg.rooftop.emoji-recents.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        XCTAssertTrue(EmojiCatalog.recentEmojis(defaults: defaults).isEmpty)
        EmojiCatalog.recordRecent("🔥", defaults: defaults)
        EmojiCatalog.recordRecent("🎉", defaults: defaults)
        EmojiCatalog.recordRecent("🔥", defaults: defaults)
        XCTAssertEqual(EmojiCatalog.recentEmojis(defaults: defaults), ["🔥", "🎉"])
    }

    func testCustomEmojiDecodingAndTokenValidation() throws {
        let json = """
        [
            {"id": "e1", "name": "party_blob", "fileId": "file-abc", "createdBy": "u1", "createdAt": 1700000000000},
            {"name": "gg_wp", "file": "file-xyz"}
        ]
        """
        let emojis = try JSONDecoder().decode([CustomEmoji].self, from: Data(json.utf8))
        XCTAssertEqual(emojis.count, 2)
        XCTAssertEqual(emojis[0].id, "e1")
        XCTAssertEqual(emojis[0].token, ":party_blob:")
        XCTAssertEqual(
            emojis[0].imageURL(serverBase: "https://hub.rooftop.gg")?.absoluteString,
            "https://hub.rooftop.gg/files/file-abc"
        )
        XCTAssertEqual(emojis[1].id, "gg_wp")
        XCTAssertEqual(emojis[1].fileId, "file-xyz")

        XCTAssertEqual(CustomEmoji.customTokenName(from: ":party_blob:"), "party_blob")
        XCTAssertNil(CustomEmoji.customTokenName(from: "🔥"))
        XCTAssertNil(CustomEmoji.customTokenName(from: ":A:"))
        XCTAssertNil(CustomEmoji.customTokenName(from: ":bad name:"))
        XCTAssertTrue(EmojiCatalog.matchesCustomEmoji("party_blob", query: ":party"))
        XCTAssertFalse(EmojiCatalog.matchesCustomEmoji("party_blob", query: "rocket"))
    }

    func testReactionPickerL10nStringsExistInFrAndEn() {
        let fr = L10n(.fr)
        let en = L10n(.en)

        XCTAssertFalse(fr.moreReactions.isEmpty)
        XCTAssertFalse(en.moreReactions.isEmpty)
        XCTAssertNotEqual(fr.moreReactions, en.moreReactions)

        XCTAssertFalse(fr.reactionsTitle.isEmpty)
        XCTAssertFalse(en.reactionsTitle.isEmpty)
        XCTAssertNotEqual(fr.reactionsTitle, en.reactionsTitle)

        XCTAssertFalse(fr.searchEmojisPlaceholder.isEmpty)
        XCTAssertFalse(en.searchEmojisPlaceholder.isEmpty)
        XCTAssertNotEqual(fr.searchEmojisPlaceholder, en.searchEmojisPlaceholder)

        XCTAssertFalse(fr.recentEmojis.isEmpty)
        XCTAssertFalse(en.recentEmojis.isEmpty)
        XCTAssertNotEqual(fr.recentEmojis, en.recentEmojis)

        XCTAssertFalse(fr.serverEmojis.isEmpty)
        XCTAssertFalse(en.serverEmojis.isEmpty)
        XCTAssertNotEqual(fr.serverEmojis, en.serverEmojis)

        XCTAssertFalse(fr.noEmojisFound.isEmpty)
        XCTAssertFalse(en.noEmojisFound.isEmpty)
        XCTAssertNotEqual(fr.noEmojisFound, en.noEmojisFound)
    }

    // MARK: - 3. Loading Skeleton State Transitions (isLoadingHistory)

    @MainActor
    func testIsLoadingHistoryTransitionsAndResetsOnServerSwitchAndSignOut() {
        let suiteName = "gg.rooftop.history-loading.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        app.activeServerURL = "https://hub.rooftop.gg"

        let chDest = ChatDestination.channel(serverURL: "https://hub.rooftop.gg", channelID: "ch-empty", title: "#empty")
        let dmDest = ChatDestination.direct(targetID: "user-42", title: "Alice", isGroup: false)

        // Initially loading before history / notes arrive
        XCTAssertTrue(app.isLoadingHistory(for: chDest))
        XCTAssertTrue(app.isLoadingHistory(for: dmDest))

        // Empty history arrives -> confirmed empty, no longer loading
        app.handlePlaceEvent(.history(serverURL: "https://hub.rooftop.gg", channel: "ch-empty", messages: [], more: false, before: nil))
        XCTAssertFalse(app.isLoadingHistory(for: chDest))
        XCTAssertTrue(app.loadedChannels.contains("ch-empty"))

        // Empty DM notes arrive -> confirmed empty, no longer loading
        app.handleHomeEvent(.notes(with: "user-42", notes: [], more: false, before: nil))
        XCTAssertFalse(app.isLoadingHistory(for: dmDest))
        XCTAssertTrue(app.loadedDMs.contains("user-42"))

        // Switching to another server clears loadedChannels (while preserving loadedDMs)
        app.switchDisplayedServerForTesting(serverURL: "https://guild.rooftop.gg", slug: "guild")
        XCTAssertTrue(app.loadedChannels.isEmpty)
        XCTAssertTrue(app.isLoadingHistory(for: ChatDestination.channel(serverURL: "https://guild.rooftop.gg", channelID: "ch-empty", title: "#empty")))
        XCTAssertFalse(app.isLoadingHistory(for: dmDest))

        // History refusal (e.g. private_room) ends the loading skeleton instead of spinning forever
        let refusedDest = ChatDestination.channel(serverURL: "https://guild.rooftop.gg", channelID: "ch-secret", title: "#secret")
        app.activeChat = refusedDest
        XCTAssertTrue(app.isLoadingHistory(for: refusedDest))
        app.handlePlaceEvent(.error(serverURL: "https://guild.rooftop.gg", code: "private_room", named: false))
        XCTAssertFalse(app.isLoadingHistory(for: refusedDest))

        // Sign-out clears both loadedChannels and loadedDMs
        app.handlePlaceEvent(.history(serverURL: "https://guild.rooftop.gg", channel: "ch-other", messages: [], more: false, before: nil))
        XCTAssertFalse(app.loadedChannels.isEmpty)
        app.resetInMemoryAccountState(leaving: "acc-me")
        XCTAssertTrue(app.loadedChannels.isEmpty)
        XCTAssertTrue(app.loadedDMs.isEmpty)
        XCTAssertTrue(app.isLoadingHistory(for: dmDest))
    }

    @MainActor
    func testActiveServerEmojisUpdateOnWelcomeAndLiveEvent() {
        let suiteName = "gg.rooftop.server-emojis.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let app = AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
        app.activeServerURL = "https://hub.rooftop.gg"

        let e1 = CustomEmoji(id: "e1", name: "wave_cat", fileId: "f1")
        let e2 = CustomEmoji(id: "e2", name: "gg_win", fileId: "f2")
        let welcome = PlaceWelcomePayload(
            serverURL: "https://hub.rooftop.gg",
            me: "m1",
            info: ServerInfo(name: "Hub"),
            channels: [],
            categories: [],
            roles: [],
            members: [],
            emojis: [e1],
            uploadToken: nil,
            invite: nil,
            staff: false,
            caps: nil
        )
        app.handlePlaceEvent(.welcome(welcome))
        XCTAssertEqual(app.activeServerEmojis, [e1])

        app.handlePlaceEvent(.emojis(serverURL: "https://hub.rooftop.gg", emojis: [e1, e2]))
        XCTAssertEqual(app.activeServerEmojis, [e1, e2])

        // Emojis from an inactive server must not overwrite activeServerEmojis
        app.handlePlaceEvent(.emojis(serverURL: "https://other.rooftop.gg", emojis: []))
        XCTAssertEqual(app.activeServerEmojis, [e1, e2])
    }
}
