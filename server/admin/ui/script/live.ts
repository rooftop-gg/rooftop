/** Who is here now: the voice rooms, then everyone else. */
export const LIVE = String.raw`const hereLabel = (status) => ({
  online: tr("En ligne", "Online"),
  away: tr("Absent", "Away"),
  busy: tr("Occupé", "Busy"),
  invisible: tr("Invisible", "Invisible"),
})[status] || tr("En ligne", "Online");
let liveTurn = 0, liveNow = null, liveNodes = [];
const clientOf = (u) => [u.os || (u.kind === "web" ? "Web" : ""), u.version && "v" + u.version].filter(Boolean).join(" ");
async function loadLive() {
  const turn = ++liveTurn;
  const data = await api("/api/admin/live");
  if (turn !== liveTurn) return;
  liveNow = data.live ?? null;
  liveNodes = Array.isArray(data.nodes) ? data.nodes : [];
  drawLive();
  drawHome();
}
function drawVoiceNodes() {
  const box = $("#live-nodes-box");
  if (!box) return;
  const nodes = liveNodes.length ? liveNodes : (home?.data?.voiceNodes || []);
  box.hidden = !nodes.length;
  if (!nodes.length) return;
  const up = nodes.filter((n) => n.up).length;
  const down = nodes.length - up;
  const newest = Math.max(...nodes.map((n) => n.checkedAt || 0));
  $("#live-nodes-at").textContent = newest ? tr("MAJ {0}", "Updated {0}", fmtAgo(newest)) : "";
  $("#live-nodes-pills").innerHTML = pill(down ? "pill-ban" : "pill-ok", "server", tr("{0}/{1} UP", "{0}/{1} UP", up, nodes.length));
  const ordered = [...nodes].sort((a, b) => Number(a.up) - Number(b.up) || Number(b.primary) - Number(a.primary));
  redraw($("#live-nodes"), ordered.map((n) => {
    const hot = n.up && ((n.cpuPct != null && n.cpuPct >= 75) || (n.ramPct != null && n.ramPct >= 80) || (n.bwPct != null && n.bwPct >= 75));
    const tone = !n.up ? "down" : hot ? "warn" : "up";
    const meta = n.up
      ? esc(pl(n.rooms, "{0} salon actif", "{0} salons actifs", "{0} active room", "{0} active rooms")) + " · " + esc(pl(n.participants, "{0} participant", "{0} participants", "{0} participant", "{0} participants"))
      : esc(tr("Relais injoignable depuis le serveur", "Relay unreachable from server"));
    const downHelp = nodes.length > 1
      ? tr("Les nouveaux appels basculent automatiquement sur la région principale.", "New calls automatically fall back to the primary region.")
      : tr("Vérifie les ports UDP 7882 et TCP 7881 ou l'état du relais vocal.", "Check UDP 7882 and TCP 7881 ports or voice relay status.");
    return '<div class="mon' + (n.up ? "" : " down") + '"><div><strong>' + esc(n.label) + (n.primary && nodes.length > 1 ? " " + pill("", "", tr("Principal", "Primary")) : "") + '</strong><b class="' + tone + '">' + esc(n.up ? "UP" : tr("EN PANNE", "DOWN")) + "</b><small>" + (n.up && n.latencyMs != null ? Math.round(n.latencyMs) + " ms" : "") + "</small></div>"
      + (n.up ? "" : '<p class="kb-warn">' + esc(downHelp) + "</p>")
      + '<small class="muted">' + esc(n.id) + " · " + meta + "</small></div>";
  }).join(""));
}
function drawLive() {
  drawVoiceNodes();
  const box = $("#live-now"), live = liveNow;
  $("#live-at").textContent = live ? tr("MAJ {0}", "Updated {0}", fmtAgo(live.at)) : "";
  if (!live) { $("#live-pills").innerHTML = ""; return redraw(box, empty("headphones", tr("Le direct n'est pas disponible sur ce serveur.", "Live view is not available on this server."))); }
  const { users, voice, streaming } = live.totals, text = Math.max(0, users - voice);
  $("#live-pills").innerHTML = pill(voice ? "pill-ok" : "", "headphones", tr("{0} en vocal", "{0} in voice", voice)) + (streaming ? pill("pill-ban", "screen-share", tr("{0} en stream", "{0} streaming", streaming)) : "") + pill("", "message-square", tr("{0} en ligne · texte", "{0} online · text", text));
  if (!users) return redraw(box, empty("headphones", tr("Personne n'est connecté à Rooftop en ce moment.", "Nobody is connected to Rooftop right now.")));
  const secret = (p) => p.access === "private" ? pill("", "lock", tr("privé", "private")) : "";
  const who = (u) => face(u.id, u.name);
  const rooms = new Map(), rows = [];
  for (const p of live.places) for (const u of p.users) {
    if (!u.voice) { rows.push([u, ico("hash") + esc(p.name) + secret(p)]); continue; }
    const key = p.slug + "::" + u.voice;
    if (!rooms.has(key)) rooms.set(key, { name: u.voice, place: p, users: [] });
    rooms.get(key).users.push(u);
  }
  for (const u of live.users) if (!u.places.length) rows.push([u, ico("house") + esc(tr("Accueil", "Home")) + pill("", "", tr("sans serveur", "no server"))]);
  const member = (u) => {
    const tip = [hereLabel(u.status), clientOf(u)].filter(Boolean).join(" · ");
    const body = who(u) + "<strong>" + esc(u.name) + "</strong>" + (u.screen ? pill("pill-ban", "screen-share", tr("Stream", "Stream")) : "") + (u.cam ? pill("pill-role", "video", tr("Cam", "Cam")) : "") + "<small>" + esc(clientOf(u)) + "</small>";
    return canProfileAccount(u.id, u.name)
      ? '<button type="button" class="live-who" data-profile="' + esc(u.id) + '" title="' + esc([tr("Ouvrir le profil de {0}", "Open {0}'s profile", u.name), tip].filter(Boolean).join(" · ")) + '">' + body + "</button>"
      : '<span class="live-who" title="' + esc(tip) + '">' + body + "</span>";
  };
  const room = (r) => '<article class="live-room"><header>' + ico("volume-2") + "<strong>" + esc(r.name) + '</strong><span class="muted">' + esc(r.place.name) + "</span>" + secret(r.place) + pill("pill-ok", "", String(r.users.length)) + '</header><div class="fb-meta">' + r.users.map(member).join("") + "</div></article>";
  const list = [...rooms.values()].sort((a, b) => b.users.length - a.users.length);
  redraw(box, (list.length ? '<h3 class="on">' + ico("volume-2") + esc(tr("Salons vocaux actifs", "Active voice rooms")) + "<small>" + esc(tr("{0} en vocal", "{0} in voice", voice)) + " · " + esc(pl(list.length, "{0} salon", "{0} salons", "{0} room", "{0} rooms")) + '</small></h3><div class="live-rooms">' + list.map(room).join("") + "</div>"
      : '<p class="live-idle">' + ico("headphones") + "<span><strong>" + esc(tr("Aucun salon vocal actif", "No active voice rooms")) + "</strong> · " + esc(tr("les membres ci-dessous sont connectés en texte ou sur l'accueil.", "the members below are connected in text or on Home.")) + "</span></p>")
    + (rows.length ? "<h3>" + ico("message-square") + esc(tr("Connectés hors vocal (texte et accueil)", "Online outside voice (text & Home)")) + "<small>" + esc(pl(text, "{0} connecté", "{0} connectés", "{0} online", "{0} online")) + '</small></h3><div class="table-wrap"><table><thead><tr><th>' + esc(tr("Utilisateur", "User")) + "</th><th>" + esc(tr("Présence", "Location")) + "</th><th>" + esc(tr("Statut", "Status")) + '</th><th class="num">' + esc(tr("Client", "Client")) + "</th></tr></thead><tbody>"
      + rows.map(([u, where]) => '<tr><td><span class="cell">' + (canProfileAccount(u.id, u.name) ? userTrigger(u.id, u.name) : who(u) + "<strong>" + esc(u.name) + "</strong>") + '</span></td><td><span class="cell">' + where + '</span></td><td><span class="cell"><i class="here ' + esc(u.status) + '"></i>' + esc(hereLabel(u.status)) + '</span></td><td class="num"><span class="cell">' + ico(deviceIcon(u.os || u.kind)) + esc(clientOf(u) || "-") + "</span></td></tr>").join("") + "</tbody></table></div>" : ""));
}
const onLiveView = () => ($("#tab-home").classList.contains("active") || $("#tab-live").classList.contains("active")) && !document.hidden;
$("#live-open-nodes")?.addEventListener("click", () => openTab("nodes"));
setInterval(() => { if (onLiveView()) loadLive().catch(() => {}); }, 10000);`
