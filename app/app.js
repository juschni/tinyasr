const $ = id => document.getElementById(id);
const LANGS = [
  ["de", "Deutsch", "fr-de.tzf", 32.3],
  ["fr", "Französisch", "fr-de.tzf", 32.3],
  ["en", "Englisch", "en-ru-uk.tzf", 33.4],
  ["ru", "Russisch", "en-ru-uk.tzf", 33.4],
  ["uk", "Ukrainisch", "en-ru-uk.tzf", 33.4],
  ["es", "Spanisch", "en-es-it-pt.tzf", 32.2],
  ["it", "Italienisch", "en-es-it-pt.tzf", 32.2],
  ["pt", "Portugiesisch", "en-es-it-pt.tzf", 32.2],
  ["nl", "Niederländisch", "nl-sv-no-da-is-af.tzf", 36.5],
  ["sv", "Schwedisch", "nl-sv-no-da-is-af.tzf", 36.5],
  ["no-Bokmål", "Norwegisch (Bokmål)", "nl-sv-no-da-is-af.tzf", 36.5],
  ["no-Nynorsk", "Norwegisch (Nynorsk)", "nl-sv-no-da-is-af.tzf", 36.5],
  ["da", "Dänisch", "nl-sv-no-da-is-af.tzf", 36.5],
  ["is", "Isländisch", "nl-sv-no-da-is-af.tzf", 36.5],
  ["af", "Afrikaans", "nl-sv-no-da-is-af.tzf", 36.5],
  ["pl", "Polnisch", "pl-cs-sk.tzf", 31.8],
  ["cs", "Tschechisch", "pl-cs-sk.tzf", 31.8],
  ["sk", "Slowakisch", "pl-cs-sk.tzf", 31.8],
  ["tr", "Türkisch", "tr-az.tzf", 31.3],
  ["az", "Aserbaidschanisch", "tr-az.tzf", 31.3],
  ["ar", "Arabisch", "ar.tzf", 31.3],
  ["he", "Hebräisch", "he.tzf", 36.1],
  ["fa", "Persisch", "fa.tzf", 35.8],
  ["hi", "Hindi", "hi-mr-ur.tzf", 31.8],
  ["ur", "Urdu", "hi-mr-ur.tzf", 31.8],
  ["bn", "Bengalisch", "bn.tzf", 34.2],
  ["zh-Hans", "Chinesisch (vereinfacht)", "zh.tzf", 37.2],
  ["zh-Hant", "Chinesisch (traditionell)", "zh.tzf", 37.2],
  ["ja", "Japanisch", "ja.tzf", 37.0],
  ["ko", "Koreanisch", "ko.tzf", 36.0],
  ["vi", "Vietnamesisch", "vi.tzf", 35.1],
  ["th", "Thai", "th-lo.tzf", 35.1],
  ["id", "Indonesisch", "id-ms.tzf", 31.3],
  ["ms", "Malaiisch", "id-ms.tzf", 31.3],
  ["el", "Griechisch", "el.tzf", 34.2],
  ["hu", "Ungarisch", "hu-fi-et.tzf", 36.2],
  ["fi", "Finnisch", "hu-fi-et.tzf", 36.2],
  ["et", "Estnisch", "hu-fi-et.tzf", 36.2],
  ["ro", "Rumänisch", "ro-sq.tzf", 35.1],
  ["bg", "Bulgarisch", "bg-sr-hr-bs-sl-mk.tzf", 35.8],
  ["hr", "Kroatisch", "bg-sr-hr-bs-sl-mk.tzf", 35.8],
  ["sr", "Serbisch", "bg-sr-hr-bs-sl-mk.tzf", 35.8],
  ["sl", "Slowenisch", "bg-sr-hr-bs-sl-mk.tzf", 35.8],
  ["bs", "Bosnisch", "bg-sr-hr-bs-sl-mk.tzf", 35.8],
  ["mk", "Mazedonisch", "bg-sr-hr-bs-sl-mk.tzf", 35.8],
  ["sq", "Albanisch", "ro-sq.tzf", 35.1],
  ["lt", "Litauisch", "lt-lv.tzf", 35.1],
  ["lv", "Lettisch", "lt-lv.tzf", 35.1],
  ["be", "Belarussisch", "be.tzf", 35.1],
  ["ka", "Georgisch", "ka-hy.tzf", 35.1],
  ["hy", "Armenisch", "ka-hy.tzf", 35.1],
  ["kk", "Kasachisch", "kk-ky.tzf", 36.0],
  ["uz-Latn", "Usbekisch", "uz.tzf", 34.2],
];

const MODEL_BASES = ["models/", "__cursor/assets/models/", "../models/"];
const status = t => { $("status").textContent = t; };
const langInfo = () => LANGS.find(l => l[0] === $("lang").value) || LANGS[0];

let worker, ready = false, recording = null, recChunks = [], recStarted = 0, timerId = 0;
let words = [], busy = false;
const loaded = {}, loading = {};

function fillLangs() {
  $("lang").innerHTML = LANGS.map(([code, name]) => `<option value="${code}">${name}</option>`).join("");
  $("lang").value = "de";
}

function setBusy(b) {
  busy = b;
  $("mic").disabled = !ready || (b && !recording);
  $("lang").disabled = b;
  $("file").disabled = b;
  $("filebtn").classList.toggle("disabled", b);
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

function render() {
  const text = joinWords(words);
  if (!text) {
    $("out").innerHTML = '<span class="empty">Hier erscheint der erkannte Text.</span>';
  } else {
    $("out").textContent = text;
  }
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

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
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
  for (const base of MODEL_BASES) {
    paths.push(base + name + ".gz", base + name);
  }
  return fetchFirst(paths);
}

async function getBytes(name) {
  const r = await fetchModelFile(name);
  return gunzip(await r.arrayBuffer());
}

const threads = self.crossOriginIsolated && typeof SharedArrayBuffer === "function"
  ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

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

function concatPcm(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const x = new Float32Array(n);
  let o = 0;
  for (const c of chunks) { x.set(c, o); o += c.length; }
  return x;
}

async function transcribePcm(x) {
  const [code, name, file, mb] = langInfo();
  await getModel(file, mb, name);
  status("Sprache wird erkannt …");
  showProgress(true, 0, "0 %");
  words = [];
  render();
  await new Promise((resolve, reject) => {
    const on = ev => {
      const m = ev.data;
      if (m.type === "partial") { words = m.words; render(); }
      else if (m.type === "progress") {
        showProgress(true, m.done, `${Math.round(m.done * 100)} %`);
        status(`Sprache wird erkannt … ${Math.round(m.done * 100)} %`);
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
    worker.postMessage({ type: "file", file, x, lang: code }, [x.buffer]);
  });
}

async function transcribeFile(file) {
  if (!ready || busy) return;
  if (recording) await stopMic(false);
  setBusy(true);
  try {
    status(`Datei wird gelesen: ${file.name}`);
    const pcm = await decodeTo16k(await file.arrayBuffer());
    $("player").src = URL.createObjectURL(file);
    $("player").hidden = false;
    await transcribePcm(pcm);
    status(words.length ? "Fertig. Du kannst den Text kopieren oder speichern." : "Es wurde keine Sprache erkannt.");
  } catch (err) {
    status("Die Datei konnte nicht gelesen werden: " + err.message);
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
  recChunks = [];
  const rec = await openMic(x => recChunks.push(x.slice()));
  recording = rec;
  recStarted = Date.now();
  $("timer").hidden = false;
  tick();
  timerId = setInterval(tick, 250);
  $("mic").textContent = "Stopp";
  $("mic").classList.add("live");
  $("mic").disabled = false;
  status("Aufnahme läuft … sprich jetzt.");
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
  setBusy(true);
  try {
    const pcm = concatPcm(recChunks);
    if (pcm.length < 1600) {
      status("Die Aufnahme war zu kurz.");
      return;
    }
    await transcribePcm(pcm);
    status(words.length ? "Fertig. Du kannst den Text kopieren oder speichern." : "Es wurde keine Sprache erkannt.");
  } catch (err) {
    status("Aufnahme fehlgeschlagen: " + err.message);
  } finally {
    showProgress(false);
    setBusy(false);
  }
}

async function boot() {
  fillLangs();
  const [wasm, vad, para, mt] = await Promise.all([
    pickWasm("tinyasr"),
    getBytes("silero_vad.onnx"),
    getBytes("tinypar.tpar").catch(() => null),
    threads > 1 ? pickWasm("tinyasr-mt").catch(() => null) : null,
  ]);
  worker = new Worker("worker.js");
  worker.onmessage = ev => {
    if (ev.data.type === "ready") {
      ready = true;
      setBusy(false);
      status("Bereit. Deutsch ist vorausgewählt. Beim ersten Erkennen lädt das Modell.");
    } else if (ev.data.type === "error") {
      status("Fehler: " + ev.data.text);
    }
  };
  worker.postMessage({ type: "init", wasm, vad, para, mt, threads }, [wasm, vad].concat(para ? [para] : []).concat(mt ? [mt] : []));
}

$("mic").onclick = async () => {
  if (!ready) return;
  if (recording) { await stopMic(true); return; }
  try { await startMic(); }
  catch (err) { status("Mikrofon: " + err.message + " — bitte den Zugriff erlauben."); }
};
$("file").onchange = () => $("file").files[0] && transcribeFile($("file").files[0]);
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(joinWords(words));
    status("Text kopiert.");
  } catch {
    status("Kopieren hat nicht geklappt. Markiere den Text und kopiere ihn von Hand.");
  }
};
$("txt").onclick = () => download("diktat.txt", joinWords(words) + "\n", "text/plain");
$("srt").onclick = () => download("diktat.srt", toSrt(words), "text/plain");
$("clear").onclick = () => { words = []; render(); status("Text geleert."); };
$("lang").onchange = () => {
  const [, name, file, mb] = langInfo();
  if (!loaded[file]) status(`${name}: das Modell (etwa ${mb} MB) lädt beim nächsten Erkennen.`);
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

boot().catch(err => status("Start fehlgeschlagen: " + err.message));
render();
