//! What the person is writing and saying, until it is received.

use crate::{MOST_PICTURES, MOST_TEXT, Picture, clip, random_hex};
use std::collections::BTreeMap;

#[derive(Default, Debug)]
struct Sentence {
    words: String,
    over: bool,
    /// The person typed inside its words: they are theirs, and nothing more is written for it.
    theirs: bool,
}

/// One feedback being written. Its `id` is made once: sending it again never files it twice.
#[derive(Debug)]
pub struct Draft {
    id: String,
    said: String,
    /// Sentences whose final words are not in `said` yet, in the order they were said.
    live: BTreeMap<u64, Sentence>,
    /// Sentences whose panel closed before their final words came, and the words shown for them,
    /// which are in `said` now.
    late: BTreeMap<u64, String>,
    pictures: Vec<Picture>,
    /// The picture taken by itself when the panel opened, until the message is sent once.
    taken: Option<u64>,
    spoken: bool,
}

impl Default for Draft {
    fn default() -> Self {
        Self {
            id: random_hex(16),
            said: String::new(),
            live: BTreeMap::new(),
            late: BTreeMap::new(),
            pictures: Vec::new(),
            taken: None,
            spoken: false,
        }
    }
}

fn join(text: &mut String, words: &str) {
    if !words.is_empty() && !text.is_empty() && !text.ends_with(char::is_whitespace) {
        text.push(' ');
    }
    text.push_str(words);
}

impl Draft {
    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn pictures(&self) -> &[Picture] {
        &self.pictures
    }

    /// Some of it was dictated.
    pub fn spoken(&self) -> bool {
        self.spoken
    }

    /// The text to show, live words included.
    pub fn text(&self) -> String {
        let mut text = self.said.clone();
        for sentence in self.live.values() {
            join(&mut text, &sentence.words);
        }
        clip(&text, MOST_TEXT).to_owned()
    }

    /// Where the live words start in [`text`](Self::text), in bytes.
    pub fn live_from(&self) -> usize {
        self.said.len()
    }

    pub fn is_empty(&self) -> bool {
        self.text().trim().is_empty() && self.pictures.is_empty()
    }

    /// The person typed. Live words left untouched at the end stay live. Otherwise they are
    /// theirs now, and no answer may write them again.
    pub fn edit(&mut self, text: &str) {
        let shown = self.text();
        if text == shown {
            return;
        }
        let live = &shown[self.said.len()..];
        if !live.is_empty()
            && let Some(before) = text.strip_suffix(live)
        {
            clip(before, MOST_TEXT).clone_into(&mut self.said);
            return;
        }
        clip(text, MOST_TEXT).clone_into(&mut self.said);
        for sentence in self.live.values_mut() {
            sentence.theirs |= !sentence.words.is_empty();
            sentence.words.clear();
        }
    }

    /// The panel opens again on what it held. Sentences still waiting for their final words keep
    /// their place while the person types around them.
    pub fn reopen(&mut self) {
        for (turn, sentence) in std::mem::take(&mut self.live) {
            join(&mut self.said, &sentence.words);
            if !sentence.over && !sentence.theirs {
                self.late.insert(turn, sentence.words);
            }
        }
        self.said.truncate(clip(&self.said, MOST_TEXT).len());
    }

    /// The words so far of a sentence being said.
    pub fn live(&mut self, turn: u64, words: &str) {
        let sentence = self.live.entry(turn).or_default();
        if !sentence.over && !sentence.theirs && !words.is_empty() {
            sentence.words = words.to_owned();
            self.spoken = true;
        }
    }

    /// A sentence was said to its end: its place in the text is held until its words come.
    pub fn ended(&mut self, turn: u64) {
        self.live.entry(turn).or_default();
    }

    /// The final words of a sentence, or `None` when they never came: what was shown is kept.
    pub fn finish(&mut self, turn: u64, words: Option<&str>) {
        if let Some(shown) = self.late.remove(&turn) {
            return self.finish_late(&shown, words);
        }
        let Some(sentence) = self.live.get_mut(&turn) else {
            return;
        };
        if let Some(words) = words.filter(|_| !sentence.theirs) {
            words.clone_into(&mut sentence.words);
            self.spoken |= !words.is_empty();
        }
        sentence.over = true;
        self.settle();
    }

    /// In place of the words shown for it, or last when there were none. Nothing when the person
    /// changed them since.
    fn finish_late(&mut self, shown: &str, words: Option<&str>) {
        let Some(words) = words else {
            return;
        };
        if shown.is_empty() {
            join(&mut self.said, words);
        } else if let Some(at) = self.said.rfind(shown) {
            self.said.replace_range(at..at + shown.len(), words);
        } else {
            return;
        }
        self.spoken |= !words.is_empty();
        self.said.truncate(clip(&self.said, MOST_TEXT).len());
    }

    /// Moves to the text every sentence that waits for none before it.
    fn settle(&mut self) {
        while let Some(first) = self.live.first_entry().filter(|s| s.get().over) {
            join(&mut self.said, &first.remove().words);
            self.said.truncate(clip(&self.said, MOST_TEXT).len());
        }
    }

    /// No sentence waits for its words.
    pub fn settled(&self) -> bool {
        self.live.is_empty() && self.late.is_empty()
    }

    /// False when the feedback already holds all it can.
    pub fn add(&mut self, picture: Picture) -> bool {
        let room = self.pictures.len() < MOST_PICTURES;
        if room {
            self.pictures.push(picture);
        }
        room
    }

    /// The picture taken as the panel opens, when the message has none. One taken earlier for a
    /// message never started shows another moment: it goes, whether or not there is a new one.
    pub fn take(&mut self, picture: Option<Picture>) {
        let alone = self.pictures.len() == 1 && self.taken == Some(self.pictures[0].id());
        if alone && self.settled() && self.said.trim().is_empty() {
            self.pictures.clear();
        }
        if let Some(picture) = picture
            && self.pictures.is_empty()
        {
            self.taken = Some(picture.id());
            self.pictures.push(picture);
        }
    }

    /// Send was pressed: whatever it holds is now the message.
    pub fn leaves(&mut self) {
        self.taken = None;
    }

    pub fn remove(&mut self, picture: u64) {
        self.pictures.retain(|p| p.id() != picture);
    }
}
