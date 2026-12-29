import ar from './lang/ar.json'
import de from './lang/de.json'
import es419 from './lang/es-419.json'
import es from './lang/es.json'
import ja from './lang/ja.json'
import ptPt from './lang/pt-PT.json'
import pt from './lang/pt.json'
import zhCn from './lang/zh-CN.json'
import zhTw from './lang/zh-TW.json'

/** Exact same 11 locales offered by the Rooftop app (`clients/web/words.ts`). */
export const ADMIN_LOCALES = [
  { code: 'fr', name: 'Français' },
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Español (España)' },
  { code: 'es-419', name: 'Español (Latinoamérica)' },
  { code: 'pt', name: 'Português (Brasil)' },
  { code: 'pt-PT', name: 'Português (Portugal)' },
  { code: 'de', name: 'Deutsch' },
  { code: 'ja', name: '日本語' },
  { code: 'zh-CN', name: '简体中文' },
  { code: 'zh-TW', name: '繁體中文' },
  { code: 'ar', name: 'العربية' },
] as const

export type AdminLocale = (typeof ADMIN_LOCALES)[number]['code']
export type AdminExtraLocale = Exclude<AdminLocale, 'fr' | 'en'>

export const ADMIN_EXTRA_LOCALES: readonly AdminExtraLocale[] = [
  'es', 'es-419', 'pt', 'pt-PT', 'de', 'ja', 'zh-CN', 'zh-TW', 'ar',
]

export const ADMIN_LANG_CATALOGS: Record<AdminExtraLocale, Record<string, string>> = {
  es,
  'es-419': es419,
  pt,
  'pt-PT': ptPt,
  de,
  ja,
  'zh-CN': zhCn,
  'zh-TW': zhTw,
  ar,
}

/** Browser i18n runtime bundled at the top of `/admin/door.js` and `/admin/admin.js`. Shares `rooftop.lang` with the web client. */
export const adminI18nScript = (langHash: string, dictBase = '/admin/lang/'): string => `const ADMIN_LOCALES = ${JSON.stringify(ADMIN_LOCALES)};
const isAdminLocale = (code) => ADMIN_LOCALES.some((one) => one.code === code);
const localeOf = (asked) => {
  const code = String(asked || "").toLowerCase().replaceAll("_", "-");
  if (code.startsWith("es-") && code !== "es-es" && !code.startsWith("es-es-")) return "es-419";
  if (code === "pt-pt" || code.startsWith("pt-pt-")) return "pt-PT";
  if (code === "zh-tw" || code.startsWith("zh-tw-") || code === "zh-hk" || code.startsWith("zh-hk-") || code === "zh-mo" || code.startsWith("zh-mo-") || code === "zh-hant" || code.startsWith("zh-hant-")) return "zh-TW";
  if (code === "zh" || code === "zh-cn" || code.startsWith("zh-cn-") || code === "zh-hans" || code.startsWith("zh-hans-") || code === "zh-sg" || code.startsWith("zh-sg-")) return "zh-CN";
  const two = code.slice(0, 2);
  return isAdminLocale(two) ? two : "en";
};
const pickAdminLocale = () => {
  try {
    const q = new URLSearchParams(location.search).get("lang");
    if (q) return isAdminLocale(q) ? q : localeOf(q);
  } catch {}
  try {
    const kept = localStorage.getItem("rooftop.lang");
    if (isAdminLocale(kept)) return kept;
  } catch {}
  return localeOf(navigator.language || "");
};
const ADMIN_LOCALE = pickAdminLocale();
const ADMIN_INTL = ADMIN_LOCALE === "pt" ? "pt-BR" : ADMIN_LOCALE === "es" ? "es-ES" : ADMIN_LOCALE;
const ADMIN_DIR = ADMIN_LOCALE === "ar" ? "rtl" : "ltr";
document.documentElement.lang = ADMIN_INTL;
document.documentElement.dir = ADMIN_DIR;

let i18nDict = null;
async function loadAdminDict() {
  if (ADMIN_LOCALE === "fr" || ADMIN_LOCALE === "en") return;
  try {
    const res = await fetch(${JSON.stringify(dictBase)} + encodeURIComponent(ADMIN_LOCALE) + ".json?v=${langHash}", { credentials: "same-origin" });
    if (res.ok) i18nDict = await res.json();
  } catch {}
}
function fillArgs(text, args) {
  if (!args.length) return text;
  return text.replace(/\\{(\\d+)\\}/g, (all, i) => (i in args ? String(args[i] ?? "") : all));
}
function sayEn(en) {
  if (ADMIN_LOCALE === "en") return en;
  if (i18nDict && Object.prototype.hasOwnProperty.call(i18nDict, en)) return i18nDict[en];
  return en;
}
function tr(fr, en, ...args) {
  const base = ADMIN_LOCALE === "fr" ? fr : sayEn(en);
  return fillArgs(base, args);
}
function pl(n, frOne, frMany, enOne, enMany) {
  const numVal = Number(n || 0);
  const fr = numVal > 1 ? frMany : frOne;
  const en = numVal === 1 ? enOne : enMany;
  return tr(fr, en, numVal);
}
function applyI18n(root) {
  if (!root) return;
  if (ADMIN_LOCALE === "fr") {
    root.querySelectorAll("[data-fr]").forEach((el) => { el.textContent = el.dataset.fr; });
    root.querySelectorAll("[data-pfr]").forEach((el) => { el.placeholder = el.dataset.pfr; });
    root.querySelectorAll("[data-afr]").forEach((el) => { el.setAttribute("aria-label", el.dataset.afr); });
    return;
  }
  root.querySelectorAll("[data-t]").forEach((el) => { el.textContent = sayEn(el.dataset.t); });
  root.querySelectorAll("[data-tp]").forEach((el) => { el.placeholder = sayEn(el.dataset.tp); });
  root.querySelectorAll("[data-tt]").forEach((el) => { el.title = sayEn(el.dataset.tt); });
  root.querySelectorAll("[data-ta]").forEach((el) => { el.setAttribute("aria-label", sayEn(el.dataset.ta)); });
  root.querySelectorAll("[data-tr]").forEach((el) => { el.dataset.r = sayEn(el.dataset.tr); });
}
function setAdminLocale(next) {
  if (!isAdminLocale(next) || next === ADMIN_LOCALE) return;
  try { localStorage.setItem("rooftop.lang", next); } catch {}
  try {
    const u = new URL(location.href);
    if (u.searchParams.has("lang")) { u.searchParams.delete("lang"); history.replaceState(null, "", u.pathname + u.search + u.hash); }
  } catch {}
  location.reload();
}
function initDoorLang() {
  const sel = at("door-lang");
  if (!sel) return;
  sel.replaceChildren(...ADMIN_LOCALES.map((l) => {
    const o = document.createElement("option");
    o.value = l.code;
    o.textContent = l.name;
    o.selected = l.code === ADMIN_LOCALE;
    return o;
  }));
  sel.onchange = () => setAdminLocale(sel.value);
}`
