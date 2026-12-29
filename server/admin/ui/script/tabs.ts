/** From one tab to another: the address keeps the one that is open. */
export const TABS = `let dirSynced = false;
const openUsersTab = () => {
  const p = loadUsers();
  if (!dirSynced && hasPerm("users.pii")) { dirSynced = true; syncDirectory(true).catch(() => {}); }
  return p;
};
const LOADS = {
  home: () => Promise.all([loadHome(), loadLive()]),
  users: openUsersTab,
  reports: loadReports,
  isolations: loadIsolations,
  audio: loadAudio,
  live: () => Promise.all([loadLive(), loadHome()]),
  nodes: () => loadNodes(),
  roles: () => { for (const fn of EXT_HOOKS.roles) fn(); return loadStaff(); },
  settings: () => loadSettings(),
  audit: loadAudit,
};
/** These say their own name, at the top of their screen. */
const NAMED = new Set(["home", "live", "nodes"]);
const FOR_PEOPLE = ["users", "isolations"];
const TAB_ALIASES = {};
const TAB_URL_SLUGS = {};
const TAB_META = {};
const lastInGroup = {};
const tabTrigger = (tab) => document.querySelector('.nav-btn[data-tab="' + CSS.escape(tab) + '"], .subtabs [data-tab="' + CSS.escape(tab) + '"]');
const firstInGroup = (group) => {
  const saved = lastInGroup[group];
  if (saved) { const s = tabTrigger(saved); if (s && s.style.display !== "none") return saved; }
  const first = [...document.querySelectorAll('[data-sub-group="' + CSS.escape(group) + '"] [data-tab]')].find((b) => b.style.display !== "none");
  return first ? first.dataset.tab : null;
};
function syncNavGroups() {
  document.querySelectorAll(".nav-btn[data-group]").forEach((b) => {
    const any = [...document.querySelectorAll('[data-sub-group="' + CSS.escape(b.dataset.group) + '"] [data-tab]')].some((x) => x.style.display !== "none");
    b.style.display = any ? "" : "none";
  });
}
const adminPath = (tab, sub = "") => {
  const slug = TAB_URL_SLUGS[tab] || tab;
  const base = tab === "home" ? (ADMIN_BASE || "/") : (ADMIN_BASE + "/" + encodeURIComponent(slug));
  return sub ? (base === "/" ? "/" : base + "/") + encodeURIComponent(sub) : base;
};
const setAdminUrl = (path, push = false) => {
  const next = path + location.search;
  if (location.pathname + location.search === next && !location.hash) return;
  if (push) history.pushState(null, "", next);
  else history.replaceState(null, "", next);
};
function openTab(tab, opts = {}) {
  const { push = false, sub = "", keepPath = false } = opts || {};
  const trigger = tabTrigger(tab);
  if (!trigger || trigger.style.display === "none") tab = "home";
  const subEl = document.querySelector('.subtabs [data-tab="' + CSS.escape(tab) + '"]');
  const group = subEl?.closest("[data-sub-group]")?.dataset.subGroup || null;
  if (group) lastInGroup[group] = tab;
  const meta = TAB_META[tab];
  if (sub && typeof meta?.setSubtab === "function") meta.setSubtab(sub);
  document.querySelectorAll(".nav-btn").forEach((x) => {
    const on = group ? x.dataset.group === group : x.dataset.tab === tab;
    x.classList.toggle("active", on);
    x.toggleAttribute("aria-current", on);
  });
  $("#subtabs").hidden = !group;
  document.querySelectorAll("[data-sub-group]").forEach((bar) => { bar.hidden = bar.dataset.subGroup !== group; });
  document.querySelectorAll(".subtabs [data-tab]").forEach((x) => {
    const on = x.dataset.tab === tab;
    x.classList.toggle("active", on);
    x.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll(".panel").forEach((x) => x.classList.toggle("active", x.id === "tab-" + tab));
  const words = tabTrigger(tab)?.querySelector("span")?.textContent || tr("Dashboard", "Dashboard");
  $("#page-title").textContent = $("#bar-title").textContent = words;
  $(".top").hidden = NAMED.has(tab);
  $("#people-figures").hidden = $(".top-right").hidden = !FOR_PEOPLE.includes(tab);
  $("#shell").classList.remove("menu");
  if (!keepPath) {
    const activeSub = typeof meta?.getSubtab === "function" ? meta.getSubtab() : sub;
    setAdminUrl(adminPath(tab, activeSub), push);
  }
  Promise.resolve(LOADS[tab]?.()).catch((e) => toast(e.message));
}
function bindTabButtons() {
  document.querySelectorAll(".nav-btn").forEach((b) => {
    const label = b.querySelector("span")?.textContent;
    if (label) b.title = label;
    b.onclick = () => {
      if (b.dataset.group) { const target = firstInGroup(b.dataset.group); if (target) openTab(target, { push: true }); }
      else openTab(b.dataset.tab, { push: true });
    };
  });
  document.querySelectorAll(".subtabs [data-tab]").forEach((b) => { b.onclick = () => openTab(b.dataset.tab, { push: true }); });
}
bindTabButtons();

const foldMenu = (folded) => { $("#shell").classList.toggle("folded", folded); const b = $("#menu-fold"); b.innerHTML = ico(folded ? "panel-left-open" : "panel-left-close"); b.setAttribute("aria-label", folded ? tr("Déplier le menu", "Expand menu") : tr("Replier le menu", "Collapse menu")); };
foldMenu(localStorage.getItem("admin-menu") === "folded");
$("#menu-fold").onclick = () => {
  if ($("#shell").classList.contains("menu")) return $("#shell").classList.remove("menu");
  const folded = !$("#shell").classList.contains("folded");
  localStorage.setItem("admin-menu", folded ? "folded" : "");
  foldMenu(folded);
};
$("#menu-open").onclick = () => $("#shell").classList.add("menu");
$(".main").addEventListener("click", () => $("#shell").classList.remove("menu"));`
