//! What the crate needs from outside: a way to post, and the time.

use std::time::{Duration, Instant};

/// One POST. No cookie, no session, no header but the content type.
#[derive(Clone, Debug)]
pub struct Request {
    pub url: String,
    pub content_type: &'static str,
    pub body: Vec<u8>,
    /// Give up after this long: an answer that never comes would hold the draft.
    pub timeout: Duration,
}

#[derive(Clone, Debug)]
pub struct Response {
    pub status: u16,
    pub body: Vec<u8>,
}

/// The app's own HTTP client, if it has one. Called from this crate's threads, so it may block.
/// Any status is an `Ok`; `Err` is for a request that got no answer.
pub trait Transport: Send + Sync + 'static {
    fn post(&self, request: Request) -> Result<Response, String>;
}

/// The time, so that tests own it.
pub trait Clock: Send + Sync + 'static {
    /// Time since any fixed moment. Never goes back.
    fn now(&self) -> Duration;
    fn sleep(&self, time: Duration);
}

pub struct SystemClock(Instant);

impl Default for SystemClock {
    fn default() -> Self {
        Self(Instant::now())
    }
}

impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.0.elapsed()
    }
    fn sleep(&self, time: Duration) {
        std::thread::sleep(time);
    }
}

/// The transport this crate brings: ureq over rustls.
#[cfg(feature = "http")]
pub struct Http(ureq::Agent);

#[cfg(feature = "http")]
impl Default for Http {
    fn default() -> Self {
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .user_agent(concat!("zenhook-feedback/", env!("CARGO_PKG_VERSION")))
            .build();
        Self(config.into())
    }
}

#[cfg(feature = "http")]
impl Transport for Http {
    fn post(&self, request: Request) -> Result<Response, String> {
        let mut answer = self
            .0
            .post(&request.url)
            .config()
            .timeout_global(Some(request.timeout))
            .build()
            .content_type(request.content_type)
            .send(&request.body[..])
            .map_err(|e| e.to_string())?;
        Ok(Response {
            status: answer.status().as_u16(),
            body: answer.body_mut().read_to_vec().map_err(|e| e.to_string())?,
        })
    }
}
