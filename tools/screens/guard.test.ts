// This folder is a tool: no app, server or build takes from it, and it takes from nothing but itself, Bun and the packages
// of this repository. It must open on any machine that has the repository.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const repo = join(import.meta.dir, "../..");
const SKIP = new Set(["node_modules", "target", "build", ".git", ".gradle", "Pods", "DerivedData"]);
const under = (dir: string): string[] => !existsSync(join(repo, dir)) ? [] : readdirSync(join(repo, dir), { withFileTypes: true }).flatMap((one) =>
  one.isDirectory() ? (SKIP.has(one.name) ? [] : under(`${dir}/${one.name}`)) : one.isFile() ? [`${dir}/${one.name}`] : []);
const NAMES = /tools[\\/]+screens|(?:from|import|require)\s*\(?\s*["'][^"']*(?:\/screens\/(?:serve|rooftop-|ui\/)|rooftop-(?:screens|plan|lot|mockups))/;
const text = (file: string): string => readFileSync(join(repo, file), "utf8");

test("the guard knows an import when it sees one", () => {
  for (const line of ['import { SCREENS } from "../../tools/screens/rooftop-screens"', "await import('../screens/serve')", "require('./rooftop-lot')"]) expect(line).toMatch(NAMES);
  expect("import { screens } from './voice/screens'").not.toMatch(NAMES);
});

test("no app, server or shared file takes from tools/screens", () => {
  const CODE = /\.(?:[cm]?[jt]sx?|html|css|json|rs|toml|swift|kts?|gradle|plist|pbxproj|ya?ml|sh)$/;
  const files = ["clients/web", "server", "shared", "worker", "clients/cli", "apps", "clients/desktop", "clients/ios", "clients/android"].flatMap(under).filter((f) => CODE.test(f));
  expect(files.length).toBeGreaterThan(500);
  expect(files.filter((f) => NAMES.test(text(f)))).toEqual([]);
});

test("no build takes it either", () => {
  const builds = ["vite.config.ts", "wrangler.jsonc", "worker/wrangler.media.jsonc", "tsconfig.json", ...readdirSync(join(repo, "tools")).filter((f) => /^(?:build|sync|media)/.test(f)).map((f) => `tools/${f}`)];
  expect(builds.filter((f) => NAMES.test(text(f)))).toEqual([]);
  const { scripts } = JSON.parse(text("package.json")) as { scripts: Record<string, string> };
  expect(Object.keys(scripts).filter((name) => NAMES.test(scripts[name]!))).toEqual(["screens"]);
});

test("what was built here holds nothing of it", () => {
  // Words of the page and of its pictures' addresses, which a bundle would keep.
  const MARKS = ["Rooftop · Screens", "before-android-set-translate"].map((mark) => Buffer.from(mark));
  const built = under("dist").filter((f) => !f.startsWith("dist/shots/"));
  expect(built.filter((f) => /rooftop-(?:screens|plan|lot|mockups)/.test(f) || MARKS.some((mark) => readFileSync(join(repo, f)).includes(mark)))).toEqual([]);
});

test("it takes from itself alone, and names no machine", () => {
  const files = under("tools/screens").filter((f) => /\.(?:ts|mjs|svg)$/.test(f) && !f.endsWith("guard.test.ts"));
  const from = files.filter((f) => !f.endsWith(".svg")).flatMap((f) => new Bun.Transpiler({ loader: "ts" }).scanImports(text(f).replace(/^#!.*/, "")).map((one) => [f, one.path] as const));
  expect(from.length).toBeGreaterThan(10);
  const packages = Object.keys((JSON.parse(text("package.json")) as { devDependencies: object }).devDependencies);
  expect(from.filter(([, what]) => !(/^(?:node:|bun:|\.\/)/.test(what) || /^\.\.\/(?!\.)/.test(what) || packages.includes(what)))).toEqual([]);
  expect(files.filter((f) => /\/(?:home|Users|mnt|media|Volumes|opt|srv)\/|homedir|~\/|\b(?:10|192\.168|100)(?:\.\d{1,3}){2,3}\b/.test(text(f)))).toEqual([]);
});
