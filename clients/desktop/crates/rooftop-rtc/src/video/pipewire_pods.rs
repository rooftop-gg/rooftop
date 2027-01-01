//! What PipeWire is told of the pictures Rooftop takes: formats, sizes, kinds of memory.

/// Initialize PipeWire safely on Linux despite `webrtc-sys` static `pipewire_stubs.o` shadowing
/// `pw_init` / `pw_context_*` / `pw_stream_*` with uninitialized dlopen trampolines.
pub(super) fn init_pipewire_for_linux() -> Result<(), String> {
    rooftop_audio::pipewire_audio::init_pipewire_once()
}

/// Build the PipeWire `SPA_PARAM_EnumFormat` pod accepted by Rooftop's Wayland consumer.
pub(super) fn build_pw_enum_format_pod(target_fps: u32) -> Result<Vec<u8>, String> {
    use pipewire::spa::{
        param::{
            ParamType,
            format::{FormatProperties, MediaSubtype, MediaType},
            video::VideoFormat,
        },
        pod::{self, serialize::PodSerializer},
        utils::{Fraction, Rectangle, SpaTypes},
    };
    use std::io::Cursor;

    let obj = pod::object!(
        SpaTypes::ObjectParamFormat,
        ParamType::EnumFormat,
        pod::property!(FormatProperties::MediaType, Id, MediaType::Video),
        pod::property!(FormatProperties::MediaSubtype, Id, MediaSubtype::Raw),
        pod::property!(
            FormatProperties::VideoFormat,
            Choice,
            Enum,
            Id,
            VideoFormat::BGRA,
            VideoFormat::BGRx,
            VideoFormat::RGBA,
            VideoFormat::RGBx,
            VideoFormat::ABGR,
            VideoFormat::xBGR,
            VideoFormat::ARGB,
            VideoFormat::xRGB,
            VideoFormat::RGB,
            VideoFormat::BGR,
        ),
        pod::property!(
            FormatProperties::VideoSize,
            Choice,
            Range,
            Rectangle,
            Rectangle {
                width: 1920,
                height: 1080
            },
            Rectangle {
                width: 1,
                height: 1
            },
            Rectangle {
                width: 8192,
                height: 8192
            }
        ),
        pod::property!(
            FormatProperties::VideoFramerate,
            Choice,
            Range,
            Fraction,
            Fraction {
                num: target_fps.max(1),
                denom: 1
            },
            Fraction { num: 0, denom: 1 },
            Fraction {
                num: target_fps.max(1),
                denom: 1
            }
        ),
    );
    Ok(
        PodSerializer::serialize(Cursor::new(Vec::new()), &pod::Value::Object(obj))
            .map_err(|e| format!("PipeWire format pod serialize: {e:?}"))?
            .0
            .into_inner(),
    )
}

/// Build the PipeWire `SPA_PARAM_Buffers` pod announcing `SPA_DATA_MemFd | SPA_DATA_MemPtr`.
/// Required by `xdg-desktop-portal-wlr` / Hyprland / Sway (`pipewire_screencast.c`)
/// so the portal allocates mapped SHM memfd buffers instead of rejecting with "unsupported buffer type".
pub(super) fn build_pw_buffers_pod() -> Result<Vec<u8>, String> {
    use pipewire::spa::{
        buffer::DataType,
        param::ParamType,
        pod::{self, serialize::PodSerializer},
        sys,
        utils::{Choice, ChoiceEnum, ChoiceFlags, SpaTypes},
    };
    use std::io::Cursor;

    let data_types = (1i32 << DataType::MemFd.as_raw()) | (1i32 << DataType::MemPtr.as_raw());
    let obj = pod::Object {
        type_: SpaTypes::ObjectParamBuffers.as_raw(),
        id: ParamType::Buffers.as_raw(),
        properties: vec![
            pod::Property::new(
                sys::SPA_PARAM_BUFFERS_buffers,
                pod::Value::Choice(pod::ChoiceValue::Int(Choice(
                    ChoiceFlags::empty(),
                    ChoiceEnum::Range {
                        default: 8,
                        min: 1,
                        max: 32,
                    },
                ))),
            ),
            pod::Property::new(sys::SPA_PARAM_BUFFERS_blocks, pod::Value::Int(1)),
            pod::Property::new(
                sys::SPA_PARAM_BUFFERS_dataType,
                pod::Value::Choice(pod::ChoiceValue::Int(Choice(
                    ChoiceFlags::empty(),
                    ChoiceEnum::Flags {
                        default: data_types,
                        flags: vec![data_types],
                    },
                ))),
            ),
        ],
    };
    Ok(
        PodSerializer::serialize(Cursor::new(Vec::new()), &pod::Value::Object(obj))
            .map_err(|e| format!("PipeWire buffers pod serialize: {e:?}"))?
            .0
            .into_inner(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::video::pixels::{bgra_to_i420_strided, i420_to_bgra};
    use std::time::Duration;

    #[cfg(target_os = "linux")]
    #[test]
    fn pipewire_pods_advertise_memfd_buffers_and_raw_video_formats() {
        use pipewire::spa::{
            buffer::DataType,
            param::ParamType,
            pod::{Pod, Value, deserialize::PodDeserializer},
            sys,
            utils::{ChoiceEnum, SpaTypes},
        };

        let fmt_bytes = build_pw_enum_format_pod(60).expect("enum format pod");
        let fmt_pod = Pod::from_bytes(&fmt_bytes).expect("valid format pod");
        assert_eq!(fmt_pod.type_(), SpaTypes::Object);
        let (_, fmt_val) = PodDeserializer::deserialize_any_from(&fmt_bytes).expect("deserialize format");
        match fmt_val {
            Value::Object(obj) => {
                assert_eq!(obj.type_, SpaTypes::ObjectParamFormat.as_raw());
                assert_eq!(obj.id, ParamType::EnumFormat.as_raw());
            }
            other => panic!("expected format object, got {other:?}"),
        }

        // 120 fps PipeWire negotiation pod carries 120/1 max framerate cleanly.
        let fmt120_bytes = build_pw_enum_format_pod(120).expect("120 fps enum format pod");
        let (_, fmt120_val) = PodDeserializer::deserialize_any_from(&fmt120_bytes).expect("deserialize 120 fps format");
        match fmt120_val {
            Value::Object(obj) => {
                let fr = obj
                    .properties
                    .iter()
                    .find(|p| p.key == pipewire::spa::param::format::FormatProperties::VideoFramerate.as_raw())
                    .expect("VideoFramerate property");
                match &fr.value {
                    Value::Choice(pipewire::spa::pod::ChoiceValue::Fraction(c)) => match &c.1 {
                        ChoiceEnum::Range { default, min, max } => {
                            assert_eq!((default.num, default.denom), (120, 1));
                            assert_eq!((min.num, min.denom), (0, 1));
                            assert_eq!((max.num, max.denom), (120, 1));
                        }
                        other => panic!("expected Range choice for framerate, got {other:?}"),
                    },
                    other => panic!("expected Choice Fraction for framerate, got {other:?}"),
                }
            }
            other => panic!("expected format object, got {other:?}"),
        }

        let buf_bytes = build_pw_buffers_pod().expect("buffers pod");
        let buf_pod = Pod::from_bytes(&buf_bytes).expect("valid buffers pod");
        assert_eq!(buf_pod.type_(), SpaTypes::Object);
        let (_, buf_val) = PodDeserializer::deserialize_any_from(&buf_bytes).expect("deserialize buffers");
        let expected_mask = (1i32 << DataType::MemFd.as_raw()) | (1i32 << DataType::MemPtr.as_raw());
        match buf_val {
            Value::Object(obj) => {
                assert_eq!(obj.type_, SpaTypes::ObjectParamBuffers.as_raw());
                assert_eq!(obj.id, ParamType::Buffers.as_raw());
                let dt = obj
                    .properties
                    .iter()
                    .find(|p| p.key == sys::SPA_PARAM_BUFFERS_dataType)
                    .expect("dataType property");
                match &dt.value {
                    Value::Choice(pipewire::spa::pod::ChoiceValue::Int(c)) => match &c.1 {
                        ChoiceEnum::Flags { default, flags } => {
                            assert_eq!(*default, expected_mask);
                            assert!(flags.contains(&expected_mask));
                        }
                        other => panic!("expected Flags choice, got {other:?}"),
                    },
                    other => panic!("expected Choice Int, got {other:?}"),
                }
            }
            other => panic!("expected buffers object, got {other:?}"),
        }
    }

/// End-to-end live PipeWire loopback test mimicking `xdg-desktop-portal-wlr` portal:
    /// the producer enforces `(d[0].type & (1 << SPA_DATA_MemFd)) != 0` and exports an unmapped
    /// `SPA_DATA_MemFd` fd, proving Rooftop's consumer negotiates `MemFd`, maps the buffer via
    /// `StreamFlags::MAP_BUFFERS`, and receives exact Indigo pixels.
    #[cfg(target_os = "linux")]
    #[test]
    fn pipewire_consumer_negotiates_memfd_and_receives_mapped_frame() {
        use pipewire::{
            context::ContextRc,
            keys::{MEDIA_CATEGORY, MEDIA_CLASS, MEDIA_ROLE, MEDIA_TYPE},
            main_loop::MainLoopRc,
            properties,
            spa::{
                buffer::{DataFlags, DataType},
                param::{
                    ParamType,
                    format::{FormatProperties, MediaSubtype, MediaType},
                    format_utils,
                    video::{VideoFormat, VideoInfoRaw},
                },
                pod::{self, Pod, serialize::PodSerializer},
                sys,
                utils::{Choice, ChoiceEnum, ChoiceFlags, Direction, Fraction, Rectangle, SpaTypes},
            },
            stream::{StreamFlags, StreamRc, StreamState},
        };
        use std::{
            cell::{Cell, RefCell},
            io::{Cursor, Write},
            os::fd::AsRawFd,
            rc::Rc,
        };

        if init_pipewire_for_linux().is_err() {
            return;
        }
        let Ok(main_loop) = MainLoopRc::new(None) else {
            return;
        };
        let Ok(context) = ContextRc::new(&main_loop, None) else {
            return;
        };
        let Ok(core) = context.connect_rc(None) else {
            // Headless / CI environment without a running PipeWire daemon: skip cleanly.
            return;
        };

        const W: u32 = 64;
        const H: u32 = 64;
        const STRIDE: u32 = W * 4;
        const BUF_SIZE: usize = (STRIDE * H) as usize;

        // Backing memfd-equivalent temporary files kept alive until the test exits.
        let backing_files: Rc<RefCell<Vec<std::fs::File>>> = Rc::new(RefCell::new(Vec::new()));
        let producer_saw_memfd = Rc::new(Cell::new(false));
        let consumer_got_frame = Rc::new(Cell::new(false));
        let consumer_pixel = Rc::new(Cell::new((0u8, 0u8, 0u8)));
        let connected_consumer = Rc::new(Cell::new(false));

        let producer = StreamRc::new(
            core.clone(),
            "rooftop-test-portal-producer",
            properties::properties! {
                *MEDIA_CLASS => "Video/Source",
            },
        )
        .expect("producer stream");

        let consumer = StreamRc::new(
            core,
            "rooftop-test-consumer",
            properties::properties! {
                *MEDIA_TYPE => "Video",
                *MEDIA_CATEGORY => "Capture",
                *MEDIA_ROLE => "Screen",
            },
        )
        .expect("consumer stream");

        // Consumer listener using Rooftop's EXACT format + buffers negotiation.
        let got_flag = consumer_got_frame.clone();
        let got_px = consumer_pixel.clone();
        let loop_done = main_loop.clone();
        let _consumer_listener = consumer
            .add_local_listener_with_user_data(VideoInfoRaw::default())
            .param_changed(|stream, fmt, id, param| {
                let Some(param) = param else { return };
                if id != ParamType::Format.as_raw() {
                    return;
                }
                let Ok((mt, ms)) = format_utils::parse_format(param) else {
                    return;
                };
                if mt != MediaType::Video || ms != MediaSubtype::Raw {
                    return;
                }
                if fmt.parse(param).is_ok() {
                    let bytes = build_pw_buffers_pod().expect("buffers pod");
                    let pod = Pod::from_bytes(&bytes).expect("pod bytes");
                    let mut params = [pod];
                    stream.update_params(&mut params).expect("consumer update_params");
                }
            })
            .process(move |stream, fmt| {
                let Some(mut buf) = stream.dequeue_buffer() else {
                    return;
                };
                let datas = buf.datas_mut();
                if datas.is_empty() {
                    return;
                }
                let chunk = datas[0].chunk();
                let stride = chunk.stride().max(0) as u32;
                let size = chunk.size() as usize;
                let off = chunk.offset() as usize;
                let Some(raw_all) = datas[0].data() else {
                    return;
                };
                if off >= raw_all.len() || size == 0 {
                    return;
                }
                let raw = &raw_all[off..(off + size).min(raw_all.len())];
                let sz = fmt.size();
                if let Some(i420) = bgra_to_i420_strided(raw, stride.max(sz.width * 4), sz.width, sz.height) {
                    let (_, _, bgra) = i420_to_bgra(&i420);
                    got_px.set((bgra[2], bgra[1], bgra[0]));
                    got_flag.set(true);
                    loop_done.quit();
                }
            })
            .register()
            .expect("consumer listener");

        // Producer listener reproducing `pipewire_screencast.c:485-575` verbatim (MemFd ONLY).
        let files_cb = backing_files.clone();
        let saw_memfd_cb = producer_saw_memfd.clone();
        let consumer_for_connect = consumer.clone();
        let did_connect = connected_consumer.clone();
        let _producer_listener = producer
            .add_local_listener::<()>()
            .state_changed(move |stream, _, _, new_state| {
                if !did_connect.get() && stream.node_id() != u32::MAX {
                    did_connect.set(true);
                    let fmt_bytes = build_pw_enum_format_pod(60).expect("consumer format");
                    let pod = Pod::from_bytes(&fmt_bytes).expect("consumer pod");
                    let mut params = [pod];
                    consumer_for_connect
                        .connect(
                            Direction::Input,
                            Some(stream.node_id()),
                            StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS,
                            &mut params,
                        )
                        .expect("consumer connect");
                }
                if matches!(new_state, StreamState::Streaming) {
                    if let Some(_buf) = stream.dequeue_buffer() {
                        // Dropping the buffer immediately queues our Indigo BGRA MemFd frame.
                    }
                }
            })
            .param_changed(|stream, _, id, param| {
                if param.is_none() || id != ParamType::Format.as_raw() {
                    return;
                }
                let memfd_only = 1i32 << DataType::MemFd.as_raw();
                let buf_obj = pod::Object {
                    type_: SpaTypes::ObjectParamBuffers.as_raw(),
                    id: ParamType::Buffers.as_raw(),
                    properties: vec![
                        pod::Property::new(
                            sys::SPA_PARAM_BUFFERS_buffers,
                            pod::Value::Choice(pod::ChoiceValue::Int(Choice(
                                ChoiceFlags::empty(),
                                ChoiceEnum::Range {
                                    default: 2,
                                    min: 1,
                                    max: 8,
                                },
                            ))),
                        ),
                        pod::Property::new(sys::SPA_PARAM_BUFFERS_blocks, pod::Value::Int(1)),
                        pod::Property::new(
                            sys::SPA_PARAM_BUFFERS_dataType,
                            pod::Value::Choice(pod::ChoiceValue::Int(Choice(
                                ChoiceFlags::empty(),
                                ChoiceEnum::Flags {
                                    default: memfd_only,
                                    flags: vec![memfd_only],
                                },
                            ))),
                        ),
                    ],
                };
                let bytes = PodSerializer::serialize(Cursor::new(Vec::new()), &pod::Value::Object(buf_obj))
                    .expect("producer buffers pod")
                    .0
                    .into_inner();
                let pod = Pod::from_bytes(&bytes).expect("producer pod");
                let mut params = [pod];
                stream.update_params(&mut params).expect("producer update_params");
            })
            .add_buffer(move |_, _, pw_buf| unsafe {
                let spa_buf = (*pw_buf).buffer;
                let d = (*spa_buf).datas;
                let offered = (*d).type_;
                assert!(
                    (offered & (1u32 << DataType::MemFd.as_raw())) != 0,
                    "producer expected MemFd in offered buffer mask, got 0x{offered:x}"
                );
                saw_memfd_cb.set(true);

                let tmp_path = std::env::temp_dir().join(format!(
                    "rooftop-pw-test-{}-{}.bin",
                    std::process::id(),
                    files_cb.borrow().len()
                ));
                let mut f = std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .create(true)
                    .truncate(true)
                    .open(&tmp_path)
                    .expect("create memfd backing file");
                let _ = std::fs::remove_file(&tmp_path);
                let mut pixels = Vec::with_capacity(BUF_SIZE);
                for _ in 0..(W * H) {
                    // BGRA for Rooftop Indigo (R=101, G=84, B=250)
                    pixels.extend_from_slice(&[250, 84, 101, 255]);
                }
                f.write_all(&pixels).expect("write bgra");
                let raw_fd = f.as_raw_fd();
                files_cb.borrow_mut().push(f);

                (*d).type_ = DataType::MemFd.as_raw();
                (*d).maxsize = BUF_SIZE as u32;
                (*d).mapoffset = 0;
                (*d).flags = (DataFlags::READABLE | DataFlags::from_bits_retain(1 << 3)).bits();
                (*d).fd = raw_fd as i64;
                (*d).data = std::ptr::null_mut();
                let chunk = (*d).chunk;
                (*chunk).size = BUF_SIZE as u32;
                (*chunk).stride = STRIDE as i32;
                (*chunk).offset = 0;
                (*chunk).flags = 0;
            })
            .process(|stream, _| {
                if let Some(_buf) = stream.dequeue_buffer() {
                    // Dropping `Buffer` automatically queues it back to PipeWire!
                }
            })
            .register()
            .expect("producer listener");

        let prod_fmt = pod::object!(
            SpaTypes::ObjectParamFormat,
            ParamType::EnumFormat,
            pod::property!(FormatProperties::MediaType, Id, MediaType::Video),
            pod::property!(FormatProperties::MediaSubtype, Id, MediaSubtype::Raw),
            pod::property!(FormatProperties::VideoFormat, Id, VideoFormat::BGRA),
            pod::property!(
                FormatProperties::VideoSize,
                Rectangle,
                Rectangle {
                    width: W,
                    height: H
                }
            ),
            pod::property!(
                FormatProperties::VideoFramerate,
                Fraction,
                Fraction { num: 0, denom: 1 }
            ),
        );
        let prod_bytes =
            PodSerializer::serialize(Cursor::new(Vec::new()), &pod::Value::Object(prod_fmt))
                .expect("prod fmt")
                .0
                .into_inner();
        let mut prod_params = [Pod::from_bytes(&prod_bytes).expect("prod pod")];
        producer
            .connect(
                Direction::Output,
                None,
                StreamFlags::ALLOC_BUFFERS | StreamFlags::DRIVER,
                &mut prod_params,
            )
            .expect("producer connect");

        // Safety timeout so the test never blocks if PipeWire stalls.
        let loop_timeout = main_loop.clone();
        let timer = main_loop.loop_().add_timer(move |_| {
            loop_timeout.quit();
        });
        let _ = timer.update_timer(Some(Duration::from_secs(3)), None);

        main_loop.run();

        assert!(
            producer_saw_memfd.get(),
            "PipeWire producer never negotiated SPA_DATA_MemFd with Rooftop consumer"
        );
        assert!(
            consumer_got_frame.get(),
            "Rooftop PipeWire consumer did not receive a mapped MemFd video frame"
        );
        let (r, g, b) = consumer_pixel.get();
        assert!((r as i32 - 101).abs() <= 12, "unexpected R={r}");
        assert!((g as i32 - 84).abs() <= 12, "unexpected G={g}");
        assert!((b as i32 - 250).abs() <= 12, "unexpected B={b}");
    }
}
