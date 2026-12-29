// Rooftop's screens: the list on the left, their pictures on the right, one box to tick for each platform.
import { KINDS, PLATFORMS, SCREENS, countOf, placeOf, type Platform, type Screen } from "../rooftop-screens";
import { PLACES, hasShot, shotSize } from "../rooftop-plan";
import { LOTS } from "../rooftop-lot";
import { client } from "./client";
import { keeps, plain } from "./filter";
import { lotList, lotViews } from "./lots";
import { esc, shot } from "./shot";
import { CSS } from "./style";
import { TOKENS_CSS } from "./tokens";

const APPS = Object.keys(PLATFORMS) as Platform[];
/** What stands for a platform in the list, where its name does not fit; the boxes to tick say which is which. */
const LETTER: Record<Platform, string> = { web: "W", desktop: "D", ios: "i", android: "A" };
/** Width over height of a platform's usual picture. */
const USUAL: Record<Platform, number> = { web: 1.6, desktop: 1.54, ios: 0.46, android: 0.45 };
const GROUPS = [...new Set(SCREENS.map((one) => one.group))];

const mark = (p: Platform): string => `<span class="mark" aria-hidden="true">${LETTER[p]}</span>`;
const tick = (what: string, sign: string, name: string, count: number): string => `<label><input type="checkbox" ${what} checked>${sign}${name} <span class="num">${count}</span></label>`;

const names = (apps: Platform[]): string => apps.map((p) => PLATFORMS[p]).join(", ");
const lacking = (one: Screen): Platform[] => APPS.filter((p) => !one.at[p]);

const line = (one: Screen): string => {
  const lacks = lacking(one), said = `Present on ${names(APPS.filter((p) => one.at[p]))}${lacks.length ? `. Missing on ${names(lacks)}` : ""}`;
  return `<a href="#${one.id}" data-id="${one.id}" title="${esc(one.name)}&#10;${said}"><span>${esc(one.name)}</span><span class="marks" role="img" aria-label="${said}">${APPS.map((p) =>
    `<span class="mark${one.at[p] ? "" : " missing"}" data-app="${p}" title="${one.at[p] ? "Present" : "Missing"} on ${PLATFORMS[p]}">${LETTER[p]}</span>`).join("")}</span></a>`;
};
const icon = (path: string): string => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
const list = GROUPS.map((group, i) => {
  const own = SCREENS.filter((one) => one.group === group);
  return `<section><h2><button type="button" aria-expanded="true" aria-controls="group-${i}">${icon("M9 6l6 6-6 6")}<span>${esc(group)}</span><span class="num">${own.length}</span></button></h2><div id="group-${i}">${own.map(line).join("")}</div></section>`;
}).join("");

const picture = (one: Screen, p: Platform): string => {
  const seen = hasShot(p, one.id), [width, height] = seen ? shotSize(p, one.id) : [USUAL[p], 1];
  return `<figure data-app="${p}" style="--r:${(width / height).toFixed(3)}" title="${esc(placeOf(p, one.at[p]!).file)}"><figcaption>${PLATFORMS[p]}</figcaption>${seen ? shot(p, one.id, `${one.name}, ${PLATFORMS[p]}`) : '<p class="nothing">No photo</p>'}</figure>`;
};
const card = (one: Screen): string => {
  const apps = APPS.filter((p) => one.at[p]), lacks = lacking(one);
  return `<article class="card" data-id="${one.id}" data-on="${apps.join(" ")}" data-find="${esc(plain(`${one.name} ${one.group}`))}"><h3>${esc(one.name)}</h3><p>${esc([...new Set([one.group, KINDS[one.kind]])].join(" · "))}${lacks.length ? ` · <span class="lacks">Missing on ${names(lacks)}</span>` : ""}</p><div class="shots">${apps.map((p) => picture(one, p)).join("")}</div></article>`;
};
/** The names of the four columns, which stay above the list. */
const columns = `<div class="cols" aria-hidden="true">${APPS.map((p) => `<span data-app="${p}" title="${PLATFORMS[p]}">${LETTER[p]}</span>`).join("")}</div>`;

export function renderRooftopScreens(): string {
  return `<!doctype html><html lang="en" translate="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Rooftop · Screens</title><link rel="icon" href="/logo.svg"><style>${TOKENS_CSS}${CSS}</style></head><body>
<aside id="side">
<header><h1><img src="/logo.svg" alt="">Rooftop · Screens<span id="count" role="status" aria-label="${SCREENS.length} screens">${SCREENS.length}</span></h1><input id="find" type="search" data-in="screens" placeholder="Search screens..." aria-label="Search screens" autocomplete="off" spellcheck="false">
<div class="seg" data-in="screens" role="group" aria-label="Screens to show"><button type="button" id="all" aria-pressed="true">All <span class="num">${SCREENS.length}</span></button><button type="button" id="holes" aria-pressed="false" title="Missing on at least one platform">Missing <span class="num">${SCREENS.filter((one) => lacking(one).length).length}</span></button></div></header>
<nav class="list" id="list" data-in="screens" aria-label="Screens">${columns}${list}<p class="none" hidden>No matching screens.</p></nav>
${LOTS.length ? `<nav class="list" data-in="lots" aria-label="Completed batches" hidden>${lotList()}</nav>
<footer><button type="button" id="tolots" data-in="screens">Completed batches <span class="num">${LOTS.filter((lot) => lot.state === "done").length}</span></button><button type="button" id="toscreens" data-in="lots" hidden>All screens <span class="num">${SCREENS.length}</span></button></footer>` : ""}
</aside>
<main>
<div class="top" data-in="screens" role="group" aria-label="Platforms">${tick('id="every"', "", "All", SCREENS.length)}${APPS.map((p) => tick(`data-tick="${p}"`, mark(p), PLATFORMS[p], countOf(p))).join("")}<span id="pictures" class="num" role="status">${PLACES.length} screenshots</span></div>
<div class="scroll" id="screens" data-in="screens" tabindex="-1"><div class="cards">${SCREENS.map(card).join("")}</div>
<div id="empty" hidden><p></p><button type="button" id="tickall">Check all</button><button type="button" id="clear">Clear search</button></div></div>
${lotViews()}
</main>
<dialog id="big" aria-label="Full-size screenshot"><button type="button" class="prev" aria-label="Previous">${icon("M15 5l-7 7 7 7")}</button><img alt=""><button type="button" class="next" aria-label="Next">${icon("M9 5l7 7-7 7")}</button><button type="button" class="shut" aria-label="Close">${icon("M6 6l12 12M18 6L6 18")}</button><p></p></dialog>
<script>(${client})(${keeps},${plain},${JSON.stringify(USUAL)})</script></body></html>`;
}
