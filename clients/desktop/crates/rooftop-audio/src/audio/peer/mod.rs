//! The voice of one friend: how it arrives, waits its turn and is brought to a comfortable level.

pub(super) mod buffer;
mod leveler;
pub(super) mod speaking;

use livekit::webrtc::audio_stream::native::NativeAudioStream;
use std::sync::Arc;

use crate::audio::{CHANNELS, SAMPLE_RATE, shared::AudioShared};
use buffer::PeerAudioBuf;
use leveler::PeerRxLeveler;
use speaking::Speaking;

#[derive(Default)]
pub(super) struct PeerVoice {
    pub(super) buf: PeerAudioBuf<1>,
    pub(super) leveler: PeerRxLeveler,
    pub(super) speaking: Speaking,
}

pub fn spawn_remote_audio_consumer(
    peer_id: String,
    track: livekit::webrtc::audio_track::RtcAudioTrack,
    shared: Arc<AudioShared>,
    is_screen_audio: bool,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        use futures_util::StreamExt;
        // Preserve true 48 kHz stereo for shared screen/game audio; voice tracks remain 48 kHz mono.
        let recv_channels = if is_screen_audio { 2 } else { CHANNELS as i32 };
        let mut stream = NativeAudioStream::new(track, SAMPLE_RATE as i32, recv_channels);
        let mut first_logged = false;
        while let Some(frame) = stream.next().await {
            if !first_logged {
                first_logged = true;
                eprintln!(
                    "[rooftop-native] remote audio first frame peer={} screen={} rate={} ch={} samples={}",
                    peer_id,
                    is_screen_audio,
                    frame.sample_rate,
                    frame.num_channels,
                    frame.data.len()
                );
            }
            shared.push_remote_pcm(
                &peer_id,
                frame.data.as_ref(),
                frame.sample_rate,
                frame.num_channels,
                is_screen_audio,
            );
        }
        eprintln!(
            "[rooftop-native] remote audio stream ended peer={} screen={}",
            peer_id, is_screen_audio
        );
        if is_screen_audio {
            shared.remove_peer_screen_audio(&peer_id);
        } else {
            shared.remove_peer_mic(&peer_id);
        }
    })
}
