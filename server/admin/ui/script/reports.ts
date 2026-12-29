/** The safety reports, and what is done about them. */
export const REPORTS = String.raw`const reportState = (s) => ({
  open: [tr("Ouvert", "Open"), "pill-ban"],
  removed: [tr("Message supprimé", "Message removed"), "pill-new"],
  barred: [tr("Banni", "Banned"), "pill-ban"],
  closed: [tr("Clos", "Closed"), "pill-place"],
  lifted: [tr("Levé", "Lifted"), "pill-ok"],
  abusive: [tr("Abusif", "Abusive"), "pill-shadow"],
  muted: [tr("Signaleur muet", "Reporter muted"), "pill-place"],
})[s] || [s, "pill-place"];
const reportWhy = (w) => ({
  child: tr("Mineur en danger", "Child safety"),
  hate: tr("Haine", "Hate speech"),
  sexual: tr("Sexuel", "Sexual content"),
  violence: tr("Violence", "Violence"),
  spam: tr("Spam", "Spam"),
  other: tr("Autre", "Other"),
})[w] || w;
const reportActInfo = (k) => ({
  remove: { label: tr("Supprimer le message", "Delete message"), icon: "trash-2", cls: "btn-warn", done: tr("Message supprimé.", "Message deleted.") },
  close: { label: tr("Rien à signaler", "Dismiss"), icon: "check", cls: "", done: tr("Signalement clos.", "Report closed.") },
  abuse: { label: tr("Signalement abusif", "Abusive report"), icon: "user-x", cls: "btn-warn", twice: tr("Confirmer : muet, puis banni au 2e ?", "Confirm: mute now, ban on 2nd offense?"), done: tr("Signalement marqué abusif.", "Report marked abusive.") },
  bar: { label: tr("Bannir la cible", "Ban target"), icon: "ban", cls: "btn-danger", twice: tr("Confirmer le ban ?", "Confirm ban?"), done: tr("Compte banni.", "Account banned.") },
  lift: { label: tr("Lever la sanction", "Lift sanction"), icon: "unlock", cls: "", twice: tr("Confirmer ?", "Confirm?"), done: tr("Sanction levée.", "Sanction lifted.") },
})[k];
const reportsView = { all: false, list: [] };

/** What can be done of a report, by its state and one's rights: the server checks it again. */
function reportActs(r) {
  const ban = hasPerm("users.ban");
  const moderate = ban || hasPerm("content.moderate") || hasPerm("users.shadowban");
  if (r.state === "open") return r.asked ? [] : [
    ...(moderate && (r.message !== null || r.note !== null) ? ["remove"] : []),
    ...(moderate ? ["close"] : []),
    ...(ban ? ["abuse", "bar"] : []),
  ];
  if (!ban) return [];
  return r.state === "closed" ? ["abuse"] : r.state === "barred" || r.state === "abusive" ? ["lift"] : [];
}

const reportWho = (account, name) => canProfileAccount(account, name)
  ? userTrigger(account, name)
  : '<span class="cell">' + face(account, name) + "<strong>" + esc(name) + "</strong>" + (account ? "" : ' <span class="muted">(' + esc(tr("invité", "guest")) + ")</span>") + "</span>";

function renderReports() {
  const open = reportsView.list.filter((r) => r.state === "open");
  $("#reports-open").textContent = tr("Ouverts {0}", "Open {0}", open.length);
  $("#reports-all").textContent = tr("Tous {0}", "All {0}", reportsView.list.length);
  $("#reports-open").classList.toggle("active", !reportsView.all);
  $("#reports-all").classList.toggle("active", reportsView.all);
  const shown = reportsView.all ? reportsView.list : open;
  const box = $("#reports-list");
  box.innerHTML = shown.map((r) => {
    const [label, cls] = reportState(r.state);
    return '<article class="game-card" data-report="' + r.id + '"><div class="game-body rep">'
      + '<div class="rep-line"><span class="pill ' + (r.why === "child" ? "pill-ban" : "pill-shadow") + '">' + ico("flag") + esc(reportWhy(r.why)) + '</span><span class="pill ' + cls + '">' + esc(label) + "</span>"
      + (r.reporterNew ? '<span class="pill pill-new">' + esc(tr("Compte de moins de 24 h", "Account under 24h old")) + "</span>" : "")
      + (r.reporterMuted ? '<span class="pill pill-shadow">' + esc(tr("Signaleur muet ({0})", "Reporter muted ({0})", r.reporterStrikes)) + "</span>" : "")
      + (r.files.length ? '<span class="pill pill-place">' + esc(pl(r.files.length, "{0} pièce", "{0} pièces", "{0} file", "{0} files")) + "</span>" : "")
      + '<span class="muted">#' + r.id + " · " + esc(r.place || "hub") + " · " + esc(fmtDate(r.at)) + "</span></div>"
      + "<div>" + reportWho(r.about, r.aboutName) + ' <span class="muted">' + esc(tr("signalé par", "reported by")) + "</span> " + reportWho(r.by, r.byName) + "</div>"
      + (r.text ? '<p class="said">« ' + esc(r.text.slice(0, 400)) + " »</p>" : '<p class="muted">' + esc(tr("Aucun texte ni message cité.", "No text or quoted message.")) + "</p>")
      + '<div class="actions">' + (r.asked && r.state === "open" ? '<span class="muted">' + esc(tr("Action en cours...", "Action in progress...")) + "</span>" : "")
      + reportActs(r).map((a) => { const info = reportActInfo(a); return '<button class="btn ' + info.cls + '" data-act="' + a + '">' + ico(info.icon) + esc(info.label) + "</button>"; }).join("") + "</div></div></article>";
  }).join("") || empty("check", tr("Aucun signalement en attente.", "No pending reports."));
  box.querySelectorAll("[data-act]").forEach((b) => {
    const act = reportActInfo(b.dataset.act);
    onSure(b, act.twice, async () => {
      await api("/api/admin/reports/" + b.closest("[data-report]").dataset.report + "/decide", { method: "POST", body: JSON.stringify({ decision: b.dataset.act }) });
      toast(act.done);
      await Promise.all([loadReports(), loadOverview()]);
    });
  });
}

async function loadReports() {
  try {
    reportsView.list = (await api("/api/admin/reports?all=1")).reports;
    renderReports();
  } catch (e) { $("#reports-list").innerHTML = '<div class="muted">' + esc(e.message) + "</div>"; }
}
$("#reports-open").onclick = () => { reportsView.all = false; renderReports(); };
$("#reports-all").onclick = () => { reportsView.all = true; renderReports(); };`
