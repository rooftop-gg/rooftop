//! Webhooks: their list, their colours, their secrets.
use super::*;
use crate::ui::pieces::button::icon_button;

pub(super) fn parse_hook_hex(hex: &str, fallback: u32) -> u32 {
    let trimmed = hex.trim().trim_start_matches('#');
    if trimmed.len() == 6 {
        u32::from_str_radix(trimmed, 16).unwrap_or(fallback)
    } else {
        fallback
    }
}

/// Whoever manages them: create Discord/GitHub-compatible incoming webhooks, copy one-time secret URLs,
/// test with a live card, pause/resume, rotate secrets, or revoke.
pub(super) fn render_webhooks(
    app: &mut RooftopApp,
    ch: &Channel,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::AnyElement {
    const PALETTE: [(&str, u32); 8] = [
        ("#5B6CFA", 0x5B6CFA),
        ("#22C55E", 0x22C55E),
        ("#F59E0B", 0xF59E0B),
        ("#EF4444", 0xEF4444),
        ("#06B6D4", 0x06B6D4),
        ("#A855F7", 0xA855F7),
        ("#EC4899", 0xEC4899),
        ("#64748B", 0x64748B),
    ];
    let w = Words::new(app.store.lang);
    let mut col = part("Webhooks", Vec::new(), t);

    // One-time secret reveal box (shown strictly once after creation or rotation)
    if let Some(secret) = app.webhook_secret_reveal.clone().filter(|s| s.channel == ch.id) {
        let url_copy = secret.url.clone();
        let gh_copy = secret.github_url.clone();
        col = col.child(
            div()
                .id("rs-wh-secret-card")
                .p_3()
                .rounded(px(10.))
                .bg(t.ca(t.green, 0x16))
                .border_1()
                .border_color(t.ca(t.green, 0x66))
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .child(icon("lock", 13., t.c(t.green)))
                                .child(
                                    div()
                                        .text_xs()
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .child(if secret.rotated {
                                            w.t("Nouvelle URL secrète (ancien lien révoqué)", "New secret URL (old link revoked)")
                                        } else {
                                            w.t("URL secrète du webhook (affichée une seule fois)", "Webhook secret URL (shown once)")
                                        }),
                                ),
                        )
                        .child(
                            icon_button("rs-wh-secret-dismiss", 22., icon("x", 12., t.c(t.t2)), t.c(t.s3))
                                .role(gpui::Role::Button)
                                .aria_label(w.t("Fermer", "Close"))
                                .rounded(px(6.))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.webhook_secret_reveal = None;
                                    cx.notify();
                                })),
                        ),
                )
                .child(
                    div()
                        .px(px(8.))
                        .py(px(6.))
                        .rounded(px(7.))
                        .bg(t.c(t.s1))
                        .border_1()
                        .border_color(t.hairline())
                        .text_size(crate::theme::fsz(11.))
                        .text_color(t.c(t.t2))
                        .truncate()
                        .child(secret.url.clone()),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            soft_btn("rs-wh-copy-url", t)
                                .flex_1()
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    cx.write_to_clipboard(gpui::ClipboardItem::new_string(url_copy.clone()));
                                    this.play_ui_cue("tick");
                                    this.push_toast(Words::new(this.store.lang).t("URL webhook copiée.", "Webhook URL copied."));
                                    cx.notify();
                                }))
                                .child(icon("copy", 12., t.c(t.t1)))
                                .child(w.t("Copier l'URL", "Copy URL")),
                        )
                        .child(
                            soft_btn("rs-wh-copy-gh", t)
                                .flex_1()
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    cx.write_to_clipboard(gpui::ClipboardItem::new_string(gh_copy.clone()));
                                    this.play_ui_cue("tick");
                                    this.push_toast(Words::new(this.store.lang).t("URL GitHub (/github) copiée.", "GitHub URL (/github) copied."));
                                    cx.notify();
                                }))
                                .child(icon("link", 12., t.c(t.t1)))
                                .child(w.t("Copier (/github)", "Copy (/github)")),
                        ),
                ),
        );
    }

    // A new one's form, once unfolded.
    let adding = app.room_cfg_unfolded.contains("hook");
    let mut swatches = div().flex().items_center().gap(px(6.));
    for (idx, (_, hex)) in PALETTE.iter().enumerate() {
        let active = app.webhook_color_idx % PALETTE.len() == idx;
        swatches = swatches.child(
            div()
                .id(("rs-wh-color", idx))
                .w(px(18.))
                .h(px(18.))
                .rounded_full()
                .bg(rgb(*hex))
                .border_2()
                .border_color(if active { t.c(t.t1) } else { rgba(0) })
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.webhook_color_idx = idx;
                    cx.notify();
                })),
        );
    }
    let cid_create = ch.id.clone();
    let form = div()
            .px(px(14.))
            .pb_3()
            .flex()
            .flex_col()
            .gap_2()
            .child(div().text_xs().text_color(t.c(t.t3)).child(w.t(
                "Connecte GitHub, Cloudflare, tes builds ou tout service standard. Secrets hashés, aucune fuite d'IP, jamais de ping @everyone.",
                "Connect GitHub, Cloudflare, CI builds, or any Discord webhook tool. Hashed tokens, zero IP tracking, no @everyone blasts.",
            )))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        styled_text_input(
                            "rs-wh-name",
                            app.webhook_name_input.downgrade(),
                            w.t("Ex : Releases, GitHub, Cloudflare…", "e.g. Releases, GitHub, Cloudflare…"),
                            t.c(t.input_well),
                            t.c(t.border),
                            t.c(t.t1),
                            t.c(t.t3),
                        )
                        .flex_1()
                        .h(px(34.))
                        .py(px(8.))
                        .px_3()
                        .rounded(px(8.)),
                    )
                    .child(
                        div()
                            .id("rs-wh-create-btn")
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Créer", "Create"))
                            .flex_none()
                            .h(px(34.))
                            .px_3()
                            .rounded(px(8.))
                            .bg(t.c(t.accent))
                            .hover(|s| s.bg(t.c(t.accent_soft)))
                            .flex()
                            .items_center()
                            .gap(px(5.))
                            .text_xs()
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(on_fill())
                            .cursor_pointer()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.create_room_webhook(&cid_create, cx);
                            }))
                            .child(icon("plus", 13., on_fill()))
                            .child(w.t("Créer", "Create")),
                    ),
            )
            .child(
                styled_text_input(
                    "rs-wh-gh-secret",
                    app.webhook_gh_secret_input.downgrade(),
                    w.t("Secret HMAC GitHub (optionnel, 8-128 car.)", "GitHub HMAC secret (optional, 8-128 chars)"),
                    t.c(t.input_well),
                    t.c(t.border),
                    t.c(t.t1),
                    t.c(t.t3),
                )
                .w_full()
                .h(px(32.))
                .py(px(7.))
                .px_3()
                .rounded(px(8.)),
            )
            .child(swatches);

    // Existing webhooks list
    let hooks = app.room_webhooks.get(&ch.id).cloned().unwrap_or_default();
    let mut rows = Vec::new();
    for hook in hooks {
        let col_hex = parse_hook_hex(&hook.color, t.accent);
        let hook_av = app.resolve_webhook_avatar_state(hook.avatar.as_deref(), None);
        let has_avatar = hook.avatar.as_deref().is_some_and(|s| !s.is_empty());
        let hid_av = hook.id.clone();
        let cid_av = ch.id.clone();
        let hid_av_btn = hook.id.clone();
        let cid_av_btn = ch.id.clone();
        let hid_av_rm = hook.id.clone();
        let cid_av_rm = ch.id.clone();
        let hid_test = hook.id.clone();
        let cid_test = ch.id.clone();
        let hid_tog = hook.id.clone();
        let cid_tog = ch.id.clone();
        let next_en = !hook.enabled;
        let hid_rot = hook.id.clone();
        let cid_rot = ch.id.clone();
        let hid_del = hook.id.clone();
        let cid_del = ch.id.clone();
        let del_armed = app.webhook_delete_armed.as_deref() == Some(hook.id.as_str());
        let mut meta_parts = vec![format!("•••{}", hook.token_hint)];
        meta_parts.push(if hook.message_count == 1 {
            w.t("1 message", "1 message").to_string()
        } else {
            format!("{} messages", hook.message_count)
        });
        if hook.has_github_secret == Some(true) {
            meta_parts.push("HMAC".to_string());
        }
        let av_tile = div()
            .id(SharedString::from(format!("rs-wh-av-{}", hook.id)))
            .flex_none()
            .rounded(px(9.))
            .cursor_pointer()
            .hover(|s| s.opacity(0.9))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.upload_webhook_avatar(cid_av.clone(), hid_av.clone());
                cx.notify();
            }))
            .child(crate::ui::chrome::Avatar::webhook(hook_av, col_hex, "zap", 32.).render(t));
        let open = app.room_cfg_unfolded.contains(&format!("hook:{}", hook.id));
        let fold = format!("hook:{}", hook.id);
        let more = format!("{} : {}", hook.name, w.t("Plus d'options", "More options"));
        let state = if hook.enabled { w.t("Actif", "Active") } else { w.t("En pause", "Paused") };
        rows.push(
            div()
                .child(
                    line()
                        .child(av_tile)
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(13.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(t.c(t.t1))
                                        .truncate()
                                        .child(hook.name.clone()),
                                )
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(if hook.enabled { t.c(t.green) } else { t.c(t.t3) })
                                        .child(format!("{state} · {}", meta_parts.join(" · "))),
                                ),
                        )
                        .when(hook.enabled, |row| {
                            row.child(
                                soft_btn(format!("rs-wh-test-{}", hook.id), t)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.test_room_webhook(&cid_test, &hid_test);
                                        cx.notify();
                                    }))
                                    .child(w.t("Tester", "Test")),
                            )
                        })
                        .child(
                            icon_button(SharedString::from(format!("rs-wh-more-{}", hook.id)), 30., icon("more", 15., t.c(t.t2)), t.c(t.s3))
                                .role(gpui::Role::Button)
                                .aria_label(more)
                                .flex_none()
                                .rounded(px(8.))
                                .on_click(cx.listener(move |this, _, _, cx| this.unfold_room_setting(&fold, cx))),
                        ),
                )
                .when(open, |el| el.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .px(px(14.))
                        .pb_3()
                        .items_center()
                        .gap(px(6.))
                        .child(
                            soft_btn(format!("rs-wh-logo-{}", hook.id), t)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.upload_webhook_avatar(cid_av_btn.clone(), hid_av_btn.clone());
                                    cx.notify();
                                }))
                                .child(icon("image", 11.5, t.c(t.t1)))
                                .child(w.t("Logo", "Logo")),
                        )
                        .when(has_avatar, |row| {
                            row.child(
                                soft_btn(format!("rs-wh-logo-rm-{}", hook.id), t)
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.remove_webhook_avatar(&cid_av_rm, &hid_av_rm);
                                        cx.notify();
                                    }))
                                    .child(icon("x", 11.5, t.c(t.t2)))
                                    .child(w.t("Retirer le logo", "Remove logo")),
                            )
                        })
                        .child(
                            soft_btn(format!("rs-wh-toggle-{}", hook.id), t)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.toggle_room_webhook(&cid_tog, &hid_tog, next_en);
                                    cx.notify();
                                }))
                                .child(icon(if hook.enabled { "pause" } else { "play" }, 11.5, t.c(t.t1)))
                                .child(if hook.enabled {
                                    w.t("Pause", "Pause")
                                } else {
                                    w.t("Activer", "Resume")
                                }),
                        )
                        .child(
                            soft_btn(format!("rs-wh-rot-{}", hook.id), t)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.rotate_room_webhook(&cid_rot, &hid_rot);
                                    cx.notify();
                                }))
                                .child(icon("refresh-cw", 11.5, t.c(t.t1)))
                                .child(w.t("Régénérer", "Rotate")),
                        )
                        .child(
                            soft_btn(format!("rs-wh-del-{}", hook.id), t)
                                .when(del_armed, |b| b.bg(t.c(t.red)))
                                .text_color(if del_armed { on_fill() } else { t.c(t.red_hi) })
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    if this.webhook_delete_armed.as_deref() == Some(hid_del.as_str()) {
                                        this.delete_room_webhook(&cid_del, &hid_del);
                                    } else {
                                        this.webhook_delete_armed = Some(hid_del.clone());
                                    }
                                    cx.notify();
                                }))
                                .child(icon("trash-2", 11.5, if del_armed { on_fill() } else { t.c(t.red_hi) }))
                                .child(if del_armed {
                                    w.t("Confirmer", "Confirm")
                                } else {
                                    w.t("Supprimer", "Delete")
                                }),
                        ),
                ))
                .into_any_element(),
        );
    }
    rows.push(
        div()
            .child(
                line()
                    .id("rs-wh-new")
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Nouveau webhook", "New webhook"))
                    .cursor_pointer()
                    .hover(|s| s.bg(t.c(t.s3)))
                    .on_click(cx.listener(|this, _, _, cx| this.unfold_room_setting("hook", cx)))
                    .child(icon("plus", 14., t.c(t.accent_soft)))
                    .child(
                        div()
                            .flex_1()
                            .text_size(crate::theme::fsz(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.accent_soft))
                            .child(w.t("Nouveau webhook", "New webhook")),
                    ),
            )
            .when(adding, |el| el.child(form))
            .into_any_element(),
    );
    col.child(lines(rows, t)).into_any_element()
}
