/** The home screen, the list of feedbacks and the candidates: boxes, bars, curves and cards. */
export const HOME_STYLE = `#tab-home { overflow: hidden; }
:is(#tab-live, #tab-nodes, #tab-people, #view-feedbacks) { overflow-y: auto; }
#view-feedbacks { flex: 1; min-height: 0; }
.page-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; flex-shrink: 0; }
.page-head h1 { margin: 0; font: 600 20px/1.2 var(--body); letter-spacing: -.02em; }
.page-head > :first-child { margin-inline-end: auto; }
.page-head p { margin: 4px 0 0; color: var(--t2); }
.page-head .search { flex: 0 1 280px; }
.box { min-width: 0; margin-bottom: 12px; padding: 14px 16px; border-radius: 12px; background: var(--s1); border: 1px solid var(--hairline); flex-shrink: 0; }
.box > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
.box h2 { margin: 0; font-size: 15px; line-height: 1.3; font-weight: 600; }
.box h3 { display: flex; align-items: center; gap: 7px; margin: 16px 0 8px; font-size: 13px; line-height: 1.3; font-weight: 600; color: var(--t2); }
.box h3:first-child { margin-top: 0; }
.box h3 .ico { color: var(--t3); }
.box h3.on .ico { color: var(--green); }
.box h3 small { margin-inline-start: auto; font-size: 12px; font-weight: 500; color: var(--t3); }
.box h4 { margin: 14px 0 8px; font-size: 12px; font-weight: 600; color: var(--t3); }
.box h4:first-child { margin-top: 0; }
.box .table-wrap { margin: 0; border-radius: 10px; }
.box table { min-width: 0; }
.box :is(th, td) { padding: 9px 12px; }
.box th { background: var(--s2); }
.num { text-align: end; }
.none { margin: 0; padding: 18px 8px; text-align: center; font-size: 13px; color: var(--t3); }
.cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; flex-shrink: 0; }
.cols.wide { grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); }
.cols.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }

.cockpit-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; flex-shrink: 0; margin-bottom: 14px; }
.cockpit-brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
.cockpit-ico { width: 38px; height: 38px; border-radius: 10px; flex: none; display: grid; place-items: center; background: color-mix(in srgb, var(--accent) 16%, var(--s1)); border: 1px solid color-mix(in srgb, var(--accent-soft) 35%, transparent); color: var(--accent-soft); }
.cockpit-ico .ico { width: 20px; height: 20px; }
.cockpit-brand h1 { margin: 0; font: 600 20px/1.15 var(--body); letter-spacing: -.02em; }
.cockpit-brand p { margin: 2px 0 0; font-size: 13px; color: var(--t3); }
.cockpit-links { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cockpit-grid { flex: 1; min-height: 0; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); grid-template-rows: minmax(0, 1.24fr) minmax(0, 1fr); gap: 14px; }
.cockpit-empty { grid-column: 1 / -1; }
.cockpit-card { position: relative; display: flex; flex-direction: column; justify-content: space-between; gap: 12px; min-width: 0; min-height: 0; padding: 18px 20px; border-radius: 14px; background: var(--s1); border: 1px solid var(--hairline); color: inherit; text-align: start; cursor: pointer; transition: border-color .14s, background-color .14s, transform .14s; }
.cockpit-card:hover { background: var(--s2); border-color: var(--hairline-strong); transform: translateY(-1px); }
.cockpit-card:focus-visible { outline: 2px solid var(--accent-soft); outline-offset: 2px; }
.cockpit-card.wide { grid-column: span 3; }
.cockpit-card.third { grid-column: span 2; }
.cockpit-card.star { border-color: color-mix(in srgb, var(--accent-soft) 45%, transparent); background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 14%, var(--s1)), var(--s1) 68%); }
.cockpit-card.star:hover { border-color: var(--accent-soft); }
.cockpit-card.alert { border-color: color-mix(in srgb, var(--red) 55%, transparent); background: linear-gradient(135deg, color-mix(in srgb, var(--red) 10%, var(--s1)), var(--s1) 68%); }
.cockpit-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-shrink: 0; }
.cockpit-top-right { display: inline-flex; align-items: center; gap: 10px; }
.cockpit-title { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--t2); }
.cockpit-title .ico { width: 17px; height: 17px; color: var(--t3); }
.cockpit-card.star .cockpit-title .ico { color: var(--accent-soft); }
.cockpit-card.alert .cockpit-title .ico { color: var(--red-hi); }
.cockpit-go { display: inline-flex; align-items: center; gap: 3px; font-size: 12px; font-weight: 500; color: var(--t3); }
.cockpit-card:hover .cockpit-go { color: var(--t1); }
.cockpit-go .ico { width: 14px; height: 14px; }
.cockpit-body { flex: 1; min-height: 0; display: flex; flex-direction: column; justify-content: center; gap: 10px; }
.cockpit-val { font-size: clamp(24px, 2.5vw, 34px); line-height: 1.08; font-weight: 600; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
.cockpit-val small { margin-inline-start: 7px; font-size: 13px; font-weight: 500; letter-spacing: 0; color: var(--t2); }
.cockpit-val.live { color: var(--green); }
.cockpit-val.danger { color: var(--red-hi); }
.cockpit-val.warn { color: var(--amber); }
.cockpit-val.accent { color: var(--accent-soft); }
.cockpit-sub { margin: 2px 0 0; font-size: 12.5px; color: var(--t2); }
.cockpit-foot { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding-top: 10px; border-top: 1px solid var(--hairline); font-size: 12.5px; color: var(--t3); }
.cockpit-foot .pill { margin: 0; }
.cockpit-ranges { display: inline-flex; gap: 2px; padding: 2px; border-radius: 7px; background: rgb(255 255 255 / .06); }
.cockpit-ranges button { border: 0; border-radius: 5px; background: none; color: var(--t3); font-size: 11px; font-weight: 600; padding: 2px 7px; cursor: pointer; }
.cockpit-ranges button:hover { color: var(--t1); }
.cockpit-ranges button.active { background: var(--chosen); color: var(--t1); }
.cockpit-chart { flex: 1; min-height: 62px; display: flex; flex-direction: column; justify-content: flex-end; }
.cockpit-chart svg { width: 100%; height: 100%; min-height: 62px; max-height: 130px; display: block; overflow: visible; }
.cockpit-chart text { font: 10px var(--body); fill: var(--t3); }
.cockpit-chart .grid { stroke: var(--hairline); }
.cockpit-chart .line-dau { fill: none; stroke: var(--accent-soft); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.cockpit-chart .area-dau { fill: var(--accent-soft); opacity: .14; }
.cockpit-chart .line-wau { fill: none; stroke: var(--amber); stroke-width: 1.5; stroke-dasharray: 4 3; opacity: .75; }
.cockpit-chart .dot-dau { fill: var(--accent-soft); stroke: var(--s1); stroke-width: 2; }
.live-split { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.mini-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.mini-tile { padding: 10px 12px; border-radius: 10px; background: rgb(255 255 255 / .035); border: 1px solid var(--hairline); display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.mini-tile-k { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 500; color: var(--t3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini-tile-k .ico { width: 13px; height: 13px; }
.mini-tile-v { font-size: clamp(18px, 1.8vw, 24px); line-height: 1.15; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -.02em; direction: ltr; unicode-bidi: isolate; align-self: flex-start; }
.mini-tile-v.live { color: var(--green); }
.mini-tile-v.danger { color: var(--red-hi); }
.mini-tile-v.warn { color: var(--amber); }
.mini-tile-v.accent { color: var(--accent-soft); }
.live-alert-line { display: flex; align-items: center; gap: 7px; padding: 7px 10px; border-radius: 8px; background: color-mix(in srgb, var(--red) 16%, transparent); color: var(--red-hi); font-size: 12.5px; font-weight: 500; }
.plat-list { display: flex; flex-wrap: wrap; gap: 6px; }
.plat-chip { display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: 7px; background: rgb(255 255 255 / .04); border: 1px solid var(--hairline); font-size: 12px; font-weight: 500; color: var(--t2); }
.plat-chip i { width: 7px; height: 7px; border-radius: 50%; background: var(--t3); flex: none; }
.plat-chip.ok i { background: var(--green); }
.plat-chip.run i { background: var(--amber); }
.plat-chip.fail { border-color: color-mix(in srgb, var(--red) 45%, transparent); color: var(--red-hi); background: color-mix(in srgb, var(--red) 10%, transparent); }
.plat-chip.fail i { background: var(--red-hi); }
.plat-chip-btn { font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; transition: border-color .14s, background-color .14s; }
.plat-chip-btn:hover { background: rgb(255 255 255 / .09); border-color: var(--hairline-strong); color: var(--t1); }
.nodes-section { margin-bottom: 16px; flex-shrink: 0; }
.nodes-sec-head { display: flex; align-items: center; justify-content: space-between; margin: 4px 0 10px; }
.nodes-sec-head h2 { display: inline-flex; align-items: center; gap: 7px; margin: 0; font-size: 14px; font-weight: 600; color: var(--t2); }
.nodes-sec-head .ico { width: 16px; height: 16px; color: var(--t3); }
.node-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.node-grid.single { grid-template-columns: minmax(0, 1fr); }
.node-grid.media-grid { grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); }
.node-card { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 15px 16px; border-radius: 12px; background: var(--s1); border: 1px solid var(--hairline); }
.node-card.down { border-color: color-mix(in srgb, var(--red) 55%, transparent); background: linear-gradient(135deg, color-mix(in srgb, var(--red) 8%, var(--s1)), var(--s1) 65%); }
.node-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.node-card-head > div { min-width: 0; }
.node-pills { display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; flex-shrink: 0; }
.node-card-title { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.node-card-title strong { font-size: 15px; font-weight: 600; }
.node-card-title .ico { width: 16px; height: 16px; color: var(--t3); }
.node-card-title .pill { margin: 0; }
.node-card-head small { display: block; margin-top: 3px; font-size: 12px; overflow-wrap: anywhere; }
.node-meters { display: grid; gap: 9px; }
.node-meter { display: grid; gap: 4px; }
.node-meter-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 12.5px; }
.node-meter-head span { color: var(--t2); font-weight: 500; }
.node-meter-head strong { font-variant-numeric: tabular-nums; font-weight: 600; color: var(--t1); direction: ltr; unicode-bidi: isolate; }
.node-meter-head strong.ok, .node-stat strong.ok { color: var(--green); }
.node-meter-head strong.warn, .node-stat strong.warn { color: var(--amber); }
.node-meter-head strong.bad, .node-stat strong.bad { color: var(--red-hi); }
.meter-track { height: 7px; border-radius: 999px; background: rgb(255 255 255 / .07); overflow: hidden; }
.meter-fill { display: block; height: 100%; border-radius: 999px; background: var(--accent-soft); transition: width .2s ease; }
.meter-fill.ok { background: var(--green); }
.meter-fill.warn { background: var(--amber); }
.meter-fill.bad { background: var(--red-hi); }
.node-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.node-stats.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.node-stats.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.node-stat { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 8px 10px; border-radius: 9px; background: rgb(255 255 255 / .03); border: 1px solid var(--hairline); }
.node-stat span { font-size: 11px; color: var(--t3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.node-stat strong { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--t1); overflow-wrap: anywhere; direction: ltr; unicode-bidi: isolate; align-self: flex-start; }
.node-charts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.node-chart { padding: 10px 11px; border-radius: 10px; background: var(--s0); border: 1px solid var(--hairline); }
.node-chart-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; font-size: 11.5px; color: var(--t2); font-weight: 500; }
.node-legend { display: inline-flex; align-items: center; gap: 10px; font-variant-numeric: tabular-nums; }
.node-legend i { display: inline-flex; align-items: center; gap: 4px; font-style: normal; color: var(--t3); }
.node-legend b { width: 8px; height: 8px; border-radius: 2px; flex: none; }
.node-chart svg { width: 100%; height: 82px; display: block; overflow: visible; }
.node-chart text { font: 10px var(--body); fill: var(--t3); }
.node-chart .grid { stroke: var(--hairline); }
.node-chart-cold { margin: 14px 0 8px; font-size: 12px; color: var(--t3); text-align: center; }
#nodes-kpis .kpi-val { direction: ltr; unicode-bidi: isolate; align-self: flex-start; width: fit-content; }
#nodes-kpis .kpi small { display: block; margin-top: 3px; font-size: 12px; }
.kpi-label small { margin-inline-start: auto; font-size: 12px; font-weight: 500; color: var(--t3); }
.kpi.star { border-color: color-mix(in srgb, var(--accent-soft) 55%, transparent); background: color-mix(in srgb, var(--accent) 12%, var(--s1)); }
.kpis.four { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.kpi-press { display: grid; text-align: start; cursor: pointer; }
.kpi-press:hover { background: var(--s2); }
.kpi-press.active { border-color: var(--accent-soft); }

.mons { display: grid; gap: 12px; max-height: 320px; overflow-y: auto; }
.mon > div:first-child { display: flex; align-items: baseline; gap: 8px; font-size: 13px; }
.mon strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.mon b { font-variant-numeric: tabular-nums; }
.mon b.up { color: var(--green); }
.mon b.warn { color: var(--amber); }
.mon b.down { color: var(--red-hi); }
.mon small { font-size: 12px; color: var(--t3); }
.mon .kb-warn { margin: 6px 0; padding: 7px 10px; font-size: 12px; }
.ticks { display: flex; gap: 2px; height: 16px; margin: 5px 0 3px; }
.ticks i { flex: 1; border-radius: 4px; background: var(--s4); }
.ticks .up { background: var(--green); }
.ticks .warn { background: var(--amber); }
.ticks .down { background: var(--red-hi); }

.live-head { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
.live-idle { display: flex; align-items: center; gap: 10px; margin: 0; padding: 12px 14px; border-radius: 10px; background: var(--s2); color: var(--t2); }
.live-idle strong { color: var(--t1); }
.live-idle .ico { color: var(--t3); }
.live-rooms { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 8px; }
.live-room { padding: 11px 12px; border-radius: 10px; background: color-mix(in srgb, var(--green) 6%, var(--s2)); border: 1px solid color-mix(in srgb, var(--green) 30%, transparent); }
.live-room header { display: flex; align-items: center; gap: 7px; margin-bottom: 9px; }
.live-room header .ico { color: var(--green); }
.live-room header .pill:last-child { margin: 0 0 0 auto; }
.live-who { display: inline-flex; align-items: center; gap: 6px; min-width: 0; padding: 4px 10px; border-radius: 999px; background: var(--s3); font-size: 13px; overflow-wrap: anywhere; }
.live-who .pill { margin: 0; padding: 1px 7px; background-color: var(--s4); }
.live-who > .ico { width: 14px; height: 14px; color: var(--green); }
.live-who small { font-size: 12px; color: var(--t3); }
.cell { display: inline-flex; align-items: center; gap: 7px; }
.cell .ico { width: 14px; height: 14px; color: var(--t3); }
.here { width: 8px; height: 8px; border-radius: 50%; background: var(--green); }
.here.away { background: var(--amber); }
.here.busy { background: var(--red-hi); }
.here.invisible { background: var(--t3); }
.feeds { max-height: 380px; overflow-y: auto; }
.feed { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--hairline); }
.feed:last-child { border-bottom: 0; }
.feed strong { font-weight: 600; }
.feed p { margin: 3px 0 0; color: var(--t2); font-size: 13px; overflow-wrap: anywhere; }
.feed > .muted { white-space: nowrap; }

#feedbacks-list { display: grid; gap: 10px; }
.fb-banner { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 12px; border-radius: 10px; background: color-mix(in srgb, var(--accent) 16%, var(--s1)); }
.fb-card { min-width: 0; display: grid; gap: 11px; }
article.fb-card { padding: 14px 16px; border-radius: 12px; background: var(--s1); border: 1px solid var(--hairline); border-inline-start: 3px solid var(--t3); }
.fb-card.st-open { border-inline-start-color: var(--amber); }
.fb-card:is(.st-todo, .st-in_progress) { border-inline-start-color: var(--accent-soft); }
.fb-card.st-done { border-inline-start-color: var(--green); }
article.fb-card.lit { outline: 2px solid var(--accent-soft); }
.fb-card > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.fb-who, .fb-side, .fb-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
:is(.fb-who, .fb-side, .fb-meta, .mc-card) .pill { margin: 0; }
.fb-who strong { font-size: 15px; font-weight: 600; }
.fb-side .btn, .fb-foot .btn, .fb-logs .btn { height: 28px; padding: 0 10px; }
.fb-side .btn.on { background: var(--chosen); }
.pill-link { border: 0; cursor: pointer; }
.fb-text { margin: 0; font-size: 15px; line-height: 1.5; white-space: pre-line; overflow-wrap: anywhere; }
.fb-shot { display: block; max-width: 100%; padding: 0; overflow: hidden; border-radius: 10px; background: var(--s0); border: 1px solid var(--hairline-strong); cursor: zoom-in; }
.fb-shot.is-video { display: inline-flex; align-items: center; gap: 7px; padding: 9px 14px; color: var(--t1); text-decoration: none; cursor: pointer; }
.fb-shot img { display: block; max-width: 100%; max-height: 260px; }
.fb-logs { border-radius: 8px; background: var(--s0); }
.fb-logs summary { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 6px 6px 12px; color: var(--t2); font-size: 13px; cursor: pointer; list-style: none; }
.fb-logs summary::-webkit-details-marker { display: none; }
.fb-logs pre { max-height: 260px; margin: 0; padding: 4px 12px 12px; overflow: auto; font: 12px/1.5 var(--mono); color: var(--t2); white-space: pre-wrap; overflow-wrap: anywhere; }
.fb-talk { display: grid; gap: 10px; padding: 12px; border-radius: 10px; background: var(--s0); }
.fb-talk p { margin: 0; }
.fb-thread { display: grid; gap: 8px; max-height: 340px; overflow-y: auto; }
.fb-said { width: fit-content; max-width: 86%; padding: 8px 12px; border-radius: 12px; background: var(--s2); }
.fb-said.ours { margin-inline-start: auto; background: color-mix(in srgb, var(--accent) 26%, var(--s1)); }
.fb-said > div:first-child { display: flex; align-items: baseline; gap: 8px; margin-bottom: 2px; font-size: 13px; }
.fb-said p { white-space: pre-line; overflow-wrap: anywhere; }
.fb-foot { display: flex; align-items: flex-end; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap; padding-top: 11px; border-top: 1px solid var(--hairline); }
.kb-window .fb-foot { padding: 11px 0 0; background: none; }
.fb-acts { display: grid; gap: 8px; flex: 1 1 480px; min-width: 0; }
.fb-acts p { margin: 0; }
.fb-form { display: flex; gap: 6px; min-width: 0; }
.fb-form .input { min-height: 28px; padding: 3px 10px; font-size: 13px; }
.fb-acts .fb-form { max-width: 520px; }
.fb-foot > .fb-form { flex: 0 1 380px; }
.fb-by { margin: 0; font-size: 12px; }
.fb-more { justify-self: center; margin: 4px 0 12px; }
.modal.fb-window { width: min(820px, 100%); }
.fb-window > .fb-card { padding: 16px 20px 20px; }
.lightbox { position: fixed; inset: 0; z-index: 62; display: none; place-items: center; padding: 24px; background: rgb(0 0 0 / .88); cursor: zoom-out; }
.lightbox.open { display: grid; }
.lightbox img { max-width: 100%; max-height: calc(100dvh - 48px); border-radius: 8px; }
.lightbox .btn { position: absolute; top: 16px; inset-inline-end: 16px; }

.mc-bar { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; padding: 10px 12px; }
.mc-bar > div { min-width: 0; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.mc-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; align-items: start; }
.mc-grid > :is(.empty, p) { grid-column: 1 / -1; }
.st-shortlist { --state: var(--green); }
.st-review { --state: var(--amber); }
.st-new, .st-active { --state: var(--accent-soft); }
.st-rejected { --state: var(--red-hi); }
.mc-card { display: grid; gap: 10px; min-width: 0; padding: 14px; border-radius: 12px; background: var(--s1); border: 1px solid var(--hairline); cursor: pointer; }
.mc-card:hover { border-color: var(--hairline-strong); }
.mc-card.st-rejected { opacity: .65; }
.mc-card header { display: flex; align-items: center; gap: 10px; }
.mc-card header > div { flex: 1; min-width: 0; display: grid; }
.mc-card .kb-name { font-size: 15px; }
.mc-ava { display: grid; place-items: center; flex: none; width: 38px; height: 38px; border-radius: 10px; font-size: 13px; font-weight: 600; color: var(--state); background: color-mix(in srgb, var(--state) 16%, transparent); }
.mc-state { color: var(--state); background: color-mix(in srgb, var(--state) 15%, transparent); }
:is(.role-moderator, .role-ambassador) { color: var(--accent-soft); }
.role-contributor { color: var(--green); }
.role-security { color: var(--red-hi); }
:is(.role-translator, .role-infra) { color: var(--amber); }
.mc-contact { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 9px; border-radius: 8px; border: 1px solid var(--hairline-strong); color: var(--t2); font-size: 13px; text-decoration: none; }
a.mc-contact:hover { color: var(--t1); background: var(--s2); }
.mc-contact img { width: 15px; height: 15px; border-radius: 4px; }
.mc-contact .ico { width: 12px; height: 12px; color: var(--t3); }
.mc-text, .mc-note { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
.mc-text { color: var(--t2); }
.mc-note { padding: 8px 11px; border-radius: 8px; background: var(--s2); font-size: 13px; }
.mc-card footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding-top: 10px; border-top: 1px solid var(--hairline); }
.mc-card footer > div { display: flex; align-items: center; gap: 8px; }
.mc-card .btn { height: 28px; padding: 0 10px; }
.modal.mc-window { width: min(680px, 100%); }
.mc-states { display: flex; flex-wrap: wrap; gap: 6px; padding: 14px 20px 0; }
.mc-choice { height: 30px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--hairline-strong); background: none; color: var(--t2); font-size: 13px; font-weight: 500; cursor: pointer; }
.mc-choice:hover { background: var(--s2); }
.mc-choice[aria-pressed=true] { color: var(--state); border-color: var(--state); background: color-mix(in srgb, var(--state) 14%, transparent); }
#person-body { display: grid; gap: 13px; padding: 16px 20px; }
.mc-field { display: grid; gap: 6px; min-width: 0; }
.mc-field > span { font-size: 13px; font-weight: 500; color: var(--t2); }
.mc-field textarea { width: 100%; resize: vertical; }
.mc-two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.mc-window > footer { position: sticky; bottom: 0; background: var(--s1); }
.mc-window > footer > div { margin-inline-end: auto; }

.game-body a .ico { width: 12px; height: 12px; margin-inline-start: 4px; vertical-align: -1px; }
@media (max-width: 1240px) { .cols.three { grid-template-columns: repeat(2, minmax(0, 1fr)); } .kpis.four { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 960px) {
  #tab-home { overflow-y: auto; }
  .cockpit-grid { flex: none; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto; gap: 10px; }
  .cockpit-card.wide, .cockpit-card.third { grid-column: auto; }
  .cols, .cols.wide, .cols.three, .mc-grid, .mc-two, .node-grid, .node-charts { grid-template-columns: minmax(0, 1fr); }
  .node-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .live-rooms { grid-template-columns: minmax(0, 1fr); }
  .page-head .search { flex: 1 1 100%; }
  .box .table-wrap { overflow-x: auto; }
  .fb-side .btn, .fb-foot .btn, .mc-card .btn { height: 34px; }
  .fb-form .input { min-height: 34px; }
  .fb-foot > .fb-form { flex: 1 1 100%; }
  .fb-acts { flex-basis: 100%; }
  .box > header { flex-wrap: wrap; }
  .game-card > summary { flex-wrap: wrap; gap: 8px; }
  .game-card > summary > small { margin-inline-start: auto; }
  .funnel small { display: none; }
  .funnel > div { grid-template-columns: 22px minmax(0, 1fr) auto 58px; }
}`
