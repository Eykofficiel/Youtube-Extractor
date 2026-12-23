// Youtube Extractor — CLI sans navigateur (Deno). Pensée pour être appelée par Claude Code, des scripts ou d'autres projets.
//   yt-extract transcript <url|id|playlist>...   transcription(s)
//   yt-extract playlist   <url>                  liste des vidéos d'une playlist / chaîne
//   yt-extract download   <url|id>...            téléchargement MP4 / MP3 (yt-dlp du dossier programme/)
// Même stratégies d'extraction que l'extension : get_panel -> get_transcript -> pistes de sous-titres.

const HELP = `Youtube Extractor (CLI) — transcriptions et téléchargements YouTube sans navigateur.

Usage :
  yt-extract transcript <url|id|playlist|chaîne>... [options]
  yt-extract playlist   <url playlist|chaîne> [--limit N] [--json]
  yt-extract download   <url|id>... [--audio] [--quality 1080|2160] [-o dossier] [--json]
  yt-extract <url|id>...                       (raccourci de « transcript »)

Options transcript :
  -l, --lang <code>        Langue préférée de la piste (fr, en, es...)
      --translate <code>   Traduction automatique YouTube vers cette langue (si la vidéo la propose)
  -f, --format <fmt>       text (défaut) | json | srt
  -t, --timestamps         [mm:ss] devant chaque ligne (format text)
      --no-header          Pas d'en-tête titre/auteur/lien (format text)
  -p, --paragraphs         Regroupe en paragraphes (~45 s)
  -o, --out <chemin>       Fichier (1 vidéo) ou dossier (plusieurs) au lieu de stdout
      --limit <N>          Nombre max de vidéos d'une playlist/chaîne (défaut 50)
      --list-langs         Liste les pistes de sous-titres disponibles
Options download :
      --audio              MP3 au lieu de MP4
      --quality <q>        1080 (défaut, H.264) ou 2160 (4K)
  -o, --out <dossier>      Dossier de destination (défaut : celui des réglages du programme)
Général :
      --json               Sortie JSON lisible par un programme (stdout), messages sur stderr
  -h, --help               Aide

Codes de sortie : 0 ok · 1 au moins une erreur (pas de sous-titres, vidéo privée...) · 2 usage.
Limites : playlists/chaînes = premiers éléments de la page (~100 / ~30), sans pagination.`;

interface Entry { start: number | null; text: string }
interface Result {
  id: string; title?: string; author?: string; url: string; lang?: string; source: string;
  translated?: boolean; entries: Entry[];
}
// deno-lint-ignore no-explicit-any
type J = any;

/* ----------------------------------------------------------------- utils */

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}
const clean = (s: unknown) =>
  decodeEntities(String(s ?? "")).replace(/[​‎‏]/g, "").replace(/ /g, " ")
    .replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();

function parseTs(str: unknown): number | null {
  if (str == null) return null;
  const parts = String(str).trim().replace(",", ".").split(":").map(Number);
  if (parts.some(Number.isNaN)) return null;
  return parts.reduce((a, n) => a * 60 + n, 0);
}

function extractJsonAfter(src: string, marker: string): J {
  const i = src.indexOf(marker);
  if (i < 0) return null;
  const start = src.indexOf("{", i + marker.length);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let j = start; j < src.length; j++) {
    const c = src[j];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) { try { return JSON.parse(src.slice(start, j + 1)); } catch { return null; } }
  }
  return null;
}

function findAll(obj: J, key: string, out: J[] = [], depth = 0): J[] {
  if (!obj || typeof obj !== "object" || depth > 60) return out;
  if (Array.isArray(obj)) { for (const v of obj) findAll(v, key, out, depth + 1); return out; }
  for (const k of Object.keys(obj)) { if (k === key) out.push(obj[k]); findAll(obj[k], key, out, depth + 1); }
  return out;
}

function dedupe(entries: Entry[]): Entry[] {
  const out: Entry[] = [];
  for (const e of entries) {
    if (!e.text) continue;
    if (out.length && out[out.length - 1].text === e.text) continue;
    out.push(e);
  }
  return out;
}

const runsText = (o: J): string =>
  !o ? "" : o.simpleText ?? (Array.isArray(o.runs) ? o.runs.map((r: J) => r.text).join("") : "");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
// Cookie de consentement : évite la page de consentement RGPD servie aux IP européennes.
const COOKIE = "CONSENT=YES+cb; SOCS=CAI";

function ytFetch(url: string, init: RequestInit = {}) {
  return fetch(url, { ...init, headers: { "User-Agent": UA, "Accept-Language": "fr,en;q=0.8", Cookie: COOKIE, ...(init.headers as object) } });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function parseVideoId(input: string): string | null {
  const s = input.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
    const u = new URL(/^https?:\/\//.test(s) ? s : "https://" + s);
    if (u.hostname === "youtu.be") return u.pathname.slice(1).split("/")[0] || null;
    const v = u.searchParams.get("v");
    if (v) return v;
    const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/);
    return m ? m[1] : null;
  } catch { return null; }
}

/* ------------------------------------------------- playlists et chaînes */

const CHANNEL_RE = /^\/(@[^/]+|c\/[^/]+|channel\/[^/]+|user\/[^/]+)(\/(videos|shorts|streams))?\/?$/;

export function isListUrl(input: string): boolean {
  try {
    const u = new URL(/^https?:\/\//.test(input) ? input : "https://" + input);
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return false;
    return (u.pathname === "/playlist" && !!u.searchParams.get("list")) || CHANNEL_RE.test(u.pathname);
  } catch { return false; }
}

export async function listVideos(input: string, limit: number): Promise<{ id: string; title: string }[]> {
  const u = new URL(/^https?:\/\//.test(input) ? input : "https://" + input);
  if (CHANNEL_RE.test(u.pathname) && !/\/(videos|shorts|streams)\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/$/, "") + "/videos";
  const html = await (await ytFetch(u.toString())).text();
  const data = extractJsonAfter(html, "ytInitialData = ");
  if (!data) throw new Error("Page de liste illisible (consentement/blocage réseau ?).");
  const out: { id: string; title: string }[] = [];
  const seen = new Set<string>();
  const add = (id: unknown, title: string) => {
    if (typeof id === "string" && /^[\w-]{11}$/.test(id) && !seen.has(id)) { seen.add(id); out.push({ id, title: clean(title) }); }
  };
  for (const k of ["playlistVideoRenderer", "videoRenderer", "gridVideoRenderer"]) {
    for (const v of findAll(data, k)) add(v?.videoId, runsText(v?.title));
  }
  for (const v of findAll(data, "lockupViewModel")) {
    if (v?.contentType === "LOCKUP_CONTENT_TYPE_VIDEO") add(v.contentId, v.metadata?.lockupMetadataViewModel?.title?.content ?? "");
  }
  for (const v of findAll(data, "reelItemRenderer")) add(v?.videoId, runsText(v?.headline));
  if (!out.length) throw new Error("Aucune vidéo trouvée dans cette liste.");
  return out.slice(0, limit);
}

/* ------------------------------------------------------------ stratégies */

interface Track { languageCode: string; vssId: string; kind?: string; baseUrl: string; name?: J; isTranslatable?: boolean }

const tracksOf = (player: J): Track[] => player?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
const trackLabel = (t: Track) => runsText(t.name) || t.languageCode;

function pickTrack(tracks: Track[], pref: string): Track | null {
  if (!tracks.length) return null;
  const lc = (t: Track) => t.languageCode.toLowerCase();
  if (pref) {
    const t = tracks.find((x) => lc(x) === pref && x.kind !== "asr") ||
      tracks.find((x) => lc(x).startsWith(pref) && x.kind !== "asr") ||
      tracks.find((x) => lc(x).startsWith(pref));
    if (t) return t;
  }
  const asr = tracks.find((t) => t.kind === "asr");
  return (asr && tracks.find((x) => x.kind !== "asr" && lc(x) === lc(asr))) || asr || tracks[0];
}

function panelParams(id: string, vss?: string): string {
  const enc = (s: string) => [...new TextEncoder().encode(s)];
  const inner = [0x0a, id.length, ...enc(id), 0x18, 0x01];
  if (vss) { const v = enc(vss); inner.push(0x32, v.length, ...v); }
  return btoa(String.fromCharCode(0xaa, 0x09, inner.length, ...inner));
}

async function viaPanel(id: string, html: string, tracks: Track[], pref: string, hl: string) {
  const ver = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] ?? "2.20261105.05.01";
  const pick = pickTrack(tracks, pref);
  const candidates: string[] = [];
  if (pick?.vssId) candidates.push(panelParams(id, pick.vssId));
  const fromPage = html.match(/"tag":"PAmodern_transcript_view"\},"globalConfiguration":\{"params":"([^"]+)"/)?.[1];
  if (fromPage) candidates.push(decodeURIComponent(fromPage));
  candidates.push(panelParams(id));
  for (const params of new Set(candidates)) {
    try {
      const r = await ytFetch("https://www.youtube.com/youtubei/v1/get_panel?prettyPrint=false", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          context: { client: { clientName: "WEB", clientVersion: ver, hl } },
          panelId: "PAmodern_transcript_view", params,
        }),
      });
      if (!r.ok) continue;
      const j = await r.json();
      const entries = dedupe(findAll(j, "timelineItemViewModel").flatMap((t: J) =>
        (t.contentItems ?? []).map((c: J) => c.transcriptSegmentViewModel).filter(Boolean)
          .map((sg: J) => ({ start: parseTs(sg.timestamp ?? t.timestamp), text: clean(sg.simpleText ?? runsText(sg.text)) }))));
      if (entries.length) return { entries, lang: pick ? trackLabel(pick) : undefined, source: "panel" };
    } catch { /* suivant */ }
  }
  throw new Error("panel indisponible");
}

async function viaInnertube(html: string, hl: string) {
  const params = html.match(/"getTranscriptEndpoint":\{"params":"([^"]+)"/)?.[1];
  if (!params) throw new Error("pas d'endpoint");
  const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  const ver = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] ?? "2.20251101.00.00";
  let context = extractJsonAfter(html, '"INNERTUBE_CONTEXT":');
  if (!context?.client) context = { client: { clientName: "WEB", clientVersion: ver } };
  context.client.hl = hl;
  const r = await ytFetch("https://www.youtube.com/youtubei/v1/get_transcript?prettyPrint=false" + (key ? "&key=" + key : ""), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Youtube-Client-Name": "1", "X-Youtube-Client-Version": ver },
    body: JSON.stringify({ context, params }),
  });
  if (!r.ok) throw new Error("http " + r.status);
  const j = await r.json();
  const entries = dedupe(findAll(j, "transcriptSegmentRenderer").map((sg: J) =>
    ({ start: Number(sg.startMs ?? 0) / 1000, text: clean(runsText(sg.snippet)) })));
  if (!entries.length) throw new Error("vide");
  const menu = findAll(j, "subMenuItems")[0];
  return { entries, lang: Array.isArray(menu) ? menu.find((m: J) => m.selected)?.title : undefined, source: "innertube" };
}

async function viaTracks(tracks: Track[], pref: string, translateTo = "") {
  const want = translateTo || pref;
  const pick = pickTrack(tracks, want);
  if (!pick) throw new Error("aucune piste");
  const lc = pick.languageCode.toLowerCase();
  const tlang = want && !lc.startsWith(want) && pick.isTranslatable ? want : null;
  let url = pick.baseUrl + "&fmt=json3" + (tlang ? "&tlang=" + encodeURIComponent(tlang) : "");
  if (url.startsWith("/")) url = "https://www.youtube.com" + url;
  const txt = await (await ytFetch(url)).text();
  if (!txt.trim()) throw new Error("piste vide");
  let entries: Entry[];
  if (txt.trim().startsWith("{")) {
    entries = (JSON.parse(txt).events ?? []).filter((e: J) => e.segs)
      .map((e: J) => ({ start: (e.tStartMs ?? 0) / 1000, text: clean(e.segs.map((s: J) => s.utf8 ?? "").join("")) }));
  } else {
    if (!/^(<\?xml|<transcript|<timedtext)/i.test(txt.trim())) throw new Error("réponse inattendue (limitation de YouTube)");
    entries = [...txt.matchAll(/<(?:text|p)\b([^>]*)>([\s\S]*?)<\/(?:text|p)>/g)].map((m) => {
      const st = m[1].match(/\bstart="([\d.]+)"/)?.[1];
      const t = m[1].match(/\bt="(\d+)"/)?.[1];
      return { start: st != null ? Number(st) : Number(t ?? 0) / 1000, text: clean(m[2].replace(/<[^>]+>/g, "")) };
    });
  }
  entries = dedupe(entries);
  if (!entries.length) throw new Error("piste vide");
  return { entries, lang: trackLabel(pick) + (tlang ? ` → ${tlang}` : ""), source: "tracks", translated: !!tlang || (!!translateTo && lc.startsWith(translateTo)) };
}

async function loadVideo(id: string, pref: string) {
  const hl = pref || "fr";
  const res = await ytFetch(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}&hl=${hl}`);
  const html = await res.text();
  const player = extractJsonAfter(html, "ytInitialPlayerResponse = ");
  return { html, player, hl };
}

export async function getTranscript(id: string, pref = "", translateTo = ""): Promise<Result> {
  const { html, player, hl } = await loadVideo(id, pref || translateTo);
  const vd = player?.videoDetails ?? {};
  const base = { id, title: vd.title, author: vd.author, url: `https://www.youtube.com/watch?v=${id}` };
  const tracks = tracksOf(player);
  const steps: (() => Promise<{ entries: Entry[]; lang?: string; source: string; translated?: boolean }>)[] = [
    () => viaPanel(id, html, tracks, pref, hl), () => viaInnertube(html, hl), () => viaTracks(tracks, pref),
  ];
  // Traduction demandée : la traduction officielle de YouTube passe par les pistes (tlang), on l'essaie en premier.
  if (translateTo) steps.unshift(() => viaTracks(tracks, pref, translateTo));
  for (const step of steps) {
    try { const r = await step(); if (r.entries.length) return { ...base, ...r }; } catch { /* suivante */ }
  }
  const status = player?.playabilityStatus?.status;
  if (!player) throw new Error("Page vidéo illisible (consentement/blocage réseau ?).");
  if (status && status !== "OK") throw new Error(`Vidéo indisponible (${status}${player.playabilityStatus.reason ? " : " + player.playabilityStatus.reason : ""}).`);
  const hasAny = html.includes("getTranscriptEndpoint") || html.includes("PAmodern_transcript_view") || tracks.length > 0;
  throw new Error(hasAny ? "Transcription introuvable. Réessayez dans un instant." : "Cette vidéo n'a pas de sous-titres.");
}

/* ------------------------------------------------------------ formatage */

function time(sec: number | null): string {
  const s = Math.max(0, Math.floor(sec ?? 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
}

function srtTime(sec: number): string {
  const ms = Math.round(sec * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

function paragraphs(entries: Entry[]): Entry[] {
  const out: Entry[] = [];
  let cur: Entry | null = null;
  for (const e of entries) {
    if (!cur) cur = { start: e.start, text: e.text };
    else cur.text += " " + e.text;
    const span = (e.start ?? 0) - (cur.start ?? 0);
    if (span >= 45 && /[.!?…]$/.test(e.text) || span >= 75) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}

interface Opts {
  cmd: string; lang: string; translate: string; format: string; timestamps: boolean; header: boolean; paragraphs: boolean;
  out?: string; listLangs: boolean; json: boolean; limit: number; audio: boolean; quality: string;
}

function format(r: Result, o: Opts): string {
  const entries = o.paragraphs ? paragraphs(r.entries) : r.entries;
  if (o.format === "json") return JSON.stringify({ ...r, entries }, null, 2);
  if (o.format === "srt") {
    return entries.map((e, i) => {
      const s = e.start ?? 0, end = entries[i + 1]?.start ?? s + 3;
      return `${i + 1}\n${srtTime(s)} --> ${srtTime(end)}\n${e.text}\n`;
    }).join("\n");
  }
  const lines = entries.map((e) => (o.timestamps ? `[${time(e.start)}] ` : "") + e.text);
  const head = o.header
    ? [`Titre : ${r.title ?? r.id}`, `Auteur : ${r.author ?? "?"}`, `Lien : ${r.url}`, r.lang ? `Langue : ${r.lang}` : "", ""].filter((l, i) => l || i === 4)
    : [];
  return [...head, ...lines.flatMap((l) => (o.paragraphs ? [l, ""] : [l]))].join("\n").trimEnd() + "\n";
}

/* -------------------------------------------------------------- download */

const HOME = import.meta.dirname ? import.meta.dirname.replace(/\\/g, "/") : ".";
const TOOLS = Deno.env.get("YTX_TOOLS") ?? `${HOME}/../programme/outils`;

function defaultDownloadDir(): string {
  try { return JSON.parse(Deno.readTextFileSync(`${HOME}/../programme/config.json`)).dossier ?? "."; } catch { return "."; }
}

let encoder: string | null = null;
/** Encodeur H.264 : carte graphique (NVIDIA, Intel, AMD) si disponible, sinon processeur rapide. */
async function h264Encoder(): Promise<string> {
  if (encoder) return encoder;
  const cands: [string, string][] = [
    ["h264_nvenc", "-c:v h264_nvenc -preset p5 -rc vbr -cq 23 -b:v 0"],
    ["h264_qsv", "-c:v h264_qsv -global_quality 24"],
    ["h264_amf", "-c:v h264_amf -quality balanced -rc cqp -qp_i 24 -qp_p 26"],
  ];
  for (const [name, args] of cands) {
    try {
      const r = await new Deno.Command(`${TOOLS}/ffmpeg.exe`, {
        args: ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=1280x720:d=0.2", "-pix_fmt", "yuv420p", "-c:v", name, "-f", "null", "-"],
        stdout: "null", stderr: "null",
      }).output();
      if (r.success) return (encoder = args);
    } catch { /* suivant */ }
  }
  return (encoder = "-c:v libx264 -preset ultrafast -crf 20");
}

async function downloadOne(id: string, o: Opts): Promise<{ id: string; ok: boolean; file?: string; error?: string }> {
  const exe = `${TOOLS}/yt-dlp.exe`;
  try { Deno.statSync(exe); } catch { return { id, ok: false, error: `yt-dlp introuvable (${exe}). Lancez INSTALLER.bat ou définissez YTX_TOOLS.` }; }
  const dir = o.out ?? defaultDownloadDir();
  const args = [
    "--no-playlist", "--windows-filenames", "--ignore-config", "--no-mtime", "--no-simulate", "--quiet", "--no-warnings",
    "-P", dir, "-o", o.quality === "2160" && !o.audio ? "%(title).170B [4K].%(ext)s" : "%(title).180B.%(ext)s",
    "--ffmpeg-location", TOOLS, "--js-runtimes", `deno:${TOOLS}/deno.exe`,
    "--print", "after_move:FICHIER:%(filepath)j",
  ];
  if (o.audio) args.push("-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0", "--embed-thumbnail", "--add-metadata");
  else {
    args.push("-f", o.quality === "2160"
      ? "bv*[height<=2160][vcodec~='^vp0?9']+ba[ext=m4a]/bv*[height<=2160]+ba[ext=m4a]/bv*[height<=2160]+ba/b"
      : "bv*[height<=1080][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
      ...(o.quality === "2160"
        // 4K = VP9/AV1 : on convertit en H.264 + AAC (lisible par Premiere Pro, etc.)
        ? ["--merge-output-format", "mkv", "--recode-video", "mp4", "--postprocessor-args",
          `VideoConvertor:${await h264Encoder()} -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart`]
        : ["--merge-output-format", "mp4"]));
  }
  args.push(`https://www.youtube.com/watch?v=${id}`);
  const env = { NO_COLOR: "1", PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", PATH: `${TOOLS};${Deno.env.get("PATH") ?? ""}` };
  const r = await new Deno.Command(exe, { args, env, stdout: "piped", stderr: "piped" }).output();
  const out = new TextDecoder().decode(r.stdout), err = new TextDecoder().decode(r.stderr);
  const m = out.match(/FICHIER:("(?:[^"\\]|\\.)*")/);
  if (r.success && m) return { id, ok: true, file: JSON.parse(m[1]) };
  return { id, ok: false, error: (err.trim().split("\n").filter(Boolean).pop() ?? "échec du téléchargement").replace(/^ERROR:\s*/, "") };
}

/* ------------------------------------------------------------------ main */

async function main() {
  const a = Deno.args;
  const usage = (msg: string): never => { console.error(msg + "\n\n" + HELP); Deno.exit(2); };
  const o: Opts = {
    cmd: "transcript", lang: "", translate: "", format: "text", timestamps: false, header: true, paragraphs: false,
    listLangs: false, json: false, limit: 50, audio: false, quality: "1080",
  };
  let i = 0;
  if (["transcript", "playlist", "download"].includes(a[0])) { o.cmd = a[0]; i = 1; }
  const inputs: string[] = [];
  const need = (k: number, n: string) => { if (k >= a.length) usage(`${n} attend une valeur`); return a[k]; };
  for (; i < a.length; i++) {
    const x = a[i];
    if (x === "-h" || x === "--help") { console.log(HELP); return; }
    else if (x === "-l" || x === "--lang") o.lang = need(++i, x).toLowerCase();
    else if (x === "--translate") o.translate = need(++i, x).toLowerCase();
    else if (x === "-f" || x === "--format") o.format = need(++i, x).toLowerCase();
    else if (x === "-t" || x === "--timestamps") o.timestamps = true;
    else if (x === "--no-header") o.header = false;
    else if (x === "-p" || x === "--paragraphs") o.paragraphs = true;
    else if (x === "-o" || x === "--out") o.out = need(++i, x);
    else if (x === "--list-langs") o.listLangs = true;
    else if (x === "--json") o.json = true;
    else if (x === "--limit") o.limit = Math.max(1, parseInt(need(++i, x), 10) || 50);
    else if (x === "--audio") o.audio = true;
    else if (x === "--quality") o.quality = need(++i, x);
    else if (x.startsWith("-") && x.length > 1) usage(`Option inconnue : ${x}`);
    else inputs.push(x);
  }
  if (!["text", "json", "srt"].includes(o.format)) usage(`Format inconnu : ${o.format}`);
  if (!["1080", "2160"].includes(o.quality)) usage(`Qualité inconnue : ${o.quality} (1080 ou 2160)`);
  if (!inputs.length) usage("Il manque l'URL ou l'identifiant.");
  if (o.json && o.cmd === "transcript") o.format = "json";

  let failed = 0;

  /* playlist : liste seulement */
  if (o.cmd === "playlist") {
    const all: { id: string; title: string; url: string }[] = [];
    for (const input of inputs) {
      try { for (const v of await listVideos(input, o.limit)) all.push({ ...v, url: `https://www.youtube.com/watch?v=${v.id}` }); }
      catch (e) { console.error(`✗ ${input} : ${(e as Error).message}`); failed++; }
    }
    console.log(o.json ? JSON.stringify(all, null, 2) : all.map((v) => `${v.id}\t${v.title}`).join("\n"));
    Deno.exit(failed ? 1 : 0);
  }

  // Expansion des playlists / chaînes en identifiants de vidéos
  const ids: string[] = [];
  for (const input of inputs) {
    if (isListUrl(input)) {
      try {
        const vids = await listVideos(input, o.limit);
        console.error(`↳ ${input} : ${vids.length} vidéo(s)`);
        ids.push(...vids.map((v) => v.id));
      } catch (e) { console.error(`✗ ${input} : ${(e as Error).message}`); failed++; }
    } else {
      const id = parseVideoId(input);
      if (id) ids.push(id); else { console.error(`✗ ${input} : URL/identifiant YouTube non reconnu`); failed++; }
    }
  }

  /* download */
  if (o.cmd === "download") {
    const results = [];
    for (const id of ids) {
      const r = await downloadOne(id, o);
      results.push(r);
      if (r.ok) console.error(`✓ ${id} → ${r.file}`); else { console.error(`✗ ${id} : ${r.error}`); failed++; }
    }
    if (o.json) console.log(JSON.stringify(results, null, 2));
    else console.log(results.filter((r) => r.ok).map((r) => r.file).join("\n"));
    Deno.exit(failed ? 1 : 0);
  }

  /* transcript */
  const chunks: string[] = [];
  const jsonOut: Result[] = [];
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    try {
      if (o.listLangs) {
        const { player } = await loadVideo(id, o.lang);
        const tr = tracksOf(player);
        if (!tr.length) throw new Error("Aucune piste de sous-titres.");
        chunks.push(tr.map((t) => `${t.languageCode}\t${t.kind === "asr" ? "auto" : "manuel"}\t${trackLabel(t)}${t.isTranslatable ? "\t(traduisible)" : ""}`).join("\n") + "\n");
        continue;
      }
      const r = await getTranscript(id, o.lang, o.translate);
      if (o.translate && !r.translated) console.error(`! ${id} : traduction YouTube indisponible, texte d'origine (${r.lang ?? "?"})`);
      jsonOut.push(r);
      const text = format(r, o);
      if (o.out && ids.length > 1) {
        await Deno.mkdir(o.out, { recursive: true });
        const ext = o.format === "text" ? "txt" : o.format;
        await Deno.writeTextFile(`${o.out}/${id}.${ext}`, text);
        console.error(`✓ ${id} → ${o.out}/${id}.${ext}`);
      } else chunks.push(text);
    } catch (e) {
      console.error(`✗ ${id} : ${(e as Error).message}`);
      failed++;
    }
    if (ids.length > 1 && k < ids.length - 1) await sleep(300);
  }
  if (o.json && !o.listLangs) {
    // JSON agrégé : un objet pour une vidéo, un tableau pour plusieurs
    const payload = jsonOut.length === 1 && ids.length === 1 ? jsonOut[0] : jsonOut;
    const out = JSON.stringify(payload, null, 2);
    if (o.out && ids.length === 1) { await Deno.writeTextFile(o.out, out); console.error(`✓ écrit dans ${o.out}`); }
    else if (!(o.out && ids.length > 1)) console.log(out);
  } else if (chunks.length) {
    const out = chunks.join("\n---\n\n");
    if (o.out && ids.length === 1) { await Deno.writeTextFile(o.out, out); console.error(`✓ écrit dans ${o.out}`); }
    else console.log(out.replace(/\n$/, ""));
  }
  Deno.exit(failed ? 1 : 0);
}

if (import.meta.main) await main();
