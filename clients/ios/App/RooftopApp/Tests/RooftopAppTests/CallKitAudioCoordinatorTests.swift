import AVFoundation
import CallKit
import XCTest
@testable import RooftopApp

final class CallKitAudioCoordinatorTests: XCTestCase {
    @MainActor
    func testPadAlwaysKeepsDefaultToSpeakerAndSpeakerOutputOverride() {
        let padOptsMutedSpeaker = CallKitManager.voipCategoryOptions(wantSpeaker: false, isPad: true)
        XCTAssertTrue(padOptsMutedSpeaker.contains(.defaultToSpeaker))
        XCTAssertTrue(padOptsMutedSpeaker.contains(.allowBluetoothHFP))
        XCTAssertTrue(padOptsMutedSpeaker.contains(.allowBluetoothA2DP))
        XCTAssertEqual(CallKitManager.voipOutputPortOverride(wantSpeaker: false, isPad: true), .speaker)

        let phoneEarpieceOpts = CallKitManager.voipCategoryOptions(wantSpeaker: false, isPad: false)
        XCTAssertFalse(phoneEarpieceOpts.contains(.defaultToSpeaker))
        XCTAssertEqual(CallKitManager.voipOutputPortOverride(wantSpeaker: false, isPad: false), .none)

        let phoneSpeakerOpts = CallKitManager.voipCategoryOptions(wantSpeaker: true, isPad: false)
        XCTAssertTrue(phoneSpeakerOpts.contains(.defaultToSpeaker))
        XCTAssertEqual(CallKitManager.voipOutputPortOverride(wantSpeaker: true, isPad: false), .speaker)
    }

    @MainActor
    func testPreferredVoipAudioFormatMatchesWebRTC48kHz() {
        XCTAssertEqual(CallKitManager.preferredVoipSampleRate, 48_000.0)
        XCTAssertEqual(CallKitManager.preferredVoipIOBufferDuration, 0.02, accuracy: 0.001)
    }

    @MainActor
    func testLiveActivitiesGuardSkipsPadOniOS16AndMacCompat() {
        XCTAssertFalse(VoiceLiveActivityManager.supportsLiveActivities(isPad: true, isMacApp: false, osMajorVersion: 16))
        XCTAssertTrue(VoiceLiveActivityManager.supportsLiveActivities(isPad: true, isMacApp: false, osMajorVersion: 17))
        XCTAssertTrue(VoiceLiveActivityManager.supportsLiveActivities(isPad: false, isMacApp: false, osMajorVersion: 16))
        XCTAssertFalse(VoiceLiveActivityManager.supportsLiveActivities(isPad: false, isMacApp: true, osMajorVersion: 18))
    }

    @MainActor
    func testMsnWizzFeedbackSynthesizesValidBoundedWav() {
        let pcm = WizzFeedback.synthesizeMsnWizzPcm(sampleRate: 48_000)
        XCTAssertGreaterThan(pcm.count, 28_000)
        XCTAssertLessThan(pcm.count, 32_000)
        var peak = 0
        for sample in pcm {
            peak = max(peak, abs(Int(sample)))
        }
        XCTAssertGreaterThan(peak, 4_000)
        XCTAssertLessThanOrEqual(peak, 32_767)

        let wav = WizzFeedback.makeWavData(pcm: pcm, sampleRate: 48_000)
        XCTAssertEqual(wav.count, 44 + pcm.count * 2)
        XCTAssertEqual(String(data: wav.subdata(in: 0..<4), encoding: .ascii), "RIFF")
        XCTAssertEqual(String(data: wav.subdata(in: 8..<12), encoding: .ascii), "WAVE")
    }

    func testBase64UrlRoundTripMatchesWebAuthnEncoding() {
        let sample = Data([0xfb, 0xff, 0xfe, 0x00, 0x10, 0x83, 0x10, 0x51, 0x87])
        let encoded = sample.base64URLEncodedString()
        XCTAssertFalse(encoded.contains("+"))
        XCTAssertFalse(encoded.contains("/"))
        XCTAssertFalse(encoded.contains("="))
        XCTAssertEqual(Data(base64URLEncoded: encoded), sample)
    }


    func testWatchdogDoesNotAbandonCallKitInBackgroundAndHandlesBackgroundAudioError() {
        XCTAssertFalse(CallKitManager.shouldAbandonCallKitWatchdog(isBackground: true))
        XCTAssertTrue(CallKitManager.shouldAbandonCallKitWatchdog(isBackground: false))

        let cannotStartPlaying = NSError(
            domain: NSOSStatusErrorDomain,
            code: AVAudioSession.ErrorCode.cannotStartPlaying.rawValue,
            userInfo: nil
        )
        let otherError = NSError(domain: NSOSStatusErrorDomain, code: -50, userInfo: nil)
        XCTAssertTrue(CallKitManager.isBackgroundAudioActivationBlocked(cannotStartPlaying, isBackground: true))
        XCTAssertFalse(CallKitManager.isBackgroundAudioActivationBlocked(cannotStartPlaying, isBackground: false))
        // '!pri', as iOS gives it: another call or app holds the sound.
        let insufficientPriority = NSError(domain: NSOSStatusErrorDomain, code: 561_017_449, userInfo: nil)
        XCTAssertTrue(CallKitManager.isBackgroundAudioActivationBlocked(insufficientPriority, isBackground: true))
        XCTAssertFalse(CallKitManager.isBackgroundAudioActivationBlocked(insufficientPriority, isBackground: false))
        XCTAssertFalse(CallKitManager.isBackgroundAudioActivationBlocked(otherError, isBackground: true))

        XCTAssertTrue(CallKitManager.shouldPauseAudioEngineOnCallKitDeactivate(isCallActive: true, callKitOwnsAudioSession: true))
        XCTAssertFalse(CallKitManager.shouldPauseAudioEngineOnCallKitDeactivate(isCallActive: true, callKitOwnsAudioSession: false))
        XCTAssertFalse(CallKitManager.shouldPauseAudioEngineOnCallKitDeactivate(isCallActive: false, callKitOwnsAudioSession: true))

        XCTAssertEqual(CallKitManager.interruptionEndRecovery(isHeld: true, callKitOwnsAudioSession: true), .unhold)
        XCTAssertEqual(CallKitManager.interruptionEndRecovery(isHeld: false, callKitOwnsAudioSession: true), .scheduleForegroundRecovery)
        XCTAssertEqual(CallKitManager.interruptionEndRecovery(isHeld: false, callKitOwnsAudioSession: false), .activateDirectly)

        let dupUUIDErr = NSError(
            domain: CXErrorDomainIncomingCall,
            code: CXErrorCodeIncomingCallError.callUUIDAlreadyExists.rawValue,
            userInfo: nil
        )
        let unknownCallKitErr = NSError(
            domain: CXErrorDomainIncomingCall,
            code: CXErrorCodeIncomingCallError.unknown.rawValue,
            userInfo: nil
        )
        XCTAssertTrue(CallKitManager.isDuplicateIncomingCallUUIDError(dupUUIDErr))
        XCTAssertFalse(CallKitManager.isDuplicateIncomingCallUUIDError(unknownCallKitErr))

        let dndErr = NSError(
            domain: CXErrorDomainIncomingCall,
            code: CXErrorCodeIncomingCallError.filteredByDoNotDisturb.rawValue,
            userInfo: nil
        )
        let blockListErr = NSError(
            domain: CXErrorDomainIncomingCall,
            code: CXErrorCodeIncomingCallError.filteredByBlockList.rawValue,
            userInfo: nil
        )
        let restrictedModeErr = NSError(
            domain: CXErrorDomainIncomingCall,
            code: CXErrorCodeIncomingCallError.filteredDuringRestrictedSharingMode.rawValue,
            userInfo: nil
        )
        let protectedErr = NSError(
            domain: CXErrorDomainIncomingCall,
            code: CXErrorCodeIncomingCallError.callIsProtected.rawValue,
            userInfo: nil
        )
        let sensitiveParticipantsErr = NSError(
            domain: CXErrorDomainIncomingCall,
            code: CXErrorCodeIncomingCallError.filteredBySensitiveParticipants.rawValue,
            userInfo: nil
        )
        XCTAssertTrue(CallKitManager.isExpectedIncomingCallFilterError(dndErr))
        XCTAssertTrue(CallKitManager.isExpectedIncomingCallFilterError(blockListErr))
        XCTAssertTrue(CallKitManager.isExpectedIncomingCallFilterError(restrictedModeErr))
        XCTAssertTrue(CallKitManager.isExpectedIncomingCallFilterError(protectedErr))
        XCTAssertTrue(CallKitManager.isExpectedIncomingCallFilterError(sensitiveParticipantsErr))
        XCTAssertFalse(CallKitManager.isExpectedIncomingCallFilterError(unknownCallKitErr))
        XCTAssertFalse(CallKitManager.isExpectedIncomingCallFilterError(dupUUIDErr))
        XCTAssertFalse(CallKitManager.isExpectedIncomingCallFilterError(otherError))

        XCTAssertEqual(
            CallKitManager.classifyIncomingCallReportError(dndErr, isDuplicateAttempt: false),
            .ignoreExpectedFilter
        )
        XCTAssertEqual(
            CallKitManager.classifyIncomingCallReportError(restrictedModeErr, isDuplicateAttempt: true),
            .ignoreExpectedFilter
        )
        XCTAssertEqual(
            CallKitManager.classifyIncomingCallReportError(protectedErr, isDuplicateAttempt: false),
            .ignoreExpectedFilter
        )
        XCTAssertEqual(
            CallKitManager.classifyIncomingCallReportError(sensitiveParticipantsErr, isDuplicateAttempt: false),
            .ignoreExpectedFilter
        )
        XCTAssertEqual(
            CallKitManager.classifyIncomingCallReportError(dupUUIDErr, isDuplicateAttempt: true),
            .ignoreDuplicateUUID
        )
        XCTAssertEqual(
            CallKitManager.classifyIncomingCallReportError(dupUUIDErr, isDuplicateAttempt: false),
            .reportFailure
        )
        XCTAssertEqual(
            CallKitManager.classifyIncomingCallReportError(unknownCallKitErr, isDuplicateAttempt: false),
            .reportFailure
        )
    }

    func testCameraToggleGuardRequiresConnectedRoomBeforePublish() {
        XCTAssertFalse(VoiceEngine.canApplyCameraToggleNow(nextEnabled: true, mayPublish: true, isConnected: false))
        XCTAssertFalse(VoiceEngine.canApplyCameraToggleNow(nextEnabled: true, mayPublish: false, isConnected: true))
        XCTAssertFalse(VoiceEngine.canApplyCameraToggleNow(nextEnabled: false, mayPublish: true, isConnected: false))
        XCTAssertTrue(VoiceEngine.canApplyCameraToggleNow(nextEnabled: true, mayPublish: true, isConnected: true))
        XCTAssertTrue(VoiceEngine.canApplyCameraToggleNow(nextEnabled: false, mayPublish: false, isConnected: true))
    }

    func testAReportBeginsWithItsErrorWhateverWasGoingOn() {
        let state = "push=true bg=false in_call=false other_call=false"
        let told = [0, 3].map {
            RooftopErrorScrubber.describeError(NSError(domain: "com.apple.CallKit.error.incomingcall", code: $0), context: "report_incoming", state: state)
        }
        XCTAssertNotEqual(told[0].prefix(80), told[1].prefix(80))
        XCTAssertTrue(told[0].hasPrefix("report_incoming | com.apple.CallKit.error.incomingcall(0)"))
        XCTAssertTrue(told[0].hasSuffix(state))
    }
}
