//! The speaker stream.
use super::*;

/// Seconds of total output silence outside a call before pausing the PipeWire speaker stream
/// so PipeWire and the hardware audio codec enter zero-wakeup power saving.
const IDLE_OUTPUT_SUSPEND: Duration = Duration::from_secs(4);
/// Watchdog cadence while the speaker stream is actively running (disarmed completely while idle).
const ACTIVE_WATCH_INTERVAL: Duration = Duration::from_millis(100);
/// Silence pre-roll played when waking from idle park so sleeping HDA/USB/BT codecs un-mute
/// cleanly before sample 0 of a short UI chime (zero pre-roll during live calls or normal opens).
const IDLE_WAKE_PREROLL_FRAMES: usize = (SAMPLE_RATE as usize * 60) / 1000;

/// Consumes up to `n_frames` of idle-wake silence pre-roll, returning how many frames of real
/// mixed audio should be pulled right after the leading silence.
#[inline]
pub(crate) fn consume_preroll(preroll_left: &mut usize, n_frames: usize) -> (usize, usize) {
    let silence = (*preroll_left).min(n_frames);
    *preroll_left -= silence;
    (silence, n_frames - silence)
}

/// Run Rooftop's main Linux voice/Soundbox/UI output loop over native PipeWire.
///
/// Returns `false` if PipeWire is unavailable on this machine (caller falls back to `cpal`),
/// or `true` once `stop` is raised and the native PipeWire output loop exits cleanly.
pub fn run_pipewire_output_loop(shared: Arc<AudioShared>, stop: Arc<AtomicBool>) -> bool {
    let Some(initial_devices) = list_devices() else {
        return false;
    };
    // Mixed-mode hosts (PipeWire screencast + PulseAudio sound) expose zero Audio/Sink nodes:
    // fall back immediately to cpal/PulseAudio so voices, Soundbox, and UI cues keep playing.
    if initial_devices.outputs.is_empty() {
        return false;
    }
    let supports_requested = initial_devices.supports_requested;

    let mut fallback_to_default = false;
    let mut saved_retry_backoff_secs: u64 = 10;
    let mut saved_retry_after: Option<Instant> = None;
    let mut last_gen: Option<u32> = None;
    let mut bt_target_retries: u8 = 0;
    let mut woke_from_idle = false;

    while !stop.load(Ordering::Relaxed) {
        let cur_gen = shared.output_device_gen.load(Ordering::Acquire);
        if last_gen != Some(cur_gen) {
            last_gen = Some(cur_gen);
            fallback_to_default = false;
            saved_retry_backoff_secs = 10;
            saved_retry_after = None;
            bt_target_retries = 0;
            shared
                .max_callback_frames
                .store(FRAME_SAMPLES, Ordering::Relaxed);
        }

        let wanted = shared.selected_output.lock().clone();
        let using_saved = !wanted.is_empty() && !fallback_to_default;
        let current_list = list_devices();
        let (target_node, active_label, opened_saved, resolved_bt) = if using_saved {
            match current_list
                .as_ref()
                .map(|list| resolve_target(&list.outputs, &wanted, false))
            {
                Some(ResolvedTarget::Node {
                    node_name,
                    label,
                    is_bluetooth,
                    ..
                }) if !node_name.is_empty() => (Some(node_name), Some(label), true, is_bluetooth),
                _ => {
                    fallback_to_default = true;
                    saved_retry_after = None;
                    (None, None, false, false)
                }
            }
        } else {
            (None, None, false, false)
        };
        let target_is_bluetooth = is_bluetooth_output_node(
            target_node.as_deref(),
            resolved_bt,
            current_list.as_ref().map(|l| l.outputs.as_slice()).unwrap_or(&[]),
        );
        let output_latency = pipewire_output_latency(target_is_bluetooth);
        let fallback_now = !wanted.is_empty() && !opened_saved;
        let saved_returned = Arc::new(AtomicBool::new(false));
        let stream_was_active = Arc::new(AtomicBool::new(false));
        let parked_idle = Arc::new(AtomicBool::new(false));
        let stream_error_text: Arc<parking_lot::Mutex<Option<String>>> =
            Arc::new(parking_lot::Mutex::new(None));

        let res: anyhow::Result<()> = (|| {
            let main_loop =
                MainLoopRc::new(None).map_err(|e| anyhow::anyhow!("PipeWire loop: {e}"))?;
            let context = ContextRc::new(&main_loop, None)
                .map_err(|e| anyhow::anyhow!("PipeWire context: {e}"))?;
            let core = context
                .connect_rc(None)
                .map_err(|e| anyhow::anyhow!("PipeWire connect: {e}"))?;

            let mut props = properties! {
                *MEDIA_TYPE => "Audio",
                *MEDIA_CATEGORY => "Playback",
                *MEDIA_ROLE => "Communication",
                *APP_NAME => "Rooftop",
                *NODE_NAME => "rooftop-speaker",
                *NODE_DESCRIPTION => "Rooftop Voice",
                *NODE_LATENCY => output_latency,
            };
            if let Some(ref target) = target_node {
                set_explicit_output_target(&mut props, target.as_str());
            }

            let stream = StreamBox::new(&core, "Rooftop Voice", props)
                .map_err(|e| anyhow::anyhow!("PipeWire output stream: {e}"))?;

            struct PlaybackState {
                scratch: OutputScratch,
                blk_l: Vec<f32>,
                blk_r: Vec<f32>,
                channels: usize,
                rate_hz: u32,
                ever_streaming: bool,
                logged_first_cb: bool,
                preroll_frames_left: usize,
            }

            let state = PlaybackState {
                scratch: OutputScratch::default(),
                blk_l: Vec::with_capacity(4096),
                blk_r: Vec::with_capacity(4096),
                channels: 2,
                rate_hz: SAMPLE_RATE,
                ever_streaming: false,
                logged_first_cb: false,
                preroll_frames_left: if woke_from_idle && !shared.is_live_call_active() {
                    IDLE_WAKE_PREROLL_FRAMES
                } else {
                    0
                },
            };
            woke_from_idle = false;

            let stream_started = Instant::now();
            let last_cb_ms = Arc::new(AtomicU64::new(0));
            let stream_errored = Arc::new(AtomicBool::new(false));
            let shared_cb = shared.clone();
            let shared_param = shared.clone();
            let cb_ms_proc = last_cb_ms.clone();
            let active_cb = stream_was_active.clone();
            let err_flag_state = stream_errored.clone();
            let err_text_state = stream_error_text.clone();
            let loop_err = main_loop.clone();

            let _listener = stream
                .add_local_listener_with_user_data(state)
                .param_changed(move |_, ud, id, param| {
                    if id != ParamType::Format.as_raw() {
                        return;
                    }
                    let Some(pod) = param else { return };
                    let Ok((media_type, media_subtype)) = format_utils::parse_format(pod) else {
                        return;
                    };
                    if media_type != MediaType::Audio || media_subtype != MediaSubtype::Raw {
                        return;
                    }
                    let mut info = AudioInfoRaw::new();
                    if info.parse(pod).is_ok() {
                        let ch = (info.channels() as usize).clamp(1, 8);
                        let rate = if info.rate() > 0 { info.rate() } else { SAMPLE_RATE };
                        ud.channels = ch;
                        ud.rate_hz = rate;
                        shared_param.active_output_rate_hz.store(rate, Ordering::Release);
                        shared_param.active_output_channels.store(ch as u32, Ordering::Release);
                    }
                })
                .state_changed(move |_, ud, _old, new_state| match new_state {
                    StreamState::Streaming => {
                        ud.ever_streaming = true;
                    }
                    StreamState::Error(msg) => {
                        rooftop_core::diag::log(format!("speaker stream (pipewire) error: {msg}"));
                        *err_text_state.lock() = Some(msg.to_string());
                        err_flag_state.store(true, Ordering::Release);
                        loop_err.quit();
                    }
                    StreamState::Unconnected if ud.ever_streaming => {
                        loop_err.quit();
                    }
                    _ => {}
                })
                .process(move |stream, ud| {
                    let Some(mut buffer) = stream.dequeue_buffer() else {
                        return;
                    };
                    // `pw_buffer.requested` was introduced in PipeWire 0.3.49; never read it on
                    // older 0.3.48 runtimes (Ubuntu 22.04).
                    let requested = if supports_requested {
                        buffer.requested() as usize
                    } else {
                        0
                    };
                    let datas = buffer.datas_mut();
                    if datas.is_empty() {
                        return;
                    }
                    let data = &mut datas[0];
                    let ch = ud.channels.max(1);
                    let stride = ch * std::mem::size_of::<f32>();
                    let n_frames = if let Some(slice) = data.data() {
                        let max_frames = slice.len() / stride;
                        let n_frames = if requested > 0 {
                            max_frames.min(requested)
                        } else {
                            max_frames.min(FRAME_SAMPLES)
                        };
                        if n_frames > 0 {
                            cb_ms_proc.store(
                                stream_started.elapsed().as_millis().max(1) as u64,
                                Ordering::Relaxed,
                            );
                            if !ud.logged_first_cb {
                                ud.logged_first_cb = true;
                                active_cb.store(true, Ordering::Release);
                                eprintln!(
                                    "[rooftop-native] speaker (pipewire) active frames={n_frames} rate={} ch={ch}",
                                    ud.rate_hz
                                );
                            }
                            shared_cb
                                .max_callback_frames
                                .fetch_max(n_frames.clamp(FRAME_SAMPLES, SAMPLE_RATE as usize), Ordering::Relaxed);
                            ud.blk_l.clear();
                            ud.blk_r.clear();
                            ud.blk_l.resize(n_frames, 0.0);
                            ud.blk_r.resize(n_frames, 0.0);
                            let (silence, pull) =
                                consume_preroll(&mut ud.preroll_frames_left, n_frames);
                            if pull > 0 {
                                shared_cb.pull_mixed_block(
                                    &mut ud.blk_l[silence..],
                                    &mut ud.blk_r[silence..],
                                    &mut ud.scratch,
                                );
                            }
                            if ch == 1 {
                                for i in 0..n_frames {
                                    let mono = (ud.blk_l[i] + ud.blk_r[i]) * 0.5;
                                    let base = i * stride;
                                    slice[base..base + 4].copy_from_slice(&mono.to_le_bytes());
                                }
                            } else {
                                for i in 0..n_frames {
                                    let base = i * stride;
                                    slice[base..base + 4].copy_from_slice(&ud.blk_l[i].to_le_bytes());
                                    slice[base + 4..base + 8]
                                        .copy_from_slice(&ud.blk_r[i].to_le_bytes());
                                    for extra in 2..ch {
                                        let off = base + extra * 4;
                                        slice[off..off + 4].copy_from_slice(&0.0f32.to_le_bytes());
                                    }
                                }
                            }
                        }
                        n_frames
                    } else {
                        0
                    };
                    let chunk = data.chunk_mut();
                    *chunk.offset_mut() = 0;
                    *chunk.stride_mut() = stride as i32;
                    *chunk.size_mut() = (n_frames * stride) as u32;
                })
                .register()
                .map_err(|e| anyhow::anyhow!("PipeWire output listener: {e}"))?;

            let pod_bytes = build_audio_format_pod(SAMPLE_RATE, Some(2))?;
            let mut params = [Pod::from_bytes(&pod_bytes)
                .ok_or_else(|| anyhow::anyhow!("PipeWire output pod bytes invalid"))?];

            stream
                .connect(
                    Direction::Output,
                    None,
                    StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS | StreamFlags::RT_PROCESS,
                    &mut params,
                )
                .map_err(|e| anyhow::anyhow!("PipeWire output connect: {e}"))?;

            if opened_saved {
                saved_retry_backoff_secs = 10;
                saved_retry_after = None;
            }
            *shared.active_output_name.lock() = active_label.clone();
            shared.active_output_rate_hz.store(SAMPLE_RATE, Ordering::Release);
            shared.active_output_channels.store(2, Ordering::Release);
            shared
                .output_fallback_active
                .store(fallback_now, Ordering::Release);
            *shared.output_error.lock() = None;

            rooftop_core::diag::log(format!(
                "speaker opened (pipewire) target='{}' bt={target_is_bluetooth} latency={output_latency} rate={SAMPLE_RATE} ch=2 fmt=F32",
                target_node.as_deref().unwrap_or("default")
            ));

            let loop_watch = main_loop.clone();
            let stop_watch = stop.clone();
            let shared_watch = shared.clone();
            let cb_ms_watch = last_cb_ms.clone();
            let err_watch = stream_errored.clone();
            let active_flag_watch = stream_was_active.clone();
            let parked_watch = parked_idle.clone();
            let wanted_watch = wanted.clone();
            let saved_returned_watch = saved_returned.clone();
            let last_dev_check = Rc::new(Cell::new(Instant::now()));
            let retry_after_watch = Rc::new(Cell::new(saved_retry_after));
            let last_active_at = Rc::new(Cell::new(Instant::now()));

            let watch_timer = main_loop.loop_().add_timer(move |_| {
                if stop_watch.load(Ordering::Relaxed)
                    || shared_watch.output_device_gen.load(Ordering::Acquire) != cur_gen
                    || err_watch.load(Ordering::Acquire)
                {
                    loop_watch.quit();
                    return;
                }
                let elapsed_ms = stream_started.elapsed().as_millis() as u64;
                let seen_ms = cb_ms_watch.load(Ordering::Relaxed);
                if elapsed_ms > 5000 && elapsed_ms.saturating_sub(seen_ms) > 3500 {
                    rooftop_core::diag::log(format!(
                        "speaker stream (pipewire) stalled ({} ms without callback), restarting",
                        elapsed_ms.saturating_sub(seen_ms)
                    ));
                    loop_watch.quit();
                    return;
                }
                if shared_watch.wants_output_active() {
                    last_active_at.set(Instant::now());
                } else if active_flag_watch.load(Ordering::Acquire)
                    && last_active_at.get().elapsed() >= IDLE_OUTPUT_SUSPEND
                {
                    rooftop_core::diag::log("speaker (pipewire) paused while idle");
                    parked_watch.store(true, Ordering::Release);
                    loop_watch.quit();
                    return;
                }
                if fallback_now
                    && !wanted_watch.is_empty()
                    && last_dev_check.get().elapsed() >= Duration::from_secs(2)
                {
                    last_dev_check.set(Instant::now());
                    let found = list_devices().and_then(|list| {
                        match resolve_target(&list.outputs, &wanted_watch, false) {
                            ResolvedTarget::Node { node_name, label, .. } if !node_name.is_empty() => {
                                Some(label)
                            }
                            _ => None,
                        }
                    });
                    if found.is_none() {
                        retry_after_watch.set(None);
                    } else if retry_after_watch
                        .get()
                        .map(|until| Instant::now() >= until)
                        .unwrap_or(true)
                    {
                        rooftop_core::diag::log(format!(
                            "saved speaker (pipewire) '{wanted_watch}' returned as '{}', switching back",
                            found.as_deref().unwrap_or(&wanted_watch)
                        ));
                        saved_returned_watch.store(true, Ordering::Release);
                        loop_watch.quit();
                    }
                }
            });
            let _ = watch_timer.update_timer(
                Some(ACTIVE_WATCH_INTERVAL),
                Some(ACTIVE_WATCH_INTERVAL),
            );

            main_loop.run();

            drop(watch_timer);
            drop(_listener);
            drop(stream);
            if !parked_idle.load(Ordering::Acquire) {
                *shared.active_output_name.lock() = None;
                shared.active_output_rate_hz.store(0, Ordering::Release);
                shared.active_output_channels.store(0, Ordering::Release);
            }
            if stream_errored.load(Ordering::Acquire) {
                let msg = stream_error_text
                    .lock()
                    .clone()
                    .unwrap_or_else(|| "PipeWire output stream errored".to_string());
                anyhow::bail!("{msg}");
            }
            Ok(())
        })();

        // Once the reopened stream delivered real audio frames, reset transient BT retry and
        // backoff state so later A2DP <-> HFP profile switches still get a quiet re-resolve.
        if stream_was_active.load(Ordering::Acquire) {
            bt_target_retries = 0;
            saved_retry_backoff_secs = 10;
        }
        if saved_returned.load(Ordering::Acquire) {
            fallback_to_default = false;
            saved_retry_after = None;
            saved_retry_backoff_secs = 10;
            bt_target_retries = 0;
            continue;
        }
        if parked_idle.load(Ordering::Acquire) {
            bt_target_retries = 0;
            shared.wait_while_output_idle(&stop, cur_gen);
            woke_from_idle = true;
            continue;
        }
        if let Err(err) = res {
            *shared.active_output_name.lock() = None;
            shared.active_output_rate_hz.store(0, Ordering::Release);
            shared.active_output_channels.store(0, Ordering::Release);
            let err_str = err.to_string();
            let stream_err = stream_error_text.lock().clone();
            // Bluetooth profile switches (A2DP <-> HFP, `.1` <-> `.2`) briefly tear down the target sink
            // and emit `no target node available`: perform one quiet re-resolve before falling back or alerting.
            if opened_saved
                && target_is_bluetooth
                && is_transient_pw_target_error(&err_str)
                && bt_target_retries == 0
                && !stop.load(Ordering::Relaxed)
                && shared.output_device_gen.load(Ordering::Acquire) == cur_gen
            {
                bt_target_retries = 1;
                rooftop_core::diag::log(format!(
                    "speaker (pipewire) transient BT target error ({err_str}), re-resolving once before fallback"
                ));
                shared.clear_playback_buffers();
                std::thread::sleep(Duration::from_millis(300));
                continue;
            }
            *shared.output_error.lock() = Some(err_str.clone());
            rooftop_core::diag::log(format!("speaker (pipewire) reopen after error: {err_str}"));
            if let Some(pw_msg) = stream_err {
                shared.report_output_health_alert(
                    "output_stream_error",
                    format!("pipewire_stream: {pw_msg}"),
                );
            } else {
                shared.report_output_health_alert(
                    "output_open_failed",
                    format!("pipewire_open: {err_str}"),
                );
            }
            if opened_saved {
                fallback_to_default = true;
                saved_retry_after = Some(Instant::now() + Duration::from_secs(saved_retry_backoff_secs));
                saved_retry_backoff_secs = (saved_retry_backoff_secs * 2).min(60);
            }
            shared.clear_playback_buffers();
            std::thread::sleep(Duration::from_millis(350));
        } else if !stop.load(Ordering::Relaxed)
            && shared.output_device_gen.load(Ordering::Acquire) == cur_gen
        {
            bt_target_retries = 0;
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    *shared.active_output_name.lock() = None;
    shared.active_output_rate_hz.store(0, Ordering::Release);
    shared.active_output_channels.store(0, Ordering::Release);

    true
}
