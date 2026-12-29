// The page: the list with its count, a box for each platform, the batches apart.
import { expect, test } from "bun:test";
import { LOTS } from "../rooftop-lot";
import { PLACES } from "../rooftop-plan";
import { PLATFORMS, SCREENS, countOf, type Platform } from "../rooftop-screens";
import { client } from "./client";
import { keeps, plain } from "./filter";
import { renderRooftopScreens } from "./rooftop-screens";
import { esc } from "./shot";

const page = renderRooftopScreens();
const side = page.split('<aside id="side">')[1]!.split("</aside>")[0]!;
const APPS = Object.keys(PLATFORMS) as Platform[];
const entries = SCREENS.map((one) => ({ on: Object.keys(one.at), find: plain(`${one.name} ${one.group}`), lacks: APPS.some((p) => !one.at[p]) }));
const shown = (ticked: string[], asked = "", holes = false): number => entries.filter((one) => keeps(one, ticked, plain(asked).split(/\s+/).filter(Boolean), holes)).length;

test("the list on the left names every screen once, by category, with the counts", () => {
  expect(SCREENS.length).toBe(70);
  expect(side).toContain('<span id="count" role="status" aria-label="70 screens">70</span>');
  expect([...side.matchAll(/<a href="#([a-z0-9-]+)"/g)].map((m) => m[1]!)).toEqual(SCREENS.map((one) => one.id));
  const said = [...side.matchAll(/<h2><button type="button" aria-expanded="true" aria-controls="group-\d+"><svg.+?<\/svg><span>(.+?)<\/span><span class="num">(\d+)<\/span>/g)].map((m) => [m[1]!, Number(m[2])] as const);
  expect(said.length).toBe(new Set(SCREENS.map((one) => one.group)).size);
  for (const [group, n] of said) expect([group, n]).toEqual([group, SCREENS.filter((one) => one.group === group).length]);
});

test("each platform has its box, ticked at first, with its count", () => {
  expect(page).toMatch(/<input type="checkbox" id="every" checked>All <span class="num">70</);
  for (const p of APPS) expect(page).toMatch(new RegExp(`data-tick="${p}" checked>.*?${PLATFORMS[p]} <span class="num">${countOf(p)}<`));
  expect([...page.matchAll(/<figure data-app="(\w+)"/g)].length).toBe(PLACES.length);
});

test("each screen shows its four platforms in order, in red exactly those it lacks", () => {
  const rows = new Map([...side.matchAll(/<a href="#([a-z0-9-]+)".*?<\/a>/g)].map((m) => [m[1]!, m[0]]));
  let holes = 0;
  for (const one of SCREENS) {
    const marks = [...rows.get(one.id)!.matchAll(/<span class="(mark[^"]*)" data-app="(\w+)" title="([^"]+)">(.)<\/span>/g)].map((m) => m.slice(1, 5));
    expect([one.id, marks]).toEqual([one.id, APPS.map((p, i) => [one.at[p] ? "mark" : "mark missing", p, `${one.at[p] ? "Present" : "Missing"} on ${PLATFORMS[p]}`, "WDiA"[i]!])]);
    const lacks = APPS.filter((p) => !one.at[p]);
    holes += lacks.length;
    const card = page.split(`<article class="card" data-id="${one.id}"`)[1]!.split("</article>")[0]!;
    expect([one.id, /<span class="lacks">(.*?)<\/span>/.exec(card)?.[1]]).toEqual([one.id, lacks.length ? `Missing on ${lacks.map((p) => PLATFORMS[p]).join(", ")}` : undefined]);
  }
  expect(holes).toBe(SCREENS.length * APPS.length - PLACES.length);
  expect(holes).toBeGreaterThan(0);
});

test("each category folds its own rows, and is open at first", () => {
  const groups = [...side.matchAll(/<section><h2><button type="button" aria-expanded="true" aria-controls="(group-\d+)">.+?<\/h2><div id="(group-\d+)">(.+?)<\/div><\/section>/g)];
  expect(groups.length).toBe(12);
  expect(new Set(groups.map((m) => m[1]!)).size).toBe(12);
  for (const [, button, rows, held] of groups) {
    expect(rows).toBe(button!);
    const own = [...held!.matchAll(/<a href="#([a-z0-9-]+)"/g)].map((m) => SCREENS.find((one) => one.id === m[1])!);
    expect(own).toEqual(SCREENS.filter((one) => one.group === own[0]!.group));
  }
});

test("the four columns are named above the list, in the order of the marks", () => {
  const cols = side.split('<div class="cols"')[1]!.split("</div>")[0]!;
  expect([...cols.matchAll(/data-app="(\w+)" title="([^"]+)">(.)</g)].map((m) => m.slice(1, 4))).toEqual(APPS.map((p, i) => [p, PLATFORMS[p], "WDiA"[i]!]));
  expect(side.indexOf('class="cols"')).toBeLessThan(side.indexOf("<section>"));
});

test("a row says its whole name when pointed at, since it holds on one line", () => {
  for (const one of SCREENS) expect(side).toContain(`data-id="${one.id}" title="${esc(one.name)}&#10;`);
});

test('"Missing" keeps the screens some platform lacks, within the search and the ticked platforms', () => {
  const holes = SCREENS.filter((one) => APPS.some((p) => !one.at[p]));
  expect(holes.length).toBeGreaterThan(0);
  expect(holes.length).toBeLessThan(70);
  expect(shown(APPS, "", true)).toBe(holes.length);
  expect(shown(["ios"], "", true)).toBe(holes.filter((one) => one.at.ios).length);
  expect(shown(APPS, "zzz", true)).toBe(0);
  expect(side).toContain(`All <span class="num">70</span>`);
  expect(side).toContain(`Missing <span class="num">${holes.length}</span>`);
});

test("any mix of platforms keeps the screens that one of them has", () => {
  expect(shown(APPS)).toBe(70);
  expect(shown([])).toBe(0);
  for (const p of APPS) expect(shown([p])).toBe(countOf(p));
  const phones = SCREENS.filter((one) => one.at.ios || one.at.android).length;
  expect(phones).toBeLessThan(70);
  expect(shown(["ios", "android"])).toBe(phones);
});

test("the search minds neither accents nor capitals, reads the category, and stays within the ticked platforms", () => {
  expect(shown(APPS, "SETTINGS: account")).toBe(1);
  expect(shown(APPS, "rooftop team")).toBe(1);
  expect(shown(["ios"], "rooftop team")).toBe(0);
  expect(shown(APPS, "zzz")).toBe(0);
  expect(plain("Café")).toBe("cafe");
  expect(shown(APPS, "   ")).toBe(70);
});

test("completed batch controls stay hidden when no batches are listed, and render cleanly when present", () => {
  if (LOTS.length === 0) {
    expect(side).not.toContain('id="tolots"');
    expect(page).not.toContain('<div class="lot"');
  } else {
    expect([...side.matchAll(/data-lot="(\w+)"/g)].map((m) => m[1]!)).toEqual(LOTS.map((lot) => lot.id));
    for (const lot of LOTS) {
      const view = page.split(`<div class="lot" id="${lot.id}" hidden>`)[1]!.split('<div class="lot"')[0]!;
      for (const said of ['data-app-tab="table"', "<h3>Before</h3>", "<h3>After</h3>", "<table>"]) expect([lot.id, view.includes(said)]).toEqual([lot.id, true]);
    }
  }
});

test("the script of the page runs as it is written into it", () => {
  const script = page.split("<script>")[1]!.split("</script>")[0]!;
  expect(() => new Function(script)).not.toThrow();
  expect(script).toContain(String(client));
});

test("the page is in English, down to its script and its pictures' names", () => {
  expect(page).toStartWith('<!doctype html><html lang="en"');
  const LEAKS = ["Écran", "Écrans", "Bureau", "Manque", "Manquants", "Présent sur", "Lots terminés", "Toutes", "Tous", "Chercher", "Aucun", "Captures", "Tout cocher", "Effacer", "Avant", "Après", "Tableau", "Précédente", "Suivante", "Fermer", "Réglages", "Paramètres", "Salon", "Serveur", "Accueil", "Appareils"];
  expect(LEAKS.filter((word) => new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, "u").test(page))).toEqual([]);
  // An accent, a French quote, or a small word English never uses gives away a sentence the list above does not name.
  const FRENCH = /[À-ÖØ-öø-ÿŒœ«»]|(?<!\p{L})(?:le|les|des|une|du|avec|sur|pour|dans|depuis|sans|qui|est|et|ou|aux|[ldq]u?'\p{L}+)(?!\p{L})/giu;
  expect("Choisir le thème".match(FRENCH)).toEqual(["le", "è"]);
  const words = page.replace(/<style>.*?<\/style>/s, "");
  expect([...words.matchAll(FRENCH)].map((m) => words.slice(Math.max(0, m.index - 30), m.index + 30))).toEqual([]);
});
