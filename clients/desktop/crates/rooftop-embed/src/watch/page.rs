//! The page the player runs in: the official YouTube and Twitch players, kept in step with the room.

pub(super) fn render_watch_html(port: u16, token: &str, embedded: bool) -> String {
    let pad_css = if embedded { "0" } else { "10px" };
    let head_display = if embedded { "none" } else { "flex" };
    format!(
        r##"<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rooftop · Watch Together</title>
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  html, body {{ width: 100%; height: 100%; background: #09090d; color: #f2f2f5; font-family: system-ui, -apple-system, sans-serif; overflow: hidden; }}
  body {{ display: flex; flex-direction: column; padding: {pad_css}; gap: 8px; }}
  #bar {{ display: {head_display}; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 10px; border-radius: 10px; background: #14141b; border: 1px solid rgba(255,255,255,.08); flex: none; }}
  #bar .left, #bar .right {{ display: flex; align-items: center; gap: 8px; min-width: 0; }}
  #bar .left {{ flex: 1; }}
  #bar .right {{ flex: none; }}
  #pill {{ font-size: 10.5px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: rgba(108,91,255,.22); color: #b7adff; flex: none; letter-spacing: .03em; }}
  #pill.live {{ background: rgba(235,68,90,.2); color: #ff7e8e; }}
  #pill.twitch {{ background: rgba(145,70,255,.28); color: #e2ccff; }}
  #title {{ font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
  #meta, #lat {{ font-size: 11.5px; color: #9a9aa8; flex: none; font-variant-numeric: tabular-nums; }}
  .bar-btn {{ height: 26px; padding: 0 9px; border-radius: 7px; border: 1px solid rgba(255,255,255,.14); background: #1c1c25; color: #f2f2f5; font-size: 11.5px; font-weight: 500; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }}
  .bar-btn:hover {{ background: #262632; }}
  .bar-btn.on {{ background: rgba(145,70,255,.26); border-color: rgba(145,70,255,.65); color: #e4d4ff; }}
  #stage {{ flex: 1; min-height: 200px; display: flex; gap: {stage_gap}; overflow: hidden; }}
  #wrap {{ position: relative; flex: 1; min-width: 300px; min-height: 200px; border-radius: {radius}; overflow: hidden; background: #000; }}
  #wrap.twitch {{ min-width: 400px; min-height: 300px; }}
  #yt, #tw-slot, #tw-slot iframe {{ width: 100%; height: 100%; border: 0; display: block; }}
  #tw-slot {{ display: none; }}
  #chat-pane {{ width: 310px; flex: 0 0 310px; border-radius: {radius}; overflow: hidden; border-left: 1px solid rgba(255,255,255,.08); background: #0e0e10; display: none; }}
  #chat-pane.open {{ display: block; }}
  #chat-pane iframe {{ width: 100%; height: 100%; border: 0; display: block; }}
  #empty {{ position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 6px; color: #9a9aa8; font-size: 13px; background: #060609; }}
  #empty b {{ color: #f2f2f5; font-size: 15px; }}
  #yt-err {{ position: absolute; inset: 0; display: none; align-items: center; justify-content: center; flex-direction: column; gap: 10px; padding: 20px; text-align: center; background: rgba(9,9,13,.94); color: #d8d8e4; z-index: 5; }}
  #yt-err.open {{ display: flex; }}
  #yt-err b {{ color: #f2f2f5; font-size: 14px; }}
  #yt-err p {{ max-width: 420px; font-size: 12.5px; color: #9a9aa8; line-height: 1.45; }}
  #yt-err .err-acts {{ display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 2px; }}
  .err-btn {{ height: 30px; padding: 0 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,.16); background: #1c1c25; color: #f2f2f5; font-size: 12px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }}
  .err-btn:hover {{ background: #262634; }}
  .err-btn.pri {{ background: #6c5bff; border-color: #7d6eff; color: #fff; }}
  .err-btn.pri:hover {{ background: #7b6bff; }}
</style>
</head>
<body>
  <div id="bar">
    <div class="left"><span id="pill">WATCH</span><span id="title">Rooftop Watch Together</span></div>
    <div class="right">
      <span id="lat" hidden></span>
      <span id="meta">Synchronisé</span>
      <button type="button" class="bar-btn" id="resync-btn" hidden>Re-sync</button>
      <button type="button" class="bar-btn" id="chat-btn" hidden>Chat Twitch</button>
      <a class="bar-btn" id="ext-btn" href="#" target="_blank" rel="noopener noreferrer" hidden>Twitch ↗</a>
    </div>
  </div>
  <div id="stage">
    <div id="wrap">
      <div id="tw-slot"></div>
      <div id="empty"><b>Watch Together</b><span>En attente d'une vidéo…</span></div>
      <div id="yt-err" role="alert">
        <b id="yt-err-title"></b>
        <p id="yt-err-msg"></p>
        <div class="err-acts">
          <button type="button" class="err-btn pri" id="yt-err-retry"></button>
          <a class="err-btn" id="yt-err-open" href="#" target="_blank" rel="noopener noreferrer"></a>
        </div>
      </div>
    </div>
    <aside id="chat-pane"></aside>
  </div>
<script>
const EMBEDDED = {embedded_js};
const ORIGIN = 'http://localhost:{port}';
const PARENT = 'localhost';
const WS_URL = 'ws://localhost:{port}/ws?t={token}';
const IS_FR = /^fr/i.test(navigator.language || 'fr');
const wrap = document.getElementById('wrap');
const twSlot = document.getElementById('tw-slot');
const chatPane = document.getElementById('chat-pane');
const empty = document.getElementById('empty');
const ytErr = document.getElementById('yt-err');
const ytErrTitle = document.getElementById('yt-err-title');
const ytErrMsg = document.getElementById('yt-err-msg');
const ytErrRetry = document.getElementById('yt-err-retry');
const ytErrOpen = document.getElementById('yt-err-open');
const pill = document.getElementById('pill');
const titleEl = document.getElementById('title');
const metaEl = document.getElementById('meta');
const latEl = document.getElementById('lat');
const resyncBtn = document.getElementById('resync-btn');
const chatBtn = document.getElementById('chat-btn');
const extBtn = document.getElementById('ext-btn');

let ws = null;
let iframe = null;
let twitchPlayer = null;
let twitchMode = '';
let twitchVodReady = false;
let twitchFallbackPlaying = true;
let twitchFallbackMuted = false;
let twitchSdkRequested = false;
let twitchGen = 0;
let sdkTimer = null;
let chatOpen = false;
let chatChannel = '';
let mountedKey = '';
let mountedProvider = 'youtube';
let state = null;
let localSec = 0;
let lastYtState = -1;
let suppressUntil = 0;
let audioSuppressUntil = 0;
let lastVolPct = 100;
let lastMuted = false;
let lastSnapVolPct = null;
let lastSnapMuted = null;
let lastResyncNonce = 0;
let ytRetryKey = '';
let ytRetryAt = 0;
let ytMainHostKey = '';

function hideYtError() {{
  ytErr.classList.remove('open');
}}

function showYtError(code, detail) {{
  const w = state && state.watch;
  const blocked = code === 101 || code === 150 || code === 100;
  ytErrTitle.textContent = blocked
    ? (IS_FR ? 'Lecture intégrée désactivée sur cette vidéo' : 'Embedded playback disabled for this video')
    : (IS_FR ? 'Lecture YouTube interrompue' : 'YouTube playback interrupted');
  ytErrMsg.textContent = blocked
    ? (IS_FR
        ? "L'auteur de cette vidéo n'autorise pas sa lecture en dehors de YouTube."
        : 'The uploader disabled playback outside YouTube for this video.')
    : (IS_FR
        ? 'YouTube a interrompu le flux (' + (detail || code || 'erreur') + '). Tu peux réessayer ou ouvrir la vidéo sur YouTube.'
        : 'YouTube interrupted the stream (' + (detail || code || 'error') + '). You can retry or open the video on YouTube.');
  ytErrRetry.textContent = IS_FR ? 'Réessayer' : 'Retry';
  ytErrOpen.textContent = IS_FR ? 'Ouvrir sur YouTube ↗' : 'Open on YouTube ↗';
  if (w && w.videoId) {{
    const sec = Math.max(0, Math.floor(expectedSec(w)));
    ytErrOpen.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(w.videoId) + (!w.live && sec > 1 ? '&t=' + sec + 's' : '');
    ytErrOpen.hidden = false;
  }} else {{
    ytErrOpen.hidden = true;
  }}
  ytErr.classList.add('open');
}}

function mountYouTubeIframe(w, snap) {{
  hideYtError();
  if (iframe) {{ ytCmd('pauseVideo'); iframe.remove(); iframe = null; }}
  const exp = expectedSec(w);
  localSec = exp;
  lastYtState = -1;
  suppressUntil = Date.now() + 1400;
  const f = document.createElement('iframe');
  f.id = 'yt';
  const qs = new URLSearchParams({{ enablejsapi: '1', rel: '0', modestbranding: '1', playsinline: '1', origin: ORIGIN }});
  if (w.playing) qs.set('autoplay', '1');
  if (snap && snap.muted) qs.set('mute', '1');
  if (!w.live && exp > 1) qs.set('start', String(Math.floor(exp)));
  const ytHost = ytMainHostKey === mountedKey ? 'www.youtube.com' : 'www.youtube-nocookie.com';
  f.src = 'https://' + ytHost + '/embed/' + encodeURIComponent(w.videoId) + '?' + qs.toString();
  f.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
  f.allowFullscreen = true;
  f.referrerPolicy = 'strict-origin-when-cross-origin';
  f.addEventListener('load', () => {{
    f.contentWindow && f.contentWindow.postMessage(JSON.stringify({{ event: 'listening', id: 1, channel: 'widget' }}), '*');
    setTimeout(() => {{
      if (iframe !== f || !state || !state.watch || !state.visible || state.watch.provider === 'twitch') return;
      suppressUntil = Date.now() + 1200;
      applyAudioToPlayer(state, true);
      ytCmd(state.watch.playing ? 'playVideo' : 'pauseVideo');
    }}, 350);
  }});
  iframe = f;
  wrap.appendChild(f);
}}

function handleYouTubePlaybackError(code, detail) {{
  const w = state && state.watch;
  if (!w || w.provider === 'twitch') return;
  if (ytErr.classList.contains('open')) return;
  if ((detail === 'auth' || code === 153) && ytMainHostKey !== mountedKey) {{
    ytMainHostKey = mountedKey;
    mountYouTubeIframe(w, state);
    return;
  }}
  const recoverable = code === 5 || (typeof detail === 'string' && /^ump\./i.test(detail));
  const now = Date.now();
  if (recoverable && w.playing && (ytRetryKey !== mountedKey || now - ytRetryAt > 30000)) {{
    ytRetryKey = mountedKey;
    ytRetryAt = now;
    mountYouTubeIframe(w, state);
    return;
  }}
  showYtError(code, detail);
}}

ytErrRetry.addEventListener('click', () => {{
  if (state && state.watch && state.watch.provider !== 'twitch') {{
    ytRetryKey = mountedKey;
    ytRetryAt = Date.now();
    mountYouTubeIframe(state.watch, state);
  }}
}});

function ensureTwitchSdk() {{
  if (twitchSdkRequested || (window.Twitch && window.Twitch.Player)) return;
  twitchSdkRequested = true;
  const s = document.createElement('script');
  s.src = 'https://player.twitch.tv/js/embed/v1.js';
  s.async = true;
  document.head.appendChild(s);
}}

function ytCmd(func, args = []) {{
  if (mountedProvider === 'youtube' && iframe && iframe.contentWindow) {{
    iframe.contentWindow.postMessage(JSON.stringify({{ event: 'command', func, args }}), '*');
  }}
}}

function applyAudioToPlayer(snap, force = false) {{
  const snapVol = Math.max(0, Math.min(100, Number(snap && snap.volumePct !== undefined ? snap.volumePct : 100)));
  const snapMuted = !!(snap && snap.muted);
  const snapChanged = lastSnapVolPct === null || snapVol !== lastSnapVolPct || snapMuted !== lastSnapMuted;
  lastSnapVolPct = snapVol;
  lastSnapMuted = snapMuted;
  if (!force && !snapChanged) return;
  if (snapChanged) {{
    lastVolPct = snapVol;
    lastMuted = snapMuted;
  }}
  const vol = Math.max(0, Math.min(100, Math.round(lastVolPct)));
  const muted = !!lastMuted;
  audioSuppressUntil = Date.now() + 900;
  if (mountedProvider === 'twitch' && twitchPlayer) {{
    try {{
      twitchPlayer.setVolume(vol / 100);
      twitchPlayer.setMuted(muted);
    }} catch (_) {{}}
  }} else if (mountedProvider === 'youtube' && iframe) {{
    ytCmd('setVolume', [vol]);
    ytCmd(muted ? 'mute' : 'unMute');
  }}
}}

function fmtTwitchTime(sec) {{
  const s = Math.max(0, Math.floor(sec || 0));
  return Math.floor(s / 3600) + 'h' + Math.floor((s % 3600) / 60) + 'm' + (s % 60) + 's';
}}

function expectedSec(w) {{
  if (!w || w.live) return 0;
  const base = Math.max(0, Number(w.atMs || 0));
  if (!w.playing) return base / 1000;
  return (base + Math.max(0, Date.now() - Number(w.updatedAt || Date.now()))) / 1000;
}}

function updateChat(w) {{
  const canChat = !!(w && w.provider === 'twitch' && (w.kind || 'live') === 'live');
  chatBtn.hidden = !canChat;
  if (!canChat) {{
    chatOpen = false;
    chatChannel = '';
    chatBtn.classList.remove('on');
    chatPane.classList.remove('open');
    chatPane.replaceChildren();
    return;
  }}
  chatBtn.classList.toggle('on', chatOpen);
  chatPane.classList.toggle('open', chatOpen);
  if (chatOpen && chatChannel !== w.videoId) {{
    chatChannel = w.videoId;
    const f = document.createElement('iframe');
    f.src = 'https://www.twitch.tv/embed/' + encodeURIComponent(w.videoId) + '/chat?parent=' + PARENT + '&darkpopout';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    chatPane.replaceChildren(f);
  }} else if (!chatOpen) {{
    chatChannel = '';
    chatPane.replaceChildren();
  }}
}}

function tearDown(msg) {{
  twitchGen += 1;
  if (sdkTimer) {{ clearTimeout(sdkTimer); sdkTimer = null; }}
  if (iframe) {{ ytCmd('pauseVideo'); iframe.remove(); iframe = null; }}
  if (twitchPlayer) {{ try {{ twitchPlayer.pause(); }} catch (_) {{}} }}
  twitchPlayer = null;
  twitchMode = '';
  twitchVodReady = false;
  twSlot.replaceChildren();
  twSlot.style.display = 'none';
  wrap.classList.remove('twitch');
  mountedKey = '';
  mountedProvider = 'youtube';
  localSec = 0;
  lastYtState = -1;
  latEl.hidden = true;
  resyncBtn.hidden = true;
  extBtn.hidden = true;
  updateChat(null);
  hideYtError();
  empty.style.display = 'flex';
  empty.querySelector('span').textContent = msg;
}}

function applyTwitchVodSync(w, p) {{
  const exp = expectedSec(w);
  suppressUntil = Date.now() + 1400;
  try {{
    const nowP = Number(p.getCurrentTime && p.getCurrentTime());
    if (Number.isFinite(nowP) && Math.abs(nowP - exp) > 2.5) {{
      localSec = exp;
      p.seek(exp);
    }}
    if (w.playing) p.play(); else p.pause();
  }} catch (_) {{}}
}}

function mountTwitchIframeFallback(w) {{
  twSlot.style.display = 'block';
  const kind = w.kind || 'live';
  const mutedNow = !!(state && state.muted);
  twitchFallbackMuted = mutedNow;
  if (kind === 'clip' && mutedNow) {{
    twSlot.replaceChildren();
    return;
  }}
  const f = document.createElement('iframe');
  if (kind === 'clip') {{
    f.src = 'https://clips.twitch.tv/embed?clip=' + encodeURIComponent(w.videoId) + '&parent=' + PARENT + '&autoplay=true';
  }} else if (kind === 'vod') {{
    const exp = expectedSec(w);
    const ap = w.playing ? 'true' : 'false';
    f.src = 'https://player.twitch.tv/?video=' + encodeURIComponent(w.videoId) + '&parent=' + PARENT + '&autoplay=' + ap + '&muted=' + (mutedNow ? 'true' : 'false') + (exp > 1 ? '&time=' + fmtTwitchTime(exp) : '');
    twitchFallbackPlaying = !!w.playing;
  }} else {{
    f.src = 'https://player.twitch.tv/?channel=' + encodeURIComponent(w.videoId) + '&parent=' + PARENT + '&autoplay=true&muted=' + (mutedNow ? 'true' : 'false');
  }}
  f.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
  f.allowFullscreen = true;
  f.referrerPolicy = 'strict-origin-when-cross-origin';
  twSlot.replaceChildren(f);
}}

function mountTwitchSdk(w, attempt) {{
  twSlot.style.display = 'block';
  const kind = w.kind || 'live';
  twitchVodReady = false;
  if (kind === 'clip') {{ mountTwitchIframeFallback(w); return; }}
  ensureTwitchSdk();
  if (window.Twitch && window.Twitch.Player) {{
    twSlot.replaceChildren();
    const gen = ++twitchGen;
    suppressUntil = Date.now() + 2500;
    const initMuted = !!(state && state.muted);
    const opts = {{ width: '100%', height: '100%', parent: [PARENT], autoplay: kind === 'vod' ? !!w.playing : true, muted: initMuted }};
    if (kind === 'vod') {{
      opts.video = w.videoId;
      const exp = expectedSec(w);
      localSec = exp;
      if (exp > 1) opts.time = fmtTwitchTime(exp);
    }} else {{
      opts.channel = w.videoId;
    }}
    const p = new window.Twitch.Player('tw-slot', opts);
    twitchPlayer = p;
    twitchMode = kind;
    const P = window.Twitch.Player;
    p.addEventListener(P.READY, () => {{
      if (gen !== twitchGen || !state || !state.watch || state.watch.videoId !== w.videoId) return;
      applyAudioToPlayer(state, true);
      if (kind === 'vod') {{
        applyTwitchVodSync(state.watch, p);
        localSec = expectedSec(state.watch);
        twitchVodReady = true;
      }}
    }});
    if (kind === 'vod') {{
      p.addEventListener(P.PLAY, () => {{
        if (gen !== twitchGen || Date.now() <= suppressUntil) return;
        const curW = state && state.watch;
        if (!curW || curW.provider !== 'twitch' || curW.kind !== 'vod' || curW.playing) return;
        if (state.canControl) {{
          suppressUntil = Date.now() + 900;
          const nowP = Number(p.getCurrentTime && p.getCurrentTime());
          if (Number.isFinite(nowP) && nowP >= 0) localSec = nowP;
          ws && ws.readyState === 1 && ws.send(JSON.stringify({{ op: 'play', atMs: Math.max(0, Math.floor(localSec * 1000)) }}));
        }} else {{
          suppressUntil = Date.now() + 900;
          try {{ p.pause(); }} catch (_) {{}}
        }}
      }});
      p.addEventListener(P.PAUSE, () => {{
        if (gen !== twitchGen || Date.now() <= suppressUntil) return;
        const curW = state && state.watch;
        if (!curW || curW.provider !== 'twitch' || curW.kind !== 'vod' || !curW.playing) return;
        if (state.canControl) {{
          suppressUntil = Date.now() + 900;
          const nowP = Number(p.getCurrentTime && p.getCurrentTime());
          if (Number.isFinite(nowP) && nowP >= 0) localSec = nowP;
          ws && ws.readyState === 1 && ws.send(JSON.stringify({{ op: 'pause', atMs: Math.max(0, Math.floor(localSec * 1000)) }}));
        }} else {{
          suppressUntil = Date.now() + 900;
          try {{ p.play(); }} catch (_) {{}}
        }}
      }});
      p.addEventListener(P.ENDED, () => {{
        if (gen !== twitchGen || Date.now() <= suppressUntil) return;
        const curW = state && state.watch;
        if (!curW || !state.canControl) return;
        suppressUntil = Date.now() + 1500;
        ws && ws.readyState === 1 && ws.send(JSON.stringify({{ op: 'next', videoId: curW.videoId }}));
      }});
    }}
    return;
  }}
  if (attempt < 24) {{
    sdkTimer = setTimeout(() => {{
      sdkTimer = null;
      mountTwitchSdk(w, attempt + 1);
    }}, 150);
  }} else {{
    sdkTimer = null;
    mountTwitchIframeFallback(w);
  }}
}}

function doTwitchResync(w) {{
  if (!w || w.provider !== 'twitch') return;
  const kind = w.kind || 'live';
  if (kind === 'live' && twitchPlayer) {{
    try {{ twitchPlayer.setChannel(w.videoId); return; }} catch (_) {{}}
  }}
  if (kind === 'vod' && twitchPlayer) {{
    applyTwitchVodSync(w, twitchPlayer);
    return;
  }}
  if (sdkTimer) {{ clearTimeout(sdkTimer); sdkTimer = null; }}
  twitchGen += 1;
  twitchVodReady = false;
  twitchPlayer = null;
  twitchMode = '';
  mountTwitchSdk(w, 0);
}}

function applyState(snap) {{
  state = snap;
  const w = snap && snap.watch;
  if (!w || !snap.visible) {{
    tearDown(w ? 'En pause (hors du salon)' : 'Watch Together arrêté');
    return;
  }}
  const prov = w.provider === 'twitch' ? 'twitch' : 'youtube';
  const kind = w.kind || (prov === 'twitch' ? 'live' : '');
  const key = prov + ':' + kind + ':' + w.videoId;
  empty.style.display = 'none';
  if (prov === 'twitch') {{
    pill.textContent = kind === 'vod' ? 'TWITCH VOD' : kind === 'clip' ? 'TWITCH CLIP' : 'TWITCH LIVE';
    pill.className = 'twitch';
  }} else {{
    pill.textContent = w.live ? 'LIVE' : 'WATCH';
    pill.className = w.live ? 'live' : '';
  }}
  titleEl.textContent = w.title || (prov === 'twitch' ? w.videoId : 'YouTube');
  document.title = (w.title ? w.title + ' · ' : '') + 'Rooftop Watch Together';
  metaEl.textContent = (snap.roomName ? snap.roomName + ' · ' : '') + 'par ' + (w.by || '');

  if (prov === 'twitch') {{
    hideYtError();
    wrap.classList.add('twitch');
    resyncBtn.hidden = kind === 'clip';
    extBtn.hidden = false;
    extBtn.href = kind === 'vod'
      ? 'https://www.twitch.tv/videos/' + encodeURIComponent(w.videoId)
      : kind === 'clip'
        ? 'https://clips.twitch.tv/' + encodeURIComponent(w.videoId)
        : 'https://www.twitch.tv/' + encodeURIComponent(w.videoId);
    if (EMBEDDED) chatOpen = !!snap.twitchChatOpen;
    updateChat(w);
    if (iframe) {{ ytCmd('pauseVideo'); iframe.remove(); iframe = null; }}
    const resyncNow = Number(snap.resyncNonce || 0);
    const wantResync = resyncNow > 0 && resyncNow !== lastResyncNonce && mountedKey === key;
    lastResyncNonce = resyncNow;
    if (wantResync) {{
      doTwitchResync(w);
      return;
    }}
    if (mountedKey === key) {{
      applyAudioToPlayer(snap, false);
      if (!twitchPlayer && !sdkTimer && twitchFallbackMuted !== !!(snap && snap.muted)) {{
        mountTwitchIframeFallback(w);
      }} else if (kind === 'vod') {{
        if (twitchPlayer) {{
          applyTwitchVodSync(w, twitchPlayer);
        }} else if (!sdkTimer && (twitchFallbackPlaying !== !!w.playing || Math.abs(localSec - expectedSec(w)) > 2.5)) {{
          localSec = expectedSec(w);
          mountTwitchIframeFallback(w);
        }}
      }}
      return;
    }}
    if (mountedProvider === 'twitch' && twitchPlayer && kind === 'live' && (twitchMode === 'live' || twitchMode === 'vod')) {{
      try {{
        twitchGen += 1;
        twitchVodReady = false;
        twitchPlayer.setChannel(w.videoId);
        mountedKey = key;
        twitchMode = 'live';
        applyAudioToPlayer(snap, true);
        return;
      }} catch (_) {{}}
    }}
    if (sdkTimer) {{ clearTimeout(sdkTimer); sdkTimer = null; }}
    twitchGen += 1;
    twitchVodReady = false;
    if (twitchPlayer) {{ try {{ twitchPlayer.pause(); }} catch (_) {{}} }}
    twitchPlayer = null;
    twitchMode = '';
    mountedKey = key;
    mountedProvider = 'twitch';
    mountTwitchSdk(w, 0);
    return;
  }}

  // YouTube
  wrap.classList.remove('twitch');
  latEl.hidden = true;
  resyncBtn.hidden = true;
  extBtn.hidden = true;
  updateChat(null);
  if (mountedProvider === 'twitch') {{
    if (sdkTimer) {{ clearTimeout(sdkTimer); sdkTimer = null; }}
    twitchGen += 1;
    twitchVodReady = false;
    if (twitchPlayer) {{ try {{ twitchPlayer.pause(); }} catch (_) {{}} }}
    twitchPlayer = null;
    twitchMode = '';
    twSlot.replaceChildren();
    twSlot.style.display = 'none';
  }}

  const exp = expectedSec(w);
  suppressUntil = Date.now() + 1400;
  if (!iframe || mountedKey !== key) {{
    mountedKey = key;
    mountedProvider = 'youtube';
    ytRetryKey = '';
    mountYouTubeIframe(w, snap);
    return;
  }}
  applyAudioToPlayer(snap, false);
  if (!w.live && Math.abs(localSec - exp) > 1.5) {{
    localSec = exp;
    ytCmd('seekTo', [exp, true]);
  }}
  ytCmd(w.playing ? 'playVideo' : 'pauseVideo');
}}

chatBtn.addEventListener('click', () => {{
  chatOpen = !chatOpen;
  updateChat(state && state.watch);
}});

resyncBtn.addEventListener('click', () => {{
  doTwitchResync(state && state.watch);
}});

setInterval(() => {{
  const w = state && state.watch;
  if (!w || w.provider !== 'twitch' || !twitchPlayer) {{
    latEl.hidden = true;
    return;
  }}
  const kind = w.kind || 'live';
  if (kind === 'vod') {{
    latEl.hidden = true;
    if (!twitchVodReady) return;
    try {{
      const cur = Number(twitchPlayer.getCurrentTime && twitchPlayer.getCurrentTime());
      if (Number.isFinite(cur) && cur >= 0) {{
        const prev = localSec;
        localSec = cur;
        if (Date.now() > suppressUntil && state.canControl && Math.abs(cur - prev) > 2.5) {{
          suppressUntil = Date.now() + 1000;
          ws && ws.readyState === 1 && ws.send(JSON.stringify({{ op: 'seek', atMs: Math.floor(cur * 1000) }}));
        }}
      }}
    }} catch (_) {{}}
    return;
  }}
  if (kind !== 'live') {{
    latEl.hidden = true;
    return;
  }}
  try {{
    const st = twitchPlayer.getPlaybackStats && twitchPlayer.getPlaybackStats();
    const lat = st && typeof st.hlsLatencyBroadcaster === 'number' ? st.hlsLatencyBroadcaster : null;
    if (lat !== null && Number.isFinite(lat) && lat > 0) {{
      latEl.hidden = false;
      latEl.textContent = 'Latence ' + lat.toFixed(1) + 's';
    }} else {{
      latEl.hidden = true;
    }}
  }} catch (_) {{
    latEl.hidden = true;
  }}
}}, 1000);

window.addEventListener('message', (ev) => {{
  if (!iframe || ev.source !== iframe.contentWindow) return;
  if (typeof ev.origin === 'string' && !/^https:\/\/www\.youtube(?:-nocookie)?\.com$/i.test(ev.origin)) return;
  let data = null;
  try {{ data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data; }} catch {{ return; }}
  if (!data || !state || !state.watch) return;
  if (data.event === 'onError') {{
    handleYouTubePlaybackError(Number(data.info), '');
    return;
  }}
  if (!data.info) return;
  const info = data.info;
  const w = state.watch;
  const errCode = info.videoData && typeof info.videoData.errorCode === 'string' && info.videoData.errorCode ? info.videoData.errorCode : '';
  if (errCode) {{
    handleYouTubePlaybackError(0, errCode);
    return;
  }}
  const hasVol = typeof info.volume === 'number' && Number.isFinite(info.volume);
  const hasMuted = typeof info.muted === 'boolean';
  if ((hasVol || hasMuted) && Date.now() > audioSuppressUntil) {{
    const nextVol = hasVol ? Math.max(0, Math.min(100, Math.round(info.volume))) : lastVolPct;
    const nextMuted = hasMuted ? !!info.muted : lastMuted;
    if (nextVol !== lastVolPct || nextMuted !== lastMuted) {{
      lastVolPct = nextVol;
      lastMuted = nextMuted;
      ws && ws.readyState === 1 && ws.send(JSON.stringify({{ op: 'volume', volumePct: nextVol, muted: nextMuted }}));
    }}
  }}
  if (typeof info.currentTime === 'number' && Number.isFinite(info.currentTime)) {{
    const prev = localSec;
    localSec = info.currentTime;
    if (!w.live && Date.now() > suppressUntil && state.canControl && Math.abs(info.currentTime - prev) > 2.5 && lastYtState !== -1) {{
      suppressUntil = Date.now() + 1000;
      ws && ws.readyState === 1 && ws.send(JSON.stringify({{ op: 'seek', atMs: Math.max(0, Math.floor(info.currentTime * 1000)) }}));
    }}
  }}
  if (typeof info.playerState === 'number' && info.playerState !== lastYtState) {{
    const st = info.playerState;
    lastYtState = st;
    if (st === 1) hideYtError();
    if (Date.now() <= suppressUntil) return;
    if (st === 0 && state.canControl && !w.live) {{
      suppressUntil = Date.now() + 1500;
      ws && ws.readyState === 1 && ws.send(JSON.stringify({{ op: 'next', videoId: w.videoId }}));
    }} else if (st === 1 && !w.playing) {{
      if (state.canControl) {{
        suppressUntil = Date.now() + 900;
        ws && ws.readyState === 1 && ws.send(JSON.stringify({{ op: 'play', atMs: Math.max(0, Math.floor(localSec * 1000)) }}));
      }} else {{
        suppressUntil = Date.now() + 900;
        ytCmd('pauseVideo');
      }}
    }} else if (st === 2 && w.playing) {{
      if (state.canControl) {{
        suppressUntil = Date.now() + 900;
        ws && ws.readyState === 1 && ws.send(JSON.stringify({{ op: 'pause', atMs: Math.max(0, Math.floor(localSec * 1000)) }}));
      }} else {{
        suppressUntil = Date.now() + 900;
        ytCmd('playVideo');
      }}
    }}
  }}
}});

document.addEventListener('visibilitychange', () => {{
  if (!EMBEDDED && document.hidden && iframe) {{
    suppressUntil = Date.now() + 1200;
    ytCmd('pauseVideo');
  }} else if (!document.hidden && state && state.watch && state.visible && state.watch.playing) {{
    applyState(state);
  }}
}});

let wsEverConnected = false;
let wsClosedCount = 0;
function connect() {{
  ws = new WebSocket(WS_URL);
  ws.onopen = () => {{
    wsEverConnected = true;
    wsClosedCount = 0;
  }};
  ws.onmessage = (e) => {{
    try {{ applyState(JSON.parse(e.data)); }} catch {{}}
  }};
  ws.onclose = () => {{
    wsClosedCount += 1;
    if (wsEverConnected || wsClosedCount >= 2) {{
      tearDown('Connexion à Rooftop interrompue');
    }}
    if (EMBEDDED && wsClosedCount >= 4) {{
      try {{ window.close(); }} catch (_) {{}}
      return;
    }}
    if (!EMBEDDED && wsEverConnected && wsClosedCount >= 4) {{
      try {{ window.close(); }} catch (_) {{}}
      return;
    }}
    setTimeout(connect, 1000);
  }};
}}
connect();
</script>
</body>
</html>"##,
        pad_css = pad_css,
        head_display = head_display,
        stage_gap = if embedded { "0" } else { "8px" },
        radius = if embedded { "0" } else { "12px" },
        embedded_js = if embedded { "true" } else { "false" },
        port = port,
        token = token,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watch_html_tears_down_player_when_bridge_disconnects() {
        let html = render_watch_html(42707, "tok123", true);
        assert!(html.contains("ws.onclose"), "must handle bridge disconnect");
        assert!(
            html.contains("tearDown('Connexion à Rooftop interrompue')"),
            "must silence/remove iframes on bridge disconnect"
        );
        assert!(
            html.contains("if (EMBEDDED && wsClosedCount >= 4)"),
            "embedded page must stop retrying and close when orphaned"
        );
    }

    #[test]
    fn watch_html_embedded_does_not_pause_on_visibilitychange() {
        let html = render_watch_html(42707, "tok123", true);
        assert!(
            html.contains("if (!EMBEDDED && document.hidden && iframe)"),
            "embedded bridge must not pause YouTube playback on visibilitychange"
        );
    }

    #[test]
    fn watch_html_handles_youtube_errors_with_recovery_and_fallback_ui() {
        let html = render_watch_html(42707, "tok123", true);
        assert!(
            html.contains("data.event === 'onError'"),
            "must catch YouTube onError events"
        );
        assert!(
            html.contains("info.videoData.errorCode"),
            "must catch SABR/UMP videoData.errorCode"
        );
        assert!(
            html.contains("handleYouTubePlaybackError"),
            "must attempt clean recovery and show error card"
        );
        assert!(
            html.contains("yt-err-retry"),
            "must expose retry button on playback failure"
        );
        assert!(
            html.contains("yt-err-open"),
            "must expose YouTube fallback link on playback failure"
        );
    }

    #[test]
    fn watch_html_preserves_youtube_player_volume_across_seeks() {
        let html = render_watch_html(42707, "tok123", true);
        assert!(
            html.contains("applyAudioToPlayer(snap, false)"),
            "routine seek/play/pause state pushes must not force-reset YouTube volume"
        );
        assert!(
            html.contains("typeof info.volume === 'number'"),
            "must listen to YouTube infoDelivery volume updates"
        );
        assert!(
            html.contains("op: 'volume'"),
            "must report player-side YouTube volume changes back to Rooftop bridge"
        );
        assert!(
            html.contains("audioSuppressUntil"),
            "must suppress immediate echo after programmatic setVolume"
        );
    }
}
