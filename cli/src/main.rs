//! Desktop-CLI: `transcribe <datei> -l de [--json]`
//!
//! Dekodiert Audio/Video mit ffmpeg nach 16 kHz mono, lädt das passende tinyasr-Modell
//! und schreibt den Text (oder JSON mit Wortzeiten) auf stdout.

use std::env;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use flate2::read::GzDecoder;
use tinyasr::lid::Model as LidModel;
use tinyasr::{Models, Transcription, Word};

const SAMPLE_RATE: usize = 16_000;

/// Sprache → Modell-Datei (ohne .gz). Deutsch liegt im fr-de-Modell.
const LANG_MODEL: &[(&str, &str)] = &[
    ("en", "en-ru-uk.tzf"),
    ("ru", "en-ru-uk.tzf"),
    ("uk", "en-ru-uk.tzf"),
    ("es", "en-es-it-pt.tzf"),
    ("it", "en-es-it-pt.tzf"),
    ("pt", "en-es-it-pt.tzf"),
    ("uz", "uz.tzf"),
    ("uz-latn", "uz.tzf"),
    ("uz-latin-russian", "uz.tzf"),
    ("uz-cyrl", "uz.tzf"),
    ("fa", "fa.tzf"),
    ("km", "en-km.tzf"),
    ("ar", "ar.tzf"),
    ("ar-eg", "ar.tzf"),
    ("ar-levantine", "ar.tzf"),
    ("ar-gulf", "ar.tzf"),
    ("ar-iq", "ar.tzf"),
    ("ar-ma", "ar.tzf"),
    ("ar-dz", "ar.tzf"),
    ("ar-tn", "ar.tzf"),
    ("ar-ly", "ar.tzf"),
    ("ar-sd", "ar.tzf"),
    ("ar-ye", "ar.tzf"),
    ("ar-mr", "ar.tzf"),
    ("id", "id-ms.tzf"),
    ("ms", "id-ms.tzf"),
    ("fr", "fr-de.tzf"),
    ("de", "fr-de.tzf"),
    ("zh", "zh.tzf"),
    ("zh-hans", "zh.tzf"),
    ("zh-hant", "zh.tzf"),
    ("tr", "tr-az.tzf"),
    ("az", "tr-az.tzf"),
    ("hi", "hi-mr-ur.tzf"),
    ("hi-deva", "hi-mr-ur.tzf"),
    ("mr", "hi-mr-ur.tzf"),
    ("mr-deva", "hi-mr-ur.tzf"),
    ("ur", "hi-mr-ur.tzf"),
    ("pl", "pl-cs-sk.tzf"),
    ("cs", "pl-cs-sk.tzf"),
    ("sk", "pl-cs-sk.tzf"),
    ("bg", "bg-sr-hr-bs-sl-mk.tzf"),
    ("sr", "bg-sr-hr-bs-sl-mk.tzf"),
    ("sr_latn", "bg-sr-hr-bs-sl-mk.tzf"),
    ("sr-latn", "bg-sr-hr-bs-sl-mk.tzf"),
    ("hr", "bg-sr-hr-bs-sl-mk.tzf"),
    ("bs", "bg-sr-hr-bs-sl-mk.tzf"),
    ("sl", "bg-sr-hr-bs-sl-mk.tzf"),
    ("mk", "bg-sr-hr-bs-sl-mk.tzf"),
    ("ko", "ko.tzf"),
    ("vi", "vi.tzf"),
    ("nl", "nl-sv-no-da-is-af.tzf"),
    ("sv", "nl-sv-no-da-is-af.tzf"),
    ("no", "nl-sv-no-da-is-af.tzf"),
    ("nb", "nl-sv-no-da-is-af.tzf"),
    ("nn", "nl-sv-no-da-is-af.tzf"),
    ("no-bokmål", "nl-sv-no-da-is-af.tzf"),
    ("no-nynorsk", "nl-sv-no-da-is-af.tzf"),
    ("da", "nl-sv-no-da-is-af.tzf"),
    ("is", "nl-sv-no-da-is-af.tzf"),
    ("af", "nl-sv-no-da-is-af.tzf"),
    ("ja", "ja.tzf"),
    ("ja-hira", "ja.tzf"),
    ("ja-kana", "ja.tzf"),
    ("he", "he.tzf"),
    ("kk", "kk-ky.tzf"),
    ("ky", "kk-ky.tzf"),
    ("th", "th-lo.tzf"),
    ("lo", "th-lo.tzf"),
    ("my", "my.tzf"),
    ("gu", "gu-bn-pa-si-or-as.tzf"),
    ("bn", "bn.tzf"),
    ("pa", "gu-bn-pa-si-or-as.tzf"),
    ("si", "gu-bn-pa-si-or-as.tzf"),
    ("or", "gu-bn-pa-si-or-as.tzf"),
    ("as", "gu-bn-pa-si-or-as.tzf"),
    ("ta", "ta-te-kn-ml.tzf"),
    ("te", "ta-te-kn-ml.tzf"),
    ("kn", "ta-te-kn-ml.tzf"),
    ("ml", "ta-te-kn-ml.tzf"),
    ("hu", "hu-fi-et.tzf"),
    ("fi", "hu-fi-et.tzf"),
    ("et", "hu-fi-et.tzf"),
    ("ro", "ro-sq.tzf"),
    ("sq", "ro-sq.tzf"),
    ("el", "el.tzf"),
    ("ka", "ka-hy.tzf"),
    ("hy", "ka-hy.tzf"),
    ("yue", "yue.tzf"),
    ("lt", "lt-lv.tzf"),
    ("lv", "lt-lv.tzf"),
    ("ku", "ku.tzf"),
    ("ku-kurmanji", "ku.tzf"),
    ("ku-sorani", "ku.tzf"),
    ("kmr", "ku.tzf"),
    ("ckb", "ku.tzf"),
    ("tt", "tt-ba.tzf"),
    ("ba", "tt-ba.tzf"),
    ("mn", "mn.tzf"),
    ("tg", "tg.tzf"),
    ("tk", "tk.tzf"),
    ("am", "am.tzf"),
    ("be", "be.tzf"),
];

fn usage(code: i32) -> ! {
    eprintln!(
        "\
Verwendung: transcribe <datei> [-l de] [--json] [--srt] [--beam 4] [--words \"...\"] [--models <ordner>]
       transcribe --list-langs

  <datei>              Audio- oder Videodatei (alles, was ffmpeg lesen kann)
  -l, --lang <code>    Sprache, Standard: de. auto = Sprache erkennen
  --json               JSON mit Text und Wortzeiten
  --srt                Untertitel im SRT-Format
  --beam <n>           4 = genau (Standard), 1 = schnell
  --words <liste>      eigene Wörter, durch Komma getrennt
  --threads <n>        Rechenkerne, 0 oder weglassen = automatisch bis 4
  --probs              bei -l auto die Top-Sprachen mit Prozent zeigen
                       ohne -l auto nur ein Hinweis
  --pack en-fa         älteres Englisch/Persisch-Modell verwenden
  --list-langs         verfügbare Sprachcodes anzeigen
  --models <ordner>    Ordner mit den .tzf.gz-Modellen
  -h, --help           diese Hilfe

Die Erkennung läuft lokal. ffmpeg muss installiert sein."
    );
    std::process::exit(code);
}

struct Args {
    file: Option<PathBuf>,
    lang: String,
    json: bool,
    srt: bool,
    beam: usize,
    words: String,
    list_langs: bool,
    threads: Option<usize>,
    probs: bool,
    pack: Option<String>,
    models: Option<PathBuf>,
}

fn parse_args() -> Args {
    let mut file = None;
    let mut lang = String::from("de");
    let mut json = false;
    let mut srt = false;
    let mut beam = tinyasr::DEFAULT_BEAM;
    let mut words = String::new();
    let mut list_langs = false;
    let mut threads = None;
    let mut probs = false;
    let mut pack = None;
    let mut models = None;
    let mut it = env::args().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "-h" | "--help" => usage(0),
            "--json" => json = true,
            "--srt" => srt = true,
            "--list-langs" => list_langs = true,
            "--probs" => probs = true,
            "--threads" => {
                let n: usize = it.next().unwrap_or_else(|| usage(2)).parse().unwrap_or_else(|_| usage(2));
                threads = if n == 0 { None } else { Some(n) };
            }
            "--pack" => {
                pack = Some(it.next().unwrap_or_else(|| usage(2)));
            }
            "-l" | "--lang" => {
                lang = it.next().unwrap_or_else(|| usage(2));
            }
            "--beam" => {
                beam = it.next().unwrap_or_else(|| usage(2)).parse().unwrap_or_else(|_| usage(2));
                if beam != 1 && beam != 4 {
                    eprintln!("--beam erlaubt nur 1 (schnell) oder 4 (genau).");
                    usage(2);
                }
            }
            "--words" => {
                words = it.next().unwrap_or_else(|| usage(2));
            }
            "--models" => {
                models = Some(PathBuf::from(it.next().unwrap_or_else(|| usage(2))));
            }
            s if s.starts_with('-') => {
                eprintln!("Unbekannte Option: {s}");
                usage(2);
            }
            s => {
                if file.is_some() {
                    eprintln!("Bitte nur eine Datei angeben.");
                    usage(2);
                }
                file = Some(PathBuf::from(s));
            }
        }
    }
    if !list_langs && file.is_none() {
        usage(2);
    }
    if json && srt {
        eprintln!("Bitte nur --json oder --srt wählen, nicht beides.");
        std::process::exit(2);
    }
    Args { file, lang, json, srt, beam, words, list_langs, threads, probs, pack, models }
}

fn norm_lang(lang: &str) -> String {
    lang.trim().replace('_', "-").to_ascii_lowercase()
}

fn canonical_lang(lang: &str) -> String {
    match norm_lang(lang).as_str() {
        "nb" | "no" => "no-bokmål".into(),
        "nn" => "no-nynorsk".into(),
        "kmr" | "ku" => "ku-kurmanji".into(),
        "ckb" => "ku-sorani".into(),
        other => other.to_string(),
    }
}

fn model_for(lang: &str) -> Option<&'static str> {
    let n = canonical_lang(lang);
    LANG_MODEL.iter().find(|(c, _)| *c == n).map(|(_, f)| *f).or_else(|| {
        let base = n.split('-').next().unwrap_or(&n);
        LANG_MODEL.iter().find(|(c, _)| *c == base).map(|(_, f)| *f)
    })
}

fn exe_dir() -> Option<PathBuf> {
    env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

fn find_models_dir(explicit: Option<&Path>) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(p) = explicit {
        candidates.push(p.to_path_buf());
    }
    if let Ok(p) = env::var("TINYASR_MODELS") {
        candidates.push(PathBuf::from(p));
    }
    candidates.push(PathBuf::from("models"));
    candidates.push(PathBuf::from("../models"));
    if let Some(d) = exe_dir() {
        candidates.push(d.join("models"));
        candidates.push(d.join("../models"));
        candidates.push(d.join("../../models"));
        candidates.push(d.join("../../../models"));
    }
    for c in candidates {
        if c.join("silero_vad.onnx.gz").is_file() || c.join("silero_vad.onnx").is_file() {
            return Ok(c);
        }
    }
    Err("Modellordner nicht gefunden. Lege die Dateien aus models/ daneben oder setze TINYASR_MODELS.".into())
}

fn read_maybe_gz(dir: &Path, name: &str) -> Result<Vec<u8>, String> {
    let gz = dir.join(format!("{name}.gz"));
    let plain = dir.join(name);
    if gz.is_file() {
        let f = File::open(&gz).map_err(|e| format!("{}: {e}", gz.display()))?;
        let mut dec = GzDecoder::new(f);
        let mut buf = Vec::new();
        dec.read_to_end(&mut buf).map_err(|e| format!("{}: {e}", gz.display()))?;
        return Ok(buf);
    }
    if plain.is_file() {
        return fs::read(&plain).map_err(|e| format!("{}: {e}", plain.display()));
    }
    Err(format!("{name} fehlt in {}", dir.display()))
}

fn decode_audio(path: &Path) -> Result<Vec<f32>, String> {
    if !path.is_file() {
        return Err(format!("Datei nicht gefunden: {}", path.display()));
    }
    let out = Command::new("ffmpeg")
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(path)
        .args(["-ac", "1", "-ar", "16000", "-f", "f32le", "-acodec", "pcm_f32le", "-"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| {
            if e.kind() == io::ErrorKind::NotFound {
                "ffmpeg wurde nicht gefunden. Bitte ffmpeg installieren.".into()
            } else {
                format!("ffmpeg: {e}")
            }
        })?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffmpeg konnte die Datei nicht lesen: {}", err.trim()));
    }
    if out.stdout.len() % 4 != 0 {
        return Err("ffmpeg lieferte unvollständige Audiodaten.".into());
    }
    let mut pcm = Vec::with_capacity(out.stdout.len() / 4);
    for chunk in out.stdout.chunks_exact(4) {
        pcm.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    if pcm.is_empty() {
        return Err("Die Datei enthält kein Audio.".into());
    }
    Ok(pcm)
}

fn join_words(words: &[Word]) -> String {
    let mut s = String::new();
    for w in words {
        if w.text == "\n" || w.text == "\n\n" {
            s.push_str(&w.text);
            continue;
        }
        if !s.is_empty() && !w.join && !s.ends_with('\n') {
            s.push(' ');
        }
        s.push_str(&w.text);
    }
    s
}

fn json_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if c.is_control() => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o
}

fn srt_time(t: f32) -> String {
    let ms = (t.max(0.0) * 1000.0).round() as u64;
    let h = ms / 3_600_000;
    let m = (ms / 60_000) % 60;
    let s = (ms / 1000) % 60;
    let milli = ms % 1000;
    format!("{h:02}:{m:02}:{s:02},{milli:03}")
}

fn to_srt(words: &[Word]) -> String {
    // Ein Untertitelblock pro Satz (Ende an . ? !) oder spätestens nach ~8 Sekunden.
    let mut cues: Vec<(f32, f32, String)> = Vec::new();
    let mut cur: Vec<&Word> = Vec::new();
    let flush = |cur: &mut Vec<&Word>, cues: &mut Vec<(f32, f32, String)>| {
        if cur.is_empty() {
            return;
        }
        let start = cur[0].start;
        let end = cur.last().unwrap().end.max(start + 0.4);
        let text = join_words(&cur.iter().map(|w| (*w).clone()).collect::<Vec<_>>());
        if !text.trim().is_empty() {
            cues.push((start, end, text));
        }
        cur.clear();
    };
    for w in words {
        if w.text == "\n" || w.text == "\n\n" {
            flush(&mut cur, &mut cues);
            continue;
        }
        cur.push(w);
        let dur = w.end - cur[0].start;
        let end_sentence = w.text.ends_with('.') || w.text.ends_with('?') || w.text.ends_with('!') || w.text.ends_with('。');
        if end_sentence || dur >= 8.0 {
            flush(&mut cur, &mut cues);
        }
    }
    flush(&mut cur, &mut cues);
    let mut out = String::new();
    for (i, (a, b, t)) in cues.iter().enumerate() {
        out.push_str(&format!("{}\n{} --> {}\n{}\n\n", i + 1, srt_time(*a), srt_time(*b), t.trim()));
    }
    out
}

fn transcribe(models: &Models, lang: &str, pcm: &[f32], beam: usize, hotwords: &str) -> Result<Vec<Word>, String> {
    let mut tr = Transcription::new(models, lang, beam).map_err(|e| e)?;
    if !hotwords.trim().is_empty() {
        tr.set_context(&[(hotwords, 1.3)], 0.0);
    }
    for chunk in pcm.chunks(SAMPLE_RATE * 5) {
        tr.push(chunk);
    }
    tr.finish();
    let mut words = Vec::new();
    for piece in tr {
        words.extend(piece);
    }
    Ok(words)
}

fn detect_lang(dir: &Path, pcm: &[f32], threads: usize, show_probs: bool) -> Result<String, String> {
    let lid_bytes = read_maybe_gz(dir, "tinylid.bin")?;
    let vad = read_maybe_gz(dir, "silero_vad.onnx")?;
    let mut lid = LidModel::from_bytes(&lid_bytes).map_err(|e| e.to_string())?;
    lid.set_vad(&vad).map_err(|e| e.to_string())?;
    lid.set_threads(threads);
    let candidates: Vec<&str> = LANG_MODEL.iter().map(|(c, _)| *c).collect();
    if show_probs {
        let speech = lid.speech(pcm).unwrap_or_else(|| pcm.to_vec());
        let probs = lid.predict(&speech, tinyasr::lid::Mode::Fast);
        let top = lid.top(&probs, 5);
        let line = top.iter().map(|(l, p)| format!("{} {:.0}%", if *l == "other" { "andere" } else { *l }, p * 100.0)).collect::<Vec<_>>().join(" · ");
        eprintln!("Sprachen: {line}");
    }
    match lid.detect(pcm, &candidates) {
        Some((lang, p)) if p >= 0.35 => {
            eprintln!("Erkannte Sprache: {lang} ({:.0}%)", p * 100.0);
            Ok(lang)
        }
        Some((lang, p)) => {
            eprintln!("Sprache unsicher ({lang}, {:.0}%). Es wird Deutsch verwendet.", p * 100.0);
            Ok("de".into())
        }
        None => {
            eprintln!("Keine Sprache erkannt. Es wird Deutsch verwendet.");
            Ok("de".into())
        }
    }
}

fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let args = parse_args();
    if args.list_langs {
        let mut codes: Vec<&str> = LANG_MODEL.iter().map(|(c, _)| *c).collect();
        codes.sort_unstable();
        codes.dedup();
        println!("{}", codes.join(" "));
        return Ok(());
    }
    let file = args.file.as_ref().unwrap();
    let dir = find_models_dir(args.models.as_deref())?;
    let threads = args.threads.unwrap_or_else(|| {
        std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).min(4)
    }).max(1);

    eprintln!("Lese {} …", file.display());
    let pcm = decode_audio(file)?;

    let mut lang_key = norm_lang(&args.lang);
    if args.probs && lang_key != "auto" {
        eprintln!("Hinweis: --probs gilt nur zusammen mit -l auto.");
    }
    if lang_key == "auto" {
        lang_key = canonical_lang(&detect_lang(&dir, &pcm, threads, args.probs)?);
    } else {
        lang_key = canonical_lang(&lang_key);
    }
    let mut model_file = model_for(&lang_key).ok_or_else(|| {
        format!("Unbekannte Sprache '{}'. Beispiele: de, en, fr, es, auto.", args.lang)
    })?;
    if args.pack.as_deref() == Some("en-fa") {
        if lang_key != "en" && lang_key != "fa" {
            return Err("--pack en-fa gilt nur für Englisch oder Persisch.".into());
        }
        model_file = "en-fa.tzf";
    } else if let Some(p) = args.pack.as_deref() {
        return Err(format!("Unbekanntes Paket '{p}'. Erlaubt: en-fa."));
    }

    eprintln!("Lade Modell für {} …", lang_key);
    let asr = read_maybe_gz(&dir, model_file)?;
    let vad = read_maybe_gz(&dir, "silero_vad.onnx")?;
    let para = read_maybe_gz(&dir, "tinypar.tpar").ok();

    let mut models = Models::load(tinyasr::Files { asr: &asr, vad: &vad }).map_err(|e| e.to_string())?;
    if let Some(p) = para.as_deref() {
        let _ = models.set_para(Some(p));
    }
    models.set_threads(threads);

    // Modellcode: exakter Treffer, sonst die übergebene Sprache (one_lang mappt Varianten).
    let langs = models.langs();
    let lang = langs
        .iter()
        .copied()
        .find(|c| canonical_lang(c) == lang_key || norm_lang(c) == lang_key)
        .or_else(|| {
            langs.iter().copied().find(|c| {
                norm_lang(c).split('-').next() == lang_key.split('-').next()
            })
        })
        .unwrap_or(lang_key.as_str());

    eprintln!("Erkenne {:.1} s Audio …", pcm.len() as f32 / SAMPLE_RATE as f32);
    let words = transcribe(&models, lang, &pcm, args.beam, &args.words)?;
    let text = join_words(&words);
    if text.trim().is_empty() {
        return Err("Kein Text erkannt. Prüfe die Sprache oder nutze -l auto.".into());
    }

    let mut stdout = io::stdout().lock();
    if args.json {
        write!(stdout, "{{\"language\":\"{}\",\"text\":\"{}\",\"words\":[", json_escape(lang), json_escape(&text))
            .map_err(|e| e.to_string())?;
        for (i, w) in words.iter().enumerate() {
            if i > 0 {
                write!(stdout, ",").map_err(|e| e.to_string())?;
            }
            write!(
                stdout,
                "{{\"text\":\"{}\",\"start\":{:.2},\"end\":{:.2}{}}}",
                json_escape(&w.text),
                w.start,
                w.end,
                if w.join { ",\"join\":true" } else { "" }
            )
            .map_err(|e| e.to_string())?;
        }
        writeln!(stdout, "]}}").map_err(|e| e.to_string())?;
    } else if args.srt {
        write!(stdout, "{}", to_srt(&words)).map_err(|e| e.to_string())?;
    } else {
        writeln!(stdout, "{text}").map_err(|e| e.to_string())?;
    }
    Ok(())
}
