/* Youtube Extractor — service worker.
   - Lit les sous-titres hébergés sur des CDN (TikTok, Instagram) que le content script ne peut pas lire (CORS).
   - Fait le lien avec le petit programme de téléchargement installé sur le PC (127.0.0.1:47823).
   - Gère les raccourcis clavier (Alt+Maj+T copier, Alt+Maj+D télécharger). */

const API = "http://127.0.0.1:47823";

const ALLOWED = [
  /^https:\/\/([\w-]+\.)*tiktokcdn(-us|-eu)?\.com\//,
  /^https:\/\/([\w-]+\.)*tiktokv\.(com|us|eu)\//,
  /^https:\/\/([\w-]+\.)*ibytedtos\.com\//,
  /^https:\/\/([\w-]+\.)*byteoversea\.com\//,
  /^https:\/\/([\w-]+\.)*tiktok\.com\//,
  /^https:\/\/([\w-]+\.)*cdninstagram\.com\//,
  /^https:\/\/([\w-]+\.)*fbcdn\.net\//,
  /^https:\/\/www\.instagram\.com\//
];

/* ------------------------------------------------- programme de téléchargement */

async function appel(chemin, corps) {
  const ctrl = new AbortController();
  const minuteur = setTimeout(() => ctrl.abort(), 8000);
  try {
    const options = corps
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps) }
      : {};
    const r = await fetch(API + chemin, { ...options, signal: ctrl.signal, cache: "no-store" });
    return await r.json();
  } catch {
    return { ok: false, horsLigne: true };
  } finally {
    clearTimeout(minuteur);
  }
}

// Instagram n'autorise presque rien sans être connecté : on prête au programme la session déjà ouverte
// dans ce navigateur (envoyée seulement à ce PC, jamais ailleurs, effacée après le téléchargement).
async function cookiesInstagram(adresse) {
  try {
    if (new URL(adresse).hostname.replace(/^www\./, "") !== "instagram.com") return [];
    const liste = await chrome.cookies.getAll({ domain: "instagram.com" });
    return liste.map((c) => ({
      name: c.name, value: c.value, domain: c.domain, path: c.path,
      secure: c.secure, httpOnly: c.httpOnly, expirationDate: c.expirationDate,
    }));
  } catch {
    return [];
  }
}

async function majBadge() {
  const r = await appel("/taches");
  const actifs = r.ok ? r.taches.filter((t) => !["termine", "erreur"].includes(t.etat)).length : 0;
  chrome.action.setBadgeBackgroundColor({ color: "#e53935" });
  chrome.action.setBadgeText({ text: actifs ? String(actifs) : "" });
}

/* ---- Livraison au navigateur : le fichier apparaît dans la liste des téléchargements du navigateur ---- */

const stockage = (o) => chrome.storage.local.get(o);

async function reglageNavigateur() {
  try { return (await chrome.storage.sync.get({ browserDownload: true })).browserDownload !== false; } catch { return true; }
}

async function livrer(t) {
  const r = await appel("/livrer", { id: t.id });
  if (!r.ok) return;
  const p = await appel("/ping");
  const saveAs = !!(p.ok && p.demander); // « Choisir la destination à chaque fois » = fenêtre « Enregistrer sous » du navigateur
  chrome.downloads.download(
    { url: `${API}/fichier?id=${encodeURIComponent(t.id)}&jeton=${encodeURIComponent(r.jeton)}`, filename: r.nom, saveAs, conflictAction: "uniquify" },
    async (downloadId) => {
      if (chrome.runtime.lastError || downloadId == null) {
        // Fenêtre « Enregistrer sous » refusée ou téléchargement impossible : on libère le fichier temporaire
        appel("/nettoyer", { id: t.id });
        return;
      }
      const { etyDl = {} } = await stockage({ etyDl: {} });
      etyDl[downloadId] = t.id;
      const cles = Object.keys(etyDl);
      if (cles.length > 60) delete etyDl[cles[0]];
      await chrome.storage.local.set({ etyDl });
    });
}

// Livre tous les fichiers terminés qui ne l'ont pas encore été (appelé à chaque interrogation et par une alarme)
let livraisonEnCours = false;
async function livrerTermines() {
  if (livraisonEnCours) return;
  livraisonEnCours = true;
  try {
    const r = await appel("/taches");
    if (!r.ok) return;
    for (const t of r.taches) if (t.navigateur && t.etat === "termine" && !t.livre) await livrer(t);
    const attente = r.taches.some((t) => t.navigateur && !["erreur"].includes(t.etat) && !(t.etat === "termine" && t.livre));
    if (!attente) chrome.alarms.clear("ety-livraison");
  } finally {
    livraisonEnCours = false;
  }
}

chrome.alarms.onAlarm.addListener((a) => { if (a.name === "ety-livraison") livrerTermines(); });

chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state || delta.state.current !== "complete") return;
  const { etyDl = {} } = await stockage({ etyDl: {} });
  if (etyDl[delta.id]) appel("/nettoyer", { id: etyDl[delta.id] });
});

async function ouvrirTelechargement(id) {
  const { etyDl = {} } = await stockage({ etyDl: {} });
  const dl = Object.keys(etyDl).find((k) => etyDl[k] === String(id));
  if (dl) { try { chrome.downloads.show(Number(dl)); return { ok: true }; } catch { /* repli */ } }
  return null;
}

function commande(msg) {
  switch (msg.cmd) {
    case "ping": return appel("/ping");
    case "telecharger":
      return Promise.all([cookiesInstagram(msg.url), reglageNavigateur()]).then(([cookies, navigateur]) => {
        if (navigateur) chrome.alarms.create("ety-livraison", { periodInMinutes: 0.5 });
        return appel("/telecharger", { url: msg.url, type: msg.type, qualite: msg.qualite, titre: msg.titre || "", cookies, navigateur });
      });
    case "dossier": return appel("/dossier", {});
    case "demander": return appel("/demander", { actif: msg.actif === true });
    case "maj": return appel("/maj", {});
    case "traduire": return appel("/traduire", { de: msg.de, vers: msg.vers, lignes: msg.lignes });
    case "traduction": return appel("/traduction", { id: msg.id });
    case "statut": return appel("/statut?id=" + encodeURIComponent(msg.id));
    case "taches": return appel("/taches");
    case "ouvrir": return ouvrirTelechargement(msg.id).then((r) => r || appel("/ouvrir", { id: msg.id || "" }));
    default: return null;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  // Sous-titres hébergés sur un CDN
  if (msg.type === "ety-fetch") {
    if (typeof msg.url !== "string" || !ALLOWED.some((re) => re.test(msg.url))) {
      sendResponse({ ok: false, error: "URL non autorisée." });
      return;
    }
    fetch(msg.url, { credentials: "omit" })
      .then((r) => {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.text();
      })
      .then((text) => sendResponse({ ok: true, text }))
      .catch((e) => sendResponse({ ok: false, error: "Sous-titres inaccessibles (" + e.message + ")." }));
    return true;
  }

  // Requêtes vers www.youtube.com demandées depuis m.youtube.com / music.youtube.com
  if (msg.type === "ety-yt") {
    const init = msg.init || {};
    const method = init.method === "POST" ? "POST" : "GET";
    if (typeof msg.url !== "string" || !msg.url.startsWith("https://www.youtube.com/")) {
      sendResponse({ ok0: false, error: "URL non autorisée." });
      return;
    }
    const headers = {};
    for (const k of ["Content-Type", "X-Youtube-Client-Name", "X-Youtube-Client-Version"]) {
      if (init.headers && init.headers[k]) headers[k] = String(init.headers[k]);
    }
    fetch(msg.url, { method, headers, body: method === "POST" ? init.body : undefined, credentials: init.credentials === "omit" ? "omit" : "include" })
      .then(async (r) => sendResponse({ ok0: true, ok: r.ok, status: r.status, text: await r.text() }))
      .catch((e) => sendResponse({ ok0: false, error: "YouTube inaccessible (" + e.message + ")." }));
    return true;
  }

  // Ouvre le popup de l'extension (réglages complets) depuis le petit bouton ▾ de la page
  if (msg.type === "ety-open-popup") {
    // openPopup n'existe pas sur tous les navigateurs Chromium : la page affiche alors quoi faire.
    Promise.resolve().then(() => chrome.action.openPopup()).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  // Programme de téléchargement
  if (msg.cmd) {
    const promesse = commande(msg);
    if (!promesse) return;
    promesse.then((r) => {
      sendResponse(r);
      if (!["ping", "traduire", "traduction"].includes(msg.cmd)) majBadge();
      if (["statut", "taches", "telecharger"].includes(msg.cmd)) livrerTermines();
    });
    return true;
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const type = command === "copy-transcript" ? "ety-copy" : command === "download-mp4" ? "ety-dl" : null;
  if (!type) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id != null) chrome.tabs.sendMessage(tab.id, { type }).catch(() => {});
});
