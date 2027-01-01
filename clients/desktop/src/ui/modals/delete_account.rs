//! Deleting one's account: what goes for good, why one leaves (when the server asks), the last button.
//! The button never waits for an answer, nor for the server to say whether it asks.

use gpui::{Context, FontWeight, Role, SharedString, Toggled, accesskit::Live, div, prelude::*, px};

use crate::{
    account::Goodbye,
    i18n::{Words, is_rtl},
    theme::{ThemeTokens, fsz},
    ui::{
        AsyncResult, ModalKind, RooftopApp,
        pieces::{
            button::{Kind, text_button},
            modal::{choice_chip, modal_box, modal_title},
        },
        styled_text_area,
        toast::ToastTone,
    },
};

/// The longest answer the server keeps.
const WHY_MAX: usize = 500;

/// The answers offered: what is sent, what is read.
fn reasons(w: Words) -> [(&'static str, &'static str); 5] {
    [
        ("friends", w.t("Mes amis n'y sont pas", "My friends aren't here")),
        ("bugs", w.t("Des bugs", "Bugs")),
        ("complicated", w.t("Trop compliqué", "Too complicated")),
        ("missing", w.t("Il manque une fonction", "A feature is missing")),
        ("trying", w.t("Je voulais juste essayer", "I was just trying it out")),
    ]
}

/// What someone who leaves says of it. It outlives the window: refused because one must sign in again first, nothing is lost.
#[derive(Debug, Default)]
pub(in crate::ui) struct Farewell {
    /// Whose answer it is: never shown to the next account.
    email: String,
    /// What the server asks; `None`, no question.
    pub(in crate::ui) asked: Option<Goodbye>,
    reasons: Vec<&'static str>,
    /// The server is deleting the account.
    pub(in crate::ui) running: bool,
    /// It is deleted, and the door says so.
    pub(in crate::ui) gone: bool,
}

impl Farewell {
    fn toggle(&mut self, code: &'static str) {
        match self.reasons.iter().position(|r| *r == code) {
            Some(at) => drop(self.reasons.remove(at)),
            None => self.reasons.push(code),
        }
    }

    /// What is sent with the deletion: nothing when the question was not on screen.
    fn answer(&self, typed: &str) -> (Vec<&'static str>, String) {
        if self.asked.is_none() {
            return Default::default();
        }
        (self.reasons.clone(), clip(typed.trim()).to_string())
    }

    /// Whether an email comes, said only to someone it could reach.
    fn note(&self, typed: &str, w: Words) -> Option<&'static str> {
        self.asked.filter(|asked| asked.mail)?;
        Some(if self.reasons.is_empty() && typed.trim().is_empty() {
            w.t(
                "Sans réponse, on t'enverra un seul email pour te demander pourquoi.",
                "If you don't answer, we'll send you one single email to ask why.",
            )
        } else {
            w.t("Merci. On ne t'enverra pas d'email.", "Thanks. We won't send you an email.")
        })
    }
}

fn clip(text: &str) -> &str {
    text.char_indices().nth(WHY_MAX).map_or(text, |(end, _)| &text[..end])
}

impl RooftopApp {
    pub fn open_delete_account(&mut self, cx: &mut Context<Self>) {
        if !self.goodbye.email.eq_ignore_ascii_case(&self.store.saved_email) {
            self.forget_goodbye(cx);
            self.goodbye.email = self.store.saved_email.clone();
        }
        self.active_modal = Some(ModalKind::DeleteAccount);
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.account_tx();
        tokio::spawn(async move {
            // Not read: what was asked of the same person before still holds, and so does their answer.
            if let Ok(info) = http.get_account(&lang).await
                && info.signed_in
            {
                let _ = tx.send(AsyncResult::GoodbyeRead(info.goodbye));
            }
        });
        cx.notify();
    }

    fn forget_goodbye(&mut self, cx: &mut Context<Self>) {
        self.goodbye = Default::default();
        self.goodbye_input.update(cx, |s, cx| s.emplace("", cx));
    }

    /// The field holds no more than the server keeps.
    pub(in crate::ui) fn goodbye_typed(&mut self, cx: &mut Context<Self>) {
        self.goodbye_input.update(cx, |s, cx| {
            let kept = clip(s.as_str());
            if kept.len() < s.as_str().len() {
                let kept = kept.to_string();
                s.emplace(&kept, cx);
            }
        });
        cx.notify();
    }

    fn delete_my_account(&mut self, cx: &mut Context<Self>) {
        if self.goodbye.running {
            return;
        }
        self.goodbye.running = true;
        let (reasons, why) = self.goodbye.answer(self.goodbye_input.read(cx).as_str());
        let answered = !reasons.is_empty() || !why.is_empty();
        let diag = answered.then(|| crate::diag::recent_error_lines(12, 1200));
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.async_tx.clone();
        tokio::spawn(async move {
            let res = http
                .delete_account_with_diag(&reasons, &why, diag.as_deref(), &lang)
                .await
                .map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::AccountDeleted { answered, res });
        });
        cx.notify();
    }

    pub(in crate::ui) fn on_account_deleted(&mut self, answered: bool, res: Result<(), String>, cx: &mut Context<Self>) {
        self.goodbye.running = false;
        let w = Words::new(self.store.lang);
        match res {
            // Someone else signed in while it was being deleted: nothing of theirs moves.
            Ok(()) if self.http.current_cookie().is_some() => {}
            Ok(()) => {
                if self.active_modal == Some(ModalKind::DeleteAccount) {
                    self.active_modal = None;
                }
                self.forget_goodbye(cx);
                let deleted_email = self.store.saved_email.clone();
                self.store.forget_recent_email(&deleted_email);
                self.email_input.update(cx, |s, cx| s.emplace("", cx));
                self.sign_out(cx);
                // The door shows what follows, and nothing said to the account before.
                self.toasts.clear();
                self.goodbye.gone = true;
                let thanks = answered.then(|| w.t("Merci pour ta réponse.", "Thanks for your answer.").to_string());
                self.push_toast_card(ToastTone::Success, "check", w.t("Ton compte est supprimé.", "Your account is deleted."), thanks);
            }
            // The server only deletes an account signed in to a short while ago.
            Err(e) if e == "stale" => {
                self.push_toast_card(ToastTone::Warn, "info", w.t("Session expirée : reconnecte-toi.", "Session expired: sign in again."), None);
            }
            Err(e) => {
                crate::diag::log(format!("account not deleted: {e}"));
                self.push_toast_card(
                    ToastTone::Error,
                    "ban",
                    w.t("Le compte ne répond pas, réessaie dans un instant.", "The account service does not answer, try again in a moment."),
                    None,
                );
            }
        }
    }
}

pub(super) fn render(app: &RooftopApp, max_w: f32, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> impl IntoElement + use<> {
    let w = Words::new(app.store.lang);
    let rtl = is_rtl(app.store.lang);
    let running = app.goodbye.running;
    let title = w.t("Supprimer ton compte", "Delete your account");
    modal_box(420., max_w, t)
        .id("delete-account")
        .role(Role::Dialog)
        .aria_modal(true)
        .aria_label(title)
        .when(rtl, |el| el.text_right())
        .child(modal_title("del-close", title, w, t, cx).when(rtl, |el| el.flex_row_reverse()))
        .child(div().text_size(fsz(12.5)).text_color(t.c(t.t2)).child(w.t(
            "Action irréversible : ton compte et toutes tes données seront définitivement supprimés.",
            "Irreversible action: your account and all your data will be permanently deleted.",
        )))
        .when(app.goodbye.asked.is_some(), |el| el.child(question(app, rtl, w, t, cx)))
        .child(
            div()
                .flex()
                .when(rtl, |el| el.flex_row_reverse())
                .justify_end()
                .gap(px(8.))
                .child(
                    text_button("del-cancel", Kind::Soft, w.t("Annuler", "Cancel"), t)
                        .aria_disabled(running)
                        .when(running, |b| b.opacity(0.45))
                        .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx))),
                )
                .child(
                    text_button("del-confirm", Kind::Danger, w.t("Confirmer la suppression", "Confirm deletion"), t)
                        .aria_disabled(running)
                        .when(running, |b| b.opacity(0.45))
                        .on_click(cx.listener(|this, _, _, cx| this.delete_my_account(cx))),
                ),
        )
}

fn question(app: &RooftopApp, rtl: bool, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> gpui::Div {
    let why = w.t("Pourquoi tu pars ?", "Why are you leaving?");
    let typed = app.goodbye_input.read(cx).as_str();
    let note = app.goodbye.note(typed, w);
    div()
        .flex()
        .flex_col()
        .gap(px(8.))
        .child(
            div()
                .flex()
                .when(rtl, |el| el.flex_row_reverse())
                .items_baseline()
                .gap(px(6.))
                .child(div().text_size(fsz(13.)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t1)).child(why))
                .child(div().text_size(fsz(11.5)).text_color(t.c(t.t3)).child(w.t("Facultatif", "Optional"))),
        )
        .child(
            div().flex().when(rtl, |el| el.flex_row_reverse()).flex_wrap().gap(px(7.)).children(reasons(w).map(|(code, word)| {
                let on = app.goodbye.reasons.contains(&code);
                choice_chip(SharedString::from(format!("del-why-{code}")), word, on, t)
                    .aria_toggled(if on { Toggled::True } else { Toggled::False })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.goodbye.toggle(code);
                        cx.notify();
                    }))
            })),
        )
        .child(
            styled_text_area(
                "del-why",
                app.goodbye_input.downgrade(),
                w.t("Dis-nous en une phrase…", "Tell us in a sentence…"),
                t.c(t.input_well),
                t.hairline_strong(),
                t.c(t.t1),
                t.c(t.t3),
            )
            .aria_label(why)
            .min_h(px(56.))
            .max_h(px(120.))
            .p_2()
            .rounded(px(10.)),
        )
        .children(note.map(|note| {
            div()
                .id("del-note")
                .role(Role::Status)
                .aria_live(Live::Polite)
                .aria_label(note)
                .text_size(fsz(12.))
                .text_color(t.c(t.t3))
                .child(note)
        }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::{EXTRA_LANGS, Lang, say_in};

    fn asked(mail: bool) -> Farewell {
        Farewell { asked: Some(Goodbye { mail }), ..Default::default() }
    }

    #[test]
    fn the_note_says_whether_an_email_comes() {
        let w = Words::new(Lang::Fr);
        let mut one = asked(true);
        let mail = one.note("", w).unwrap();
        assert!(mail.starts_with("Sans réponse"));
        assert_eq!(one.note(" \n ", w), Some(mail), "blanks are no answer");
        assert!(one.note("trop de bruit", w).unwrap().starts_with("Merci."));
        one.toggle("bugs");
        assert!(one.note("", w).unwrap().starts_with("Merci."));
        one.toggle("bugs");
        assert_eq!(one.note("", w), Some(mail), "taken back");
        // No email would come, or nothing is asked: nothing is said of it.
        assert_eq!(asked(false).note("x", w), None);
        assert_eq!(Farewell::default().note("", w), None);
    }

    #[test]
    fn an_answer_is_what_was_asked_and_no_longer_than_the_server_keeps() {
        let mut one = asked(true);
        assert_eq!(one.answer("  "), (vec![], String::new()));
        one.toggle("friends");
        one.toggle("trying");
        one.toggle("friends");
        assert_eq!(one.answer(" é "), (vec!["trying"], "é".into()));
        assert_eq!(one.answer(&"é".repeat(WHY_MAX + 1)).1.chars().count(), WHY_MAX);
        one.asked = None;
        assert_eq!(one.answer("typed before"), (vec![], String::new()));
    }

    #[test]
    fn every_word_is_there_in_every_language() {
        let w = Words::new(Lang::En);
        let mut words: Vec<&str> = reasons(w).iter().map(|(_, word)| *word).collect();
        let mut one = asked(true);
        words.push(one.note("", w).unwrap());
        one.toggle("bugs");
        words.push(one.note("", w).unwrap());
        words.extend(["Why are you leaving?", "Optional", "Tell us in a sentence…", "Your account is deleted.", "Thanks for your answer."]);
        words.extend(["Delete your account", "Confirm deletion", "Cancel", "Session expired: sign in again."]);
        for (code, _) in EXTRA_LANGS {
            for en in &words {
                // Two that are the same word there.
                assert!(say_in(code, en) != *en || [("pt", "Bugs"), ("de", "Optional")].contains(&(*code, *en)), "{code}: {en}");
            }
        }
    }
}
