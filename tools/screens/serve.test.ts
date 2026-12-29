// The page and its pictures answer, and nothing else of the disk does.
import { expect, test } from "bun:test";
import { LOTS } from "./rooftop-lot";
import { answer } from "./serve";

const get = (path: string, method = "GET"): Promise<Response> => answer(new Request(`http://127.0.0.1${path}`, { method }));

test("the page, the logo, the letters and the health answer", async () => {
  for (const [path, type] of [["/", "text/html"], ["/health", "application/json"], ["/logo.svg", "image/svg+xml"], ["/fonts/barlow-400.ttf", "font/ttf"]] as const) {
    const said = await get(path);
    expect([path, said.status]).toEqual([path, 200]);
    expect(said.headers.get("content-type")).toStartWith(type);
  }
});

test("every address the page names answers, every batch is on it", async () => {
  const page = await (await get("/")).text();
  for (const lot of LOTS) expect(page).toContain(`id="${lot.id}"`);
  const named = [...new Set([...page.matchAll(/(?:src|href)="(\/[^"]+)"|url\("(\/[^"]+)"\)/g)].map((m) => (m[1] ?? m[2])!))];
  expect(named.length).toBeGreaterThan(150);
  const gone = await Promise.all(named.map(async (path) => ((await get(path)).status === 200 ? null : path)));
  expect(gone.filter(Boolean)).toEqual([]);
});

test("nothing else is given", async () => {
  for (const path of ["/shots/web/none.webp", "/shots/other/me.webp", "/shots/web/%2e%2e%2f%2e%2e%2fserve.webp", "/../package.json", "/serve.ts", "/fonts/barlow-900.ttf"]) expect([path, (await get(path)).status]).toEqual([path, 404]);
  expect((await get("/", "POST")).status).toBe(405);
});
