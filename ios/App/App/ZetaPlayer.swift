import AVFoundation
import Capacitor
import MediaPlayer
import os
import WebKit
import UIKit

final class ZetaViewController: CAPBridgeViewController {
    override func instanceDescriptor() -> InstanceDescriptor {
        let descriptor = super.instanceDescriptor()
        descriptor.appStartPath = "/"
        return descriptor
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ZetaPlayer())
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--zeta-smoke-test") {
            let diagnostics = """
            window.__zetaStartupErrors = [];
            addEventListener('error', event => {
                window.__zetaStartupErrors.push(event.message || event.target?.src || event.target?.href || 'resource load failed');
            }, true);
            addEventListener('unhandledrejection', event => {
                window.__zetaStartupErrors.push(String(event.reason?.stack || event.reason));
            });
            """
            webView?.configuration.userContentController.addUserScript(
                WKUserScript(source: diagnostics, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
            checkInterface()
        }
        #endif
    }
    #if DEBUG
    private func checkInterface(attempt: Int = 0, openingMusic: Bool = false) {
        let log = Logger(subsystem: "com.zeta.z3", category: "SimulatorSmoke")
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self, let webView = self.webView else { return }
            let probe = """
            JSON.stringify({
                url: location.href,
                origin: location.origin,
                documentURL: document.URL,
                secure: isSecureContext,
                errors: window.__zetaStartupErrors?.slice(0, 8),
                heading: document.querySelector('h1')?.textContent?.trim() ?? '',
                music: !!document.querySelector('a[href="/music"]'),
                player: !!document.querySelector('.capsule')
            })
            """
            webView.evaluateJavaScript(probe) { result, _ in
                let snapshot = result as? String ?? ""
                if openingMusic && snapshot.contains("/music") && snapshot.contains("\"player\":true") {
                    log.notice("ZETA_SMOKE_PASS \(snapshot, privacy: .public)")
                } else if !openingMusic && snapshot.contains("Welcome to Zeta") {
                    log.notice("ZETA_HOME_PASS \(snapshot, privacy: .public)")
                    webView.evaluateJavaScript("document.querySelector('a[href=\"/music\"]')?.click()")
                    self.checkInterface(attempt: 0, openingMusic: true)
                } else if attempt < 18 {
                    self.checkInterface(attempt: attempt + 1, openingMusic: openingMusic)
                } else {
                    log.error("ZETA_SMOKE_FAIL \(snapshot, privacy: .public)")
                }
            }
        }
    }
    #endif

}

@objc(ZetaPlayer)
final class ZetaPlayer: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ZetaPlayer"
    let jsName = "ZetaPlayer"
    let pluginMethods: [CAPPluginMethod] = [
        "setSource", "setPaused", "seek", "setVolume", "clear",
        "takeWidgetCommand", "setKeepAwake", "holdForSourceTransition"
    ].compactMap { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let player = AVPlayer()
    private var observation: NSKeyValueObservation?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var interruptionObserver: NSObjectProtocol?
    private var remoteTargets: [(MPRemoteCommand, Any)] = []
    private var trackID = ""
    private var revision = ""
    private var paused = true
    private var ended = false
    private var metadata: [String: Any] = [:]

    override func load() {
        timeObserver = player.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: 0.5, preferredTimescale: 600), queue: .main
        ) { [weak self] _ in self?.publish() }

        let commands = MPRemoteCommandCenter.shared()
        register(commands.playCommand) { $0.setPlaying(true) }
        register(commands.pauseCommand) { $0.setPlaying(false) }
        register(commands.togglePlayPauseCommand) { $0.setPlaying($0.paused) }
        register(commands.nextTrackCommand) { $0.notifyListeners("widgetCommand", data: ["command": "next"]) }
        register(commands.previousTrackCommand) { $0.notifyListeners("widgetCommand", data: ["command": "previous"]) }
        let seek = commands.changePlaybackPositionCommand
        remoteTargets.append((seek, seek.addTarget { [weak self] event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent, self != nil else { return .commandFailed }
            let position = event.positionTime
            DispatchQueue.main.async { self?.seekTo(position) }
            return .success
        }))
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(), queue: .main
        ) { [weak self] notification in
            if notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
                self?.setPlaying(false)
            }
        }
    }

    private func register(_ command: MPRemoteCommand, action: @escaping (ZetaPlayer) -> Void) {
        remoteTargets.append((command, command.addTarget { [weak self] _ in
            guard self != nil else { return .commandFailed }
            DispatchQueue.main.async { if let self { action(self) } }
            return .success
        }))
    }

    deinit {
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        if let interruptionObserver { NotificationCenter.default.removeObserver(interruptionObserver) }
        for (command, target) in remoteTargets { command.removeTarget(target) }
    }

    @objc func setSource(_ call: CAPPluginCall) {
        guard let text = call.getString("uri"), let url = URL(string: text),
              url.isFileURL || url.scheme == "https" else { call.reject("Invalid audio URL"); return }
        DispatchQueue.main.async {
            self.trackID = call.getString("id") ?? ""
            self.revision = call.getString("revision") ?? ""
            self.paused = call.getBool("paused") ?? true
            self.ended = false
            self.metadata = [MPMediaItemPropertyTitle: call.getString("title") ?? "",
                             MPMediaItemPropertyArtist: call.getString("artist") ?? ""]
            let item = AVPlayerItem(url: url)
            self.player.replaceCurrentItem(with: item)
            self.observation = item.observe(\.status, options: [.new, .initial]) { [weak self] item, _ in
                DispatchQueue.main.async {
                    guard let self, self.player.currentItem === item else { return }
                    if item.status == .failed {
                        self.notifyListeners("playbackError", data: [
                            "id": self.trackID, "message": item.error?.localizedDescription ?? "Could not play this audio file."
                        ])
                    }
                    self.publish()
                }
            }
            if let observer = self.endObserver { NotificationCenter.default.removeObserver(observer) }
            self.endObserver = NotificationCenter.default.addObserver(
                forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
            ) { [weak self] _ in
                self?.ended = true
                self?.publish()
            }
            if let position = call.getDouble("position"), position > 0 { self.seekTo(position) }
            self.setPlaying(!self.paused)
            call.resolve()
        }
    }

    @objc func setPaused(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.revision = call.getString("revision") ?? self.revision
            self.setPlaying(!(call.getBool("paused") ?? true))
            call.resolve()
        }
    }

    private func setPlaying(_ playing: Bool) {
        guard player.currentItem != nil else { return }
        if playing {
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playback)
                try session.setActive(true)
                if ended { seekTo(0) }
                player.play()
                paused = false
            } catch {
                paused = true
                notifyListeners("playbackError", data: ["id": trackID, "message": error.localizedDescription])
            }
        } else {
            paused = true
            player.pause()
        }
        publish()
    }

    @objc func seek(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.seekTo(call.getDouble("position") ?? 0)
            call.resolve()
        }
    }

    private func seekTo(_ position: Double) {
        guard position.isFinite else { return }
        ended = false
        player.seek(to: CMTime(seconds: max(position, 0), preferredTimescale: 600))
    }

    @objc func setVolume(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.player.volume = Float(min(max(call.getDouble("volume") ?? 1, 0), 1))
            call.resolve()
        }
    }

    @objc func setKeepAwake(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = call.getBool("enabled") ?? false
            call.resolve()
        }
    }

    @objc func holdForSourceTransition(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.player.pause(); call.resolve() }
    }

    @objc func takeWidgetCommand(_ call: CAPPluginCall) { call.resolve() }

    @objc func clear(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.observation = nil
            self.player.replaceCurrentItem(with: nil)
            self.trackID = ""
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            call.resolve()
        }
    }

    private func publish() {
        guard let item = player.currentItem, !trackID.isEmpty else { return }
        let time = player.currentTime().seconds
        let position = time.isFinite ? time : 0
        let duration = item.duration.seconds.isFinite ? item.duration.seconds : 0
        metadata[MPNowPlayingInfoPropertyElapsedPlaybackTime] = position
        metadata[MPNowPlayingInfoPropertyPlaybackRate] = player.rate
        metadata[MPMediaItemPropertyPlaybackDuration] = duration
        MPNowPlayingInfoCenter.default().nowPlayingInfo = metadata
        notifyListeners("state", data: [
            "id": trackID, "revision": revision, "position": position, "duration": duration,
            "ready": item.status == .readyToPlay, "paused": paused, "ended": ended
        ])
    }
}
