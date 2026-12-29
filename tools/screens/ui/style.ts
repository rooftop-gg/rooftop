// The shape of the page: a list on the left, the pictures on the right.
export const CSS = `
body{display:grid;grid-template-columns:320px minmax(0,1fr);overflow:hidden}
.num{color:var(--dim);font-variant-numeric:tabular-nums}

#side{display:flex;flex-direction:column;min-height:0;background:var(--side);border-right:1px solid var(--line)}
#side header{flex:none;display:grid;gap:10px;padding:14px 12px 12px;border-bottom:1px solid var(--line)}
#side h1{display:flex;align-items:center;gap:8px;height:24px;font:600 15px/1 var(--sans)}#side h1 img{width:20px;height:20px}
#count{min-width:28px;margin-left:auto;padding:4px 8px;border-radius:99px;background:var(--raised);color:var(--dim);font:600 12px/1 var(--sans);font-variant-numeric:tabular-nums;text-align:center}
#find{width:100%;height:32px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);font-size:13px}
#find::placeholder{color:var(--faint);opacity:1}
.seg{display:grid;grid-template-columns:1fr 1fr;gap:2px;padding:2px;border-radius:8px;background:var(--bg);box-shadow:inset 0 0 0 1px var(--line)}
.seg button{height:26px;border-radius:6px;color:var(--dim);font:500 13px/1 var(--sans)}.seg .num{margin-left:4px;font-size:12px}
.seg button:hover{color:var(--ink)}.seg [aria-pressed=true]{background:var(--raised);color:var(--ink)}

.list{flex:1;min-height:0;overflow-y:auto;scrollbar-gutter:stable;scroll-padding:28px 0 8px;padding:0 2px 12px 8px}
.list a,.list>button{display:flex;align-items:center;gap:8px;width:100%;height:30px;padding:0 6px 0 8px;border-radius:6px;color:var(--ink);font:500 13px/30px var(--sans);text-align:left;text-decoration:none}
.list a>span:first-child,.list>button>span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.list :is(a,button):not([aria-current=true]):hover{background:var(--raised)}
.list [aria-current=true]{background:var(--blue);color:#fff}.list [aria-current=true] .num{color:#fff}
.list :focus-visible{outline-offset:-2px}
.list>button b{width:16px;text-align:right}.list>button:first-child{margin-top:8px}
.list section{padding:6px 0}.list section:not([hidden])~section{border-top:1px solid var(--line)}
.list h2 button{display:flex;align-items:center;gap:4px;width:100%;height:28px;padding:0 8px 0 4px;border-radius:6px;color:var(--dim);font:600 11px/1 var(--sans);letter-spacing:.06em;text-transform:uppercase;text-align:left}
.list h2 .num{margin-left:auto;color:var(--faint);font-weight:500;letter-spacing:0}
.list h2 svg{flex:none;width:12px;height:12px;fill:none;stroke:var(--faint);stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}.list h2 [aria-expanded=true] svg{transform:rotate(90deg)}
.none{padding:16px 8px;color:var(--dim);font-size:13px}
#side footer{flex:none;padding:6px 12px 6px 8px;border-top:1px solid var(--line)}
#side footer button{display:flex;align-items:center;justify-content:space-between;width:100%;height:32px;padding:0 8px;border-radius:6px;color:var(--dim);font:500 13px/1 var(--sans)}#side footer button:hover{background:var(--raised);color:var(--ink)}

.mark{display:grid;place-items:center;width:18px;height:18px;border-radius:5px;background:var(--raised);color:var(--ink);font:600 11px/1 var(--sans)}
.cols,.marks{flex:none;display:grid;grid-template-columns:repeat(4,18px);gap:3px}
.cols{position:sticky;top:0;z-index:1;justify-content:end;height:28px;padding-right:6px;align-items:center;background:var(--side);color:var(--dim);font:600 11px/1 var(--sans);text-align:center}
.marks .mark{background:none;color:var(--faint);font-weight:500}.marks .missing{background:var(--red-wash);color:var(--red);font-weight:700}
.list [aria-current=true] .mark{color:#fff}.list [aria-current=true] .missing{background:var(--red-full)}
.list .off{opacity:.35}

main{display:flex;flex-direction:column;min-width:0;min-height:0}
.top{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-height:61px;padding:12px 24px;border-bottom:1px solid var(--line)}
.top label{display:flex;align-items:center;gap:8px;height:36px;padding:0 12px;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--dim);font:500 14px/1 var(--sans);cursor:pointer;white-space:nowrap;user-select:none}
.top label:hover{background:var(--raised)}.top label:has(:checked){color:var(--ink);border-color:var(--blue)}
.top label:has(:focus-visible){outline:2px solid var(--blue);outline-offset:2px}.top input:focus-visible{outline:0}
.top input{width:16px;height:16px;accent-color:var(--blue);cursor:pointer}
#pictures{margin-left:auto;font:500 14px/1.2 var(--sans);white-space:nowrap}

.scroll{position:relative;flex:1;min-height:0;overflow-y:auto;overflow-anchor:none;scrollbar-gutter:stable;padding:20px 12px 24px 24px}
#screens .cards{display:flex;flex-wrap:wrap;gap:16px}
.card{flex:1 0 auto;width:min-content;min-width:260px;max-width:100%;padding:14px 16px 16px;border:1px solid var(--line);border-radius:14px;background:var(--card);scroll-margin-top:20px}
.card.at{border-color:var(--blue);box-shadow:0 0 0 1px var(--blue)}
.card h3{font:600 16px/1.25 var(--sans)}.card h3+p{margin:2px 0 12px;color:var(--dim);font:500 13px/1.3 var(--sans)}
.lacks{color:var(--red)}
.shots{display:flex;align-items:flex-start;gap:12px}
.shots figure{flex:0 1 auto;min-width:0;width:calc(var(--h,250px)*min(var(--r),1.7));max-width:100%}
figcaption{margin-bottom:6px;color:var(--dim);font:500 13px/1.25 var(--sans)}
.shot{display:block;width:100%;border-radius:8px;cursor:zoom-in}.shot img{display:block;width:100%;height:auto;border-radius:8px;box-shadow:0 0 0 1px var(--line);background:var(--raised)}
.shot:hover img{box-shadow:0 0 0 2px var(--blue)}
.nothing{color:var(--dim);font:500 14px/1.4 var(--sans)}
#empty{display:grid;justify-items:center;align-content:center;gap:16px;height:100%;text-align:center}
#empty p{max-width:520px;overflow-wrap:anywhere;font:600 18px/1.35 var(--sans)}
#empty button{height:38px;padding:0 16px;border-radius:9px;background:var(--blue);color:#fff;font:600 14px/1 var(--sans)}

.lot{flex:1;min-height:0;display:flex;flex-direction:column}
.lot .top h2{margin-right:14px;font:600 17px/1.2 var(--sans)}
.lot .top button{height:36px;padding:0 10px;border-radius:9px;color:var(--dim);font:500 14px/1 var(--sans);white-space:nowrap}
.lot .top button:hover{background:var(--raised)}.lot .top button[aria-pressed=true]{background:var(--raised);color:var(--ink)}
.lot h3{margin-bottom:10px;font:600 16px/1.2 var(--sans)}.lot figcaption{margin:6px 0 0;font-size:12px}
.six{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:26px 22px}.six .tall{grid-column:span 2}
.six .p{display:grid;gap:12px}.six .tall .p{grid-template-columns:repeat(3,minmax(0,1fr))}
.six.many section{grid-column:span 2}.six.many .p{grid-template-columns:repeat(2,minmax(0,1fr))}.six.many .tall .p{grid-template-columns:repeat(4,minmax(0,1fr))}.six .nothing{grid-column:1/-1}
.one{display:grid;grid-template-columns:46fr 32fr 24fr;gap:28px;align-items:start}.one>section{min-width:0}
.one .p{display:grid;gap:12px}.one .tall.after{grid-template-columns:repeat(3,minmax(0,1fr))}.one .tall.before{grid-template-columns:repeat(3,minmax(0,1fr))}
.one ul{list-style:none}.one li{padding:6px 0;border-top:1px solid var(--line);font:500 14px/1.35 var(--sans)}.one li.h{padding:14px 0 4px;border:0;color:var(--dim);font-size:12px}.one li.h:first-child{padding-top:0}
.lot small{display:block;color:var(--dim);font:400 13px/1.35 var(--sans)}
.lot em{display:inline-block;padding:2px 8px;border-radius:6px;font:600 12px/1.3 var(--sans);white-space:nowrap}
.o-new{background:#15803d;color:#fff}.o-out{background:#c62828;color:#fff}.o-from{background:var(--blue);color:#fff}.o-stays{background:var(--raised)}.lot .o-here,.lot .o-no{padding:0;font-weight:500}.lot .o-no{color:var(--faint)}
table{width:100%;max-width:1200px;border-collapse:collapse;font:500 14px/1.3 var(--sans)}
th{text-align:left;font-weight:500}td,tbody th{padding:6px 12px;border-top:1px solid var(--line)}tbody th{padding-left:0}td,thead th{width:14%}thead th{padding:0 12px 8px;color:var(--dim)}thead th:first-child{width:auto}
tr.h th{padding:16px 0 4px;border:0;color:var(--dim);font-size:12px}

#big{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;background:#0a0a0df7;color:#fff}
#big[open]{display:grid;grid-template:minmax(0,1fr) auto/64px minmax(0,1fr) 64px;align-items:center}
#big::backdrop{background:none}
#big>img{grid-area:1/2;justify-self:center;max-width:100%;max-height:calc(100vh - 88px);border-radius:10px}
#big p{grid-area:2/1/3/4;padding:0 24px 20px;text-align:center;font:500 15px/1.3 var(--sans)}
#big button{display:grid;place-items:center;width:44px;height:44px;margin:auto;border-radius:50%;background:#ffffff1f}#big button:hover{background:#ffffff3d}
#big .prev{grid-area:1/1}#big .next{grid-area:1/3}#big .shut{position:absolute;top:12px;right:10px}
#big svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}

@media(max-width:1200px){.six{grid-template-columns:repeat(2,minmax(0,1fr))}.one{grid-template-columns:minmax(0,1fr)}}
@media(prefers-reduced-motion:no-preference){#screens{scroll-behavior:smooth}}
`;
