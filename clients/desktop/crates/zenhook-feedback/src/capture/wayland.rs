//! Wayland: the compositor's image of the one window that wears our mark.

use super::{Frame, NotPossible};
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::fs::{MemfdFlags, ftruncate, memfd_create};
use std::fs::File;
use std::io::Read;
use std::os::fd::AsFd;
use std::time::{Duration, Instant};
use wayland_client::protocol::{wl_buffer, wl_callback, wl_registry, wl_shm, wl_shm_pool};
use wayland_client::{
    Connection, Dispatch, EventQueue, Proxy, QueueHandle, WEnum, delegate_noop, event_created_child,
};
use wayland_protocols::ext::foreign_toplevel_list::v1::client::{
    ext_foreign_toplevel_handle_v1::{self as window, ExtForeignToplevelHandleV1 as Window},
    ext_foreign_toplevel_list_v1::{self as list, ExtForeignToplevelListV1 as List},
};
use wayland_protocols::ext::image_capture_source::v1::client::{
    ext_foreign_toplevel_image_capture_source_manager_v1::ExtForeignToplevelImageCaptureSourceManagerV1 as Sources,
    ext_image_capture_source_v1::ExtImageCaptureSourceV1 as Source,
};
use wayland_protocols::ext::image_copy_capture::v1::client::{
    ext_image_copy_capture_frame_v1::{self as copy, ExtImageCopyCaptureFrameV1 as Copy},
    ext_image_copy_capture_manager_v1::{ExtImageCopyCaptureManagerV1 as Copies, Options},
    ext_image_copy_capture_session_v1::{self as session, ExtImageCopyCaptureSessionV1 as Session},
};

/// No screen is this wide: a size over it is a fault, not a window.
const LARGEST: u32 = 16_384;

#[derive(Default)]
struct State {
    shm: Option<wl_shm::WlShm>,
    list: Option<List>,
    sources: Option<Sources>,
    copies: Option<Copies>,
    windows: Vec<(Window, String)>,
    size: (u32, u32),
    formats: Vec<wl_shm::Format>,
    synced: bool,
    described: bool,
    ready: bool,
    refused: bool,
}

struct Wire {
    connection: Connection,
    queue: EventQueue<State>,
    until: Instant,
}

impl Wire {
    /// Reads events until `done`, never past the deadline.
    fn wait(
        &mut self,
        state: &mut State,
        done: impl Fn(&State) -> bool,
    ) -> Result<(), NotPossible> {
        let failed = |e: &dyn std::fmt::Display| NotPossible::Failed(format!("wayland: {e}"));
        loop {
            self.queue.dispatch_pending(state).map_err(|e| failed(&e))?;
            if done(state) {
                return Ok(());
            }
            self.connection.flush().map_err(|e| failed(&e))?;
            let Some(read) = self.queue.prepare_read() else {
                continue;
            };
            let left = self.until.saturating_duration_since(Instant::now());
            let left = Timespec::try_from(left).map_err(|e| failed(&e))?;
            let ready = {
                let mut fds = [PollFd::new(&self.connection, PollFlags::IN)];
                poll(&mut fds, Some(&left))
            };
            match ready {
                Ok(0) => return Err(failed(&"no answer in time")),
                Ok(_) => {
                    read.read().map_err(|e| failed(&e))?;
                }
                Err(rustix::io::Errno::INTR) => {}
                Err(e) => return Err(failed(&e)),
            }
        }
    }
}

pub(super) fn capture(mark: &str, most: Duration) -> Result<Frame, NotPossible> {
    let failed = |e: String| NotPossible::Failed(e);
    let connection = Connection::connect_to_env().map_err(|_| NotPossible::Unsupported)?;
    let queue = connection.new_event_queue::<State>();
    let handle = queue.handle();
    let mut wire = Wire {
        connection,
        queue,
        until: Instant::now() + most,
    };
    let mut state = State::default();
    wire.connection.display().get_registry(&handle, ());
    wire.connection.display().sync(&handle, ());
    wire.wait(&mut state, |s| s.synced)?;
    let (Some(shm), Some(_), Some(sources), Some(copies)) = (
        state.shm.clone(),
        &state.list,
        state.sources.clone(),
        state.copies.clone(),
    ) else {
        return Err(NotPossible::Unsupported);
    };

    // The title takes a moment to reach the compositor.
    let marked = |s: &State| s.windows.iter().filter(|(_, title)| title == mark).count();
    let found = wire.wait(&mut state, |s| marked(s) > 0);
    // Then the rest of the list: a second window with the same mark means neither is proven.
    state.synced = false;
    wire.connection.display().sync(&handle, ());
    if found.is_err() || wire.wait(&mut state, |s| s.synced).is_err() || marked(&state) != 1 {
        return Err(NotPossible::NotOurs);
    }
    let ours = state.windows.iter().find(|(_, title)| title == mark);
    let ours = ours.ok_or(NotPossible::NotOurs)?.0.clone();

    let source = sources.create_source(&ours, &handle, ());
    let session = copies.create_session(&source, Options::empty(), &handle, ());
    wire.wait(&mut state, |s| s.described || s.refused)?;
    let (width, height) = state.size;
    if state.refused || width == 0 || height == 0 {
        return Err(NotPossible::Hidden);
    }
    if width > LARGEST || height > LARGEST {
        return Err(failed(format!("a window of {width} x {height}")));
    }
    // Named from the highest bits: on a little-endian machine, blue is the first byte of the first two.
    let format = [
        (wl_shm::Format::Xrgb8888, true),
        (wl_shm::Format::Argb8888, true),
        (wl_shm::Format::Xbgr8888, false),
        (wl_shm::Format::Abgr8888, false),
    ];
    let known = format.into_iter().find(|(f, _)| state.formats.contains(f));
    let (format, blue_first) = known.ok_or_else(|| failed("unknown pixels".into()))?;

    let size = u64::from(width) * u64::from(height) * 4;
    let memory = memfd_create("picture", MemfdFlags::CLOEXEC).map_err(|e| failed(e.to_string()))?;
    ftruncate(&memory, size).map_err(|e| failed(e.to_string()))?;
    let pool_size = i32::try_from(size).map_err(|e| failed(e.to_string()))?;
    let (w, h) = (width as i32, height as i32);
    let pool = shm.create_pool(memory.as_fd(), pool_size, &handle, ());
    let buffer = pool.create_buffer(0, w, h, w * 4, format, &handle, ());
    let copy = session.create_frame(&handle, ());
    copy.attach_buffer(&buffer);
    copy.damage_buffer(0, 0, w, h);
    copy.capture();
    wire.wait(&mut state, |s| s.ready || s.refused)?;
    if !state.ready {
        return Err(NotPossible::Hidden);
    }

    let mut rgba = Vec::with_capacity(size as usize);
    // The server wrote through its own mapping: our place in the file is still its start.
    File::from(memory)
        .read_to_end(&mut rgba)
        .map_err(|e| failed(e.to_string()))?;
    if blue_first {
        rgba.as_chunks_mut::<4>()
            .0
            .iter_mut()
            .for_each(|p| p.swap(0, 2));
    }
    Ok(Frame {
        width,
        height,
        rgba,
    })
}

impl Dispatch<wl_registry::WlRegistry, ()> for State {
    fn event(
        state: &mut Self,
        registry: &wl_registry::WlRegistry,
        event: wl_registry::Event,
        (): &(),
        _: &Connection,
        handle: &QueueHandle<Self>,
    ) {
        let wl_registry::Event::Global {
            name, interface, ..
        } = event
        else {
            return;
        };
        if interface == wl_shm::WlShm::interface().name {
            state.shm = Some(registry.bind(name, 1, handle, ()));
        } else if interface == List::interface().name {
            state.list = Some(registry.bind(name, 1, handle, ()));
        } else if interface == Sources::interface().name {
            state.sources = Some(registry.bind(name, 1, handle, ()));
        } else if interface == Copies::interface().name {
            state.copies = Some(registry.bind(name, 1, handle, ()));
        }
    }
}

impl Dispatch<wl_callback::WlCallback, ()> for State {
    fn event(
        state: &mut Self,
        _: &wl_callback::WlCallback,
        _: wl_callback::Event,
        (): &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        state.synced = true;
    }
}

impl Dispatch<List, ()> for State {
    fn event(
        state: &mut Self,
        _: &List,
        event: list::Event,
        (): &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let list::Event::Toplevel { toplevel } = event {
            state.windows.push((toplevel, String::new()));
        }
    }
    event_created_child!(State, List, [list::EVT_TOPLEVEL_OPCODE => (Window, ())]);
}

impl Dispatch<Window, ()> for State {
    fn event(
        state: &mut Self,
        of: &Window,
        event: window::Event,
        (): &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            window::Event::Title { title } => {
                if let Some(known) = state.windows.iter_mut().find(|(w, _)| w == of) {
                    known.1 = title;
                }
            }
            window::Event::Closed => state.windows.retain(|(w, _)| w != of),
            _ => {}
        }
    }
}

impl Dispatch<Session, ()> for State {
    fn event(
        state: &mut Self,
        _: &Session,
        event: session::Event,
        (): &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            session::Event::BufferSize { width, height } => state.size = (width, height),
            session::Event::ShmFormat {
                format: WEnum::Value(format),
            } => {
                state.formats.push(format);
            }
            session::Event::Done => state.described = true,
            session::Event::Stopped => state.refused = true,
            _ => {}
        }
    }
}

impl Dispatch<Copy, ()> for State {
    fn event(
        state: &mut Self,
        _: &Copy,
        event: copy::Event,
        (): &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            copy::Event::Ready => state.ready = true,
            copy::Event::Failed { .. } => state.refused = true,
            _ => {}
        }
    }
}

delegate_noop!(State: ignore wl_shm::WlShm);
delegate_noop!(State: ignore wl_shm_pool::WlShmPool);
delegate_noop!(State: ignore wl_buffer::WlBuffer);
delegate_noop!(State: ignore Source);
delegate_noop!(State: ignore Sources);
delegate_noop!(State: ignore Copies);
