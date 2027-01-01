// The list says what is in Rooftop's code: no place that is gone, no window left out. Read in the files of this repository,
// so that a change to a screen and the list go together in one commit.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type Platform, ROOTS, SCREENS, placeOf } from "./rooftop-screens";

const repo = join(import.meta.dir, "../..");
const known = new Map<string, string>();
const read = (file: string): string => {
  if (!known.has(file)) known.set(file, existsSync(join(repo, file)) ? readFileSync(join(repo, file), "utf8") : "");
  return known.get(file)!;
};
const said = (platform: Platform): string => SCREENS.map((one) => one.at[platform] ?? "").join("\n");

test("each screen has its own name", () => {
  expect(new Set(SCREENS.map((one) => one.id)).size).toBe(SCREENS.length);
  expect(SCREENS.filter((one) => !Object.keys(one.at).length)).toEqual([]);
});

test("each screen is where the list says", () => {
  const gone = SCREENS.flatMap((one) => (Object.entries(one.at) as [Platform, string][]).flatMap(([platform, at]) => {
    const { file, words } = placeOf(platform, at);
    const text = read(file);
    return text && text.includes(words) ? [] : [`${one.id} (${platform}): ${file} # ${words}`];
  }));
  expect(gone).toEqual([]);
});

/** Another name of a window already listed: "Add a server", as a new account meets it; the emojis of "GIFs, emojis, sounds", a sheet of their own on the iPhone. */
const SAME = ["FirstLaunchChoice", "EmojiPickerSheet"];
test("no desktop window, page or tab is left out", () => {
  const code = read("clients/desktop/src/ui/mod.rs");
  const kinds = [.../pub enum ModalKind \{([\s\S]*?)\n\}/.exec(code)![1]!.matchAll(/^    ([A-Z]\w+)/gm)].map((m) => m[1]!);
  expect(kinds.length).toBeGreaterThan(15);
  expect(kinds.filter((kind) => !SAME.includes(kind) && !new RegExp(`ModalKind::${kind}(\\n|$)`).test(said("desktop")))).toEqual([]);
  const tabs = [...code.matchAll(/pub enum SettingsTab \{([\s\S]*?)\n\}/g)].flatMap((m) => [...m[1]!.matchAll(/^    [A-Z]\w+,/gm)]);
  expect(said("desktop").match(/settings\/\S+#fn render_tab_/g)?.length).toBe(tabs.length);
});

/** A last question before something is done, not a screen. */
const QUESTIONS = ["DeleteAccountDialog", "DeleteDialog"];
/** Pieces of a screen, not screens: the box where one line of the server settings is written is one, as are the self-hosted VPS and roles sub-tabs of ServerSettings (tabs inside server-settings on web/desktop). */
const PIECES = ["RooftopRootView", "RooftopMessageTextView", "AnimatedRemoteImageView", "RooftopAvatarView", "LinkCardView", "WebhookEmbedCardView", "ChatLoadingSkeletonView", "InlineAudioPlayerView", "EncryptedAttachmentView", "WritingSheet", "WritingDialog", "AttachmentPickerSheet", "StagedAttachmentEditSheet", "RoomNotifySheet", "ConfirmDialog", "HostingAuthSettingsView", "HostingAccountsSettingsView", "HostingHealthSettingsView", "HostingSettingsSubScreen", "ServerRolesView", "RoleEditorView", "ServerRolesScreen", "RoleEditorScreen"];
const files = (root: string, end: string): string[] => readdirSync(join(repo, root), { recursive: true, encoding: "utf8" }).map((f) => f.replaceAll("\\", "/")).filter((f) => f.endsWith(end)).sort();

test("no iPhone screen or sheet is left out", () => {
  const drawn = files(ROOTS.ios, ".swift").flatMap((f) => [...read(ROOTS.ios + f).matchAll(/struct (\w+(?:View|Sheet)): View/g)].map((m) => m[1]!));
  expect(drawn.length).toBeGreaterThan(20);
  expect(drawn.filter((name) => !SAME.includes(name) && !PIECES.includes(name) && !said("ios").includes(`struct ${name}`))).toEqual([]);
});

test("no Android screen, sheet or dialog is left out", () => {
  const drawn = files(ROOTS.android, ".kt").flatMap((f) => [...read(ROOTS.android + f).matchAll(/@Composable\n(?:private |internal )?fun (\w+(?:Screen|Sheet|Dialog|Overlay))\(/g)].map((m) => m[1]!));
  expect(drawn.length).toBeGreaterThan(20);
  expect(drawn.filter((name) => !QUESTIONS.includes(name) && !PIECES.includes(name) && !said("android").includes(`fun ${name}`))).toEqual([]);
});

/** A window of the web page itself, drawn by a file of its own. */
const DRAWN: Record<string, string> = { notes: 'id="notes"', fbmodal: "feedback.ts#", viewer: "viewer.ts#" };
/** Panels the web draws as a window (`role="dialog"`). */
const POPOVERS = ["app/chat/dm-dock.ts", "app/chat/pins-panel.ts", "app/chat/search.ts"];
test("no web window is left out", () => {
  const listed = said("web").split("\n");
  // Any other page or panel does not stand for a window added beside it, in the same file.
  const windows = SCREENS.map((one) => ({ kind: one.kind, at: one.at.web ?? "" })).filter(({ kind, at }) => kind === "window" || POPOVERS.includes(at.split("#")[0]!)).map(({ at }) => at);
  // The back office is a page of its own, one line of the list (`admin-page`): its windows are not the app's.
  const short = files("clients/web/", ".ts").filter((f) => !f.endsWith(".test.ts") && !f.startsWith("admin/")).flatMap((f) => {
    // The frame of the small windows is no window: each file that opens a titled one is.
    const drawn = f === "app/shell/small-window.ts" ? 0 : [...read(`clients/web/${f}`).matchAll(/role="dialog"|'role', 'dialog'|\bsmallWindow\(/g)].length, named = windows.filter((at) => at.startsWith(`${f}#`)).length;
    return named < drawn ? [`${f}: ${drawn} windows, ${named} in the list`] : [];
  });
  expect(short).toEqual([]);
  // One frame shows several windows there: each opener is one.
  const openers = [...read("clients/web/app/spaces/onboarding.ts").matchAll(/export function open\w+/g)].length;
  expect(listed.filter((at) => at.startsWith("app/spaces/onboarding.ts#")).length).toBe(openers);
  const page = [...read("clients/web/index.html").matchAll(/<(?:dialog|div)[^>]*?id="(\w+)"[^>]*>/g)].filter((m) => m[0].startsWith("<dialog") || m[0].includes('role="dialog"')).map((m) => m[1]!);
  expect(page.length).toBeGreaterThan(2);
  expect(page.filter((id) => !DRAWN[id] || !said("web").includes(DRAWN[id]!))).toEqual([]);
});
