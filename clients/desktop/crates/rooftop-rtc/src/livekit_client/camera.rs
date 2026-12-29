//! The camera in the room, and its preview in the settings.

use livekit::{
    Room, prelude::LocalTrackPublication, webrtc::video_source::native::NativeVideoSource,
};
use rooftop_audio::audio::AudioShared;
use rooftop_core::store::CamQuality;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tokio::sync::mpsc;

use super::{
    MediaTask,
    messages::{InternalMediaEvt, MediaEvent},
    publish::{
        HwVideoCaps, hardware_ready_for_camera, probe_hardware_video_encoders,
        publish_camera_track_with_fallback,
    },
    watchdog::spawn_camera_hw_watchdog,
};
use crate::video::{cam_resolution, start_camera_capture};

impl MediaTask {
    pub(super) async fn start_camera(
        &mut self,
        device: String,
        quality: CamQuality,
        mirror: bool,
        bg_blur: Arc<AtomicBool>,
    ) {
        if let Some(h) = self.cam_preview.take() {
            h.stop_async().await;
            let _ = self.evt_tx.send(MediaEvent::CamPreviewStopped);
        }
        if let Some(call) = self.active.as_mut() {
            call.stop_camera().await;
            let video_source = NativeVideoSource::new(cam_resolution(quality), false);
            let local_id = call.room.local_participant().identity().0;
            let local_name = call.room.local_participant().name();
            let (prev_tx, mut prev_rx) = mpsc::unbounded_channel();
            let (err_tx, err_rx) = mpsc::unbounded_channel();
            let (first_tx, first_rx) = tokio::sync::oneshot::channel();
            let evt_prev = self.evt_tx.clone();
            let fwd = tokio::spawn(async move {
                while let Some(frame) = prev_rx.recv().await {
                    let _ = evt_prev.send(MediaEvent::CamFrame(frame));
                }
            });
            // Open the camera and verify it delivers a real decoded frame BEFORE
            // publishing a track to LiveKit: run asynchronously gated by `cam_gen`
            // so Leave, mute, and room disconnect events are never blocked.
            self.next_cam_gen = self.next_cam_gen.wrapping_add(1);
            call.cam_gen = self.next_cam_gen;
            let cam_call_gen = call.call_gen;
            let cam_gen = call.cam_gen;
            let cam_handle = start_camera_capture(
                Some(video_source.clone()),
                local_id.clone(),
                if local_name.is_empty() {
                    "Moi".to_string()
                } else {
                    local_name
                },
                device,
                quality,
                mirror,
                bg_blur,
                self.emit_gpui_video,
                prev_tx,
                Some(err_tx),
                Some(first_tx),
            );
            call.cam_source = Some(video_source.clone());
            call.cam_handle = Some(cam_handle);
            call.remote_tasks.push(fwd);

            let room = call.room.clone();
            let int_cam = self.int_tx.clone();
            let audio_cam = self.audio_shared.clone();
            let start_task = tokio::spawn(publish_once_it_shows(
                room,
                video_source,
                audio_cam,
                int_cam,
                cam_call_gen,
                cam_gen,
                first_rx,
                err_rx,
            ));
            call.remote_tasks.push(start_task);
        } else {
            let _ = self.evt_tx.send(MediaEvent::Error(
                "Rejoins d'abord un salon vocal pour allumer ta caméra".to_string(),
            ));
        }
    }

    pub(super) async fn stop_camera(&mut self) {
        if let Some(call) = self.active.as_mut() {
            self.next_cam_gen = self.next_cam_gen.wrapping_add(1);
            call.cam_gen = self.next_cam_gen;
            call.stop_camera().await;
            let local_id = call.room.local_participant().identity().0;
            let _ = self.evt_tx.send(MediaEvent::CamStopped {
                peer_id: local_id,
                is_local: true,
            });
        }
    }

    pub(super) async fn start_cam_preview(
        &mut self,
        device: String,
        quality: CamQuality,
        mirror: bool,
        bg_blur: Arc<AtomicBool>,
    ) {
        if let Some(h) = self.cam_preview.take() {
            h.stop_async().await;
        }
        let (prev_tx, mut prev_rx) = mpsc::unbounded_channel();
        let (err_tx, mut err_rx) = mpsc::unbounded_channel();
        let evt_prev = self.evt_tx.clone();
        tokio::spawn(async move {
            while let Some(frame) = prev_rx.recv().await {
                let _ = evt_prev.send(MediaEvent::CamPreviewFrame(frame));
            }
        });
        let evt_err = self.evt_tx.clone();
        tokio::spawn(async move {
            if let Some(msg) = err_rx.recv().await {
                let _ = evt_err.send(MediaEvent::Error(msg));
                let _ = evt_err.send(MediaEvent::CamPreviewStopped);
            }
        });
        self.cam_preview = Some(start_camera_capture(
            None,
            "preview".to_string(),
            "Aperçu".to_string(),
            device,
            quality,
            mirror,
            bg_blur,
            self.emit_gpui_video,
            prev_tx,
            Some(err_tx),
            None,
        ));
    }

    pub(super) async fn stop_cam_preview(&mut self) {
        if let Some(h) = self.cam_preview.take() {
            h.stop_async().await;
        }
        let _ = self.evt_tx.send(MediaEvent::CamPreviewStopped);
    }

    pub(super) async fn cam_failed(&mut self, call_gen: u64, cam_gen: u64, msg: String) {
        if let Some(call) = self
            .active
            .as_mut()
            .filter(|c| c.call_gen == call_gen && c.cam_gen == cam_gen)
        {
            let _ = self.evt_tx.send(MediaEvent::Error(msg));
            call.stop_camera().await;
            let local_id = call.room.local_participant().identity().0;
            let _ = self.evt_tx.send(MediaEvent::CamStopped {
                peer_id: local_id,
                is_local: true,
            });
        }
    }

    pub(super) async fn cam_published(
        &mut self,
        call_gen: u64,
        cam_gen: u64,
        pub_track: LocalTrackPublication,
        used_hw: bool,
        codec_label: &'static str,
    ) {
        if let Some(call) = self
            .active
            .as_mut()
            .filter(|c| c.call_gen == call_gen && c.cam_gen == cam_gen)
        {
            call.cam_sid = Some(pub_track.sid());
            if used_hw {
                call.cam_watchdog = Some(spawn_camera_hw_watchdog(
                    pub_track,
                    codec_label,
                    call_gen,
                    cam_gen,
                    self.int_tx.clone(),
                ));
            }
        } else {
            // Camera was stopped or restarted while opening/publishing: unpublish stale track.
            if let Some(call) = self.active.as_ref().filter(|c| c.call_gen == call_gen) {
                let _ = call
                    .room
                    .local_participant()
                    .unpublish_track(&pub_track.sid())
                    .await;
            }
        }
    }

    /// The graphics card's encoder gives nothing: the camera goes out again, encoded by the processor.
    pub(super) async fn cam_encoder_fallback(&mut self, call_gen: u64, cam_gen: u64) {
        if let Some(call) = self
            .active
            .as_mut()
            .filter(|c| c.call_gen == call_gen && c.cam_gen == cam_gen)
        {
            if let Some(video_source) = call.cam_source.clone() {
                if let Some(sid) = call.cam_sid.take() {
                    let _ = call.room.local_participant().unpublish_track(&sid).await;
                }
                let no_hw = HwVideoCaps {
                    has_hw_h264: false,
                    has_hw_av1: false,
                };
                match publish_camera_track_with_fallback(
                    &call.room,
                    &video_source,
                    false,
                    false,
                    no_hw,
                )
                .await
                {
                    Ok((pub_track, _, _)) => {
                        call.cam_sid = Some(pub_track.sid());
                    }
                    Err(err) => {
                        rooftop_core::diag::log(format!(
                            "livekit camera SW fallback failed: {err}"
                        ));
                        call.cam_source = None;
                        if let Some(prev) = call.cam_handle.take() {
                            prev.stop_async().await;
                        }
                        let _ = self
                            .evt_tx
                            .send(MediaEvent::Error(format!("Échec caméra : {err}")));
                        let local_id = call.room.local_participant().identity().0;
                        let _ = self.evt_tx.send(MediaEvent::CamStopped {
                            peer_id: local_id,
                            is_local: true,
                        });
                    }
                }
            }
        }
    }
}

/// Waits for the camera's first picture, then publishes it: a camera that does not answer never shows as on.
#[allow(clippy::too_many_arguments)]
async fn publish_once_it_shows(
    room: Arc<Room>,
    video_source: NativeVideoSource,
    audio_cam: Arc<AudioShared>,
    int_cam: mpsc::UnboundedSender<InternalMediaEvt>,
    cam_call_gen: u64,
    cam_gen: u64,
    first_rx: tokio::sync::oneshot::Receiver<()>,
    mut err_rx: mpsc::UnboundedReceiver<String>,
) {
    let allow_hw = audio_cam.hw_video_encode.load(Ordering::Relaxed);
    let av1_opt_in = audio_cam.av1_encode.load(Ordering::Relaxed);
    if allow_hw {
        // Asked while the camera wakes up: the answer is there with its first picture.
        let size = video_source.video_resolution();
        tokio::spawn(async move {
            if let Ok(caps) = tokio::task::spawn_blocking(probe_hardware_video_encoders).await {
                hardware_ready_for_camera(size, av1_opt_in, caps).await;
            }
        });
    }
    let ready_timeout = if cfg!(target_os = "macos") {
        std::time::Duration::from_secs(30)
    } else {
        std::time::Duration::from_secs(8)
    };
    let ready = tokio::time::timeout(ready_timeout, async {
        tokio::select! {
            res = first_rx => match res {
                Ok(()) => Ok(()),
                Err(_) => {
                    let msg = err_rx.try_recv().unwrap_or_else(|_| {
                        "Impossible de démarrer la caméra".to_string()
                    });
                    Err(msg)
                }
            },
            maybe_err = err_rx.recv() => {
                Err(maybe_err.unwrap_or_else(|| {
                    "Impossible de démarrer la caméra".to_string()
                }))
            }
        }
    })
    .await;

    let first_err = match ready {
        Ok(Ok(())) => None,
        Ok(Err(msg)) => Some(msg),
        Err(_) => {
            rooftop_core::diag::log(format!(
                "camera startup timed out waiting for first frame ({}s)",
                ready_timeout.as_secs()
            ));
            Some("La caméra ne répond pas (occupée par une autre appli ou bloquée)".to_string())
        }
    };

    if let Some(msg) = first_err {
        let _ = int_cam.send(InternalMediaEvt::CamFailed {
            call_gen: cam_call_gen,
            cam_gen,
            msg,
        });
        return;
    }

    let hw_caps = tokio::task::spawn_blocking(probe_hardware_video_encoders)
        .await
        .unwrap_or(HwVideoCaps {
            has_hw_h264: false,
            has_hw_av1: false,
        });
    match publish_camera_track_with_fallback(&room, &video_source, allow_hw, av1_opt_in, hw_caps)
        .await
    {
        Ok((pub_track, used_hw, codec_label)) => {
            let _ = int_cam.send(InternalMediaEvt::CamPublished {
                call_gen: cam_call_gen,
                cam_gen,
                pub_track,
                used_hw,
                codec_label,
            });
            // Keep forwarding any later camera disconnects on the same generation.
            if let Some(msg) = err_rx.recv().await {
                let _ = int_cam.send(InternalMediaEvt::CamFailed {
                    call_gen: cam_call_gen,
                    cam_gen,
                    msg,
                });
            }
        }
        Err(err) => {
            let _ = int_cam.send(InternalMediaEvt::CamFailed {
                call_gen: cam_call_gen,
                cam_gen,
                msg: format!("Échec caméra : {err}"),
            });
        }
    }
}
