//! Capturing for a feedback note, and looking for other microphones.
use super::*;

/// Capture 48 kHz mono `f32` audio from PipeWire for off-call feedback dictation.
/// Returns `Ok(false)` when PipeWire is unavailable so `feedback_voice` falls back to `cpal`.
pub fn run_pipewire_feedback_capture<F>(
    preferred_device: Option<&str>,
    stop: Arc<AtomicBool>,
    active: Arc<AtomicBool>,
    ready_tx: &std::sync::mpsc::SyncSender<Result<(), String>>,
    on_mono_48k: F,
) -> Result<bool, String>
where
    F: FnMut(&[f32]) + 'static,
{
    let Some(devices) = list_devices() else {
        return Ok(false);
    };
    if devices.inputs.is_empty() {
        return Ok(false);
    }
    let mut _restore_bt_guard = RestoreBtCardGuard(None);
    let target_node = match preferred_device {
        Some(wanted) => match resolve_target(&devices.inputs, wanted, false) {
            ResolvedTarget::Node {
                node_name,
                bt_card_name,
                ..
            } => {
                if !node_name.is_empty() {
                    Some(node_name)
                } else if let Some(card) = bt_card_name {
                    activate_bt_card_and_wait(&card, &stop).map(|(d, restore)| {
                        _restore_bt_guard = RestoreBtCardGuard(Some(restore));
                        d.node_name
                    })
                } else {
                    None
                }
            }
            _ => None,
        },
        None => None,
    };

    let main_loop = MainLoopRc::new(None).map_err(|e| format!("pw-loop: {e}"))?;
    let context = ContextRc::new(&main_loop, None).map_err(|e| format!("pw-ctx: {e}"))?;
    let core = context
        .connect_rc(None)
        .map_err(|e| format!("pw-connect: {e}"))?;

    let mut props = properties! {
        *MEDIA_TYPE => "Audio",
        *MEDIA_CATEGORY => "Capture",
        *MEDIA_ROLE => "Communication",
        *APP_NAME => "Rooftop",
        *NODE_NAME => "rooftop-feedback-mic",
        *NODE_DESCRIPTION => "Rooftop Dictation",
        *NODE_LATENCY => "480/48000",
    };
    if let Some(ref target) = target_node {
        set_stream_target(&mut props, target.as_str());
    }

    let stream = StreamBox::new(&core, "Rooftop Dictation", props)
        .map_err(|e| format!("pw-stream: {e}"))?;

    struct FbState<F> {
        src_rate: u32,
        channels: usize,
        downmixer: SmartMicDownmixer,
        resampler: WebRtcResampler,
        f32_buf: Vec<f32>,
        mono_buf: Vec<f32>,
        tmp_i16: Vec<i16>,
        out_i16: Vec<i16>,
        out_f32: Vec<f32>,
        on_mono: F,
    }

    let state = FbState {
        src_rate: SAMPLE_RATE,
        channels: 1,
        downmixer: SmartMicDownmixer::new(1),
        resampler: WebRtcResampler::new(SAMPLE_RATE, SAMPLE_RATE, 1),
        f32_buf: Vec::with_capacity(2048),
        mono_buf: Vec::with_capacity(2048),
        tmp_i16: Vec::with_capacity(2048),
        out_i16: Vec::with_capacity(2048),
        out_f32: Vec::with_capacity(2048),
        on_mono: on_mono_48k,
    };

    let stream_started = Instant::now();
    let last_cb_ms = Arc::new(AtomicU64::new(0));
    let stalled = Arc::new(AtomicBool::new(false));
    let cb_ms_proc = last_cb_ms.clone();

    let loop_err = main_loop.clone();
    let _listener = stream
        .add_local_listener_with_user_data(state)
        .state_changed(move |_, _, _, new_state| {
            if matches!(new_state, StreamState::Error(_)) {
                loop_err.quit();
            }
        })
        .param_changed(|_, ud, id, param| {
            let Some(param) = param else { return };
            if id != ParamType::Format.as_raw() {
                return;
            }
            if let Ok((MediaType::Audio, MediaSubtype::Raw)) = format_utils::parse_format(param) {
                let mut info = AudioInfoRaw::new();
                if info.parse(param).is_ok() {
                    let rate = info.rate().max(1);
                    let ch = info.channels().max(1) as usize;
                    if rate != ud.src_rate || ch != ud.channels {
                        ud.src_rate = rate;
                        ud.channels = ch;
                        ud.downmixer = SmartMicDownmixer::new(ch);
                        ud.resampler = WebRtcResampler::new(rate, SAMPLE_RATE, 1);
                    }
                }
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
            let Some(raw) = data.data() else { return };
            if offset >= raw.len() || size < 4 {
                return;
            }
            let end = offset.saturating_add(size).min(raw.len());
            let bytes = &raw[offset..end];
            if bytes.len() < 4 {
                return;
            }
            cb_ms_proc.store(
                stream_started.elapsed().as_millis().max(1) as u64,
                Ordering::Relaxed,
            );
            ud.f32_buf.clear();
            for chunk4 in bytes.chunks_exact(4) {
                ud.f32_buf
                    .push(f32::from_le_bytes([chunk4[0], chunk4[1], chunk4[2], chunk4[3]]));
            }
            ud.downmixer.downmix_f32(&ud.f32_buf, &mut ud.mono_buf);
            if ud.src_rate == SAMPLE_RATE {
                if !ud.mono_buf.is_empty() {
                    (ud.on_mono)(&ud.mono_buf);
                }
            } else {
                ud.resampler.process_mono_f32(
                    &ud.mono_buf,
                    &mut ud.tmp_i16,
                    &mut ud.out_i16,
                    &mut ud.out_f32,
                );
                if !ud.out_f32.is_empty() {
                    (ud.on_mono)(&ud.out_f32);
                }
            }
        })
        .register()
        .map_err(|e| format!("pw-listener: {e}"))?;

    let pod_bytes =
        build_audio_format_pod(SAMPLE_RATE, None).map_err(|e| format!("pw-pod: {e}"))?;
    let mut params =
        [Pod::from_bytes(&pod_bytes).ok_or_else(|| "pw-pod-invalid".to_string())?];

    stream
        .connect(
            Direction::Input,
            None,
            StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS | StreamFlags::RT_PROCESS,
            &mut params,
        )
        .map_err(|e| format!("pw-connect-stream: {e}"))?;

    active.store(true, Ordering::Release);
    let _ = ready_tx.send(Ok(()));

    let loop_watch = main_loop.clone();
    let stop_watch = stop.clone();
    let cb_ms_watch = last_cb_ms.clone();
    let stalled_watch = stalled.clone();
    let timer = main_loop.loop_().add_timer(move |_| {
        if stop_watch.load(Ordering::Relaxed) {
            loop_watch.quit();
            return;
        }
        let elapsed_ms = stream_started.elapsed().as_millis() as u64;
        let seen_ms = cb_ms_watch.load(Ordering::Relaxed);
        if seen_ms == 0 && elapsed_ms >= 2500 {
            rooftop_core::diag::log(format!(
                "feedback mic stream (pipewire) stalled ({elapsed_ms} ms with zero callbacks), falling back"
            ));
            stalled_watch.store(true, Ordering::Release);
            loop_watch.quit();
        }
    });
    let _ = timer.update_timer(
        Some(Duration::from_millis(30)),
        Some(Duration::from_millis(30)),
    );

    main_loop.run();

    drop(timer);
    drop(_listener);
    drop(stream);
    drop(_restore_bt_guard);
    if stalled.load(Ordering::Acquire) {
        // Keep `active` true across the handover to the cpal fallback so the UI pump
        // does not tear down dictation while cpal enumerates and opens a fallback mic.
        return Err("pw-feedback-stalled".into());
    }
    active.store(false, Ordering::Release);
    Ok(true)
}

/// Briefly probe up to 3 other non-Bluetooth physical PipeWire microphones when the active mic
/// stays silent during a voice call. Never opens Bluetooth/bluez5 nodes (avoids A2DP -> HFP drops).
/// Returns `true` when PipeWire handled the probe (or had nothing to probe), `false` when PipeWire
/// is unavailable so the caller falls back to `cpal`.
pub fn probe_other_pipewire_mics(
    shared: Arc<AudioShared>,
    stop: Arc<AtomicBool>,
    expected_gen: u32,
) -> bool {
    let Some(list) = list_devices() else {
        return false;
    };
    if list.inputs.is_empty() {
        return false;
    }
    let cur_active = shared.active_mic_name.lock().clone();
    let cur_selected = shared.selected_input.lock().clone();
    let cur_norm = cur_active
        .as_deref()
        .map(normalize_mic_name)
        .unwrap_or_default();
    let sel_norm = normalize_mic_name(&cur_selected);
    let dismissed = shared.dismissed_inputs.lock().clone();

    let mut candidates: Vec<PipeWireDevice> = Vec::new();
    let mut seen_norm: Vec<String> = Vec::new();
    for dev in list.inputs {
        if dev.is_bluetooth
            || dev.bt_card_name.is_some()
            || dev.node_name.is_empty()
            || dev.node_name.starts_with("bluez_")
        {
            continue;
        }
        let cat = classify_mic_label(&dev.label);
        if cat == "bluetooth" || cat == "virtual" || is_loopback_input_name(&dev.label) {
            continue;
        }
        let norm = normalize_mic_name(&dev.label);
        if norm.is_empty()
            || (!cur_norm.is_empty() && norm == cur_norm)
            || (!sel_norm.is_empty() && norm == sel_norm)
        {
            continue;
        }
        if dismissed.iter().any(|d| d.eq_ignore_ascii_case(&dev.label)) {
            continue;
        }
        if seen_norm.iter().any(|s| s == &norm) {
            continue;
        }
        seen_norm.push(norm);
        candidates.push(dev);
        if candidates.len() >= 3 {
            break;
        }
    }
    if candidates.is_empty() {
        return true;
    }

    let Ok(main_loop) = MainLoopRc::new(None) else {
        return true;
    };
    let Ok(context) = ContextRc::new(&main_loop, None) else {
        return true;
    };
    let Ok(core) = context.connect_rc(None) else {
        return true;
    };
    let Ok(pod_bytes) = build_audio_format_pod(SAMPLE_RATE, None) else {
        return true;
    };
    let Some(pod) = Pod::from_bytes(&pod_bytes) else {
        return true;
    };

    // Keep streams + listeners tied to `core` inside this scope cleanly using Vec of owned handles.
    let mut streams = Vec::new();
    let mut meta: Vec<(String, Arc<AtomicI32>, Arc<AtomicBool>, u8, f32)> = Vec::new();
    let mut listeners = Vec::new();

    for dev in candidates {
        let mut props = properties! {
            *MEDIA_TYPE => "Audio",
            *MEDIA_CATEGORY => "Capture",
            *MEDIA_ROLE => "Communication",
            *APP_NAME => "Rooftop",
            *NODE_NAME => "rooftop-mic-probe",
            *NODE_LATENCY => "960/48000",
        };
        set_stream_target(&mut props, dev.node_name.as_str());
        let Ok(stream) = StreamBox::new(&core, "Rooftop Mic Probe", props) else {
            continue;
        };
        let db_atom = Arc::new(AtomicI32::new(-1000));
        let errored = Arc::new(AtomicBool::new(false));
        let db_cb = db_atom.clone();
        let err_cb = errored.clone();
        let Ok(listener) = stream
            .add_local_listener_with_user_data(())
            .state_changed(move |_, _, _, new_state| {
                if matches!(new_state, StreamState::Error(_)) {
                    err_cb.store(true, Ordering::Release);
                }
            })
            .process(move |stream, _| {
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
                let Some(raw) = data.data() else { return };
                if offset >= raw.len() || size < 4 {
                    return;
                }
                let end = offset.saturating_add(size).min(raw.len());
                let bytes = &raw[offset..end];
                let count = bytes.len() / 4;
                if count == 0 {
                    return;
                }
                let mut sum_sq = 0.0f32;
                for c4 in bytes.chunks_exact(4) {
                    let s = f32::from_le_bytes([c4[0], c4[1], c4[2], c4[3]]);
                    sum_sq += s * s;
                }
                let rms = (sum_sq / count as f32).sqrt();
                let db = if rms > 1e-6 { 20.0 * rms.log10() } else { -100.0 };
                db_cb.store((db * 10.0).round() as i32, Ordering::Relaxed);
            })
            .register()
        else {
            continue;
        };
        let mut params = [pod];
        if stream
            .connect(
                Direction::Input,
                None,
                StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS | StreamFlags::RT_PROCESS,
                &mut params,
            )
            .is_ok()
        {
            meta.push((dev.label, db_atom, errored, 0, -100.0));
            listeners.push(listener);
            streams.push(stream);
        }
    }
    if streams.is_empty() {
        return true;
    }

    let winner: Rc<RefCell<Option<String>>> = Rc::new(RefCell::new(None));
    let meta_cell = Rc::new(RefCell::new(meta));
    let ticks = Rc::new(Cell::new(0u8));

    let winner_cb = winner.clone();
    let meta_cb = meta_cell.clone();
    let ticks_cb = ticks.clone();
    let loop_cb = main_loop.clone();
    let stop_cb = stop.clone();
    let shared_cb = shared.clone();

    let timer = main_loop.loop_().add_timer(move |_| {
        let t = ticks_cb.get().saturating_add(1);
        ticks_cb.set(t);
        if t > 25
            || stop_cb.load(Ordering::Relaxed)
            || shared_cb.input_device_gen.load(Ordering::Relaxed) != expected_gen
            || shared_cb.mic_blocked()
            || shared_cb.deafened.load(Ordering::Relaxed)
            || (shared_cb.ptt_mode.load(Ordering::Relaxed)
                && !shared_cb.ptt_held.load(Ordering::Relaxed))
        {
            loop_cb.quit();
            return;
        }
        let active_db = shared_cb.mic_db();
        if active_db > -48.0 {
            loop_cb.quit();
            return;
        }
        let mut probes = meta_cb.borrow_mut();
        if shared_cb.speaker_rms_x1000.load(Ordering::Relaxed) > 15 {
            for (_, atom, _, hits, _) in probes.iter_mut() {
                atom.store(-1000, Ordering::Relaxed);
                *hits = 0;
            }
            return;
        }
        let mut best: Option<(String, f32)> = None;
        for (name, atom, errored, hits, peak) in probes.iter_mut() {
            if errored.load(Ordering::Acquire) {
                *hits = 0;
                continue;
            }
            let db = atom.swap(-1000, Ordering::AcqRel) as f32 / 10.0;
            if db > *peak {
                *peak = db;
            }
            if db > -44.0 && active_db < -54.0 && (db - active_db) >= 16.0 {
                *hits = hits.saturating_add(1);
                if *hits >= 3 && best.as_ref().map(|(_, bp)| *peak > *bp).unwrap_or(true) {
                    best = Some((name.clone(), *peak));
                }
            } else {
                *hits = hits.saturating_sub(1);
            }
        }
        if let Some((w, _)) = best {
            *winner_cb.borrow_mut() = Some(w);
            loop_cb.quit();
        }
    });
    let _ = timer.update_timer(
        Some(Duration::from_millis(80)),
        Some(Duration::from_millis(80)),
    );

    main_loop.run();

    drop(timer);
    drop(listeners);
    drop(streams);

    if let Some(win_name) = winner.borrow_mut().take() {
        rooftop_core::diag::log(format!("voice detected on other PipeWire mic '{win_name}'"));
        shared.suggest_input(expected_gen, &stop, &win_name, "mic_suggestion_shown");
    }
    true
}
