import AVFoundation
import Foundation
import UIKit

/// Nostalgic 2005 MSN-style nudge/zumbido audio & haptic feedback for iOS.
/// DSP math mirrors `src/runtime/sounds.ts` and `native/crates/rooftop-audio/src/sounds/mod.rs`.
@MainActor
public final class WizzFeedback {
    public static let shared = WizzFeedback()
    private var activePlayer: AVAudioPlayer?
    private lazy var cachedWav: Data = Self.makeWavData(pcm: Self.synthesizeMsnWizzPcm(sampleRate: 48_000), sampleRate: 48_000)

    private init() {}

    internal static func synthesizeMsnWizzPcm(sampleRate: Int = 48_000) -> [Int16] {
        let sr = Double(sampleRate)
        let duration = 0.62
        let len = max(1, Int((sr * duration).rounded()))
        let dt = 1.0 / sr
        let tau = 2.0 * Double.pi
        var raw = [Double](repeating: 0, count: len)
        var ph1 = 0.0
        var ph2 = 0.0

        for i in 0..<len {
            let t = Double(i) * dt
            let burstEnv: Double
            if t < 0.24 {
                burstEnv = (1.0 - exp(-t * 260.0)) * exp(-max(0.0, t - 0.14) * 26.0)
            } else if t >= 0.29 && t < 0.59 {
                let u = t - 0.29
                burstEnv = (1.0 - exp(-u * 260.0)) * exp(-max(0.0, u - 0.17) * 20.0)
            } else {
                burstEnv = 0.0
            }
            let rattle = 0.52 + 0.48 * sin(tau * 28.0 * t)
            let baseHz = 188.0 - 44.0 * (t / duration) + 22.0 * sin(tau * 14.0 * t)
            ph1 += tau * baseHz * dt
            ph2 += tau * (baseHz * 2.02) * dt
            let body = 0.42 * sin(ph1) + 0.26 * sin(ph2) + 0.14 * sin(ph1 * 3.0)
            let tapPhase = (t * 28.0).truncatingRemainder(dividingBy: 1.0)
            let tap = tapPhase < 0.16 ? 0.18 * sin(tau * 860.0 * t) * exp(-tapPhase * 28.0) : 0.0
            raw[i] = (body + tap) * burstEnv * rattle
        }

        let fadeLen = max(1, Int((0.025 * sr).rounded()))
        var out = [Int16](repeating: 0, count: len)
        for i in 0..<len {
            var v = raw[i]
            let rem = len - 1 - i
            if rem < fadeLen {
                v *= Double(rem) / Double(fadeLen)
            }
            let clamped = max(-0.96, min(0.96, v))
            let scaled = max(-32768.0, min(32767.0, (clamped * 32767.0).rounded()))
            out[i] = Int16(scaled)
        }
        return out
    }

    nonisolated internal static func makeWavData(pcm: [Int16], sampleRate: Int = 48_000) -> Data {
        let dataBytes = UInt32(pcm.count * 2)
        let riffSize = UInt32(36) + dataBytes
        let sr = UInt32(sampleRate)
        let byteRate = sr * 2
        var data = Data(capacity: 44 + Int(dataBytes))
        data.append(contentsOf: [0x52, 0x49, 0x46, 0x46]) // RIFF
        data.append(contentsOf: withUnsafeBytes(of: riffSize.littleEndian, Array.init))
        data.append(contentsOf: [0x57, 0x41, 0x56, 0x45]) // WAVE
        data.append(contentsOf: [0x66, 0x6d, 0x74, 0x20]) // fmt
        data.append(contentsOf: withUnsafeBytes(of: UInt32(16).littleEndian, Array.init))
        data.append(contentsOf: withUnsafeBytes(of: UInt16(1).littleEndian, Array.init)) // PCM
        data.append(contentsOf: withUnsafeBytes(of: UInt16(1).littleEndian, Array.init)) // mono
        data.append(contentsOf: withUnsafeBytes(of: sr.littleEndian, Array.init))
        data.append(contentsOf: withUnsafeBytes(of: byteRate.littleEndian, Array.init))
        data.append(contentsOf: withUnsafeBytes(of: UInt16(2).littleEndian, Array.init)) // block align
        data.append(contentsOf: withUnsafeBytes(of: UInt16(16).littleEndian, Array.init)) // bits per sample
        data.append(contentsOf: [0x64, 0x61, 0x74, 0x61]) // data
        data.append(contentsOf: withUnsafeBytes(of: dataBytes.littleEndian, Array.init))
        for sample in pcm {
            data.append(contentsOf: withUnsafeBytes(of: sample.littleEndian, Array.init))
        }
        return data
    }

    public func play(inVoiceCall: Bool) {
        // Multi-pulse haptic matching the dual-burst MSN nudge rattle.
        let heavy = UIImpactFeedbackGenerator(style: .heavy)
        heavy.prepare()
        heavy.impactOccurred(intensity: 1.0)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.14) {
            heavy.impactOccurred(intensity: 0.85)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.30) {
            heavy.impactOccurred(intensity: 1.0)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.44) {
            heavy.impactOccurred(intensity: 0.75)
        }

        // Never reconfigure AVAudioSession during an active CallKit/LiveKit voice session.
        if !inVoiceCall {
            let session = AVAudioSession.sharedInstance()
            try? session.setCategory(.ambient, options: [.mixWithOthers])
            try? session.setActive(true)
        }
        if let player = try? AVAudioPlayer(data: cachedWav) {
            player.volume = 0.72
            player.prepareToPlay()
            player.play()
            activePlayer = player
        }
    }
}
