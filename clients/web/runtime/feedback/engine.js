/* The engine of Zenhook Feedback on the web: the picture of this page and the dictation, without a window.
 * zf.js is its first window. An app with its own takes a copy of this file, as it is. */
export function rand(n) { return Array.from(crypto.getRandomValues(new Uint8Array(n)), function (b) { return ("0" + b.toString(16)).slice(-2); }).join(""); }

// ------------------------------------------------------------------ pictures
// Six of these fit in one send, whatever is on them.
export var MOST = 6;
var WIDE = 1600, TALL = 2400, HEAVY = 1400000;
function draw(source, w, h) {
  var k = Math.min(1, WIDE / w, TALL / h), q = 0.85, url, c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
  do { url = c.toDataURL("image/jpeg", q); q -= 0.2; } while (url.length > HEAVY && q > 0);
  return url;
}
export function fromUrl(url) {
  return new Promise(function (ok, no) { var i = new Image(); i.onload = function () { ok(draw(i, i.naturalWidth, i.naturalHeight)); }; i.onerror = no; i.src = url; });
}
export function fromFile(file) { var u = URL.createObjectURL(file); return fromUrl(u).finally(function () { URL.revokeObjectURL(u); }); }
// Only this page, and proven: the page signs itself, and the tab that was
// shared must carry that signature. A screen, another window, another tab, or
// a browser that cannot say which: the picture is thrown away unseen.
var md = navigator.mediaDevices;
export var canShoot = !!(md && md.getDisplayMedia && md.setCaptureHandleConfig);
// hide(true) takes the feedback window off the page for the picture, hide(false) puts it back.
export function shootTab(hide) {
  var mark = rand(12), stream;
  md.setCaptureHandleConfig({ handle: mark, exposeOrigin: false, permittedOrigins: [location.origin] });
  return md.getDisplayMedia({ video: { displaySurface: "browser" }, audio: false, preferCurrentTab: true, selfBrowserSurface: "include", surfaceSwitching: "exclude", monitorTypeSurfaces: "exclude" }).then(function (st) {
    stream = st;
    var track = st.getVideoTracks()[0], h = track.getCaptureHandle && track.getCaptureHandle();
    if (!h || h.handle !== mark) throw new Error("notus");
    hide(true);
    var v = document.createElement("video"); v.muted = true; v.srcObject = st;
    return v.play().then(function () { return new Promise(function (r) { setTimeout(r, 250); }); }).then(function () { return draw(v, v.videoWidth, v.videoHeight); });
  }).finally(function () { hide(false); if (stream) stream.getTracks().forEach(function (x) { x.stop(); }); });
}

// ----------------------------------------------------------------- dictation
// What has been said so far is sent over and over while the person speaks,
// each time as soon as the last answer is back, and shown at once.
// What our speech server knows. In another language the microphone is not offered.
var HEARS = "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro ru sk sl es sv uk";
export function hears(lang) { return HEARS.split(" ").includes(String(lang).slice(0, 2).toLowerCase()); }
var RATE = 16000, QUIET = 700, LONGEST = 15, GAP = 300;
function wav(chunks, rate) {
  var n = 0, i; for (i = 0; i < chunks.length; i++) n += chunks[i].length;
  var all = new Float32Array(n), at = 0; chunks.forEach(function (c) { all.set(c, at); at += c.length; });
  var k = rate / RATE, len = Math.floor(n / k), v = new DataView(new ArrayBuffer(44 + len * 2));
  var str = function (o, x) { for (var j = 0; j < x.length; j++) v.setUint8(o + j, x.charCodeAt(j)); };
  str(0, "RIFF"); v.setUint32(4, 36 + len * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, len * 2, true);
  for (i = 0; i < len; i++) {
    // The mean of the samples one of ours stands for: picking one of three folds hiss into the voice.
    var a = Math.floor(i * k), b = Math.max(a + 1, Math.floor((i + 1) * k)), sum = 0;
    for (var j = a; j < b; j++) sum += all[j];
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sum / (b - a))) * 32767, true);
  }
  return v.buffer;
}
// speech(wav, live) asks the server and gives its Response; device is the microphone the person chose, if any.
// on: on(), level(0 to 1), partial(words, sentence), final(words or null, sentence), off("denied" or "nostt"), mic(open or not).
// stop() resolves once the last sentence is written.
export function listen(speech, on, device) {
  var stopped = false, stream, ctx, talk = [], before = [], size = 0, talking = false, heardAt = 0, noise = 0.004, busy = false, took = 0, askedAt = 0, turn = 0, chain = Promise.resolve();
  // A finished sentence is the feedback itself: a busy server is asked again.
  function ask(chunks, live, tries) {
    return Promise.resolve(speech(wav(chunks, ctx.sampleRate), live))
      .then(function (r) { if (r.status === 503) { stop(); on.off("nostt"); } if (r.status === 429 && !live && tries < 4) return new Promise(function (ok) { setTimeout(ok, 600); }).then(function () { return ask(chunks, false, tries + 1); }).then(function (text) { return { text: text }; }); return r.ok ? r.json() : {}; }).then(function (j) { return typeof j.text === "string" ? j.text : null; }).catch(function () { return null; });
  }
  function end() {
    var said = talk, mine = turn; turn += 1; talk = []; size = 0; talking = false;
    // Sentences are written in the order they were said, whichever answer comes first.
    var words = ask(said, false, 0); chain = chain.then(function () { return words; }).then(function (w) { on.final(w, mine); });
  }
  function hear(e) {
    if (stopped) return;
    var data = new Float32Array(e.inputBuffer.getChannelData(0)), sum = 0, now = performance.now();
    for (var i = 0; i < data.length; i++) sum += data[i] * data[i];
    var level = Math.sqrt(sum / data.length);
    on.level(Math.min(1, level * 9));
    if (!talking) {
      before.push(data); if (before.length > Math.ceil(0.35 * ctx.sampleRate / 2048)) before.shift();
      if (level > Math.max(0.012, noise * 2.6)) { talking = true; heardAt = askedAt = now; talk = before; before = []; size = talk.length * 2048; }
      else noise = noise * 0.96 + level * 0.04;
      return;
    }
    talk.push(data); size += data.length;
    if (level > Math.max(0.008, noise * 1.8)) heardAt = now;
    if (now - heardAt > QUIET || size / ctx.sampleRate > LONGEST) { end(); return; }
    if (!busy && now - askedAt > Math.max(GAP, 1.5 * took) && size / ctx.sampleRate > 0.5) {
      busy = true; askedAt = now; var mine = turn;
      ask(talk.slice(), true, 0).then(function (w) { busy = false; took = performance.now() - now; if (!stopped && mine === turn && w) on.partial(w, mine); });
    }
  }
  function stop() {
    if (stopped) return chain;
    if (talking && ctx) end();
    stopped = true;
    if (stream) stream.getTracks().forEach(function (x) { x.stop(); });
    if (ctx) ctx.close();
    on.mic(false);
    return chain;
  }
  md.getUserMedia({ audio: { deviceId: device ? { ideal: device } : undefined, channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (st) {
    stream = st;
    if (stopped) { st.getTracks().forEach(function (x) { x.stop(); }); return; }
    ctx = new AudioContext(); var src = ctx.createMediaStreamSource(st), p = ctx.createScriptProcessor(2048, 1, 1), mute = ctx.createGain();
    mute.gain.value = 0; src.connect(p); p.connect(mute); mute.connect(ctx.destination); p.onaudioprocess = hear;
    on.mic(true);
    // Half a second of silence wakes a speech server that went to sleep, before the first words.
    ask([new Float32Array(Math.round(ctx.sampleRate / 2))], true, 0);
    on.on();
  }).catch(function () {
    if (stopped) return;
    stopped = true;
    if (stream) stream.getTracks().forEach(function (x) { x.stop(); });
    if (ctx) ctx.close();
    on.mic(false); on.off("denied");
  });
  return { stop: stop };
}
