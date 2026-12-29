import { ROOFTOP_FAVICON_SVG } from '../../../shared/brand-svg'
import tokens from '../../../shared/design/tokens.json'

export { ROOFTOP_FAVICON_SVG }

const c = tokens.color.obsidian
/** The app's default colours, read from the file every Rooftop app takes them from. */
const COLORS = {
  s0: c.s0, s1: c.s1, s2: c.s2, s3: c.s3, s4: c.s4, t1: c.t1, t2: c.t2, t3: c.t3, accent: c.accent, 'accent-ink': c.accentInk, 'accent-soft': c.accentSoft, 'main-hover': c.mainHover,
  red: c.red, 'red-hi': c.redHi, green: c.green, amber: c.amber, chosen: c.chosen,
}
const face = (weight: string, file: string): string =>
  `@font-face { font-family: Barlow; font-weight: ${weight}; font-display: swap; src: url(/assets/fonts/barlow-latin-${file}-normal.woff2) format('woff2'), url(/app/assets/fonts/barlow-latin-${file}-normal.woff2) format('woff2'); }`

export const ROOFTOP_TOKENS = `${face('400', '400')}
${face('500', '500')}
:root {
  color-scheme: dark;
${Object.entries(COLORS).map(([k, v]) => `  --${k}: ${v};`).join('\n')}
  --hairline: rgb(255 255 255 / .068);
  --hairline-strong: rgb(255 255 255 / .125);
  --input-well: rgb(14 15 20 / .62);
  --main-press: #4C3AD9;
  --btn-pri-top: #7363FF;
  --btn-pri-bot: #5846ED;
  --btn-pri-hover-top: #7F70FF;
  --btn-pri-hover-bot: #6453F7;
  --btn-pri-border: #4231C8;
  --btn-pri-rim: rgb(235 232 255 / .34);
  --btn-pri-drop: rgb(0 0 0 / .46);
  --btn-sec-top: rgb(255 255 255 / .09);
  --btn-sec-bot: rgb(255 255 255 / .04);
  --btn-sec-hover-top: rgb(255 255 255 / .13);
  --btn-sec-hover-bot: rgb(255 255 255 / .065);
  --btn-sec-border: rgb(255 255 255 / .14);
  --btn-sec-border-hover: rgb(255 255 255 / .23);
  --btn-sec-rim: rgb(255 255 255 / .16);
  --btn-sec-drop: rgb(0 0 0 / .38);
  --btn-sec-press: rgb(0 0 0 / .55);
  --body: Barlow, system-ui, -apple-system, sans-serif;
  --mono: ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace;
}`

/** Scoped door styles matching the Rooftop app sign-in: atmospheric ground, top-hung 304px column, tactile machined controls, floating bottom language pill. */
export const DOOR_STYLE = `.door-wrap {
  --door-top: clamp(20px, calc((100dvh - 540px) * .7), 200px);
  --door-glow: min(40px, var(--door-top));
  position: relative;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  background: var(--s0);
  color: var(--t1);
  font: 15px/1.5 var(--body);
  -webkit-text-size-adjust: 100%;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
  overflow-x: hidden;
}
.door-wrap[hidden], .door-wrap [hidden] { display: none !important; }
.door-scene {
  position: fixed;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(520px 360px at 50% 42%, rgb(108 91 255 / .22), transparent 70%),
    radial-gradient(420px 320px at 20% 84%, rgb(52 229 140 / .08), transparent 70%),
    var(--s0);
}
.door-main {
  position: relative;
  z-index: 1;
  flex: 1 0 auto;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: calc(var(--door-top) - var(--door-glow) + env(safe-area-inset-top, 0px));
  padding-bottom: 24px;
}
.door-card {
  box-sizing: border-box;
  width: min(344px, calc(100vw - 20px));
  padding: var(--door-glow) 20px 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 11px;
  text-align: center;
}
.door-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
}
.door-hero-mark {
  flex: none;
  width: 62px;
  height: 62px;
  border-radius: 17px;
  box-shadow:
    0 14px 36px -8px color-mix(in oklab, var(--accent) 58%, transparent),
    0 0 38px 2px color-mix(in oklab, var(--accent) 22%, transparent);
}
.door-hero-mark img {
  width: 100%;
  height: 100%;
  border-radius: inherit;
  display: block;
  object-fit: cover;
}
.door-hero-name {
  font: 700 15px/1.2 var(--body);
  letter-spacing: .04em;
  color: var(--t1);
}
.door-hero-name em {
  font-style: normal;
  color: var(--accent-soft);
}
.door-card h1 {
  margin: 0;
  font: 700 24px/1.15 var(--body);
  letter-spacing: -.02em;
  color: var(--t1);
}
.door-card p#msg {
  margin: -4px 0 4px;
  font: 400 14px/1.45 var(--body);
  color: var(--t3);
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.door-card p#msg.is-error {
  color: var(--red-hi);
}
.door-err {
  margin: 0;
  font: 400 13px/1.4 var(--body);
  color: var(--red-hi);
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.door-acts, #code, #pw, #email-form {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.door-acts:not(:has(> :not([hidden]))) { display: none; }
.door-given {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  height: 38px;
  padding: 0 13px;
  border-radius: 10px;
  background: var(--s2);
  color: var(--t2);
  font: 400 14px/1 var(--body);
}
.door-given .ico {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--green);
}
.door-given span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: start;
}
.door-given button {
  flex: none;
  height: 100%;
  padding: 0;
  border: 0;
  background: none;
  font: 600 14px/1 var(--body);
  color: var(--accent-soft);
  cursor: pointer;
  transition: color .12s;
}
.door-given button:hover { color: var(--t1); }
.door-otp-wrap {
  position: relative;
  width: 100%;
  min-width: 0;
}
.door-otp-slots {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 7px;
  width: 100%;
}
.door-otp-slot {
  height: 46px;
  border-radius: 10px;
  background: var(--input-well);
  box-shadow: inset 0 0 0 1px var(--hairline-strong);
  display: flex;
  align-items: center;
  justify-content: center;
  font: 700 20px/1 var(--body);
  font-variant-numeric: tabular-nums;
  color: var(--t1);
  transition: box-shadow .14s, background-color .14s;
}
.door-otp-slot.filled {
  background: var(--s2);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--t1) 28%, transparent);
}
.door-otp-slot.active {
  box-shadow: inset 0 0 0 1.5px var(--accent-soft), 0 0 0 3px color-mix(in oklab, var(--accent) 20%, transparent);
}
.door-otp-wrap.is-invalid .door-otp-slot {
  box-shadow: inset 0 0 0 1.5px var(--red);
}
#otp {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  border: 0;
  padding: 0;
  margin: 0;
  background: transparent;
  color: transparent;
  caret-color: transparent;
  font-size: 16px;
  cursor: text;
  z-index: 1;
}
.door-pw-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
}
.door-input, #pw-in, #email-pw-in {
  box-sizing: border-box;
  width: 100%;
  height: 40px;
  padding-inline: 14px;
  border: 0;
  border-radius: 10px;
  background: var(--input-well);
  box-shadow: inset 0 0 0 1px var(--hairline);
  color: var(--t1);
  font: 400 15px/1 var(--body);
  transition: box-shadow .14s;
}
#pw-in, #email-pw-in { padding-inline: 14px 42px; }
.door-input::placeholder, #pw-in::placeholder, #email-pw-in::placeholder { color: var(--t3); }
.door-input:hover, #pw-in:hover, #email-pw-in:hover { box-shadow: inset 0 0 0 1px var(--hairline-strong); }
.door-input:focus, #pw-in:focus, #email-pw-in:focus {
  outline: 0;
  box-shadow: inset 0 0 0 1px var(--accent-soft), 0 0 0 2px color-mix(in oklab, var(--accent) 18%, transparent);
}
.door-pw-eye {
  position: absolute;
  inset-inline-end: 5px;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  color: var(--t3);
  cursor: pointer;
  transition: background-color .12s, color .12s;
}
.door-pw-eye:hover { background: var(--s3); color: var(--t1); }
.door-pw-eye .ico { width: 16px; height: 16px; }
.door-btn {
  box-sizing: border-box;
  width: 100%;
  height: 40px;
  padding: 0 16px;
  border: 0;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font: 600 14px/1 var(--body);
  letter-spacing: -.003em;
  text-decoration: none;
  cursor: pointer;
  background: linear-gradient(180deg, var(--btn-pri-top) 0%, var(--btn-pri-bot) 100%);
  color: var(--accent-ink);
  box-shadow:
    inset 0 0 0 1px var(--btn-pri-border),
    inset 0 1px 0 color-mix(in srgb, var(--btn-pri-rim) 70%, transparent),
    0 1px 2px color-mix(in srgb, var(--btn-pri-drop) 75%, transparent);
  transition: background 110ms ease, color 110ms ease, box-shadow 110ms ease, transform 80ms ease;
}
.door-btn:hover:not(:disabled) {
  background: linear-gradient(180deg, var(--btn-pri-hover-top) 0%, var(--btn-pri-hover-bot) 100%);
  box-shadow:
    inset 0 0 0 1px var(--btn-pri-border),
    inset 0 1px 0 var(--btn-pri-rim),
    0 1px 3px var(--btn-pri-drop);
}
.door-btn:active:not(:disabled) {
  transform: translateY(.5px);
  background: var(--main-press);
  box-shadow: inset 0 0 0 1px var(--btn-pri-border);
}
button.door-btn:disabled {
  opacity: .48;
  cursor: default;
  pointer-events: none;
}
.door-btn.quiet {
  background: linear-gradient(180deg, var(--btn-sec-top) 0%, var(--btn-sec-bot) 100%);
  color: var(--t1);
  box-shadow:
    inset 0 0 0 1px var(--btn-sec-border),
    inset 0 1px 0 color-mix(in srgb, var(--btn-sec-rim) 55%, transparent),
    0 1px 1px color-mix(in srgb, var(--btn-sec-drop) 65%, transparent);
}
.door-btn.quiet:hover:not(:disabled) {
  background: linear-gradient(180deg, var(--btn-sec-hover-top) 0%, var(--btn-sec-hover-bot) 100%);
  box-shadow:
    inset 0 0 0 1px var(--btn-sec-border-hover),
    inset 0 1px 0 color-mix(in srgb, var(--btn-sec-rim) 75%, transparent),
    0 1px 2px color-mix(in srgb, var(--btn-sec-drop) 80%, transparent);
}
.door-btn.quiet:active:not(:disabled) {
  transform: translateY(.5px);
  box-shadow:
    inset 0 0 0 1px var(--btn-sec-border),
    inset 0 1px 2px var(--btn-sec-press);
}
.door-link {
  align-self: center;
  border: 0;
  background: none;
  padding: 4px 6px;
  font: 600 13px/1.3 var(--body);
  color: var(--accent-soft);
  cursor: pointer;
  transition: color .12s;
}
.door-link:hover:not(:disabled) { color: var(--t1); }
.door-link:disabled { opacity: .5; cursor: default; }
.door-btn:focus-visible, .door-link:focus-visible, .door-pw-eye:focus-visible, .door-given button:focus-visible, .door-lang select:focus-visible {
  outline: 2px solid var(--accent-soft);
  outline-offset: 2px;
}
.door-foot {
  position: relative;
  z-index: 2;
  flex: none;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 8px 16px calc(34px + env(safe-area-inset-bottom, 0px));
}
.door-lang {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 176px;
  max-width: min(240px, calc(100vw - 40px));
  height: 32px;
  border-radius: 10px;
  background: var(--s1);
  box-shadow: inset 0 0 0 1px var(--hairline-strong);
}
.door-lang-ico {
  position: absolute;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--t3);
}
.door-lang-ico.left { inset-inline-start: 10px; }
.door-lang-ico.right { inset-inline-end: 10px; }
.door-lang-ico .ico { width: 13px; height: 13px; }
.door-lang select {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 32px;
  padding-inline: 30px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--t1);
  font: 600 12.5px/1 var(--body);
  cursor: pointer;
  transition: background-color .12s;
}
.door-lang select:hover { background: var(--s2); }
.door-lang select option { background: var(--s1); color: var(--t1); }
@media (max-width: 640px) {
  .door-wrap { --door-top: clamp(12px, 8dvh, 72px); }
  .door-input, #pw-in, #email-pw-in { font-size: 16px; }
}
@media (max-height: 540px) {
  .door-wrap { --door-top: 10px; }
  .door-hero-mark { display: none; }
}`

export const ROOFTOP_FAVICONS = '<link rel="icon" href="/admin/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="48x48">'
