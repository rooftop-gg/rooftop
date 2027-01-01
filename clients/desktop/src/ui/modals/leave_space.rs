//! The question before leaving a server.

use gpui::{Context, Role, div, prelude::*, px};

use crate::{
    i18n::Words,
    theme::{ThemeTokens, fsz},
    ui::{
        RooftopApp,
        pieces::{
            button::Kind,
            modal::{foot_button, modal_box, modal_title},
        },
    },
};

pub(super) fn render(
    app: &RooftopApp,
    slug: String,
    name: &str,
    max_w: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement + use<> {
    let w = Words::new(app.store.lang);
    let title = w.t("Quitter {0} ?", "Leave {0}?").replace("{0}", name);
    let back_by_invite = slug != "hub" && app.spaces.iter().any(|s| s.slug == slug && !s.is_public());
    let after = if back_by_invite {
        w.t(
            "Tu ne recevras plus ses notifications. Il faudra une invitation pour revenir.",
            "You'll stop getting its notifications. You'll need an invite to come back.",
        )
    } else {
        w.t(
            "Tu ne recevras plus ses notifications. Tu peux revenir quand tu veux.",
            "You'll stop getting its notifications. You can come back anytime.",
        )
    };
    let role = app.has_role_in_space(&slug).then(|| w.t("Tu perdras ton rôle.", "You'll lose your role."));
    let line = |id: &'static str, text: &'static str| {
        div().id(id).role(Role::Label).aria_label(text).text_size(fsz(13.)).text_color(t.c(t.t2)).child(text)
    };
    modal_box(400., max_w, t)
        .id("leave-space")
        .role(Role::Dialog)
        .aria_label(title.clone())
        .child(modal_title("leave-space-close", title, w, t, cx))
        .child(line("leave-space-after", after))
        .children(role.map(|text| line("leave-space-role", text)))
        .child(
            div()
                .flex()
                .gap(px(8.))
                .child(
                    foot_button("leave-space-no", Kind::Soft, w.t("Annuler", "Cancel"), t)
                        .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx))),
                )
                .child(foot_button("leave-space-yes", Kind::Danger, w.t("Quitter", "Leave"), t).on_click(cx.listener(
                    move |this, _, _, cx| {
                        this.close_active_modal(cx);
                        this.leave_space(&slug);
                    },
                ))),
        )
}
