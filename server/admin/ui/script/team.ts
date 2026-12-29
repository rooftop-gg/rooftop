/** The team, its roles, and the log. */
export const TEAM = `/** Role display label for /admin. */
function roleLabel(r) {
  if (r === "owner") return tr("Propriétaire", "Owner");
  if (r === "team") return state.overview?.standalone ? tr("Équipe", "Team") : tr("Équipe Rooftop", "Rooftop Team");
  return tr("Aucun rôle", "No role");
}

/** Localized labels & descriptions for server-provided permission ids. */
function permInfo(p) {
  const id = typeof p === "string" ? p : p.id;
  const known = {
    "users.view": [tr("Voir les comptes", "View accounts"), tr("Accéder à cette page, score de risque et comptes liés (sans e-mail ni IP)", "Access this page, risk score, and linked accounts (without email or IP)")],
    "users.pii": [tr("E-mails & IP", "Emails & IPs"), tr("Consulter les e-mails, empreintes IP masquées, lieu et annuaire (propriétaires)", "View emails, masked IP hashes, location, and directory (owners)")],
    "users.shadowban": [tr("Masquer un compte", "Shadowban account"), tr("Masquer silencieusement un compte (temporaire ou permanent)", "Silently shadowban an account (temporary or permanent)")],
    "users.isolate": [tr("Isolation mutuelle", "Mutual isolation"), tr("Empêcher deux comptes de jamais se croiser", "Prevent two accounts from ever seeing each other")],
    "users.ban": [tr("Bannir (global)", "Ban (global)"), tr("Bannir un compte de toute la plateforme (propriétaires)", "Ban an account across the entire platform (owners)")],
    "users.delete": [tr("Supprimer un compte", "Delete account"), tr("Purger définitivement un compte (messages anonymisés) (propriétaires)", "Permanently purge an account with anonymized messages (owners)")],
    "feedback.manage": [tr("Retours & cartes", "Feedback & cards"), tr("Lire les retours des joueurs, leur répondre et tenir les cartes de travail", "Read player feedback, reply to players, and manage work cards")],
    "content.moderate": [tr("Modérer le contenu", "Moderate content"), tr("Supprimer des messages ou notes", "Delete messages or notes")],
    "roles.manage": [tr("Gérer l'équipe", "Manage team"), tr("Gérer les rôles, les permissions et les protections (propriétaires)", "Manage roles, permissions, and safety guards (owners)")],
    "audit.view": [tr("Journal d'audit", "Audit log"), tr("Consulter et exporter l'historique des actions admin", "View and export admin action history")],
    "audit.delete": [tr("Vider le journal", "Clear audit log"), tr("Supprimer une entrée ou vider le journal d'audit (propriétaires)", "Delete an entry or clear the audit log (owners)")],
  }[id];
  if (known) return { label: known[0], desc: known[1] };
  return { label: (typeof p === "object" ? p.label : "") || id, desc: (typeof p === "object" ? p.desc : "") || "" };
}

let staff = [];
let staffAsked = 0;
let smtpDirty = false;
let authMethodsDirty = false;
let lastSmtpSource = "";
async function loadStaff() {
  staff = (await api("/api/admin/users?filter=staff")).users;
  for (const u of staff) state.usersByAccount[u.account] = u;
  await findStaff();
}

function paintServerInfo() {
  const addrEl = $("#server-addr-val");
  if (addrEl) addrEl.textContent = location.origin;
  const verPill = $("#server-version-pill");
  const ver = state.overview?.version || home?.data?.server?.version || "";
  if (verPill) verPill.innerHTML = ver ? pill("pill-ok", "package", "Rooftop v" + ver) : "";
}

function syncAuthSmtpWarning() {
  const warn = $("#am-smtp-warn");
  if (!warn) return;
  const codeOn = Boolean($("#am-code")?.checked);
  const noSmtp = lastSmtpSource === "none";
  warn.hidden = !(codeOn && noSmtp);
  if (!warn.hidden) {
    warn.textContent = tr(
      "Aucun serveur SMTP configuré : les membres utiliseront le mot de passe tant que SMTP n'est pas renseigné ci-dessous.",
      "No SMTP server configured yet: members will default to password sign-in until SMTP is set below.",
    );
  }
}

async function loadSettings() {
  paintServerInfo();
  if (!hasPerm("roles.manage")) return;
  await Promise.all([loadAuthMethods(), loadSmtp()]);
  syncAuthSmtpWarning();
}

$("#server-addr-copy")?.addEventListener("click", () => copyText(location.origin));
$("#server-ops-copy")?.addEventListener("click", () => copyText($("#server-ops-cmd")?.textContent || ""));

function setAuthMethodsMsg(text, tone) {
  const el = $("#am-msg");
  if (!el) return;
  el.hidden = !text;
  el.className = "smtp-msg " + (tone || "muted");
  el.textContent = text || "";
}

function paintAuthMethods(cfg, force = false) {
  const card = $("#auth-methods-card");
  if (!card) return;
  if (!cfg) { card.style.display = "none"; return; }
  card.style.display = hasPerm("roles.manage") ? "" : "none";
  const pillSlot = $("#auth-methods-pill");
  if (pillSlot) {
    if (cfg.source === "admin") pillSlot.innerHTML = pill("pill-ok", "check", tr("Personnalisé (Admin)", "Custom (Admin)"));
    else if (cfg.source === "env") pillSlot.innerHTML = pill("pill-ok", "check", tr("Configuré (Env)", "Configured (Env)"));
    else pillSlot.innerHTML = pill("", "info", tr("Par défaut", "Default"));
  }
  $("#am-clear").hidden = cfg.source !== "admin";
  if (!force && authMethodsDirty) return;
  $("#am-code").checked = !!cfg.emailCode;
  $("#am-password").checked = !!cfg.emailPassword;
  $("#am-passkey").checked = !!cfg.passkey;
  syncAuthSmtpWarning();
}

async function loadAuthMethods() {
  try {
    const res = await api("/api/admin/auth-methods");
    paintAuthMethods(res.authMethods);
  } catch {
    const card = $("#auth-methods-card");
    if (card) card.style.display = "none";
  }
}

for (const id of ["#am-code", "#am-password", "#am-passkey"]) {
  $(id)?.addEventListener("change", () => { authMethodsDirty = true; syncAuthSmtpWarning(); });
}

$("#auth-methods-form").onsubmit = async (e) => {
  e.preventDefault();
  const payload = {
    emailCode: $("#am-code").checked,
    emailPassword: $("#am-password").checked,
    passkey: $("#am-passkey").checked,
  };
  if (!payload.emailCode && !payload.emailPassword) {
    const msg = tr("Garde au moins une méthode de compte (code e-mail ou mot de passe).", "Keep at least one account method (email code or password).");
    setAuthMethodsMsg(msg, "err");
    toast(msg);
    return;
  }
  const btn = $("#am-save");
  btn.disabled = true;
  setAuthMethodsMsg("", "muted");
  try {
    const res = await api("/api/admin/auth-methods", { method: "POST", body: JSON.stringify(payload) });
    authMethodsDirty = false;
    paintAuthMethods(res.authMethods, true);
    setAuthMethodsMsg(tr("Méthodes de connexion enregistrées.", "Login methods saved."), "ok");
    toast(tr("Méthodes de connexion enregistrées.", "Login methods saved."));
  } catch (err) {
    const msg = err.message === "no_account_method"
      ? tr("Garde au moins une méthode de compte (code e-mail ou mot de passe).", "Keep at least one account method (email code or password).")
      : err.message;
    setAuthMethodsMsg(msg, "err");
    toast(msg);
  } finally { btn.disabled = false; }
};

onSure($("#am-clear"), tr("Réinitialiser les méthodes de connexion par défaut ?", "Reset login methods to defaults?"), async () => {
  const res = await api("/api/admin/auth-methods", { method: "DELETE" });
  authMethodsDirty = false;
  paintAuthMethods(res.authMethods, true);
  setAuthMethodsMsg(tr("Méthodes de connexion réinitialisées.", "Login methods reset."), "muted");
  toast(tr("Méthodes de connexion réinitialisées.", "Login methods reset."));
});

function smtpErrorLabel(code) {
  if (code === "invalid_host") return tr("Hôte SMTP invalide.", "Invalid SMTP host.");
  if (code === "invalid_port") return tr("Port SMTP invalide (1-65535).", "Invalid SMTP port (1-65535).");
  if (code === "invalid_from") return tr("Expéditeur invalide (ex. Rooftop <noreply@example.com>).", "Invalid sender (e.g. Rooftop <noreply@example.com>).");
  if (code === "invalid_to") return tr("Entre une adresse e-mail valide.", "Enter a valid recipient email.");
  if (code === "not_configured") return tr("Aucun serveur SMTP configuré.", "No SMTP server configured yet.");
  return tr("Échec du test SMTP : {0}", "SMTP test failed: {0}", code || "error");
}

function setSmtpMsg(text, tone) {
  const el = $("#smtp-msg");
  if (!el) return;
  el.hidden = !text;
  el.className = "smtp-msg " + (tone || "muted");
  el.textContent = text || "";
}

function paintSmtp(cfg, force = false) {
  const card = $("#smtp-card");
  if (!card) return;
  if (!cfg) { card.style.display = "none"; return; }
  lastSmtpSource = cfg.source || "none";
  card.style.display = hasPerm("roles.manage") ? "" : "none";
  syncAuthSmtpWarning();
  const pillSlot = $("#smtp-pill");
  if (pillSlot) {
    if (cfg.source === "admin") pillSlot.innerHTML = pill("pill-ok", "check", tr("Configuré (Admin)", "Configured (Admin)"));
    else if (cfg.source === "env") pillSlot.innerHTML = pill("pill-ok", "check", tr("Configuré (Env)", "Configured (Env)"));
    else if (cfg.source === "resend") pillSlot.innerHTML = pill("pill-ok", "check", tr("Actif (Resend)", "Active (Resend)"));
    else pillSlot.innerHTML = pill("pill-warn", "alert", tr("Logs uniquement (sans SMTP)", "Logs only (no SMTP)"));
  }
  const note = $("#smtp-note");
  if (note) {
    note.textContent = cfg.source === "resend"
      ? tr("Géré par l'API Resend sur cet hôte. Enregistrer un SMTP personnalisé le remplace.", "Managed by Resend API on this host. Saving custom SMTP overrides it.")
      : tr("Codes de connexion à 6 chiffres. Fonctionne avec tout serveur SMTP standard (Brevo, Resend, Mailgun, SES, Postmark, OVH, Fastmail...).", "6-digit login codes. Works with any standard SMTP server (Brevo, Resend, Mailgun, SES, Postmark, OVH, Fastmail...).");
  }
  $("#smtp-clear").hidden = cfg.source !== "admin";
  if (!force && smtpDirty) return;
  $("#smtp-host").value = cfg.host || "";
  $("#smtp-port").value = String(cfg.port || (cfg.secure ? 465 : 587));
  $("#smtp-secure").value = cfg.secure ? "1" : "0";
  $("#smtp-from").value = cfg.from || "";
  $("#smtp-user").value = cfg.user || "";
  const passIn = $("#smtp-pass");
  passIn.value = "";
  passIn.placeholder = cfg.hasPass ? tr("Enregistré (laisser vide pour conserver)", "Saved (leave blank to keep)") : tr("Mot de passe SMTP", "SMTP password");
}

async function loadSmtp() {
  try {
    const res = await api("/api/admin/smtp");
    paintSmtp(res.smtp);
  } catch {
    const card = $("#smtp-card");
    if (card) card.style.display = "none";
  }
}

function readSmtpForm() {
  return {
    host: $("#smtp-host").value.trim(),
    port: Number($("#smtp-port").value) || ($("#smtp-secure").value === "1" ? 465 : 587),
    secure: $("#smtp-secure").value === "1",
    from: $("#smtp-from").value.trim(),
    user: $("#smtp-user").value.trim(),
    pass: $("#smtp-pass").value,
  };
}

for (const id of ["#smtp-host", "#smtp-port", "#smtp-secure", "#smtp-from", "#smtp-user", "#smtp-pass"]) {
  $(id)?.addEventListener("input", () => { smtpDirty = true; });
  $(id)?.addEventListener("change", () => { smtpDirty = true; });
}

$("#smtp-secure").onchange = () => {
  smtpDirty = true;
  const sec = $("#smtp-secure").value === "1";
  const p = $("#smtp-port");
  if ((sec && p.value === "587") || (!sec && p.value === "465")) p.value = sec ? "465" : "587";
};

$("#smtp-form").onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("#smtp-save");
  btn.disabled = true;
  setSmtpMsg("", "muted");
  try {
    const res = await api("/api/admin/smtp", { method: "POST", body: JSON.stringify(readSmtpForm()) });
    smtpDirty = false;
    paintSmtp(res.smtp, true);
    setSmtpMsg(tr("Réglages SMTP enregistrés.", "SMTP settings saved."), "ok");
    toast(tr("Réglages SMTP enregistrés.", "SMTP settings saved."));
  } catch (err) {
    const msg = smtpErrorLabel(err.message);
    setSmtpMsg(msg, "err");
    toast(msg);
  } finally { btn.disabled = false; }
};

onSure($("#smtp-clear"), tr("Effacer les réglages SMTP enregistrés ?", "Clear saved SMTP settings?"), async () => {
  const res = await api("/api/admin/smtp", { method: "DELETE" });
  smtpDirty = false;
  paintSmtp(res.smtp, true);
  setSmtpMsg(tr("Réglages SMTP réinitialisés.", "SMTP settings cleared."), "muted");
  toast(tr("Réglages SMTP réinitialisés.", "SMTP settings cleared."));
});

$("#smtp-test-btn").onclick = async () => {
  const to = $("#smtp-test-to").value.trim();
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    const msg = tr("Entre une adresse e-mail valide.", "Enter a valid recipient email.");
    setSmtpMsg(msg, "err");
    toast(msg);
    return;
  }
  const btn = $("#smtp-test-btn");
  btn.disabled = true;
  setSmtpMsg(tr("Envoi...", "Sending..."), "muted");
  try {
    const payload = { to, ...readSmtpForm() };
    const res = await api("/api/admin/smtp/test", { method: "POST", body: JSON.stringify(payload) });
    const msg = tr("E-mail de test envoyé à {0}.", "Test email sent to {0}.", res.to || to);
    setSmtpMsg(msg, "ok");
    toast(msg);
  } catch (err) {
    const msg = smtpErrorLabel(err.message);
    setSmtpMsg(msg, "err");
    toast(msg);
  } finally { btn.disabled = false; }
};

/** The team, and with something typed, anyone else it could be: they join from here. */
async function findStaff() {
  const q = $("#staff-q").value.trim().toLowerCase();
  const turn = ++staffAsked;
  const ours = staff.filter((u) => [u.name, u.email, u.account].some((v) => (v || "").toLowerCase().includes(q)))
    .sort((a, b) => (b.role === "owner") - (a.role === "owner") || a.name.localeCompare(b.name, ADMIN_INTL));
  renderStaff(ours, [], q);
  if (q.length < 2 || !hasPerm("roles.manage")) return;
  const found = (await api("/api/admin/users?q=" + encodeURIComponent(q))).users;
  if (turn !== staffAsked) return;
  for (const u of found) state.usersByAccount[u.account] = u;
  // Someone found by the name of a server they are in is not who was typed.
  const named = (u) => [u.name, u.email, u.account, ...u.previousHandles].some((v) => (v || "").toLowerCase().includes(q));
  renderStaff(ours, found.filter((u) => u.role === "user" && named(u)).slice(0, 8), q);
}

function renderStaff(ours, others, q) {
  const label = (id) => permInfo(state.overview?.allPermissions.find((p) => p.id === id) || id).label;
  const line = (u) => {
    const may = u.role === "owner" ? '<span class="pill pill-place-owner">' + ico("star") + esc(tr("Propriétaire, tous les droits", "Owner, full permissions")) + "</span>"
      : u.role === "team" ? u.permissions.map((p) => '<span class="pill">' + esc(label(p)) + "</span>").join("") : '<span class="muted">' + esc(tr("Pas dans l’équipe", "Not on the team")) + "</span>";
    const act = !hasPerm("roles.manage") || u.role === "owner" ? ""
      : '<button class="btn btn-promote" data-press="openRoleModal" data-a="' + jsEnc(u.account) + '">' + (u.role === "team" ? ico("pencil") + esc(tr("Modifier", "Edit")) : ico("user-plus") + esc(tr("Ajouter", "Add"))) + "</button>";
    return '<tr><td><div class="user-cell"><button type="button" class="prof-ava" data-profile="' + esc(u.account) + '" title="' + esc(tr("Ouvrir le profil de {0}", "Open {0}'s profile", u.name)) + '" aria-label="' + esc(tr("Ouvrir le profil de {0}", "Open {0}'s profile", u.name)) + '">' + avaHtml(u) + '</button><div class="user-meta">' + userTrigger(u.account, u.name, { avatar: false }) + (u.email ? '<div class="muted">' + esc(u.email) + "</div>" : "") + "</div></div></td><td>" + may + "</td><td>" + act + "</td></tr>";
  };
  $("#staff-body").innerHTML = [...ours, ...others].map(line).join("") || '<tr><td colspan="3" class="muted">' + esc(q ? tr("Personne à ce nom.", "Nobody matches that search.") : tr("Personne dans l’équipe.", "Nobody on the team yet.")) + "</td></tr>";
}
let staffWait = 0;
$("#staff-q").oninput = () => { clearTimeout(staffWait); staffWait = setTimeout(() => findStaff().catch((e) => toast(e.message)), 200); };

let auditRows = [];
async function loadAudit() {
  auditRows = (await api("/api/admin/audit?limit=500")).entries;
  $("#audit-clear").style.display = hasPerm("audit.delete") && auditRows.length ? "" : "none";
  renderAudit();
}

function renderAudit() {
  const q = $("#audit-q").value.trim().toLowerCase();
  const erase = hasPerm("audit.delete");
  $("#audit-body").innerHTML = auditRows.filter((e) => [e.actor_name, e.agent, e.action, e.target_name, e.reason].some((v) => (v || "").toLowerCase().includes(q))).map((e) =>
    '<tr><td class="muted">' + esc(fmtDate(e.created)) + '</td><td><span class="cell">' + userTrigger(e.actor_account, e.actor_name) + (e.agent ? pill("", "terminal", tr("via {0}", "via {0}", e.agent)) : "") + "</span></td><td><code>" + esc(e.action) + "</code></td><td>"
    + (e.target_account ? userTrigger(e.target_account, e.target_name || e.target_account) : esc(e.target_name || "-"))
    + '</td><td class="muted">' + esc(e.reason || "-") + "</td><td>" + (erase ? '<button class="btn" data-entry="' + e.id + '">' + ico("trash-2") + esc(tr("Effacer", "Delete")) + "</button>" : "") + "</td></tr>"
  ).join("") || '<tr><td colspan="6" class="muted">' + esc(tr("Aucune entrée.", "No entries.")) + "</td></tr>";
  $("#audit-body").querySelectorAll("[data-entry]").forEach((b) => onSure(b, tr("Confirmer ?", "Confirm?"), async () => {
    await api("/api/admin/audit/" + b.dataset.entry, { method: "DELETE" });
    await loadAudit();
  }));
}
$("#audit-q").oninput = renderAudit;
onSure($("#audit-clear"), tr("Confirmer : tout effacer ?", "Confirm: clear all entries?"), async () => {
  await api("/api/admin/audit", { method: "DELETE", body: JSON.stringify({ confirm: true }) });
  toast(tr("Journal vidé.", "Audit log cleared."));
  await loadAudit();
});

function openRoleModal(enc) {
  const acc = decodeURIComponent(enc);
  const u = state.usersByAccount[acc] || state.users.find((x) => x.account === acc);
  if (!u || !state.overview) return;
  state.editing = u;
  $("#rm-title").textContent = tr("Équipe Rooftop · {0}", "Rooftop Team · {0}", u.name);
  const sel = $("#rm-role");
  // Opened for someone outside the team, it is to take them in.
  sel.innerHTML = ["user", "team"].map((r) =>
    '<option value="' + esc(r) + '"' + (r === "team" ? " selected" : "") + ">" + esc(roleLabel(r)) + "</option>"
  ).join("");
  // What a member of the team may do: the owners' rights are never given here.
  const base = state.overview.roles.team;
  $("#rm-perms").innerHTML = state.overview.allPermissions.filter((p) => !p.ownerOnly && p.id !== "users.view").map((p) => {
    const info = permInfo(p);
    return '<label class="perm-row"><span>' + esc(info.label) + '<br><span class="muted">' + esc(info.desc) + '</span></span><input type="checkbox" value="' + esc(p.id) + '"' + ((u.role === "team" ? u.permissions : base).includes(p.id) ? " checked" : "") + "></label>";
  }).join("");
  sel.onchange = () => { $("#rm-perms").style.display = sel.value === "team" ? "" : "none"; };
  sel.onchange();
  $("#rm-reason").value = "";
  $("#role-modal").classList.add("open");
}

$("#rm-cancel").onclick = () => $("#role-modal").classList.remove("open");
$("#rm-save").onclick = async () => {
  const u = state.editing;
  if (!u) return;
  const role = $("#rm-role").value;
  const base = state.overview.roles.team;
  const permissions = Object.fromEntries([...document.querySelectorAll("#rm-perms input")].filter((i) => i.checked !== base.includes(i.value)).map((i) => [i.value, i.checked]));
  try {
    await api("/api/admin/users/" + encodeURIComponent(u.account) + "/role", { method: "POST", body: JSON.stringify({ role, permissions, reason: $("#rm-reason").value }) });
    $("#role-modal").classList.remove("open");
    toast(tr("Équipe Rooftop mise à jour.", "Rooftop Team updated."));
    await Promise.all([loadOverview(), loadUsers(), loadStaff()]);
  } catch (e) { toast(e.message); }
};`
