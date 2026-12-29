//! The four calls of the API.

use crate::http::{Clock, Request, Response, Transport};
use crate::{Draft, clip};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, RwLock};
use std::time::Duration;

const MOST_LOGS: usize = 32_000;
const RETRY_AFTER: Duration = Duration::from_millis(600);
const RETRIES: usize = 4;
/// The languages our speech server knows.
const HEARS: &str = "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro ru sk sl es sv uk";
#[cfg(windows)]
const PLATFORM: &str = "windows";
#[cfg(target_os = "macos")]
const PLATFORM: &str = "mac";
#[cfg(not(any(windows, target_os = "macos")))]
const PLATFORM: &str = "linux";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// No word and no picture.
    Empty,
    /// The server said no: 400, 403, 404, 413, 429, and its reason.
    Refused(u16, String),
    /// No answer, or one that is not the API's.
    Unreachable(String),
}

/// What goes with a feedback. All of it is optional.
#[derive(Clone, Debug, Default)]
pub struct Context {
    /// The screen the person was on.
    pub view: String,
    pub name: String,
    pub email: String,
    /// The end of the app's log. Only its last 32 000 characters leave.
    pub logs: String,
}

/// A feedback sent from this device.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub text: String,
    /// See [`Words::status`](crate::Words::status).
    pub status: String,
    pub created_at: String,
    pub messages: Vec<Answer>,
}

/// A message under a feedback, from the team or from its author.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub from_team: bool,
    pub author: Option<String>,
    pub text: String,
    pub at: String,
}

#[derive(Deserialize)]
pub(crate) struct Mine {
    pub unread: usize,
    pub items: Vec<Item>,
}

/// What came back for some sound.
pub(crate) enum Speech {
    Words(String),
    /// 503: there is no dictation here.
    Off,
    /// Anything else: what is shown stays.
    Failed,
}

pub(crate) struct Api {
    pub base: String,
    pub key: String,
    pub speech_url: Option<String>,
    pub version: String,
    /// Two letters.
    pub language: RwLock<String>,
    pub transport: Arc<dyn Transport>,
    pub clock: Arc<dyn Clock>,
}

impl Api {
    fn language(&self) -> String {
        self.language
            .read()
            .map_or_else(|broken| broken.into_inner().clone(), |l| l.clone())
    }

    /// From a language tag: two letters, English when there are none.
    pub fn speak(&self, tag: &str) {
        let letters = tag.chars().take_while(char::is_ascii_alphabetic);
        let two = letters.take(2).collect::<String>().to_ascii_lowercase();
        let two = if two.len() == 2 { two } else { "en".into() };
        *self
            .language
            .write()
            .unwrap_or_else(|broken| broken.into_inner()) = two;
    }

    /// The app's client may fail in any way: the draft must not wait for it for ever.
    fn post(&self, request: Request) -> Result<Response, String> {
        catch_unwind(AssertUnwindSafe(|| self.transport.post(request)))
            .unwrap_or_else(|_| Err("the transport panicked".into()))
    }

    fn call<T: DeserializeOwned>(&self, path: &str, body: Value) -> Result<T, Error> {
        let answer = self
            .post(Request {
                url: format!("{}{path}", self.base),
                content_type: "application/json",
                body: body.to_string().into_bytes(),
                timeout: Duration::from_secs(60),
            })
            .map_err(Error::Unreachable)?;
        if !(200..300).contains(&answer.status) {
            let said = serde_json::from_slice::<Value>(&answer.body).unwrap_or_default();
            let why = said["error"].as_str().unwrap_or_default().to_owned();
            return Err(Error::Refused(answer.status, why));
        }
        serde_json::from_slice(&answer.body).map_err(|e| Error::Unreachable(e.to_string()))
    }

    /// The body is made apart from the request: the draft is behind a lock.
    pub fn feedback(&self, secret: &str, draft: &Draft, context: &Context) -> Value {
        // An address the server would refuse must not cost the person their words.
        let email = Some(context.email.trim())
            .filter(|e| e.contains('@') && !e.contains(char::is_whitespace) && e.len() <= 254);
        let skip = context.logs.chars().count().saturating_sub(MOST_LOGS);
        json!({
            "key": self.key,
            "id": draft.id(),
            "secret": secret,
            "text": draft.text(),
            "shots": draft.pictures().iter().map(|p| p.data_url()).collect::<Vec<_>>(),
            "spoken": draft.spoken(),
            "platform": PLATFORM,
            "version": clip(&self.version, 40),
            "view": clip(&context.view, 200),
            "language": self.language(),
            "name": clip(&context.name, 80),
            "email": email.unwrap_or_default(),
            "logs": context.logs.chars().skip(skip).collect::<String>(),
        })
    }

    /// Gives whether the server kept the words and none of the pictures: it had too many today.
    pub fn send(&self, feedback: Value) -> Result<bool, Error> {
        let had = feedback["shots"].as_array().is_some_and(|s| !s.is_empty());
        let answer = self.call::<Value>("/api/f", feedback)?;
        Ok(had && answer["pictures"] == 0)
    }

    pub fn mine(&self, secret: &str, seen: bool) -> Result<Mine, Error> {
        self.call(
            "/api/f/mine",
            json!({ "key": self.key, "secret": secret, "seen": seen }),
        )
    }

    pub fn reply(&self, secret: &str, id: &str, text: &str) -> Result<(), Error> {
        let text = clip(text.trim(), crate::MOST_TEXT);
        let body = json!({ "key": self.key, "secret": secret, "id": id, "text": text });
        self.call::<Value>("/api/f/reply", body).map(drop)
    }

    /// Our server, or the app's own, understands this language.
    pub fn hears(&self) -> bool {
        self.speech_url.is_some() || HEARS.split(' ').any(|known| known == self.language())
    }

    /// A busy server skips a live request, and is asked again for a finished sentence:
    /// that one is the feedback itself.
    pub fn speech(&self, wav: &[u8], live: bool) -> Speech {
        #[derive(Deserialize)]
        struct Said {
            text: String,
        }
        let ours = format!("{}/api/f/stt", self.base);
        let to = self.speech_url.as_ref().unwrap_or(&ours);
        let and = if to.contains('?') { '&' } else { '?' };
        let url = format!(
            "{to}{and}key={}&lang={}{}",
            self.key,
            self.language(),
            if live { "&live=1" } else { "" }
        );
        for again in 0..=RETRIES {
            if again > 0 {
                self.clock.sleep(RETRY_AFTER);
            }
            let answer = self.post(Request {
                url: url.clone(),
                content_type: "application/octet-stream",
                body: wav.to_vec(),
                // The server gives up on the words before that.
                timeout: Duration::from_secs(if live { 10 } else { 25 }),
            });
            return match answer {
                Ok(a) if a.status == 429 && !live => continue,
                Ok(a) if a.status == 503 => Speech::Off,
                Ok(a) if a.status == 200 => serde_json::from_slice::<Said>(&a.body)
                    .map_or(Speech::Failed, |s| Speech::Words(s.text.trim().to_owned())),
                _ => Speech::Failed,
            };
        }
        Speech::Failed
    }
}
