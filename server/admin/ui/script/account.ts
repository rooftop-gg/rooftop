/** One account's file, and the sanctions. */
export const ACCOUNT = `const inspectState = { current: null, stack: [], turn: 0, lastFocus: null };

function syncInspectBack() {
  const back = $("#im-back");
  if (!back) return;
  const prev = inspectState.stack.at(-1);
  back.hidden = !prev;
  if (prev) back.querySelector("span").textContent = prev.label || prev.name || tr("Retour", "Back");
}

function focusInspectModal(preferBack = false) {
  const back = $("#im-back");
  if (preferBack && back && !back.hidden) { back.focus(); return; }
  $("#im-x")?.focus();
}

function inspectSkeletonHtml() {
  return '<div class="info-grid" aria-hidden="true">'
    + Array.from({ length: 4 }, () => '<div class="info-box"><span class="skel skel-line xs" style="width:42%;margin-bottom:8px"></span><span class="skel skel-line" style="width:76%"></span></div>').join("")
    + '</div><div class="skel-stack" aria-hidden="true"><div class="skel-fb"><span class="skel skel-line" style="width:52%"></span><span class="skel skel-line xs" style="width:80%"></span></div></div>';
}

function prepareInspectModal(label, { push = false, pop = false } = {}) {
  const wasOpen = $("#inspect-modal").classList.contains("open");
  if (!wasOpen) {
    inspectState.stack = [];
    inspectState.current = null;
    inspectState.lastFocus = document.activeElement;
  } else if (push && inspectState.current) {
    const top = inspectState.stack.at(-1);
    const same = top && top.kind === inspectState.current.kind && (top.account ? top.account === inspectState.current.account : top.query === inspectState.current.query);
    if (!same) {
      inspectState.stack.push({ ...inspectState.current });
      if (inspectState.stack.length > 20) inspectState.stack.shift();
    }
  } else if (!pop) {
    inspectState.stack = [];
  }
  const focusWasInsideBody = $("#im-body").contains(document.activeElement);
  const turn = ++inspectState.turn;
  syncInspectBack();
  $("#im-link").hidden = true;
  $("#im-hero").innerHTML = '<div class="im-hero-text"><h2 id="im-title">' + esc(label || tr("Chargement...", "Loading...")) + "</h2></div>";
  $("#im-acts").innerHTML = "";
  $("#im-body").innerHTML = inspectSkeletonHtml();
  $("#inspect-modal").classList.add("open");
  $("#im-body").scrollTop = 0;
  if (!wasOpen || focusWasInsideBody) focusInspectModal(Boolean(push));
  return turn;
}

function closeInspect({ keepUrl = false } = {}) {
  if (!$("#inspect-modal").classList.contains("open")) return;
  inspectState.turn += 1;
  inspectState.current = null;
  inspectState.stack = [];
  syncInspectBack();
  $("#inspect-modal").classList.remove("open");
  if (!keepUrl && location.pathname.startsWith(ADMIN_BASE + "/users/") && typeof setAdminUrl === "function") {
    setAdminUrl(adminPath("users"), false);
  }
  const prev = inspectState.lastFocus;
  inspectState.lastFocus = null;
  if (prev?.isConnected) prev.focus?.();
  else document.querySelector(".panel.active button, .panel.active input, .nav-btn.active")?.focus?.();
}

async function closeParentModals() {
  for (const fn of EXT_HOOKS.closeModals) {
    if (!(await fn())) return false;
  }
  return true;
}

async function jumpToUserInTab(query) {
  if (!(await closeParentModals())) return;
  closeInspect();
  clearTimeout(qTimer);
  state.q = query;
  state.filter = "all";
  state.place = "";
  const qEl = $("#q");
  if (qEl) {
    qEl.value = query;
    qEl.closest(".search")?.classList.toggle("has-val", Boolean(query));
    const clr = qEl.closest(".search")?.querySelector(".search-clear");
    if (clr) clr.hidden = !query;
  }
  document.querySelectorAll(".chip[data-filter]").forEach((c) => c.classList.toggle("active", c.dataset.filter === "all"));
  const pSel = $("#place-filter");
  if (pSel?._ddCfg) { pSel._ddCfg.value = ""; renderDropdown(pSel, pSel._ddCfg); }
  openTab("users");
  loadUsers().catch((e) => toast(e.message));
}

function renderInspectDossier(d, { focusBack = false } = {}) {
  inspectState.current = { kind: "account", account: d.account, name: d.name, label: d.name };
  state.usersByAccount[d.account] = { ...state.usersByAccount[d.account], ...d };
  const canPii = hasPerm("users.pii");
  const live = d.live || null;
  const livePill = live
    ? pill("pill-ok", live.voice ? "volume-2" : "circle-dot", live.voice ? tr("En vocal", "In voice") : tr("En ligne", "Online"))
    : "";
  const heroBadges = [
    livePill,
    d.role && d.role !== "user" ? pill("pill-role", "shield", roleLabel(d.role)) : "",
    d.banned ? pill("pill-ban", "ban", tr("Banni", "Banned")) : "",
    d.shadowbanned ? pill("pill-shadow", "eye-off", tr("Masqué", "Shadowbanned")) : "",
    d.recent ? pill("pill-new", "sparkles", tr("Nouveau", "New")) : "",
    d.risk >= 25 ? pill(d.risk >= 40 ? "pill-ban" : "pill-shadow", "", tr("Risque {0}", "Risk {0}", d.risk)) : "",
  ].filter(Boolean).join("");
  const liveDot = live ? '<i class="im-live-dot ' + esc(live.status || "online") + '" aria-hidden="true"></i>' : "";
  $("#im-hero").innerHTML =
    '<span class="im-ava-wrap">' + face(d.account, d.name, "ava-lg") + liveDot + "</span>"
    + '<div class="im-hero-text"><h2 id="im-title">' + esc(d.name) + "</h2>"
    + (heroBadges ? '<div class="im-badges">' + heroBadges + "</div>" : "")
    + "</div>";

  const linkBtn = $("#im-link");
  if (linkBtn) {
    linkBtn.hidden = false;
    linkBtn.onclick = () => {
      const path = typeof adminPath === "function" ? adminPath("users", d.account) : "/admin#user=" + encodeURIComponent(d.account);
      const url = location.origin + path;
      navigator.clipboard?.writeText(url).then(() => toast(tr("Lien du profil copié.", "Profile link copied."))).catch(() => copyText(url));
    };
  }

  const liveBanner = live
    ? '<div class="im-banner im-live-bar">' + ico(live.voice ? "volume-2" : "circle-dot")
      + "<strong>" + esc(live.voice ? tr("En vocal · {0}", "In voice · {0}", live.voice) : live.place ? tr("En ligne · {0}", "Online · {0}", live.place) : tr("En ligne maintenant", "Online now")) + "</strong>"
      + (live.voice && live.place ? '<span class="muted">' + esc(live.place) + "</span>" : "")
      + (live.screen ? pill("pill-ban", "screen-share", tr("Stream", "Stream")) : "")
      + (live.cam ? pill("pill-role", "video", tr("Cam", "Cam")) : "")
      + (live.client ? '<span class="muted" style="margin-inline-start:auto">' + esc(live.client) + "</span>" : "")
      + "</div>"
    : "";
  const shadowBanner = d.shadowbanned && (d.shadowReason || d.shadowbanUntil)
    ? '<div class="im-banner im-warn-bar">' + ico("eye-off")
      + (d.shadowReason ? "<span>" + esc(tr("Motif du masquage : {0}", "Shadowban reason: {0}", d.shadowReason)) + "</span>" : "")
      + (d.shadowbanUntil ? '<span class="muted" style="margin-inline-start:auto">' + esc(tr("Jusqu'au {0}", "Until {0}", fmtDate(d.shadowbanUntil))) + "</span>" : "")
      + "</div>"
    : "";

  const deviceParts = [...new Set([live?.client || d.clientVersion, d.os, d.location].filter(Boolean))];
  const seenHtml = live
    ? '<span style="color:var(--green);font-weight:600">' + esc(tr("En ligne maintenant", "Online now")) + "</span>"
    : (d.seen ? esc(fmtDate(d.seen)) + ' <span class="muted">(' + esc(fmtAgo(d.seen)) + ")</span>" : '<span class="muted">' + esc(tr("Inconnu", "Unknown")) + "</span>");
  const metaParts = [
    pl((d.places || []).length, "{0} serveur", "{0} serveurs", "{0} server", "{0} servers"),
  ];
  const quickActs = [];
  const afterBind = [];
  for (const fn of EXT_HOOKS.inspect) {
    fn({ d, metaParts, quickActs, onBound: (cb) => afterBind.push(cb) });
  }
  const activityParts = metaParts.join(" · ");
  if (!$("#tab-users").classList.contains("active")) {
    quickActs.push('<button type="button" class="btn" id="im-open-users">' + ico("users") + esc(tr("Ouvrir dans Utilisateurs", "Open in Users")) + "</button>");
  }

  const ipsHtml = (d.ips || []).length
    ? d.ips.map((i) => '<div class="perm-row"><span class="mono copyable" data-copy="' + esc(i.ip) + '">' + esc(i.ip) + (i.subnet ? ' <span class="muted">(' + esc(i.subnet) + ")</span>" : "") + '</span><span class="muted">' + i.hits + "x · " + esc(fmtDate(i.lastSeen)) + "</span></div>").join("")
    : '<div class="muted">' + esc(canPii ? tr("Aucune adresse enregistrée (14 jours au plus).", "No address recorded (14 days max).") : tr("Réservé aux propriétaires.", "Owners only.")) + "</div>";
  const altsHtml = (d.linkedAlts || []).length
    ? d.linkedAlts.map((a) =>
        '<button type="button" class="alt-card im-row-btn" data-profile="' + esc(a.account) + '" data-profile-push="1" title="' + esc(tr("Ouvrir le profil de {0}", "Open {0}'s profile", a.name)) + '">'
        + '<span class="im-row-main">' + face(a.account, a.name, "ava-sm")
        + '<span class="im-row-text"><strong>' + esc(a.name) + "</strong>"
        + (a.email ? ' <span class="muted">(' + esc(a.email) + ")</span>" : "")
        + (a.recent ? ' <span class="pill pill-new">' + esc(tr("Nouveau", "New")) + "</span>" : "")
        + (a.banned ? ' <span class="pill pill-ban">' + esc(tr("Banni", "Banned")) + "</span>" : "")
        + (a.shadowbanned ? ' <span class="pill pill-shadow">' + esc(tr("Masqué", "Shadowbanned")) + "</span>" : "")
        + '<span class="im-row-sub muted">' + esc(a.reasons.join(" · ")) + (a.createdAt ? " · " + esc(tr("Créé {0}", "Created {0}", fmtAgo(a.createdAt))) : "") + "</span></span></span>"
        + '<span class="im-row-side"><span class="pill pill-alt">' + a.score + "%</span>" + ico("chevron-right") + "</span></button>"
      ).join("")
    : '<div class="pill pill-ok">' + ico("check") + esc(tr("Aucun compte lié", "No linked accounts")) + "</div>";
  const isosHtml = (d.isolations || []).length
    ? "<h3>" + ico("user-minus") + esc(tr("Isolations actives", "Active isolations")) + "</h3><div class='perm-list'>"
      + d.isolations.map((iso) =>
          '<button type="button" class="perm-row im-row-btn" data-profile="' + esc(iso.account) + '" data-profile-push="1" title="' + esc(tr("Ouvrir le profil de {0}", "Open {0}'s profile", iso.name)) + '">'
          + '<span class="im-row-main">' + face(iso.account, iso.name, "ava-xs")
          + '<span class="im-row-text"><strong>' + esc(iso.name) + "</strong>" + (iso.reason ? ' <span class="muted">· ' + esc(iso.reason) + "</span>" : "") + "</span></span>"
          + '<span class="im-row-side"><span class="muted">' + esc(fmtAgo(iso.at)) + "</span>" + ico("chevron-right") + "</span></button>"
        ).join("") + "</div>"
    : "";
  const handlesHtml = (d.handleHistory || []).length
    ? d.handleHistory.map((h) => '<div class="perm-row"><span><strong>' + esc(h.oldHandle) + '</strong> &rarr; <strong>' + esc(h.newHandle) + '</strong></span><span class="muted">' + esc(fmtDate(h.at)) + "</span></div>").join("")
    : '<div class="muted">' + esc(tr("Aucun changement de pseudo.", "No username changes.")) + "</div>";

  $("#im-body").innerHTML =
    liveBanner
    + shadowBanner
    + (/^[a-f0-9]{32}$/.test(d.profileBanner || "") ? '<img class="im-profile-banner" src="/api/admin/avatar/' + esc(d.profileBanner) + '" alt="' + esc(tr("Bannière du profil", "Profile banner")) + '">' : "")
    + '<div class="info-grid">'
    + '<div class="info-box"><div class="k">' + esc(tr("Adresse e-mail", "Email address")) + '</div><div class="v">' + (d.email ? '<span class="copyable" data-copy="' + esc(d.email) + '">' + esc(d.email) + "</span>" : '<span class="muted">' + esc(canPii ? tr("Inconnue", "Unknown") : tr("Réservé aux propriétaires", "Owners only")) + "</span>") + "</div></div>"
    + '<div class="info-box"><div class="k">' + esc(tr("Compte créé", "Account created")) + '</div><div class="v">' + (d.createdAt ? esc(fmtDate(d.createdAt)) + ' <span class="muted">(' + esc(fmtAgo(d.createdAt)) + ")</span>" : '<span class="muted">' + esc(tr("Inconnu", "Unknown")) + "</span>") + "</div></div>"
    + '<div class="info-box"><div class="k">' + esc(tr("Dernière activité", "Last seen")) + '</div><div class="v">' + seenHtml + "</div></div>"
    + '<div class="info-box"><div class="k">' + esc(tr("Client, système et lieu", "Client, OS & location")) + '</div><div class="v" title="' + esc(deviceParts.join(" · ")) + '">' + esc(deviceParts.join(" · ") || "-") + "</div></div>"
    + '<div class="info-box"><div class="k">' + esc(tr("Identifiant", "Account ID")) + '</div><div class="v mono copyable" data-copy="' + esc(d.account) + '" title="' + esc(tr("Cliquer pour copier", "Click to copy")) + '">' + esc(d.account) + "</div></div>"
    + '<div class="info-box"><div class="k">' + esc(tr("Activité", "Activity")) + '</div><div class="v">' + esc(activityParts) + "</div></div>"
    + "</div>"
    + (quickActs.length ? '<div class="im-quick">' + quickActs.join("") + "</div>" : "")
    + "<h3>" + ico("link") + esc(tr("Comptes liés", "Linked accounts")) + "</h3>" + altsHtml
    + isosHtml
    + "<h3>" + ico("server") + esc(tr("Serveurs", "Servers")) + "</h3>" + placesHtml(d)
    + "<h3>" + ico("pencil") + esc(tr("Pseudos précédents", "Previous usernames")) + "</h3><div class='perm-list'>" + handlesHtml + "</div>"
    + "<h3>" + ico("globe") + esc(tr("Adresses récentes (masquées, 14 jours)", "Recent addresses (masked, 14 days)")) + "</h3><div class='perm-list'>" + ipsHtml + "</div>"
    + deleteHtml(d);

  for (const cb of afterBind) cb();
  $("#im-open-users")?.addEventListener("click", () => { void jumpToUserInTab(d.account); });
  wirePlaces(d);
  wireDelete(d);
  renderFileActs(d);
  syncInspectBack();
  focusInspectModal(focusBack);
}

function renderInspectMatches(query, matches, indirect = false) {
  inspectState.current = { kind: "matches", query, matches, indirect, label: query };
  $("#im-link").hidden = true;
  $("#im-acts").innerHTML = "";
  const heading = indirect
    ? tr("Correspondance indirecte pour {0}", "Indirect match for {0}", query)
    : tr("Plusieurs comptes correspondent à {0}", "Multiple accounts match {0}", query);
  const subText = indirect
    ? tr("Ce pseudo n'est pas un pseudo actuel : vérifie le compte avant de l'ouvrir.", "This username is not a current handle: confirm the account before opening.")
    : tr("Choisis le compte à ouvrir.", "Choose which account to inspect.");
  $("#im-hero").innerHTML = '<div class="im-hero-text"><h2 id="im-title">' + esc(heading) + "</h2></div>";
  $("#im-body").innerHTML =
    '<p class="muted" style="margin:0 0 10px">' + esc(subText) + "</p>"
    + '<div class="im-pick-list">' + matches.map((m) =>
        '<button type="button" class="perm-row im-row-btn" data-profile="' + esc(m.account) + '" data-profile-push="1">'
        + '<span class="im-row-main">' + face(m.account, m.name, "ava-sm")
        + '<span class="im-row-text"><strong>' + esc(m.name) + "</strong>"
        + (m.matchedBy === "history" ? ' <span class="pill">' + esc(tr("Ancien pseudo", "Previous handle")) + "</span>" : m.matchedBy === "feedback" ? ' <span class="pill">' + esc(tr("Feedback", "Feedback")) + "</span>" : "")
        + (m.role && m.role !== "user" ? ' <span class="pill pill-role">' + esc(roleLabel(m.role)) + "</span>" : "")
        + (m.banned ? ' <span class="pill pill-ban">' + esc(tr("Banni", "Banned")) + "</span>" : "")
        + (m.shadowbanned ? ' <span class="pill pill-shadow">' + esc(tr("Masqué", "Shadowbanned")) + "</span>" : "")
        + (m.recent ? ' <span class="pill pill-new">' + esc(tr("Nouveau", "New")) + "</span>" : "")
        + '<span class="im-row-sub muted mono">' + esc(m.account) + (m.seen ? " · " + esc(tr("Vu {0}", "Seen {0}", fmtAgo(m.seen))) : "") + "</span></span></span>"
        + '<span class="im-row-side">' + ico("chevron-right") + "</span></button>"
      ).join("") + "</div>";
  syncInspectBack();
  focusInspectModal(false);
}

function renderInspectNotFound(query) {
  inspectState.current = null;
  $("#im-link").hidden = true;
  $("#im-acts").innerHTML = "";
  $("#im-hero").innerHTML = '<div class="im-hero-text"><h2 id="im-title">' + esc(query) + "</h2></div>";
  $("#im-body").innerHTML =
    '<div class="im-empty">' + ico("user")
    + "<strong>" + esc(tr("Aucun compte Rooftop trouvé pour {0}.", "No Rooftop account found for {0}.", query)) + "</strong>"
    + "<p>" + esc(tr("Ce pseudo n'est peut-être pas encore lié à un compte Rooftop actif.", "This username may not be linked to an active Rooftop account yet.")) + "</p>"
    + '<button type="button" class="btn btn-accent" id="im-search-users">' + ico("search") + esc(tr("Chercher dans Utilisateurs", "Search in Users")) + "</button>"
    + "</div>";
  $("#im-search-users")?.addEventListener("click", () => { void jumpToUserInTab(query); });
  focusInspectModal(false);
}

function renderInspectError(label, message, retry) {
  inspectState.current = null;
  $("#im-link").hidden = true;
  $("#im-acts").innerHTML = "";
  $("#im-hero").innerHTML = '<div class="im-hero-text"><h2 id="im-title">' + esc(label || tr("Erreur", "Error")) + "</h2></div>";
  $("#im-body").innerHTML =
    '<div class="im-empty">' + ico("zap")
    + "<strong>" + esc(tr("Impossible de charger ce profil.", "Could not load this profile.")) + "</strong>"
    + "<p>" + esc(message || tr("Erreur réseau", "Network error")) + "</p>"
    + '<button type="button" class="btn btn-accent" id="im-retry">' + ico("refresh-cw") + esc(tr("Réessayer", "Retry")) + "</button>"
    + "</div>";
  $("#im-retry")?.addEventListener("click", () => retry());
  focusInspectModal(false);
}

async function openInspect(enc, opts = {}) {
  let decoded = enc;
  try { decoded = decodeURIComponent(enc); } catch {}
  if ($("#tab-users").classList.contains("active") && opts.updateUrl !== false && typeof setAdminUrl === "function") {
    setAdminUrl(adminPath("users", decoded), !opts.pop && !opts.push);
  }
  const turn = prepareInspectModal(tr("Chargement...", "Loading..."), opts);
  try {
    const { user: d } = await api("/api/admin/users/" + enc);
    if (turn !== inspectState.turn) return;
    renderInspectDossier(d, { focusBack: Boolean(opts.push) });
  } catch (e) {
    if (turn !== inspectState.turn) return;
    if (e?.status === 404) renderInspectNotFound(decoded);
    else renderInspectError(decoded, e?.message, () => { void openInspect(enc, { pop: true }); });
  }
}

async function openInspectByName(name, { scope = "any", push = false } = {}) {
  const clean = String(name || "").trim().replace(/^@+/, "").trim();
  if (!clean) return;
  const turn = prepareInspectModal(clean, { push });
  try {
    const qs = new URLSearchParams({ name: clean, scope });
    const res = await api("/api/admin/users/lookup?" + qs);
    if (turn !== inspectState.turn) return;
    if (res.user) renderInspectDossier(res.user, { focusBack: Boolean(push) });
    else if (Array.isArray(res.matches) && res.matches.length) renderInspectMatches(clean, res.matches, Boolean(res.indirect));
    else renderInspectNotFound(clean);
  } catch (e) {
    if (turn !== inspectState.turn) return;
    if (e?.status === 404) renderInspectNotFound(clean);
    else renderInspectError(clean, e?.message, () => { void openInspectByName(clean, { scope, push: false }); });
  }
}

$("#im-back").onclick = () => {
  const prev = inspectState.stack.pop();
  if (!prev) return;
  if (prev.kind === "matches") {
    renderInspectMatches(prev.query, prev.matches, prev.indirect);
    return;
  }
  openInspect(encodeURIComponent(prev.account), { pop: true });
};
$("#im-close").onclick = closeInspect;
$("#im-x").onclick = closeInspect;
$("#inspect-modal").addEventListener("keydown", (e) => {
  if (e.key !== "Tab" || !$("#inspect-modal").classList.contains("open")) return;
  const focusable = [...$("#inspect-modal .im-window").querySelectorAll('button:not([disabled]):not([hidden]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
for (const [id, close] of [
  ["#inspect-modal", closeInspect],
  ["#sanction-modal", () => $("#sanction-modal").classList.remove("open")],
  ["#role-modal", () => $("#role-modal").classList.remove("open")],
]) {
  let outside = false;
  $(id).addEventListener("pointerdown", (e) => { outside = e.target === e.currentTarget; });
  $(id).addEventListener("click", (e) => { if (outside && e.target === e.currentTarget) close(); });
}

const isSelf = (d) => d.account === state.overview?.actor?.account;

/** Its role in each server: a choice for who may change it. */
const placeRoles = () => [["member", tr("Membre", "Member")], ["mod", tr("Mod", "Mod")], ["admin", tr("Admin", "Admin")], ["owner", tr("Propriétaire", "Owner")]];
function placesHtml(d) {
  if (!(d.places || []).length) return '<div class="muted">' + esc(tr("Membre d'aucun serveur pour le moment.", "Not a member of any server yet.")) + "</div>";
  if (!hasPerm("roles.manage")) return placeBadgesHtml(d.places);
  const roles = placeRoles();
  return '<div class="perm-list">' + d.places.map((p) =>
    '<label class="perm-row"><span><strong>' + esc(p.name) + '</strong> <span class="muted">/' + esc(p.slug) + '</span></span><select class="select" data-place="' + esc(p.slug) + '">'
    + roles.map(([r, l]) => '<option value="' + r + '"' + (r === p.role ? " selected" : "") + ">" + esc(l) + "</option>").join("") + "</select></label>"
  ).join("") + "</div>";
}
function wirePlaces(d) {
  document.querySelectorAll("#im-body [data-place]").forEach((sel) => {
    const before = sel.value;
    sel.onchange = async () => {
      try {
        await api("/api/admin/users/" + encodeURIComponent(d.account) + "/place-role", { method: "POST", body: JSON.stringify({ slug: sel.dataset.place, role: sel.value }) });
        toast(tr("Rôle mis à jour.", "Role updated."));
        await loadUsers();
      } catch (e) { sel.value = before; toast(e.message); }
    };
  });
}

/** Taking an account away, once its name is typed. */
function deleteHtml(d) {
  if (!hasPerm("users.delete") || isSelf(d) || (d.role || "user") !== "user") return "";
  return "<h3>" + ico("trash-2") + esc(tr("Supprimer le compte", "Delete account")) + '</h3><p class="muted">' + esc(tr("Efface le profil, les amis, les messages privés et les accès, tout de suite. Ses messages publics restent, sous « Compte supprimé ».", "Immediately removes the profile, friends, direct messages, and access. Public messages remain under 'Deleted account'.")) + "</p>"
    + '<div class="actions"><input class="input" id="im-delete-name" placeholder="' + esc(tr("Tape {0} pour confirmer", "Type {0} to confirm", d.name)) + '" autocomplete="off"><button class="btn btn-danger" id="im-delete" disabled>' + ico("trash-2") + esc(tr("Supprimer", "Delete")) + "</button></div>";
}
function wireDelete(d) {
  const name = $("#im-delete-name");
  if (!name) return;
  name.oninput = () => { $("#im-delete").disabled = name.value.trim().toLowerCase() !== d.name.trim().toLowerCase(); };
  $("#im-delete").onclick = async () => {
    try {
      await api("/api/admin/users/" + encodeURIComponent(d.account), { method: "DELETE", body: JSON.stringify({ confirmName: name.value.trim() }) });
      closeInspect();
      toast(tr("Compte supprimé.", "Account deleted."));
      await Promise.all([loadOverview(), loadUsers()]);
    } catch (e) { toast(e.message); }
  };
}

/** What can be done of it, from its file. */
function renderFileActs(d) {
  const enc = encodeURIComponent(d.account);
  const acts = [];
  const can = (d.role || "user") === "user" && !isSelf(d);
  if (can && hasPerm("users.shadowban")) acts.push([d.shadowbanned ? tr("Ne plus masquer", "Unshadowban") : tr("Masquer", "Shadowban"), d.shadowbanned ? "eye" : "eye-off", "btn-warn", () => d.shadowbanned ? liftSanction(enc, "shadowban") : openSanction(enc, "shadowban")]);
  if (can && hasPerm("users.ban")) acts.push([d.banned ? tr("Débannir", "Unban") : tr("Bannir", "Ban"), d.banned ? "unlock" : "ban", "btn-danger", () => d.banned ? liftSanction(enc, "ban") : openSanction(enc, "ban")]);
  if (hasPerm("roles.manage") && d.role !== "owner" && !isSelf(d)) acts.push([tr("Rôle", "Role"), "shield", "btn-promote", () => openRoleModal(enc)]);
  $("#im-acts").replaceChildren(...acts.map(([label, icon, cls, run]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn " + cls;
    b.innerHTML = ico(icon) + esc(label);
    b.onclick = () => { closeInspect(); run(); };
    return b;
  }));
}

/** /admin/users/<account or name> (or legacy /admin#user=...): opens the exact account directly regardless of active filters, falling back to safe lookup. */
async function openAsked() {
  const asked = (pendingAdminUser || new URLSearchParams(location.hash.slice(1)).get("user") || "").trim();
  pendingAdminUser = "";
  if (!asked) return;
  loadUsers().catch(() => {});
  const turn = prepareInspectModal(tr("Chargement...", "Loading..."));
  try {
    const { user: d } = await api("/api/admin/users/" + encodeURIComponent(asked));
    if (turn !== inspectState.turn) return;
    renderInspectDossier(d);
    return;
  } catch (e) {
    if (turn !== inspectState.turn) return;
    if (e?.status !== 404) {
      renderInspectError(asked, e?.message, () => { pendingAdminUser = asked; void openAsked(); });
      return;
    }
  }
  await openInspectByName(asked, { scope: "any" });
}

function openSanction(enc, kind) {
  const acc = decodeURIComponent(enc);
  const u = state.users.find((x) => x.account === acc) || state.usersByAccount[acc];
  if (!u) return;
  state.sanction = { enc, kind, durationHours: 0 };
  $("#sm-title").textContent = kind === "shadowban" ? tr("Masquer · {0}", "Shadowban · {0}", u.name) : tr("Bannir · {0}", "Ban · {0}", u.name);
  $("#sm-dur-wrap").style.display = kind === "shadowban" ? "block" : "none";
  $("#sm-reason").value = "";
  document.querySelectorAll("#sm-durations .chip").forEach((c) => c.classList.toggle("active", c.dataset.h === "0"));
  $("#sanction-modal").classList.add("open");
  $("#sm-reason").focus();
}

document.querySelectorAll("#sm-durations .chip").forEach((c) => {
  c.onclick = () => {
    document.querySelectorAll("#sm-durations .chip").forEach((x) => x.classList.remove("active"));
    c.classList.add("active");
    if (state.sanction) state.sanction.durationHours = Number(c.dataset.h) || 0;
  };
});
document.querySelectorAll("#sm-presets .chip").forEach((c) => {
  c.onclick = () => { $("#sm-reason").value = c.dataset.r; };
});
$("#sm-cancel").onclick = () => $("#sanction-modal").classList.remove("open");
$("#sm-save").onclick = async () => {
  if (!state.sanction) return;
  const { enc, kind, durationHours } = state.sanction;
  try {
    await api("/api/admin/users/" + enc + "/" + kind, {
      method: "POST",
      body: JSON.stringify({ on: true, durationHours, reason: $("#sm-reason").value }),
    });
    $("#sanction-modal").classList.remove("open");
    toast(kind === "shadowban" ? tr("Compte masqué.", "Account shadowbanned.") : tr("Compte banni.", "Account banned."));
    await Promise.all([loadOverview(), loadUsers()]);
  } catch (e) { toast(e.message); }
};

async function liftSanction(enc, kind) {
  try {
    await api("/api/admin/users/" + enc + "/" + kind, { method: "POST", body: JSON.stringify({ on: false }) });
    toast(kind === "shadowban" ? tr("Compte de nouveau visible.", "Account visible again.") : tr("Compte débanni.", "Account unbanned."));
    await Promise.all([loadOverview(), loadUsers()]);
  } catch (e) { toast(e.message); }
}`
