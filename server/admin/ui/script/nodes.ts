/** Dedicated Nodes & Load screen (#nodes): hosts, regional servers, and voice/video media relays. */
export const NODES = String.raw`let nodesTurn = 0, nodesSnap = null, nodesErr = "";

const fmtGb = (mb) => mb == null ? "-" : (mb >= 1024 ? (mb / 1024).toFixed(1) + " GB" : Math.round(mb) + " MB");
const fmtUptime = (sec) => {
  if (sec == null || sec < 0) return "-";
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d > 0) return tr("{0} j {1} h", "{0}d {1}h", d, h);
  if (h > 0) return tr("{0} h {1} min", "{0}h {1}m", h, m);
  return tr("{0} min", "{0}m", Math.max(1, m));
};
const meterTone = (pct) => pct == null ? "" : pct >= 85 ? "bad" : pct >= 70 ? "warn" : "ok";
const meterRow = (label, pct, detail) => {
  const safe = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  const tone = meterTone(pct);
  return '<div class="node-meter"><div class="node-meter-head"><span>' + esc(label) + '</span><strong class="' + tone + '">' + esc(detail) + '</strong></div>'
    + '<div class="meter-track"><i class="meter-fill ' + tone + '" style="width:' + safe.toFixed(1) + '%"></i></div></div>';
};
const statCell = (label, value, tone = "") => '<div class="node-stat"><span>' + esc(label) + '</span><strong class="' + tone + '">' + esc(value) + "</strong></div>";

function fmtClock(ms) {
  return ms ? new Date(ms).toLocaleTimeString(ADMIN_INTL, { hour: "2-digit", minute: "2-digit" }) : "";
}

function dualChart({ title, seriesA, seriesB, labelA, labelB, colorA, colorB, maxFixed = null, unit = "" }) {
  const pts = seriesA.length >= seriesB.length ? seriesA : seriesB;
  if (!pts.length) return "";
  const w = 360, h = 88, l = 30, r = 8, t = 10, b = 18;
  const vals = [...seriesA.map((p) => p.v), ...seriesB.map((p) => p.v)].filter((v) => v != null && Number.isFinite(v));
  const top = maxFixed != null ? maxFixed : Math.max(1, ...vals, 4);
  const n = pts.length;
  const x = (i) => n <= 1 ? (l + w - r) / 2 : l + (i * (w - l - r)) / (n - 1);
  const y = (v) => t + (h - t - b) * (1 - Math.max(0, Math.min(top, v)) / top);
  const buildPath = (arr) => {
    let d = "";
    arr.forEach((p, i) => {
      if (p.v == null) return;
      d += (d ? "L" : "M") + x(i).toFixed(1) + " " + y(p.v).toFixed(1);
    });
    return d;
  };
  const pathA = buildPath(seriesA);
  const pathB = buildPath(seriesB);
  const lastA = [...seriesA].reverse().find((p) => p.v != null);
  const lastB = [...seriesB].reverse().find((p) => p.v != null);
  const firstAt = pts[0]?.at || 0;
  const lastAt = pts.at(-1)?.at || 0;
  const fmtVal = (v) => unit === "%" ? percent(v) : num(v) + unit;
  return '<div class="node-chart">'
    + '<div class="node-chart-head"><span>' + esc(title) + '</span><span class="node-legend">'
    + (labelA ? '<i><b style="background:' + colorA + '"></b>' + esc(labelA) + (lastA ? " " + esc(fmtVal(lastA.v)) : "") + "</i>" : "")
    + (labelB ? '<i><b style="background:' + colorB + '"></b>' + esc(labelB) + (lastB ? " " + esc(fmtVal(lastB.v)) : "") + "</i>" : "")
    + "</span></div>"
    + (n < 2
      ? '<p class="node-chart-cold">' + esc(tr("Collecte de l'historique en cours (1 point / min)...", "Collecting 60-minute history (1 point / min)...")) + "</p>"
      : '<svg viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none" role="img" aria-label="' + esc(title) + '">'
        + '<line class="grid" x1="' + l + '" x2="' + (w - r) + '" y1="' + y(top) + '" y2="' + y(top) + '"/>'
        + '<line class="grid" x1="' + l + '" x2="' + (w - r) + '" y1="' + y(top / 2) + '" y2="' + y(top / 2) + '"/>'
        + '<line class="grid" x1="' + l + '" x2="' + (w - r) + '" y1="' + y(0) + '" y2="' + y(0) + '"/>'
        + '<text x="' + (l - 5) + '" y="' + (y(top) + 3) + '" text-anchor="end">' + esc(String(Math.round(top)) + unit) + "</text>"
        + '<text x="' + (l - 5) + '" y="' + (y(0) + 3) + '" text-anchor="end">0</text>'
        + '<text x="' + l + '" y="' + (h - 3) + '" text-anchor="start">' + esc(fmtClock(firstAt)) + "</text>"
        + '<text x="' + (w - r) + '" y="' + (h - 3) + '" text-anchor="end">' + esc(fmtClock(lastAt)) + "</text>"
        + (pathB ? '<path fill="none" stroke="' + colorB + '" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" d="' + pathB + '"/>' : "")
        + (pathA ? '<path fill="none" stroke="' + colorA + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" d="' + pathA + '"/>' : "")
        + "</svg>")
    + "</div>";
}

function hostRoleLabel(role) {
  if (role === "primary") return tr("Principal", "Primary");
  if (role === "regional") return tr("Régional", "Regional");
  return tr("Autonome", "Standalone");
}

function hostCardHtml(h, primaryLabel = "") {
  const highLoad = h.up && ((h.lagMs != null && h.lagMs >= 120) || (h.cpuPct != null && h.cpuPct >= 80) || (h.ramPct != null && h.ramPct >= 82));
  const lowDisk = h.up && h.diskPct != null && h.diskPct >= 82;
  const statusPill = !h.up
    ? pill("pill-ban", "zap", tr("EN PANNE", "DOWN"))
    : (highLoad || lowDisk)
      ? '<span class="node-pills">'
        + (highLoad ? pill("pill-shadow", "clock", tr("CHARGÉ", "HIGH LOAD")) : "")
        + (lowDisk ? pill("pill-shadow", "server", tr("DISQUE", "LOW DISK")) : "")
        + "</span>"
      : pill("pill-ok", "check", "UP");
  const cpuDetail = h.cpuPct != null
    ? percent(h.cpuPct) + (h.cpuCores ? " · " + h.cpuCores + " vCPU" : "")
    : (h.cpuCores ? h.cpuCores + " vCPU" : "-");
  const ramDetail = h.ramUsedMb != null && h.ramTotalMb != null
    ? fmtGb(h.ramUsedMb) + " / " + fmtGb(h.ramTotalMb) + (h.ramPct != null ? " (" + percent(h.ramPct) + ")" : "")
    : "-";
  const diskDetail = h.diskUsedGb != null && h.diskTotalGb != null
    ? h.diskUsedGb.toFixed(1) + " / " + h.diskTotalGb.toFixed(1) + " GB" + (h.diskPct != null ? " (" + percent(h.diskPct) + ")" : "")
    : "-";
  const lagTone = h.lagMs == null ? "" : h.lagMs >= 150 ? "bad" : h.lagMs >= 50 ? "warn" : "ok";
  const loadText = Array.isArray(h.loadAvg) ? h.loadAvg.map((v) => Number(v).toFixed(2)).join(" / ") : "-";
  const hist = Array.isArray(h.history) ? h.history : [];
  const rttLabel = h.local
    ? tr("local", "local")
    : (h.latencyMs != null
      ? (primaryLabel ? tr("{0} ms depuis {1}", "{0} ms from {1}", Math.round(h.latencyMs), primaryLabel) : Math.round(h.latencyMs) + " ms")
      : "");
  const metaBits = [h.domain || h.id, rttLabel, h.uptimeSec != null ? tr("uptime {0}", "uptime {0}", fmtUptime(h.uptimeSec)) : "", h.platform && h.arch ? h.platform + " · " + h.arch : ""].filter(Boolean).join(" · ");

  return '<article class="node-card' + (h.up ? "" : " down") + '">'
    + '<header class="node-card-head"><div><div class="node-card-title">' + ico("server") + "<strong>" + esc(h.label) + "</strong>" + pill("", "", hostRoleLabel(h.role)) + '</div><small class="muted">' + esc(metaBits) + "</small></div>" + statusPill + "</header>"
    + (!h.up
      ? '<p class="kb-warn">' + esc(tr("Serveur hôte injoignable depuis le nœud principal.", "Host server unreachable from the primary node.")) + "</p>"
      : '<div class="node-meters">'
        + meterRow("CPU", h.cpuPct, cpuDetail)
        + meterRow("RAM", h.ramPct, ramDetail)
        + (h.diskTotalGb != null ? meterRow(tr("Disque", "Disk"), h.diskPct, diskDetail) : "")
        + "</div>"
        + '<div class="node-stats">'
        + statCell(tr("Charge (1/5/15m)", "Load avg (1/5/15m)"), loadText)
        + statCell(tr("Latence boucle", "Event-loop lag"), h.lagMs != null ? h.lagMs + " ms" : "-", lagTone)
        + statCell(tr("Processus RSS / Heap", "Process RSS / Heap"), (h.rssMb != null ? h.rssMb + " MB" : "-") + (h.heapMb != null ? " / " + h.heapMb + " MB" : ""))
        + statCell(tr("Fichiers ouverts", "Open files"), h.files != null ? num(h.files) : "-")
        + statCell(tr("Serveurs actifs", "Active servers"), num(h.placesOpen) + " / " + num(h.placesTotal))
        + statCell(tr("Utilisateurs", "Users"), num(h.users) + " · " + tr("{0} vocal", "{0} voice", num(h.voice)) + (h.streaming ? " · " + tr("{0} stream", "{0} stream", num(h.streaming)) : ""))
        + "</div>"
        + '<div class="node-charts">'
        + dualChart({
            title: tr("CPU et RAM (60 min)", "CPU & RAM (60m)"),
            seriesA: hist.map((p) => ({ at: p.at, v: p.cpuPct })),
            seriesB: hist.map((p) => ({ at: p.at, v: p.ramPct })),
            labelA: "CPU",
            labelB: "RAM",
            colorA: "#818CF8",
            colorB: "#34D399",
            maxFixed: 100,
            unit: "%",
          })
        + dualChart({
            title: tr("Connectés et vocal (60 min)", "Online & voice (60m)"),
            seriesA: hist.map((p) => ({ at: p.at, v: p.users })),
            seriesB: hist.map((p) => ({ at: p.at, v: p.voice })),
            labelA: tr("En ligne", "Online"),
            labelB: tr("Vocal", "Voice"),
            colorA: "#60A5FA",
            colorB: "#34D399",
          })
        + "</div>")
    + "</article>";
}

function mediaCardHtml(m, multi, primaryLabel = "") {
  const hot = m.up && ((m.cpuPct != null && m.cpuPct >= 75) || (m.ramPct != null && m.ramPct >= 80) || (m.bwPct != null && m.bwPct >= 75));
  const statusPill = !m.up
    ? pill("pill-ban", "zap", tr("EN PANNE", "DOWN"))
    : hot
      ? pill("pill-shadow", "clock", tr("CHARGÉ", "HIGH LOAD"))
      : pill("pill-ok", "check", "UP");
  const hist = Array.isArray(m.history) ? m.history : [];
  const hasSys = m.cpuPct != null || m.ramUsedMb != null || m.rxMbps != null || m.txMbps != null || m.maxMbps != null;
  const bwText = m.rxMbps != null || m.txMbps != null
    ? "↓ " + (m.rxMbps != null ? m.rxMbps.toFixed(1) : "0.0") + " / ↑ " + (m.txMbps != null ? m.txMbps.toFixed(1) : "0.0") + " Mbps"
    : "-";
  const bwDetail = m.maxMbps != null
    ? "↑ " + (m.txMbps != null ? m.txMbps.toFixed(1) : "0.0") + " / " + m.maxMbps + " Mbps" + (m.bwPct != null ? " (" + percent(m.bwPct) + ")" : "")
    : bwText;
  const egressText = m.bytesOutGb != null
    ? (m.bytesOutGb >= 1024 ? (m.bytesOutGb / 1024).toFixed(2) + " TB" : m.bytesOutGb.toFixed(1) + " GB") + (m.monthlyTb != null ? " / " + m.monthlyTb + " TB" : "")
    : (m.monthlyTb != null ? m.monthlyTb + " TB / mo" : "-");
  const ramText = m.ramUsedMb != null
    ? (m.ramTotalMb != null ? fmtGb(m.ramUsedMb) + " / " + fmtGb(m.ramTotalMb) + (m.ramPct != null ? " (" + percent(m.ramPct) + ")" : "") : fmtGb(m.ramUsedMb))
    : "-";
  const hasBwChart = hist.some((p) => p.txMbps != null || p.rxMbps != null);
  const sysCells = [
    m.ramPct == null && m.ramUsedMb != null ? statCell("RAM", ramText) : "",
    m.rxMbps != null || m.txMbps != null ? statCell(tr("Débit en direct", "Live throughput"), bwText, meterTone(m.bwPct)) : "",
    m.bytesOutGb != null || m.monthlyTb != null ? statCell(tr("Trafic sortant", "Egress"), egressText) : "",
  ].filter(Boolean);

  const rttLabel = m.up && m.latencyMs != null
    ? (!m.primary && primaryLabel ? tr("{0} ms depuis {1}", "{0} ms from {1}", Math.round(m.latencyMs), primaryLabel) : Math.round(m.latencyMs) + " ms")
    : "";

  return '<article class="node-card' + (m.up ? "" : " down") + '">'
    + '<header class="node-card-head"><div><div class="node-card-title">' + ico("volume-2") + "<strong>" + esc(m.label) + "</strong>" + (m.primary && multi ? pill("", "", tr("Principal", "Primary")) : "") + '</div><small class="muted">' + esc(m.id) + (rttLabel ? " · " + esc(rttLabel) : "") + (m.maxMbps != null ? " · " + m.maxMbps + " Mbps" : "") + "</small></div>" + statusPill + "</header>"
    + (!m.up
      ? '<p class="kb-warn">' + esc(multi ? tr("Les nouveaux appels basculent automatiquement sur la région principale.", "New calls automatically fall back to the primary region.") : tr("Vérifie les ports UDP 7882 et TCP 7881 ou l'état du relais vocal.", "Check UDP 7882 and TCP 7881 ports or voice relay status.")) + "</p>"
      : '<div class="node-stats three">'
        + statCell(tr("Salons actifs", "Active rooms"), num(m.rooms))
        + statCell(tr("Participants", "Participants"), num(m.participants), m.participants ? "ok" : "")
        + statCell(tr("Flux publiés", "Publishers"), num(m.publishers || 0))
        + "</div>"
        + (hasSys
          ? '<div class="node-meters">'
            + (m.cpuPct != null ? meterRow("CPU", m.cpuPct, percent(m.cpuPct) + (m.cpuCores ? " · " + m.cpuCores + " vCPU" : "")) : "")
            + (m.ramPct != null ? meterRow("RAM", m.ramPct, ramText) : "")
            + (m.maxMbps != null ? meterRow(tr("Bande passante", "Bandwidth"), m.bwPct, bwDetail) : "")
            + "</div>"
            + (sysCells.length ? '<div class="node-stats' + (sysCells.length === 2 ? " two" : "") + '">' + sysCells.join("") + "</div>" : "")
          : "")
        + '<div class="node-charts">'
        + dualChart({
            title: tr("Latence et participants (60 min)", "Latency & participants (60m)"),
            seriesA: hist.map((p) => ({ at: p.at, v: p.latencyMs })),
            seriesB: hist.map((p) => ({ at: p.at, v: p.participants })),
            labelA: "RTT",
            labelB: tr("Vocal", "Voice"),
            colorA: "#F59E0B",
            colorB: "#34D399",
            unit: "",
          })
        + (hasBwChart
          ? dualChart({
              title: tr("Bande passante (60 min)", "Bandwidth (60m)"),
              seriesA: hist.map((p) => ({ at: p.at, v: p.txMbps })),
              seriesB: hist.map((p) => ({ at: p.at, v: p.rxMbps })),
              labelA: "TX",
              labelB: "RX",
              colorA: "#818CF8",
              colorB: "#38BDF8",
              maxFixed: m.maxMbps || null,
              unit: " Mbps",
            })
          : "")
        + "</div>")
    + "</article>";
}

function drawNodes() {
  const kpis = $("#nodes-kpis"), hostsBox = $("#nodes-hosts"), mediaBox = $("#nodes-media");
  if (!kpis || !hostsBox || !mediaBox) return;
  if (!nodesSnap) {
    if (nodesErr) {
      redraw(hostsBox, empty("zap", tr("Impossible de charger les nœuds : {0}", "Failed to load nodes: {0}", nodesErr)));
      redraw(mediaBox, "");
    }
    return;
  }
  const { totals: t, hosts = [], media = [], at } = nodesSnap;
  const primary = hosts[0] || null;
  $("#nodes-at").textContent = at ? tr("MAJ {0}", "Updated {0}", fmtAgo(at)) : "";
  $("#nodes-status").innerHTML = pill(t.nodesDown ? "pill-ban" : "pill-ok", "server", t.nodesDown
    ? tr("{0} en panne · {1}/{2} UP", "{0} down · {1}/{2} UP", t.nodesDown, t.nodesUp, t.nodesTotal)
    : tr("{0}/{1} UP", "{0}/{1} UP", t.nodesUp, t.nodesTotal));

  redraw(kpis,
    '<div class="kpi"><div class="kpi-label">' + ico("server") + "<span>" + esc(tr("Nœuds en ligne", "Nodes online")) + '</span></div><div class="kpi-val' + (t.nodesDown ? " danger" : "") + '">' + esc(t.nodesUp + " / " + t.nodesTotal) + '</div><small class="muted">' + esc(tr("{0} hôte(s) · {1} relais", "{0} host(s) · {1} relay(s)", t.hostsTotal, t.mediaTotal)) + "</small></div>"
    + '<div class="kpi"><div class="kpi-label">' + ico("users") + "<span>" + esc(tr("Charge directe", "Live load")) + '</span></div><div class="kpi-val">' + esc(num(t.users)) + '</div><small class="muted">' + esc(tr("{0} vocal · {1} stream · {2} flux", "{0} voice · {1} stream · {2} pub", num(t.voice), num(t.streaming), num(t.publishers)) + (t.totalTxMbps ? " · ↑ " + t.totalTxMbps.toFixed(1) + " Mbps" : "")) + "</small></div>"
    + '<div class="kpi"><div class="kpi-label">' + ico("zap") + "<span>" + esc(tr("CPU principal", "Primary CPU")) + '</span></div><div class="kpi-val ' + (primary && primary.cpuPct != null && primary.cpuPct >= 85 ? "danger" : primary && primary.cpuPct != null && primary.cpuPct >= 70 ? "warn" : "") + '">' + esc(primary && primary.cpuPct != null ? percent(primary.cpuPct) : "-") + '</div><small class="muted">' + esc(primary ? tr("boucle {0} ms · {1} vCPU", "lag {0} ms · {1} vCPU", primary.lagMs ?? 0, primary.cpuCores || 1) : "-") + "</small></div>"
    + '<div class="kpi"><div class="kpi-label">' + ico("bar-chart") + "<span>" + esc(tr("RAM et disque", "RAM & disk")) + '</span></div><div class="kpi-val ' + (primary && primary.ramPct != null && primary.ramPct >= 85 ? "danger" : primary && primary.ramPct != null && primary.ramPct >= 70 ? "warn" : "") + '">' + esc(primary && primary.ramPct != null ? percent(primary.ramPct) : "-") + '</div><small class="muted">' + esc(primary ? (fmtGb(primary.ramUsedMb) + " / " + fmtGb(primary.ramTotalMb) + (primary.diskPct != null ? " · " + tr("disque {0}", "disk {0}", percent(primary.diskPct)) : "")) : "-") + "</small></div>"
  );

  const primaryLabel = primary?.label || "";
  hostsBox.classList.toggle("single", hosts.length <= 1);
  redraw(hostsBox, hosts.length
    ? hosts.map((h) => hostCardHtml(h, primaryLabel)).join("")
    : empty("server", tr("Aucun serveur hôte remonté.", "No host server telemetry reported.")));

  mediaBox.classList.toggle("single", media.length === 1);
  const orderedMedia = [...media].sort((a, b) => Number(a.up) - Number(b.up) || Number(b.primary) - Number(a.primary));
  redraw(mediaBox, orderedMedia.length
    ? orderedMedia.map((m) => mediaCardHtml(m, orderedMedia.length > 1, primaryLabel)).join("")
    : empty("volume-2", tr("Les appels sont désactivés sur ce serveur.", "Calls are disabled on this server.")));
}

async function loadNodes(force = false) {
  const turn = ++nodesTurn;
  try {
    const data = await api("/api/admin/nodes" + (force ? "?force=1" : ""));
    if (turn !== nodesTurn) return;
    nodesSnap = data;
    nodesErr = "";
    drawNodes();
  } catch (e) {
    if (turn !== nodesTurn) return;
    nodesErr = e.message || tr("Chargement impossible", "Failed to load");
    drawNodes();
  }
}

$("#nodes-refresh").onclick = () => {
  const btn = $("#nodes-refresh");
  btn.disabled = true;
  loadNodes(true).finally(() => { btn.disabled = false; });
};
setInterval(() => {
  if ($("#tab-nodes")?.classList.contains("active") && !document.hidden) loadNodes().catch(() => {});
}, 10000);`
