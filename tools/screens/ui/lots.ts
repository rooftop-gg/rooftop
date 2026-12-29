// The batches that regrouped the screens, one view each: every app before and after, and its options in a table.
import { existsSync } from "node:fs";
import { PLATFORMS, type Platform } from "../rooftop-screens";
import { shotFile } from "../rooftop-plan";
import { CELLS, LOTS, type After, type Cell, type Lot, type Option } from "../rooftop-lot";
import { esc, shot } from "./shot";

const APPS = Object.keys(PLATFORMS) as Platform[];
const phone = (id: string): boolean => id === "ios" || id === "android";
const tall = (id: string): string => phone(id) ? " tall" : "";
const figure = (id: string, n: string | number, lot: Lot, name: string): string => `<figure>${shot(lot.id, `${id}-${n}`, name)}<figcaption>${esc(name)}</figcaption></figure>`;
const tag = (cell: Cell): string => `<em class="o-${cell}">${CELLS[cell]}</em>`;
const note = (o: Option): string => o.note ? `<small>${esc(o.note)}</small>` : "";
const unseen = (r: After): string => r.unseen ? `<p class="nothing">${esc(r.unseen)}</p>` : "";

/** Every option of the page against every app. */
const table = (lot: Lot): string => `<div data-lot-app="table" hidden><table><thead><tr><th></th>${APPS.map((p) => `<th>${PLATFORMS[p]}</th>`).join("")}</tr></thead><tbody>${lot.options.map((o, i) =>
  `${o.group === lot.options[i - 1]?.group ? "" : `<tr class="h"><th colspan="${APPS.length + 1}">${esc(o.group)}</th></tr>`}<tr><th>${esc(o.name)}${note(o)}</th>${o.at.map((cell) => `<td>${tag(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

/** The photos of the batch's own screen; all of them when its title names none (a batch of several small screens). */
const main = (lot: Lot, r: After): (readonly [string, number])[] => {
  const all = r.shots.map((name, i) => [name, i + 1] as const), own = all.filter(([name]) => name.startsWith(lot.title));
  return own.length ? own : all;
};

const together = (lot: Lot): string => `<div class="six${lot.after.some((r) => main(lot, r).length > 4) ? " many" : ""}" data-lot-app="all" hidden>${lot.after.map((r) =>
  `<section class="${tall(r.id).trim()}"><h3>${esc(r.name)}</h3><div class="p">${main(lot, r).map(([name, n]) => figure(r.id, n, lot, name)).join("")}${unseen(r)}</div></section>`).join("")}</div>`;

const alone = (lot: Lot, r: After): string => {
  const at = APPS.indexOf(r.as), can = lot.options.filter((o) => o.at[at] !== "no");
  const before = lot.before.filter(([id, , only]) => existsSync(shotFile(lot.id, `before-${r.as}-${id}`)) && (phone(r.id) || !only));
  return `<div class="one" data-lot-app="${r.id}" hidden><section><h3>${lot.state === "done" ? "After" : "After, mockup"}</h3><div class="p after${tall(r.id)}">${r.shots.map((name, i) => figure(r.id, i + 1, lot, name)).join("")}</div>${unseen(r)}</section>
<section><h3>Before</h3>${before.length ? `<div class="p before${tall(r.id)}">${before.map(([id, name]) => figure(`before-${r.as}`, id, lot, name)).join("")}</div>` : `<p class="nothing">No earlier photo on ${esc(r.name)}.</p>`}</section>
<section><h3>Features</h3><ul>${can.map((o, i) => `${o.group === can[i - 1]?.group ? "" : `<li class="h">${esc(o.group)}</li>`}<li>${esc(o.name)}${o.at[at] === "here" || o.at[at] === "from" ? "" : ` ${tag(o.at[at]!)}`}${note(o)}</li>`).join("")}</ul></section></div>`;
};

const view = (lot: Lot, i: number): string => {
  const tabs = [...(lot.state === "done" ? [{ id: "all", name: "All six" }] : []), ...lot.after, { id: "table", name: "Table" }];
  return `<div class="lot" id="${lot.id}" hidden><div class="top"><h2>Batch ${i + 1}: ${esc(lot.title)}</h2>${tabs.map((r) => `<button type="button" data-app-tab="${r.id}">${esc(r.name)}</button>`).join("")}</div>
<div class="scroll">${lot.state === "done" ? together(lot) : ""}${lot.after.map((r) => alone(lot, r)).join("")}${table(lot)}</div></div>`;
};

export const lotViews = (): string => LOTS.map(view).join("");
export const lotList = (): string => LOTS.map((lot, i) => `<button type="button" data-lot="${lot.id}" title="${esc(lot.title)}"><b class="num">${i + 1}</b><span>${esc(lot.title)}${lot.state === "done" ? "" : ", to approve"}</span></button>`).join("");
