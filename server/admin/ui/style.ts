/** How the admin page looks: the app's surfaces, buttons and rows. */
export const STYLE = `* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--s0); color: var(--t1); font: 14px/1.45 var(--body); -webkit-text-size-adjust: 100%; }
input, select, button, textarea { -webkit-appearance: none; appearance: none; font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--accent-soft); outline-offset: 1px; }
::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--t3) 42%, transparent); border-radius: 999px; }
::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, var(--t2) 68%, transparent); }
.ico { width: 16px; height: 16px; flex: none; }
h2, h3 { font-family: var(--body); }
.shell { display: grid; grid-template-columns: 232px minmax(0, 1fr); height: 100vh; height: 100dvh; overflow: hidden; }

.rail { background: var(--s1); border-inline-end: 1px solid var(--hairline); padding: 14px 10px 12px; display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
.brand { display: flex; align-items: center; gap: 10px; padding: 2px 8px 12px; min-width: 0; flex-shrink: 0; }
.brand-logo { width: 30px; height: 30px; border-radius: 8px; flex: none; }
.brand-name { flex: 1; font-weight: 600; font-size: 16px; letter-spacing: -.014em; }
.badge-app { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; color: var(--accent-soft); background: color-mix(in srgb, var(--accent) 20%, transparent); }
.nav-links { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 2px; }
.nav-btn { position: relative; display: flex; align-items: center; gap: 10px; flex-shrink: 0; width: 100%; height: 36px; padding: 0 10px; border: 0; border-radius: 8px; background: none; color: var(--t2); font-weight: 500; text-align: start; cursor: pointer; white-space: nowrap; transition: background-color .12s, color .12s; }
.nav-btn .ico { width: 18px; height: 18px; color: var(--t3); }
.nav-btn:hover { background: var(--s2); color: var(--t1); }
.nav-btn.active { background: var(--chosen); color: var(--t1); font-weight: 600; }
.nav-btn.active .ico { color: var(--accent-soft); }
.nav-count { margin-inline-start: auto; min-width: 20px; padding: 1px 6px; border-radius: 999px; background: var(--red); color: #fff; font-size: 12px; font-weight: 600; text-align: center; font-variant-numeric: tabular-nums; }
.nav-count.soft { background: var(--s4); color: var(--t1); }
.nav-btn.active .nav-count.soft { background: var(--accent); color: var(--accent-ink); }
.nav-count:empty { display: none; }
[hidden] { display: none !important; }
.bar { display: none; }
#menu-fold { width: 28px; height: 28px; background: none; }
#menu-fold:hover { background: var(--s2); }
.rail-foot { flex-shrink: 0; padding: 10px 6px 0; border-top: 1px solid var(--hairline); display: flex; flex-direction: column; gap: 8px; }
.rail-foot-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.rail-foot-row .user-cell { flex: 1; min-width: 0; }
.rail-foot-row .user-meta { min-width: 0; overflow: hidden; }
.rail-foot-row .user-meta strong, .rail-foot-row .user-meta span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.back { flex: none; width: 30px; height: 30px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; color: var(--t2); text-decoration: none; transition: background-color .12s, color .12s; }
.back:hover { background: var(--s2); color: var(--t1); }
.dd-lang { flex: none; }
.dd-lang .dd-btn { width: 30px; min-height: 30px; height: 30px; padding: 0; justify-content: center; border-color: transparent; background: none; border-radius: 8px; box-shadow: none; }
.dd-lang .dd-btn:hover:not(:disabled), .dd-lang.open .dd-btn { background: var(--s2); border-color: transparent; box-shadow: none; color: var(--t1); }
.dd-lang .dd-btn .dd-ico { color: var(--t2); }
.dd-lang .dd-btn:hover .dd-ico, .dd-lang.open .dd-ico { color: var(--t1); }
.dd-lang .dd-label, .dd-lang .dd-chev, .dd-lang .dd-clear, .dd-lang .dd-pill-count { display: none; }
.subtabs { flex-shrink: 0; margin-bottom: 14px; display: flex; }
.subtabs .chips { width: fit-content; max-width: 100%; }
.subtabs .chip { display: inline-flex; align-items: center; gap: 6px; }
.subtabs .chip .ico { width: 15px; height: 15px; color: var(--t3); }
.subtabs .chip.active .ico { color: var(--accent-soft); }
.sub-count { min-width: 18px; padding: 0 5px; border-radius: 999px; background: var(--red); color: #fff; font-size: 11px; font-weight: 600; line-height: 17px; text-align: center; font-variant-numeric: tabular-nums; }
.sub-count.soft { background: var(--s4); color: var(--t1); }
.sub-count:empty { display: none; }

.main { padding: 20px 24px; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.top { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; flex-wrap: wrap; flex-shrink: 0; min-height: 36px; }
.top h1 { margin: 0; font: 600 20px/1.2 var(--body); letter-spacing: -.02em; }
.top-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.panel { display: none; flex: 1; min-height: 0; flex-direction: column; overflow: hidden; }
.panel.active { display: flex; }
.muted { color: var(--t3); font-size: 13px; }
.mono { font-family: var(--mono); font-size: 12px; }
.empty { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 48px 20px; color: var(--t3); text-align: center; }
.empty .ico { width: 28px; height: 28px; opacity: .7; }

.kpis { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; flex-shrink: 0; }
.kpi { min-width: 0; padding: 12px 14px; border-radius: 12px; background: var(--s1); border: 1px solid var(--hairline); }
.kpi-label { display: flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 500; color: var(--t2); }
.kpi-label .ico { color: var(--t3); }
.kpi-val { margin-top: 4px; font-size: 24px; line-height: 1.2; font-weight: 600; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.kpi-val small { margin-inline-start: 6px; font-size: 13px; font-weight: 500; letter-spacing: 0; color: var(--t3); }
.kpi-val.warn { color: var(--amber); }
.kpi-val.danger { color: var(--red-hi); }
.kpi-val.accent, .kpi-val.violet { color: var(--accent-soft); }
.kpi-val.live { color: var(--green); }
.kpi-def { margin-top: 6px; font-size: 13px; line-height: 1.4; color: var(--t3); }

.toolbar { display: flex; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; align-items: center; flex-shrink: 0; }
.toolbar:empty { display: none; }
.input, .select, textarea { background: var(--s2); border: 1px solid var(--hairline); border-radius: 8px; min-height: 36px; padding: 7px 12px; }
.input::placeholder, textarea::placeholder { color: var(--t3); }
.input:focus, .select:focus, textarea:focus { outline: 0; border-color: var(--accent-soft); }
.input { min-width: 0; flex: 1; }
.select { padding-inline-end: 32px; cursor: pointer; background-image: linear-gradient(45deg, transparent 50%, var(--t3) 50%), linear-gradient(135deg, var(--t3) 50%, transparent 50%); background-position: right 16px center, right 11px center; background-size: 5px 5px; background-repeat: no-repeat; }
[dir="rtl"] .select { background-position: left 11px center, left 16px center; }
.search { position: relative; flex: 1 1 240px; max-width: 420px; display: flex; align-items: center; }
.search > .ico { position: absolute; inset-inline-start: 11px; top: 50%; transform: translateY(-50%); width: 15px; height: 15px; color: var(--t3); pointer-events: none; transition: color .12s; }
.search .input { padding-inline-start: 34px; padding-inline-end: 34px; background: var(--s1); border: 1px solid var(--hairline-strong); border-radius: 10px; transition: border-color .14s, box-shadow .14s, background-color .14s; }
.search .input:hover { border-color: color-mix(in srgb, var(--t2) 34%, transparent); background: var(--s2); }
.search .input:focus { background: var(--s1); border-color: var(--accent-soft); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent); }
.search:focus-within > .ico { color: var(--accent-soft); }
.search-clear { position: absolute; inset-inline-end: 6px; top: 50%; transform: translateY(-50%); width: 24px; height: 24px; padding: 0; border: 0; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center; background: none; color: var(--t3); cursor: pointer; transition: background-color .12s, color .12s; }
.search-clear:hover { background: var(--s3); color: var(--t1); }
.search-clear .ico { width: 14px; height: 14px; }
.search-kbd { position: absolute; inset-inline-end: 9px; top: 50%; transform: translateY(-50%); min-width: 20px; height: 20px; padding: 0 5px; border-radius: 5px; border: 1px solid var(--hairline-strong); background: var(--s2); color: var(--t3); font: 600 11px/18px var(--mono); text-align: center; pointer-events: none; }
.input[type=search]::-webkit-search-cancel-button { display: none; }

.dd { position: relative; display: inline-flex; }
.dd-btn { display: inline-flex; align-items: center; gap: 7px; max-width: 230px; min-height: 34px; padding: 0 10px; border: 1px solid var(--hairline-strong); border-radius: 10px; background: var(--s1); color: var(--t1); font-size: 13px; font-weight: 500; cursor: pointer; white-space: nowrap; transition: background-color .12s, border-color .12s, box-shadow .12s; }
.dd-btn:hover:not(:disabled) { background: var(--s2); border-color: color-mix(in srgb, var(--t2) 34%, transparent); }
.dd.open .dd-btn { background: var(--s2); border-color: var(--accent-soft); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
.dd-btn.on { border-color: color-mix(in srgb, var(--accent-soft) 70%, transparent); background: color-mix(in srgb, var(--accent) 14%, var(--s1)); }
.dd-btn.dd-compact { min-height: 32px; padding: 0 9px; }
.dd-btn:disabled { opacity: .5; cursor: not-allowed; }
.dd-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dd-ico { display: inline-flex; align-items: center; justify-content: center; flex: none; color: var(--t3); }
.dd-ico .ico { width: 15px; height: 15px; }
.dd-ico.ban { color: var(--red-hi); }
.dd-ico.shadow { color: var(--amber); }
.dd-ico.role { color: var(--accent-soft); }
.dd-ico.ok { color: var(--green); }
.dd-btn.on .dd-ico:not(.ban):not(.shadow):not(.role):not(.ok) { color: var(--accent-soft); }
.dd-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--t3); }
.dd-dot.todo { background: var(--accent-soft); }
.dd-dot.in_progress { background: var(--amber); }
.dd-dot.blocked { background: var(--accent-soft); box-shadow: inset 0 0 0 2px var(--s1); }
.dd-dot.pending_release, .dd-dot.done { background: var(--green); }
.dd-badge { flex: none; padding: 1px 6px; border-radius: 5px; font-size: 11px; font-weight: 700; line-height: 1.4; background: var(--s3); color: var(--t2); }
.dd-badge.ban { color: var(--red-hi); background: color-mix(in srgb, var(--red) 20%, transparent); }
.dd-badge.shadow { color: var(--amber); background: color-mix(in srgb, var(--amber) 16%, transparent); }
.dd-pill-count { padding: 1px 6px; border-radius: 999px; background: color-mix(in srgb, var(--accent) 26%, transparent); color: var(--accent-soft); font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
.dd-clear { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 5px; color: var(--t2); transition: background-color .12s, color .12s; }
.dd-clear:hover { background: var(--s4); color: var(--t1); }
.dd-clear .ico { width: 12px; height: 12px; }
.dd-chev { display: inline-flex; align-items: center; margin-inline-start: auto; color: var(--t3); transition: transform .15s ease; }
.dd-chev .ico { width: 14px; height: 14px; }
.dd.open .dd-chev { transform: rotate(180deg); color: var(--t1); }

.dd-menu { position: fixed; z-index: 80; display: flex; flex-direction: column; max-height: min(360px, 65vh); padding: 6px; border-radius: 12px; background: var(--s2); border: 1px solid var(--hairline-strong); box-shadow: 0 20px 56px rgb(0 0 0 / .68), 0 0 0 1px rgb(255 255 255 / .05) inset; animation: dd-pop .11s cubic-bezier(.16, 1, .3, 1); }
@keyframes dd-pop { from { opacity: 0; transform: translateY(-4px) scale(.98); } to { opacity: 1; transform: none; } }
.dd-search { position: relative; display: flex; align-items: center; margin: 0 0 6px; }
.dd-search .ico { position: absolute; inset-inline-start: 9px; width: 14px; height: 14px; color: var(--t3); pointer-events: none; }
.dd-search-in { width: 100%; height: 32px; padding-block: 0; padding-inline: 30px 10px; border: 1px solid var(--hairline); border-radius: 8px; background: var(--s1); color: var(--t1); font-size: 13px; }
.dd-search-in:focus { outline: 0; border-color: var(--accent-soft); }
.dd-list { overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.dd-opt { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 34px; padding: 6px 9px; border: 0; border-radius: 8px; background: none; color: var(--t1); font-size: 13px; font-weight: 500; text-align: start; cursor: pointer; transition: background-color .08s, color .08s; }
.dd-opt.is-active, .dd-opt:hover { background: var(--s3); }
.dd-opt.is-selected { background: color-mix(in srgb, var(--accent) 18%, var(--s2)); color: var(--t1); font-weight: 600; }
.dd-opt.is-reset { color: var(--t2); border-bottom: 1px solid var(--hairline); border-radius: 8px 8px 4px 4px; margin-bottom: 3px; }
.dd-opt-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.dd-opt-text > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-opt-hint { font-size: 11px; color: var(--t3); font-weight: 400; }
.dd-count { padding: 1px 6px; border-radius: 999px; background: var(--s3); color: var(--t2); font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
.dd-opt.is-selected .dd-count { background: color-mix(in srgb, var(--accent) 28%, transparent); color: var(--accent-soft); }
.dd-check { display: inline-flex; color: var(--accent-soft); }
.dd-check .ico { width: 14px; height: 14px; }
.dd-empty { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 18px 10px; color: var(--t3); font-size: 13px; }
.dd-empty .ico { width: 15px; height: 15px; }

@keyframes skel-shimmer { 0% { background-position: 100% 0; } 100% { background-position: -100% 0; } }
.skel { display: inline-block; border-radius: 6px; background: linear-gradient(90deg, rgb(255 255 255 / .05) 25%, rgb(255 255 255 / .12) 50%, rgb(255 255 255 / .05) 75%); background-size: 220% 100%; animation: skel-shimmer 1.35s ease-in-out infinite; }
.skel-line { display: block; height: 12px; border-radius: 6px; }
.skel-line.xs { height: 10px; }
.skel-pill { width: 54px; height: 18px; border-radius: 999px; }
.skel-pill.sm { width: 38px; }
.skel-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.skel-ava { width: 20px; height: 20px; border-radius: 50%; flex: none; }
.skel-ava.lg { width: 28px; height: 28px; }
.skel-board { flex: 1; display: flex; gap: 10px; min-width: 0; }
.skel-lane { pointer-events: none; }
.skel-card { display: grid; gap: 9px; padding: 12px 10px; border-radius: 10px; background: var(--s2); border: 1px solid var(--hairline); }
.skel-pills { display: flex; gap: 6px; }
.skel-foot { display: flex; align-items: center; gap: 8px; margin-top: 2px; }
.skel-stack { display: grid; gap: 10px; }
.skel-fb { display: grid; gap: 10px; padding: 16px; border-radius: 12px; background: var(--s1); border: 1px solid var(--hairline); }
.skel-row td { pointer-events: none; }
.work-bar { position: relative; }
.work-bar.is-loading::after { content: ''; position: absolute; left: 0; right: 0; bottom: -6px; height: 2px; border-radius: 999px; background: linear-gradient(90deg, transparent 0%, var(--accent-soft) 50%, transparent 100%); background-size: 200% 100%; animation: skel-shimmer 1.1s linear infinite; pointer-events: none; }
.chips { display: flex; gap: 2px; flex-wrap: wrap; padding: 3px; border-radius: 10px; background: rgb(255 255 255 / .055); }
.chips:empty { display: none; }
.chip { height: 30px; padding: 0 11px; border: 0; border-radius: 8px; background: none; color: var(--t2); font-size: 13px; font-weight: 500; cursor: pointer; white-space: nowrap; }
.chip:hover { color: var(--t1); }
.chip.active { background: var(--chosen); color: var(--t1); font-weight: 600; }
.chip small { margin-inline-start: 5px; font-size: 12px; color: var(--t3); font-variant-numeric: tabular-nums; }

.btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 32px; padding: 0 12px; border: 0; border-radius: 8px; background: var(--s3); color: var(--t1); font-size: 13px; font-weight: 500; text-decoration: none; cursor: pointer; white-space: nowrap; transition: background-color .12s; }
.btn:hover { background: var(--s4); }
.btn .ico { width: 15px; height: 15px; color: var(--t2); }
.btn-accent { background: var(--accent); color: var(--accent-ink); font-weight: 600; }
.btn-accent:hover { background: var(--main-hover); }
.btn-accent .ico { color: inherit; }
.btn-warn, .btn-warn .ico { color: var(--amber); }
.btn-danger, .btn-danger .ico { color: var(--red-hi); }
.btn-promote .ico { color: var(--accent-soft); }
.btn-icon { width: 32px; padding: 0; }
.btn:disabled { opacity: .4; cursor: not-allowed; }
.actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.link { padding: 0; border: 0; background: none; color: var(--t1); font-weight: 600; cursor: pointer; text-decoration: underline; text-decoration-color: var(--t3); text-underline-offset: 3px; }
.link:hover { color: var(--accent-soft); }
.prof-link { display: inline-flex; align-items: center; gap: 7px; min-width: 0; max-width: 100%; padding: 2px 6px 2px 2px; margin: -2px 0; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; transition: background-color .12s, color .12s; }
.prof-link:hover { background: rgb(255 255 255 / .07); color: var(--t1); }
.prof-link .ava { transition: box-shadow .12s, transform .12s; }
.prof-link:hover .ava { box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent-soft) 60%, transparent); }
.prof-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; transition: color .12s; }
td .prof-link { max-width: none; }
td .prof-name { max-width: 240px; }
.prof-link:hover .prof-name { color: var(--accent-soft); }
.prof-link.prof-inline { gap: 4px; padding: 1px 4px; margin: -1px 0; border-radius: 6px; color: var(--t1); vertical-align: baseline; }
.prof-link.prof-inline .prof-name { text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--t3) 55%, transparent); text-underline-offset: 3px; }
.prof-link.prof-inline:hover .prof-name { text-decoration-color: var(--accent-soft); }
.prof-link.prof-strong .prof-name { font-size: 15px; }
.prof-link.prof-compact { padding: 1px 5px 1px 2px; margin: -1px 0; gap: 5px; font-size: 13px; }
.prof-link.prof-card { display: flex; width: 100%; padding: 4px 6px; margin: -4px -6px; border-radius: 10px; }
.prof-ava { display: inline-flex; padding: 0; border: 0; border-radius: 50%; background: none; cursor: pointer; flex: none; }
.prof-ava:hover .ava { box-shadow: 0 0 0 2px var(--accent-soft); transform: translateY(-1px); }
.pill-btn { border: 0; cursor: pointer; transition: filter .12s, background-color .12s; }
.pill-btn:hover { filter: brightness(1.18); }
button.live-who { border: 1px solid transparent; cursor: pointer; color: inherit; font: inherit; transition: background-color .12s, border-color .12s; }
button.live-who:hover { background: var(--s4); border-color: color-mix(in srgb, var(--accent-soft) 50%, transparent); }
button.mc-contact { background: none; cursor: pointer; font: inherit; font-size: 13px; transition: background-color .12s, color .12s, border-color .12s; }
button.mc-contact:hover { color: var(--t1); background: var(--s2); border-color: var(--accent-soft); }
.here-now .faces .prof-ava + .prof-ava { margin-inline-start: -6px; }
.here-now .faces .prof-ava .ava { margin-inline-start: 0; }
.here-now .faces .prof-ava + .prof-ava .ava { box-shadow: 0 0 0 2px var(--s1); }
.down-now { display: flex; align-items: flex-start; gap: 11px; margin-bottom: 12px; padding: 12px 16px; border-radius: 12px; flex-shrink: 0; color: var(--red-hi); background: color-mix(in srgb, var(--red) 16%, var(--s1)); border: 1px solid color-mix(in srgb, var(--red) 55%, transparent); }
.down-now[hidden] { display: none; }
.down-now p { margin: 3px 0 0; font-size: 13px; overflow-wrap: anywhere; }
.here-now { display: flex; align-items: center; gap: 6px; padding: 0 4px; font-size: 12px; color: var(--t2); }
.here-now:empty { display: none; }
.here-now .faces { display: inline-flex; flex: none; }
.here-now .faces .ava + .ava { margin-inline-start: -6px; box-shadow: 0 0 0 2px var(--s1); }
.here-now::before { content: ""; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--green); }
.here-now.off::before { background: var(--amber); }
.here-now span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.folded .here-now span { display: none; }
.here-now .faces .prof-ava:hover .ava { box-shadow: 0 0 0 2px var(--accent-soft); }
.kb-prop-ctrl { display: flex; align-items: center; gap: 4px; min-width: 0; flex: 1; }
.kb-prop-ctrl .dd { flex: 1; min-width: 0; }
.kb-prop-prof { flex: none; width: 32px; height: 32px; background: var(--s2); border: 1px solid var(--hairline-strong); border-radius: 10px; }
.kb-prop-prof:hover { background: var(--s3); border-color: var(--accent-soft); }
.kb-prop-prof:hover .ico { color: var(--accent-soft); }

.shield-toggle { display: inline-flex; align-items: center; gap: 8px; min-height: 32px; color: var(--t2); font-size: 13px; font-weight: 500; cursor: pointer; }
.top .shield-toggle { padding: 0 12px; border-radius: 8px; background: var(--s1); border: 1px solid var(--hairline); }
:is(.shield-toggle, .perm-row) input[type=checkbox] { position: relative; flex: none; width: 32px; height: 18px; margin: 0; border-radius: 999px; background: var(--s4); cursor: pointer; transition: background-color .12s; }
:is(.shield-toggle, .perm-row) input[type=checkbox]::after { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--t1); transition: transform .12s; }
:is(.shield-toggle, .perm-row) input[type=checkbox]:checked { background: var(--accent); }
:is(.shield-toggle, .perm-row) input[type=checkbox]:checked::after { transform: translateX(14px); }
:is(.shield-toggle, .perm-row) input[type=checkbox]:disabled { opacity: .5; cursor: not-allowed; }

.table-wrap { flex: 1; min-height: 0; margin-bottom: 12px; overflow: auto; background: var(--s1); border: 1px solid var(--hairline); border-radius: 12px; -webkit-overflow-scrolling: touch; }
.table-wrap:last-child { margin-bottom: 0; }
table { width: 100%; border-collapse: collapse; min-width: 820px; }
th, td { padding: 11px 14px; text-align: start; border-bottom: 1px solid var(--hairline); vertical-align: middle; }
th { position: sticky; top: 0; z-index: 2; font-size: 13px; font-weight: 500; color: var(--t3); background: var(--s1); }
td { font-variant-numeric: tabular-nums; }
td code { font: 12px/1.4 var(--mono); color: var(--t2); }
tr:last-child td { border-bottom: 0; }
tbody tr:hover td { background: rgb(255 255 255 / .022); }

.pill { display: inline-flex; align-items: center; gap: 5px; margin: 1px 4px 1px 0; padding: 3px 9px; border-radius: 999px; font-size: 12px; line-height: 1.3; font-weight: 600; white-space: nowrap; color: var(--t2); background: var(--s3); }
.pill .ico { width: 13px; height: 13px; }
.pill-role, .pill-new, .pill-place-admin { color: var(--accent-soft); background: color-mix(in srgb, var(--accent) 20%, transparent); }
.pill-shadow, .pill-place-owner { color: var(--amber); background: color-mix(in srgb, var(--amber) 13%, transparent); }
.pill-ban, .pill-alt { color: var(--red-hi); background: color-mix(in srgb, var(--red) 20%, transparent); }
.pill-ok, .pill-place-mod { color: var(--green); background: color-mix(in srgb, var(--green) 13%, transparent); }
.copyable { cursor: pointer; }
.copyable:hover { color: var(--accent-soft); }
.push-end { margin-inline-start: auto; }
.staff td:first-child { width: 280px; }
.staff td:last-child { width: 1%; }
.user-cell { display: flex; align-items: center; gap: 10px; min-width: 0; }
.user-meta { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.user-name-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ava { width: 36px; height: 36px; border-radius: 50%; object-fit: cover; flex: none; background: var(--s3); }
.ava-xs { width: 20px; height: 20px; font-size: 11px; }
.ava-sm { width: 28px; height: 28px; font-size: 13px; }
.ava-lg { width: 44px; height: 44px; font-size: 16px; }
.ava-init { display: inline-flex; align-items: center; justify-content: center; font-weight: 600; color: var(--accent-soft); background: color-mix(in srgb, var(--accent) 22%, var(--s2)); }

.games-list { flex: 1; min-height: 0; overflow: auto; }
.game-card { background: var(--s1); border: 1px solid var(--hairline); border-bottom-width: 0; }
.game-card:first-child { border-radius: 12px 12px 0 0; }
.game-card:last-child { border-bottom-width: 1px; border-radius: 0 0 12px 12px; }
.game-card:only-child { border-radius: 12px; }
.game-card > summary { display: flex; align-items: center; gap: 12px; padding: 12px 14px; cursor: pointer; list-style: none; border-radius: inherit; }
.game-card > summary::-webkit-details-marker { display: none; }
.game-card > summary:hover { background: rgb(255 255 255 / .022); }
.game-card[open] > summary { background: var(--s2); border-radius: 0; }
.game-card:first-child[open] > summary { border-radius: 12px 12px 0 0; }
.tile { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: 10px; color: var(--accent-soft); background: color-mix(in srgb, var(--accent) 18%, transparent); }
.tile .ico { width: 18px; height: 18px; }
.tile.urgent { color: var(--red-hi); background: color-mix(in srgb, var(--red) 22%, transparent); }
.row-text { flex: 1; min-width: 0; }
.row-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.row-head strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; font-weight: 600; }
.row-head .pill { flex: none; margin: 0; }
.row-line { margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--t2); }
.row-side { flex: none; text-align: end; font-size: 13px; color: var(--t3); font-variant-numeric: tabular-nums; }
.row-side div { white-space: nowrap; }
.row-turn { color: var(--t3); transition: transform .12s; }
[open] > summary .row-turn { transform: rotate(180deg); }
.game-body { border-top: 1px solid var(--hairline); padding: 16px; display: grid; gap: 14px; }
.game-cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 28px; }
:where(.game-body, .modal) h3 { display: flex; align-items: center; gap: 7px; margin: 18px 0 8px; font-size: 13px; line-height: 1.3; font-weight: 600; color: var(--t2); }
:where(.game-body, .modal) h3 .ico { color: var(--t3); }
.game-body section > h3:first-child { margin-top: 0; }
.game-body p { margin: 0 0 8px; overflow-wrap: anywhere; white-space: pre-line; }
.game-body .said { font-size: 15px; line-height: 1.5; }
.game-body a:not(.btn) { color: var(--accent-soft); }
.game-body code, .game-body pre { display: block; margin: 0 0 8px; padding: 10px 12px; border-radius: 8px; background: var(--s0); font: 12px/1.5 var(--mono); overflow-wrap: anywhere; color: var(--t2); }
.game-body pre { margin-top: 8px; max-height: 260px; overflow: auto; white-space: pre-wrap; }
.game-body details:not(.game-card) > summary { color: var(--t2); font-size: 13px; cursor: pointer; }
.game-body textarea { width: 100%; resize: vertical; display: block; }
.game-body .btn + textarea { margin-top: 8px; }
.game-body textarea + .actions, .game-body .actions + .actions, .game-body .actions + p, .game-body textarea + p { margin-top: 8px; }
.game-body label:not(.field) { display: flex; align-items: flex-start; gap: 9px; padding: 4px 0; cursor: pointer; }
.game-body input[type=checkbox] { flex: none; width: 18px; height: 18px; margin: 1px 0 0; border-radius: 6px; background: var(--s3); border: 1px solid var(--hairline-strong); cursor: pointer; }
.game-body input[type=checkbox]:checked { background: var(--accent) linear-gradient(var(--accent-ink), var(--accent-ink)) center / 8px 8px no-repeat; border-color: var(--accent); }
.game-body [role=status]:empty { display: none; }
.game-body .actions .select { flex: 1 1 140px; min-width: 0; }
.game-body .field { display: grid; grid-template-columns: 150px minmax(0, 1fr); align-items: center; gap: 10px; margin-bottom: 8px; }
.game-body.rep { border-top: 0; gap: 10px; }
.rep-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
:is(#tab-usage, #tab-audio, #tab-roles, #tab-settings) { overflow: auto; }
:is(#tab-usage, #tab-audio, #tab-settings) { gap: 14px; }
:is(#tab-usage, #tab-audio, #tab-roles, #tab-settings) .table-wrap { flex: none; overflow-x: auto; }
:is(#tab-usage, #tab-audio) table { min-width: 0; }
.metric-toolbar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; position:sticky; top:0; z-index:2; background:var(--s0); padding:4px 0 8px; }
.metric-filter { display:inline-flex; flex-wrap:wrap; background:var(--s1); border-radius:9px; gap:2px; padding:4px; }
.metric-filter button { background:transparent; color:var(--t3); border:0; border-radius:6px; padding:7px 12px; font-size:13px; cursor:pointer; }
.metric-filter button[aria-pressed=true] { background:var(--s3); color:var(--t1); font-weight:600; }
#metric-report { display:flex; flex-direction:column; gap:16px; }
.metric-section { background:var(--s1); border:1px solid var(--hairline); padding:16px; border-radius:12px; }
.metric-line { padding:12px 0; border-top:1px solid var(--hairline); display:flex; justify-content:space-between; align-items:start; gap:18px; }
.metric-stat { font-size:22px; font-weight:700; font-variant-numeric:tabular-nums; white-space:nowrap; }
.metric-name { font-weight:600; }
.metric-formula { font-size:12px; color:var(--t3); margin-top:4px; max-width:76ch; }
.metric-partial { color:#e4a34a; font-size:12px; }
.metric-up { color:var(--green); } .metric-down { color:var(--red-hi); } .metric-slight { color:#e4a34a; }
.metric-chart { margin:12px 0; } .metric-chart svg { display:block; width:100%; height:180px; }
.metric-chart .chart-line { fill:none; stroke:var(--accent); stroke-width:2.5; stroke-linejoin:round; stroke-linecap:round; }
.metric-chart .chart-raw { fill:#e4a34a; stroke:var(--s0); stroke-width:1.5; }
.metric-chart text { fill:var(--t3); font-size:11px; }
.metric-chart path.axis { stroke:var(--hairline); fill:none; }
.metric-chart .chart-legend { font-size:12px; color:var(--t3); }
.usage-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 10px; }
#audio-cards { grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }
.usage-chart { flex: none; padding: 14px 16px 10px; border-radius: 12px; background: var(--s1); border: 1px solid var(--hairline); }
:is(#tab-usage, #tab-audio) h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 15px; line-height: 1.3; font-weight: 600; }
:is(#tab-usage, #tab-audio) h2 .ico { color: var(--t3); }
.usage-chart svg:not(.ico) { display: block; width: 100%; height: 190px; }
.usage-chart text { font-family: var(--body); fill: var(--t3); }
.usage-chart text.n { fill: var(--t1); font-weight: 600; }
.usage-chart rect { fill: var(--accent); }
.usage-note { margin: 0; font-size: 13px; color: var(--t3); }
.rate-grid { display: grid; grid-template-columns: minmax(200px, 1fr) minmax(220px, 1.2fr) minmax(280px, 1.8fr); gap: 10px; }
.rate-dist, .rate-words { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; }
.rate-dist div { display: grid; grid-template-columns: 14px 1fr 30px; gap: 8px; align-items: center; font-size: 13px; font-variant-numeric: tabular-nums; }
.rate-dist i { display: block; height: 8px; border-radius: 999px; background: var(--accent); }
.rate-dist i.lo { background: var(--red); }
.rate-word { display: flex; gap: 9px; align-items: flex-start; font-size: 13px; line-height: 1.4; }
.rate-word b { flex: none; width: 22px; height: 22px; border-radius: 6px; display: grid; place-items: center; font-size: 12px; background: var(--s3); }
.rate-word b.lo { background: color-mix(in srgb, var(--red) 24%, transparent); color: var(--red-hi); }
.rate-word b.hi { background: color-mix(in srgb, var(--green) 15%, transparent); color: var(--green); }
.rate-word small { display: block; font-size: 12px; color: var(--t3); }

.iso-form { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; flex-shrink: 0; }
.iso-form .select { max-width: 260px; }
.iso-form .input { max-width: 300px; }

.modal-bg { position: fixed; inset: 0; display: none; place-items: center; z-index: 50; padding: 16px; background: rgb(0 0 0 / .6); }
.modal-bg.open { display: grid; }
#finish-modal { z-index: 54; }
#inspect-modal { z-index: 56; }
#sanction-modal, #role-modal { z-index: 58; }
#ask-modal { z-index: 65; }
.modal { width: min(560px, 100%); max-height: 90dvh; overflow-y: auto; padding: 20px; border-radius: 16px; background: var(--s1); border: 1px solid var(--hairline-strong); box-shadow: 0 24px 64px rgb(0 0 0 / .5); }
.modal h2 { margin: 0 0 14px; font-size: 18px; line-height: 1.25; font-weight: 600; letter-spacing: -.014em; }
.modal .chips { width: fit-content; max-width: 100%; }
.modal > .input, .modal > .select { width: 100%; }
#ask-modal .modal { width: min(440px, 100%); }
#ask-text { margin: 0 0 14px; color: var(--t2); }
.modal.im-window { width: min(640px, 100%); padding: 0; display: flex; flex-direction: column; overflow: hidden; }
.im-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 14px 14px 20px; background: var(--s1); border-bottom: 1px solid var(--hairline); flex-shrink: 0; }
.im-hero { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; }
.im-hero-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.im-head h2 { margin: 0; font-size: 17px; line-height: 1.25; overflow-wrap: anywhere; }
.im-head-acts { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.im-back { max-width: 150px; }
.im-back span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.im-ava-wrap { position: relative; flex: none; display: inline-flex; }
.im-live-dot { position: absolute; inset-inline-end: 0; bottom: 0; width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--s1); background: var(--green); }
.im-live-dot.away { background: var(--amber); }
.im-live-dot.busy { background: var(--red-hi); }
.im-live-dot.invisible { background: var(--t3); }
.im-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.im-badges .pill { margin: 0; }
.im-body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 20px 20px; }
.im-body > h3:first-child { margin-top: 0; }
.im-foot { flex-shrink: 0; display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; padding: 12px 20px; border-top: 1px solid var(--hairline); background: var(--s1); }
.im-banner { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; padding: 9px 12px; border-radius: 10px; font-size: 13px; }
.im-banner .ico { width: 15px; height: 15px; flex: none; }
.im-banner .pill { margin: 0; }
.im-live-bar { background: color-mix(in srgb, var(--green) 11%, var(--s2)); border: 1px solid color-mix(in srgb, var(--green) 32%, transparent); color: var(--t1); }
.im-live-bar .ico { color: var(--green); }
.im-warn-bar { background: color-mix(in srgb, var(--amber) 12%, var(--s2)); border: 1px solid color-mix(in srgb, var(--amber) 34%, transparent); color: var(--t1); }
.im-warn-bar .ico { color: var(--amber); }
.im-row-btn { width: 100%; border: 1px solid transparent; font: inherit; color: inherit; text-align: start; cursor: pointer; transition: background-color .12s, border-color .12s; }
.im-row-btn:hover { border-color: color-mix(in srgb, var(--accent-soft) 45%, transparent); background: var(--s3); }
.im-row-btn.alt-card:hover { background: color-mix(in srgb, var(--red) 16%, var(--s2)); }
.im-row-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; }
.im-row-text { flex: 1; min-width: 0; }
.im-row-sub { display: block; margin-top: 2px; }
.im-row-side { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
.im-row-side .ico { width: 14px; height: 14px; color: var(--t3); }
.im-row-btn:hover .im-row-side .ico { color: var(--accent-soft); }
.im-quick { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.im-pick-list { display: grid; gap: 6px; margin-top: 10px; }
.im-empty { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 28px 16px; text-align: center; }
.im-empty .ico { width: 28px; height: 28px; color: var(--t3); }
.im-empty p { margin: 0; max-width: 40ch; color: var(--t2); }
.perm-list { display: grid; gap: 6px; margin: 10px 0; }
.perm-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 9px 12px; border-radius: 8px; background: var(--s2); }
.im-profile-banner { display: block; width: 100%; aspect-ratio: 3 / 1; max-height: 180px; object-fit: contain; margin-bottom: 12px; }
.info-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }
.info-box { min-width: 0; padding: 9px 12px; border-radius: 8px; background: var(--s2); }
.info-box .k { margin-bottom: 2px; font-size: 12px; color: var(--t3); }
.info-box .v { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.alt-card { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 6px; padding: 10px 12px; border-radius: 8px; background: color-mix(in srgb, var(--red) 10%, var(--s2)); }
.modal-foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; flex-wrap: wrap; }
.smtp-card { margin-top: 16px; }
#tab-settings .smtp-card, #tab-settings .server-info-card { margin-top: 0; }
.server-info-card header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.server-info-card h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 4px; font-size: 16px; }
.server-info-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; margin-top: 12px; }
.server-info-box { min-width: 0; padding: 10px 12px; border-radius: 9px; background: var(--s2); border: 1px solid var(--hairline); display: flex; flex-direction: column; gap: 6px; }
.server-info-box .k { font-size: 12px; color: var(--t3); font-weight: 500; }
.server-info-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.server-info-row code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; color: var(--t1); }
.smtp-warn-banner { margin: 10px 0 0; padding: 9px 12px; border-radius: 8px; background: color-mix(in srgb, var(--amber) 14%, var(--s2)); border: 1px solid color-mix(in srgb, var(--amber) 36%, transparent); color: var(--amber); font-size: 12.5px; }
.smtp-card header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.smtp-card h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 4px; font-size: 16px; }
.smtp-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px 12px; margin-top: 12px; }
.auth-methods-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px 10px; margin-top: 12px; }
.auth-methods-grid .perm-row { cursor: pointer; }
.auth-methods-grid .perm-row[hidden] { display: none; }
.auth-methods-grid .perm-row strong { font-size: 13.5px; font-weight: 600; color: var(--t1); }
.smtp-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.smtp-field span { font-size: 12px; color: var(--t3); font-weight: 500; }
.smtp-field .input, .smtp-field .select { width: 100%; min-width: 0; }
.smtp-actions { grid-column: 1 / -1; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding-top: 2px; }
.smtp-test { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--hairline); }
.smtp-test .input { flex: 1 1 240px; max-width: 340px; }
.smtp-msg { margin: 10px 0 0; font-size: 13px; }
.smtp-msg.ok { color: var(--green); }
.smtp-msg.err { color: var(--red-hi); }
.toast { position: fixed; z-index: 70; inset-inline-end: 20px; bottom: max(20px, env(safe-area-inset-bottom)); max-width: calc(100vw - 40px); padding: 11px 16px; display: none; border-radius: 10px; background: var(--s4); box-shadow: 0 12px 32px rgb(0 0 0 / .45); font-weight: 500; }
.toast.show { display: block; }
[dir="rtl"] :is(.back, .cockpit-go, #menu-fold, .im-back, .im-row-side) .ico { transform: scaleX(-1); }

@media (min-width: 961px) {
  .folded { grid-template-columns: 60px minmax(0, 1fr); }
  .folded .brand { flex-direction: column; padding: 2px 0 10px; }
  .folded :is(.brand-name, .badge-app, .nav-btn span, .user-meta) { display: none; }
  .folded .nav-btn { justify-content: center; padding: 0; }
  .folded .nav-count { position: absolute; top: 2px; inset-inline-end: 0; min-width: 16px; padding: 0 4px; font-size: 10.5px; }
  .folded .rail-foot { align-items: center; padding: 10px 0 0; }
  .folded .rail-foot-row { flex-direction: column-reverse; gap: 6px; }
  .folded #me-slot .prof-card { padding: 0; margin: 0; justify-content: center; }
}
@media (max-width: 1240px) { .kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 960px) {
  .shell { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .bar { display: flex; align-items: center; gap: 10px; padding: max(8px, env(safe-area-inset-top)) 12px 8px; background: var(--s1); border-bottom: 1px solid var(--hairline); }
  .bar .brand-logo { width: 26px; height: 26px; }
  .bar strong { font-size: 16px; font-weight: 600; }
  .bar .btn { width: 36px; height: 36px; background: none; }
  .rail { position: fixed; inset: 0 auto 0 0; z-index: 40; width: min(280px, 84vw); padding-top: max(14px, env(safe-area-inset-top)); visibility: hidden; transform: translateX(-100%); transition: transform .16s, visibility .16s; box-shadow: 0 24px 64px rgb(0 0 0 / .5); }
  [dir="rtl"] .rail { inset: 0 0 0 auto; transform: translateX(100%); }
  .menu .rail, [dir="rtl"] .menu .rail { visibility: visible; transform: none; }
  .nav-btn { height: 42px; }
  .top h1 { display: none; }
  .main { padding: 14px 12px max(12px, env(safe-area-inset-bottom)); }
  .kpis { gap: 8px; }
  .kpi { padding: 10px 12px; }
  .kpi-label { font-size: 12px; gap: 5px; }
  .kpi-val { font-size: 20px; }
  .chips { flex-wrap: nowrap; overflow-x: auto; max-width: 100%; scrollbar-width: none; }
  .chips::-webkit-scrollbar { display: none; }
  .chip { flex: none; }
  .search { flex-basis: 100%; max-width: none; }
  .row-side { display: none; }
  .game-cols, .rate-grid { grid-template-columns: minmax(0, 1fr); gap: 14px; }
  .game-body .field { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  .info-grid, .smtp-grid, .auth-methods-grid, .server-info-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }`
