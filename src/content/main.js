/* Youtube Extractor — une seule rangée de boutons sous la vidéo : Copier la transcription · MP4 · MP3 · ▾ (options).
   Sur YouTube la rangée est sous le lecteur ; sur Shorts, TikTok et Instagram elle flotte (déplaçable). */
(() => {
  if (window.__etyMain) return;
  window.__etyMain = true;

  const ETY = window.ETY;
  let S = Object.assign({}, ETY_DEFAULTS);
  let host = null, shadow = null, ui = {};
  let curKey = null, curCtx = null, pos = null, prefetchTimer = null, timer = null;
  let qOpen = false, moreOpen = false;
  let listMode = false, listCount = 0, batchBusy = false;
  const cache = new Map();      // clé -> Promise<data> (transcription)
  const dismissed = new Set();  // vidéos pour lesquelles la rangée a été masquée
  const tasks = new Map();      // "idVideo:type" -> tâche de téléchargement
  const polling = new Set();

  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; } };

  // L'ancienne extension « Téléchargeur YouTube » ajoute sa propre barre MP4/MP3 : on la masque pour ne pas avoir de doublon.
  (function hideLegacy() {
    const st = document.createElement("style");
    st.textContent = "#tyt-barre,#tyt-notifs{display:none!important}";
    (document.head || document.documentElement).appendChild(st);
  })();

  function ctx() {
    const platform = ETY.detectPlatform();
    const id = platform && ETY.getVideoId(platform);
    return id ? { platform, id, key: platform + ":" + id } : null;
  }

  const send = (m) => {
    try { return chrome.runtime.sendMessage(m).catch(() => ({ ok: false, reloaded: true })); }
    catch (e) { return Promise.resolve({ ok: false, reloaded: true }); }
  };

  /* ------------------------------------------------------------ transcription */

  function getData(force, opts = {}) {
    const c = ctx();
    if (!c) return Promise.reject(new Error("Aucune vidéo détectée sur cette page."));
    if (!force && cache.has(c.key)) return cache.get(c.key);
    const p = ETY.extract(c.platform, c.id, S, opts)
      .then((d) => Object.assign(d, { id: c.id }))
      .then((d) => (S.translateTo ? ensureTarget(d, S.translateTo) : d));
    cache.set(c.key, p);
    p.catch(() => { if (cache.get(c.key) === p) cache.delete(c.key); });
    return p;
  }

  /* Traduction vers la langue choisie (fr, en, es…), depuis n'importe quelle langue détectée.
     Ordre : piste / traduction officielle de YouTube (déjà tentée à l'extraction), puis traducteur du programme local
     (tous navigateurs), sinon traducteur intégré du navigateur. Le texte ne quitte jamais l'ordinateur. */
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
  const langName = (c) => ETY_LANG_NAMES[c] || c;

  const STOP = {
    fr: "le la les un une des du de et est que qui dans pour pas sur avec ce cette il elle nous vous ils je tu ne se au aux mais ou donc très plus comme sont être avoir fait c'est j'ai".split(" "),
    en: "the and is are was were that this with for not you your have has it its of to in on at be as but they we he she from or can will just so what about".split(" "),
    es: "el la los las un una unos es son que y en de del para por con no se lo su al pero más como esto esta está muy yo tú nosotros ellos pues entonces porque".split(" "),
    de: "der die das und ist nicht ein eine mit für auf ich du er sie wir ihr zu den dem des von im auch aber wie wenn dann sind war".split(" "),
    it: "il lo la gli le un una e è che di in per con non si del della sono ma più come questo questa anche io tu noi loro molto".split(" "),
    pt: "o a os as um uma e é que de do da em para com não se por mais como mas isso esta está muito eu você nós eles também".split(" ")
  };
  function guessLang(text) {
    const words = String(text).toLowerCase().match(/[a-zàâçéèêëîïôûùüœñáíóúãõäöß']+/g) || [];
    if (words.length < 6) return null;
    const score = {};
    for (const [lg, list] of Object.entries(STOP)) {
      const set = new Set(list);
      score[lg] = words.reduce((n, w) => n + (set.has(w) ? 1 : 0), 0);
    }
    const ranked = Object.entries(score).sort((x, y) => y[1] - x[1]);
    return ranked[0][1] >= 3 && ranked[0][1] >= ranked[1][1] * 1.3 ? ranked[0][0] : null;
  }
  const LABELS = { français: "fr", french: "fr", english: "en", anglais: "en", español: "es", spanish: "es", espagnol: "es", deutsch: "de", german: "de", allemand: "de", italiano: "it", italian: "it", italien: "it", português: "pt", portuguese: "pt", portugais: "pt" };
  function langFromLabel(label) {
    const w = String(label || "").toLowerCase().match(/[a-zçéèêñáíóúãõäöüß]+/g) || [];
    for (const x of w) if (LABELS[x]) return LABELS[x];
    return null;
  }

  // Traducteur du programme local. Renvoie null s'il ne tourne pas (ou est trop ancien).
  async function localTranslate(lines, de, vers) {
    const start = await send({ cmd: "traduire", de, vers, lignes: lines });
    if (!start || !start.ok || !start.id) return null;
    for (;;) {
      await new Promise((r) => setTimeout(r, 700));
      const s = await send({ cmd: "traduction", id: start.id });
      if (!s || !s.ok) throw new Error("Le programme local ne répond plus pendant la traduction.");
      if (s.erreur) throw new Error("Traducteur local : " + s.erreur);
      if (s.fini) return s.lignes;
      const etapes = {
        preparation: "Préparation du traducteur…",
        moteur: `Téléchargement du traducteur (une seule fois)… ${s.progres} %`,
        modele: `Téléchargement de la langue (une seule fois, environ 110 Mo)… ${s.progres} %`
      };
      setStatus(etapes[s.etape] || `Traduction en ${langName(vers)}… ${s.progres || 0} %`, "", null, true);
    }
  }

  async function ensureTarget(d, target) {
    if (new RegExp("→\\s*" + target + "\\b", "i").test(d.lang || "")) {
      return Object.assign(d, { translated: `traduction automatique YouTube (${target.toUpperCase()})` });
    }
    const sample = d.entries.slice(0, 40).map((e) => e.text).join(" ").slice(0, 700);
    let code = null;
    if ("LanguageDetector" in self) {
      try {
        const det = await withTimeout(self.LanguageDetector.create(), 10000);
        const r = await withTimeout(det.detect(sample), 10000);
        if (r[0] && r[0].confidence > 0.4) code = r[0].detectedLanguage;
      } catch (e) { /* détection impossible */ }
    }
    // Détecteur de Chrome absent ou muet : on devine la langue avec les mots courants, puis avec le nom de la piste YouTube.
    if (!code) code = guessLang(sample) || langFromLabel(d.lang);
    if (code && code.toLowerCase().split("-")[0] === target) return d; // déjà dans la bonne langue
    if (!code) throw new Error("Langue de la transcription non détectée : traduction impossible.");
    code = code.toLowerCase().split("-")[0];
    const local = await localTranslate(d.entries.map((e) => e.text), code, target);
    if (local) {
      setStatus("");
      return Object.assign(d, {
        entries: d.entries.map((e, i) => ({ start: e.start, text: (local[i] || "").trim() })).filter((e) => e.text),
        lang: `${target.toUpperCase()} (traduit)`,
        translated: `traducteur local (${code.toUpperCase()} → ${target.toUpperCase()})`
      });
    }
    if (!("Translator" in self)) {
      throw new Error("Pour traduire, le programme local doit tourner : lancez LANCER.bat (ou INSTALLER.bat). La transcription d'origine reste disponible.");
    }
    const pair = { sourceLanguage: code, targetLanguage: target };
    let avail;
    try { avail = await withTimeout(self.Translator.availability(pair), 10000); }
    catch (e) { throw new Error("Le traducteur du navigateur ne répond pas. Réessayez après avoir cliqué sur la page."); }
    if (avail === "unavailable") {
      // Paire refusée : Opera et Brave n'ont en général pas le modèle, et Chrome l'exige installé sur un PC assez puissant.
      throw new Error(`Le traducteur intégré du navigateur refuse ${langName(code)} → ${langName(target)} (fréquent hors de Google Chrome). La transcription d'origine reste disponible.`);
    }
    const tr = await self.Translator.create(Object.assign({
      monitor(m) {
        m.addEventListener("downloadprogress", (e) =>
          setStatus(`Téléchargement du modèle de traduction (une seule fois)… ${Math.round(e.loaded * 100)} %`, "", null, true));
      }
    }, pair));

    // Par blocs de lignes : le contexte améliore la traduction (les phrases sont coupées entre les lignes de sous-titres).
    const out = d.entries.map((e) => ({ start: e.start, text: e.text }));
    const SIZE = 8;
    for (let i = 0; i < out.length; i += SIZE) {
      const part = out.slice(i, i + SIZE);
      setStatus(`Traduction en ${langName(target)}… ${Math.round((i / out.length) * 100)} %`, "", null, true);
      let lines = null;
      try {
        const res = (await tr.translate(part.map((e) => e.text).join("\n"))).split("\n");
        if (res.length === part.length) lines = res;
      } catch (e) { /* on retombe sur la traduction ligne par ligne */ }
      if (!lines) lines = await Promise.all(part.map((e) => tr.translate(e.text).catch(() => e.text)));
      part.forEach((e, k) => { e.text = lines[k].trim() || e.text; });
    }
    try { tr.destroy && tr.destroy(); } catch (e) { /* ignoré */ }
    setStatus("");
    return Object.assign(d, {
      entries: out, lang: `${target.toUpperCase()} (traduit)`,
      translated: `automatique ${langName(code)} → ${langName(target)} (traduction locale du navigateur)`
    });
  }

  /* ----------------------------------------------------------- téléchargement */

  const NOM_Q = { 1080: "1080p", 2160: "4K" };

  function dlUrl(c) {
    const p = location.pathname;
    if (c.platform === "youtube") return `https://www.youtube.com/watch?v=${c.id}`;
    if (c.platform === "shorts") return `https://www.youtube.com/shorts/${c.id}`;
    if (c.platform === "tiktok") {
      let user = (p.match(/^\/@([\w.-]*)\/video\/\d+/) || [])[1] || "";
      if (!user) {
        const w = document.querySelector(`[id^="xgwrapper-"][id$="-${c.id}"]`);
        const root = w && (w.closest("article") || (w.parentElement && w.parentElement.parentElement));
        const a = root && root.querySelector('a[href^="/@"]');
        user = (a && (a.getAttribute("href").match(/^\/@([\w.-]+)/) || [])[1]) || "";
      }
      return `https://www.tiktok.com/@${user}/video/${c.id}`;
    }
    const m = p.match(/^\/(?:[\w.]+\/)?(reels?|p|tv)\//);
    const genre = m ? (m[1] === "p" ? "p" : m[1] === "tv" ? "tv" : "reel") : "reel";
    return `https://www.instagram.com/${genre}/${c.id}/`;
  }

  function dlTitle() {
    const hh = document.querySelector("ytd-watch-metadata h1, #above-the-fold h1");
    return ((hh && hh.textContent.trim()) || document.title.replace(/^\(\d+\)\s*/, "").replace(/\s*[-|]\s*(YouTube|TikTok|Instagram).*$/i, "")).slice(0, 300);
  }

  const taskOf = (type) => (curCtx ? tasks.get(`${curCtx.id}:${type}`) : null);
  const hasChoice = () => !!curCtx && (curCtx.platform === "youtube" || curCtx.platform === "shorts");

  async function download(type, quality) {
    const c = curCtx;
    if (!c) return;
    const key = `${c.id}:${type}`;
    const t = tasks.get(key);
    if (t && t.etat === "termine") { send({ cmd: "ouvrir", id: t.id }); return; }
    if (t && t.etat !== "erreur") return; // déjà en cours
    qOpen = false;
    tasks.set(key, { etat: "envoi", pourcent: 0, qualite: quality });
    setStatus("");
    renderDl();
    const r = await send({ cmd: "telecharger", url: dlUrl(c), type, qualite: quality, titre: dlTitle() });
    if (!r || !r.ok) {
      tasks.delete(key);
      explain(r);
      renderDl();
      return;
    }
    tasks.set(key, r.tache);
    renderDl();
    follow(key, r.tache.id);
  }

  function explain(r) {
    if (r && r.reloaded) setStatus("L'extension a été mise à jour : rechargez la page (F5) puis réessayez.", "err");
    else if (!r || r.horsLigne) setStatus("Programme de téléchargement arrêté. Lancez LANCER.bat (dossier Telechargeur-YouTube), puis réessayez.", "err");
    else setStatus(r.erreur || "Le téléchargement n'a pas marché, réessayez.", "err");
  }

  function follow(key, id) {
    if (polling.has(id)) return;
    polling.add(id);
    let missed = 0;
    const loop = setInterval(async () => {
      if (!alive()) { clearInterval(loop); return; }
      const r = await send({ cmd: "statut", id });
      if (!r || !r.ok) {
        if (++missed >= 8) {
          clearInterval(loop); polling.delete(id);
          tasks.set(key, { etat: "erreur", erreur: "Le programme s'est arrêté." });
          explain(r); renderDl();
        }
        return;
      }
      missed = 0;
      const t = r.tache;
      tasks.set(key, t);
      renderDl();
      if (t.etat === "termine") {
        clearInterval(loop); polling.delete(id);
        setStatus(`✔ Téléchargé : ${t.fichier || t.titre || "la vidéo"}`, "ok", { label: "Ouvrir le dossier", run: () => send({ cmd: "ouvrir", id }) });
      } else if (t.etat === "erreur") {
        clearInterval(loop); polling.delete(id);
        setStatus(`⚠ ${t.erreur || "Le téléchargement a échoué."}`, "err");
      }
    }, 700);
  }

  // Texte long (grande barre) et court (barre étroite) de chaque bouton de téléchargement
  function describe(type, t) {
    const idle = listMode
      ? { long: `${type === "mp4" ? "Vidéos MP4" : "Sons MP3"} (${listCount})`, short: `${type.toUpperCase()} ×${listCount}`, cls: "", p: 0 }
      : type === "mp4"
        ? { long: "Vidéo MP4" + (hasChoice() ? " ▾" : ""), short: "MP4", cls: "", p: 0 }
        : { long: "Son MP3", short: "MP3", cls: "", p: 0 };
    if (!t) return idle;
    switch (t.etat) {
      case "envoi": case "attente": case "preparation": case "analyse":
        { const x = t.essai > 1 ? `Essai ${t.essai}/3…` : "Préparation…"; return { long: x, short: "…", cls: "wait", p: 0 }; }
      case "choix": return { long: "Choisissez le dossier…", short: "📁", cls: "wait", p: 0 };
      case "telechargement": {
        const x = `${t.pourcent} %`;
        return { long: x + (t.qualite ? " · " + NOM_Q[t.qualite] : ""), short: x, cls: "run", p: t.pourcent };
      }
      case "finalisation": return { long: "Finalisation…", short: "…", cls: "run wait", p: 100 };
      case "termine": return { long: "✔ Ouvrir", short: "✔", cls: "done", p: 100 };
      case "erreur": return { long: "⚠ Réessayer", short: "⚠", cls: "fail", p: 0 };
      default: return idle;
    }
  }

  function setLabel(btn, long, short) {
    const [l, s] = btn.querySelectorAll(".txt > span");
    if (l.textContent !== long) l.textContent = long;
    if (s.textContent !== short) s.textContent = short;
  }

  function renderDl() {
    if (!host) return;
    setLabel(ui.copy, listMode ? `Transcriptions (${listCount})` : "Copier la transcription", listMode ? `Transcr. (${listCount})` : "Copier");
    for (const type of ["mp4", "mp3"]) {
      const t = taskOf(type);
      const d = describe(type, t);
      const btn = ui[type];
      const cls = `b ${type} ${d.cls}`.trim();
      if (btn.className !== cls) btn.className = cls;
      setLabel(btn, d.long, d.short);
      btn.style.setProperty("--p", d.p + "%");
      btn.title = t && t.etat === "termine" ? "Montrer le fichier dans le dossier"
        : type === "mp4" ? "Télécharger la vidéo (image + son)" : "Télécharger seulement le son";
    }
    ui.qrow.hidden = !(qOpen && hasChoice());
    ui.mp4.setAttribute("aria-expanded", String(qOpen && hasChoice()));
  }

  /* ------------------------------------------------------------------ UI */

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    for (const c of children) el.append(c);
    return el;
  }

  const CSS = `
  :host{all:initial;display:block;container-type:inline-size;container-name:ety}
  *{box-sizing:border-box}
  .ety{--bg:#fff;--fg:#0f0f0f;--mut:#606060;--bd:rgba(0,0,0,.12);--chip:#f2f2f2;--chipH:#e5e5e5;--on:#0f0f0f;--onFg:#fff;
    --red:#e53935;--redD:#b71c1c;--blue:#1e6fd9;--blueD:#0d47a1;--violet:#8b5cf6;--violetD:#6d3fd6;
    font:13px/1.4 Roboto,"Segoe UI",system-ui,-apple-system,sans-serif;color:var(--fg);width:100%}
  .ety.dark{--bg:#212121;--fg:#f1f1f1;--mut:#aaa;--bd:rgba(255,255,255,.14);--chip:#303030;--chipH:#3d3d3d;--on:#f1f1f1;--onFg:#0f0f0f}
  :focus-visible{outline:2px solid #8b5cf6;outline-offset:2px}
  .float .bar{padding:6px;border-radius:24px;background:var(--bg);border:1px solid var(--bd);box-shadow:0 6px 24px rgba(0,0,0,.35)}

  .bar{display:flex;gap:8px;align-items:center}
  .grip{display:none;cursor:grab;color:var(--mut);padding:0 2px;font-size:14px;letter-spacing:-2px;user-select:none;touch-action:none}
  .float .grip{display:block}.float .grip:active{cursor:grabbing}

  /* les trois boutons principaux : exactement le même format */
  .b{--c:var(--red);--cD:var(--redD);--p:0%;all:unset;box-sizing:border-box;position:relative;overflow:hidden;cursor:pointer;flex:1 1 0;min-width:0;height:36px;padding:0 14px;
    display:flex;align-items:center;justify-content:center;border-radius:18px;background:var(--c);color:#fff;font:500 14px/1 Roboto,"Segoe UI",Arial,sans-serif;
    letter-spacing:.2px;transition:filter .15s,transform .1s;user-select:none}
  .b.copy{--c:var(--violet);--cD:var(--violetD)}
  .b.mp3{--c:var(--blue);--cD:var(--blueD)}
  .b:hover{filter:brightness(1.12)}.b:active{transform:scale(.97)}
  .b[disabled]{opacity:.6;pointer-events:none}
  .fond{position:absolute;inset:0;width:0;background:rgba(255,255,255,.28);transition:width .4s ease}
  .txt{position:relative;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .txt .s{display:none}
  .run{background:var(--cD)!important;cursor:default}
  .run .fond{width:var(--p);background:var(--c)}
  .wait{cursor:progress}
  .wait .fond{width:100%;background:repeating-linear-gradient(-45deg,rgba(255,255,255,.18) 0 10px,transparent 10px 20px);background-size:28px 28px;animation:st .8s linear infinite}
  @keyframes st{to{background-position:28px 0}}
  .done{background:#2e7d32!important}.fail{background:#6d4c41!important}
  .done .fond,.fail .fond{display:none}

  /* petite flèche : options */
  .more{all:unset;box-sizing:border-box;flex:none;cursor:pointer;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;
    background:var(--chip);color:var(--fg);font-size:14px;transition:transform .15s,background .15s}
  .more:hover{background:var(--chipH)}
  .more[aria-expanded="true"]{transform:rotate(180deg)}

  .drawer,.qrow,.status{margin-top:8px}
  .drawer[hidden],.qrow[hidden]{display:none}
  .drawer{display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:14px;background:var(--bg);border:1px solid var(--bd)}
  .lbl{font-size:10.5px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--mut)}
  .chips{display:flex;flex-wrap:wrap;gap:6px}
  .chip{all:unset;cursor:pointer;font-size:12px;padding:4px 10px;border-radius:999px;background:var(--chip);color:var(--fg);border:1px solid var(--bd)}
  .chip:hover{background:var(--chipH)}
  .chip[aria-pressed="true"]{background:var(--on);color:var(--onFg);border-color:transparent}
  .links{display:flex;flex-wrap:wrap;gap:12px}
  .link{all:unset;cursor:pointer;text-decoration:underline;color:inherit;font-weight:600;font-size:12px}
  .qrow{display:flex;gap:8px}
  .q{all:unset;cursor:pointer;flex:1;display:flex;flex-direction:column;gap:1px;padding:8px 12px;border-radius:12px;background:var(--chip);border:1px solid var(--bd)}
  .q:hover{background:var(--chipH)}
  .q b{font-size:13px}.q span{font-size:11px;color:var(--mut)}
  .status{font-size:12px;color:var(--mut);display:flex;align-items:center;flex-wrap:wrap;gap:6px;word-break:break-word}
  .status:empty{display:none}
  .status.ok{color:#16a34a}.dark .status.ok{color:#4ade80}
  .status.err{color:#dc2626}.dark .status.err{color:#f87171}
  .spin{width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:r .7s linear infinite}
  @keyframes r{to{transform:rotate(360deg)}}

  .lm .show{display:none}

  /* visionneuse de transcription */
  .b.show[aria-pressed="true"]{--c:var(--violetD)}
  .viewer{margin-top:8px;border-radius:14px;background:var(--bg);border:1px solid var(--bd);overflow:hidden}
  .viewer[hidden]{display:none}
  .vh{display:flex;align-items:center;gap:10px;padding:8px 10px;border-bottom:1px solid var(--bd)}
  .search{flex:1;min-width:0;font:inherit;font-size:12px;color:var(--fg);background:var(--chip);border:1px solid var(--bd);border-radius:999px;padding:5px 12px}
  .list{max-height:min(260px,40vh);overflow-y:auto;padding:4px;overscroll-behavior:contain;user-select:text}
  .line{display:flex;gap:8px;padding:4px 8px;border-radius:8px;cursor:pointer;font-size:13px;line-height:1.45}
  .line:hover{background:var(--chip)}
  .line.sel{background:color-mix(in srgb,var(--violet) 28%,transparent)}
  .line[hidden]{display:none}
  .ts{all:unset;flex:none;cursor:pointer;color:var(--violet);font-size:12px;font-variant-numeric:tabular-nums;min-width:38px;padding-top:1px}
  .ts:hover{text-decoration:underline}
  .tx{min-width:0;word-break:break-word}
  .vf{display:flex;align-items:center;gap:12px;padding:8px 10px;border-top:1px solid var(--bd)}
  .vf .count{flex:1;font-size:12px;color:var(--mut)}
  .mini{all:unset;cursor:pointer;padding:6px 14px;border-radius:999px;background:var(--violet);color:#fff;font-weight:600;font-size:12px}
  .mini:hover{filter:brightness(1.1)}
  .tsel{font:inherit;font-size:12px;color:var(--fg);background:var(--chip);border:1px solid var(--bd);border-radius:999px;padding:4px 8px;max-width:130px}
  .tline{display:flex;align-items:center;gap:8px;font-size:12px}
  .empty{padding:14px;text-align:center;color:var(--mut);font-size:12px}

  /* barre étroite : libellés courts */
  @container ety (max-width:430px){
    .txt .l{display:none}.txt .s{display:inline}
    .b{padding:0 8px}
  }
  `;

  function langSelect() {
    const sel = h("select", { class: "tsel", "aria-label": "Langue de traduction" }, h("option", { value: "" }, "Original (pas de traduction)"));
    for (const [c, n] of Object.entries(ETY_LANG_NAMES)) sel.append(h("option", { value: c }, n.charAt(0).toUpperCase() + n.slice(1)));
    sel.addEventListener("change", () => {
      S.translateTo = sel.value;
      etySaveSetting("translateTo", S.translateTo);
      translateChanged();
      renderState();
    });
    return sel;
  }

  function create() {
    host = document.createElement("youtube-extractor");
    shadow = host.attachShadow({ mode: "open" });
    // Construction sans innerHTML (YouTube impose les Trusted Types).
    const style = document.createElement("style");
    style.textContent = CSS;
    const chip = (k, label) => h("button", { class: "chip", "data-k": k }, label);
    const btn = (cls, long, short) =>
      h("button", { class: cls, "data-base": cls }, h("span", { class: "fond" }),
        h("span", { class: "txt" }, h("span", { class: "l" }, long), h("span", { class: "s" }, short)));

    const panel = h("div", { class: "ety", part: "panel" },
      h("div", { class: "bar" },
        h("span", { class: "grip", title: "Déplacer" }, "⋮⋮"),
        btn("b copy", "Copier la transcription", "Copier"),
        btn("b show", "Afficher", "Voir"),
        btn("b mp4", "Vidéo MP4", "MP4"),
        btn("b mp3", "Son MP3", "MP3"),
        h("button", { class: "more", title: "Options", "aria-label": "Options", "aria-expanded": "false" }, "▾")),
      h("div", { class: "qrow", hidden: "" },
        h("button", { class: "q", "data-q": "1080" }, h("b", {}, "1080p"), h("span", {}, "Se lit partout")),
        h("button", { class: "q", "data-q": "2160" }, h("b", {}, "4K"), h("span", {}, "Meilleure qualité"))),
      h("div", { class: "viewer", hidden: "" },
        h("div", { class: "vh" },
          h("input", { class: "search", type: "search", placeholder: "Rechercher dans la transcription…", "aria-label": "Rechercher" }),
          langSelect(),
          h("button", { class: "link selall", title: "Sélectionner toutes les lignes affichées" }, "Tout"),
          h("button", { class: "link selnone", title: "Désélectionner" }, "Aucune"),
          h("button", { class: "link vclose", title: "Fermer", "aria-label": "Fermer" }, "✕")),
        h("div", { class: "list", tabindex: "0" }),
        h("div", { class: "vf" },
          h("span", { class: "count" }, "Cliquez sur des lignes (Maj pour une plage) ou sélectionnez du texte"),
          h("button", { class: "mini copysel" }, "Copier la sélection"))),
      h("div", { class: "status", role: "status", "aria-live": "polite" }),
      h("div", { class: "drawer", hidden: "" },
        h("div", { class: "lbl" }, "Format de la transcription"),
        h("div", { class: "chips" },
          chip("timestamps", "Horodatages"), chip("title", "Titre"), chip("spacing", "Espacement"),
          chip("paragraph", "Paragraphes"), chip("aiPrompt", "Invite IA")),
        h("label", { class: "tline" }, "🌐 Traduire en ", langSelect()),
        h("div", { class: "links" },
          h("button", { class: "link txtfile" }, "⬇ Enregistrer en .txt"),
          h("button", { class: "link allset" }, "Tous les réglages…"),
          h("button", { class: "link hide" }, "Masquer pour cette vidéo"))));
    shadow.append(style, panel);
    const $ = (s) => shadow.querySelector(s);
    ui = {
      viewer: $(".viewer"), list: $(".list"), search: $(".search"), count: $(".count"), show: $(".b.show"),
      panel: $(".ety"), copy: $(".b.copy"), mp4: $(".b.mp4"), mp3: $(".b.mp3"), more: $(".more"),
      qrow: $(".qrow"), status: $(".status"), drawer: $(".drawer"), grip: $(".grip")
    };

    ui.copy.addEventListener("click", () => run("copy"));
    ui.show.addEventListener("click", toggleViewer);
    $(".vclose").addEventListener("click", () => setViewer(false));
    $(".selall").addEventListener("click", () => {
      ui.list.querySelectorAll(".line:not([hidden])").forEach((l) => vSel.add(+l.dataset.i));
      paintSel();
    });
    $(".selnone").addEventListener("click", () => { vSel.clear(); paintSel(); });
    $(".copysel").addEventListener("click", copySelection);
    ui.search.addEventListener("input", filterLines);
    ui.list.addEventListener("click", onListClick);
    ui.mp4.addEventListener("click", () => {
      if (listMode) { listDownloads("mp4"); return; }
      const t = taskOf("mp4");
      if (hasChoice() && (!t || t.etat === "erreur")) { qOpen = !qOpen; renderDl(); }
      else download("mp4");
    });
    ui.mp3.addEventListener("click", () => (listMode ? listDownloads("mp3") : download("mp3")));
    shadow.querySelectorAll(".q").forEach((b) => b.addEventListener("click", () => download("mp4", b.dataset.q)));
    ui.more.addEventListener("click", () => { moreOpen = !moreOpen; renderState(); });
    $(".txtfile").addEventListener("click", () => run("download"));
    $(".allset").addEventListener("click", async () => {
      const r = await send({ type: "ety-open-popup" });
      if (!r || !r.ok) setStatus("Cliquez sur l'icône Youtube Extractor en haut à droite du navigateur pour tous les réglages.");
    });
    $(".hide").addEventListener("click", () => { if (curKey) dismissed.add(curKey); hide(); });
    shadow.querySelectorAll(".chip").forEach((b) => b.addEventListener("click", () => {
      const k = b.dataset.k;
      S[k] = !S[k];
      etySaveSetting(k, S[k]);
      renderState();
    }));
    // éviter que les raccourcis clavier du site (ex : "k", "f" sur YouTube) se déclenchent
    ["keydown", "keyup", "keypress"].forEach((t) => host.addEventListener(t, (e) => e.stopPropagation()));
    setupDrag(ui.grip);
    renderState();
    renderDl();
  }

  function renderState() {
    if (!host) return;
    shadow.querySelectorAll(".chip").forEach((b) => b.setAttribute("aria-pressed", String(!!S[b.dataset.k])));
    shadow.querySelectorAll(".tsel").forEach((x) => { x.value = S.translateTo || ""; });
    ui.drawer.hidden = !moreOpen;
    ui.more.setAttribute("aria-expanded", String(moreOpen));
    ui.copy.style.display = ui.show.style.display = S.showTranscript === false ? "none" : "";
    ui.mp4.style.display = ui.mp3.style.display = S.showDownload === false ? "none" : "";
    shadow.querySelector(".txtfile").style.display = S.download ? "" : "none";
    applyTheme();
  }

  function isDark() {
    if (S.theme === "dark") return true;
    if (S.theme === "light") return false;
    const el = document.documentElement;
    if (/youtube\.com$/.test(location.hostname)) return el.hasAttribute("dark");
    if (/instagram\.com$/.test(location.hostname) && el.classList.contains("__fb-dark-mode")) return true;
    if (el.getAttribute("data-theme") === "dark" || (document.body && document.body.getAttribute("data-theme") === "dark")) return true;
    return matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function applyTheme() {
    if (ui.panel) ui.panel.classList.toggle("dark", isDark());
  }

  // Une seule ligne de message sous les boutons (transcription ou téléchargement)
  function setStatus(msg, kind = "", action = null, busy = false) {
    if (!ui.status) return;
    ui.status.className = "status" + (kind ? " " + kind : "");
    ui.status.replaceChildren();
    if (busy) ui.status.append(h("span", { class: "spin" }));
    if (msg) ui.status.append(msg);
    if (action) {
      const b = h("button", { class: "link" }, action.label);
      b.addEventListener("click", action.run);
      ui.status.append(b);
    }
  }

  async function run(action) {
    if (listMode) return listTranscripts(action);
    if (!host) ensure();
    ui.copy.disabled = true;
    setStatus("Récupération de la transcription…", "", null, true);
    try {
      const d = await getData(false);
      const text = etyFormat(d, S);
      const words = etyWordCount(d).toLocaleString("fr-FR");
      if (action === "download") {
        etyDownload(text, etyFilename(d));
        setStatus(`✓ Fichier téléchargé · ${words} mots`, "ok");
      } else {
        const ok = await etyCopyText(text);
        if (!ok) throw new Error("Impossible d'accéder au presse-papiers.");
        setStatus(d.fallback ? "✓ Pas de transcription : légende copiée" : `✓ Copié · ${words} mots${d.lang ? " · " + d.lang : ""}`, "ok");
      }
    } catch (e) {
      setStatus(e.message || String(e), "err");
    } finally {
      ui.copy.disabled = false;
    }
  }

  /* ------------------------------------------------ playlists et chaînes (en lot) */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function listCtx() {
    if (!/(^|\.)youtube\.com$/.test(location.hostname)) return null;
    const p = location.pathname;
    const pl = p === "/playlist" && new URLSearchParams(location.search).get("list");
    const ch = /^\/(@[^/]+|c\/[^/]+|channel\/[^/]+|user\/[^/]+)(\/(videos|shorts|streams))?\/?$/.test(p);
    return pl || ch ? { key: "list:" + p + location.search } : null;
  }

  // Vidéos déjà chargées dans la page (YouTube en charge davantage quand on fait défiler)
  function listIds() {
    const seen = new Set(), ids = [];
    const root = document.querySelector("ytd-browse:not([hidden])") || document;
    for (const a of root.querySelectorAll('a[href*="/watch?v="], a[href^="/shorts/"]')) {
      if (a.closest("ytd-guide-renderer, ytd-mini-guide-renderer, tp-yt-app-drawer")) continue;
      const m = (a.getAttribute("href") || "").match(/(?:\/watch\?v=|\/shorts\/)([\w-]{11})/);
      if (m && !seen.has(m[1])) { seen.add(m[1]); ids.push(m[1]); }
    }
    return ids.slice(0, 200);
  }

  async function listTranscripts(action) {
    const ids = listIds();
    if (!ids.length) { setStatus("Aucune vidéo chargée sur cette page.", "err"); return; }
    if (batchBusy) return;
    batchBusy = true; ui.copy.disabled = true;
    const parts = []; let failed = 0;
    try {
      for (let i = 0; i < ids.length; i++) {
        setStatus(`Transcription ${i + 1}/${ids.length}…`, "", null, true);
        try {
          let d = await ETY.extract("youtube", ids[i], S, { allowDom: false });
          d.id = ids[i];
          if (S.translateTo) d = await ensureTarget(d, S.translateTo);
          parts.push(etyFormat(d, Object.assign({}, S, { title: true, aiPrompt: false })).trim());
        } catch (e) { failed++; }
        await sleep(350);
      }
      if (!parts.length) throw new Error("Aucune de ces vidéos n'a de transcription.");
      const head = S.aiPrompt && (S.aiPromptText || "").trim() ? S.aiPromptText.trim() + "\n\n---\n\n" : "";
      const text = head + parts.join("\n\n==========\n\n") + "\n";
      const name = (document.title.replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube$/, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim() || "liste").slice(0, 80);
      let done;
      if (action === "download") { etyDownload(text, `${name} - transcriptions.txt`); done = "enregistrées dans un fichier .txt"; }
      else {
        if (!(await etyCopyText(text))) throw new Error("Impossible d'accéder au presse-papiers.");
        done = "copiées";
      }
      setStatus(`✓ ${parts.length} transcription${parts.length > 1 ? "s" : ""} ${done}${failed ? ` · ${failed} sans sous-titres` : ""}`, "ok");
    } catch (e) {
      setStatus(e.message || String(e), "err");
    } finally {
      batchBusy = false; ui.copy.disabled = false;
    }
  }

  async function listDownloads(type) {
    const ids = listIds();
    if (!ids.length) { setStatus("Aucune vidéo chargée sur cette page.", "err"); return; }
    if (ids.length > 15 && !confirm(`Télécharger ${ids.length} ${type === "mp3" ? "sons" : "vidéos"} ?`)) return;
    if (batchBusy) return;
    batchBusy = true;
    try {
      let sent = 0;
      for (const id of ids) {
        setStatus(`Envoi au programme… ${sent + 1}/${ids.length}`, "", null, true);
        const r = await send({ cmd: "telecharger", url: `https://www.youtube.com/watch?v=${id}`, type, qualite: type === "mp4" ? "1080" : undefined, titre: "" });
        if (!r || !r.ok) { explain(r); return; }
        sent++;
        await sleep(300);
      }
      setStatus(`✔ ${sent} téléchargement${sent > 1 ? "s" : ""} lancé${sent > 1 ? "s" : ""} — suivez-les dans l'icône de l'extension.`, "ok");
    } finally {
      batchBusy = false;
    }
  }

  /* ------------------------------------------------------ visionneuse (défilante) */

  let viewerOpen = false, vData = null, vSel = new Set(), vLast = null;
  let lastTo = "";

  // La langue de traduction a changé (ici ou depuis le popup) : tout est rechargé, y compris le menu « Afficher » s'il est ouvert.
  function translateChanged() {
    const to = S.translateTo || "";
    if (to === lastTo) return;
    lastTo = to;
    cache.clear(); vData = null; vSel = new Set(); vLast = null;
    const reopen = viewerOpen;
    if (reopen) setViewer(false);
    setStatus(to ? `Traduction en ${langName(to)} activée.` : "Traduction désactivée : texte d'origine.");
    if (reopen) toggleViewer();
  }

  const nativeSel = () => {
    try { return String((shadow.getSelection ? shadow.getSelection() : getSelection()) || "").trim(); } catch (e) { return ""; }
  };

  function setViewer(on) {
    viewerOpen = on;
    if (!ui.viewer) return;
    ui.viewer.hidden = !on;
    ui.show.setAttribute("aria-pressed", String(on));
    setLabel(ui.show, on ? "Masquer" : "Afficher", on ? "Cacher" : "Voir");
  }

  async function toggleViewer() {
    if (viewerOpen) { setViewer(false); return; }
    setViewer(true);
    if (vData && vData.id === curCtx.id) return;
    ui.list.replaceChildren(h("div", { class: "empty" }, "Chargement de la transcription…"));
    try {
      const d = await getData(false);
      if (!curCtx || d.id !== curCtx.id) return;
      vData = d; vSel = new Set(); vLast = null;
      renderLines();
    } catch (e) {
      ui.list.replaceChildren(h("div", { class: "empty" }, e.message || "Transcription introuvable."));
    }
  }

  function renderLines() {
    const frag = document.createDocumentFragment();
    vData.entries.forEach((e, i) => {
      const line = h("div", { class: "line", "data-i": String(i) });
      if (e.start != null) line.append(h("button", { class: "ts", title: "Aller à ce moment de la vidéo", "data-t": String(e.start) }, etyTime(e.start)));
      line.append(h("span", { class: "tx" }, e.text));
      frag.append(line);
    });
    ui.list.replaceChildren(frag);
    ui.search.value = "";
    paintSel();
  }

  function paintSel() {
    ui.list.querySelectorAll(".line").forEach((l) => l.classList.toggle("sel", vSel.has(+l.dataset.i)));
    ui.count.textContent = vSel.size ? `${vSel.size} ligne${vSel.size > 1 ? "s" : ""} sélectionnée${vSel.size > 1 ? "s" : ""}`
      : "Cliquez sur des lignes (Maj pour une plage) ou sélectionnez du texte";
  }

  function filterLines() {
    const q = ui.search.value.trim().toLowerCase();
    ui.list.querySelectorAll(".line").forEach((l) => {
      l.hidden = !!q && !vData.entries[+l.dataset.i].text.toLowerCase().includes(q);
    });
  }

  function onListClick(e) {
    const ts = e.target.closest(".ts");
    if (ts) {
      const v = document.querySelector("video");
      if (v) v.currentTime = Number(ts.dataset.t);
      return;
    }
    const line = e.target.closest(".line");
    if (!line || nativeSel()) return; // glisser pour sélectionner du texte ne doit pas cocher la ligne
    const i = +line.dataset.i;
    if (e.shiftKey && vLast != null) {
      const [a, b] = [Math.min(vLast, i), Math.max(vLast, i)];
      for (let k = a; k <= b; k++) vSel.add(k);
    } else if (vSel.has(i)) vSel.delete(i);
    else vSel.add(i);
    vLast = i;
    paintSel();
  }

  async function copySelection() {
    if (!vData) return;
    const free = nativeSel();
    let text;
    if (free) text = free;
    else if (vSel.size) {
      const entries = [...vSel].sort((a, b) => a - b).map((i) => vData.entries[i]);
      text = etyFormat({ entries }, Object.assign({}, S, { title: false, aiPrompt: false })).trim();
    } else { setStatus("Sélectionnez des lignes ou du texte à copier.", "err"); return; }
    const ok = await etyCopyText(text);
    setStatus(ok ? `✓ Sélection copiée · ${(text.match(/\S+/g) || []).length} mots` : "Impossible d'accéder au presse-papiers.", ok ? "ok" : "err");
  }

  /* ------------------------------------------------------------ placement */

  const DEFAULT_POS = (platform) => (platform === "shorts" ? { left: 88, top: 84 } : { right: 16, top: 84 });

  function setFloat(on, platform) {
    host.classList.toggle("float", on);
    ui.panel.classList.toggle("float", on);
    if (on) {
      const p = pos || DEFAULT_POS(platform);
      const w = Math.max(230, Math.min(380, innerWidth - 16));
      host.style.cssText = `position:fixed;z-index:2147483646;width:${w}px;display:block;` +
        (p.left != null ? `left:${Math.min(p.left, Math.max(0, innerWidth - w))}px;top:${p.top}px;` : `right:${p.right}px;top:${p.top}px;`);
    } else {
      host.style.cssText = "display:block;position:relative;margin:12px 0 0 0;width:auto;";
    }
  }

  // Sous le lecteur, au-dessus du titre (YouTube change parfois sa page : plusieurs emplacements possibles)
  const DOCKS = [
    ["ytd-watch-flexy #below > ytd-watch-metadata", "before"],
    ["ytd-watch-flexy ytd-watch-metadata", "before"],
    ["ytd-watch-flexy #below", "prepend"],
    ["#above-the-fold", "prepend"]
  ];

  function place(platform) {
    if (platform === "youtube") {
      for (const [sel, mode] of DOCKS) {
        for (const el of document.querySelectorAll(sel)) {
          if (el.closest("ytd-miniplayer") || !el.getClientRects().length) continue;
          if (mode === "before" && el.previousElementSibling !== host) el.before(host);
          else if (mode === "prepend" && el.firstElementChild !== host) el.prepend(host);
          setFloat(false, platform);
          return;
        }
      }
    }
    if (host.parentElement !== document.body) document.body.appendChild(host);
    setFloat(true, platform);
  }

  function setupDrag(handle) {
    let sx, sy, ox, oy, dragging = false;
    handle.addEventListener("pointerdown", (e) => {
      const r = host.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top; dragging = true;
      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    handle.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const w = host.offsetWidth, hh = host.offsetHeight;
      const left = Math.min(Math.max(0, ox + e.clientX - sx), innerWidth - w);
      const top = Math.min(Math.max(0, oy + e.clientY - sy), innerHeight - Math.min(hh, 60));
      pos = { left: Math.round(left), top: Math.round(top) };
      host.style.left = pos.left + "px"; host.style.top = pos.top + "px"; host.style.right = "auto";
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      try { if (pos) chrome.storage.local.set({ etyPos: pos }); } catch (e) { /* ignoré */ }
    };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }

  function ensure() { if (!host) create(); }
  function hide() { if (host && host.isConnected) host.remove(); }
  function teardown() { clearInterval(timer); hide(); }

  function schedulePrefetch(key) {
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
      const c = ctx();
      // Avec la traduction, pas de préchargement : le modèle ne peut se télécharger qu'après un clic de l'utilisateur.
      if (!c || c.key !== key || !host || !host.isConnected || S.showTranscript === false || S.translateTo) return;
      getData(false, { allowDom: false }).catch(() => { /* l'erreur s'affichera au clic sur Copier */ });
    }, 1200);
  }

  function tick() {
    if (!alive()) { teardown(); return; }
    const vc = ctx();
    const lc = vc ? null : listCtx();
    const c = vc || lc;
    // Plein écran ou masqué : on s'efface
    if (!c || !S.autoShow || dismissed.has(c.key) || document.fullscreenElement) {
      hide();
      if (!document.fullscreenElement) curKey = c ? c.key : null;
      return;
    }
    ensure();
    listMode = !vc;
    ui.panel.classList.toggle("lm", listMode);
    curCtx = vc;
    place(vc ? vc.platform : "list");
    if (listMode) listCount = listIds().length;
    if (c.key !== curKey) {
      curKey = c.key;
      qOpen = false;
      vData = null; vSel = new Set(); vLast = null;
      if (viewerOpen) setViewer(false);
      setStatus("");
      if (vc) schedulePrefetch(c.key);
    }
    renderDl();
    applyTheme();
  }

  /* ------------------------------------------------------------ messages */

  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (!m || !m.type) return;
    if (m.type === "ety-status") {
      const c = ctx();
      reply(c ? {
        ok: true, platform: c.platform, label: ETY_PLATFORM_LABELS[c.platform], id: c.id, dlUrl: dlUrl(c),
        title: document.title.replace(/^\(\d+\)\s*/, "").replace(/\s*[-|]\s*(YouTube|TikTok|Instagram).*$/i, "")
      } : { ok: false });
      return;
    }
    if (m.type === "ety-get") {
      getData(!!m.force).then((d) => reply({ ok: true, data: d })).catch((e) => reply({ ok: false, error: e.message }));
      return true;
    }
    if (m.type === "ety-copy" || m.type === "ety-dl") {
      const c = ctx();
      if (!c) return;
      dismissed.delete(c.key);
      ensure(); curCtx = c; place(c.platform);
      if (m.type === "ety-copy") run("copy"); else download("mp4", hasChoice() ? "1080" : undefined);
      return;
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    for (const k of Object.keys(changes)) S[k] = changes[k].newValue === undefined ? ETY_DEFAULTS[k] : changes[k].newValue;
    if (changes.lang) { cache.clear(); vData = null; vSel = new Set(); if (viewerOpen) setViewer(false); }
    translateChanged();
    renderState();
    tick();
  });

  /* ---------------------------------------------------------------- init */

  Promise.all([
    etyLoadSettings(),
    new Promise((r) => { try { chrome.storage.local.get({ etyPos: null }, r); } catch (e) { r({}); } })
  ]).then(([s, local]) => {
    S = s;
    lastTo = S.translateTo || "";
    pos = local.etyPos || null;
    tick();
    timer = setInterval(tick, 800);
    document.addEventListener("yt-navigate-finish", tick);
    document.addEventListener("fullscreenchange", tick);
    addEventListener("resize", tick);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
  });
})();
