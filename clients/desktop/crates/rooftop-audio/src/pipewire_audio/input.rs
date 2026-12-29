//! The microphone stream.
use super::*;

/// How a microphone session ended.
pub(crate) enum PipewireInput {
    /// PipeWire is unavailable on this host: the caller falls back to `cpal`.
    Unavailable,
    /// A clean exit: stop, device switch, or a stall or unplug requiring to connect again.
    Ended,
    /// The input opened and never sent a block: the next session opens another one.
    Silent,
    /// Every input already proved silent: nothing was opened.
    AllSilent,
}

/// The nodes that can stand in for a silent one, the most likely to be spoken into first: real hardware,
/// never what only carries the sound of the computer, and a digital jack last. Its label does not say it is one,
/// and some USB headsets are listed that way.
pub(super) fn stand_ins(inputs: &[PipeWireDevice]) -> Vec<&str> {
    let is_hardware = |node: &str| node.starts_with("alsa_input.") || node.starts_with("bluez_input.");
    let is_digital = |node: &str| ["iec958", "hdmi"].iter().any(|t| node.contains(t));
    let mut ranked: Vec<((bool, u8), &str)> = inputs
        .iter()
        .filter(|d| is_hardware(&d.node_name))
        .filter_map(|d| {
            let rank = if d.is_bluetooth { 4 } else { stand_in_rank(&d.label)? };
            Some(((is_digital(&d.node_name), rank), d.node_name.as_str()))
        })
        .collect();
    ranked.sort_by_key(|(rank, _)| *rank);
    ranked.into_iter().map(|(_, node)| node).collect()
}

/// Run one native PipeWire microphone capture session. `Err(e)` when opening or streaming failed.
#[allow(clippy::too_many_arguments)]
pub(crate) fn run_pipewire_input_session(
    wanted: &str,
    is_pending_suggestion: bool,
    tx: std::sync::mpsc::SyncSender<Vec<f32>>,
    stop: Arc<AtomicBool>,
    shared: Arc<AudioShared>,
    expected_gen: u32,
    is_live_call: bool,
    initial_telemetry_sent: &mut bool,
    silent: &mut crate::audio::SilentInputs,
) -> anyhow::Result<PipewireInput> {
    let Some(devices) = list_devices() else {
        return Ok(PipewireInput::Unavailable);
    };
    // Mixed-mode hosts (e.g. Ubuntu 22.04 running PipeWire for Wayland screencast while
    // PulseAudio owns audio) expose zero PipeWire audio sources: fall back cleanly to cpal.
    if devices.inputs.is_empty() {
        return Ok(PipewireInput::Unavailable);
    }
    shared.set_mic_inputs(devices.inputs.len());
    let present = devices.inputs.iter().flat_map(|d| [Some(d.node_name.as_str()), d.bt_card_name.as_deref()]);
    silent.keep_present(present.flatten(), "");
    let resolved = resolve_target(&devices.inputs, wanted, is_pending_suggestion);
    let mut _restore_bt_guard = RestoreBtCardGuard(None);

    // This input already opened and sent nothing (Lurien, 21/12: the default source stayed silent
    // and was reopened every 3.5 s): open the next input that has not been silent instead. A Bluetooth
    // headset without a source yet goes by the name of its card.
    let mut silent_key = match &resolved {
        ResolvedTarget::Node { node_name, bt_card_name, .. } if node_name.is_empty() => {
            bt_card_name.clone().unwrap_or_default()
        }
        ResolvedTarget::Node { node_name, .. } => node_name.clone(),
        _ => String::new(),
    };
    let mut is_instead = false;
    let resolved = if silent.is_silent(&silent_key) && !matches!(resolved, ResolvedTarget::StrictMissing) {
        let other = silent.replacement(&silent_key, stand_ins(&devices.inputs));
        let Some(dev) = other.and_then(|node| devices.inputs.iter().find(|d| d.node_name == node)) else {
            return Ok(PipewireInput::AllSilent);
        };
        rooftop_core::diag::log(format!(
            "mic (pipewire) '{}' stayed silent, trying '{}' instead",
            if silent_key.is_empty() { "default" } else { silent_key.as_str() },
            dev.node_name
        ));
        silent_key = dev.node_name.clone();
        is_instead = true;
        ResolvedTarget::Node {
            node_name: dev.node_name.clone(),
            label: dev.label.clone(),
            is_bluetooth: dev.is_bluetooth,
            bt_card_name: None,
            // Counted as the system's choice, like the cpal auto-fallback (`Capture::choose`).
            open_how: "mic_open_default",
        }
    } else {
        resolved
    };
    let (target_node, mut label, is_bluetooth, open_how) = match resolved {
        ResolvedTarget::StrictMissing => {
            anyhow::bail!("Requested PipeWire microphone '{wanted}' is no longer present");
        }
        ResolvedTarget::SystemDefault => {
            (None, "Micro système".to_string(), false, "mic_open_default")
        }
        ResolvedTarget::Node {
            node_name,
            label,
            is_bluetooth,
            bt_card_name,
            open_how,
        } => {
            if node_name.is_empty() {
                if let Some(card) = bt_card_name {
                    let Some((activated, restore_card)) = activate_bt_card_and_wait(&card, &stop)
                    else {
                        anyhow::bail!(
                            "Bluetooth headset '{label}' failed to expose HFP microphone"
                        );
                    };
                    _restore_bt_guard = RestoreBtCardGuard(Some(restore_card));
                    (Some(activated.node_name), label, true, open_how)
                } else {
                    anyhow::bail!("PipeWire input '{label}' has no target node");
                }
            } else {
                (Some(node_name), label, is_bluetooth, open_how)
            }
        }
    };

    let main_loop = MainLoopRc::new(None).map_err(|e| anyhow::anyhow!("PipeWire loop: {e}"))?;
    let context =
        ContextRc::new(&main_loop, None).map_err(|e| anyhow::anyhow!("PipeWire context: {e}"))?;
    let core = context
        .connect_rc(None)
        .map_err(|e| anyhow::anyhow!("PipeWire connect: {e}"))?;

    let mut props = properties! {
        *MEDIA_TYPE => "Audio",
        *MEDIA_CATEGORY => "Capture",
        *MEDIA_ROLE => "Communication",
        *APP_NAME => "Rooftop",
        *NODE_NAME => "rooftop-mic",
        *NODE_DESCRIPTION => "Rooftop Microphone",
        *NODE_LATENCY => "480/48000",
    };
    if let Some(ref target) = target_node {
        set_stream_target(&mut props, target.as_str());
    }

    let stream = StreamBox::new(&core, "Rooftop Microphone", props)
        .map_err(|e| anyhow::anyhow!("PipeWire input stream: {e}"))?;

    struct CaptureState {
        src_rate: u32,
        channels: usize,
        downmixer: SmartMicDownmixer,
        resampler: WebRtcResampler,
        f32_interleaved: Vec<f32>,
        mono_buf: Vec<f32>,
        tmp_i16: Vec<i16>,
        out_i16: Vec<i16>,
        out_f32: Vec<f32>,
        ever_streaming: bool,
        logged_format: bool,
    }

    let state = CaptureState {
        src_rate: SAMPLE_RATE,
        channels: 1,
        downmixer: SmartMicDownmixer::new(1),
        resampler: WebRtcResampler::new(SAMPLE_RATE, SAMPLE_RATE, 1),
        f32_interleaved: Vec::with_capacity(2048),
        mono_buf: Vec::with_capacity(2048),
        tmp_i16: Vec::with_capacity(2048),
        out_i16: Vec::with_capacity(2048),
        out_f32: Vec::with_capacity(2048),
        ever_streaming: false,
        logged_format: false,
    };

    let stream_started = Instant::now();
    let last_cb_ms = Arc::new(AtomicU64::new(0));
    let stream_errored = Arc::new(AtomicBool::new(false));
    let err_msg: Arc<parking_lot::Mutex<Option<String>>> = Arc::new(parking_lot::Mutex::new(None));

    let cb_ms_proc = last_cb_ms.clone();
    let err_flag_state = stream_errored.clone();
    let err_msg_state = err_msg.clone();
    let loop_err = main_loop.clone();
    let label_log = label.clone();
    let target_log = target_node.clone().unwrap_or_else(|| "default".to_string());

    let _listener = stream
        .add_local_listener_with_user_data(state)
        .state_changed(move |_, ud, _old, new_state| match new_state {
            StreamState::Streaming => {
                ud.ever_streaming = true;
            }
            StreamState::Error(msg) => {
                *err_msg_state.lock() = Some(msg.to_string());
                err_flag_state.store(true, Ordering::Release);
                loop_err.quit();
            }
            StreamState::Unconnected if ud.ever_streaming => {
                loop_err.quit();
            }
            _ => {}
        })
        .param_changed(move |_, ud, id, param| {
            let Some(param) = param else {
                return;
            };
            if id != ParamType::Format.as_raw() {
                return;
            }
            let Ok((media_type, media_subtype)) = format_utils::parse_format(param) else {
                return;
            };
            if media_type != MediaType::Audio || media_subtype != MediaSubtype::Raw {
                return;
            }
            let mut info = AudioInfoRaw::new();
            if info.parse(param).is_err() {
                return;
            }
            let rate = info.rate().max(1);
            let ch = info.channels().max(1) as usize;
            if rate != ud.src_rate || ch != ud.channels {
                ud.src_rate = rate;
                ud.channels = ch;
                ud.downmixer = SmartMicDownmixer::new(ch);
                ud.resampler = WebRtcResampler::new(rate, SAMPLE_RATE, 1);
            }
            if !ud.logged_format {
                ud.logged_format = true;
                rooftop_core::diag::log(format!(
                    "mic opened (pipewire) device='{label_log}' target='{target_log}' rate={rate} ch={ch} fmt=F32"
                ));
            }
        })
        .process(move |stream, ud| {
            let Some(mut buffer) = stream.dequeue_buffer() else {
                return;
            };
            let datas = buffer.datas_mut();
            if datas.is_empty() {
                return;
            }
            let data = &mut datas[0];
            let chunk = data.chunk();
            let offset = chunk.offset() as usize;
            let size = chunk.size() as usize;
            let Some(raw) = data.data() else {
                return;
            };
            if offset >= raw.len() || size < 4 {
                return;
            }
            let end = offset.saturating_add(size).min(raw.len());
            let bytes = &raw[offset..end];
            let sample_count = bytes.len() / 4;
            if sample_count == 0 {
                return;
            }
            cb_ms_proc.store(
                stream_started.elapsed().as_millis().max(1) as u64,
                Ordering::Relaxed,
            );
            ud.f32_interleaved.clear();
            ud.f32_interleaved.reserve(sample_count);
            for chunk4 in bytes.chunks_exact(4) {
                ud.f32_interleaved
                    .push(f32::from_le_bytes([chunk4[0], chunk4[1], chunk4[2], chunk4[3]]));
            }
            ud.downmixer.downmix_f32(&ud.f32_interleaved, &mut ud.mono_buf);
            if ud.src_rate == SAMPLE_RATE {
                if !ud.mono_buf.is_empty() {
                    let _ = tx.try_send(ud.mono_buf.clone());
                }
            } else {
                ud.resampler.process_mono_f32(
                    &ud.mono_buf,
                    &mut ud.tmp_i16,
                    &mut ud.out_i16,
                    &mut ud.out_f32,
                );
                if !ud.out_f32.is_empty() {
                    let _ = tx.try_send(ud.out_f32.clone());
                }
            }
        })
        .register()
        .map_err(|e| anyhow::anyhow!("PipeWire input listener: {e}"))?;

    // Request 48 kHz F32LE and leave channels unconstrained so 1-ch Bluetooth/mono mics stay mono
    // while 2-ch XLR USB interfaces preserve Input 1 & Input 2 for `SmartMicDownmixer`.
    let pod_bytes = build_audio_format_pod(SAMPLE_RATE, None)?;
    let mut params = [Pod::from_bytes(&pod_bytes)
        .ok_or_else(|| anyhow::anyhow!("PipeWire input pod bytes invalid"))?];

    stream
        .connect(
            Direction::Input,
            None,
            StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS | StreamFlags::RT_PROCESS,
            &mut params,
        )
        .map_err(|e| anyhow::anyhow!("PipeWire input connect: {e}"))?;

    if target_node.is_none() {
        // Show the top active input label when known, falling back to "Micro système".
        if let Some(first) = devices.inputs.first() {
            if devices.inputs.len() == 1 {
                label = first.label.clone();
            }
        }
    }
    *shared.active_mic_name.lock() = Some(label.clone());
    *shared.mic_label.lock() = label.clone();

    if is_live_call && !*initial_telemetry_sent {
        *initial_telemetry_sent = true;
        shared.push_telemetry(open_how, classify_mic_label(&label).to_string());
    }

    shared.confirm_suggestion(expected_gen);

    let loop_watch = main_loop.clone();
    let stop_watch = stop.clone();
    let shared_watch = shared.clone();
    let cb_ms_watch = last_cb_ms.clone();
    let err_watch = stream_errored.clone();
    let never_heard = Arc::new(AtomicBool::new(false));
    let never_heard_watch = never_heard.clone();
    let is_told = AtomicBool::new(false);
    let label_heard = label.clone();
    let initial_grace_ms: u64 = if is_bluetooth { 6500 } else { 3500 };

    let watch_timer = main_loop.loop_().add_timer(move |_| {
        if stop_watch.load(Ordering::Relaxed)
            || shared_watch.input_device_gen.load(Ordering::Relaxed) != expected_gen
            || err_watch.load(Ordering::Acquire)
        {
            loop_watch.quit();
            return;
        }
        let elapsed_ms = stream_started.elapsed().as_millis() as u64;
        let seen_ms = cb_ms_watch.load(Ordering::Relaxed);
        if seen_ms > 0 && !is_told.swap(true, Ordering::Relaxed) {
            shared_watch.mic_heard(&label_heard, is_instead);
        }
        let stalled = if seen_ms == 0 {
            elapsed_ms > initial_grace_ms
        } else {
            elapsed_ms.saturating_sub(seen_ms) > 3000
        };
        if stalled {
            rooftop_core::diag::log(format!(
                "mic stream (pipewire) stalled ({} ms without callback), restarting",
                elapsed_ms.saturating_sub(seen_ms)
            ));
            if seen_ms == 0 {
                // Not one block since it opened: a dead input, set aside below.
                never_heard_watch.store(true, Ordering::Release);
            } else {
                shared_watch.record_mic_flap_reopen(Instant::now());
            }
            loop_watch.quit();
        }
    });
    let _ = watch_timer.update_timer(
        Some(Duration::from_millis(25)),
        Some(Duration::from_millis(25)),
    );

    main_loop.run();

    drop(watch_timer);
    drop(_listener);
    drop(stream);
    drop(_restore_bt_guard);
    *shared.active_mic_name.lock() = None;
    if stop.load(Ordering::Relaxed) {
        shared.set_feedback_mic_tap(None);
    }

    if last_cb_ms.load(Ordering::Relaxed) > 0 {
        silent.heard(&silent_key);
    }
    if let Some(msg) = err_msg.lock().take() {
        shared.record_mic_try(&label, "error");
        anyhow::bail!("PipeWire input stream error: {msg}");
    }
    if never_heard.load(Ordering::Acquire) && !stop.load(Ordering::Relaxed) {
        rooftop_core::diag::log(format!("mic (pipewire) '{label}' opened but never sent a block"));
        shared.record_mic_try(&label, "silent");
        // The chosen one gets a second try, and so does one already heard in this call.
        let is_chosen = !wanted.is_empty() && !is_instead && !silent_key.is_empty();
        let allowed = if is_chosen || silent.was_heard(&silent_key) { 2 } else { 1 };
        silent.record(&silent_key, allowed);
        return Ok(PipewireInput::Silent);
    }
    Ok(PipewireInput::Ended)
}
