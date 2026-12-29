package gg.rooftop.Rooftop;

import static org.junit.Assert.*;

import org.junit.Test;

public class CallModeCoreTest {

    @Test
    public void startsUpdatesAndEndsCallSession() {
        CallModeCore core = new CallModeCore();
        assertFalse(core.isInCall());

        CallModeCore.UpdateResult join = core.applyJsState(true, "Squad", "Lobby", false, false);
        assertTrue(join.startedCall);
        assertFalse(join.endedCall);
        assertTrue(join.metadataChanged);
        assertEquals(1, join.sessionId);
        assertEquals("Lobby · Squad", join.displayName);
        assertEquals("Lobby", join.notificationTitle);
        assertEquals("Squad", join.notificationSubtitle);
        assertTrue(core.isInCall());
        assertTrue(core.isSessionActive(1));

        // Switching rooms keeps the same Telecom session active and updates metadata in place.
        CallModeCore.UpdateResult move = core.applyJsState(true, "Squad", "Gaming", false, true);
        assertFalse(move.startedCall);
        assertFalse(move.endedCall);
        assertTrue(move.metadataChanged);
        assertEquals(1, move.sessionId);
        assertEquals("Gaming · Squad", move.displayName);
        assertTrue(move.video);

        // Ending call tears down cleanly.
        CallModeCore.UpdateResult leave = core.applyJsState(false, "", "", false, false);
        assertFalse(leave.startedCall);
        assertTrue(leave.endedCall);
        assertFalse(core.isInCall());
        assertFalse(core.isSessionActive(1));

        // Rejoining allocates a fresh session ID.
        CallModeCore.UpdateResult rejoin = core.applyJsState(true, "Rooftop", "Castella", true, false);
        assertTrue(rejoin.startedCall);
        assertEquals(2, rejoin.sessionId);
        assertEquals("Castella", rejoin.displayName);
        assertEquals("Castella", rejoin.notificationTitle);
        assertEquals("Rooftop", rejoin.notificationSubtitle);
    }

    @Test
    public void syncsBidirectionalMuteWithoutEchoOrSwallowingNextToggle() {
        CallModeCore core = new CallModeCore();
        CallModeCore.UpdateResult join = core.applyJsState(true, "Squad", "Lobby", false, false);

        // JS toggles mute on -> matching Telecom echo of true is suppressed.
        CallModeCore.UpdateResult jsMute = core.applyJsState(true, "Squad", "Lobby", true, false);
        assertTrue(jsMute.muteChanged);
        assertFalse(core.onOsMuteChanged(join.sessionId, true));
        assertTrue(core.isMuted());

        // OS / Bluetooth unmutes -> forwarded to JS once; duplicate false is ignored.
        assertTrue(core.onOsMuteChanged(join.sessionId, false));
        assertFalse(core.isMuted());
        assertFalse(core.onOsMuteChanged(join.sessionId, false));

        // Cut by hand, only a headset's button opens it: the system cuts it too, then opens it.
        assertTrue(core.applyJsState(true, "Squad", "Lobby", true, false).muteChanged);
        assertFalse(core.onOsMuteChanged(join.sessionId, false));
        assertTrue(core.isMuted());
        assertFalse(core.onOsMuteChanged(join.sessionId, true));
        assertTrue(core.onOsMuteChanged(join.sessionId, false));
        assertFalse(core.isMuted());

        // OS mutes again, then JS unmutes -> muteChanged=true so CallPlugin unmutes system mic.
        assertTrue(core.onOsMuteChanged(join.sessionId, true));
        CallModeCore.UpdateResult jsUnmute = core.applyJsState(true, "Squad", "Lobby", false, false);
        assertTrue(jsUnmute.muteChanged);
        assertFalse(jsUnmute.muted);
        assertFalse(core.onOsMuteChanged(join.sessionId, false));
    }

    @Test
    public void aMuteThatAPhoneCallLiftsLateOpensNothing() {
        CallModeCore core = new CallModeCore();
        int id = core.applyJsState(true, "Squad", "Lobby", false, false).sessionId;
        assertTrue(core.onOsMuteChanged(id, true));
        assertTrue(core.onOsHoldChanged(id, true));
        assertTrue(core.onOsHoldChanged(id, false));
        assertFalse(core.onOsMuteChanged(id, false));
        assertTrue(core.isMuted());
        // Opened then cut again by hand: the system's own mute, lifted meanwhile, no longer counts.
        core.applyJsState(true, "Squad", "Lobby", false, false);
        assertTrue(core.onOsMuteChanged(id, true));
        core.applyJsState(true, "Squad", "Lobby", false, false);
        core.applyJsState(true, "Squad", "Lobby", true, false);
        assertFalse(core.onOsMuteChanged(id, false));
        assertTrue(core.isMuted());
    }

    @Test
    public void tellsAnotherCallFromASoundThatPasses() {
        CallModeCore core = new CallModeCore();
        int id = core.applyJsState(true, "Squad", "Lobby", false, false).sessionId;
        // An assistant speaks for a moment.
        assertTrue(core.onOsHoldChanged(id, true, 0L));
        assertFalse(core.otherCallOver(id, false, false, true, 500L));
        assertFalse(core.isHeldByACall());
        // Without the system's own call, the mode of the phone says it.
        assertFalse(core.otherCallOver(id, true, false, false, 1_000L));
        assertTrue(core.isHeldByACall());
        assertTrue(core.onOsHoldChanged(id, false, 5_000L));
        assertFalse(core.isHeldByACall());
        // The system holds us for another call only.
        assertTrue(core.onOsHoldChanged(id, true, 6_000L));
        core.onSystemHold();
        assertTrue(core.isHeldByACall());
        assertTrue(core.onOsHoldChanged(id, false, 7_000L));
        core.onSystemHold();
        assertFalse(core.isHeldByACall());
    }

    @Test
    public void staleSessionDisconnectNeverKillsNewerCall() {
        CallModeCore core = new CallModeCore();
        CallModeCore.UpdateResult first = core.applyJsState(true, "Squad", "Lobby", false, false);
        core.applyJsState(false, "", "", false, false);
        CallModeCore.UpdateResult second = core.applyJsState(true, "Squad", "Raid", false, false);

        // Slow tear-down from session 1 must not terminate active session 2.
        assertFalse(core.onOsDisconnected(first.sessionId));
        assertFalse(core.onOsHoldChanged(first.sessionId, true));
        assertFalse(core.onOsMuteChanged(first.sessionId, true));
        assertTrue(core.isInCall());
        assertTrue(core.isSessionActive(second.sessionId));

        // Real OS disconnect for session 2 ends it once.
        assertTrue(core.onOsDisconnected(second.sessionId));
        assertFalse(core.isInCall());
        assertFalse(core.onOsDisconnected(second.sessionId));
    }

    @Test
    public void holdTransitionsDeduplicateAndResetOnLeave() {
        CallModeCore core = new CallModeCore();
        CallModeCore.UpdateResult join = core.applyJsState(true, "Squad", "Lobby", false, false);

        assertTrue(core.onOsHoldChanged(join.sessionId, true));
        assertTrue(core.isHeld());
        assertFalse(core.onOsHoldChanged(join.sessionId, true));

        assertTrue(core.onOsHoldChanged(join.sessionId, false));
        assertFalse(core.isHeld());

        assertTrue(core.onOsHoldChanged(join.sessionId, true));
        assertTrue(core.onNotificationLeave());
        assertFalse(core.isInCall());
        assertFalse(core.isHeld());
    }

    @Test
    public void autoResumeHandlesManualHoldSeamlessVoipHandoverAndCellularCalls() {
        CallModeCore core = new CallModeCore();
        CallModeCore.UpdateResult join = core.applyJsState(true, "Squad", "Lobby", false, false);
        long t0 = 10_000L;
        assertTrue(core.onOsHoldChanged(join.sessionId, true, t0));

        // 1. Manual hold: stale MODE_IN_COMMUNICATION while Telecom settles (t+20ms), then MODE_NORMAL (t+80ms)
        // must NOT self-cancel, and stays held even minutes later.
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, false, true, false, t0 + 20L));
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, false, false, true, t0 + 80L));
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, false, false, true, t0 + 60_000L));
        assertTrue(core.isHeld());

        // 2. Competing VoIP app enters MODE_IN_COMMUNICATION after MODE_NORMAL was seen, then finishes -> resumes.
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, false, true, false, t0 + 65_000L));
        assertTrue(core.onAudioModeObservedWhileHeld(join.sessionId, false, false, true, t0 + 70_000L));

        // 3. Seamless VoIP handover (COMM -> COMM with NO intermediate MODE_NORMAL): competing call ends at t+5000ms -> resumes!
        assertTrue(core.onOsHoldChanged(join.sessionId, false, t0 + 70_000L));
        long t1 = 100_000L;
        assertTrue(core.onOsHoldChanged(join.sessionId, true, t1));
        assertTrue(core.onAudioModeObservedWhileHeld(join.sessionId, false, false, true, t1 + 5_000L));

        // 4. Cellular call (MODE_IN_CALL / MODE_RINGTONE) resumes whether Android returns to MODE_NORMAL
        // or falls back to Telecom's MODE_IN_COMMUNICATION.
        assertTrue(core.onOsHoldChanged(join.sessionId, false, t1 + 5_000L));
        long t2 = 200_000L;
        assertTrue(core.onOsHoldChanged(join.sessionId, true, t2));
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, true, false, false, t2 + 10L));
        assertTrue(core.onAudioModeObservedWhileHeld(join.sessionId, false, false, true, t2 + 500L));

        assertTrue(core.onOsHoldChanged(join.sessionId, false, t2 + 500L));
        long t3 = 300_000L;
        assertTrue(core.onOsHoldChanged(join.sessionId, true, t3));
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, true, false, false, t3 + 10L));
        assertTrue(core.onAudioModeObservedWhileHeld(join.sessionId, false, true, false, t3 + 500L));

        // 5. Competing VoIP call interrupted by a declined GSM ringtone (VoIP -> ringtone -> VoIP -> NORMAL)
        // must STAY HELD when returning to the competing VoIP call and resume only at MODE_NORMAL.
        assertTrue(core.onOsHoldChanged(join.sessionId, false, t3 + 500L));
        long t4 = 400_000L;
        assertTrue(core.onOsHoldChanged(join.sessionId, true, t4));
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, false, false, true, t4 + 50L));
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, false, true, false, t4 + 2_000L));
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, true, false, false, t4 + 5_000L));
        assertFalse(core.onAudioModeObservedWhileHeld(join.sessionId, false, true, false, t4 + 6_000L));
        assertTrue(core.onAudioModeObservedWhileHeld(join.sessionId, false, false, true, t4 + 12_000L));
    }

    @Test
    public void thePhoneCallHasToStayOverBeforeOursComesBack() {
        CallModeCore core = new CallModeCore();
        int id = core.applyJsState(true, "Squad", "Lobby", false, false).sessionId;
        assertTrue(core.onOsHoldChanged(id, true, 0L));
        assertFalse(core.otherCallOver(id, true, false, false, 0L));
        // Answered: neither ringing nor talking for a moment, then the call goes on.
        assertFalse(core.otherCallOver(id, false, false, true, 500L));
        assertFalse(core.otherCallOver(id, true, false, false, 1_000L));
        assertFalse(core.otherCallOver(id, true, false, false, 90_000L));
        assertFalse(core.otherCallOver(id, false, false, true, 90_500L));
        assertTrue(core.otherCallOver(id, false, false, true, 91_500L));
    }

    @Test
    public void backInTheAppTheCallGoesOnUnlessAnotherOneStillHoldsIt() {
        CallModeCore core = new CallModeCore();
        int id = core.applyJsState(true, "Squad", "Lobby", false, false).sessionId;
        assertTrue(core.onOsHoldChanged(id, true, 0L));
        assertFalse(core.otherCallOver(id, false, false, true, 500L));
        assertFalse(core.otherCallOver(id, false, false, true, 60_000L));
        core.onPersonBack();
        assertFalse(core.otherCallOver(id, false, true, false, 61_000L));
        assertFalse(core.otherCallOver(id, false, false, true, 62_000L));
        assertTrue(core.otherCallOver(id, false, false, true, 63_000L));
    }

    @Test
    public void displayNameAvoidsDuplicationAndBlankValues() {
        assertEquals("Rooftop", CallModeCore.formatDisplayName("", ""));
        assertEquals("Rooftop", CallModeCore.formatDisplayName("Rooftop", "Rooftop"));
        assertEquals("Castella", CallModeCore.formatDisplayName("Castella", "Rooftop"));
        assertEquals("Lobby", CallModeCore.formatDisplayName("Lobby", "Lobby"));
        assertEquals("Lobby · Squad", CallModeCore.formatDisplayName("Lobby", "Squad"));
        assertNull(CallModeCore.formatNotificationSubtitle("Lobby", "Lobby"));
        assertNull(CallModeCore.formatNotificationSubtitle("", "Squad"));
        assertEquals("Squad", CallModeCore.formatNotificationSubtitle("Lobby", "Squad"));
    }
}
