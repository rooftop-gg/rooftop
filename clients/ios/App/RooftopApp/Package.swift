// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "RooftopApp",
    defaultLocalization: "en",
    platforms: [
        .iOS(.v16),
    ],
    products: [
        .library(
            name: "RooftopApp",
            targets: ["RooftopApp"]
        ),
        .library(
            name: "RooftopWidgetShared",
            targets: ["RooftopWidgetShared"]
        ),
    ],
    dependencies: [
        .package(url: "https://github.com/livekit/client-sdk-swift.git", exact: "2.21.0"),
    ],
    targets: [
        .binaryTarget(
            name: "RooftopCrypto",
            path: "Frameworks/RooftopCrypto.xcframework"
        ),
        .target(
            name: "RooftopWidgetShared",
            path: "Sources/RooftopWidgetShared",
            resources: [
                .process("Resources"),
            ]
        ),
        // The feedback module's dictation, copied as it comes.
        .target(
            name: "ZenhookFeedback",
            path: "Sources/ZenhookFeedback"
        ),
        .target(
            name: "RooftopApp",
            dependencies: [
                "RooftopCrypto",
                "ZenhookFeedback",
                "RooftopWidgetShared",
                .product(name: "LiveKit", package: "client-sdk-swift"),
            ],
            path: "Sources/RooftopApp",
            resources: [
                .process("Resources"),
            ]
        ),
        .testTarget(
            name: "RooftopAppTests",
            dependencies: ["RooftopApp", "ZenhookFeedback"],
            path: "Tests/RooftopAppTests",
            exclude: ["space-folders.cases.json", "home-feed.cases.json"]
        ),
    ]
)
