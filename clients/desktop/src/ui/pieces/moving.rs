//! A picture that may move (GIF, animated WebP): the window is drawn again when its next image is due.
//! `gpui::img` with an id asks for a drawing at every refresh of the screen instead, 143 a second for a GIF of 10.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use gpui::{
    AnyWindowHandle, App, AppContext, Bounds, Element, ElementId, EntityId, Global, GlobalElementId, ImageId,
    InspectorElementId, IntoElement, LayoutId, ObjectFit, Pixels, Refineable, RenderImage, Style, StyleRefinement, Styled, Window,
};

/// Pictures that move are drawn on one beat, all together: three of them do not draw the window three times.
/// GIFs count in hundredths of a second, and nearly all last an even number of them: on 20 ms they keep their exact pace.
const BEAT: Duration = Duration::from_millis(20);

/// `image`, moving if it has several images. `id` keeps where it is from one drawing to the next.
pub fn moving_img(id: impl Into<ElementId>, image: Arc<RenderImage>) -> MovingImg {
    MovingImg { id: id.into(), image, style: StyleRefinement::default(), object_fit: ObjectFit::Contain }
}

pub struct MovingImg {
    id: ElementId,
    image: Arc<RenderImage>,
    style: StyleRefinement,
    object_fit: ObjectFit,
}

impl MovingImg {
    pub fn object_fit(mut self, object_fit: ObjectFit) -> Self {
        self.object_fit = object_fit;
        self
    }
}

impl Styled for MovingImg {
    fn style(&mut self) -> &mut StyleRefinement {
        &mut self.style
    }
}

impl IntoElement for MovingImg {
    type Element = Self;

    fn into_element(self) -> Self {
        self
    }
}

/// Where a picture is in its film.
struct Film {
    image: ImageId,
    frame: usize,
    /// When `frame` began; `None` while the film is held (window behind, reduced motion).
    since: Option<Instant>,
}

impl Film {
    fn new(image: ImageId) -> Self {
        Self { image, frame: 0, since: None }
    }

    /// Goes to the image due at `now`, and says when the one after it is.
    fn advance(&mut self, now: Instant, delays: &[Duration]) -> Instant {
        let since = *self.since.get_or_insert(now);
        let mut late = now.saturating_duration_since(since);
        // Away for long (scrolled out of view): whole turns are skipped, not counted one image at a time.
        let turn: Duration = delays.iter().sum();
        late = Duration::from_nanos((late.as_nanos() % turn.as_nanos()) as u64);
        self.frame %= delays.len();
        while late >= delays[self.frame] {
            late -= delays[self.frame];
            self.frame = (self.frame + 1) % delays.len();
        }
        self.since = Some(now - late);
        now + (delays[self.frame] - late)
    }
}

/// How long each image stays. One that says nothing stays an instant, or the film would never end.
fn delays_of(image: &RenderImage) -> Vec<Duration> {
    (0..image.frame_count()).map(|i| Duration::from(image.delay(i)).max(Duration::from_millis(1))).collect()
}

/// The beat of the app: when it started, and what is drawn again at which of its counts.
struct Beat {
    start: Instant,
    awaited: HashSet<(AnyWindowHandle, EntityId, u64)>,
}

impl Global for Beat {}

/// The first count of the beat at or after `due`.
fn count_at(start: Instant, due: Instant) -> u64 {
    due.saturating_duration_since(start).as_nanos().div_ceil(BEAT.as_nanos()) as u64
}

/// Draws the view again on the beat after `due`, once for all the pictures of it that wait for that one.
fn wake_at(due: Instant, now: Instant, window: &mut Window, cx: &mut App) {
    if !cx.has_global::<Beat>() {
        cx.set_global(Beat { start: now, awaited: HashSet::new() });
    }
    let beat = cx.global_mut::<Beat>();
    let count = count_at(beat.start, due);
    let asked = (window.window_handle(), window.current_view(), count);
    if !beat.awaited.insert(asked) {
        return;
    }
    let wait = (beat.start + Duration::from_nanos(count * BEAT.as_nanos() as u64)).saturating_duration_since(now);
    // Not a task of the window: closed in between, it would leave its count behind.
    cx.spawn(async move |cx| {
        cx.background_executor().timer(wait).await;
        cx.update(|cx| {
            cx.global_mut::<Beat>().awaited.remove(&asked);
            let _ = asked.0.update(cx, |_, _, cx| cx.notify(asked.1));
        });
    })
    .detach();
}

impl Element for MovingImg {
    type RequestLayoutState = ();
    /// The image of the film to draw.
    type PrepaintState = usize;

    fn id(&self) -> Option<ElementId> {
        Some(self.id.clone())
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        let mut style = Style::default();
        style.refine(&self.style);
        (window.request_layout(style, [], cx), ())
    }

    fn prepaint(
        &mut self,
        id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        _bounds: Bounds<Pixels>,
        _layout: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) -> usize {
        let Some(id) = id.filter(|_| self.image.frame_count() > 1) else {
            return 0;
        };
        window.with_element_state(id, |film: Option<Film>, window| {
            // Another picture at the same place starts from its first image.
            let mut film = film.filter(|f| f.image == self.image.id).unwrap_or_else(|| Film::new(self.image.id));
            if window.is_window_active() && !cx.reduce_motion() {
                let now = cx.background_executor().now();
                let due = film.advance(now, &delays_of(&self.image));
                wake_at(due, now, window, cx);
            } else {
                film.since = None;
            }
            (film.frame, film)
        })
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _layout: &mut (),
        frame: &mut usize,
        window: &mut Window,
        _cx: &mut App,
    ) {
        if self.image.frame_count() == 0 {
            return;
        }
        let radii = Style::default().refined(self.style.clone()).corner_radii.to_pixels(window.rem_size());
        let within = self.object_fit.get_bounds(bounds, self.image.size(*frame));
        // What cannot be painted is left out, as `gpui::img` does.
        let _ = window.paint_image(bounds, within, radii, 0., self.image.clone(), *frame, false);
    }
}

#[cfg(test)]
#[path = "moving_tests.rs"]
mod tests;
