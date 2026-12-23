/* Youtube Extractor — popup (transcription + téléchargement). */
(async () => {
  const $ = (s) => document.querySelector(s);
  const CONTENT_FILES = ["src/shared/settings.js", "src/content/extractors.js", "src/content/main.js"];
  const SUPPORTED = /^https:\/\/(www\.(youtube|tiktok|instagram)|m\.youtube|music\.youtube)\.com\//;
  const MAJ_MAX = 8 * 60 * 1000;
  const NOM_Q = { 1080: "1080p", 2160: "4K" };
  const TEXTES = {
    attente: "Préparation…", preparation: "Préparation…", analyse: "Préparation…",
    choix: "Choisir le dossier…", finalisation: "Finalisation…", termine: "✔ Fini", erreur: "⚠ Échec"
  };

  let S = await etyLoadSettings();
  let tab = null;
  let videoUrl = null, videoTitle = "", isYoutube = false;
  let majDepuis = 0, chkModifie = 0;

  const bg = (m) => chrome.runtime.sendMessage(m).catch(() => ({ ok: false, horsLigne: true }));

  /* -------------------------------------------------------------- thème */
  function applyTheme() {
    const dark = S.theme === "dark" || (S.theme === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  }
  applyTheme();

  /* ------------------------------------------------------------ réglages */
  const debounce = (fn, ms) => { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; };

  document.querySelectorAll("[data-k]").forEach((el) => {
    const k = el.dataset.k;
    if (el.type === "checkbox") el.checked = !!S[k];
    else el.value = S[k] == null ? "" : S[k];

    const save = () => {
      if (el.type === "checkbox") S[k] = el.checked;
      else if (k === "aiPromptText" || k === "theme") S[k] = el.value;
      else S[k] = el.value.trim().toLowerCase();
      etySaveSetting(k, S[k]);
      if (k === "theme") applyTheme();
      if (k === "aiPrompt") $("#ai-box").classList.toggle("show", S.aiPrompt);
      if (k === "download") $("#dl").hidden = !S.download;
    };
    el.addEventListener(el.tagName === "TEXTAREA" || el.type === "text" ? "input" : "change", debounce(save, el.type === "checkbox" ? 0 : 300));
  });
  $("#ai-box").classList.toggle("show", S.aiPrompt);
  $("#dl").hidden = !S.download;
  $("#ai-reset").addEventListener("click", () => {
    $('[data-k="aiPromptText"]').value = ETY_DEFAULT_PROMPT;
    S.aiPromptText = ETY_DEFAULT_PROMPT;
    etySaveSetting("aiPromptText", ETY_DEFAULT_PROMPT);
  });

  /* ------------------------------------------------------------- messages */
  function setCard(kind, title, sub) {
    $("#status").className = "card " + kind;
    $("#st-title").textContent = title;
    $("#st-sub").textContent = sub || "";
  }
  let msgTimer = null;
  function setMsg(text, kind = "", ms = 0) {
    $("#msg").className = "msg " + kind;
    $("#msg").textContent = text;
    clearTimeout(msgTimer);
    if (ms) msgTimer = setTimeout(() => { $("#msg").textContent = ""; }, ms);
  }

  async function sendTab(msg) {
    try {
      return await chrome.tabs.sendMessage(tab.id, msg);
    } catch (e) {
      // Onglet ouvert avant l'installation : on injecte le script puis on réessaie.
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_FILES });
      return await chrome.tabs.sendMessage(tab.id, msg);
    }
  }

  /* --------------------------------------------------------- vidéo ouverte */
  function plateformeDe(url) {
    try {
      const u = new URL(url);
      const hote = u.hostname.replace(/^(www|m|music)\./, "");
      if (hote === "youtu.be") return "youtube";
      if (hote === "youtube.com") {
        return (u.pathname === "/watch" && u.searchParams.get("v")) || /^\/(shorts|live)\/[\w-]{11}/.test(u.pathname) ? "youtube" : null;
      }
      if (hote === "tiktok.com") return /^\/@[\w.-]*\/video\/\d+/.test(u.pathname) ? "tiktok" : null;
      if (hote === "instagram.com") return /^\/(?:[\w.]+\/)?(reels?|p|tv)\/[\w-]{5,}/.test(u.pathname) ? "instagram" : null;
    } catch (e) { /* ignoré */ }
    return null;
  }

  try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch (e) { tab = null; }
  try { majDepuis = (await chrome.storage.local.get("majDepuis")).majDepuis || 0; } catch (e) { /* ignoré */ }

  const onSupported = !!(tab && SUPPORTED.test(tab.url || ""));
  if (!onSupported) {
    setCard("off", "Aucune vidéo compatible", "Ouvrez une vidéo YouTube, un Short, un Reel ou un TikTok.");
  } else {
    try {
      const st = await sendTab({ type: "ety-status" });
      if (st && st.ok) {
        setCard("ok", st.title || "Vidéo détectée", st.label + " détecté");
        $("#copy").disabled = $("#dl").disabled = false;
        videoUrl = st.dlUrl || (tab.url && plateformeDe(tab.url) ? tab.url : null);
        videoTitle = st.title || "";
        isYoutube = /youtube\.com/.test(videoUrl || "");
      } else {
        setCard("off", "Aucune vidéo ouverte", "Ouvrez une vidéo pour la copier ou la télécharger.");
      }
    } catch (e) {
      setCard("off", "Page non prête", "Rechargez la page puis réessayez.");
    }
  }

  /* ------------------------------------------------------- transcription */
  async function act(kind) {
    $("#copy").disabled = $("#dl").disabled = true;
    setMsg("Récupération de la transcription…");
    try {
      const r = await sendTab({ type: "ety-get" });
      if (!r || !r.ok) throw new Error((r && r.error) || "Transcription introuvable.");
      const text = etyFormat(r.data, S);
      const words = etyWordCount(r.data).toLocaleString("fr-FR");
      if (kind === "dl") {
        etyDownload(text, etyFilename(r.data));
        setMsg(`✓ Fichier téléchargé · ${words} mots`, "ok");
      } else {
        const ok = await etyCopyText(text);
        if (!ok) throw new Error("Impossible d'accéder au presse-papiers.");
        setMsg(r.data.fallback ? "✓ Pas de transcription : légende copiée" : `✓ Copié · ${words} mots — collez où vous voulez !`, "ok");
      }
    } catch (e) {
      setMsg(e.message || String(e), "err");
    } finally {
      $("#copy").disabled = $("#dl").disabled = false;
    }
  }
  $("#copy").addEventListener("click", () => act("copy"));
  $("#dl").addEventListener("click", () => act("dl"));

  /* -------------------------------------------------------- téléchargement */
  async function telecharger(type, qualite) {
    const r = await bg({ cmd: "telecharger", url: videoUrl, type, qualite, titre: videoTitle });
    if (!r.ok && !r.horsLigne) setMsg(r.erreur || "Ça n'a pas marché.", "err", 5000);
    else if (r.ok) setMsg(type === "mp3" ? "Téléchargement du son lancé" : qualite ? `Téléchargement en ${NOM_Q[qualite]} lancé` : "Téléchargement de la vidéo lancé", "ok", 2500);
    $("#qualites").hidden = true;
    rafraichir();
  }

  $("#btn-mp4").addEventListener("click", () => {
    if (isYoutube) $("#qualites").hidden = !$("#qualites").hidden;
    else telecharger("mp4");
  });
  $("#btn-mp3").addEventListener("click", () => telecharger("mp3"));
  document.querySelectorAll(".qual").forEach((b) => b.addEventListener("click", () => telecharger("mp4", b.dataset.q)));

  $("#btn-ouvrir-dossier").addEventListener("click", () => bg({ cmd: "ouvrir" }));
  $("#btn-changer-dossier").addEventListener("click", async () => {
    const r = await bg({ cmd: "dossier" });
    if (r.ok) setMsg("Une fenêtre Windows s'ouvre pour choisir le dossier (regardez dans la barre des tâches).", "", 8000);
    else setMsg(r.erreur || "Impossible pour le moment.", "err", 5000);
  });
  $("#chk-demander").addEventListener("change", async (e) => {
    const r = await bg({ cmd: "demander", actif: e.target.checked });
    if (!r.ok) { e.target.checked = !e.target.checked; setMsg(r.erreur || "Impossible pour le moment.", "err", 5000); }
    chkModifie = Date.now();
  });
  $("#btn-maj").addEventListener("click", async () => {
    const r = await bg({ cmd: "maj" });
    if (!r.ok) { setMsg(r.erreur || "Impossible pour le moment.", "err", 5000); return; }
    majDepuis = Date.now();
    try { await chrome.storage.local.set({ majDepuis }); } catch (e) { /* ignoré */ }
    rafraichir();
  });

  function dateCourte(ms) {
    if (!ms) return "";
    const d = new Date(ms);
    const heure = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    return d.toDateString() === new Date().toDateString() ? `aujourd'hui à ${heure}` : `le ${d.toLocaleDateString("fr-FR")} à ${heure}`;
  }

  async function rafraichir() {
    const [p, r] = await Promise.all([bg({ cmd: "ping" }), bg({ cmd: "taches" })]);
    const enLigne = !!(p.ok && r.ok);
    const maj = p.ok ? p.maj : null;
    const majRecente = majDepuis && Date.now() - majDepuis < MAJ_MAX;
    const majEnCours = majRecente && (!enLigne || !maj || maj.etat === "en cours" || (maj.date || 0) < majDepuis);
    const actif = enLigne && !majEnCours;

    $("#prog").className = "prog " + (majEnCours ? "" : enLigne ? "ok" : "ko");
    $("#prog-txt").textContent = majEnCours ? "Mise à jour…" : enLigne ? "Prêt" : "Programme arrêté";
    $("#aide-hors-ligne").hidden = enLigne || majEnCours;

    const bandeau = $("#bandeau-maj");
    if (majEnCours) {
      bandeau.hidden = false;
      bandeau.className = "bandeau info";
      bandeau.textContent = (maj && maj.etat === "en cours" && maj.message ? maj.message : "Le programme redémarre…") + " Ça prend 1 à 3 minutes.";
    } else if (majRecente && maj && maj.etat !== "en cours") {
      bandeau.hidden = false;
      bandeau.className = "bandeau " + (maj.etat === "ok" ? "ok" : "erreur");
      bandeau.textContent = maj.etat === "ok" ? "✔ Mise à jour terminée, tout est à jour !" : `⚠ ${maj.message || "La mise à jour a échoué."}`;
    } else {
      bandeau.hidden = true;
    }

    const peutTelecharger = actif && !!videoUrl;
    $("#btn-mp4").disabled = $("#btn-mp3").disabled = !peutTelecharger;
    document.querySelectorAll(".qual").forEach((b) => (b.disabled = !peutTelecharger));
    $("#reglages").hidden = !enLigne;
    $("#btn-maj").disabled = $("#btn-changer-dossier").disabled = !actif;

    if (p.ok) {
      $("#dossier-chemin").textContent = p.dossier;
      const chk = $("#chk-demander");
      chk.disabled = !p.windows;
      if (Date.now() - chkModifie > 1500) chk.checked = !!p.demander;
      $("#versions").textContent = `Programme v${p.version}${p.ytdlp ? " · yt-dlp " + p.ytdlp : ""}`;
      $("#etat-maj").textContent = maj && maj.etat !== "en cours" && maj.date
        ? (maj.etat === "ok" ? `Dernière mise à jour : ${dateCourte(maj.date)}` : `Dernier essai raté ${dateCourte(maj.date)}`)
        : "yt-dlp se met aussi à jour tout seul à chaque démarrage du PC.";
    }

    const taches = enLigne ? r.taches : [];
    $("#historique").hidden = taches.length === 0;
    $("#liste").replaceChildren(...taches.map((t) => {
      const li = document.createElement("li");
      const pastille = document.createElement("span");
      pastille.className = `pastille ${t.type}`;
      pastille.textContent = t.type === "mp4" && t.qualite === "2160" ? "4K" : t.type.toUpperCase();
      const nom = document.createElement("span");
      nom.className = "nom";
      nom.textContent = t.fichier || t.titre || t.video;
      nom.title = nom.textContent;
      const etat = document.createElement("span");
      etat.className = "etat" + (t.etat === "termine" ? " fini" : t.etat === "erreur" ? " rate" : "");
      etat.textContent = t.etat === "telechargement" ? `${t.pourcent} %` : TEXTES[t.etat] || "…";
      if (t.essai > 1 && !["termine", "erreur"].includes(t.etat)) etat.textContent += ` (essai ${t.essai}/3)`;
      li.append(pastille, nom, etat);
      if (t.etat === "erreur" && t.erreur) {
        const d = document.createElement("div");
        d.className = "erreur-detail";
        d.textContent = t.erreur;
        li.append(d);
      } else if (t.etat !== "termine") {
        const barre = document.createElement("div");
        barre.className = `barre ${t.type}`;
        const rempli = document.createElement("div");
        rempli.style.width = `${t.pourcent}%`;
        barre.append(rempli);
        li.append(barre);
      }
      if (t.etat === "termine") {
        li.classList.add("cliquable");
        li.title = "Montrer le fichier dans le dossier";
        li.addEventListener("click", () => bg({ cmd: "ouvrir", id: t.id }));
      }
      return li;
    }));
  }

  rafraichir();
  setInterval(rafraichir, 900);
})();
