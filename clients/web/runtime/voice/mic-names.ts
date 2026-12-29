/** What a microphone is called: the same one known again, and what kind it is. */

const CHROMIUM_DEVICE_PREFIX = /^(?:default|par d[eé]faut|communications)\s*-\s*/i
export const NON_MIC_LOOPBACK_RE = /monitor of|moniteur de|monitor von|monitor de|stereo\s*mix|mixage st[eé]r[eé]o|mezcla est[eé]reo|missaggio stereo|mixagem est[eé]reo|miks stereo|what u hear|loopback|soundflower|blackhole|\.monitor\b/i

/** Strip Chromium's localized Default / Communications prefix so labels match across devices and reboots. */
export function cleanMicLabel(raw: string | undefined): string {
  return (raw ?? '').replace(CHROMIUM_DEVICE_PREFIX, '').trim()
}

/** Canonical matching key stripping transient Windows USB-port renumbering like "(2- HyperX Cloud II)". */
export function normalizeMicMatchKey(raw: string | undefined): string {
  return cleanMicLabel(raw)
    .toLowerCase()
    .replace(/^\d+-\s+/, '')
    .replace(/\(\d+-\s+/g, '(')
    .trim()
}

const BLUETOOTH_MIC_RE = /airpods|bluetooth|bluez|hands-free|handsfree|\bag audio\b|\bhfp\b|\ba2dp\b|bthhfenum|\bbuds\d*|earbuds|freebuds|\bear\s*\(|\bwh-\d|\bwf-\d|bose|quietcomfort|momentum|jabra|\bbeats\b|powerbeats|soundcore|marshall/i

/** Windows exposes Bluetooth HFP capture endpoints as "Headset (<name>)" (without "Microphone"),
 *  whereas wired USB headsets use "Headset Microphone (<name>)" or "Microphone (<name>)". */
export const WINDOWS_BT_HEADSET_RE = /^headset\s*\(/i

/** Combo playback+capture devices (sharing groupId or name with an audiooutput) are only auto-probed
 *  when their label proves a strictly wired/USB/built-in bus (never headset brands that ship BT models). */
export const SAFE_COMBO_INPUT_RE = /\busb\b|realtek|built-in|internal|int[eé]gr[eé]|high definition|\bhda\b|analog|smart sound|focusrite|scarlett|goxlr|elgato|quadcast|solocast|yeti|rode|shure/i

/** Generic OS driver labels that can belong to unrelated devices: never auto-rebind & overwrite saved deviceId on these. */
export const GENERIC_MIC_LABEL_RE = /^(?:microphone|micro|headset|headset microphone|audio input)?\s*\(?\s*(?:usb audio(?: device)?|usb pnp sound device|high definition audio(?: device)?|audio device|digital audio|external microphone)\s*\)?$/i

/** Map a raw mic label to a coarse anonymous hardware category for telemetry (never leaks personal device names). */
export function classifyMicLabel(raw: string | undefined): string {
  const s = cleanMicLabel(raw)
  if (!s) return 'unknown'
  if (BLUETOOTH_MIC_RE.test(s)) return 'bluetooth'
  if (/virtual|vb-audio|cable\b|voicemeeter|broadcast|sonar|wave\s+link|blackhole|obs\b|krisp|loopback|monitor of|stereo mix|mixage|steam\s+streaming/i.test(s)) return 'virtual'
  if (/webcam|camera|\bcam\b|c920|c922|brio|streamcam|facecam|facetime|hd pro/i.test(s)) return 'webcam'
  if (/headset|casque|hyperx|cloud|logitech\s+g|razer|corsair|arctis|steelseries|sennheiser|epos|astro|turtle|plantronics|\bpoly\b|beyerdynamic/i.test(s)) return 'headset'
  if (/built-in|internal|int[eé]gr[eé]|array|realtek|smart sound|macbook|laptop|display audio|digital mic/i.test(s)) return 'builtin'
  if (/\busb\b|yeti|\bblue\b|shure|mv7|sm7|rode|nt-usb|quadcast|solocast|elgato|wave:\d|fifine|at2020|focusrite|scarlett|goxlr|presonus|behringer|tonor|maono|samson|snowball|condenser/i.test(s)) return 'usb'
  return 'other'
}
