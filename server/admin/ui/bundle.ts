import { createHash } from 'node:crypto'
import type { AdminExtensionUI } from '../extension'
import { popups, tabs } from './body'
import { HOME_STYLE } from './home-style'
import { ADMIN_EXTRA_LOCALES, ADMIN_LANG_CATALOGS, adminI18nScript, type AdminExtraLocale } from './i18n'
import { DOOR_SPRITE, ico, SPRITE } from './icons'
import { DOOR_STYLE, ROOFTOP_FAVICONS, ROOFTOP_FAVICON_SVG, ROOFTOP_TOKENS } from './look'
import { ACCOUNT } from './script/account'
import { AUDIO } from './script/audio'
import { BASE } from './script/base'
import { DROPDOWN } from './script/dropdown'
import { HOME } from './script/home'
import { ISOLATIONS } from './script/isolations'
import { LIVE } from './script/live'
import { NODES } from './script/nodes'
import { OVERVIEW } from './script/overview'
import { PROVE } from './script/prove'
import { REPORTS } from './script/reports'
import { START } from './script/start'
import { STREAM } from './script/stream'
import { TABS } from './script/tabs'
import { TEAM } from './script/team'
import { USERS } from './script/users'
import { STYLE } from './style'

export interface StaticAdminBundle {
  hash: string
  doorHash: string
  doorHtml: string
  doorCss: string
  doorJs: string
  appHtml: string
  css: string
  js: string
  favicon: string
  langs: Record<AdminExtraLocale, string>
  doorLangs: Record<AdminExtraLocale, string>
}

/** Strict admin CSP: zero inline scripts, zero eval, same-origin API/assets only. */
export const STATIC_ADMIN_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"

const APP_SCRIPT = [
  BASE, DROPDOWN, OVERVIEW, USERS, ACCOUNT, ISOLATIONS, TEAM, REPORTS,
  AUDIO, LIVE, NODES, HOME, TABS, STREAM, START,
].join('\n\n')

/** Public Sign-In script served ONLY for the unauthenticated door (zero admin shell/tabs logic). */
function buildDoorScript(doorLangHash: string): string {
  return `(function () {
"use strict";
const at = (id) => document.getElementById(id);
${adminI18nScript(doorLangHash, '/admin/door-lang/')}
${PROVE}

const defaultAppHref = () => (location.hostname === "rooftop.gg" || location.hostname.endsWith(".rooftop.gg") ? "/app/" : "/");
const DOOR_ACTS = ["email-form", "code", "pw", "pk-login", "switch-acct", "key", "make", "pwbtn", "mail", "later", "cta"];
const DOOR_BTN_ACTS = new Set(["pk-login", "switch-acct", "key", "make", "pwbtn", "mail", "later", "cta"]);

function setDoorTitle(text) {
  const t = at("door-title");
  if (t && text) t.textContent = text;
}

function setFieldErr(id, words) {
  const el = at(id);
  if (!el) return;
  el.textContent = words || "";
  el.hidden = !words;
}

function showDoor(words, ...acts) {
  let opts = {};
  if (acts.length && typeof acts[0] === "object" && acts[0] !== null) opts = acts.shift();
  if (opts.title) setDoorTitle(opts.title);
  const m = at("msg");
  if (m) {
    m.textContent = words;
    m.classList.toggle("is-error", Boolean(opts.error));
  }
  setFieldErr("email-err", "");
  setFieldErr("code-err", "");
  setFieldErr("pw-err", "");
  for (const id of DOOR_ACTS) {
    const el = at(id);
    if (el) el.hidden = !acts.includes(id);
  }
  const box = at("door-acts");
  if (box) box.hidden = !acts.some((id) => DOOR_BTN_ACTS.has(id));
}

function setPageTitle(kind, brandTitle) {
  if (brandTitle) {
    document.title = (kind === "forbidden" ? tr("Accès refusé", "Access denied") : tr("Connexion", "Sign in")) + " · " + brandTitle;
    return;
  }
  document.title = kind === "forbidden"
    ? tr("Accès refusé · Rooftop Admin", "Access denied · Rooftop Admin")
    : tr("Connexion · Rooftop Admin", "Sign in · Rooftop Admin");
}

function showForbidden(name, appHref, opts = {}) {
  const cta = at("cta");
  const direct = Boolean(opts.directLogin);
  if (cta) {
    cta.href = appHref;
    cta.textContent = tr("Retour à Rooftop", "Back to Rooftop");
    cta.classList.toggle("quiet", direct);
  }
  const acts = direct ? ["switch-acct", "cta"] : ["cta"];
  showDoor(
    name
      ? tr("Le compte {0} ne fait pas partie de l'équipe.", "Account {0} is not part of the team.", name)
      : tr("Ce compte ne fait pas partie de l'équipe.", "This account is not part of the team."),
    { title: tr("Accès refusé", "Access denied") },
    ...acts,
  );
  setPageTitle("forbidden", opts.brandTitle);
}

function runDoor(aud, appHref, opts = {}) {
  const directLogin = Boolean(opts.directLogin);
  const directRpId = opts.rpId || location.hostname;
  const brandTitle = opts.brandTitle || "";
  const cta = at("cta");
  if (cta) {
    cta.href = appHref;
    cta.textContent = tr("Ouvrir Rooftop", "Open Rooftop");
    cta.classList.remove("quiet");
  }
  let asked = null;
  let choiceActs = [];
  let otpBusy = false;
  let refusedCode = "";
  let pwShown = false;
  let emailPwShown = false;
  let codeMode = "reauth";
  let directEmail = "";
  let directPwMode = false;
  let directMethods = null;

  const emailInput = at("email-in");
  const emailPwWrap = at("email-pw-wrap");
  const emailPwInput = at("email-pw-in");
  const emailPwEye = at("email-pw-eye");
  const emailSubmit = at("email-submit");
  const emailPwToggle = at("email-pw-toggle");
  const otpInput = at("otp");
  const otpWrap = at("otp-wrap");
  const otpSlots = Array.from(document.querySelectorAll("#otp-wrap .door-otp-slot"));
  const codeSubmit = at("code-submit");
  const pwInput = at("pw-in");
  const pwEye = at("pw-eye");
  const pwSubmit = at("pw-submit");

  const syncEmailSubmit = () => {
    if (!emailSubmit || !emailInput) return;
    const hasEmail = Boolean(emailInput.value.trim());
    const hasPw = !directPwMode || Boolean(emailPwInput?.value);
    emailSubmit.disabled = !(hasEmail && hasPw);
  };

  const syncEmailPwEye = (shown) => {
    emailPwShown = Boolean(shown);
    if (emailPwInput) emailPwInput.type = emailPwShown ? "text" : "password";
    if (!emailPwEye) return;
    emailPwEye.setAttribute("aria-label", emailPwShown ? tr("Masquer le mot de passe", "Hide password") : tr("Afficher le mot de passe", "Show password"));
    const useEl = emailPwEye.querySelector("use");
    if (useEl) useEl.setAttribute("href", emailPwShown ? "#i-eye-off" : "#i-eye");
  };

  const syncDirectMode = () => {
    if (emailPwWrap) emailPwWrap.hidden = !directPwMode;
    if (emailPwToggle) {
      const canBoth = Boolean(directMethods?.emailCode !== false && directMethods?.emailPassword);
      emailPwToggle.hidden = !canBoth;
      emailPwToggle.textContent = directPwMode
        ? tr("Se connecter par code e-mail", "Sign in with email code")
        : tr("Se connecter avec un mot de passe", "Sign in with password");
    }
    syncEmailSubmit();
  };

  const showDirectLogin = async (msg, isError) => {
    if (!directMethods) {
      directMethods = await fetch("/account/auth/methods", { credentials: "include" })
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({}));
    }
    if (directMethods.emailCode === false && directMethods.emailPassword) directPwMode = true;
    const canPk = directMethods.passkey !== false && canKey(directRpId);
    const acts = ["email-form"];
    if (canPk) acts.push("pk-login");
    showDoor(
      msg || tr("Connecte-toi avec ton compte équipe.", "Sign in with your team account."),
      { title: tr("Connexion", "Sign in"), error: Boolean(isError) },
      ...acts,
    );
    syncDirectMode();
    if (directEmail && emailInput && !emailInput.value) emailInput.value = directEmail;
    syncEmailSubmit();
    emailInput?.focus();
  };

  const paintOtp = () => {
    if (!otpInput) return;
    const digits = otpInput.value;
    const focused = document.activeElement === otpInput;
    const bad = Boolean(refusedCode && digits === refusedCode);
    for (let i = 0; i < otpSlots.length; i++) {
      const ch = digits[i] || "";
      otpSlots[i].textContent = ch;
      otpSlots[i].classList.toggle("filled", Boolean(ch));
      otpSlots[i].classList.toggle("active", focused && i === digits.length);
    }
    if (otpWrap) otpWrap.classList.toggle("is-invalid", bad);
    otpInput.setAttribute("aria-invalid", String(bad));
    if (codeSubmit) codeSubmit.disabled = otpBusy || digits.length < 6 || bad;
  };

  const syncPwEye = (shown) => {
    pwShown = Boolean(shown);
    if (pwInput) pwInput.type = pwShown ? "text" : "password";
    if (!pwEye) return;
    pwEye.setAttribute("aria-label", pwShown ? tr("Masquer le mot de passe", "Hide password") : tr("Afficher le mot de passe", "Show password"));
    const useEl = pwEye.querySelector("use");
    if (useEl) useEl.setAttribute("href", pwShown ? "#i-eye-off" : "#i-eye");
  };

  const showChoices = (msg, isError) => {
    showDoor(
      msg || tr("Vérifie ton identité pour ouvrir l'admin.", "Verify your identity to open admin."),
      { title: tr("Confirme que c'est toi", "Confirm it's you"), error: Boolean(isError) },
      ...choiceActs,
    );
  };

  async function enter(passkey) {
    const pass = await postTo("/account/token", { aud });
    if (pass.status === 409) {
      if (directLogin) {
        if (cta) { cta.href = appHref; cta.textContent = tr("Retour à Rooftop", "Back to Rooftop"); cta.classList.add("quiet"); }
        setPageTitle("forbidden", brandTitle);
        return showDoor(
          tr("Ce compte ne fait pas partie de l'équipe.", "This account is not part of the team."),
          { title: tr("Accès refusé", "Access denied") },
          "switch-acct",
          "cta",
        );
      }
      return showDoor(
        tr("Connecte-toi d'abord avec ton compte Rooftop.", "Sign in with your Rooftop account first."),
        { title: tr("Connexion", "Sign in") },
        "cta",
      );
    }
    if (!pass.ok || !pass.data.token) {
      if (directLogin) return showDirectLogin();
      return showDoor(
        tr("Connecte-toi d'abord avec ton compte Rooftop.", "Sign in with your Rooftop account first."),
        { title: tr("Connexion", "Sign in") },
        "cta",
      );
    }
    const s = await postTo("/api/admin/session", { pass: pass.data.token, passkey });
    if (s.ok) return location.reload();
    if (s.data.prove) {
      asked = s.data.prove;
      const choices = await proofChoices();
      const key = asked.ids.length && canKey(asked.rpId);
      const acts = [];
      if (key) acts.push("key");
      if (choices.emailPassword) acts.push("pwbtn");
      if (choices.emailCode || !acts.length) acts.push("mail");
      choiceActs = acts;
      at("mail").classList.toggle("quiet", !!(key || choices.emailPassword));
      if (at("pwbtn")) at("pwbtn").classList.toggle("quiet", !!key);
      return showChoices(
        passkey
          ? tr("Cette clé n'a pas été acceptée. Réessaie, ou demande un code.", "This passkey was not accepted. Try again or request a code.")
          : tr("Vérifie ton identité pour ouvrir l'admin.", "Verify your identity to open admin."),
        Boolean(passkey),
      );
    }
    if (directLogin) {
      if (cta) { cta.href = appHref; cta.textContent = tr("Retour à Rooftop", "Back to Rooftop"); cta.classList.add("quiet"); }
      setPageTitle("forbidden", brandTitle);
      return showDoor(
        s.data.error || tr("Ce compte ne fait pas partie de l'équipe.", "This account is not part of the team."),
        { title: tr("Accès refusé", "Access denied") },
        "switch-acct",
        "cta",
      );
    }
    if (cta) cta.textContent = tr("Changer de compte sur Rooftop", "Switch account on Rooftop");
    showDoor(
      s.data.error || tr("Ce compte ne fait pas partie de l'équipe.", "This account is not part of the team."),
      { title: tr("Accès refusé", "Access denied") },
      "cta",
    );
  }

  const errText = (err) => (err?.name === "NotAllowedError"
    ? tr("La clé n'a pas répondu. Réessaie, ou choisis l'autre possibilité.", "The passkey did not respond. Try again or choose the other option.")
    : err?.message || tr("Quelque chose n'a pas marché. Réessaie.", "Something went wrong. Try again."));

  const run = (work, errSlot) => async (e) => {
    e?.preventDefault?.();
    const button = e?.submitter || e?.currentTarget;
    if (button && "disabled" in button) button.disabled = true;
    try { await work(); }
    catch (err) {
      const text = errText(err);
      if (errSlot) setFieldErr(errSlot, text);
      else {
        const m = at("msg");
        if (m) { m.textContent = text; m.classList.add("is-error"); }
      }
    } finally { if (button && "disabled" in button) button.disabled = false; }
  };

  const openCodeStep = async () => {
    const to = await mailCode();
    codeMode = "reauth";
    refusedCode = "";
    if (otpInput) otpInput.value = "";
    const given = at("door-given");
    const emailEl = at("door-given-email");
    const backBtn = at("code-back");
    if (emailEl) emailEl.textContent = to;
    if (given) given.hidden = !to;
    if (backBtn) backBtn.hidden = choiceActs.length < 2;
    showDoor(
      tr("Entre le code à 6 chiffres reçu par e-mail.", "Enter the 6-digit code from your email."),
      { title: tr("Vérifie ta boîte mail", "Check your inbox") },
      "code",
    );
    paintOtp();
    otpInput?.focus();
  };

  const submitCode = async () => {
    if (!otpInput || otpBusy) return;
    const digits = otpInput.value.replace(/\\D+/g, "").slice(0, 6);
    otpInput.value = digits;
    if (digits.length < 6 || (refusedCode && digits === refusedCode)) { paintOtp(); return; }
    otpBusy = true;
    setFieldErr("code-err", "");
    paintOtp();
    try {
      if (codeMode === "direct") {
        const verified = await postTo("/account/auth/sign-in/email-otp", { email: directEmail, otp: digits });
        if (!verified.ok) throw new Error(codeError(verified.data.error) || tr("Ce code n'est pas le bon.", "That code is not valid."));
        return await enter();
      }
      await readCode(digits);
      if (asked.ids.length || !canKey(asked.rpId)) return await enter();
      showDoor(
        tr("C'est bien toi. Crée une clé d'accès pour entrer sans code la prochaine fois, avec ton empreinte, ton visage ou ton téléphone.", "Confirmed. Create a passkey to sign in without a code next time using your fingerprint, face, or phone."),
        { title: tr("Clé d'accès", "Passkey") },
        "make",
        "later",
      );
    } catch (err) {
      refusedCode = digits;
      setFieldErr("code-err", errText(err));
      otpInput.focus();
    } finally {
      otpBusy = false;
      paintOtp();
    }
  };

  if (emailInput) {
    emailInput.addEventListener("input", () => {
      setFieldErr("email-err", "");
      syncEmailSubmit();
    });
  }
  if (emailPwInput) {
    emailPwInput.addEventListener("input", () => {
      setFieldErr("email-err", "");
      syncEmailSubmit();
    });
  }
  if (emailPwEye) emailPwEye.onclick = () => { syncEmailPwEye(!emailPwShown); emailPwInput?.focus(); };
  if (emailPwToggle) {
    emailPwToggle.onclick = () => {
      directPwMode = !directPwMode;
      setFieldErr("email-err", "");
      if (emailPwInput) emailPwInput.value = "";
      syncEmailPwEye(false);
      syncDirectMode();
      (directPwMode ? emailPwInput : emailInput)?.focus();
    };
  }
  if (at("email-form")) {
    at("email-form").onsubmit = run(async () => {
      const email = (emailInput?.value || "").trim().toLowerCase();
      if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$/.test(email)) {
        setFieldErr("email-err", tr("Entre une adresse e-mail valide.", "Enter a valid email address."));
        emailInput?.focus();
        return;
      }
      if (directPwMode) {
        const password = emailPwInput?.value || "";
        if (!password) return;
        const res = await postTo("/account/auth/password/sign-in", { email, password });
        if (!res.ok) throw new Error(codeError(res.data.error) || tr("Mot de passe incorrect.", "Wrong password."));
        if (emailPwInput) emailPwInput.value = "";
        return enter();
      }
      const sent = await postTo("/account/auth/email-otp/send-verification-otp", { email, type: "sign-in" });
      if (!sent.ok) throw new Error(codeError(sent.data.error) || sent.data.message || tr("Le code n'a pas pu être envoyé.", "Could not send the code."));
      directEmail = email;
      codeMode = "direct";
      refusedCode = "";
      if (otpInput) otpInput.value = "";
      if (at("door-given-email")) at("door-given-email").textContent = email;
      if (at("door-given")) at("door-given").hidden = false;
      if (at("code-back")) at("code-back").hidden = false;
      showDoor(
        tr("Entre le code à 6 chiffres reçu par e-mail.", "Enter the 6-digit code from your email."),
        { title: tr("Vérifie ta boîte mail", "Check your inbox") },
        "code",
      );
      paintOtp();
      otpInput?.focus();
    }, "email-err");
  }
  if (at("pk-login")) {
    at("pk-login").onclick = run(async () => {
      const o = await postTo("/account/auth/passkey/options");
      if (!o.ok || !o.data.challenge) throw new Error(codeError(o.data.error) || tr("Quelque chose n'a pas marché. Réessaie.", "Something went wrong. Try again."));
      const assertion = await useKey({ challenge: o.data.challenge, rpId: o.data.rpId || directRpId, ids: [] }, true);
      const v = await postTo("/account/auth/passkey/verify", assertion);
      if (!v.ok) throw new Error(tr("Cette clé n'a pas été acceptée. Réessaie, ou demande un code.", "This passkey was not accepted. Try again or request a code."));
      return enter();
    });
  }
  if (at("switch-acct")) {
    at("switch-acct").onclick = run(async () => {
      await postTo("/account/signout");
      directEmail = "";
      if (emailInput) emailInput.value = "";
      if (emailPwInput) emailPwInput.value = "";
      setPageTitle("signin", brandTitle);
      await showDirectLogin();
    });
  }
  if (otpInput) {
    otpInput.addEventListener("focus", paintOtp);
    otpInput.addEventListener("blur", paintOtp);
    otpInput.addEventListener("input", () => {
      const clean = otpInput.value.replace(/\\D+/g, "").slice(0, 6);
      if (otpInput.value !== clean) otpInput.value = clean;
      if (refusedCode && clean !== refusedCode) {
        refusedCode = "";
        setFieldErr("code-err", "");
      }
      paintOtp();
      if (clean.length === 6 && !otpBusy && clean !== refusedCode) void submitCode();
    });
  }
  if (pwInput) {
    pwInput.addEventListener("input", () => {
      setFieldErr("pw-err", "");
      if (pwSubmit) pwSubmit.disabled = !pwInput.value;
    });
  }
  if (pwEye) pwEye.onclick = () => { syncPwEye(!pwShown); pwInput?.focus(); };
  if (at("code-back")) at("code-back").onclick = () => {
    if (codeMode === "direct") void showDirectLogin();
    else showChoices();
  };
  if (at("pw-back")) at("pw-back").onclick = () => showChoices();
  if (at("code-resend")) {
    at("code-resend").onclick = run(async () => {
      let to = "";
      if (codeMode === "direct") {
        const sent = await postTo("/account/auth/email-otp/send-verification-otp", { email: directEmail, type: "sign-in" });
        if (!sent.ok) throw new Error(codeError(sent.data.error) || sent.data.message || tr("Le code n'a pas pu être envoyé.", "Could not send the code."));
        to = directEmail;
      } else {
        to = await mailCode();
      }
      refusedCode = "";
      setFieldErr("code-err", "");
      if (otpInput) otpInput.value = "";
      if (at("door-given-email")) at("door-given-email").textContent = to;
      paintOtp();
      otpInput?.focus();
    }, "code-err");
  }
  at("key").onclick = run(async () => enter(await useKey(asked)));
  at("mail").onclick = run(openCodeStep);
  at("pwbtn").onclick = run(async () => {
    if (pwInput) pwInput.value = "";
    syncPwEye(false);
    if (pwSubmit) pwSubmit.disabled = true;
    if (at("pw-back")) at("pw-back").hidden = choiceActs.length < 2;
    showDoor(
      tr("Entre ton mot de passe pour confirmer.", "Enter your password to confirm."),
      { title: tr("Confirme que c'est toi", "Confirm it's you") },
      "pw",
    );
    pwInput?.focus();
  });
  at("pw").onsubmit = run(async () => {
    if (!pwInput?.value) return;
    await readPassword(pwInput.value);
    pwInput.value = "";
    return enter();
  }, "pw-err");
  at("code").onsubmit = (e) => { e.preventDefault(); void submitCode(); };
  at("make").onclick = run(async () => {
    try { await makeKey(); } catch (e) {
      if (e?.name !== "InvalidStateError") throw e;
      return enter(await useKey(asked, true));
    }
    await enter();
  });
  at("later").onclick = run(() => enter());
  run(() => enter())();
}

async function bootDoor() {
  initDoorLang();
  await loadAdminDict();
  applyI18n(at("door"));
  const initialBrand = at("door")?.dataset.brandTitle || "";
  setPageTitle("signin", initialBrand);
  try {
    const res = await fetch("/api/admin/me", { credentials: "include" });
    const me = await res.json().catch(() => ({}));
    const brandTitle = me.title || initialBrand;
    setPageTitle("signin", brandTitle);
    applyI18n(at("door"));
    const appHref = me.appHref || defaultAppHref();
    const doorOpts = { directLogin: Boolean(me.directLogin), rpId: me.rpId || "", brandTitle };
    if (res.ok && me.status === "signed_in") return location.reload();
    if (res.status === 403 || me.status === "forbidden") {
      if (doorOpts.directLogin && at("switch-acct")) {
        at("switch-acct").onclick = async () => {
          await postTo("/account/signout");
          location.reload();
        };
      }
      return showForbidden(me.name || "", appHref, doorOpts);
    }
    runDoor(me.aud || location.hostname, appHref, doorOpts);
  } catch {
    applyI18n(at("door"));
    const cta = at("cta");
    if (cta) { cta.href = defaultAppHref(); cta.textContent = tr("Réessayer", "Retry"); cta.onclick = (e) => { e.preventDefault(); location.reload(); }; }
    showDoor(
      tr("Impossible de joindre le serveur Rooftop. Réessaie dans un instant.", "Could not reach the Rooftop server. Try again in a moment."),
      { title: tr("Connexion", "Sign in"), error: true },
      "cta",
    );
  }
}

void bootDoor();
})();
`
}

/** Authenticated admin application script served strictly behind verified admin sessions. */
function buildAppScript(langHash: string): string {
  return `(function () {
"use strict";
const at = (id) => document.getElementById(id);
${adminI18nScript(langHash)}
${PROVE}

const defaultAppHref = () => (location.hostname === "rooftop.gg" || location.hostname.endsWith(".rooftop.gg") ? "/app/" : "/");
const ADMIN_BASE = document.documentElement.dataset.adminBase ?? "/admin";
let bootActor = { account: "", name: "Admin", role: "team", permissions: [] };

const EXT_HOOKS = {
  overview: [],
  homeCards: null,
  inspect: [],
  closeModals: [],
  escape: [],
  stream: [],
  roles: [],
};

function hydrateMeSlot(actor) {
  const slot = at("me-slot");
  if (!slot) return;
  slot.replaceChildren();
  const name = actor?.name || actor?.account || "?";
  const initial = String(name).trim().slice(0, 1).toUpperCase() || "?";
  const wrap = actor?.account ? document.createElement("button") : document.createElement("div");
  if (actor?.account) {
    wrap.type = "button";
    wrap.className = "prof-link prof-card";
    wrap.dataset.profile = actor.account;
    wrap.title = tr("Ouvrir le profil de {0}", "Open {0}'s profile", name);
  } else {
    wrap.className = "user-cell";
  }
  const img = document.createElement("img");
  img.className = "ava ava-sm";
  img.src = "/api/admin/face/account/" + encodeURIComponent(actor?.account || "-");
  img.alt = "";
  img.dataset.init = initial;
  const meta = document.createElement("div");
  meta.className = "user-meta";
  const strong = document.createElement("strong");
  strong.className = "prof-name";
  strong.textContent = name;
  const role = document.createElement("span");
  role.className = "muted";
  role.textContent = actor?.role === "owner" ? tr("Propriétaire", "Owner") : tr("Équipe Rooftop", "Rooftop Team");
  meta.append(strong, role);
  wrap.append(img, meta);
  slot.append(wrap);
}

${APP_SCRIPT}

window.__rooftopAdmin = {
  $, esc, jsEnc, ico, pill, initial, face, teamFace, githubFace, empty, deviceIcon, pagingHtml,
  ask, fmtDate, fmtAgo, toast, hasPerm, copyText, canProfileAccount, canProfileName, profileLink,
  userTrigger, nameTrigger, onSure, api, renderDropdown, initSearchBoxes, openInspect,
  openInspectByName, closeInspect, closeParentModals, redraw, home, num, share, percent, put,
  nothing, miniTile, cockpitCard, activeSparkline, drawHome, loadHome, loadOverview, openTab,
  tabTrigger, adminPath, setAdminUrl, syncNavGroups, lineOpen, tr, pl, ADMIN_LOCALE, ADMIN_INTL,
  ADMIN_DIR, applyI18n,
  get bootActor() { return bootActor; },
  get state() { return state; },
  registerTab(id, cfg) {
    if (!id || !cfg) return;
    if (typeof cfg.load === "function") LOADS[id] = cfg.load;
    if (cfg.named) NAMED.add(id);
    if (cfg.urlSlug) TAB_URL_SLUGS[id] = cfg.urlSlug;
    for (const alias of cfg.aliases || []) TAB_ALIASES[alias] = id;
    TAB_META[id] = cfg;
  },
  registerHomeCards(fn) { EXT_HOOKS.homeCards = fn; },
  registerOverviewHook(fn) { EXT_HOOKS.overview.push(fn); },
  registerInspectHook(fn) { EXT_HOOKS.inspect.push(fn); },
  registerCloseModalsHook(fn) { EXT_HOOKS.closeModals.push(fn); },
  registerEscapeHook(fn) { EXT_HOOKS.escape.push(fn); },
  registerStreamHook(h) { EXT_HOOKS.stream.push(h); },
  registerRolesHook(fn) { EXT_HOOKS.roles.push(fn); },
};

async function bootApp() {
  try {
    const [, meRes] = await Promise.all([loadAdminDict(), fetch("/api/admin/me", { credentials: "include" })]);
    const me = await meRes.json().catch(() => ({}));
    if (!meRes.ok || me.status !== "signed_in") { location.reload(); return; }
    bootActor = me.actor || bootActor;
    const root = at("app-root");
    applyI18n(root);
    hydrateMeSlot(bootActor);
    const back = at("admin-back-link");
    if (back) back.href = me.appHref || defaultAppHref();
    document.title = me.title || tr("Admin · Rooftop", "Admin · Rooftop");
    startAdminUi();
  } catch {
    toast(tr("Impossible de joindre le serveur Rooftop. Réessaie dans un instant.", "Could not reach the Rooftop server. Try again in a moment."));
  }
}

if (document.readyState === "complete") {
  queueMicrotask(() => void bootApp());
} else {
  document.addEventListener("DOMContentLoaded", () => void bootApp(), { once: true });
}
})();
`
}

const escHtml = (raw: string): string =>
  raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

function makeDoorDocument(doorHash: string, ext?: AdminExtensionUI): string {
  const brandLabel = (ext?.brandLabel || 'Admin').trim()
  const brandTitle = (ext?.title || '').trim()
  const pageTitle = brandTitle ? `Sign in · ${brandTitle}` : 'Sign in · Rooftop Admin'
  return `<!doctype html>
<html lang="en" translate="no">
<head>
<meta charset="utf-8">
<meta name="google" content="notranslate">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
${ROOFTOP_FAVICONS}
<title>${escHtml(pageTitle)}</title>
<link rel="stylesheet" href="/admin/door.css?v=${doorHash}">
</head>
<body>
${DOOR_SPRITE}
<div class="door-wrap" id="door"${brandTitle ? ` data-brand-title="${escHtml(brandTitle)}"` : ''}>
  <div class="door-scene" aria-hidden="true"></div>
  <main class="door-main">
    <div class="door-card">
      <div class="door-hero">
        <div class="door-hero-mark"><img src="/admin/favicon.svg" alt="" draggable="false"></div>
        <strong class="door-hero-name" dir="ltr">ROOFTOP <em>${escHtml(brandLabel.toUpperCase())}</em></strong>
      </div>
      <h1 id="door-title" data-t="Sign in" data-fr="Connexion">Sign in</h1>
      <p id="msg" role="status" data-t="Checking your Rooftop session..." data-fr="Vérification de ta session Rooftop...">Checking your Rooftop session...</p>
      <form id="email-form" hidden novalidate>
        <input class="door-input" id="email-in" type="email" inputmode="email" autocomplete="email" maxlength="254" spellcheck="false" aria-label="Email address" data-ta="Email address" data-afr="Adresse e-mail" placeholder="Email address" data-tp="Email address" data-pfr="Adresse e-mail">
        <div class="door-pw-wrap" id="email-pw-wrap" hidden>
          <input id="email-pw-in" type="password" autocomplete="current-password" maxlength="128" spellcheck="false" aria-label="Password" data-ta="Password" data-afr="Mot de passe" placeholder="Password" data-tp="Password" data-pfr="Mot de passe">
          <button class="door-pw-eye" id="email-pw-eye" type="button" aria-label="Show password" data-ta="Show password" data-afr="Afficher le mot de passe">${ico('eye')}</button>
        </div>
        <p class="door-err" id="email-err" role="alert" hidden></p>
        <button class="door-btn" id="email-submit" type="submit" disabled data-t="Continue" data-fr="Continuer">Continue</button>
        <button class="door-link" id="email-pw-toggle" type="button" hidden data-t="Sign in with password" data-fr="Se connecter avec un mot de passe">Sign in with password</button>
      </form>
      <form id="code" hidden novalidate>
        <div class="door-given" id="door-given" hidden>
          ${ico('check')}
          <span id="door-given-email"></span>
          <button id="code-back" type="button" data-t="Back" data-fr="Retour">Back</button>
        </div>
        <div class="door-otp-wrap" id="otp-wrap" dir="ltr">
          <div class="door-otp-slots" aria-hidden="true"><span class="door-otp-slot"></span><span class="door-otp-slot"></span><span class="door-otp-slot"></span><span class="door-otp-slot"></span><span class="door-otp-slot"></span><span class="door-otp-slot"></span></div>
          <input id="otp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="12" spellcheck="false" aria-label="Code sent by email" data-ta="Code sent by email" data-afr="Code reçu par e-mail">
        </div>
        <p class="door-err" id="code-err" role="alert" hidden></p>
        <button class="door-btn" id="code-submit" type="submit" disabled data-t="Continue" data-fr="Continuer">Continue</button>
        <button class="door-link" id="code-resend" type="button" data-t="Resend code" data-fr="Renvoyer le code">Resend code</button>
      </form>
      <form id="pw" hidden novalidate>
        <div class="door-pw-wrap">
          <input id="pw-in" type="password" autocomplete="current-password" maxlength="128" spellcheck="false" aria-label="Password" data-ta="Password" data-afr="Mot de passe" placeholder="Password" data-tp="Password" data-pfr="Mot de passe">
          <button class="door-pw-eye" id="pw-eye" type="button" aria-label="Show password" data-ta="Show password" data-afr="Afficher le mot de passe">${ico('eye')}</button>
        </div>
        <p class="door-err" id="pw-err" role="alert" hidden></p>
        <button class="door-btn" id="pw-submit" type="submit" data-t="Continue" data-fr="Continuer">Continue</button>
        <button class="door-link" id="pw-back" type="button" hidden data-t="Back" data-fr="Retour">Back</button>
      </form>
      <div class="door-acts" id="door-acts" hidden>
        <button class="door-btn quiet" id="pk-login" type="button" hidden data-t="Sign in with passkey" data-fr="Se connecter avec une clé d'accès">Sign in with passkey</button>
        <button class="door-btn" id="switch-acct" type="button" hidden data-t="Switch account" data-fr="Changer de compte">Switch account</button>
        <button class="door-btn" id="key" type="button" hidden data-t="Use my passkey" data-fr="Utiliser ma clé d'accès">Use my passkey</button>
        <button class="door-btn" id="make" type="button" hidden data-t="Create my passkey" data-fr="Créer ma clé d'accès">Create my passkey</button>
        <button class="door-btn" id="pwbtn" type="button" hidden data-t="Confirm with password" data-fr="Confirmer par mot de passe">Confirm with password</button>
        <button class="door-btn quiet" id="mail" type="button" hidden data-t="Receive a code by email" data-fr="Recevoir un code par e-mail">Receive a code by email</button>
        <button class="door-btn quiet" id="later" type="button" hidden data-t="Later" data-fr="Plus tard">Later</button>
        <a class="door-btn" id="cta" href="/" hidden data-t="Open Rooftop" data-fr="Ouvrir Rooftop">Open Rooftop</a>
      </div>
    </div>
  </main>
  <footer class="door-foot">
    <div class="door-lang">
      <span class="door-lang-ico left" aria-hidden="true">${ico('globe')}</span>
      <select id="door-lang" aria-label="Language" data-ta="Language" data-afr="Langue"></select>
      <span class="door-lang-ico right" aria-hidden="true">${ico('chevron-down')}</span>
    </div>
  </footer>
</div>
<script defer src="/admin/door.js?v=${doorHash}"></script>
</body>
</html>
`
}

/** Render the public sign-in door HTML, optionally branded for a mounted admin extension. */
export function renderDoorHtml(bundle: StaticAdminBundle, ext?: AdminExtensionUI): string {
  return makeDoorDocument(bundle.doorHash, ext)
}

/** Render the authenticated admin HTML shell, optionally mounting an admin extension's UI slots & assets. */
export function renderAuthenticatedAdminHtml(
  bundle: StaticAdminBundle,
  ext?: AdminExtensionUI,
  opts?: { adminBase?: string },
): string {
  const adminBase = opts?.adminBase ?? '/admin'
  const shellMarkup = `${tabs(ext)}\n\n${popups(ext)}`
  const extCssTag = ext?.css ? `\n<link rel="stylesheet" href="/admin/ext.css?v=${ext.hash}">` : ''
  const extJsTag = ext?.js ? `\n<script defer src="/admin/ext.js?v=${ext.hash}"></script>` : ''
  const htmlBaseAttr = adminBase !== '/admin' ? ` data-admin-base="${escHtml(adminBase)}"` : ''
  const pageTitle = ext?.title ? ext.title : 'Admin · Rooftop'
  return `<!doctype html>
<html lang="en" translate="no"${htmlBaseAttr}>
<head>
<meta charset="utf-8">
<meta name="google" content="notranslate">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
${ROOFTOP_FAVICONS}
<title>${escHtml(pageTitle)}</title>
<link rel="stylesheet" href="/admin/admin.css?v=${bundle.hash}">${extCssTag}
</head>
<body>
${SPRITE}
<div id="app-root">
${shellMarkup}
</div>
<script defer src="/admin/admin.js?v=${bundle.hash}"></script>${extJsTag}
</body>
</html>
`
}

let cached: StaticAdminBundle | null = null

/** Build the deterministic auth-gated admin bundle (public sign-in door + authenticated instance admin app). */
export function buildAdminBundle(): StaticAdminBundle {
  if (cached) return cached
  const langs = Object.fromEntries(
    ADMIN_EXTRA_LOCALES.map((code) => [code, JSON.stringify(ADMIN_LANG_CATALOGS[code])]),
  ) as Record<AdminExtraLocale, string>
  const langHasher = createHash('sha256')
  for (const code of ADMIN_EXTRA_LOCALES) langHasher.update(code).update('\0').update(langs[code]).update('\0')
  const langHash = langHasher.digest('hex').slice(0, 10)

  const doorCss = [ROOFTOP_TOKENS, DOOR_STYLE].join('\n\n')
  const doorTemplateHtml = makeDoorDocument('0')
  const doorTemplateJs = buildDoorScript('0')
  const doorKeySet = new Set<string>()
  for (const m of doorTemplateHtml.matchAll(/\bdata-t[ptar]?="([^"]*)"/g)) {
    const val = m[1]!.replaceAll('&quot;', '"').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&#39;', "'").trim()
    if (val) doorKeySet.add(val)
  }
  for (const m of doorTemplateJs.matchAll(/\btr\(\s*"(?:[^"\\]|\\.)*"\s*,\s*"((?:[^"\\]|\\.)*)"/g)) {
    const val = m[1]!.replaceAll('\\"', '"').replaceAll('\\n', '\n')
    if (val) doorKeySet.add(val)
  }
  const doorLangs = Object.fromEntries(
    ADMIN_EXTRA_LOCALES.map((code) => {
      const cat = ADMIN_LANG_CATALOGS[code]
      const subset: Record<string, string> = {}
      for (const k of [...doorKeySet].sort()) {
        if (Object.hasOwn(cat, k)) subset[k] = cat[k]!
      }
      return [code, JSON.stringify(subset)]
    }),
  ) as Record<AdminExtraLocale, string>
  const doorLangHasher = createHash('sha256')
  for (const code of ADMIN_EXTRA_LOCALES) doorLangHasher.update(code).update('\0').update(doorLangs[code]).update('\0')
  const doorLangHash = doorLangHasher.digest('hex').slice(0, 10)

  const doorJs = buildDoorScript(doorLangHash)
  const doorHash = createHash('sha256').update(doorCss).update('\0').update(doorJs).update('\0').update(DOOR_SPRITE).update('\0').update(doorLangHash).digest('hex').slice(0, 10)
  const doorHtml = makeDoorDocument(doorHash)

  const css = [ROOFTOP_TOKENS, STYLE, HOME_STYLE].join('\n\n')
  const js = buildAppScript(langHash)
  const shellMarkup = `${tabs()}\n\n${popups()}`
  const hash = createHash('sha256').update(css).update('\0').update(js).update('\0').update(SPRITE).update('\0').update(shellMarkup).update('\0').update(langHash).digest('hex').slice(0, 10)
  const partial: StaticAdminBundle = { hash, doorHash, doorHtml, doorCss, doorJs, appHtml: '', css, js, favicon: ROOFTOP_FAVICON_SVG, langs, doorLangs }
  partial.appHtml = renderAuthenticatedAdminHtml(partial)
  cached = partial
  return cached
}
