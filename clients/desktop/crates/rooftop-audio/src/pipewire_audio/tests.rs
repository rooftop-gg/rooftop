use super::*;

#[test]
fn bluez_mac_normalization_matches_cards_and_loopback_inputs() {
    assert_eq!(
        bluez_mac_key("bluez_card.7C_E9_13_F3_A6_AE").as_deref(),
        Some("7ce913f3a6ae")
    );
    assert_eq!(
        bluez_mac_key("bluez_input.7C:E9:13:F3:A6:AE").as_deref(),
        Some("7ce913f3a6ae")
    );
    assert_eq!(
        bluez_mac_key("bluez_output.7C_E9_13_F3_A6_AE.1").as_deref(),
        Some("7ce913f3a6ae")
    );
    assert_eq!(
        bluez_mac_key("7C:E9:13:F3:A6:AE").as_deref(),
        Some("7ce913f3a6ae")
    );
    assert_eq!(bluez_mac_key("alsa_input.usb-Sennheiser"), None);
}

#[test]
fn pipewire_device_list_includes_bluetooth_mics_and_deduplicates_fallback_cards() {
    let raw = vec![
        RawNodeEntry {
            node_name: "alsa_input.usb-Sennheiser_Profile-00.mono-fallback".into(),
            description: "Sennheiser Profile Mono".into(),
            media_class: "Audio/Source".into(),
            is_bluetooth: false,
            priority: 2009,
        },
        RawNodeEntry {
            node_name: "bluez_input.7C:E9:13:F3:A6:AE".into(),
            description: "ANKER AeroClip 2".into(),
            media_class: "Audio/Source".into(),
            is_bluetooth: true,
            priority: 2010,
        },
        RawNodeEntry {
            node_name: "bluez_output.7C_E9_13_F3_A6_AE.1".into(),
            description: "ANKER AeroClip 2".into(),
            media_class: "Audio/Sink".into(),
            is_bluetooth: true,
            priority: 1010,
        },
        RawNodeEntry {
            node_name: "bluez_output.7C_E9_13_F3_A6_AE.1.monitor".into(),
            description: "Monitor of ANKER AeroClip 2".into(),
            media_class: "Audio/Source".into(),
            is_bluetooth: true,
            priority: 9999,
        },
        RawNodeEntry {
            node_name: "rooftop-screen-cap-123-1".into(),
            description: "Rooftop capture".into(),
            media_class: "Audio/Source/Virtual".into(),
            is_bluetooth: false,
            priority: 5000,
        },
    ];
    let cards = vec![
        // Same MAC as existing `bluez_input.7C:E9:13:F3:A6:AE`: must NOT duplicate.
        RawBtCard {
            card_name: "bluez_card.7C_E9_13_F3_A6_AE".into(),
            alias: "ANKER AeroClip 2".into(),
            mac_key: "7ce913f3a6ae".into(),
        },
        // Second headset without autoswitch source: MUST appear as fallback input.
        RawBtCard {
            card_name: "bluez_card.AA_BB_CC_DD_EE_FF".into(),
            alias: "AirPods Pro".into(),
            mac_key: "aabbccddeeff".into(),
        },
    ];

    let list = finalize_device_list(raw, cards);
    assert_eq!(list.inputs.len(), 3);
    assert_eq!(list.inputs[0].label, "ANKER AeroClip 2");
    assert_eq!(list.inputs[0].node_name, "bluez_input.7C:E9:13:F3:A6:AE");
    assert!(list.inputs[0].is_bluetooth);
    assert_eq!(list.inputs[1].label, "Sennheiser Profile");
    assert_eq!(list.inputs[2].label, "AirPods Pro");
    assert_eq!(
        list.inputs[2].bt_card_name.as_deref(),
        Some("bluez_card.AA_BB_CC_DD_EE_FF")
    );
    assert_eq!(list.outputs.len(), 1);
    assert_eq!(list.outputs[0].label, "ANKER AeroClip 2");
}

#[test]
fn resolve_target_handles_saved_bt_names_and_legacy_alsa_aliases() {
    let devices = vec![
        PipeWireDevice {
            label: "ANKER AeroClip 2".into(),
            node_name: "bluez_input.7C:E9:13:F3:A6:AE".into(),
            is_bluetooth: true,
            bt_card_name: None,
            priority: 2010,
        },
        PipeWireDevice {
            label: "Sennheiser Profile".into(),
            node_name: "alsa_input.usb-Sennheiser".into(),
            is_bluetooth: false,
            bt_card_name: None,
            priority: 2009,
        },
    ];

    assert!(matches!(
        resolve_target(&devices, "PipeWire Sound Server", false),
        ResolvedTarget::SystemDefault
    ));
    assert!(matches!(
        resolve_target(&devices, "Default Audio Device", false),
        ResolvedTarget::SystemDefault
    ));
    assert!(matches!(
        resolve_target(&devices, "ANKER AeroClip 2", false),
        ResolvedTarget::Node { ref node_name, is_bluetooth: true, .. }
            if node_name == "bluez_input.7C:E9:13:F3:A6:AE"
    ));
    assert!(matches!(
        resolve_target(&devices, "Nonexistent Mic", true),
        ResolvedTarget::StrictMissing
    ));
}

#[test]
fn pipewire_version_parser_gates_pw_buffer_requested_safely() {
    assert!(!pw_supports_requested(""));
    assert!(!pw_supports_requested("0.3.48"));
    assert!(pw_supports_requested("0.3.49"));
    assert!(pw_supports_requested("1.0.5"));
    assert!(pw_supports_requested("1.6.12"));
}

#[test]
fn pipewire_output_uses_bt_safe_latency_and_rebinds_bt_profile_suffixes() {
    assert_eq!(pipewire_output_latency(false), "480/48000");
    assert_eq!(pipewire_output_latency(true), "1920/48000");
    assert!(is_transient_pw_target_error("no target node available"));
    assert!(is_transient_pw_target_error("Target not found"));
    assert!(!is_transient_pw_target_error("invalid format"));

    let outputs = vec![
        PipeWireDevice {
            label: "ANKER AeroClip 2".into(),
            node_name: "bluez_output.7C_E9_13_F3_A6_AE.2".into(),
            is_bluetooth: true,
            bt_card_name: None,
            priority: 2010,
        },
        PipeWireDevice {
            label: "USB Audio Front Headphones".into(),
            node_name: "alsa_output.usb-Generic_USB_Audio.HiFi__Headphones__sink".into(),
            is_bluetooth: false,
            bt_card_name: None,
            priority: 1009,
        },
    ];

    // Bluetooth node suffix shifted `.1` -> `.2` after profile switch: MAC rebind resolves cleanly.
    assert!(matches!(
        resolve_target(&outputs, "bluez_output.7C_E9_13_F3_A6_AE.1", false),
        ResolvedTarget::Node { ref node_name, is_bluetooth: true, .. }
            if node_name == "bluez_output.7C_E9_13_F3_A6_AE.2"
    ));
    assert!(is_bluetooth_output_node(Some("bluez_output.7C_E9_13_F3_A6_AE.2"), true, &outputs));
    assert!(!is_bluetooth_output_node(
        Some("alsa_output.usb-Generic_USB_Audio.HiFi__Headphones__sink"),
        false,
        &outputs
    ));
    // System Default follows highest-priority sink (Bluetooth here -> BT-safe latency).
    assert!(is_bluetooth_output_node(None, false, &outputs));
}

#[test]
fn live_pipewire_registry_enumerates_real_audio_devices_when_daemon_running() {
    // Skips cleanly on headless CI without a PipeWire daemon; proves live registry
    // enumeration works through WebRTC's PipeWire stub initializer on desktop Linux.
    let Some(list) = list_devices() else {
        return;
    };
    eprintln!(
        "[pipewire-test] inputs={:?} outputs={:?}",
        list.inputs
            .iter()
            .map(|d| (&d.label, &d.node_name, d.is_bluetooth))
            .collect::<Vec<_>>(),
        list.outputs
            .iter()
            .map(|d| (&d.label, &d.node_name, d.is_bluetooth))
            .collect::<Vec<_>>(),
    );
    assert!(
        !list.inputs.is_empty() || !list.outputs.is_empty(),
        "running PipeWire daemon returned zero audio devices"
    );
    for dev in &list.inputs {
        assert!(!dev.label.is_empty());
        assert!(!dev.node_name.ends_with(".monitor"));
    }
    assert_eq!(classify_mic_label("ANKER AeroClip 2"), "bluetooth");
}

#[test]
fn live_pipewire_audio_capture_and_playback_streams_negotiate_f32_48k() {
    // Isolated synthetic PipeWire Audio/Source producer -> Audio capture consumer roundtrip.
    // Never touches real speakers or Bluetooth cards; proves F32LE 48 kHz format negotiation,
    // `buffer.requested()`, and live PCM delivery on this PipeWire host.
    if init_pipewire_once().is_err() {
        return;
    }
    let Ok(main_loop) = MainLoopRc::new(None) else {
        return;
    };
    let Ok(context) = ContextRc::new(&main_loop, None) else {
        return;
    };
    let Ok(core) = context.connect_rc(None) else {
        return;
    };

    let prod_node = format!("rooftop-pw-test-src-{}", std::process::id());
    let producer = StreamBox::new(
        &core,
        "rooftop-pw-test-src",
        properties! {
            *pw::keys::MEDIA_CLASS => "Audio/Source",
            *NODE_NAME => prod_node.as_str(),
            *NODE_LATENCY => "480/48000",
        },
    )
    .expect("producer stream");

    let mut cons_props = properties! {
        *MEDIA_TYPE => "Audio",
        *MEDIA_CATEGORY => "Capture",
        *MEDIA_ROLE => "Communication",
        *NODE_NAME => "rooftop-pw-test-cap",
        *NODE_LATENCY => "480/48000",
    };
    set_stream_target(&mut cons_props, prod_node.as_str());
    let consumer = StreamBox::new(&core, "rooftop-pw-test-cap", cons_props)
        .expect("consumer stream");

    let peak_x1000 = Arc::new(AtomicI32::new(0));
    let received_samples = Arc::new(AtomicU64::new(0));
    let prod_frames = Arc::new(AtomicU64::new(0));

    let prod_frames_cb = prod_frames.clone();
    let _prod_listener = producer
        .add_local_listener_with_user_data(0.0f32)
        .process(move |stream, phase| {
            let Some(mut buffer) = stream.dequeue_buffer() else {
                return;
            };
            let requested = buffer.requested() as usize;
            let datas = buffer.datas_mut();
            if datas.is_empty() {
                return;
            }
            let data = &mut datas[0];
            const STRIDE: usize = 4;
            let n_frames = if let Some(slice) = data.data() {
                let max_frames = slice.len() / STRIDE;
                let n = if requested > 0 {
                    max_frames.min(requested)
                } else {
                    max_frames.min(FRAME_SAMPLES)
                };
                for i in 0..n {
                    *phase += std::f32::consts::TAU * 440.0 / SAMPLE_RATE as f32;
                    let s = (*phase).sin() * 0.5;
                    slice[i * 4..i * 4 + 4].copy_from_slice(&s.to_le_bytes());
                }
                prod_frames_cb.fetch_add(n as u64, Ordering::Relaxed);
                n
            } else {
                0
            };
            let chunk = data.chunk_mut();
            *chunk.offset_mut() = 0;
            *chunk.stride_mut() = STRIDE as i32;
            *chunk.size_mut() = (n_frames * STRIDE) as u32;
        })
        .register()
        .expect("producer listener");

    let peak_cb = peak_x1000.clone();
    let recv_cb = received_samples.clone();
    let _cons_listener = consumer
        .add_local_listener_with_user_data(())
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
            let mut local_peak = 0.0f32;
            let mut n = 0u64;
            for c4 in bytes.chunks_exact(4) {
                let s = f32::from_le_bytes([c4[0], c4[1], c4[2], c4[3]]).abs();
                if s > local_peak {
                    local_peak = s;
                }
                n += 1;
            }
            recv_cb.fetch_add(n, Ordering::Relaxed);
            peak_cb.fetch_max((local_peak * 1000.0) as i32, Ordering::Relaxed);
        })
        .register()
        .expect("consumer listener");

    let prod_pod = build_audio_format_pod(SAMPLE_RATE, Some(1)).expect("prod pod");
    let cons_pod = build_audio_format_pod(SAMPLE_RATE, Some(1)).expect("cons pod");
    let mut p_params = [Pod::from_bytes(&prod_pod).unwrap()];
    let mut c_params = [Pod::from_bytes(&cons_pod).unwrap()];

    producer
        .connect(
            Direction::Output,
            None,
            StreamFlags::MAP_BUFFERS | StreamFlags::RT_PROCESS,
            &mut p_params,
        )
        .expect("producer connect");
    consumer
        .connect(
            Direction::Input,
            None,
            StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS | StreamFlags::RT_PROCESS,
            &mut c_params,
        )
        .expect("consumer connect");

    let loop_stop = main_loop.clone();
    let recv_check = received_samples.clone();
    let peak_check = peak_x1000.clone();
    let started = Instant::now();
    let timer = main_loop.loop_().add_timer(move |_| {
        if (recv_check.load(Ordering::Relaxed) >= 480 && peak_check.load(Ordering::Relaxed) > 100)
            || started.elapsed() >= Duration::from_secs(3)
        {
            loop_stop.quit();
        }
    });
    let _ = timer.update_timer(
        Some(Duration::from_millis(25)),
        Some(Duration::from_millis(25)),
    );

    main_loop.run();

    drop(timer);
    drop(_cons_listener);
    drop(_prod_listener);
    drop(consumer);
    drop(producer);

    let recv = received_samples.load(Ordering::Relaxed);
    let peak = peak_x1000.load(Ordering::Relaxed);
    eprintln!(
        "[pipewire-test] loopback produced={} received={} peak_x1000={}",
        prod_frames.load(Ordering::Relaxed),
        recv,
        peak
    );
    assert!(recv >= 480, "expected >= 480 captured samples, got {recv}");
    assert!(peak >= 200, "expected sine peak >= 0.2, got {}", peak as f32 / 1000.0);
}

#[test]
fn only_hardware_microphones_stand_in_for_a_silent_one() {
    let input = |label: &str, node_name: &str| PipeWireDevice {
        label: label.into(),
        node_name: node_name.into(),
        is_bluetooth: node_name.starts_with("bluez_"),
        bt_card_name: None,
        priority: 0,
    };
    let inputs = [
        input("Game Capture HD60 X", "alsa_input.usb-Elgato_HD60_X.analog-stereo"),
        input("My Filter", "my_filter_source"),
        input("WH-1000XM4", "bluez_input.00_11_22_33_44_55.0"),
        input("HyperX Cloud", "alsa_input.pci-0000_00_1f.3.iec958-stereo"),
        input("Blue Yeti", "alsa_input.usb-Blue_Yeti.analog-stereo"),
    ];
    assert_eq!(super::input::stand_ins(&inputs), [
        "alsa_input.usb-Blue_Yeti.analog-stereo",
        "bluez_input.00_11_22_33_44_55.0",
        "alsa_input.pci-0000_00_1f.3.iec958-stereo",
    ]);
}
