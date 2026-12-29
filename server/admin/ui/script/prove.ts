/** Proving who is there, on the door and in the page: a passkey, or a code sent to the account's address. */
export const PROVE = `const toB64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function postTo(url, body) {
  const r = await fetch(url, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
}
const canKey = (rp) => isSecureContext && typeof PublicKeyCredential === "function" && (location.hostname === rp || location.hostname.endsWith("." + rp));
/** With any, a passkey of this device the server does not count yet may answer too. */
async function useKey(asked, any) {
  const got = await navigator.credentials.get({ publicKey: { challenge: fromB64(asked.challenge), rpId: asked.rpId, userVerification: "required", allowCredentials: any ? [] : asked.ids.map((id) => ({ type: "public-key", id: fromB64(id) })) } });
  const a = got.response;
  return { id: toB64(got.rawId), authenticatorData: toB64(a.authenticatorData), clientDataJSON: toB64(a.clientDataJSON), signature: toB64(a.signature) };
}
async function makeKey() {
  const o = await postTo("/account/passkeys/register/options");
  if (!o.ok) throw new Error(tr("Impossible de créer la clé pour le moment.", "Could not create a passkey right now."));
  const made = await navigator.credentials.create({ publicKey: {
    challenge: fromB64(o.data.challenge), rp: { id: o.data.rpId, name: "Rooftop" },
    user: { id: new TextEncoder().encode(o.data.userId), name: o.data.userName, displayName: o.data.displayName },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: o.data.excludeIds.map((id) => ({ type: "public-key", id: fromB64(id) })), attestation: "none",
  } });
  const a = made.response;
  const kept = await postTo("/account/passkeys/register/verify", { id: toB64(made.rawId), clientDataJSON: toB64(a.clientDataJSON), attestationObject: toB64(a.attestationObject) });
  if (!kept.ok) throw new Error(tr("La clé n'a pas été acceptée.", "The passkey was not accepted."));
}
const codeError = (code) => ({
  busy: tr("Trop d'essais. Réessaie dans quelques minutes.", "Too many attempts. Try again in a few minutes."),
  cooldown: tr("Un code vient d'être envoyé. Attends un peu avant d'en demander un autre.", "A code was just sent. Wait a moment before requesting another."),
  expired: tr("Ce code a expiré. Demandes-en un autre.", "This code expired. Request a new one."),
  max_attempts: tr("Trop d'essais. Demande un autre code.", "Too many attempts. Request another code."),
})[code];
async function mailCode() {
  const me = await fetch("/account", { credentials: "include" }).then((r) => r.json());
  if (!me.email) throw new Error(tr("Connecte-toi d'abord avec ton compte Rooftop.", "Sign in with your Rooftop account first."));
  const sent = await postTo("/account/auth/email-otp/send-verification-otp", { email: me.email, type: "sign-in" });
  if (!sent.ok) throw new Error(codeError(sent.data.error) || tr("Le code n'a pas pu être envoyé.", "Could not send the code."));
  return me.email;
}
async function readCode(otp) {
  const read = await postTo("/account/reauth", { otp });
  if (!read.ok) throw new Error(codeError(read.data.error) || tr("Ce code n'est pas le bon.", "That code is not valid."));
}
async function readPassword(password) {
  const read = await postTo("/account/reauth", { password });
  if (!read.ok) throw new Error(codeError(read.data.error) || tr("Mot de passe incorrect.", "Wrong password."));
}
async function proofChoices() {
  const [me, auth] = await Promise.all([
    fetch("/account", { credentials: "include" }).then((r) => r.json()).catch(() => ({})),
    fetch("/account/auth/methods", { credentials: "include" }).then((r) => r.json()).catch(() => ({ emailCode: true, emailPassword: false })),
  ]);
  return { emailCode: auth.emailCode !== false, emailPassword: Boolean(auth.emailPassword && me.hasPassword) };
}`
