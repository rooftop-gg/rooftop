//! X11: the image a compositor keeps of one window. Without a compositor windows share the
//! screen's image, so there is no picture.

use super::{Frame, NotPossible};
use x11rb::connection::Connection;
use x11rb::protocol::composite::ConnectionExt as _;
use x11rb::protocol::res::{ClientIdMask, ClientIdSpec, ConnectionExt as _};
use x11rb::protocol::xproto::{ConnectionExt as _, ImageFormat, ImageOrder, MapState};

fn failed(error: impl std::fmt::Display) -> NotPossible {
    NotPossible::Failed(error.to_string())
}

pub(super) fn capture(window: u32) -> Result<Frame, NotPossible> {
    let (x, _) = x11rb::connect(None).map_err(failed)?;

    // The server's own word on whose window this is: the title and the process a window claims
    // are its own to write.
    x.res_query_version(1, 2)
        .map_err(failed)?
        .reply()
        .map_err(failed)?;
    let asked = [ClientIdSpec {
        client: window,
        mask: ClientIdMask::LOCAL_CLIENT_PID,
    }];
    let owners = x.res_query_client_ids(&asked).map_err(failed)?.reply();
    let owners = owners.map_err(|_| NotPossible::NotOurs)?.ids;
    if owners.is_empty()
        || owners
            .iter()
            .any(|o| o.value.first() != Some(&std::process::id()))
    {
        return Err(NotPossible::NotOurs);
    }

    let look = x.get_window_attributes(window).map_err(failed)?;
    let look = look.reply().map_err(|_| NotPossible::Hidden)?;
    if look.map_state != MapState::VIEWABLE {
        return Err(NotPossible::Hidden);
    }

    // The compositor keeps the image of the outer window, with the frame it was given.
    let mut outer = window;
    loop {
        let tree = x
            .query_tree(outer)
            .map_err(failed)?
            .reply()
            .map_err(failed)?;
        if tree.parent == tree.root || tree.parent == x11rb::NONE {
            break;
        }
        outer = tree.parent;
    }
    x.composite_query_version(0, 4)
        .map_err(failed)?
        .reply()
        .map_err(failed)?;
    let image = x.generate_id().map_err(failed)?;
    x.composite_name_window_pixmap(outer, image)
        .map_err(failed)?
        .check()
        .map_err(|_| NotPossible::NotAlone)?;

    let inner = x
        .get_geometry(window)
        .map_err(failed)?
        .reply()
        .map_err(failed)?;
    let frame = x
        .get_geometry(outer)
        .map_err(failed)?
        .reply()
        .map_err(failed)?;
    let at = x
        .translate_coordinates(window, outer, 0, 0)
        .map_err(failed)?;
    let at = at.reply().map_err(failed)?;
    let border = frame.border_width as i16;
    let pixels = x
        .get_image(
            ImageFormat::Z_PIXMAP,
            image,
            at.dst_x + border,
            at.dst_y + border,
            inner.width,
            inner.height,
            u32::MAX,
        )
        .map_err(failed)?
        .reply()
        .map_err(failed)?;
    let _ = x.free_pixmap(image);

    let setup = x.setup();
    let (width, height) = (u32::from(inner.width), u32::from(inner.height));
    let mut rgba = pixels.data;
    let four = setup
        .pixmap_formats
        .iter()
        .any(|f| f.depth == pixels.depth && f.bits_per_pixel == 32);
    if !four
        || !matches!(pixels.depth, 24 | 32)
        || rgba.len() != width as usize * height as usize * 4
    {
        return Err(failed("unknown pixels"));
    }
    for pixel in rgba.as_chunks_mut::<4>().0 {
        if setup.image_byte_order == ImageOrder::LSB_FIRST {
            pixel.swap(0, 2);
        } else {
            pixel.rotate_left(1);
        }
    }
    Ok(Frame {
        width,
        height,
        rgba,
    })
}
