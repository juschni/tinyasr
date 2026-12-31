// Recognition worker: tinyasr + tinylid in WebAssembly.
const HELPER_SRC = `
onmessage = ev => {
  const w = ev.data;
  const e = new WebAssembly.Instance(w.mod, { env: { memory: w.memory, now: () => performance.now() / 1000, parallel_for: () => { throw new Error("nested parallel step"); } } }).exports;
  e.__stack_pointer.value = w.top; e.__wasm_init_tls(w.tls);
  postMessage("up");
  const ctl = w.ctl, runTask = e.tinyasr_web_task; let seen = 0;
  for (;;) {
    for (let k = 0; Atomics.load(ctl, 0) === seen; k++) if (k > w.spin) Atomics.wait(ctl, 0, seen);
    seen = Atomics.load(ctl, 0);
    const n = ctl[1], task = ctl[4], ctx = ctl[5];
    for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
    Atomics.add(ctl, 3, 1); Atomics.notify(ctl, 3);
  }
};
`;
let MEM, H = 0, ctl, runTask, x = null;
const models = {};
let vad = null, para = null, lid = 0, lidLangs = [];
let S = 0, M = 0;

const mem = () => new Uint8Array(MEM.buffer);
function str(p) {
  if (!p) return null;
  const m = mem();
  let e = p;
  while (m[e]) e++;
  return new TextDecoder().decode(m.slice(p, e));
}
const SPIN = 2000;
function parallel_for(n, task, ctx) {
  ctl[1] = n; ctl[4] = task; ctl[5] = ctx;
  Atomics.store(ctl, 2, 0); Atomics.store(ctl, 3, 0);
  Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
  for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
  for (let k = 0, done; (done = Atomics.load(ctl, 3)) < H; k++) if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
}

async function instantiate(m) {
  const now = () => performance.now() / 1000;
  if (m.mt && m.threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === "function") {
    const helpers = [];
    let src, timeout;
    try {
      MEM = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
      ctl = new Int32Array(new SharedArrayBuffer(64));
      const mod = new WebAssembly.Module(m.mt);
      const ex = new WebAssembly.Instance(mod, { env: { memory: MEM, now, parallel_for } }).exports;
      runTask = ex.tinyasr_web_task;
      if (!runTask) throw new Error("not a threaded build");
      const STACK = 1 << 20, alloc = ex.tinyasr_alloc;
      src = URL.createObjectURL(new Blob([HELPER_SRC], { type: "text/javascript" }));
      await new Promise((resolve, reject) => {
        let up = 0;
        timeout = setTimeout(() => reject(new Error("helper startup timed out")), 10000);
        for (let k = 1; k < m.threads; k++) {
          const w = new Worker(src);
          helpers.push(w);
          w.onerror = w.onmessageerror = e => { e.preventDefault(); reject(e); };
          w.onmessage = () => { if (++up === m.threads - 1) resolve(); };
          w.postMessage({ mod, memory: MEM, ctl, top: alloc(STACK) + STACK, tls: alloc(ex.__tls_size.value), spin: SPIN });
        }
      });
      H = helpers.length;
      for (const w of helpers) w.onerror = w.onmessageerror = w.onmessage = null;
      return ex;
    } catch (err) {
      helpers.forEach(w => w.terminate());
      runTask = null;
      console.warn("tinyasr: using one thread", err);
    } finally {
      clearTimeout(timeout);
      if (src) URL.revokeObjectURL(src);
    }
  }
  const ex = new WebAssembly.Instance(new WebAssembly.Module(m.wasm), { env: { now } }).exports;
  MEM = ex.memory;
  return ex;
}

function put(b) { const p = x.tinyasr_alloc(b.length); mem().set(b, p); return [p, b.length]; }
function cstr(s) { return put(new TextEncoder().encode((s || "") + "\0")); }
function free([p, n]) { x.tinyasr_dealloc(p, n); }
function withPcm(a, f) {
  const p = x.tinyasr_alloc(a.length * 4);
  new Float32Array(MEM.buffer, p, a.length).set(a);
  try { return f(p); } finally { x.tinyasr_dealloc(p, a.length * 4); }
}

function loadLid(buf) {
  const b = new Uint8Array(buf), p = x.tinylid_alloc(b.length);
  mem().set(b, p);
  lid = x.tinylid_load(p, b.length);
  x.tinylid_dealloc(p, b.length);
  if (!lid) throw new Error("Spracherkennung der Sprache konnte nicht geladen werden");
  const v = put(vad);
  x.tinylid_set_vad(lid, v[0], v[1]);
  free(v);
  if (H) x.tinylid_set_parallel_for(lid, x.tinyasr_web_parallel_for(), 0, H + 1);
  const n = x.tinylid_num_languages(lid);
  lidLangs = [];
  for (let i = 0; i < n; i++) lidLangs.push(str(x.tinylid_language(lid, i)));
}

function load(file, buf) {
  if (models[file]) return;
  const a = put(new Uint8Array(buf)), v = put(vad), err = x.tinyasr_alloc(256);
  const m = x.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
  free(a); free(v);
  const e = str(err); x.tinyasr_dealloc(err, 256);
  if (!m) throw new Error(e || "Modell konnte nicht geladen werden");
  if (para) {
    const pb = put(para), pe = x.tinyasr_alloc(256);
    x.tinyasr_set_para(m, pb[0], pb[1], pe, 256);
    free(pb); x.tinyasr_dealloc(pe, 256);
  }
  if (H) x.tinyasr_set_parallel_for(m, x.tinyasr_web_parallel_for(), 0, H + 1);
  models[file] = m;
}

function applyContext(kind, handle, words) {
  if (!words) return;
  const c = cstr(words);
  if (kind === "file") x.tinyasr_file_set_context(handle, 0, 0, c[0], 0);
  else x.tinyasr_session_set_context(handle, 0, 0, c[0], 0);
  free(c);
}

function createFile(file, lang, beam, words) {
  const l = cstr(lang || ""), err = x.tinyasr_alloc(512);
  mem()[err] = 0;
  const p = x.tinyasr_file_new(models[file], l[0], beam || 4, err, 512);
  const e = str(err);
  free(l); x.tinyasr_dealloc(err, 512);
  if (!p) throw new Error(e || "Erkennung konnte nicht starten");
  applyContext("file", p, words);
  return p;
}

function stopSession() {
  if (!S) return [];
  const ev = JSON.parse(str(x.tinyasr_session_finish(S)));
  x.tinyasr_session_free(S);
  S = 0;
  return ev;
}

function detectLang(pcm, candidates) {
  if (!lid) return null;
  const n = Math.min(pcm.length, 30 * 16000);
  const langBuf = x.tinylid_alloc(32);
  const pBuf = x.tinylid_alloc(4);
  const audio = x.tinylid_alloc(n * 4);
  new Float32Array(MEM.buffer, audio, n).set(pcm.subarray(0, n));
  const cand = cstr(candidates);
  const rc = x.tinylid_detect(lid, audio, n, cand[0], langBuf, 32, pBuf);
  const lang = str(langBuf);
  const p = new Float32Array(MEM.buffer, pBuf, 1)[0];
  x.tinylid_dealloc(audio, n * 4);
  x.tinylid_dealloc(langBuf, 32);
  x.tinylid_dealloc(pBuf, 4);
  free(cand);
  const top = lidTop(pcm, candidates);
  if (rc !== 1 || !lang) return { lang: null, p: 0, top };
  return { lang, p, top };
}

function lidTop(pcm, candidates) {
  if (!lid) return [];
  const nLang = x.tinylid_num_languages(lid);
  const n = Math.min(pcm.length, 30 * 16000);
  const audio = x.tinylid_alloc(n * 4);
  const probsP = x.tinylid_alloc(nLang * 4);
  const outP = x.tinylid_alloc(nLang * 4);
  new Float32Array(MEM.buffer, audio, n).set(pcm.subarray(0, n));
  const predict = H ? x.tinylid_predict_parallel : x.tinylid_predict;
  const rc = predict(lid, audio, n, 16000, 0, probsP);
  const cand = cstr(candidates);
  if (rc === 0) x.tinylid_restrict(lid, probsP, cand[0], outP);
  const probs = rc === 0 ? Array.from(new Float32Array(MEM.buffer, outP, nLang)) : [];
  x.tinylid_dealloc(audio, n * 4);
  x.tinylid_dealloc(probsP, nLang * 4);
  x.tinylid_dealloc(outP, nLang * 4);
  free(cand);
  return probs.map((p, i) => ({ lang: lidLangs[i], p })).sort((a, b) => b.p - a.p).slice(0, 5);
}

onmessage = async ev => {
  const m = ev.data;
  try {
    if (m.type === "init") {
      vad = new Uint8Array(m.vad);
      para = m.para ? new Uint8Array(m.para) : null;
      x = await instantiate(m);
      if (m.lid) loadLid(m.lid);
      postMessage({ type: "ready", threads: H + 1, lid: !!lid });
    } else if (m.type === "model") {
      load(m.file, m.buf);
      postMessage({ type: "loaded", file: m.file });
    } else if (m.type === "detect") {
      postMessage({ type: "detected", ...(detectLang(m.x, m.candidates) || { lang: null, p: 0, top: [] }) });
    } else if (m.type === "start") {
      stopSession();
      M = models[m.file];
      const l = cstr(m.lang), err = x.tinyasr_alloc(512);
      mem()[err] = 0;
      S = x.tinyasr_session_new(M, l[0], x.tinyasr_clock(), m.beam || 4, m.lowCpu ? 1 : 0, err, 512);
      const e = str(err);
      free(l); x.tinyasr_dealloc(err, 512);
      if (!S) throw new Error(e || "Live-Erkennung konnte nicht starten");
      applyContext("session", S, m.words);
      postMessage({ type: "started" });
    } else if (m.type === "replay") {
      if (S) { x.tinyasr_session_free(S); S = 0; }
      M = models[m.file];
      const l = cstr(m.lang), err = x.tinyasr_alloc(512);
      mem()[err] = 0;
      S = x.tinyasr_session_new(M, l[0], x.tinyasr_clock(), m.beam || 4, m.lowCpu ? 1 : 0, err, 512);
      const e = str(err);
      free(l); x.tinyasr_dealloc(err, 512);
      if (!S) throw new Error(e || "Live-Erkennung konnte nicht starten");
      applyContext("session", S, m.words);
      const evs = [];
      for (const c of m.chunks) evs.push(...JSON.parse(str(withPcm(c, p => x.tinyasr_session_push(S, p, c.length)))));
      postMessage({ type: "events", reset: true, ev: evs });
    } else if (m.type === "audio") {
      if (S) postMessage({ type: "events", ev: JSON.parse(str(withPcm(m.x, p => x.tinyasr_session_push(S, p, m.x.length)))) });
    } else if (m.type === "stop") {
      const evs = stopSession();
      postMessage({ type: "events", ev: evs });
      postMessage({ type: "stopped" });
    } else if (m.type === "file") {
      stopSession();
      const t = performance.now();
      const totalSec = m.x.length / 16000;
      const f = createFile(m.file, m.lang, m.beam, m.words);
      const words = [];
      const drain = () => {
        for (let r; (r = x.tinyasr_file_next(f));) {
          const piece = JSON.parse(str(r));
          words.push(...piece);
          postMessage({ type: "partial", words: words.slice() });
          postMessage({
            type: "progress",
            done: totalSec > 0 ? Math.min(1, x.tinyasr_file_position(f) / totalSec) : 1,
          });
        }
      };
      for (let off = 0; off < m.x.length; off += 80000) {
        const ch = m.x.subarray(off, Math.min(off + 80000, m.x.length));
        withPcm(ch, p => x.tinyasr_file_push(f, p, ch.length));
        drain();
      }
      x.tinyasr_file_finish(f);
      drain();
      const lang = str(x.tinyasr_file_lang(f));
      x.tinyasr_file_free(f);
      postMessage({ type: "filedone", words, lang, seconds: totalSec, ms: performance.now() - t });
    }
  } catch (err) {
    postMessage({ type: "error", text: String(err && err.stack || err) });
  }
};
