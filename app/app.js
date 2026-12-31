const $ = id => document.getElementById(id);
const LANGS = window.DIKTAT_LANGS;
const MODEL_BASES = ["models/", "__cursor/assets/models/", "../models/"];
const status = t => { $("status").textContent = t; };
function userFacing(err) {
  const m = String(err && err.message || err || "");
  if (/Failed to fetch|NetworkError|nicht gefunden|Load failed/i.test(m)) {
    return "Die benötigten Dateien sind gerade nicht erreichbar. Bitte die Seite einmal mit Netz laden.";
  }
  if (/decode audio|Unable to decode|Decoding failed|EncodingError|NotSupportedError/i.test(m)) {
    return "Die Datei enthält keinen lesbaren Ton.";
  }
  return m.replace(/\.\.\/models\/\S+/g, "Modell").replace(/models\/\S+/g, "Modell");
}
const emptyHint = "Kein Text erkannt. Prüfe die Sprache oder wähle „Automatisch erkennen“.";
const isAuto = () => $("lang").value === "auto";
const langInfo = code => LANGS.find(l => l[0] === (code || $("lang").value)) || LANGS[0];
const beam = () => +$("beam").value || 4;
const hotwords = () => $("words").value.trim();
const lowCpu = () => $("lowcpu").checked;
const useEnFa = () => $("enfa").checked;
function threadCount() {
  const auto = self.crossOriginIsolated && typeof SharedArrayBuffer === "function"
    ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  const v = $("threads").value;
  if (v === "auto") return auto;
  const n = +v || 1;
  return self.crossOriginIsolated && typeof SharedArrayBuffer === "function" ? n : 1;
}

let worker, ready = false, lidReady = false, recording = null, recChunks = [], recStarted = 0, timerId = 0;
let words = [], liveOpen = [], liveTail = [], busy = false, live = false, starting = false;
let audioUrl = null, bootPack = null, autoRec = null, settling = false;
const mediaEl = () => $("videoPlayer").hidden ? $("player") : $("videoPlayer");
function hidePlayers() {
  for (const id of ["player", "videoPlayer"]) {
    $(id).pause();
    $(id).removeAttribute("src");
    $(id).hidden = true;
  }
}
function showMedia(url, video) {
  hidePlayers();
  const el = video ? $("videoPlayer") : $("player");
  el.src = url;
  el.hidden = false;
}
function isVideoFile(file) {
  return (file.type || "").startsWith("video/") || /\.(mp4|mov|webm|mkv)$/i.test(file.name || "");
}
const loaded = {}, loading = {};

function fillLangs() {
  $("lang").innerHTML = `<option value="auto">Automatisch erkennen</option>` +
    LANGS.map(([code, name]) => `<option value="${code}">${name}</option>`).join("");
  $("lang").value = "de";
}

function setBusy(b) {
  busy = b;
  $("mic").disabled = !ready || (b && !recording);
  $("lang").disabled = b || !!recording;
  $("file").disabled = b || !!recording;
  $("filebtn").classList.toggle("disabled", b || !!recording);
  $("beam").disabled = b || !!recording;
  $("words").disabled = b || !!recording;
  $("threads").disabled = b || !!recording;
  $("lowcpu").disabled = b || !!recording;
  $("enfa").disabled = b || !!recording;
}

function showProgress(on, value, label) {
  $("progressWrap").hidden = !on;
  if (on) {
    $("progress").value = value;
    $("progressLabel").textContent = label || "";
  }
}

function joinWords(ws) {
  let s = "";
  for (const w of ws) {
    if (w.text === "\n" || w.text === "\n\n") { s += w.text; continue; }
    if (s && !w.join && !s.endsWith("\n")) s += " ";
    s += w.text;
  }
  return s;
}

function currentText() {
  const extra = joinWords([...liveOpen, ...liveTail]);
  const base = joinWords(words);
  if (!extra) return base;
  if (!base) return extra;
  return base + (extra.startsWith("\n") ? extra : " " + extra);
}

function esc(s) {
  return String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}

function renderWords(ws) {
  return ws.map((w, i) => {
    if (w.text === "\n" || w.text === "\n\n") return w.text;
    const gap = i && !w.join ? " " : "";
    if (audioUrl && Number.isFinite(w.start)) {
      return `${gap}<span class="w" data-t="${w.start}">${esc(w.text)}</span>`;
    }
    return gap + esc(w.text);
  }).join("");
}

function render() {
  const liveWs = [...liveOpen, ...liveTail];
  const text = currentText();
  if (!text) $("out").innerHTML = '<span class="empty">Hier erscheint der erkannte Text.</span>';
  else if (words.length || liveWs.length) $("out").innerHTML = renderWords(words) + (liveWs.length ? ((words.length && !liveWs[0].join ? " " : "") + renderWords(liveWs)) : "");
  else $("out").textContent = text;
  const has = !!text.trim();
  $("copy").disabled = $("txt").disabled = $("srt").disabled = $("clear").disabled = !has;
}

function srtTime(t) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
  const m = String(Math.floor(ms / 60000) % 60).padStart(2, "0");
  const s = String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  const milli = String(ms % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${milli}`;
}

function toSrt(ws) {
  const cues = [];
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    const text = joinWords(cur).trim();
    if (text) cues.push({ start: cur[0].start, end: Math.max(cur[cur.length - 1].end, cur[0].start + 0.4), text });
    cur = [];
  };
  for (const w of ws) {
    if (w.text === "\n" || w.text === "\n\n") { flush(); continue; }
    cur.push(w);
    const dur = w.end - cur[0].start;
    if (/[.!?。]$/.test(w.text) || dur >= 8) flush();
  }
  flush();
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n");
}

function download(name, data, type) {
  const a = document.createElement("a");
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function fetchFirst(paths) {
  let last = "nicht gefunden";
  for (const p of paths) {
    try {
      const r = await fetch(p);
      if (r.ok) return r;
      last = `${p}: ${r.status}`;
    } catch (err) {
      last = `${p}: ${err.message}`;
    }
  }
  throw new Error(last);
}

async function gunzip(buf) {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

async function fetchModelFile(name) {
  const paths = [];
  for (const base of MODEL_BASES) paths.push(base + name + ".gz", base + name);
  return fetchFirst(paths);
}

async function getBytes(name) {
  const r = await fetchModelFile(name);
  return gunzip(await r.arrayBuffer());
}

async function pickWasm(name) {
  try {
    const b = await fetchFirst([name + "-relaxed.wasm"]);
    const buf = await b.arrayBuffer();
    if (WebAssembly.validate(buf)) return buf;
  } catch {}
  return (await fetchFirst([name + ".wasm"])).arrayBuffer();
}

function getModel(file, mb, label) {
  if (loaded[file]) return Promise.resolve();
  if (loading[file]) return loading[file];
  loading[file] = (async () => {
    showProgress(true, 0, `Lade ${label} …`);
    status(`Sprachmodell wird geladen (${label}, etwa ${mb} MB) …`);
    const r = await fetchModelFile(file);
    const total = +r.headers.get("content-length") || mb * 1e6;
    const rd = r.body.getReader();
    const parts = [];
    let got = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      showProgress(true, Math.min(1, got / total), `${(got / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB`);
    }
    status("Modell wird vorbereitet …");
    const buf = await gunzip(await new Blob(parts).arrayBuffer());
    await new Promise((resolve, reject) => {
      const on = ev => {
        if (ev.data.type === "loaded" && ev.data.file === file) {
          worker.removeEventListener("message", on);
          resolve();
        } else if (ev.data.type === "error") {
          worker.removeEventListener("message", on);
          reject(new Error(ev.data.text));
        }
      };
      worker.addEventListener("message", on);
      worker.postMessage({ type: "model", file, buf }, [buf]);
    });
    loaded[file] = true;
    showProgress(false);
  })().catch(err => {
    delete loading[file];
    throw err;
  });
  return loading[file];
}

async function decodeTo16k(buf) {
  const tmp = new AudioContext();
  const dec = await tmp.decodeAudioData(buf.slice(0));
  await tmp.close();
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(dec.duration * 16000)), 16000);
  const src = off.createBufferSource();
  src.buffer = dec;
  src.connect(off.destination);
  src.start();
  return (await off.startRendering()).getChannelData(0).slice();
}

function wavBlob(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0), b = new DataView(new ArrayBuffer(44 + 2 * n));
  const str = (o, t) => [...t].forEach((ch, i) => b.setUint8(o + i, ch.charCodeAt(0)));
  str(0, "RIFF"); b.setUint32(4, 36 + 2 * n, true); str(8, "WAVEfmt "); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 16000, true); b.setUint32(28, 32000, true);
  b.setUint16(32, 2, true); b.setUint16(34, 16, true); str(36, "data"); b.setUint32(40, 2 * n, true);
  let o = 44;
  for (const c of chunks) for (const v of c) { b.setInt16(o, Math.max(-1, Math.min(1, v)) * 32767, true); o += 2; }
  return new Blob([b], { type: "audio/wav" });
}

function concatPcm(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const x = new Float32Array(n);
  let o = 0;
  for (const c of chunks) { x.set(c, o); o += c.length; }
  return x;
}

function applyEvents(evs, reset) {
  if (settling || (autoRec && !autoRec.locked)) return;
  if (reset) { words = []; liveOpen = []; liveTail = []; }
  for (const e of evs || []) {
    if (e.type === "commit") {
      words.push(...e.words);
      liveOpen = [];
      liveTail = [];
    } else if (e.type === "replace") {
      words = e.words.slice();
      liveOpen = [];
      liveTail = [];
    } else if (e.type === "partial") {
      liveOpen = e.open || [];
      liveTail = e.tail || [];
    }
  }
  render();
}

function detect(pcm) {
  const candidates = [...new Set(LANGS.map(l => l[0].split("-")[0].split("_")[0]))].join(",");
  return new Promise((resolve, reject) => {
    const on = ev => {
      if (ev.data.type === "detected") {
        worker.removeEventListener("message", on);
        resolve(ev.data);
      } else if (ev.data.type === "error") {
        worker.removeEventListener("message", on);
        reject(new Error(ev.data.text));
      }
    };
    worker.addEventListener("message", on);
    const copy = pcm.slice();
    worker.postMessage({ type: "detect", x: copy, candidates }, [copy.buffer]);
  });
}

function mapDetected(code) {
  if (!code) return null;
  const exact = LANGS.find(l => l[0] === code);
  if (exact) return withPack(exact);
  const base = code.split("-")[0];
  const hit = LANGS.find(l => l[0] === base || l[0].split("-")[0] === base) || null;
  return hit ? withPack(hit) : null;
}

function heardLang(r) {
  const top = (r.top || []).find(t => t.lang && t.lang !== "other");
  const detected = mapDetected(r.lang);
  const shown = top ? mapDetected(top.lang) : null;
  if (shown && (!detected || (top.p || 0) >= (r.p || 0))) return { hit: shown, p: top.p || 0 };
  if (detected) return { hit: detected, p: r.p || 0 };
  return { hit: null, p: 0 };
}

function withPack(info) {
  const [code, name, file, mb] = info;
  if (useEnFa() && (code === "en" || code === "fa")) return [code, name, "en-fa.tzf", 30.1];
  return [code, name, file, mb];
}

function showLid(top) {
  const el = $("lidprobs");
  if (!top || !top.length) { el.hidden = true; el.textContent = ""; return; }
  el.hidden = false;
  el.textContent = "Erkannte Sprachen: " + top.map(t => `${nameOf(t.lang)} ${Math.round(t.p * 100)} %`).join(" · ");
}

function nameOf(code) {
  const hit = LANGS.find(l => l[0] === code || l[0].split("-")[0] === code);
  if (code === "other") return "andere";
  return hit ? hit[1] : code;
}

const shortLangHint = "Aufnahme zu kurz, um die Sprache sicher zu erkennen – bitte Sprache auswählen oder länger sprechen.";

function scriptOf(code) {
  const cyr = new Set(["ru", "uk", "be", "bg", "mk", "sr", "kk", "ky", "tg", "mn"]);
  if (cyr.has(code)) return "cyrillic";
  if (code === "ar" || code === "fa" || code === "ur") return "arabic";
  if (code === "he") return "hebrew";
  if (code === "el") return "greek";
  if (code === "hi" || code === "mr") return "devanagari";
  if (code === "bn" || code === "as") return "bengali";
  if (code === "th" || code === "lo") return "thai";
  if (code === "ko") return "hangul";
  if (code === "ja") return "japanese";
  if (code === "zh" || code === "yue") return "han";
  return "latin";
}

function plausibleText(text, code) {
  const letters = String(text || "").replace(/[^\p{L}]/gu, "");
  if (letters.length < 2) return false;
  const kind = scriptOf(code);
  const counts = {
    latin: (letters.match(/\p{Script=Latin}/gu) || []).length,
    cyrillic: (letters.match(/\p{Script=Cyrillic}/gu) || []).length,
    arabic: (letters.match(/\p{Script=Arabic}/gu) || []).length,
    hebrew: (letters.match(/\p{Script=Hebrew}/gu) || []).length,
    greek: (letters.match(/\p{Script=Greek}/gu) || []).length,
    devanagari: (letters.match(/\p{Script=Devanagari}/gu) || []).length,
    bengali: (letters.match(/\p{Script=Bengali}/gu) || []).length,
    thai: (letters.match(/\p{Script=Thai}/gu) || []).length,
    hangul: (letters.match(/\p{Script=Hangul}/gu) || []).length,
    japanese: (letters.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu) || []).length,
    han: (letters.match(/\p{Script=Han}/gu) || []).length,
  };
  return (counts[kind] || 0) >= Math.ceil(letters.length * 0.6);
}

function lidProb(top, code) {
  const hit = (top || []).find(t => t.lang === code || (t.lang || "").split("-")[0] === code);
  return hit ? hit.p : 0;
}

function candidateLangs(r, starter) {
  const out = [];
  const add = info => {
    if (info && !out.some(x => x[0] === info[0])) out.push(info);
  };
  add(withPack(langInfo(starter || "de")));
  for (const t of r.top || []) {
    if (!t.lang || t.lang === "other") continue;
    add(mapDetected(t.lang));
    if (out.length >= 4) break;
  }
  return out;
}

async function recognizeWords(pcm, info) {
  const [code, name, file] = info;
  await getModel(file, info[3], name);
  return await new Promise((resolve, reject) => {
    const on = ev => {
      const m = ev.data;
      if (m.type === "filedone") {
        worker.removeEventListener("message", on);
        resolve(m.words || []);
      } else if (m.type === "error") {
        worker.removeEventListener("message", on);
        reject(new Error(m.text));
      }
    };
    worker.addEventListener("message", on);
    const copy = pcm.slice();
    worker.postMessage({ type: "file", file, x: copy, lang: code, beam: beam(), words: hotwords() }, [copy.buffer]);
  });
}

async function transcribeAutoRecording(pcm, starter) {
  status("Sprache wird geprüft …");
  const r = lidReady ? await detect(pcm) : { lang: starter || "de", p: 0, top: [] };
  showLid(r.top);
  const seconds = pcm.length / 16000;
  const heard = heardLang(r);
  const clearLead = heard.hit && heard.p >= 0.7 && heard.p >= (lidProb(r.top, (r.top?.[1] || {}).lang) + 0.25);
  if (seconds >= 4 && clearLead) {
    status(`Erkannte Sprache: ${heard.hit[1]}`);
    await transcribePcm(pcm, heard.hit);
    if (currentText().trim()) return heard.hit;
  }
  const candidates = candidateLangs(r, starter);
  const tried = [];
  for (const info of candidates) {
    status(`Sprache wird geprüft: ${info[1]} …`);
    const got = await recognizeWords(pcm, info);
    const text = joinWords(got).trim();
    tried.push({ info, words: got, text, ok: plausibleText(text, info[0]), lid: lidProb(r.top, info[0]) });
  }
  const good = tried.filter(t => t.ok);
  good.sort((a, b) => b.lid - a.lid || b.text.length - a.text.length);
  const starterHit = good.find(t => t.info[0] === (starter || "de"));
  if (starterHit && good[0] && good[0].lid - starterHit.lid < 0.18) {
    good.splice(good.indexOf(starterHit), 1);
    good.unshift(starterHit);
  }
  if (!good.length) {
    words = [];
    liveOpen = [];
    liveTail = [];
    render();
    return null;
  }
  const best = good[0];
  words = best.words;
  liveOpen = [];
  liveTail = [];
  render();
  status(`Erkannte Sprache: ${best.info[1]}`);
  return best.info;
}

async function resolveLang(pcm) {
  if (!isAuto()) return withPack(langInfo());
  if (!lidReady) {
    status("Automatische Erkennung ist nicht bereit. Es wird Deutsch verwendet.");
    return withPack(langInfo("de"));
  }
  status("Sprache wird erkannt …");
  const r = await detect(pcm);
  showLid(r.top);
  const hit = mapDetected(r.lang);
  if (hit && r.p >= 0.35) {
    status(`Erkannte Sprache: ${hit[1]}`);
    return hit;
  }
  status("Sprache unsicher. Es wird Deutsch verwendet.");
  return withPack(langInfo("de"));
}

async function transcribePcm(x, info) {
  const [code, name, file, mb] = info;
  await getModel(file, mb, name);
  status("Sprache wird erkannt …");
  showProgress(true, 0, "0 %");
  words = [];
  liveOpen = [];
  liveTail = [];
  render();
  await new Promise((resolve, reject) => {
    const on = ev => {
      const m = ev.data;
      if (m.type === "partial") { words = m.words; render(); }
      else if (m.type === "progress") {
        showProgress(true, m.done, `${Math.round(m.done * 100)} %`);
        status(`Text wird erstellt … ${Math.round(m.done * 100)} %`);
      } else if (m.type === "filedone") {
        worker.removeEventListener("message", on);
        words = m.words || [];
        render();
        showProgress(false);
        resolve(m);
      } else if (m.type === "error") {
        worker.removeEventListener("message", on);
        reject(new Error(m.text));
      }
    };
    worker.addEventListener("message", on);
    const copy = x.slice();
    worker.postMessage({ type: "file", file, x: copy, lang: code, beam: beam(), words: hotwords() }, [copy.buffer]);
  });
}

async function transcribeFile(file) {
  if (!ready || busy || recording) return;
  setBusy(true);
  try {
    status(`Datei wird gelesen: ${file.name}`);
    const pcm = await decodeTo16k(await file.arrayBuffer());
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = URL.createObjectURL(file);
    showMedia(audioUrl, isVideoFile(file));
    $("savewav").disabled = true;
    const info = await resolveLang(pcm);
    await transcribePcm(pcm, info);
    status(words.length ? "Fertig. Du kannst den Text kopieren oder speichern." : emptyHint);
  } catch (err) {
    status("Die Datei konnte nicht gelesen werden. " + userFacing(err));
  } finally {
    showProgress(false);
    setBusy(false);
  }
}

async function openMic(onChunk) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const ctx = new AudioContext();
  const proc = `class P extends AudioWorkletProcessor{constructor(){super();this.r=sampleRate/16000;this.t=0;this.p=0;this.q=0;this.o=[]}
process(i){const c=i[0][0];if(!c)return true;const r=this.r,n=c.length,x=new Float32Array(n);
for(let j=0;j<n;j++){const a=j>0?c[j-1]:this.p,b=c[j],d=j+1<n?c[j+1]:c[j];x[j]=r>=2?(a+b+d)/3:b}
let t=this.t;while(t<n-1){const k=Math.floor(t),f=t-k,a=k<0?this.q:x[k];this.o.push(a+(x[k+1]-a)*f);t+=r}
this.t=t-n;this.p=c[n-1];this.q=x[n-1];
if(this.o.length>=640){const o=Float32Array.from(this.o);this.o=[];this.port.postMessage(o,[o.buffer])}return true}}
registerProcessor("p",P)`;
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([proc], { type: "text/javascript" })));
  const src = ctx.createMediaStreamSource(stream), node = new AudioWorkletNode(ctx, "p");
  node.port.onmessage = ev => onChunk(ev.data);
  src.connect(node);
  if (ctx.state === "suspended") await ctx.resume();
  return { stream, ctx };
}

function closeMic(m) {
  m.stream.getTracks().forEach(t => t.stop());
  m.ctx.close();
}

function tick() {
  const s = Math.floor((Date.now() - recStarted) / 1000);
  $("timer").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

async function startMic() {
  const permit = await navigator.mediaDevices.getUserMedia({ audio: true });
  permit.getTracks().forEach(t => t.stop());
  const info = isAuto() ? withPack(langInfo("de")) : withPack(langInfo());
  await getModel(info[2], info[3], info[1]);
  recChunks = [];
  words = [];
  liveOpen = [];
  liveTail = [];
  render();
  live = true;
  autoRec = isAuto() ? { lang: "de", file: info[2], busy: false, checked: 0, locked: false, pendingLang: "" } : null;
  if (!autoRec) {
    await new Promise((resolve, reject) => {
      const on = ev => {
        if (ev.data.type === "started") { worker.removeEventListener("message", on); resolve(); }
        else if (ev.data.type === "error") { worker.removeEventListener("message", on); reject(new Error(ev.data.text)); }
      };
      worker.addEventListener("message", on);
      worker.postMessage({ type: "start", file: info[2], lang: info[0], beam: beam(), words: hotwords(), lowCpu: lowCpu() });
    });
  }
  const rec = await openMic(x => {
    recChunks.push(x.slice());
    if (live && (!autoRec || autoRec.locked)) worker.postMessage({ type: "audio", x }, [x.buffer]);
    if (autoRec) maybeDetectLive();
  });
  recording = rec;
  recStarted = Date.now();
  $("timer").hidden = false;
  tick();
  timerId = setInterval(tick, 250);
  $("mic").textContent = "Stopp";
  $("mic").classList.add("live");
  $("mic").disabled = false;
  setBusy(false);
  $("mic").disabled = false;
  status(isAuto() ? "Aufnahme läuft … die Sprache wird mitgehört." : "Aufnahme läuft … der Text erscheint gleich.");
}

async function maybeDetectLive() {
  if (!autoRec || autoRec.busy || !lidReady) return;
  const n = recChunks.reduce((a, c) => a + c.length, 0);
  if (n < (autoRec.locked ? (autoRec.checked + 2) : 1.2) * 16000) return;
  autoRec.busy = true;
  autoRec.checked = Math.floor(n / 16000);
  try {
    const pcm = concatPcm(recChunks);
    const r = await detect(pcm);
    showLid(r.top);
    const heard = heardLang(r);
    const runner = (r.top || []).find(t => t.lang && t.lang !== "other" && mapDetected(t.lang)?.[0] !== heard.hit?.[0]);
    const confident = heard.hit && heard.p >= 0.62 && heard.p - (runner?.p || 0) >= 0.18;
    if (confident && recording && autoRec) {
      if (autoRec.pendingLang !== heard.hit[0]) {
        autoRec.pendingLang = heard.hit[0];
      } else if (heard.hit[0] !== autoRec.lang || !autoRec.locked) {
        await getModel(heard.hit[2], heard.hit[3], heard.hit[1]);
        if (!recording || !autoRec) return;
        autoRec.lang = heard.hit[0];
        autoRec.file = heard.hit[2];
        autoRec.locked = true;
        const chunks = recChunks.map(c => c.slice());
        await new Promise((resolve, reject) => {
          const on = ev => {
            if (ev.data.type === "events" && ev.data.reset) {
              worker.removeEventListener("message", on);
              resolve();
            } else if (ev.data.type === "started") {
              worker.removeEventListener("message", on);
              resolve();
            } else if (ev.data.type === "error") {
              worker.removeEventListener("message", on);
              reject(new Error(ev.data.text));
            }
          };
          worker.addEventListener("message", on);
          worker.postMessage({ type: "replay", file: heard.hit[2], lang: heard.hit[0], chunks, beam: beam(), words: hotwords(), lowCpu: lowCpu() });
        });
        status(`Aufnahme läuft … erkannt: ${heard.hit[1]}`);
      }
    } else if (autoRec) {
      autoRec.pendingLang = "";
    }
  } catch (err) {
    console.warn(err);
  } finally {
    if (autoRec) autoRec.busy = false;
  }
}

async function stopMic(andTranscribe) {
  const rec = recording;
  recording = null;
  clearInterval(timerId);
  $("timer").hidden = true;
  $("mic").textContent = "Aufnahme starten";
  $("mic").classList.remove("live");
  if (rec) closeMic(rec);
  if (!andTranscribe) return;
  settling = true;
  setBusy(true);
  try {
    const pcm = concatPcm(recChunks);
    if (pcm.length < 1600) {
      if (live) worker.postMessage({ type: "stop" });
      live = false;
      status("Die Aufnahme war zu kurz.");
      return;
    }
    if (live && (!autoRec || autoRec.locked)) {
      await new Promise((resolve, reject) => {
        const on = ev => {
          if (ev.data.type === "stopped") { worker.removeEventListener("message", on); resolve(); }
          else if (ev.data.type === "error") { worker.removeEventListener("message", on); reject(new Error(ev.data.text)); }
        };
        worker.addEventListener("message", on);
        worker.postMessage({ type: "stop" });
      });
    }
    live = false;
    if (autoRec?.busy) {
      await new Promise(resolve => {
        const t = setInterval(() => { if (!autoRec?.busy) { clearInterval(t); resolve(); } }, 40);
      });
    }
    // Nach der Aufnahme noch einmal mit dem genaueren Datei-Durchlauf.
    const liveWords = words.slice();
    const starter = autoRec?.lang || "de";
    autoRec = null;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = URL.createObjectURL(wavBlob(recChunks));
    showMedia(audioUrl, false);
    $("savewav").disabled = false;
    if (isAuto()) {
      const picked = await transcribeAutoRecording(pcm, starter);
      if (!currentText().trim()) {
        status(pcm.length < 4 * 16000 ? shortLangHint : emptyHint);
      } else {
        status("Fertig. Du kannst den Text kopieren oder speichern.");
      }
      if (!picked && liveWords.length && plausibleText(joinWords(liveWords), starter)) {
        words = liveWords;
        render();
        status("Fertig. Du kannst den Text kopieren oder speichern.");
      }
    } else {
      await transcribePcm(pcm, withPack(langInfo()));
      if (!currentText().trim() && liveWords.length) {
        words = liveWords;
        liveOpen = [];
        liveTail = [];
        render();
      }
      status(currentText().trim() ? "Fertig. Du kannst den Text kopieren oder speichern." : emptyHint);
    }
  } catch (err) {
    live = false;
    autoRec = null;
    status("Aufnahme fehlgeschlagen. " + userFacing(err));
  } finally {
    settling = false;
    showProgress(false);
    setBusy(false);
  }
}

async function boot() {
  if (!$("lang").options.length) fillLangs();
  ready = false;
  setBusy(true);
  if (worker) worker.terminate();
  for (const k of Object.keys(loaded)) delete loaded[k];
  for (const k of Object.keys(loading)) delete loading[k];
  const threads = threadCount();
  if (!bootPack) {
    const [wasm, vad, para, lid] = await Promise.all([
      pickWasm("tinyasr"),
      getBytes("silero_vad.onnx"),
      getBytes("tinypar.tpar").catch(() => null),
      getBytes("tinylid.bin").catch(() => null),
    ]);
    bootPack = { wasm, vad, para, lid };
  }
  const mt = threads > 1 ? await pickWasm("tinyasr-mt").catch(() => null) : null;
  worker = new Worker("worker.js");
  worker.onmessage = ev => {
    if (ev.data.type === "ready") {
      ready = true;
      lidReady = !!ev.data.lid;
      setBusy(false);
      status("Bereit. Deutsch ist vorausgewählt.");
    } else if (ev.data.type === "events") {
      applyEvents(ev.data.ev, ev.data.reset);
    } else if (ev.data.type === "error") {
      status("Fehler bei der Erkennung.");
    }
  };
  const wasm = bootPack.wasm.slice(0), vad = bootPack.vad.slice(0);
  const para = bootPack.para ? bootPack.para.slice(0) : null;
  const lid = bootPack.lid ? bootPack.lid.slice(0) : null;
  const transfer = [wasm, vad];
  if (para) transfer.push(para);
  if (lid) transfer.push(lid);
  if (mt) transfer.push(mt);
  worker.postMessage({ type: "init", wasm, vad, para, lid, mt, threads }, transfer);
}

$("mic").onclick = async () => {
  if (!ready || starting) return;
  if (recording) { await stopMic(true); return; }
  starting = true;
  $("mic").disabled = true;
  try { await startMic(); }
  catch (err) {
    status("Mikrofon nicht verfügbar. Bitte den Zugriff erlauben.");
    setBusy(false);
    render();
  }
  finally { starting = false; }
};
$("file").onchange = () => {
  const f = $("file").files[0];
  $("file").value = "";
  if (f) transcribeFile(f);
};
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(currentText());
    status("Text kopiert.");
  } catch {
    status("Kopieren hat nicht geklappt. Markiere den Text und kopiere ihn von Hand.");
  }
};
$("txt").onclick = () => download("diktat.txt", currentText() + "\n", "text/plain");
$("srt").onclick = () => download("diktat.srt", toSrt(words.length ? words : [...liveOpen, ...liveTail]), "text/plain");
$("clear").onclick = () => {
  words = []; liveOpen = []; liveTail = [];
  render();
  hidePlayers();
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null;
  status("Text geleert.");
};
$("out").onclick = ev => {
  const w = ev.target.closest(".w");
  if (!w || !audioUrl) return;
  const pl = mediaEl();
  pl.hidden = false;
  pl.currentTime = +w.dataset.t;
  pl.play();
};
function markPlaying() {
  const t = mediaEl().currentTime;
  let cur = null;
  $("out").querySelectorAll(".w").forEach(w => {
    w.classList.remove("now");
    if (+w.dataset.t <= t) cur = w;
  });
  if (cur) cur.classList.add("now");
}
$("player").ontimeupdate = markPlaying;
$("videoPlayer").ontimeupdate = markPlaying;
$("savewav").onclick = () => {
  if (!recChunks.length) return;
  download("diktat-aufnahme.wav", wavBlob(recChunks), "audio/wav");
};
$("threads").onchange = () => boot().catch(err => status("Start fehlgeschlagen. " + userFacing(err)));
document.addEventListener("dragover", ev => ev.preventDefault());
document.addEventListener("drop", ev => {
  ev.preventDefault();
  if (ev.dataTransfer.files[0]) transcribeFile(ev.dataTransfer.files[0]);
});
$("lang").onchange = () => {
  if (isAuto()) status("Die Sprache wird aus der Aufnahme gewählt, während gesprochen wird und danach.");
  else {
    const [, name, file, mb] = langInfo();
    if (!loaded[file]) status(`${name}: das Modell (etwa ${mb} MB) lädt beim nächsten Erkennen.`);
  }
};

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
    if (!self.crossOriginIsolated && window.isSecureContext) {
      let tried = false;
      try { tried = sessionStorage.getItem("diktat.coi") === "1"; sessionStorage.setItem("diktat.coi", "1"); } catch {}
      if (!tried) location.reload();
    }
  }).catch(err => console.warn("sw.js", err));
}

boot().catch(err => status("Start fehlgeschlagen. " + userFacing(err)));
render();
