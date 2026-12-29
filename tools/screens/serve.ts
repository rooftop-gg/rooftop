#!/usr/bin/env bun
// Every screen of Rooftop on one board, and the batches that regroup them: `npm run screens`, then the address it prints.
// A tool for whoever works on Rooftop, on this machine only: nothing here goes into an app or a server (guard.test.ts).
import { join } from "node:path";
import { PLATFORMS } from "./rooftop-screens";
import { LOTS } from "./rooftop-lot";
import { shotFile } from "./rooftop-plan";
import { renderRooftopScreens } from "./ui/rooftop-screens";
import { FONT_WEIGHTS } from "./ui/tokens";

const HOST = "127.0.0.1";
const FONTS = join(import.meta.dir, "../../clients/desktop/assets/fonts");
const FOLDERS = new Set([...Object.keys(PLATFORMS), ...LOTS.map((lot) => lot.id)]);

const file = async (path: string, type: string): Promise<Response> => {
  const found = Bun.file(path);
  return (await found.exists()) ? new Response(found, { headers: { "content-type": type, "cache-control": "no-cache" } }) : missing();
};
const missing = (): Response => new Response("Not found\n", { status: 404 });

export async function answer(request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  const { pathname } = new URL(request.url);
  if (pathname === "/") return new Response(renderRooftopScreens(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  if (pathname === "/health") return Response.json({ ok: true });
  if (pathname === "/logo.svg") return file(join(import.meta.dir, "rooftop-logo.svg"), "image/svg+xml");
  const shot = /^\/shots\/([a-z0-9]+)\/([a-z0-9-]+)\.webp$/.exec(pathname);
  if (shot && FOLDERS.has(shot[1]!)) return file(shotFile(shot[1]!, shot[2]!), "image/webp");
  const font = /^\/fonts\/barlow-(\d+)\.ttf$/.exec(pathname);
  if (font && FONT_WEIGHTS.some((w) => String(w) === font[1])) return file(join(FONTS, `barlow-latin-${font[1]}-normal.ttf`), "font/ttf");
  return missing();
}

if (import.meta.main) {
  const port = Number(process.env.PORT || 4190);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`PORT=${process.env.PORT} is not a valid port.`);
    process.exit(1);
  }
  try {
    const server = Bun.serve({ hostname: HOST, port, fetch: answer });
    console.log(`Rooftop screens: http://${HOST}:${server.port}/  (latest batch: /#lot, stop: Ctrl+C)`);
    const stop = (): void => { void server.stop(true).then(() => process.exit(0)); };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } catch (error) {
    if ((error as { code?: string }).code !== "EADDRINUSE") throw error;
    console.error(`Port ${port} is already in use. Try: PORT=4191 npm run screens`);
    process.exit(1);
  }
}
