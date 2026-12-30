// The photos of the screens, in shots/<app>/<screen>.webp (taken on a throwaway server, never on someone's account).
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { type Platform, SCREENS } from "./rooftop-screens";

const SHOTS = join(import.meta.dir, "shots");
export const shotFile = (app: string, id: string): string => join(SHOTS, app, `${id}.webp`);
export const hasShot = (app: Platform, id: string): boolean => existsSync(shotFile(app, id));
/** Every place of the list, and those without a photo. */
export const PLACES = SCREENS.flatMap((s) => (Object.keys(s.at) as Platform[]).map((app) => [app, s.id] as const));
export const unseen = (): string[] => PLACES.filter(([app, id]) => !hasShot(app, id)).map(([app, id]) => `${app}/${id}`);

/** Written where no Mac was at hand: these seven are in the iPhone app, their photo is still to be taken. A line goes with its photo, and none is added. */
export const TO_TAKE: readonly string[] = ["ios/looked-room", "ios/server-rules", "ios/draft-lang", "ios/voice-settings", "ios/soundbox", "ios/watch", "ios/account-delete"];

/** Width and height, read in the first bytes of the picture (WebP, its three forms). */
export function shotSize(app: string, id: string): [width: number, height: number] {
  const head = Buffer.alloc(30), file = openSync(shotFile(app, id), "r");
  try { readSync(file, head, 0, 30, 0); } finally { closeSync(file); }
  const form = head.toString("latin1", 12, 16);
  if (form === "VP8X") return [head.readUIntLE(24, 3) + 1, head.readUIntLE(27, 3) + 1];
  if (form === "VP8L") return [(head.readUInt32LE(21) & 0x3fff) + 1, ((head.readUInt32LE(21) >>> 14) & 0x3fff) + 1];
  if (form === "VP8 ") return [head.readUInt16LE(26) & 0x3fff, head.readUInt16LE(28) & 0x3fff];
  throw new Error(`${app}/${id}.webp is no WebP picture`);
}
