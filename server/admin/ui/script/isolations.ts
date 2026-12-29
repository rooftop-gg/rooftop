/** Who never meets whom, and the accounts that look like one person. */
export const ISOLATIONS = `async function loadIsolations() {
  if (!state.users.length) loadUsers().catch(() => {});
  const data = await api("/api/admin/isolations");
  $("#iso-body").innerHTML = data.isolations.map((i) =>
    '<tr><td><span class="cell">' + userTrigger(i.a, i.aName) + " " + esc(tr("et", "and")) + " " + userTrigger(i.b, i.bName) + '</span></td><td class="muted">' + esc(i.reason || "-") + '</td><td>' + (i.by ? userTrigger(i.by, i.byName) : nameTrigger(i.byName, { team: true })) + "</td>"
    + "<td>" + (hasPerm("users.isolate") ? '<button class="btn" data-press="removeIso" data-a="' + jsEnc(i.a) + '" data-b="' + jsEnc(i.b) + '">' + ico("x") + esc(tr("Lever", "Lift")) + "</button>" : "") + "</td></tr>"
  ).join("") || '<tr><td colspan="4" class="muted">' + esc(tr("Aucune isolation active.", "No active isolations.")) + "</td></tr>";
  $("#alts-body").innerHTML = data.altClusters.map((c) =>
    '<tr><td><code class="mono">' + esc(c.kind) + ": " + esc(c.label) + "</code></td><td>" + c.accounts.map((a) =>
      userTrigger(a.account, a.name)
      + (a.email ? ' <span class="muted">(' + esc(a.email) + ")</span>" : "")
      + (a.recent ? ' <span class="pill pill-new">' + esc(tr("Nouveau {0}", "New {0}", fmtAgo(a.createdAt))) + "</span>" : "")
      + (a.banned ? ' <span class="pill pill-ban">' + esc(tr("Banni", "Banned")) + "</span>" : "")
      + (a.shadowbanned ? ' <span class="pill pill-shadow">' + esc(tr("Masqué", "Shadowbanned")) + "</span>" : "")
    ).join(" · ") + "</td></tr>"
  ).join("") || '<tr><td colspan="2" class="muted">' + esc(tr("Aucun compte lié détecté.", "No linked accounts detected.")) + "</td></tr>";
}

$("#iso-add").onclick = async () => {
  try {
    await api("/api/admin/isolations", { method: "POST", body: JSON.stringify({ a: $("#iso-a").value, b: $("#iso-b").value, reason: $("#iso-reason").value }) });
    $("#iso-reason").value = "";
    toast(tr("Isolation activée.", "Isolation enabled."));
    await Promise.all([loadOverview(), loadIsolations(), loadUsers()]);
  } catch (e) { toast(e.message); }
};

async function removeIso(a, b) {
  try {
    await api("/api/admin/isolations", { method: "DELETE", body: JSON.stringify({ a: decodeURIComponent(a), b: decodeURIComponent(b) }) });
    toast(tr("Isolation levée.", "Isolation lifted."));
    await Promise.all([loadOverview(), loadIsolations(), loadUsers()]);
  } catch (e) { toast(e.message); }
}`
