use super::*;

#[test]
fn parses_and_formats_discord_timestamps() {
    let tokens = parse_timestamps("RDV <t:1735689600:R> ou <t:1735689600> (<t:bad:R>)");
    assert_eq!(tokens.len(), 2);
    assert_eq!(tokens[0].unix, 1735689600);
    assert_eq!(tokens[0].style, 'R');
    assert_eq!(tokens[1].unix, 1735689600);
    assert_eq!(tokens[1].style, 'f');
    assert_eq!(format_timestamp(1735689600, 'R', true, 1735689600), "à l'instant");
    assert_eq!(format_timestamp(1735689600, 'R', false, 1735689600), "just now");
    assert_eq!(format_timestamp(1735689600 + 7200, 'R', true, 1735689600), "dans 2 heures");
    assert_eq!(format_timestamp(1735689600 - 180, 'R', false, 1735689600), "3 minutes ago");
    assert!(!format_timestamp_full(1735689600, true).is_empty());
}

#[test]
fn the_same_cases_as_the_browser() {
    let cases: Vec<(String, String)> = serde_json::from_str(include_str!("../../../../../../shared/format.cases.json")).unwrap();
    assert!(cases.len() > 20);
    for (text, want) in cases {
        assert_eq!(markup(&format(&text)), want, "« {text} »");
    }
}

#[test]
fn shown_words_lose_their_signs_and_keep_their_looks() {
    let (text, looks) = shown(&format("**gras** et `code`\n> cité"));
    assert_eq!(text, "gras et code\n▎ cité");
    assert!(looks.contains(&(0..4, Look::Mark(Mark::Bold))));
    assert!(looks.contains(&(8..12, Look::Code)));
    assert!(looks.iter().any(|(r, look)| *look == Look::Quote && &text[r.clone()] == "▎ cité"));
    assert!(!has_format("salut tout le monde"));
}

#[test]
fn a_style_frame_goes_around_the_blocks_of_words_only() {
    let ends = |text: &str| word_block_ends(&format(text));
    // A numbered list alone is one block: the frame opens and closes on it.
    assert_eq!(ends("1. Comment faire venir du monde ?"), (Some(0), Some(0)));
    assert_eq!(ends("1. un\n2. deux\n3. trois"), (Some(0), Some(0)));
    // Words, a list, a quote: from the first block to the last.
    let mixed = format("Intro\n- a\n- b\n> cité");
    assert!(mixed.len() >= 3, "{mixed:?}");
    assert_eq!(word_block_ends(&mixed), (Some(0), Some(mixed.len() - 1)));
    // A code block keeps its own look: the frame stays on the words around it.
    let code = format("```\nlet a = 1;\n```\n# Titre");
    let first_words = code.iter().position(|b| !matches!(b, Block::CodeBlock { .. }));
    assert!(first_words.is_some_and(|i| i > 0), "{code:?}");
    assert_eq!(word_block_ends(&code), (first_words, Some(code.len() - 1)));
    // Only code: no frame at all.
    assert_eq!(ends("```\ncode\n```"), (None, None));
    // An empty quote holds no words.
    let quote = format("Salut\n>");
    if quote.len() > 1 {
        assert_eq!(word_block_ends(&quote), (Some(0), Some(0)), "{quote:?}");
    }
}

#[test]
fn headings_subtext_lists_underline_and_multiline_quotes() {
    assert!(has_format("# Titre"));
    assert!(has_format("-# Note"));
    assert!(has_format("- item"));
    assert!(has_format("1. item"));
    assert!(!has_format("2026 est une bonne année"));

    let blocks = format("# Titre\n## Sous-titre\n-# petit texte\n- un\n  - deux\n1. premier\n2. deuxième\n>>> ligne 1\nligne 2");
    assert!(has_rich_blocks(&blocks));
    assert_eq!(
        markup(&blocks),
        "<h1>Titre</h1>\n<h2>Sous-titre</h2>\n<subtext>petit texte</subtext>\n<ul><li>un</li><li indent=\"1\">deux</li></ul>\n<ol><li marker=\"1.\">premier</li><li marker=\"2.\">deuxième</li></ol>\n<quote>ligne 1\nligne 2</quote>"
    );
}

#[test]
fn code_syntax_highlighting_detects_tokens() {
    let src = "fn main() {\n    let x = 42; // hello\n    let s = \"world\";\n}";
    let tokens = highlight_code(src, Some("rs"));
    assert!(tokens.iter().any(|(r, k)| *k == CodeTokenKind::Keyword && &src[r.clone()] == "fn"));
    assert!(tokens.iter().any(|(r, k)| *k == CodeTokenKind::Keyword && &src[r.clone()] == "let"));
    assert!(tokens.iter().any(|(r, k)| *k == CodeTokenKind::Number && &src[r.clone()] == "42"));
    assert!(tokens.iter().any(|(r, k)| *k == CodeTokenKind::Comment && &src[r.clone()] == "// hello"));
    assert!(tokens.iter().any(|(r, k)| *k == CodeTokenKind::String && &src[r.clone()] == "\"world\""));
}

#[test]
fn html_to_markdown_preserves_structured_lists_and_paragraphs() {
    let html = r#"
            <p>Voici le plan pour cette semaine :</p>
            <ol>
              <li>
                <strong>Phase 1</strong> : <em>préparation</em>
                <ul>
                  <li>Vérifier les <code>logs</code></li>
                  <li>Mettre à jour la doc</li>
                </ul>
              </li>
              <li><strong>Phase 2</strong> : déploiement</li>
            </ol>
            <p>En résumé, tout est prêt !</p>
        "#;
    let md = html_to_markdown(html).expect("should detect rich structure");
    assert_eq!(
        md,
        "Voici le plan pour cette semaine :\n\n1. **Phase 1** : *préparation*\n  - Vérifier les `logs`\n  - Mettre à jour la doc\n2. **Phase 2** : déploiement\n\nEn résumé, tout est prêt !"
    );

    // Verify Rooftop's own parser renders nested bullets with ◦
    let (shown_txt, _) = shown(&format(&md));
    assert!(shown_txt.contains("  ◦ Vérifier les logs"));
}

#[test]
fn html_to_markdown_handles_cf_html_wrapper_and_entities() {
    let cf = "Version:0.9\r\nStartHTML:00000097\r\nEndHTML:00000240\r\nStartFragment:00000131\r\nEndFragment:00000204\r\n<html><head><style>body{color:red}</style></head><body><!--StartFragment--><p>Tom &amp; Jerry &mdash; <b>&quot;hello&quot;</b> &lt;3 &#x2764; &#39;ok&#39;</p><!--EndFragment--></body></html>";
    let md = html_to_markdown(cf).expect("CF_HTML with <b> should convert");
    assert_eq!(md, "Tom & Jerry — **\"hello\"** <3 ❤ 'ok'");
}

#[test]
fn html_to_markdown_code_blocks_quotes_headings_links_and_styles() {
    let html = r#"
            <h1>Titre principal</h1>
            <h2>Sous-titre</h2>
            <blockquote><p>Citation importante</p><p>Deuxième ligne</p></blockquote>
            <pre><code class="language-rust">
fn main() {
    println!("hi");
}
</code></pre>
            <p>Voir <a href="https://rooftop.gg/docs?a=1&amp;b=2">la doc</a> ou <a href="https://rooftop.gg/">https://rooftop.gg</a> et <span style="font-weight: 700;">gras CSS</span> + <span style="font-style: italic;">italique CSS</span> + <del>barré</del>.</p>
        "#;
    let md = html_to_markdown(html).expect("rich html");
    assert_eq!(
        md,
        "# Titre principal\n\n## Sous-titre\n\n> Citation importante\n>\n> Deuxième ligne\n\n```rust\nfn main() {\n    println!(\"hi\");\n}\n```\n\nVoir [la doc](https://rooftop.gg/docs?a=1&b=2) ou https://rooftop.gg/ et **gras CSS** + *italique CSS* + ~~barré~~."
    );
}

#[test]
fn html_to_markdown_returns_none_for_plain_or_vscode_snippets() {
    let vscode = r#"<meta charset='utf-8'><div style="color: #d4d4d4;background-color: #1e1e1e;font-family: 'Droid Sans Mono', 'monospace', monospace;font-weight: normal;font-size: 14px;line-height: 19px;white-space: pre;"><div><span style="color: #569cd6; font-weight: bold;">const</span><span style="color: #d4d4d4;"> x = </span><span style="color: #b5cea8;">42</span>;</div></div>"#;
    assert_eq!(html_to_markdown(vscode), None);

    let plain_span = "<meta charset=\"utf-8\"><span>Just plain text</span>";
    assert_eq!(html_to_markdown(plain_span), None);

    // Google Docs wraps plain text in <b style="font-weight:normal;">
    let gdocs_plain = r#"<b style="font-weight:normal;" id="docs-internal-guid-123"><p>Single plain paragraph</p></b>"#;
    assert_eq!(html_to_markdown(gdocs_plain), None);

    // Multi-paragraph <p> IS rich (preserves paragraph spacing)
    let multi_p = "<p>Premier paragraphe</p><p>Deuxième paragraphe</p>";
    assert_eq!(
        html_to_markdown(multi_p).as_deref(),
        Some("Premier paragraphe\n\nDeuxième paragraphe")
    );
}

#[test]
fn voice_timer_formats_and_clamps_clock_skew() {
    assert_eq!(format_voice_duration_ms(0), "00:00");
    assert_eq!(format_voice_duration_ms(59_000), "00:59");
    assert_eq!(format_voice_duration_ms(60_000), "01:00");
    assert_eq!(format_voice_duration_ms(3_599_000), "59:59");
    assert_eq!(format_voice_duration_ms(3_600_000), "1:00:00");
    assert_eq!(format_voice_duration_ms((12 * 3600 + 34 * 60 + 56) * 1000), "12:34:56");

    let now = 1_750_000_000_000u64;
    assert_eq!(format_voice_timer(None, now), None);
    assert_eq!(format_voice_timer(Some(0), now), None);
    assert_eq!(format_voice_timer(Some(now + 2_000), now).as_deref(), Some("00:00"));
    assert_eq!(format_voice_timer(Some(now - 95_000), now).as_deref(), Some("01:35"));

    let answered_at = now + 18_000;
    assert_eq!(
        resolve_voice_timer_start(Some(now - 60_000), Some(now)),
        Some(now - 60_000)
    );
    assert_eq!(
        resolve_voice_timer_start(Some(answered_at), Some(now)),
        Some(answered_at)
    );
    assert_eq!(resolve_voice_timer_start(None, Some(now)), Some(now));
    assert_eq!(resolve_voice_timer_start(Some(0), Some(now)), Some(now));
    assert_eq!(resolve_voice_timer_start(None, None), None);
}
