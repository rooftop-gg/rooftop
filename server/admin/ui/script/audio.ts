/** The sound problems people ran into, in the last seven days. */
export const AUDIO = String.raw`const audioKinds = () => [
  ["mic_open_failed", tr("Micro refusé", "Mic failed")],
  ["output_open_failed", tr("Sortie refusée", "Output failed")],
  ["output_stream_error", tr("Sortie coupée", "Output dropped")],
  ["mic_silent_detected", tr("Micro silencieux", "Silent mic")],
  ["mic_manual_switch", tr("Micro changé", "Mic switched")],
  ["audio_tx_stalled", tr("Envoi bloqué", "Audio TX stalled")],
];

async function loadAudio() {
  const a = await api("/api/admin/audio");
  const kinds = audioKinds();
  const n = (kind) => a.frictions7d?.totals?.[kind] ?? 0;
  const failed = n("mic_open_failed") + n("output_open_failed") + n("output_stream_error");
  const card = (label, value, note, tone) => '<div class="kpi"><div class="kpi-label">' + esc(label) + '</div><div class="kpi-val ' + (tone || "") + '">' + esc(value) + '</div><div class="kpi-def">' + esc(note) + "</div></div>";
  $("#audio-cards").innerHTML =
    card(tr("Micro ou sortie en échec", "Mic or output failures"), failed, tr("7 jours", "7 days"), failed ? "danger" : "")
    + card(tr("Micros silencieux", "Silent mics"), n("mic_silent_detected"), tr("{0} micros changés à la main, 7 jours", "{0} manual mic switches, 7 days", n("mic_manual_switch")))
    + card(tr("Note du vocal", "Voice rating"), a.ratings.avgWeek === null || !a.ratings.countWeek ? "-" : a.ratings.avgWeek.toFixed(1) + "/5", tr("{0} notes, {1} « Son coupé », 7 jours", "{0} ratings, {1} 'Audio cut', 7 days", a.ratings.countWeek, a.ratings.soundIssuesWeek))
    + card(tr("Appels avec un écran partagé", "Calls with screen share"), a.streamCalls.week + " / " + a.streamCalls.totalCallsWeek, tr("{0} min, 7 jours · {1} en vocal maintenant", "{0} min, 7 days · {1} in voice now", a.streamCalls.streamMinutesWeek, a.live.people));
  const systems = Object.entries(a.frictions7d?.bySystem || {})
    .map(([name, map]) => ({ name, kinds: map, total: Object.values(map).reduce((sum, v) => sum + (Number(v) || 0), 0) }))
    .filter((s) => s.total).sort((x, y) => y.total - x.total);
  $("#audio-systems").innerHTML = "<tr><th>" + esc(tr("Plateforme", "Platform")) + "</th>" + kinds.map(([, l]) => "<th>" + esc(l) + "</th>").join("") + "<th>" + esc(tr("Total", "Total")) + "</th></tr>"
    + (systems.map((s) => "<tr><td><strong>" + esc(s.name) + "</strong></td>" + kinds.map(([k]) => "<td>" + (Number(s.kinds[k]) || 0) + "</td>").join("") + "<td><strong>" + s.total + "</strong></td></tr>").join("")
      || '<tr><td colspan="8" class="muted">' + esc(tr("Aucun problème de son en 7 jours.", "No audio issues in the last 7 days.")) + "</td></tr>");
  const names = Object.fromEntries(kinds);
  $("#audio-incidents").innerHTML = a.incidents.map((i) =>
    '<tr><td class="muted">' + esc(fmtDate(i.at)) + "</td><td>" + esc(names[i.kind] || i.kind) + "</td><td>" + esc(i.detail || "-") + '</td><td class="muted">' + esc([i.platform, i.version].filter(Boolean).join(" · ") || "-") + "</td><td>" + (i.authorName ? nameTrigger(i.authorName, { avatar: false, cls: "prof-inline" }) : "-") + "</td></tr>"
  ).join("") || '<tr><td colspan="5" class="muted">' + esc(tr("Aucun incident récent.", "No recent incidents.")) + "</td></tr>";
}`
