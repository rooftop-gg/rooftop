/** The figures at the top, the two guards, and the names asked of the account service. */
export const OVERVIEW = `async function syncDirectory(quiet) {
  try {
    const dirRes = await fetch("/account/admin/directory", { credentials: "include" });
    if (!dirRes.ok) {
      if (!quiet) toast(tr("Actualisation des e-mails indisponible ({0}).", "Email sync unavailable ({0}).", dirRes.status));
      return;
    }
    const dir = await dirRes.json();
    if (!dir?.payload || !dir?.sig) return;
    const synced = await api("/api/admin/sync-directory", {
      method: "POST",
      body: JSON.stringify({ payload: dir.payload, sig: dir.sig }),
    });
    if (!quiet) toast(pl(synced.synced, "{0} compte actualisé.", "{0} comptes actualisés.", "{0} account synced.", "{0} accounts synced."));
    await loadOverview();
    if ($("#tab-users").classList.contains("active")) await loadUsers();
  } catch (e) {
    if (!quiet) toast(e.message || tr("Erreur sync e-mails", "Email sync failed"));
  }
}

$("#sync-dir-btn").onclick = () => syncDirectory(false);

async function loadOverview() {
  const o = await api("/api/admin/overview");
  state.overview = o;
  $("#k-users").textContent = o.stats.totalUsers;
  $("#k-recent").textContent = o.stats.recent ?? 0;
  $("#k-shadow").textContent = o.stats.shadowbanned;
  $("#k-ban").textContent = o.stats.banned;
  $("#k-iso").textContent = o.stats.isolations;
  $("#k-staff").textContent = o.stats.staff;
  const sh = $("#auto-shield");
  sh.checked = !!o.settings?.autoShadowbanAlts;
  sh.disabled = !hasPerm("roles.manage");
  const isStandalone = Boolean(o.standalone);
  const ag = $("#auto-guard");
  if (ag) {
    ag.checked = o.settings?.autoGuard !== false;
    ag.disabled = !hasPerm("roles.manage");
  }
  const agWrap = $("#auto-guard-wrap");
  if (agWrap) agWrap.style.display = isStandalone ? "none" : "";
  const canPii = hasPerm("users.pii");
  const syncBtn = $("#sync-dir-btn");
  if (syncBtn) syncBtn.style.display = canPii && !isStandalone ? "" : "none";
  const qInput = $("#q");
  if (qInput) qInput.placeholder = canPii ? tr("Pseudo, e-mail, IP ou ID...", "Username, email, IP, or ID...") : tr("Pseudo ou ID...", "Username or ID...");
  const pSel = $("#place-filter");
  if (pSel) pSel.style.display = (o.places || []).length <= 1 ? "none" : "";
  renderDropdown(pSel, {
    value: state.place, placeholder: tr("Tous les serveurs", "All servers"), ariaLabel: tr("Filtrer par serveur", "Filter by server"), icon: "server", clearable: true, searchable: (o.places || []).length > 5, searchPlaceholder: tr("Chercher un serveur...", "Search servers..."),
    options: [{ value: "", label: tr("Tous les serveurs", "All servers"), icon: "server" }, ...(o.places || []).map((p) => ({ value: p.slug, label: p.name, icon: "server", count: p.memberCount }))],
    onChange: (val) => { state.place = val; loadUsers(); },
  });
  const openRep = o.stats.openReports ? String(o.stats.openReports) : "";
  $("#nav-reports").textContent = openRep;
  $("#sub-reports").textContent = openRep;
  for (const fn of EXT_HOOKS.overview) fn(o);
  document.querySelectorAll("[data-needs]").forEach((b) => { b.style.display = b.dataset.needs.split(" ").some(hasPerm) ? "" : "none"; });
  syncNavGroups();
  if (typeof drawHome === "function") drawHome();
}

$("#auto-shield").onchange = async (e) => {
  try {
    await api("/api/admin/settings", { method: "POST", body: JSON.stringify({ autoShadowbanAlts: e.target.checked }) });
    toast(e.target.checked ? tr("Doubles comptes bloqués.", "Alt accounts blocked.") : tr("Doubles comptes acceptés.", "Alt accounts allowed."));
  } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
};

$("#auto-guard").onchange = async (e) => {
  try {
    await api("/api/admin/settings", { method: "POST", body: JSON.stringify({ autoGuard: e.target.checked }) });
    toast(e.target.checked ? tr("Salons publics protégés.", "Public rooms protected.") : tr("Protection des salons coupée.", "Public room protection disabled."));
  } catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
};`
