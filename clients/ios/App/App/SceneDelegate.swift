import RooftopApp
import SwiftUI
import UIKit

private final class RooftopWindow: UIWindow {
    override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        super.motionEnded(motion, with: event)
        if motion == .motionShake {
            NotificationCenter.default.post(name: RooftopEvents.deviceDidShake, object: nil)
        }
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }

        if let response = connectionOptions.notificationResponse {
            Task { @MainActor in
                PushManager.shared.handleLaunchNotificationResponse(response)
            }
        }

        let hosting = UIHostingController(rootView: RooftopRootView())
        hosting.view.backgroundColor = .clear

        let win = RooftopWindow(windowScene: windowScene)
        win.rootViewController = hosting
        win.makeKeyAndVisible()
        self.window = win

        for context in connectionOptions.urlContexts {
            dispatchIncomingURL(context.url)
        }
        for activity in connectionOptions.userActivities {
            if activity.activityType == NSUserActivityTypeBrowsingWeb, let url = activity.webpageURL {
                dispatchIncomingURL(url)
            }
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts {
            dispatchIncomingURL(context.url)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        if userActivity.activityType == NSUserActivityTypeBrowsingWeb, let url = userActivity.webpageURL {
            dispatchIncomingURL(url)
        }
    }

    private func dispatchIncomingURL(_ url: URL) {
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: RooftopEvents.openURL, object: url)
        }
    }
}
