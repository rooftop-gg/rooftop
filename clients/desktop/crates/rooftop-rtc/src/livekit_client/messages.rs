//! What the app asks of the calls, what they answer, and what their own tasks tell each other.

use livekit::id::TrackSid;
use rooftop_audio::audio::ScreenAudioTarget;
use rooftop_core::{
    mls::{MlsClientOp, MlsServerMsg, VoiceE2eeState},
    protocol::PlayedSound,
    screen_quality::ScreenSend,
    store::CamQuality,
};
use std::{
    collections::HashSet,
    sync::{Arc, Condvar, Mutex, atomic::AtomicBool},
    time::Duration,
};

/// Synchronous completion latch so UI quit hooks can wait briefly for LiveKit/CoreAudio
/// teardown without calling `Handle::block_on` from the main thread.
#[derive(Debug, Clone, Default)]
pub struct ShutdownAck(Arc<(Mutex<bool>, Condvar)>);

impl ShutdownAck {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn signal(&self) {
        let (lock, cvar) = &*self.0;
        if let Ok(mut done) = lock.lock() {
            *done = true;
            cvar.notify_all();
        }
    }

    pub fn wait_timeout(&self, timeout: Duration) -> bool {
        let (lock, cvar) = &*self.0;
        let Ok(guard) = lock.lock() else {
            return false;
        };
        let Ok((done, _)) = cvar.wait_timeout_while(guard, timeout, |done| !*done) else {
            return false;
        };
        *done
    }
}

use super::stats::VoiceConnStats;
use crate::video::DecodedVideoFrame;

#[derive(Debug, Clone)]
pub enum MediaCommand {
    Join {
        channel: String,
        is_home: bool,
        livekit_url: String,
        token: String,
        bitrate: Option<u32>,
        /// Participant identity bound into the OpenMLS X-Wing leaf credential (enables SFrame E2EE when paired with `e2ee_origin`).
        e2ee_identity: Option<String>,
        /// Normalized server/home origin bound into the OpenMLS group scope.
        e2ee_origin: Option<String>,
        /// Voice MLS E2EE suite advertised & required by the server (`mls-xwing-sframe-v1`); when present, client MUST fail closed.
        e2ee_suite: Option<String>,
    },
    /// Inbound MLS Delivery Service event routed from the active Place or Home WebSocket.
    MlsInbound {
        channel: String,
        is_home: bool,
        op: MlsServerMsg,
    },
    /// The connection to the server is back while the call went on, and our seat said again.
    MlsSignalingReconnected {
        channel: String,
        is_home: bool,
    },
    /// The server gave a new pass for the call that goes on.
    MlsPassRenewed {
        channel: String,
        is_home: bool,
    },
    /// Re-emit the active engine's current `VoiceE2eeState` (e.g. after returning to a still-live call).
    SyncE2eeState,
    Leave,
    /// Full bounded media teardown before process exit: stops capture, awaits `room.close()`, then signals `ack`.
    Shutdown(ShutdownAck),
    StartScreenShare {
        target_id: Option<u32>,
        is_window: bool,
        use_portal: bool,
        send: ScreenSend,
        synthetic: bool,
        /// Whose sound goes with the picture; `None` shares the picture only.
        audio: Option<ScreenAudioTarget>,
        /// Wayland: reshare the portal's remembered source without its dialog.
        portal_restore_token: Option<String>,
    },
    /// The share window opens: the graphics card is asked for its encoders while the person chooses.
    PrepareScreenShare(ScreenSend),
    StopScreenShare,
    /// Hot-swap the active screen share's audio source without interrupting video capture.
    SetScreenAudio(Option<ScreenAudioTarget>),
    /// Synchronize SFU subscriptions so remote screen video & screen audio are ONLY subscribed when watched.
    SetWatchedStreams(HashSet<String>),
    /// Force an immediate unsubscribe -> re-subscribe + "watch" wake-up for a stalled watched stream.
    RetryWatchStream(String),
    /// Pause/resume remote video subscriptions (Screenshare + Camera) when main window is hidden to tray,
    /// while keeping screen audio and any popped-out peers (`keep_peers`) alive.
    SetHiddenVideo {
        hidden: bool,
        keep_peers: HashSet<String>,
    },
    /// Re-evaluate screen-audio subscriptions & local share-audio mute after listen/deafen changes.
    SyncListenPrefs,
    /// Read the call's upload estimate (and whether a hardware encoder is there): « Recommandé ».
    MeasureUpload,
    /// Mute or unmute the published LiveKit local microphone track so muted users transmit zero RTP packets.
    SetMicMuted(bool),
    /// Ask a remote screen share's layer: `"low"`, `"medium"` or `"high"` (see `screen_quality::viewer_ask`), `"auto"`.
    SetViewerQuality {
        peer_id: String,
        quality: String,
    },
    StartCamera {
        device: String,
        quality: CamQuality,
        mirror: bool,
        bg_blur: Arc<AtomicBool>,
    },
    StopCamera,
    StartCamPreview {
        device: String,
        quality: CamQuality,
        mirror: bool,
        bg_blur: Arc<AtomicBool>,
    },
    StopCamPreview,
    SendSound {
        sound: PlayedSound,
        /// True when audio is already being streamed live over WebRTC (send `"sound_ui"` topic only).
        ui_only: bool,
    },
    SendSignal {
        topic: String,
        payload: serde_json::Value,
    },
    /// Broadcast the list of streamer peer IDs that the local user is currently watching.
    BroadcastWatching(Vec<String>),
    StartMicTest,
    StopMicTest,
}

#[derive(Debug, Clone)]
pub struct LivePeer {
    pub id: String,
    pub name: String,
    pub speaking: bool,
    pub sharing_screen: bool,
    pub has_screen_audio: bool,
    pub cam_on: bool,
}

#[derive(Clone)]
pub enum MediaEvent {
    Connected { channel: String },
    Reconnecting,
    ConnectFailed { channel: String, error: String },
    Disconnected { channel: String, room_deleted: bool },
    PeersChanged(Vec<LivePeer>),
    VideoFrame(DecodedVideoFrame),
    ScreenStarted {
        from_portal: bool,
        /// Wayland: the portal's new token to reshare this source next time.
        portal_restore_token: Option<String>,
        /// The sound that actually went out with it (a whole screen takes the whole computer's).
        audio: Option<ScreenAudioTarget>,
        /// Wayland: « Repartager » gave the portal its token and the system asked again anyway.
        portal_restore_refused: bool,
        /// The layers it goes out in, as announced to viewers (« 360p30,720p60,1080p60 »).
        layers: String,
        /// True when the published screen share is backed by a hardware video encoder.
        using_hw: bool,
    },
    /// Hardware screen-share encoder stalled at 0 frames and was swapped to software in place.
    /// The share goes on with another encoder: `software`, or the graphics card asked for less.
    ScreenEncoderFallback { layers: String, software: bool },
    ScreenCancelled,
    /// The call's upload estimate in kb/s (0: not known yet), and whether a hardware H.264 encoder is there.
    UploadMeasured { kbps: u32, encoder: bool },
    /// Periodic live WebRTC voice/video connection telemetry (RTT, loss, jitter, codecs, upload).
    ConnStats(VoiceConnStats),
    VideoStopped { peer_id: String, is_local: bool },
    CamFrame(DecodedVideoFrame),
    CamStopped { peer_id: String, is_local: bool },
    CamPreviewFrame(DecodedVideoFrame),
    CamPreviewStopped,
    SoundReceived {
        from_id: String,
        from_name: String,
        sound: PlayedSound,
        /// False when the sender already streamed audio live over WebRTC (`sound_ui` topic).
        play_audio: bool,
    },
    SignalReceived { from_id: String, from: String, topic: String, payload: serde_json::Value },
    PeerWatching { peer_id: String, watching: Vec<String> },
    /// Server or SFU muted our local microphone track (e.g. mod mute / quiet room): sync local UI state.
    LocalMicMutedByServer,
    /// Outbound MLS Delivery Service op to send over the active Place or Home WebSocket.
    MlsOutbound {
        channel: String,
        is_home: bool,
        op: MlsClientOp,
    },
    /// Live post-quantum voice/video E2EE verification state, epoch, and Voice Privacy Code,
    /// tagged with `(channel, is_home)` so stale events after leave/switch can never overwrite UI state.
    E2eeStateChanged {
        channel: String,
        is_home: bool,
        state: VoiceE2eeState,
    },
    HealthAlert { tag: &'static str, detail: String },
    Error(String),
}

pub(super) enum InternalMediaEvt {
    RoomDisconnected { call_gen: u64, room_deleted: bool },
    E2eeReady { call_gen: u64 },
    E2eeWatchdogTick { call_gen: u64 },
    SoundboxTxActive { call_gen: u64, active: bool },
    /// The camera or the share is back in the room under a new id, after a long cut.
    TrackRepublished { call_gen: u64, previous: TrackSid, now: TrackSid },
    CamFailed { call_gen: u64, cam_gen: u64, msg: String },
    CamPublished {
        call_gen: u64,
        cam_gen: u64,
        pub_track: livekit::publication::LocalTrackPublication,
        used_hw: bool,
        codec_label: &'static str,
    },
    CamEncoderFallback { call_gen: u64, cam_gen: u64 },
    ScreenEncoderFallback {
        call_gen: u64,
        screen_gen: u64,
        from_codec: &'static str,
        from_layers: usize,
        refusal: Option<String>,
    },
    ScreenFailed { call_gen: u64, screen_gen: u64, msg: String },
    #[cfg(target_os = "linux")]
    PortalReady {
        call_gen: u64,
        req_gen: u64,
        send: ScreenSend,
        synthetic: bool,
        audio: Option<ScreenAudioTarget>,
        result: Result<crate::video::WaylandPortalSession, Option<String>>,
    },
}
