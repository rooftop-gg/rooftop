import UIKit
import UIKit.UIGestureRecognizerSubclass
import WebKit

/// The page the video plays in: YouTube's and Twitch's own players, untouched, and nothing else. It is told what
/// `WatchSync` decides, and says back what the player does.
@MainActor
final class WatchPlayer: NSObject {
    let view: WKWebView
    private let heard: (WatchEvent) -> Void
    /// The system closed the page, to take its memory back: it is open again, and empty.
    private let lost: () -> Void
    /// This iOS would cut the call: the page is open, and nothing plays in it.
    private let cutsCall: () -> Void
    /// The frame of now: what one before it still says is not listened to.
    private var mounted = 0
    private var ready = false
    private var waiting: [String] = []
    private static let mouth = "watch"

    init(heard: @escaping (WatchEvent) -> Void, lost: @escaping () -> Void, touched: @escaping () -> Void, cutsCall: @escaping () -> Void) {
        self.heard = heard
        self.lost = lost
        self.cutsCall = cutsCall
        let settings = WKWebViewConfiguration()
        // Nothing of Rooftop is in there, and nothing of the players stays on the phone.
        settings.websiteDataStore = .nonPersistent()
        settings.allowsInlineMediaPlayback = true
        settings.allowsPictureInPictureMediaPlayback = false
        // The person already said « Watch ».
        settings.mediaTypesRequiringUserActionForPlayback = []
        view = WKWebView(frame: .zero, configuration: settings)
        super.init()
        settings.userContentController.add(Mouth(self), name: Self.mouth)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsLinkPreview = false
        view.addGestureRecognizer(Fingers(touched))
        open()
    }

    func close() {
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName: Self.mouth)
        view.pauseAllMediaPlayback(completionHandler: nil)
        view.stopLoading()
        view.removeFromSuperview()
    }

    func run(_ command: WatchCommand) {
        switch command {
        case .youTube(let url): mount(["do": "youTube", "url": url.absoluteString])
        case .frame(let url): mount(["do": "frame", "url": url.absoluteString])
        case .twitch(let video, let startSec, let playing, let muted):
            mount(["do": "twitch", (video.kind == .vod ? "video" : "channel"): video.id, "time": WatchEmbed.time(startSec), "autoplay": playing, "muted": muted])
        case .channel(let name): tell(["do": "channel", "name": name])
        case .play: tell(["do": "play"])
        case .pause: tell(["do": "pause"])
        case .seek(let sec): tell(["do": "seek", "sec": sec])
        case .sound(let muted): tell(["do": "sound", "muted": muted])
        case .clear: mount(["do": "clear"])
        }
    }

    /// Whatever the page does, even what it was still loading, nothing plays while the app is left.
    func sleep(_ on: Bool) { view.setAllMediaPlaybackSuspended(on, completionHandler: nil) }

    func chat(_ url: URL?) { tell(["do": "chat", "url": url?.absoluteString ?? ""]) }

    private func mount(_ what: [String: Any]) {
        mounted += 1
        tell(what.merging(["n": mounted]) { $1 })
    }

    private func tell(_ what: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: what), let json = String(data: data, encoding: .utf8) else { return }
        if ready { view.evaluateJavaScript("rooftop(\(json))", completionHandler: nil) } else { waiting.append(json) }
    }

    private func open() {
        ready = false
        waiting = []
        view.loadHTMLString(Self.page, baseURL: URL(string: "\(WatchEmbed.origin)/"))
    }

    fileprivate func said(_ message: WKScriptMessage) {
        // The players' own frames can reach this too: only our page is listened to.
        guard message.frameInfo.isMainFrame, let said = message.body as? [String: Any],
              (said["n"] as? NSNumber)?.intValue == mounted, let what = said["say"] as? String else { return }
        let number = (said["value"] as? NSNumber)?.doubleValue ?? 0
        switch what {
        case "ready": heard(.ready)
        case "time": heard(.time(number))
        case "state": heard(.state(Int(number)))
        case "muted": heard(.muted(number != 0))
        case "error": heard(.error(code: Int(number), detail: said["detail"] as? String ?? ""))
        case "noScript": heard(.noScript)
        default: break
        }
    }

    /// The page keeps whom it speaks to: through this, it does not keep the player.
    @MainActor
    private final class Mouth: NSObject, WKScriptMessageHandler {
        private weak var player: WatchPlayer?
        init(_ player: WatchPlayer) { self.player = player }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) { player?.said(message) }
    }

    /// Sees the fingers on the player, and takes nothing from it.
    private final class Fingers: UIGestureRecognizer {
        private let felt: () -> Void
        init(_ felt: @escaping () -> Void) {
            self.felt = felt
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesEnded = false
        }
        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { felt() }
        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
            felt()
            state = .failed
        }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
        override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    }

    /// `ambient`: the video's sound goes beside the call's, and never takes the microphone nor the speaker from it.
    private static let page = """
    <!doctype html><html><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
    <meta http-equiv="Content-Security-Policy" content="frame-src https://www.youtube-nocookie.com https://www.youtube.com https://player.twitch.tv https://clips.twitch.tv https://www.twitch.tv; object-src 'none'; base-uri 'none'">
    <style>html,body{margin:0;height:100%;background:#000;overflow:hidden}body{display:flex}#box{flex:1;min-width:0}#box>*{width:100%;height:100%}iframe{border:0;display:block}#side{flex:0 0 300px}#side iframe{width:100%;height:100%}[hidden]{display:none}</style>
    </head><body><div id="box"></div><div id="side" hidden></div><script>
    try { if (navigator.audioSession) navigator.audioSession.type = 'ambient' } catch {}
    const box = document.getElementById('box'), side = document.getElementById('side')
    let n = 0, frame = null, twitch = null, beat = 0
    const say = (m, what, value = 0, detail = '') => { if (m === n) webkit.messageHandlers.watch.postMessage({ n: m, say: what, value, detail }) }
    const embed = (url) => {
      const f = document.createElement('iframe')
      f.allow = 'autoplay; encrypted-media; gyroscope; accelerometer'
      f.referrerPolicy = 'strict-origin-when-cross-origin'
      f.src = url
      return f
    }
    const youTube = (func, args = []) => frame?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), new URL(frame.src).origin)
    const clear = () => {
      clearInterval(beat)
      try { twitch?.pause() } catch {}
      twitch = frame = null
      box.replaceChildren()
    }
    addEventListener('message', (e) => {
      if (!frame || e.source !== frame.contentWindow || e.origin !== new URL(frame.src).origin) return
      let d = e.data
      if (typeof d === 'string') { try { d = JSON.parse(d) } catch { return } }
      if (d?.event === 'onError') return say(n, 'error', Number(d.info) || 0)
      const i = d?.info
      if (!i || typeof i !== 'object') return
      if (typeof i.videoData?.errorCode === 'string' && i.videoData.errorCode) return say(n, 'error', 0, i.videoData.errorCode)
      if (typeof i.muted === 'boolean') say(n, 'muted', i.muted ? 1 : 0)
      if (Number.isFinite(i.currentTime)) say(n, 'time', i.currentTime)
      if (typeof i.playerState === 'number') say(n, 'state', i.playerState)
    })
    const script = () => window.Twitch?.Player ? Promise.resolve() : new Promise((ok, no) => {
      const s = document.createElement('script')
      s.src = 'https://player.twitch.tv/js/embed/v1.js'
      s.onload = ok
      s.onerror = no
      setTimeout(no, 6000)
      document.head.append(s)
    })
    const acts = {
      clear,
      youTube(o) {
        clear()
        const f = frame = embed(o.url)
        f.addEventListener('load', () => {
          f.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), new URL(f.src).origin)
          setTimeout(() => { if (frame === f) say(o.n, 'ready') }, 350)
        })
        box.append(f)
      },
      frame(o) { clear(); box.append(embed(o.url)) },
      async twitch(o) {
        clear()
        try {
          await script()
          if (o.n !== n) return
          const slot = document.createElement('div')
          box.replaceChildren(slot)
          const P = window.Twitch.Player
          const p = twitch = new P(slot, { width: '100%', height: '100%', parent: ['\(WatchEmbed.parent)'], autoplay: o.autoplay, muted: o.muted, ...(o.video ? { video: o.video, time: o.time } : { channel: o.channel }) })
          const time = () => { const at = Number(p.getCurrentTime?.()); if (Number.isFinite(at)) say(o.n, 'time', at) }
          p.addEventListener(P.READY, () => say(o.n, 'ready'))
          if (!o.video) return p.addEventListener(P.PLAY, () => say(o.n, 'state', 1))
          for (const [event, state] of [[P.PLAY, 1], [P.PAUSE, 2], [P.ENDED, 0]]) p.addEventListener(event, () => { time(); say(o.n, 'state', state) })
          beat = setInterval(time, 1000)
        } catch { say(o.n, 'noScript') }
      },
      channel(o) { clearInterval(beat); twitch?.setChannel(o.name) },
      play() { twitch ? twitch.play() : youTube('playVideo') },
      pause() { twitch ? twitch.pause() : youTube('pauseVideo') },
      seek(o) { twitch ? twitch.seek(o.sec) : youTube('seekTo', [o.sec, true]) },
      sound(o) { twitch ? twitch.setMuted(o.muted) : youTube(o.muted ? 'mute' : 'unMute') },
      chat(o) { side.hidden = !o.url; side.replaceChildren(...(o.url ? [embed(o.url)] : [])) },
    }
    function rooftop(o) {
      if (o.n) n = o.n
      try { acts[o.do]?.(o) } catch {}
    }
    </script></body></html>
    """
}

extension WatchPlayer: WKNavigationDelegate, WKUIDelegate {
    /// Our page never goes elsewhere. What the person opens from a player (its « Watch on YouTube », an advert) opens in
    /// the browser, as on the web.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        let url = navigationAction.request.url
        guard let target = navigationAction.targetFrame else {
            if let url, url.scheme == "https" { _ = await UIApplication.shared.open(url) }
            return .cancel
        }
        if target.isMainFrame { return !ready && url?.host == WatchEmbed.parent ? .allow : .cancel }
        return ["https", "about", "blob", "data"].contains(url?.scheme ?? "") ? .allow : .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // Since iOS 16.4. Without it, a video would take the sound from the call.
        view.evaluateJavaScript("navigator.audioSession?.type === 'ambient'") { [weak self] mixes, _ in
            // No answer: closed meanwhile.
            guard let self, let mixes = mixes as? Bool else { return }
            guard mixes else { return cutsCall() }
            ready = true
            let said = waiting
            waiting = []
            for json in said { view.evaluateJavaScript("rooftop(\(json))", completionHandler: nil) }
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        open()
        lost()
    }
}
