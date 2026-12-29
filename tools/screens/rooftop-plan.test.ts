// Every screen has its photos, every batch its pictures.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { LOTS } from "./rooftop-lot";
import { hasShot, PLACES, shotSize, TO_TAKE, unseen } from "./rooftop-plan";
import { PLATFORMS } from "./rooftop-screens";
import { renderRooftopScreens } from "./ui/rooftop-screens";

test("each screen has its photo, in each app it is in, and no photo is of a screen that is gone", () => {
  // Exactly those still to take: any other gap fails, and so does a line left here once its photo is there.
  expect(unseen()).toEqual([...TO_TAKE]);
  const places = new Set(PLACES.map(([app, id]) => `${app}/${id}`));
  const left = Object.keys(PLATFORMS).flatMap((app) => readdirSync(join(import.meta.dir, "shots", app)).map((f) => `${app}/${f.replace(".webp", "")}`));
  expect(left.filter((one) => !places.has(one))).toEqual([]);
});

test("each picture of each batch is there, and a batch that is done shows the six platforms", () => {
  for (const lot of LOTS) {
    expect(lot.after.flatMap((r) => r.shots.map((_, i) => `${lot.id}/${r.id}-${i + 1}`)).filter((id) => !existsSync(join(import.meta.dir, "shots", `${id}.webp`)))).toEqual([]);
    // An app with no photo says why, in place of one.
    for (const r of lot.after) expect([lot.id, r.id, r.shots.length > 0]).toEqual([lot.id, r.id, !r.unseen]);
    if (lot.state === "done") expect(lot.after.map((r) => r.id)).toEqual(["ios", "android", "web", "mac", "windows", "linux"]);
  }
});

test("a draft shows each app before and after", () => {
  for (const lot of LOTS.filter((one) => one.state === "draft")) {
    expect(lot.after.map((r) => r.id).sort()).toEqual(Object.keys(PLATFORMS).sort());
    const named = lot.after.flatMap((r) => lot.before.map(([id]) => `before-${r.as}-${id}.webp`));
    const kept = readdirSync(join(import.meta.dir, "shots", lot.id)).filter((f) => f.startsWith("before-"));
    expect(kept.filter((f) => !named.includes(f))).toEqual([]);
    for (const app of Object.keys(PLATFORMS)) expect(kept.some((f) => f.startsWith(`before-${app}-`))).toBe(true);
  }
});

test("the first tab of a batch that is done shows a photo of each app that has some", () => {
  const page = renderRooftopScreens();
  const empty = LOTS.filter((one) => one.state === "done").flatMap((lot) => {
    const view = page.split(`<div class="lot" id="${lot.id}"`)[1]!.split('data-lot-app="all"')[1]!.split("data-lot-app=")[0]!;
    const sections = view.split("<section").slice(1);
    expect([lot.id, sections.length]).toEqual([lot.id, lot.after.length]);
    return lot.after.filter((r, i) => r.shots.length > 0 && !sections[i]!.includes(`<img src="/shots/${lot.id}/${r.id}-`)).map((r) => `${lot.id}/${r.id}`);
  });
  expect(empty).toEqual([]);
});

test("the size of each picture is read before it is shown", () => {
  for (const [app, id] of PLACES.filter(([app, id]) => hasShot(app, id))) {
    const [width, height] = shotSize(app, id);
    expect([app, id, width > 200 && width < 4000 && height > 200 && height < 4000]).toEqual([app, id, true]);
  }
});
