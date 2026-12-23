/* Eyko's Youtube Transcript — réglages et mise en forme partagés (popup + content script).
   Utilise `var` pour supporter une ré-injection sans erreur de redéclaration. */

var ETY_DEFAULT_PROMPT =
  "Voici la transcription d'une vidéo. Fais-en un résumé clair et structuré :\n" +
  "1. L'idée principale en une phrase\n" +
  "2. Les points clés sous forme de liste\n" +
  "3. Les chiffres, exemples ou citations importants\n" +
  "4. Une conclusion\n" +
  "Réponds en français.";

var ETY_DEFAULTS = {
  timestamps: true,   // inclure les horodatages
  title: true,        // afficher titre / auteur / lien
  spacing: false,     // ligne vide entre chaque ligne
  paragraph: false,   // regrouper en paragraphes
  aiPrompt: false,    // ajouter une invite de résumé IA
  aiPromptText: ETY_DEFAULT_PROMPT,
  download: true,     // afficher le bouton "Télécharger .txt"
  showTranscript: true, // section Transcription du panneau
  showDownload: true,   // section Téléchargement du panneau
  browserDownload: true, // les téléchargements passent par le navigateur (liste « Téléchargements »)
  autoShow: true,     // panneau automatique à côté de la vidéo
  theme: "auto",      // auto | light | dark
  translateTo: "",    // traduire automatiquement vers cette langue ("" = pas de traduction, ex : fr, en, es)
  lang: ""            // langue préférée (ex: "fr"), vide = langue d'origine
};

var ETY_PLATFORM_LABELS = {
  youtube: "YouTube",
  shorts: "YouTube Shorts",
  tiktok: "TikTok",
  instagram: "Instagram"
};

function etyLoadSettings() {
  return new Promise((resolve) => {
    try {
      chrome.storage.sync.get(ETY_DEFAULTS, (s) => resolve(Object.assign({}, ETY_DEFAULTS, s || {})));
    } catch (e) {
      resolve(Object.assign({}, ETY_DEFAULTS));
    }
  });
}

function etySaveSetting(key, value) {
  try { chrome.storage.sync.set({ [key]: value }); } catch (e) { /* contexte invalidé */ }
}

function etyTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function etyWordCount(data) {
  return (data.entries || []).reduce((n, e) => n + (e.text.match(/\S+/g) || []).length, 0);
}

function etyParagraphs(entries) {
  const paras = [];
  let cur = null;
  for (const e of entries) {
    if (!cur) { cur = { start: e.start, parts: [e.text] }; continue; }
    const last = cur.parts[cur.parts.length - 1];
    const elapsed = e.start != null && cur.start != null ? e.start - cur.start : 0;
    const sentenceEnd = /[.!?…»"]$/.test(last);
    if ((elapsed >= 30 && sentenceEnd) || elapsed >= 60) {
      paras.push(cur);
      cur = { start: e.start, parts: [e.text] };
    } else {
      cur.parts.push(e.text);
    }
  }
  if (cur) paras.push(cur);
  return paras;
}

/** Transforme les données brutes { title, author, url, entries:[{start,text}] } en texte. */
function etyFormat(data, s) {
  s = Object.assign({}, ETY_DEFAULTS, s || {});
  const out = [];

  if (s.aiPrompt && (s.aiPromptText || "").trim()) {
    out.push(s.aiPromptText.trim(), "", "---", "");
  }

  if (s.title) {
    if (data.title) out.push("Titre : " + data.title);
    if (data.author) out.push("Auteur : " + data.author);
    if (data.url) out.push("Lien : " + data.url);
    if (data.translated) out.push("Traduction : " + data.translated);
    if (data.title || data.author || data.url || data.translated) out.push("");
  }

  if (data.fallback) {
    out.push("[Aucune transcription disponible — voici la légende de la publication]", "");
  }

  const ts = (e) => (s.timestamps && e.start != null ? `[${etyTime(e.start)}] ` : "");
  let body;
  if (s.paragraph) {
    body = etyParagraphs(data.entries || [])
      .map((p) => ts(p) + p.parts.join(" "))
      .join("\n\n");
  } else {
    body = (data.entries || []).map((e) => ts(e) + e.text).join(s.spacing ? "\n\n" : "\n");
  }
  out.push(body);
  return out.join("\n").trim() + "\n";
}

function etyFilename(data) {
  const base = (data.title || `${data.platform || "video"}-${data.id || "transcript"}`)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "transcription";
  return `${base} - transcription.txt`;
}

function etyDownload(text, filename) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  (document.body || document.documentElement).appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function etyCopyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    (document.body || document.documentElement).appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  }
}

var ETY_LANG_NAMES = { fr: "français", en: "anglais", es: "espagnol", de: "allemand", it: "italien", pt: "portugais" };
