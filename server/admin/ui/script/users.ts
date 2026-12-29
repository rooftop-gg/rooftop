/** The list of accounts. */
export const USERS = `let usersTurn = 0;
async function loadUsers() {
  const turn = ++usersTurn;
  const qs = new URLSearchParams({ q: state.q, filter: state.filter });
  if (state.place) qs.set("place", state.place);
  const data = await api("/api/admin/users?" + qs);
  if (turn !== usersTurn) return;
  state.users = data.users;
  for (const u of data.users) state.usersByAccount[u.account] = u;
  renderUsers();
  fillIsoSelects();
}

function fillIsoSelects() {
  const opts = state.users.map((u) => '<option value="' + esc(u.account) + '">' + esc(u.name) + (u.email ? " (" + esc(u.email) + ")" : "") + "</option>").join("");
  $("#iso-a").innerHTML = opts;
  $("#iso-b").innerHTML = opts;
}

const avaHtml = (u) => face(u.account, u.name, "ava-md");

function placeBadgesHtml(places) {
  if (!places || !places.length) return "";
  return places.map((p) => {
    const cls = p.role === "owner" ? "pill-place-owner" : p.role === "admin" ? "pill-place-admin" : p.role === "mod" ? "pill-place-mod" : "pill-place";
    const lbl = p.role === "owner" ? tr("Propriétaire", "Owner") : p.role === "admin" ? tr("Admin", "Admin") : p.role === "mod" ? tr("Mod", "Mod") : tr("Membre", "Member");
    return '<span class="pill ' + cls + '" title="' + esc(tr("Rejoint : {0}", "Joined: {0}", fmtDate(p.joined))) + '">' + esc(p.name) + " · " + esc(lbl) + "</span>";
  }).join("");
}

function renderUsers() {
  const body = $("#users-body");
  if (!state.users.length) { body.innerHTML = '<tr><td colspan="5" class="muted">' + esc(tr("Aucun compte trouvé.", "No accounts found.")) + "</td></tr>"; return; }
  const canPii = hasPerm("users.pii");
  body.innerHTML = state.users.map((u) => {
    const enc = jsEnc(u.account);
    const emailHtml = u.email
      ? '<span class="muted copyable" data-copy="' + esc(u.email) + '" title="' + esc(tr("Cliquer pour copier", "Click to copy")) + '">' + esc(u.email) + "</span>"
      : '<span class="muted">' + esc(canPii ? tr("E-mail inconnu", "Unknown email") : tr("Réservé aux propriétaires", "Owners only")) + "</span>";
    const ipHtml = u.lastIp
      ? '<div class="mono copyable" data-copy="' + esc(u.lastIp) + '" title="' + esc(tr("Cliquer pour copier", "Click to copy")) + '">' + esc(u.lastIp) + (u.ips.length > 1 ? ' <span class="muted">(+' + (u.ips.length - 1) + ")</span>" : "") + "</div>"
      : '<div class="muted">' + esc(canPii ? tr("Aucune adresse", "No address") : tr("Réservé aux propriétaires", "Owners only")) + "</div>";
    const ageHtml = u.createdAt
      ? '<div class="muted">' + esc(tr("Créé {0}", "Created {0}", fmtAgo(u.createdAt))) + (u.location ? " · " + esc(u.location) : "") + "</div>"
      : (u.placeJoined ? '<div class="muted">' + esc(tr("Rejoint {0}", "Joined {0}", fmtAgo(u.placeJoined))) + "</div>" : '<div class="muted">' + esc(tr("Vu {0}", "Seen {0}", fmtAgo(u.seen))) + "</div>");
    const badges = [
      u.role !== "user" ? '<span class="pill pill-role">' + ico("shield") + esc(roleLabel(u.role)) + "</span>" : "",
      u.shadowbanned ? '<span class="pill pill-shadow">' + ico("eye-off") + esc(tr("Masqué", "Shadowbanned")) + (u.shadowbanUntil ? " · " + esc(fmtDate(u.shadowbanUntil)) : "") + "</span>" : "",
      u.banned ? '<span class="pill pill-ban">' + ico("ban") + esc(tr("Banni", "Banned")) + "</span>" : "",
      placeBadgesHtml(u.places),
      !u.shadowbanned && !u.banned && u.role === "user" && (!u.places || !u.places.length) ? '<span class="pill pill-ok">' + esc(tr("Actif", "Active")) + "</span>" : "",
    ].join("");
    const altPills = u.linkedAlts.slice(0, 3).map((a) =>
      '<button type="button" class="pill pill-alt pill-btn" data-profile="' + esc(a.account) + '" title="' + esc(a.reasons.join(" · ")) + '">' + ico("link") + esc(a.name) + (a.banned ? " (" + esc(tr("Banni", "Banned")) + ")" : a.shadowbanned ? " (" + esc(tr("Masqué", "Shadowbanned")) + ")" : "") + " · " + a.score + "%</button>"
    ).join("");
    const signals = [
      u.risk >= 40 ? '<span class="pill pill-ban">' + esc(tr("Risque {0}", "Risk {0}", u.risk)) + "</span>" : "",
      altPills,
      u.linkedAlts.length > 3 ? '<span class="muted">' + esc(tr("+{0} autres", "+{0} more", u.linkedAlts.length - 3)) + "</span>" : "",
      u.isolations ? '<span class="pill pill-role">' + esc(tr("{0} isolé", "{0} isolated", u.isolations)) + "</span>" : "",
    ].join("") || '<span class="muted">-</span>';
    const btns = [];
    btns.push('<button class="btn" data-press="openInspect" data-a="' + enc + '">' + ico("file-text") + esc(tr("Dossier", "File")) + "</button>");
    if (hasPerm("roles.manage") && u.role !== "owner") {
      const roleTip = esc(tr("Rôle dans l’équipe", "Team role"));
      btns.push('<button class="btn btn-icon btn-promote" title="' + roleTip + '" aria-label="' + roleTip + '" data-press="openRoleModal" data-a="' + enc + '">' + ico("shield") + "</button>");
    }
    if (hasPerm("users.shadowban") && u.role === "user") {
      const sbTip = esc(tr("Masquer (shadowban)", "Shadowban"));
      btns.push(u.shadowbanned
        ? '<button class="btn btn-warn" data-press="liftSanction" data-a="' + enc + '" data-b="shadowban">' + ico("eye") + esc(tr("Ne plus masquer", "Unshadowban")) + "</button>"
        : '<button class="btn btn-icon btn-warn" title="' + sbTip + '" aria-label="' + sbTip + '" data-press="openSanction" data-a="' + enc + '" data-b="shadowban">' + ico("eye-off") + "</button>");
    }
    if (hasPerm("users.ban") && u.role === "user") {
      const banTip = esc(tr("Bannir", "Ban"));
      btns.push(u.banned
        ? '<button class="btn btn-danger" data-press="liftSanction" data-a="' + enc + '" data-b="ban">' + ico("unlock") + esc(tr("Débannir", "Unban")) + "</button>"
        : '<button class="btn btn-icon btn-danger" title="' + banTip + '" aria-label="' + banTip + '" data-press="openSanction" data-a="' + enc + '" data-b="ban">' + ico("ban") + "</button>");
    }
    const prevHandlesHtml = (u.previousHandles || []).length
      ? '<div class="muted">' + esc(tr("ex-{0}", "formerly {0}", u.previousHandles.slice(0, 3).join(", "))) + "</div>"
      : "";
    return "<tr>"
      + '<td><div class="user-cell"><button type="button" class="prof-ava" data-profile="' + esc(u.account) + '" title="' + esc(tr("Ouvrir le profil de {0}", "Open {0}'s profile", u.name)) + '" aria-label="' + esc(tr("Ouvrir le profil de {0}", "Open {0}'s profile", u.name)) + '">' + avaHtml(u) + '</button><div class="user-meta"><div class="user-name-row">' + userTrigger(u.account, u.name, { avatar: false }) + (u.recent ? '<span class="pill pill-new">' + esc(tr("Nouveau", "New")) + "</span>" : "") + "</div>" + prevHandlesHtml + emailHtml + (u.shadowReason ? '<div class="muted">' + esc(u.shadowReason) + "</div>" : "") + "</div></div></td>"
      + "<td>" + ipHtml + ageHtml + "</td>"
      + "<td>" + badges + "</td>"
      + "<td>" + signals + "</td>"
      + '<td><div class="actions">' + btns.join("") + "</div></td>"
      + "</tr>";
  }).join("");
}`
