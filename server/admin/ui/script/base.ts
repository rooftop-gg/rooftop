/** What every tab uses: what is on screen, words and dates, and asking the server. */
export const BASE = `let state = { overview: null, users: [], usersByAccount: {}, filter: "all", place: "", q: "", editing: null, sanction: null };
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const jsEnc = (v) => encodeURIComponent(String(v ?? "")).replace(/'/g, "%27");
/** One icon of the page's set, by name. */
const ico = (name, cls) => '<svg class="ico' + (cls ? " " + cls : "") + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
const pill = (cls, icon, label) => '<span class="pill ' + cls + '">' + (icon ? ico(icon) : "") + esc(label) + "</span>";
/** Someone's face. Whoever is only known by a name gets the portrait the app would give them, never someone else's face. */
const initial = (name, cls) => '<span class="ava ava-init ' + (cls || "ava-xs") + '" aria-hidden="true">' + esc((name || "?").trim().slice(0, 1).toUpperCase()) + "</span>";
const faceHtml = (path, name, cls) => '<img class="ava ' + (cls || "ava-xs") + '" src="/api/admin/face/' + esc(path) + '" data-init="' + esc((name || "?").trim().slice(0, 1).toUpperCase()) + '" alt="" loading="lazy" draggable="false">';
const face = (account, name, cls) => faceHtml("account/" + encodeURIComponent(account || "-") + "?name=" + encodeURIComponent(name || ""), name, cls);
const teamFace = (name, cls) => faceHtml("team?name=" + encodeURIComponent(name), name, cls);
const githubFace = (login, name, cls) => login ? faceHtml("github/" + encodeURIComponent(login), login, cls) : initial(name, cls);
const empty = (icon, words) => '<div class="empty">' + ico(icon) + "<span>" + esc(words) + "</span></div>";
const deviceIcon = (name) => /ios|iphone|ipad|android|mobile/i.test(name || "") ? "smartphone" : /web|site/i.test(name || "") ? "globe" : "monitor";
const pagingHtml = (offset, more, step, where) => offset || more ? '<button class="btn" type="button" data-step="-' + step + '"' + (offset ? "" : " disabled") + ">" + ico("chevron-left") + esc(tr("Précédents", "Previous")) + "</button>" + (where ? '<span class="muted">' + esc(where) + "</span>" : "") + '<button class="btn" type="button" data-step="' + step + '"' + (more ? "" : " disabled") + ">" + esc(tr("Suivants", "Next")) + ico("chevron-right") + "</button>" : "";

/** One picture over everything. */
const lightbox = $("#lightbox");
let shotFrom = null;
const closeShot = () => { lightbox.classList.remove("open"); shotFrom?.focus?.(); };
document.addEventListener("click", (e) => {
  const shot = e.target.closest?.("[data-shot]");
  if (!shot) return;
  e.preventDefault();
  e.stopPropagation();
  shotFrom = shot;
  lightbox.querySelector("img").src = shot.dataset.shot;
  lightbox.classList.add("open");
  lightbox.querySelector("button").focus();
}, true);
lightbox.onclick = closeShot;

/** Draws only what changed, and keeps focus/caret when a draft input is inside. */
function redraw(box, html) {
  if (box.dataset.shown === html) return false;
  const at = box.contains(document.activeElement) ? document.activeElement : null;
  const key = at?.dataset?.draft, caret = key ? [at.selectionStart, at.selectionEnd] : null;
  box.innerHTML = html;
  box.dataset.shown = html;
  if (key) { const again = [...box.querySelectorAll("[data-draft]")].find((x) => x.dataset.draft === key); if (again) { again.focus(); again.setSelectionRange?.(...caret); } }
  return true;
}

/** Asks in the page: gives back the words written, true for a plain yes, null when it is left. */
function ask(title, { text = "", value, yes = tr("Enregistrer", "Save"), danger = false } = {}) {
  const box = $("#ask-modal"), input = $("#ask-input"), form = box.querySelector("form");
  const from = document.activeElement;
  $("#ask-title").textContent = title;
  $("#ask-text").textContent = text;
  $("#ask-text").style.display = text ? "" : "none";
  input.style.display = value === undefined ? "none" : "";
  input.value = value ?? "";
  $("#ask-yes").textContent = yes;
  $("#ask-yes").className = "btn " + (danger ? "btn-danger" : "btn-accent");
  box.classList.add("open");
  (value === undefined ? $("#ask-yes") : input).focus();
  input.setSelectionRange(0, input.value.length, "backward");
  return new Promise((done) => {
    const end = (answer) => { box.classList.remove("open"); box.onkeydown = null; from?.focus?.(); done(answer); };
    form.onsubmit = (e) => { e.preventDefault(); const said = input.value.trim(); if (value === undefined) end(true); else if (said) end(said); };
    $("#ask-no").onclick = () => end(null);
    box.onkeydown = (e) => { if (e.key === "Escape") { e.stopPropagation(); end(null); } };
  });
}
const fmtDate = (ms) => ms ? new Date(ms).toLocaleString(ADMIN_INTL, { dateStyle: "short", timeStyle: "short" }) : "-";
const fmtAgo = (ms) => {
  if (!ms) return "-";
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return tr("il y a {0} min", "{0}m ago", Math.max(1, mins));
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return tr("il y a {0} h", "{0}h ago", hrs);
  const days = Math.floor(hrs / 24);
  return tr("il y a {0} j", "{0}d ago", days);
};
const toast = (msg) => { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); setTimeout(() => t.classList.remove("show"), 2800); };
const hasPerm = (p) => (state.overview?.actor?.permissions || bootActor?.permissions || []).includes(p);
const copyText = async (txt) => {
  try { await navigator.clipboard.writeText(txt); toast(tr("Copié : {0}", "Copied: {0}", txt)); } catch { toast(txt); }
};

const SYNTHETIC_PROFILE = /^(?:bot:|hook:|system:|pseudo:|deleted:)/i;
const SYSTEM_ACTORS = new Set(["system", "auto-guard", "auto-shield", "zenhook", "[deleted]", "anonymous", "guest"]);
const canProfileAccount = (account, name) => {
  const id = String(account || "").trim();
  const n = String(name || "").trim().toLowerCase();
  return Boolean(hasPerm("users.view") && id && !id.includes("#") && !SYNTHETIC_PROFILE.test(id) && !SYSTEM_ACTORS.has(id.toLowerCase()) && !SYSTEM_ACTORS.has(n));
};
const canProfileName = (name) => {
  const clean = String(name || "").trim().replace(/^@+/, "").trim();
  return Boolean(hasPerm("users.view") && clean && clean !== "-" && clean !== "?" && !SYSTEM_ACTORS.has(clean.toLowerCase()));
};
/** One unified interactive profile trigger across every admin tab and modal. userTrigger NEVER falls back to name lookup. */
function profileLink({ account = "", name = "", team = false, byName = false, avatar = true, avaCls = "ava-xs", cls = "", label = "", sub = "", push = false } = {}) {
  const shown = String(label || name || account || "?");
  const faceImg = avatar ? (team && !account ? teamFace(name || shown, avaCls) : face(account, name || shown, avaCls)) : "";
  const inner = faceImg + '<span class="prof-name">' + esc(shown) + "</span>" + (sub ? '<span class="muted">' + esc(sub) + "</span>" : "");
  const tip = tr("Ouvrir le profil de {0}", "Open {0}'s profile", name || shown);
  if (canProfileAccount(account, name)) {
    return '<button type="button" class="prof-link' + (cls ? " " + cls : "") + '" data-profile="' + esc(account) + '"' + (push ? ' data-profile-push="1"' : "") + ' title="' + esc(tip) + '">' + inner + "</button>";
  }
  if (byName && !account && canProfileName(name)) {
    return '<button type="button" class="prof-link' + (cls ? " " + cls : "") + '" data-profile-name="' + esc(name) + '" data-profile-scope="' + (team ? "team" : "any") + '"' + (push ? ' data-profile-push="1"' : "") + ' title="' + esc(tip) + '">' + inner + "</button>";
  }
  return '<span class="cell' + (cls ? " " + cls : "") + '">' + faceImg + "<strong>" + esc(shown) + "</strong>" + (sub ? '<span class="muted">' + esc(sub) + "</span>" : "") + "</span>";
}
const userTrigger = (account, name, opts = {}) => profileLink({ account, name, byName: false, ...opts });
const nameTrigger = (name, opts = {}) => profileLink({ name, byName: true, ...opts });

/** Capture-phase profile click handler: works inside Kanban cards, summaries, candidate cards, and top-layer dialogs. */
document.addEventListener("click", (ev) => {
  const prof = ev.target.closest?.("[data-profile], [data-profile-name]");
  if (!prof || !hasPerm("users.view")) return;
  ev.preventDefault();
  ev.stopPropagation();
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  const push = prof.dataset.profilePush === "1";
  if (prof.dataset.profile) openInspect(encodeURIComponent(prof.dataset.profile), { push });
  else if (prof.dataset.profileName) openInspectByName(prof.dataset.profileName, { scope: prof.dataset.profileScope || "any", push });
}, true);

/** What a press does is named on the button: the page runs no script written in its HTML. */
const DOES = { openInspect: (a) => openInspect(a), openRoleModal: (a) => openRoleModal(a), openSanction: (a, b) => openSanction(a, b), liftSanction: (a, b) => liftSanction(a, b), removeIso: (a, b) => removeIso(a, b) };
document.addEventListener("click", (ev) => {
  const b = ev.target.closest?.("[data-press]"), c = ev.target.closest?.(".copyable[data-copy]");
  if (b) DOES[b.dataset.press]?.(b.dataset.a, b.dataset.b);
  else if (c) copyText(c.dataset.copy);
});

document.addEventListener("error", (ev) => {
  const el = ev.target;
  if (el && el.tagName === "IMG" && el.classList.contains("ava")) {
    const sp = document.createElement("span");
    sp.className = el.className + " ava-init";
    sp.textContent = el.dataset.init || "?";
    el.replaceWith(sp);
  }
}, true);

/** Runs it at a press; at a second one within four seconds, when it asks to be sure. */
function onSure(button, question, run) {
  const label = button.innerHTML;
  let sure = !question;
  button.onclick = async (ev) => {
    ev.stopPropagation();
    if (!sure) {
      sure = true;
      button.textContent = question;
      setTimeout(() => { sure = false; button.innerHTML = label; }, 4000);
      return;
    }
    button.disabled = true;
    try { await run(); } catch (e) { toast(e.message); } finally { button.disabled = false; }
  };
}

/** Before what cannot be undone: a passkey, or a code by mail where there is none. */
async function proveAgain(asked) {
  const title = tr("Confirme que c'est toi", "Confirm it's you"), left = () => new Error(tr("Action annulée.", "Action cancelled."));
  if (asked.ids.length && canKey(asked.rpId)) {
    if (!await ask(title, { text: tr("Cette action demande ta clé d'accès.", "This action requires your passkey."), yes: tr("Utiliser ma clé", "Use my passkey") })) throw left();
    const passkey = await useKey(asked).catch(() => null);
    if (passkey && (await postTo("/api/admin/proof", { passkey })).ok) return;
  }
  const choices = await proofChoices();
  if (choices.emailPassword && !choices.emailCode) {
    let text = tr("Entre ton mot de passe pour confirmer cette action.", "Enter your password to confirm this action.");
    for (;;) {
      const pw = await ask(title, { text, value: "", yes: tr("Confirmer", "Confirm") });
      if (!pw) throw left();
      try { await readPassword(pw); break; } catch (e) { text = e.message; }
    }
    if (!(await postTo("/api/admin/proof")).ok) throw new Error(tr("La confirmation n'a pas été acceptée.", "Confirmation was not accepted."));
    return;
  }
  if (!await ask(title, { text: tr("Un code va être envoyé à l'adresse de ton compte.", "A code will be sent to your account email."), yes: tr("Recevoir un code", "Receive a code") })) throw left();
  let text = tr("Code envoyé à {0}.", "Code sent to {0}.", await mailCode());
  for (;;) {
    const code = await ask(title, { text, value: "", yes: tr("Confirmer", "Confirm") });
    if (!code) throw left();
    try { await readCode(code); break; } catch (e) { text = e.message; }
  }
  if (!(await postTo("/api/admin/proof")).ok) throw new Error(tr("La confirmation n'a pas été acceptée.", "Confirmation was not accepted."));
}

async function api(url, opts) {
  const r = await fetch(url, { headers: { "content-type": "application/json" }, ...opts });
  const data = await r.json().catch(() => ({}));
  // Signed out, from here or from another device: nothing of the admin stays on this screen.
  if (r.status === 401) { location.reload(); return new Promise(() => {}); }
  if (r.status === 403 && data.prove) { await proveAgain(data.prove); return api(url, opts); }
  if (!r.ok) { const err = new Error(data.error || tr("Erreur réseau", "Network error")); err.status = r.status; throw err; }
  return data;
}`
