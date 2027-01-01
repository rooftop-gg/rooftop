/** The Dashboard cockpit: one screen, zero scroll, clickable summary cards leading to detail sections. */
export const HOME = String.raw`const home = { data: null, error: "", alerts: "", range: 30, asked: 0 };
const num = (n) => Number(n || 0).toLocaleString(ADMIN_INTL);
const share = (part, whole) => whole ? Math.min(100, Math.round((part / whole) * 1000) / 10) : 0;
const percent = (n) => Number(n || 0).toLocaleString(ADMIN_INTL, { maximumFractionDigits: 1 }) + (ADMIN_LOCALE === "fr" ? " %" : "%");
const put = (id, html) => redraw($(id), html);
const nothing = (words) => '<p class="none">' + esc(words) + "</p>";

async function loadHome() {
  const ticket = ++home.asked;
  try {
    const data = await api("/api/admin/dashboard");
    if (ticket !== home.asked) return;
    home.data = data;
    home.error = "";
    drawHome();
  } catch (e) {
    if (ticket !== home.asked) return;
    home.error = e.message || tr("Chargement impossible", "Failed to load");
    drawHome();
  }
}

function monitorHtml(m) {
  const up = m.status === "UP", slow = up && (m.uptime24h < 99.5 || m.ms > 1200);
  const hours = m.hours?.length ? m.hours.slice(-24) : Array(24).fill("empty");
  return '<div class="mon' + (up ? "" : " down") + '"><div><strong title="' + esc(m.url) + '">' + esc(m.name) + '</strong><b class="' + (up ? slow ? "warn" : "up" : "down") + '">' + (up ? percent(Math.round(m.uptime24h * 10) / 10) : esc(tr("EN PANNE", "DOWN"))) + "</b><small>" + (up && m.ms ? Math.round(m.ms) + " ms" : "") + "</small></div>"
    + (up ? "" : '<p class="kb-warn">' + esc(m.lastError || (m.statusCode >= 400 ? tr("Réponse HTTP {0}", "HTTP response {0}", m.statusCode) : tr("Service injoignable ou délai dépassé", "Service unreachable or timed out"))) + "</p>") + '<div class="ticks" title="' + esc(tr("Les 24 dernières heures", "Last 24 hours")) + '">' + hours.map((h) => '<i class="' + (h === "empty" ? "" : ["up", "down"].includes(h) ? h : "warn") + '"></i>').join("") + '</div><small class="muted">' + esc(m.url.replace(/^https?:[/][/]/, "")) + "</small></div>";
}

function miniTile(label, value, { icon = "", tone = "" } = {}) {
  return '<div class="mini-tile"><span class="mini-tile-k">' + (icon ? ico(icon) : "") + esc(label) + '</span><strong class="mini-tile-v ' + tone + '">' + esc(value) + "</strong></div>";
}

function activeSparkline(series, days) {
  const pts = Array.isArray(series) ? series.slice(-days) : [];
  if (pts.length < 2) return "";
  const w = 420, h = 96, l = 28, r = 8, t = 10, b = 18;
  const maxVal = Math.max(1, ...pts.map((p) => p.dau || 0));
  const step = maxVal <= 10 ? 5 : maxVal <= 50 ? 10 : Math.ceil(maxVal / 4 / 10) * 10;
  const top = Math.ceil(maxVal / step) * step || maxVal;
  const x = (i) => l + (i * (w - l - r)) / (pts.length - 1);
  const y = (v) => t + (h - t - b) * (1 - v / top);
  const fmtDay = (at) => new Date(at).toLocaleDateString(ADMIN_INTL, { day: "2-digit", month: "2-digit", timeZone: "UTC" });
  const dauPath = pts.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p.dau || 0).toFixed(1)).join("");
  const area = dauPath + "L" + x(pts.length - 1).toFixed(1) + " " + y(0).toFixed(1) + "L" + l + " " + y(0).toFixed(1) + "Z";
  const lastDau = pts.at(-1).dau || 0;
  return '<div class="cockpit-chart"><svg viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none" role="img" aria-label="' + esc(tr("Courbe DAU sur {0} jours", "DAU trend over {0} days", days)) + '">'
    + '<line class="grid" x1="' + l + '" x2="' + (w - r) + '" y1="' + y(top) + '" y2="' + y(top) + '"/>'
    + '<line class="grid" x1="' + l + '" x2="' + (w - r) + '" y1="' + y(top / 2) + '" y2="' + y(top / 2) + '"/>'
    + '<line class="grid" x1="' + l + '" x2="' + (w - r) + '" y1="' + y(0) + '" y2="' + y(0) + '"/>'
    + '<text x="' + (l - 5) + '" y="' + (y(top) + 3) + '" text-anchor="end">' + num(top) + "</text>"
    + '<text x="' + (l - 5) + '" y="' + (y(0) + 3) + '" text-anchor="end">0</text>'
    + '<text x="' + l + '" y="' + (h - 3) + '" text-anchor="start">' + esc(fmtDay(pts[0].at)) + "</text>"
    + '<text x="' + (w - r) + '" y="' + (h - 3) + '" text-anchor="end">' + esc(fmtDay(pts.at(-1).at)) + "</text>"
    + '<path class="area-dau" d="' + area + '"/>'
    + '<path class="line-dau" d="' + dauPath + '"/>'
    + '<circle class="dot-dau" cx="' + x(pts.length - 1).toFixed(1) + '" cy="' + y(lastDau).toFixed(1) + '" r="3.5"/>'
    + "</svg></div>";
}

function cockpitCard({ go, cls, icon, title, topExtra = "", bodyHtml = "", footLeft = "", footRight = "", goLabel = tr("Détails", "Details") }) {
  return '<div role="button" tabindex="0" class="cockpit-card ' + cls + '" data-go="' + esc(go) + '">'
    + '<div class="cockpit-top"><span class="cockpit-title">' + ico(icon) + esc(title) + '</span><span class="cockpit-top-right">' + topExtra + '<span class="cockpit-go">' + esc(goLabel) + ico("chevron-right") + "</span></span></div>"
    + '<div class="cockpit-body">' + bodyHtml + "</div>"
    + '<div class="cockpit-foot"><span>' + footLeft + "</span>" + (footRight ? "<span>" + footRight + "</span>" : "") + "</div>"
    + "</div>";
}

function drawHome() {
  if (!home.data) {
    if (home.error) {
      put("#home-cockpit", '<div class="empty cockpit-empty">' + ico("zap") + "<p>" + esc(tr("Dashboard indisponible : {0}", "Dashboard unavailable: {0}", home.error)) + '</p><button type="button" class="btn btn-accent" data-retry-home>' + esc(tr("Réessayer", "Retry")) + "</button></div>");
    }
    return;
  }
  const focusedGo = document.activeElement?.closest?.("#home-cockpit [data-go]")?.dataset.go || "";
  const focusedRange = document.activeElement?.closest?.("[data-range]")?.dataset.range || "";
  const { monitors = [], voiceNodes: dashNodes = [], alerts = [], configured, server = {} } = home.data;
  const nodes = liveNodes.length ? liveNodes : dashNodes;
  const upNodes = nodes.filter((n) => n.up).length;
  const downNodes = nodes.filter((n) => !n.up);
  const live = liveNow?.totals;
  const stats = state.overview?.stats;
  const up = monitors.filter((m) => m.status === "UP").length;
  const down = monitors.filter((m) => m.status === "DOWN");
  const allDown = [...down.map((m) => m.name), ...downNodes.map((n) => n.label)];
  const errAlerts = alerts.filter((x) => x.channel === "errors" || ["ERROR", "CRITICAL"].includes((x.level || "").toUpperCase())).length;

  const extHome = EXT_HOOKS.homeCards;
  $("#home-down").hidden = !down.length;
  put("#home-down", down.length ? ico("zap") + "<div><strong>" + esc(pl(down.length, "{0} service en panne", "{0} services en panne", "{0} service down", "{0} services down")) + "</strong><p>" + down.map((m) => esc(m.name) + (m.lastError || m.statusCode >= 400 ? " : " + esc(m.lastError || tr("Réponse HTTP {0}", "HTTP response {0}", m.statusCode)) : "")).join("<br>") + "</p></div>" : "");
  put("#home-status", !allDown.length
    ? pill("pill-ok", "server", (extHome ? (monitors.length ? tr("Infra {0}/{1} UP", "Infra {0}/{1} UP", up, monitors.length) : tr("Infra OK", "Infra OK")) : tr("Serveur actif", "Server online")) + (server.latencyMs != null ? " · " + Math.round(server.latencyMs) + " ms" : ""))
    : pill("pill-ban", "zap", pl(allDown.length, "{0} service en panne", "{0} services en panne", "{0} service down", "{0} services down")));
  const usersLive = live ? live.users : (server.usersNow ?? 0);
  const voiceLive = live ? live.voice : (server.voiceNow ?? 0);
  const streamLive = live ? (live.streaming ?? 0) : 0;
  const openPlaces = live ? live.placesOpen : (server.placesOpen ?? 0);
  const openReports = stats?.openReports ?? 0;
  const canModerate = ["content.moderate", "users.shadowban", "users.ban"].some(hasPerm);
  const showReportsAlert = canModerate && openReports > 0;
  const modTarget = showReportsAlert ? "reports" : "users";

  const nodeChips = nodes.length
    ? '<div class="plat-list">' + [...nodes].sort((x, y) => Number(x.up) - Number(y.up)).map((n) => {
        const hot = n.up && ((n.latencyMs != null && n.latencyMs > 500) || (n.cpuPct != null && n.cpuPct >= 75) || (n.bwPct != null && n.bwPct >= 75));
        const cls = !n.up ? "fail" : hot ? "run" : "ok";
        const bwChip = n.up && n.txMbps != null && n.txMbps >= 1 ? " · ↑" + n.txMbps.toFixed(0) + "M" : (n.up && n.latencyMs != null ? " · " + Math.round(n.latencyMs) + " ms" : "");
        const tip = n.label + " (" + n.id + ") · " + (n.up ? n.rooms + " / " + n.participants + (n.txMbps != null ? " · ↑ " + n.txMbps.toFixed(1) + (n.maxMbps ? "/" + n.maxMbps : "") + " Mbps" : "") + (n.cpuPct != null ? " · CPU " + percent(n.cpuPct) : "") : "DOWN");
        return '<button type="button" class="plat-chip plat-chip-btn ' + cls + '" data-go-tab="nodes" title="' + esc(tip) + '"><i></i>' + esc(n.label) + bwChip + "</button>";
      }).join("") + "</div>"
    : "";

  const monChips = monitors.length
    ? '<div class="plat-list">' + [...monitors].sort((x, y) => (x.status === "UP") - (y.status === "UP")).slice(0, 6).map((m) => {
        const cls = m.status === "DOWN" ? "fail" : (m.uptime24h < 99.5 || m.ms > 1200) ? "run" : "ok";
        return '<span class="plat-chip ' + cls + '" title="' + esc(m.url) + '"><i></i>' + esc(m.name) + (m.status === "UP" && m.ms ? " · " + Math.round(m.ms) + " ms" : "") + "</span>";
      }).join("") + "</div>"
    : "";

  const liveCard = cockpitCard({
    go: "live",
    cls: "wide" + (allDown.length ? " alert" : ""),
    icon: "volume-2",
    title: tr("En direct et santé", "Live & health"),
    bodyHtml: '<div class="live-split">'
      + miniTile(tr("Connectés", "Online"), num(usersLive), { icon: "users" })
      + miniTile(tr("En vocal", "In voice"), num(voiceLive), { icon: "headphones", tone: voiceLive ? "live" : "" })
      + miniTile(tr("En stream", "Streaming"), num(streamLive), { icon: "screen-share", tone: streamLive ? "accent" : "" })
      + "</div>"
      + (allDown.length ? '<div class="live-alert-line">' + ico("zap") + "<span>" + esc(pl(allDown.length, "{0} service en panne", "{0} services en panne", "{0} service down", "{0} services down")) + " : " + esc(allDown.join(", ")) + "</span></div>" : (nodes.length > 1 ? nodeChips : (monChips || nodeChips))),
    footLeft: esc(pl(openPlaces, "{0} serveur actif", "{0} serveurs actifs", "{0} active server", "{0} active servers")) + (nodes.length ? " · " + esc(tr("Vocal {0}/{1}", "Voice {0}/{1}", upNodes, nodes.length)) : "") + (!configured ? "" : errAlerts ? " · " + esc(pl(errAlerts, "{0} alerte erreur", "{0} alertes erreur", "{0} error alert", "{0} error alerts")) : " · " + esc(tr("0 erreur", "0 errors"))),
    footRight: allDown.length ? pill("pill-ban", "", tr("{0} en panne", "{0} down", allDown.length)) : monitors.length ? pill("pill-ok", "", tr("{0}/{1} UP", "{0}/{1} UP", up, monitors.length)) : nodes.length ? pill("pill-ok", "", tr("{0}/{1} UP", "{0}/{1} UP", upNodes, nodes.length)) : pill("pill-ok", "", tr("En ligne", "Online")),
    goLabel: tr("En direct", "Live"),
  });

  const modCard = (sizeCls) => cockpitCard({
    go: modTarget,
    cls: sizeCls + (showReportsAlert ? " alert" : ""),
    icon: "shield",
    title: tr("Modération", "Moderation"),
    bodyHtml: stats
      ? '<div class="mini-grid">'
        + miniTile(tr("Signalements", "Reports"), canModerate ? num(openReports) : "-", { icon: "flag", tone: showReportsAlert ? "danger" : (canModerate ? "live" : "") })
        + miniTile(tr("Nouveaux 72 h", "New 72h"), "+" + num(stats.recent ?? 0), { icon: "sparkles", tone: "accent" })
        + miniTile(tr("Masqués", "Shadowbanned"), num(stats.shadowbanned), { icon: "eye-off", tone: stats.shadowbanned ? "warn" : "" })
        + miniTile(tr("Bannis", "Banned"), num(stats.banned), { icon: "ban", tone: stats.banned ? "danger" : "" })
        + "</div>"
      : '<p class="muted">' + esc(tr("Chargement...", "Loading...")) + "</p>",
    footLeft: stats ? esc(pl(stats.totalUsers, "{0} compte", "{0} comptes", "{0} account", "{0} accounts")) + " · " + esc(pl(stats.isolations ?? 0, "{0} isolation", "{0} isolations", "{0} isolation", "{0} isolations")) : "",
    footRight: !stats ? "" : showReportsAlert ? pill("pill-ban", "", tr("À traiter", "Needs review")) : canModerate ? pill("pill-ok", "", tr("Calme", "All clear")) : "",
    goLabel: showReportsAlert ? tr("Signalements", "Reports") : tr("Utilisateurs", "Users"),
  });

  const rangePicker = '<span class="cockpit-ranges" role="group" aria-label="' + esc(tr("Période", "Period")) + '">'
    + [7, 14, 30].map((d) => '<button type="button" data-range="' + d + '" class="' + (home.range === d ? "active" : "") + '" aria-pressed="' + (home.range === d) + '">' + esc(tr("{0} j", "{0}d", d)) + "</button>").join("")
    + "</span>";

  const customHome = extHome ? extHome({ data: home.data, liveCard, modCard, rangePicker }) : null;
  const verSuffix = server.version ? " · v" + server.version : "";
  $("#home-scope").textContent = customHome?.scopeText || tr("Admin de ce serveur Rooftop · {0}", "Admin for this Rooftop server · {0}", location.host + verSuffix);
  const copyBtn = $("#home-copy-url");
  if (copyBtn) copyBtn.hidden = Boolean(customHome);

  const cards = customHome?.cards || [
    liveCard,
    modCard("wide"),
    cockpitCard({
      go: "audio",
      cls: "wide",
      icon: "headphones",
      title: tr("Audio", "Audio"),
      bodyHtml: '<div><div class="cockpit-val">' + esc(num(voiceLive)) + "<small>" + esc(tr("en vocal", "in voice")) + '</small></div><p class="cockpit-sub">' + esc(tr("Qualité vocale, incidents et diagnostics 7 j", "Voice quality, incidents, and 7d diagnostics")) + "</p></div>",
      footLeft: esc(tr("Santé des appels de ce serveur", "Call health for this server")),
      goLabel: tr("Audio", "Audio"),
    }),
    cockpitCard({
      go: "roles",
      cls: "wide",
      icon: "users",
      title: tr("Équipe et réglages", "Team & settings"),
      bodyHtml: '<div><div class="cockpit-val">' + esc(stats ? num(stats.staff) : "-") + (stats ? "<small>" + esc(stats.staff === 1 ? tr("membre", "member") : tr("membres", "members")) + "</small>" : "") + '</div><p class="cockpit-sub">' + esc(tr("Droits, méthodes de connexion, SMTP et journal", "Permissions, login methods, SMTP, and audit log")) + "</p></div>",
      footLeft: esc(tr("Rôles, réglages et journal d'audit", "Roles, settings, and audit log")),
      goLabel: tr("Rôles", "Roles"),
    }),
  ];
  put("#home-cockpit", cards.join(""));
  if (focusedRange) $('#home-cockpit [data-range="' + CSS.escape(focusedRange) + '"]')?.focus();
  else if (focusedGo) $('#home-cockpit [data-go="' + CSS.escape(focusedGo) + '"]')?.focus();

  const opsCols = $("#live-ops-cols");
  if (opsCols) opsCols.hidden = !configured && !monitors.length && !alerts.length;
  $("#home-up").innerHTML = monitors.length ? pill(up === monitors.length ? "pill-ok" : "pill-ban", "", tr("{0}/{1} UP", "{0}/{1} UP", up, monitors.length)) : "";
  drawVoiceNodes();
  put("#home-monitors", monitors.length ? [...monitors].sort((x, y) => (x.status === "UP") - (y.status === "UP")).map(monitorHtml).join("") : nothing(configured ? tr("Aucune surveillance rattachée.", "No monitors attached.") : tr("Surveillance pas encore reliée à ce serveur.", "Monitoring is not linked to this server yet.")));
  drawAlerts();
}
$("#home-copy-url")?.addEventListener("click", () => copyText(location.origin));

$("#home-cockpit").onclick = (e) => {
  if (e.target.closest("[data-retry-home]")) return loadHome();
  const rangeBtn = e.target.closest("[data-range]");
  if (rangeBtn) {
    e.stopPropagation();
    home.range = Number(rangeBtn.dataset.range) || 30;
    drawHome();
    return;
  }
  const goSub = e.target.closest("[data-go-tab]");
  if (goSub) {
    e.stopPropagation();
    openTab(goSub.dataset.goTab, { push: true });
    return;
  }
  const card = e.target.closest("[data-go]");
  if (card) openTab(card.dataset.go, { push: true });
};
$("#home-cockpit").onkeydown = (e) => {
  if ((e.key === "Enter" || e.key === " ") && !e.target.closest("button")) {
    const card = e.target.closest("[data-go]");
    if (card) { e.preventDefault(); openTab(card.dataset.go, { push: true }); }
  }
};

/** The alerts, all of them or one kind (shown inside Metrics > Live). */
const alertKinds = () => [
  ["", tr("Toutes", "All"), () => true],
  ["errors", tr("Erreurs", "Errors"), (x) => x.channel === "errors" || ["ERROR", "CRITICAL"].includes(x.level)],
  ["deploys", tr("Déploiements", "Deployments"), (x) => x.channel === "deploys"],
  ["activity", tr("Activité", "Activity"), (x) => x.channel === "activity"],
];
function drawAlerts() {
  const { alerts = [], configured } = home.data || {};
  const kinds = alertKinds();
  put("#home-alert-kinds", alerts.length ? kinds.map(([k, label, fits]) => '<button type="button" class="chip' + (home.alerts === k ? " active" : "") + '" aria-pressed="' + (home.alerts === k) + '" data-kind="' + k + '">' + esc(label) + "<small>" + alerts.filter(fits).length + "</small></button>").join("") : "");
  const shown = alerts.filter(kinds.find(([k]) => k === home.alerts)[2]);
  const tone = { ERROR: "pill-ban", CRITICAL: "pill-ban", WARNING: "pill-shadow", SUCCESS: "pill-ok" };
  put("#home-alerts", shown.length ? shown.map((x) => '<div class="feed"><div>' + pill(tone[x.level.toUpperCase()] || "", "", x.level) + pill("", "", "#" + x.channel) + (x.repeat > 1 ? pill("", "", "×" + x.repeat) : "") + "<strong>" + esc(x.title) + "</strong>" + (x.text ? "<p>" + esc(x.text) + "</p>" : "") + '</div><span class="muted" title="' + esc(fmtDate(x.at)) + '">' + esc(fmtAgo(x.at)) + "</span></div>").join("") : nothing(alerts.length ? tr("Aucune alerte de ce type.", "No alerts of this type.") : configured ? tr("Aucune alerte récente.", "No recent alerts.") : tr("Alertes pas encore reliées à ce serveur.", "Alerts are not linked to this server yet.")));
}
$("#home-alert-kinds").onclick = (e) => { const b = e.target.closest("button"); if (b) { home.alerts = b.dataset.kind; drawAlerts(); } };
setInterval(() => { if (onLiveView()) { loadHome().catch(() => {}); loadOverview().catch(() => {}); } }, 60000);`
