/** The filters, the search, the keyboard, and the first load. */
export const START = `document.querySelectorAll(".chip[data-filter]").forEach((c) => {
  c.onclick = () => {
    document.querySelectorAll(".chip[data-filter]").forEach((x) => x.classList.remove("active"));
    c.classList.add("active");
    state.filter = c.dataset.filter;
    loadUsers();
  };
});

let qTimer;
$("#q").oninput = (e) => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { state.q = e.target.value; loadUsers(); }, 180);
};

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if ($("#ask-modal").classList.contains("open")) return;
    if (lightbox.classList.contains("open")) return closeShot();
    if ($("#sanction-modal").classList.contains("open")) return $("#sanction-modal").classList.remove("open");
    if ($("#role-modal").classList.contains("open")) return $("#role-modal").classList.remove("open");
    if ($("#inspect-modal").classList.contains("open")) return closeInspect();
    for (const fn of EXT_HOOKS.escape) { if (fn()) return; }
  } else if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? "")) {
    if (!$("#tab-users").classList.contains("active")) return;
    e.preventDefault();
    $("#q").focus();
  }
});

let pendingAdminUser = "";
const decodePart = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** The tab of the address (clean /admin/<tab>/<sub?> paths, with legacy #hash compatibility). */
function openAddress() {
  pendingAdminUser = "";
  const asked = location.hash.slice(1);
  let head = "", sub = "";
  if (asked) {
    if (asked.startsWith("user=")) pendingAdminUser = new URLSearchParams(asked).get("user") || "";
    head = asked.startsWith("user=") ? "users" : asked;
    if (head.includes("/")) { const parts = head.split("/").filter(Boolean); head = parts[0] || ""; sub = parts[1] || ""; }
  } else {
    const prefix = ADMIN_BASE ? ADMIN_BASE + "/" : "/";
    const rest = location.pathname.startsWith(prefix) ? location.pathname.slice(prefix.length) : "";
    const parts = rest.split("/").filter(Boolean).map(decodePart);
    head = (parts[0] || "").toLowerCase();
    sub = parts[1] || "";
    if (head === "users" && sub) { pendingAdminUser = sub; sub = ""; }
  }
  // A screen that left its tab for a menu of its own keeps its old address, "tab/sub".
  const moved = sub && TAB_ALIASES[head + "/" + sub];
  if (moved) sub = "";
  const raw = moved || ((!head || head === "dashboard") ? "home" : (TAB_ALIASES[head] || head));
  const tab = document.querySelector('[data-sub-group="' + CSS.escape(raw) + '"]') ? (firstInGroup(raw) || "home") : raw;
  const button = tabTrigger(tab);
  const resolved = button && button.style.display !== "none" ? tab : "home";
  const meta = TAB_META[resolved];
  const resolvedSub = meta?.subtabs ? (sub && meta.subtabs.includes(sub) ? sub : meta.subtabs[0] || "") : sub;
  if (resolved === "users" && pendingAdminUser) {
    openTab("users", { keepPath: true });
    setAdminUrl(adminPath("users", pendingAdminUser), false);
    return "users";
  }
  openTab(resolved, { push: false, sub: resolvedSub });
  return resolved;
}
function openFirst() {
  openAddress();
}
window.addEventListener("popstate", () => { closeInspect({ keepUrl: true }); openAddress(); openAsked().catch((e) => toast(e.message)); });
window.addEventListener("hashchange", () => { closeInspect({ keepUrl: true }); openAddress(); openAsked().catch((e) => toast(e.message)); });

function startAdminUi() {
  bindTabButtons();
  initSearchBoxes();
  renderDropdown($("#admin-lang"), {
    value: ADMIN_LOCALE,
    placeholder: tr("Langue", "Language"),
    ariaLabel: tr("Langue", "Language"),
    icon: "globe",
    clearable: false,
    searchable: false,
    options: ADMIN_LOCALES.map((l) => ({ value: l.code, label: l.name })),
    onChange: (val) => setAdminLocale(val),
  });
  const langBtn = $("#admin-lang .dd-btn");
  if (langBtn) langBtn.title = tr("Langue", "Language");
  loadOverview().then(() => { openFirst(); openLine(); }).then(openAsked).catch((e) => toast(e.message));
}`
