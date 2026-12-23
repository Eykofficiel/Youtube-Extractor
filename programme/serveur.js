// Téléchargeur YouTube — petit programme local qui fait le lien entre
// l'extension du navigateur et yt-dlp / FFmpeg.
// Il écoute uniquement sur 127.0.0.1 (ton PC), personne d'autre n'y a accès.

import { etatTraduction, lancerTraduction } from "./traducteur.js";
const PORT = 47823;
const VERSION = "1.4.0";
const WIN = Deno.build.os === "windows";
const SEP = WIN ? "\\" : "/";

function fileUrlToPath(u) {
  let p = decodeURIComponent(u.pathname);
  if (WIN) p = p.replace(/^\/([A-Za-z]:)/, "$1").replaceAll("/", "\\");
  return p.replace(/[\\/]+$/, "");
}
const join = (...parts) => parts.join(SEP);

const ICI = fileUrlToPath(new URL(".", import.meta.url));
const OUTILS = join(ICI, "outils");
const outil = (nom) => join(OUTILS, WIN ? `${nom}.exe` : nom);
const JOURNAL = join(ICI, "journal.txt");

// ---------- Journal (pour comprendre si quelque chose plante) ----------
try { Deno.writeTextFileSync(JOURNAL, ""); } catch { /* pas grave */ }
function log(...m) {
  const ligne = `[${new Date().toLocaleString("fr-FR")}] ${m.join(" ")}\n`;
  try { Deno.writeTextFileSync(JOURNAL, ligne, { append: true }); } catch { /* pas grave */ }
}

// ---------- Dossier de destination (modifiable depuis l'extension) ----------
const CONFIG = join(ICI, "config.json");
function lireConfig() {
  try { return JSON.parse(Deno.readTextFileSync(CONFIG).replace(/^\uFEFF/, "")); } catch { return {}; }
}
function ecrireConfig(cfg) {
  Deno.writeTextFileSync(CONFIG, JSON.stringify(cfg, null, 2));
}
function dossierParDefaut() {
  const maison = Deno.env.get("USERPROFILE") || Deno.env.get("HOME") || ICI;
  return join(maison, "Downloads");
}
let DEST = lireConfig().dossier || dossierParDefaut();
// Option « demander où enregistrer chaque fichier » (réglable depuis l'extension)
let DEMANDER = lireConfig().demander === true;
// Les vidéos et les sons sont rangés directement dans le dossier, sans sous-dossier
function creerDossier() {
  try { Deno.mkdirSync(DEST, { recursive: true }); } catch (e) { log("Impossible de créer", DEST, e.message); }
}
creerDossier();

// ---------- Mise à jour automatique de yt-dlp au démarrage ----------
// YouTube change souvent son site : garder yt-dlp à jour évite 90 % des pannes.
let versionYtdlp = "";
const miseAJour = (async () => {
  try {
    const r = await new Deno.Command(outil("yt-dlp"), { args: ["-U"], stdout: "piped", stderr: "piped" }).output();
    log("Mise à jour yt-dlp :", new TextDecoder().decode(r.stdout).trim().split("\n").pop() || "ok");
  } catch (e) {
    log("Mise à jour yt-dlp impossible :", e.message);
  }
  try {
    const v = await new Deno.Command(outil("yt-dlp"), { args: ["--version"], stdout: "piped", stderr: "null" }).output();
    versionYtdlp = new TextDecoder().decode(v.stdout).trim();
  } catch { /* pas grave */ }
})();

// ---------- Vérification de l'adresse de la vidéo ----------
// Renvoie { plateforme, id, url } (l'adresse « propre » donnée à yt-dlp), ou null si on ne la gère pas.
function infoVideo(adresse) {
  let u;
  try { u = new URL(adresse); } catch { return null; }
  const hote = u.hostname.replace(/^www\.|^m\.|^music\./, "");

  if (hote === "youtu.be" || hote === "youtube.com" || hote === "youtube-nocookie.com") {
    let id = null;
    if (hote === "youtu.be") id = u.pathname.slice(1);
    else if (u.pathname === "/watch") id = u.searchParams.get("v");
    else {
      const m = u.pathname.match(/^\/(?:shorts|live|embed)\/([^/?#]+)/);
      if (m) id = m[1];
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id)
      ? { plateforme: "youtube", id, url: `https://www.youtube.com/watch?v=${id}` }
      : null;
  }

  if (hote === "tiktok.com") {
    const m = u.pathname.match(/^\/@([\w.-]*)\/video\/(\d{8,25})/);
    return m ? { plateforme: "tiktok", id: m[2], url: `https://www.tiktok.com/@${m[1]}/video/${m[2]}` } : null;
  }

  if (hote === "instagram.com") {
    // /reel/CODE, /reels/CODE, /p/CODE, /tv/CODE (avec ou sans /nom-du-compte/ devant)
    const m = u.pathname.match(/^\/(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]{5,40})/);
    if (!m || m[2] === "audio") return null;
    const genre = m[1] === "p" ? "p" : m[1] === "tv" ? "tv" : "reel";
    return { plateforme: "instagram", id: m[2], url: `https://www.instagram.com/${genre}/${m[2]}/` };
  }

  return null;
}

// Cookies de la session Instagram envoyés par l'extension (lecture seule, fichier temporaire supprimé à la fin)
function cookiesInstagram(liste) {
  if (!Array.isArray(liste)) return [];
  const propre = (s) => String(s ?? "").replace(/[\t\r\n]/g, "");
  return liste
    .filter((c) => c && typeof c.name === "string" && typeof c.domain === "string" && /(^|\.)instagram\.com$/.test(c.domain.replace(/^\./, "")))
    .slice(0, 100)
    .map((c) => {
      const domaine = propre(c.domain);
      const expire = Number.isFinite(c.expirationDate) ? Math.floor(c.expirationDate) : 0;
      return [(c.httpOnly ? "#HttpOnly_" : "") + domaine, domaine.startsWith(".") ? "TRUE" : "FALSE",
        propre(c.path || "/"), c.secure ? "TRUE" : "FALSE", expire, propre(c.name), propre(c.value)].join("\t");
    });
}
// yt-dlp nous envoie les noms en JSON « \u00e9 » : aucun souci d'accents ou de symboles
function lireJson(texte) {
  try { return JSON.parse(texte); } catch { return texte; }
}

// ---------- Téléchargements en cours ----------
const taches = new Map();
let compteur = 0;

function traduireErreur(texte) {
  const t = texte.toLowerCase();
  if (t.includes("sign in to confirm your age") || t.includes("age-restricted")) return "Vidéo avec restriction d'âge : YouTube bloque le téléchargement.";
  if (t.includes("sign in to confirm") || t.includes("not a bot")) return "YouTube demande une vérification anti-robot. Réessaie dans quelques minutes.";
  if (t.includes("private video")) return "Cette vidéo est privée.";
  if (t.includes("members-only") || t.includes("join this channel")) return "Vidéo réservée aux membres de la chaîne.";
  if (t.includes("live event will begin") || t.includes("is not currently live") || t.includes("premieres in")) return "Le live ou la première n'a pas encore commencé.";
  if (t.includes("video unavailable") || t.includes("not available")) return "Vidéo indisponible (supprimée ou bloquée dans ton pays).";
  if (/instagram/.test(t) && /login|log in|cookies|empty media response|rate-limit|not accessible/.test(t)) {
    return "Instagram refuse l'accès. Connecte-toi à Instagram dans ton navigateur (la vidéo est peut-être privée) puis réessaie.";
  }
  if (/tiktok/.test(t) && /ip address is blocked|unable to extract|login|private/.test(t)) {
    return "TikTok refuse ce téléchargement (vidéo privée, supprimée ou bloquée). Réessaie plus tard.";
  }
  if (t.includes("no space left")) return "Plus de place sur le disque.";
  if (t.includes("ffmpeg")) return "Problème avec FFmpeg : relance INSTALLER.bat.";
  return "Le téléchargement a échoué. Réessaie, et si ça recommence relance INSTALLER.bat (ça met tout à jour).";
}

function nettoyer() {
  const limite = Date.now() - 6 * 3600 * 1000;
  for (const [id, t] of taches) if (t.fin && t.fin < limite) taches.delete(id);
}

function publique(t) {
  return {
    id: t.id, type: t.type, plateforme: t.plateforme, video: t.video, titre: t.titre, etat: t.etat,
    qualite: t.qualite, pourcent: Math.round(t.pourcent), fichier: t.fichier ? t.fichier.split(/[\\/]/).pop() : null,
    erreur: t.erreur, debut: t.debut, essai: t.essai || 1, navigateur: !!t.navigateur, livre: !!t.livre,
  };
}

async function lancer(t) {
  t.dossier = DEST;
  if (t.navigateur) {
    // Le navigateur récupère ensuite le fichier (liste de ses téléchargements, fenêtre « Enregistrer sous » si demandée)
    t.dossier = DOSSIER_TEMP;
    try { Deno.mkdirSync(DOSSIER_TEMP, { recursive: true }); } catch { /* pas grave */ }
  } else if (t.demander) {
    // Une fenêtre de l'explorateur s'ouvre pour choisir où ranger ce fichier
    t.etat = "choix";
    const choisi = await demanderDossier(DEST);
    if (!choisi) {
      log("Destination non choisie, téléchargement annulé", t.type, t.video);
      t.etat = "erreur";
      t.erreur = "Téléchargement annulé : aucun dossier choisi.";
      t.cookies = null;
      t.fin = Date.now();
      return;
    }
    t.dossier = choisi;
    dernierChoix = choisi;
  }
  t.etat = "preparation";
  await miseAJour;

  const youtube = t.plateforme === "youtube";
  const args = [
    "--no-playlist", "--newline", "--progress", "--no-simulate", "--windows-filenames",
    "--ignore-config", "--no-mtime",
    "-P", t.dossier,
    // TikTok / Instagram : les titres sont courts ou identiques ("Video by ..."), on ajoute l'identifiant
    "-o", !youtube ? "%(title).150B [%(id)s].%(ext)s" : t.qualite === "2160" ? "%(title).170B [4K].%(ext)s" : "%(title).180B.%(ext)s",
    "--ffmpeg-location", OUTILS,
    "--js-runtimes", `deno:${outil("deno")}`,
    "--print", "before_dl:INFO:%(format_id)s",
    "--print", "before_dl:TITRE:%(title)j",
    "--print", "after_move:FICHIER:%(filepath)j",
    "--progress-template",
    "download:PROG %(info.format_id)s %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s",
  ];
  if (t.type === "mp3") {
    args.push("-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0", "--embed-thumbnail", "--add-metadata");
  } else if (!youtube) {
    // Une seule qualité proposée : on prend la meilleure en H.264 (se lit partout) si elle existe
    args.push("-f", "bv*[vcodec^=avc1]+ba/b[vcodec^=avc1]/bv*+ba/b", "--merge-output-format", "mp4");
  } else {
    const formats = t.qualite === "2160"
      // 4K : YouTube ne la propose qu'en VP9 ou AV1 (converti ensuite en H.264, voir plus bas).
      ? "bv*[height<=2160][vcodec~='^vp0?9']+ba[ext=m4a]/bv*[height<=2160]+ba[ext=m4a]/bv*[height<=2160]+ba/b"
      // 1080p : H.264 + AAC en priorité, ça se lit partout (Windows, montage vidéo, téléphone).
      : "bv*[height<=1080][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b";
    if (t.qualite === "2160") {
      // La 4K de YouTube n'existe qu'en VP9/AV1, que Premiere Pro et d'autres logiciels ne lisent pas :
      // on fusionne en MKV puis on convertit en MP4 H.264 + AAC (plus long, mais lisible partout).
      args.push("-f", formats, "--merge-output-format", "mkv", "--recode-video", "mp4",
        "--postprocessor-args", `VideoConvertor:${await encodeurH264()} -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart`);
    } else {
      args.push("-f", formats, "--merge-output-format", "mp4");
    }
  }

  // Instagram demande presque toujours d'être connecté : on utilise la session ouverte dans le navigateur
  let fichierCookies = null;
  if (t.plateforme === "instagram" && t.cookies && t.cookies.length) {
    try {
      fichierCookies = Deno.makeTempFileSync({ prefix: "tyt-cookies-", suffix: ".txt" });
      Deno.writeTextFileSync(fichierCookies, "# Netscape HTTP Cookie File\n" + t.cookies.join("\n") + "\n");
      args.push("--cookies", fichierCookies);
    } catch (e) {
      log("Cookies Instagram non préparés :", e.message);
      fichierCookies = null;
    }
  }
  t.cookies = null;
  args.push(t.url);

  const env = { NO_COLOR: "1", PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" };
  env.PATH = OUTILS + (WIN ? ";" : ":") + (Deno.env.get("PATH") || "");

  // YouTube coupe parfois une connexion ou refuse une requête au hasard :
  // on réessaie tout seul jusqu'à 3 fois avant d'afficher une erreur.
  const ESSAIS = 3;
  for (let essai = 1; essai <= ESSAIS; essai++) {
    if (essai > 1) {
      t.etat = "preparation";
      t.pourcent = 0;
      t.essai = essai;
      await new Promise((r) => setTimeout(r, 2000 * essai));
    }
    const r = await unEssai(t, args, env);
    if (r.ok) {
      t.etat = "termine";
      t.pourcent = 100;
      log("OK", t.type, t.video, essai > 1 ? `(essai ${essai})` : "", t.fichier || "");
      break;
    }
    log(`ERREUR essai ${essai}/${ESSAIS}`, t.type, t.video, "\n    " + (r.details.join("\n    ") || "(aucun détail)"));
    if (essai === ESSAIS || r.definitif) {
      t.etat = "erreur";
      t.erreur = r.message;
      break;
    }
  }
  if (fichierCookies) { try { Deno.removeSync(fichierCookies); } catch { /* pas grave */ } }
  t.fin = Date.now();
}

// Encodeur H.264 pour convertir la 4K (VP9/AV1) : carte graphique si possible (NVIDIA, Intel, AMD), bien plus rapide que le processeur.
let encodeurChoisi = null;
async function encodeurH264() {
  if (encodeurChoisi) return encodeurChoisi;
  const candidats = [
    ["h264_nvenc", "-c:v h264_nvenc -preset p5 -rc vbr -cq 23 -b:v 0"],
    ["h264_qsv", "-c:v h264_qsv -global_quality 24"],
    ["h264_amf", "-c:v h264_amf -quality balanced -rc cqp -qp_i 24 -qp_p 26"],
  ];
  for (const [nom, args] of candidats) {
    try {
      const r = await new Deno.Command(outil("ffmpeg"), {
        args: ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=1280x720:d=0.2", "-pix_fmt", "yuv420p", "-c:v", nom, "-f", "null", "-"],
        stdout: "null", stderr: "null",
      }).output();
      if (r.success) { log("Encodeur 4K :", nom, "(carte graphique)"); return (encodeurChoisi = args); }
    } catch { /* suivant */ }
  }
  log("Encodeur 4K : libx264 (processeur)");
  return (encodeurChoisi = "-c:v libx264 -preset ultrafast -crf 20");
}

// Erreurs pour lesquelles ça ne sert à rien de réessayer
const DEFINITIF = /private video|sign in to confirm your age|age-restricted|members-only|join this channel|live event will begin|premieres in|is not currently live|no space left|introuvable|empty media response|login required/i;

async function unEssai(t, args, env) {
  let parties = ["?"];
  let poids = [0.95];
  const vues = [];
  const erreurs = [];
  const derniers = []; // dernières lignes utiles, pour le journal

  const traiterLigne = (brute) => {
    // deno-lint-ignore no-control-regex
    const ligne = brute.replace(/\x1b\[[0-9;]*m/g, "").trim();
    if (!ligne) return;
    if (ligne.startsWith("INFO:")) {
      parties = ligne.slice(5).split("+");
      poids = parties.length > 1 ? [0.82, 0.13] : [t.type === "mp3" ? 0.88 : 0.95];
      t.etat = "telechargement";
    } else if (ligne.startsWith("TITRE:")) {
      t.titre = lireJson(ligne.slice(6));
    } else if (ligne.startsWith("FICHIER:")) {
      t.fichier = lireJson(ligne.slice(8));
    } else if (ligne.startsWith("PROG ")) {
      const [, fmt, fait, total, estime] = ligne.split(" ");
      const tot = Number(total) || Number(estime);
      if (!tot) return;
      if (!vues.includes(fmt)) vues.push(fmt);
      let idx = parties.indexOf(fmt);
      if (idx < 0) idx = Math.min(vues.indexOf(fmt), poids.length - 1);
      const avant = poids.slice(0, idx).reduce((a, b) => a + b, 0);
      const frac = Math.min(1, Number(fait) / tot);
      t.etat = "telechargement";
      t.pourcent = Math.max(t.pourcent, (avant + poids[idx] * frac) * 100);
      if (idx === poids.length - 1 && frac >= 1) t.etat = "finalisation";
    } else {
      if (/^ERROR:/i.test(ligne)) erreurs.push(ligne);
      derniers.push(ligne);
      if (derniers.length > 8) derniers.shift();
    }
  };

  const lire = async (flux) => {
    const dec = new TextDecoderStream("utf-8");
    let reste = "";
    for await (const morceau of flux.pipeThrough(dec)) {
      const lignes = (reste + morceau).split(/\r?\n|\r/);
      reste = lignes.pop();
      lignes.forEach(traiterLigne);
    }
    if (reste) traiterLigne(reste);
  };

  try {
    const proc = new Deno.Command(outil("yt-dlp"), {
      args, env, stdout: "piped", stderr: "piped", stdin: "null",
    }).spawn();
    if (t.etat === "preparation") t.etat = "analyse";
    const [statut] = await Promise.all([proc.status, lire(proc.stdout), lire(proc.stderr)]);
    if (statut.success) return { ok: true };
    const texte = erreurs.join(" ") || derniers.join(" ");
    return {
      ok: false,
      definitif: DEFINITIF.test(texte),
      message: traduireErreur(texte),
      details: derniers.length ? derniers : [`code de sortie ${statut.code}`],
    };
  } catch (e) {
    const introuvable = e instanceof Deno.errors.NotFound;
    return {
      ok: false,
      definitif: introuvable,
      message: introuvable ? "yt-dlp est introuvable : double-clique sur INSTALLER.bat." : "Erreur inattendue : " + e.message,
      details: [e.message],
    };
  }
}

// ---------- Ouvrir l'explorateur ----------
async function existe(chemin) {
  try { await Deno.stat(chemin); return true; } catch { return false; }
}

// Si jamais le chemin exact est introuvable, on prend le fichier le plus récent du bon dossier.
async function plusRecent(dossier, depuis) {
  let meilleur = null;
  try {
    for await (const e of Deno.readDir(dossier)) {
      if (!e.isFile || /\.(part|ytdl|temp)$/i.test(e.name)) continue;
      const chemin = join(dossier, e.name);
      const info = await Deno.stat(chemin);
      const date = info.mtime ? info.mtime.getTime() : 0;
      if (date >= depuis && (!meilleur || date > meilleur.date)) meilleur = { chemin, date };
    }
  } catch { /* dossier absent */ }
  return meilleur && meilleur.chemin;
}

async function ouvrir(t) {
  let fichier = null;
  let dossier = DEST;
  if (t) {
    dossier = t.dossier || DEST;
    if (t.fichier && await existe(t.fichier)) fichier = t.fichier;
    else fichier = await plusRecent(dossier, t.debut - 5000);
  }
  try {
    if (WIN) {
      const arg = fichier ? `/select,"${fichier}"` : `"${dossier}"`;
      await new Deno.Command("explorer.exe", { args: [arg], windowsRawArguments: true }).output();
    } else {
      await new Deno.Command("xdg-open", { args: [dossier] }).output();
    }
  } catch (e) {
    log("Ouverture impossible :", e.message);
  }
}

// ---------- Fenêtre « choisir un dossier » (explorateur Windows) ----------
let choixEnCours = false;
const enCours = () => [...taches.values()].some((t) => !t.fin);
let dernierChoix = null;

// Ouvre la fenêtre et renvoie le dossier choisi, ou null si l'utilisateur annule
async function fenetreDossier(depart, description) {
  try {
    const r = await new Deno.Command("powershell.exe", {
      args: ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden",
        "-File", join(ICI, "choisir-dossier.ps1"), "-Depart", depart, "-Description", description],
      stdout: "piped", stderr: "piped",
    }).output();
    const m = new TextDecoder().decode(r.stdout).match(/DOSSIER:([A-Za-z0-9+/=]+)/);
    if (!m) return null;
    let dossier = new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))).replace(/[\\/]+$/, "");
    if (/^[A-Za-z]:$/.test(dossier)) dossier += SEP;
    return dossier;
  } catch (e) {
    log("Fenêtre de choix impossible :", e.message);
    return null;
  }
}

// Une seule fenêtre à la fois, même si plusieurs téléchargements sont lancés d'un coup
let filePourChoix = Promise.resolve();
function demanderDossier(depart) {
  const suite = filePourChoix.then(() =>
    fenetreDossier(dernierChoix || depart, "Où enregistrer ce fichier ?")
  );
  filePourChoix = suite.catch(() => {});
  return suite;
}

// ---------- Changer le dossier des téléchargements ----------
async function choisirDossier() {
  choixEnCours = true;
  try {
    const nouveau = await fenetreDossier(DEST, "Où ranger les vidéos et les sons téléchargés ?");
    if (!nouveau) { log("Changement de dossier annulé."); return; }
    if (nouveau.toLowerCase() === DEST.toLowerCase()) return;
    DEST = nouveau;
    dernierChoix = null;
    creerDossier();
    const cfg = lireConfig(); cfg.dossier = DEST; ecrireConfig(cfg);
    log("Nouveau dossier :", DEST);
    await ouvrir(null);
  } catch (e) {
    log("Changement de dossier impossible :", e.message);
  } finally {
    choixEnCours = false;
  }
}

// ---------- Livraison au navigateur ----------
// Les fichiers sont d'abord créés dans programme/temp, puis le navigateur les télécharge depuis ce programme
// (ils apparaissent ainsi dans sa liste de téléchargements) et l'extension demande ensuite leur suppression.
const DOSSIER_TEMP = join(ICI, "temp");
function viderTemp() {
  try {
    const limite = Date.now() - 24 * 3600 * 1000;
    for (const e of Deno.readDirSync(DOSSIER_TEMP)) {
      const f = join(DOSSIER_TEMP, e.name);
      try { if (Deno.statSync(f).mtime.getTime() < limite) Deno.removeSync(f, { recursive: true }); } catch { /* pas grave */ }
    }
  } catch { /* dossier absent */ }
}
viderTemp();
const dansTemp = (f) => !!f && f.toLowerCase().startsWith(DOSSIER_TEMP.toLowerCase() + SEP);
const TYPES = { mp4: "video/mp4", mp3: "audio/mpeg" };

// ---------- Mise à jour de yt-dlp, FFmpeg et Deno ----------
const FICHIER_MAJ = join(ICI, "maj.json");
function etatMaj() {
  try { return JSON.parse(Deno.readTextFileSync(FICHIER_MAJ).replace(/^\uFEFF/, "")); } catch { return null; }
}

// ---------- Serveur HTTP ----------
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

async function gerer(req) {
  const url = new URL(req.url);
  const hote = (req.headers.get("host") || "").toLowerCase();
  if (hote !== `127.0.0.1:${PORT}` && hote !== `localhost:${PORT}`) return json({ ok: false }, 403);

  if (req.method === "GET" && url.pathname === "/ping") {
    return json({ ok: true, version: VERSION, dossier: DEST, ytdlp: versionYtdlp, maj: etatMaj(), windows: WIN, demander: DEMANDER });
  }

  if (req.method === "GET" && url.pathname === "/taches") {
    nettoyer();
    return json({ ok: true, taches: [...taches.values()].map(publique).sort((a, b) => b.debut - a.debut).slice(0, 15) });
  }
  if (req.method === "GET" && url.pathname === "/statut") {
    const t = taches.get(url.searchParams.get("id"));
    return t ? json({ ok: true, tache: publique(t) }) : json({ ok: false, erreur: "Inconnu" }, 404);
  }

  // Fichier prêt à être récupéré par le navigateur : il faut le jeton secret donné seulement à l'extension
  if (req.method === "GET" && url.pathname === "/fichier") {
    const t = taches.get(url.searchParams.get("id") || "");
    if (!t || !t.jeton || url.searchParams.get("jeton") !== t.jeton || !t.livre || !dansTemp(t.fichier)) return json({ ok: false }, 403);
    try {
      const f = await Deno.open(t.fichier, { read: true });
      const taille = (await f.stat()).size;
      const nom = t.fichier.split(/[\\/]/).pop();
      return new Response(f.readable, {
        headers: {
          "content-type": TYPES[t.type] || "application/octet-stream",
          "content-length": String(taille),
          "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(nom),
          "cache-control": "no-store",
        },
      });
    } catch { return json({ ok: false, erreur: "Fichier introuvable" }, 404); }
  }

  if (req.method !== "POST") return json({ ok: false }, 404);

  // Les actions doivent venir de l'extension, jamais d'un site web.
  const origine = req.headers.get("origin") || "";
  if (!/^[a-z-]*extension:\/\/[a-p]{32}$/.test(origine)) return json({ ok: false, erreur: "Accès refusé" }, 403);
  let corps = {};
  try { corps = await req.json(); } catch { /* vide */ }

  // Traduction locale des transcriptions (le texte ne quitte pas ce PC)
  if (url.pathname === "/traduire") return json(await lancerTraduction(corps));
  if (url.pathname === "/traduction") return json(etatTraduction(String(corps.id || "")));

  if (url.pathname === "/telecharger") {
    const info = infoVideo(String(corps.url || ""));
    const type = corps.type === "mp3" ? "mp3" : "mp4";
    if (!info) return json({ ok: false, erreur: "Ce n'est pas une vidéo YouTube, TikTok ou Instagram." }, 400);
    const video = info.id;
    // Le choix 1080p / 4K n'existe que sur YouTube
    const qualite = type === "mp4" && info.plateforme === "youtube" ? (corps.qualite === "2160" ? "2160" : "1080") : null;
    const enCours = [...taches.values()].find((t) => t.video === video && t.type === type && t.qualite === qualite && !t.fin);
    if (enCours) return json({ ok: true, tache: publique(enCours) });
    const t = {
      id: String(++compteur), type, qualite, plateforme: info.plateforme, url: info.url, video,
      titre: String(corps.titre || "").slice(0, 300), etat: "attente", pourcent: 0, fichier: null, erreur: null,
      debut: Date.now(), fin: 0, navigateur: corps.navigateur === true, jeton: crypto.randomUUID(), livre: false,
      demander: DEMANDER && WIN && corps.navigateur !== true,
      cookies: info.plateforme === "instagram" ? cookiesInstagram(corps.cookies) : [],
    };
    taches.set(t.id, t);
    log("Demande", info.plateforme, type, qualite || "", video, t.cookies.length ? `(session : ${t.cookies.length} cookies)` : "");
    lancer(t);
    return json({ ok: true, tache: publique(t) });
  }

  // L'extension va faire télécharger le fichier par le navigateur : on lui donne le jeton (une seule fois)
  if (url.pathname === "/livrer") {
    const t = taches.get(String(corps.id || ""));
    if (!t || !t.navigateur || t.etat !== "termine" || t.livre || !dansTemp(t.fichier) || !(await existe(t.fichier))) return json({ ok: false, deja: !!(t && t.livre) });
    t.livre = true;
    return json({ ok: true, jeton: t.jeton, nom: t.fichier.split(/[\\/]/).pop() });
  }

  // Le navigateur a fini : on supprime la copie temporaire
  if (url.pathname === "/nettoyer") {
    const t = taches.get(String(corps.id || ""));
    if (t && t.navigateur && dansTemp(t.fichier)) { try { Deno.removeSync(t.fichier); } catch { /* déjà supprimé */ } }
    return json({ ok: true });
  }

  if (url.pathname === "/demander") {
    if (!WIN) return json({ ok: false, erreur: "Disponible seulement sur Windows." });
    DEMANDER = corps.actif === true;
    const cfg = lireConfig(); cfg.demander = DEMANDER; ecrireConfig(cfg);
    log("Choisir la destination à chaque téléchargement :", DEMANDER ? "oui" : "non");
    return json({ ok: true, demander: DEMANDER });
  }

  if (url.pathname === "/dossier") {
    if (!WIN) return json({ ok: false, erreur: "Disponible seulement sur Windows." });
    if (enCours()) return json({ ok: false, erreur: "Attends la fin des téléchargements en cours." });
    if (!choixEnCours) choisirDossier();
    return json({ ok: true });
  }

  if (url.pathname === "/maj") {
    if (!WIN) return json({ ok: false, erreur: "Disponible seulement sur Windows." });
    if (enCours()) return json({ ok: false, erreur: "Attends la fin des téléchargements en cours." });
    const m = etatMaj();
    if (m && m.etat === "en cours" && Date.now() - (m.date || 0) < 10 * 60 * 1000) return json({ ok: true });
    Deno.writeTextFileSync(FICHIER_MAJ, JSON.stringify({ etat: "en cours", date: Date.now() }));
    log("Mise à jour demandée depuis l'extension");
    new Deno.Command("wscript.exe", { args: [join(ICI, "maj-cachee.vbs")] }).spawn();
    return json({ ok: true });
  }

  if (url.pathname === "/ouvrir") {
    const t = taches.get(String(corps.id || ""));
    await ouvrir(t || null);
    return json({ ok: true });
  }

  return json({ ok: false }, 404);
}

try {
  Deno.serve({
    hostname: "127.0.0.1",
    port: PORT,
    onListen: () => log(`Programme lancé (v${VERSION}) — téléchargements dans : ${DEST}`),
    onError: (e) => { log("Erreur serveur :", e.message); return json({ ok: false }, 500); },
  }, gerer);
} catch (e) {
  if (e instanceof Deno.errors.AddrInUse) {
    log("Le programme tourne déjà, rien à faire.");
    Deno.exit(0);
  }
  log("Impossible de démarrer :", e.message);
  Deno.exit(1);
}
