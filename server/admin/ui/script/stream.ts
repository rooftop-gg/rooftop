/** The line kept open with the server: what the others do shows at once, and who else is here. */
export const STREAM = `const line = { source: null, lost: false, told: new Set(), soon: 0 };
const lineOpen = () => line.source?.readyState === 1;
const hereNow = (people) => {
  const names = people?.map((p) => p.name);
  const box = $("#here-now");
  box.classList.toggle("off", !names);
  const whoLinks = people ? people.map((p) => userTrigger(p.account, p.name, { avatar: false, cls: "prof-inline" })).join(", ") : "";
  box.innerHTML = names ? '<i class="faces">' + people.slice(0, 5).map((p) => canProfileAccount(p.account, p.name) ? '<button type="button" class="prof-ava" data-profile="' + esc(p.account) + '" title="' + esc(tr("Ouvrir le profil de {0}", "Open {0}'s profile", p.name)) + '" aria-label="' + esc(tr("Ouvrir le profil de {0}", "Open {0}'s profile", p.name)) + '">' + face(p.account, p.name) + "</button>" : face(p.account, p.name)).join("") + "</i><span>" + (names.length > 1 ? tr("{0} en ligne : {1}", "{0} online: {1}", esc(names.length), whoLinks) : esc(tr("Toi seul en ligne", "Only you online"))) + "</span>" : "<span>" + esc(tr("Reconnexion...", "Reconnecting...")) + "</span>";
  box.title = names ? tr("Connectés à l'admin : {0}", "Connected to admin: {0}", names.join(", ")) : tr("Les changements arrivent toutes les 30 secondes en attendant.", "Changes arrive every 30 seconds in the meantime.");
};
/** Reads again what was named. Extension handlers may defer while dragging. */
function readAgain() {
  clearTimeout(line.soon);
  if (EXT_HOOKS.stream.some((h) => typeof h.canReload === "function" && !h.canReload())) {
    line.soon = setTimeout(readAgain, 400);
    return;
  }
  const told = [...line.told];
  line.told.clear();
  let needCounts = false;
  for (const h of EXT_HOOKS.stream) {
    if (h.onTopics?.(told)) needCounts = true;
  }
  if (needCounts || told.includes("work")) loadOverview().catch(() => {});
}
function openLine() {
  const s = line.source = new EventSource("/api/admin/stream");
  s.addEventListener("here", (e) => hereNow(JSON.parse(e.data)));
  s.addEventListener("change", (e) => { for (const t of JSON.parse(e.data)) line.told.add(t); readAgain(); });
  // What happened while the line was cut is read again.
  s.onopen = () => { if (line.lost) { line.lost = false; for (const t of ["work", "people", "builds"]) line.told.add(t); readAgain(); } };
  s.onerror = () => { if (!line.lost) api("/api/admin/overview").catch(() => {}); line.lost = true; hereNow(null); if (s.readyState === 2) setTimeout(openLine, 15000); };
}`
