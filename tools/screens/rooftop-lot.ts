// Active screen review batches: every option of a page, app by app, before and after.
// Completed historical batches (lot1..lot11) were retired before open-sourcing so the checkout stays lean;
// add a new `draft` entry here (with shots/<lot>/*.webp) whenever designing a new cross-platform batch.
import type { Platform } from "./rooftop-screens";
/** here: already on the page. from: elsewhere today, comes in. new: missing in this app, added. no: not in this app, on purpose. out: leaves the page. stays: done elsewhere, and stays there. */
export type Cell = "here" | "from" | "new" | "no" | "out" | "stays";
export type Option = { group: string; name: string; note?: string; at: [web: Cell, desktop: Cell, ios: Cell, android: Cell] };
export const CELLS: Record<Cell, string> = { here: "Already there", from: "Moved in", new: "Added", no: "No", out: "Removed", stays: "Stays where it is" };
/** "phones": a page the batch touches there alone, not to show for the web and the desktop. */
type Before = [screen: string, name: string, only?: "phones"][];
/** `as`: the app it is, hence its column in the options. `unseen`: why it has no photo yet, said on the page in place of one. */
export type After = { id: string; name: string; as: Platform; shots: string[]; unseen?: string };
export type Lot = { id: string; title: string; /** draft: drawings to approve before any code. done: built, and photographed on the real apps. */ state: "draft" | "done"; options: Option[]; before: Before; after: After[] };

export const LOTS: Lot[] = [];
