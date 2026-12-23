/* Eyko's Youtube Transcript — extraction des transcriptions.
   Plateformes : YouTube (vidéos + Shorts), TikTok, Instagram Reels. */
(() => {
  const ETY = (window.ETY = window.ETY || {});

  /* ---------------------------------------------------------------- utils */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Décodage manuel : YouTube impose les Trusted Types, innerHTML/DOMParser y sont interdits.
  const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", laquo: "«", raquo: "»",
    eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—" };
  function decodeEntities(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try { return String.fromCodePoint(n); } catch (_) { return m; }
      }
      return NAMED[e.toLowerCase()] != null ? NAMED[e.toLowerCase()] : m;
    });
  }

  function clean(s) {
    return decodeEntities(String(s || ""))
      .replace(/[​‎‏]/g, "")
      .replace(/ /g, " ")
      .replace(/\s*\n\s*/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  function parseTs(str) {
    if (str == null) return null;
    const parts = String(str).trim().replace(",", ".").split(":").map(Number);
    if (parts.some((n) => Number.isNaN(n))) return null;
    return parts.reduce((acc, n) => acc * 60 + n, 0);
  }

  /** Extrait l'objet JSON qui suit `marker` dans `src` (accolades équilibrées). */
  function extractJsonAfter(src, marker) {
    const i = src.indexOf(marker);
    if (i < 0) return null;
    const start = src.indexOf("{", i + marker.length);
    if (start < 0) return null;
    let depth = 0, inStr = false, esc = false;
    for (let j = start; j < src.length; j++) {
      const c = src[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(src.slice(start, j + 1)); } catch (e) { return null; }
        }
      }
    }
    return null;
  }

  function findAll(obj, key, out = [], depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 60) return out;
    if (Array.isArray(obj)) {
      for (const v of obj) findAll(v, key, out, depth + 1);
      return out;
    }
    for (const k of Object.keys(obj)) {
      if (k === key) out.push(obj[k]);
      findAll(obj[k], key, out, depth + 1);
    }
    return out;
  }

  const findFirst = (obj, key) => findAll(obj, key)[0];

  /** fetch vers www.youtube.com. Depuis m.youtube.com / music.youtube.com (autre origine, donc CORS),
      la requête passe par le service worker, qui a la permission d'accès à www.youtube.com. */
  const YT_HOME = "https://www.youtube.com";
  async function yfetch(url, init = {}) {
    if (location.origin === YT_HOME) return fetch(url, init);
    const r = await chrome.runtime.sendMessage({
      type: "ety-yt", url,
      init: { method: init.method, headers: init.headers, body: init.body, credentials: init.credentials }
    });
    if (!r || !r.ok0) throw new Error((r && r.error) || "Requête YouTube impossible.");
    return { ok: r.ok, status: r.status, text: async () => r.text, json: async () => JSON.parse(r.text) };
  }

  async function bgFetch(url) {
    const r = await chrome.runtime.sendMessage({ type: "ety-fetch", url });
    if (!r || !r.ok) throw new Error((r && r.error) || "Échec du téléchargement des sous-titres.");
    return r.text;
  }

  /** WebVTT et SRT. */
  function parseVtt(txt) {
    const out = [];
    const blocks = String(txt || "").replace(/\r/g, "").split(/\n{2,}/);
    for (const b of blocks) {
      const lines = b.split("\n");
      const i = lines.findIndex((l) => l.includes("-->"));
      if (i < 0) continue;
      const start = parseTs(lines[i].split("-->")[0].trim().split(/\s/)[0]);
      const text = clean(lines.slice(i + 1).join(" ").replace(/<[^>]+>/g, ""));
      if (!text) continue;
      if (out.length && out[out.length - 1].text === text) continue;
      out.push({ start, text });
    }
    return out;
  }

  function dedupe(entries) {
    const out = [];
    for (const e of entries) {
      if (!e.text) continue;
      if (out.length && out[out.length - 1].text === e.text) continue;
      out.push(e);
    }
    return out;
  }

  /* ------------------------------------------------------------ détection */

  /** Fil TikTok (Pour toi, Abonnements, Explorer…) : la vidéo la plus visible à l'écran.
      Le lecteur porte l'id "xgwrapper-<index>-<videoId>". */
  function ttFeedVideoId() {
    let best = null, bestArea = 0;
    for (const el of document.querySelectorAll('[id^="xgwrapper-"]')) {
      const id = el.id.split("-").pop();
      if (!/^\d{8,}$/.test(id)) continue;
      const r = el.getBoundingClientRect();
      const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const hgt = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      const area = Math.max(0, w) * Math.max(0, hgt);
      if (area > bestArea) { bestArea = area; best = id; }
    }
    return bestArea > 0 ? best : null;
  }

  ETY.detectPlatform = function () {
    const h = location.hostname, p = location.pathname;
    if (/(^|\.)youtube\.com$/.test(h)) {
      if (p.startsWith("/shorts/")) return "shorts";
      if (p === "/watch" || /^\/live\/[\w-]{11}/.test(p)) return "youtube";
      return null;
    }
    if (/(^|\.)tiktok\.com$/.test(h)) {
      return /\/video\/\d+/.test(p) || ttFeedVideoId() ? "tiktok" : null;
    }
    if (/(^|\.)instagram\.com$/.test(h)) {
      if (/\/(reels?|tv)\/[\w-]+/.test(p)) return "instagram";
      if (/\/p\/[\w-]+/.test(p) && document.querySelector("video")) return "instagram";
      return null;
    }
    return null;
  };

  ETY.getVideoId = function (platform) {
    const p = location.pathname;
    switch (platform) {
      case "youtube": return new URLSearchParams(location.search).get("v") || (p.match(/^\/live\/([\w-]{11})/) || [])[1] || null;
      case "shorts": return (p.match(/^\/shorts\/([\w-]{6,})/) || [])[1] || null;
      case "tiktok": return (p.match(/\/video\/(\d+)/) || [])[1] || ttFeedVideoId();
      case "instagram": return (p.match(/\/(?:reels?|p|tv)\/([\w-]+)/) || [])[1] || null;
    }
    return null;
  };

  /* --------------------------------------------------------------- YouTube */

  function runsText(o) {
    if (!o) return "";
    if (o.simpleText) return o.simpleText;
    if (Array.isArray(o.runs)) return o.runs.map((r) => r.text).join("");
    return "";
  }

  /** Paramètres protobuf du panneau "PAmodern_transcript_view" :
      field 149 { 1: videoId, 3: 1, 6: vssId de la piste (ex ".fr", "a.en") } */
  function ytPanelParams(id, vss) {
    const enc = (s) => [...new TextEncoder().encode(s)];
    const inner = [0x0a, id.length, ...enc(id), 0x18, 0x01];
    if (vss) { const v = enc(vss); inner.push(0x32, v.length, ...v); }
    const all = [0xaa, 0x09, inner.length, ...inner];
    return btoa(String.fromCharCode(...all));
  }

  /** Choix de la piste : langue préférée si dispo, sinon langue d'origine (celle de l'auto-génération). */
  function ytPickVss(player, pref) {
    const tracks = (player && player.captions && player.captions.playerCaptionsTracklistRenderer &&
      player.captions.playerCaptionsTracklistRenderer.captionTracks) || [];
    if (!tracks.length) return null;
    const lc = (t) => (t.languageCode || "").toLowerCase();
    const label = (t) => runsText(t.name) || t.languageCode;
    if (pref) {
      const t = tracks.find((x) => lc(x) === pref && x.kind !== "asr") ||
                tracks.find((x) => lc(x).startsWith(pref) && x.kind !== "asr") ||
                tracks.find((x) => lc(x).startsWith(pref));
      if (t) return { vss: t.vssId, lang: label(t) };
    }
    const asr = tracks.find((t) => t.kind === "asr");
    const t = (asr && tracks.find((x) => x.kind !== "asr" && lc(x) === lc(asr))) || asr || tracks[0];
    return { vss: t.vssId, lang: label(t) };
  }

  /** Méthode utilisée par YouTube depuis fin 2026 : youtubei/v1/get_panel. */
  async function ytPanel(id, html, player, pref, hl) {
    const ver = (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || "2.20261105.05.01";
    const pick = ytPickVss(player, pref);
    const candidates = [];
    if (pick && pick.vss) candidates.push(ytPanelParams(id, pick.vss));
    const fromPage = (html.match(/"tag":"PAmodern_transcript_view"\},"globalConfiguration":\{"params":"([^"]+)"/) || [])[1];
    if (fromPage) candidates.push(decodeURIComponent(fromPage));
    candidates.push(ytPanelParams(id));

    for (const params of [...new Set(candidates)]) {
      try {
        const r = await yfetch("https://www.youtube.com/youtubei/v1/get_panel?prettyPrint=false", {
          method: "POST",
          credentials: "omit",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            context: { client: { clientName: "WEB", clientVersion: ver, hl: hl || "fr" } },
            panelId: "PAmodern_transcript_view",
            params
          })
        });
        if (!r.ok) continue;
        const j = await r.json();
        const entries = dedupe(findAll(j, "timelineItemViewModel").flatMap((t) =>
          (t.contentItems || [])
            .map((c) => c.transcriptSegmentViewModel)
            .filter(Boolean)
            .map((sg) => ({ start: parseTs(sg.timestamp || t.timestamp), text: clean(sg.simpleText || runsText(sg.text)) }))));
        if (entries.length) return { entries, lang: pick && pick.lang, source: "panel" };
      } catch (e) { /* candidat suivant */ }
    }
    throw new Error("Panneau de transcription indisponible.");
  }

  async function ytInnertube(html, hl) {
    const params = (html.match(/"getTranscriptEndpoint":\{"params":"([^"]+)"/) || [])[1];
    if (!params) throw new Error("Pas de transcription officielle.");
    const key = (html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1];
    const ver = (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || "2.20251101.00.00";
    let context = extractJsonAfter(html, '"INNERTUBE_CONTEXT":');
    if (!context || !context.client) context = { client: { clientName: "WEB", clientVersion: ver } };
    if (hl) context.client.hl = hl;

    const url = "https://www.youtube.com/youtubei/v1/get_transcript?prettyPrint=false" + (key ? "&key=" + key : "");
    for (const credentials of ["omit", "include"]) {
      try {
        const r = await yfetch(url, {
          method: "POST",
          credentials,
          headers: {
            "Content-Type": "application/json",
            "X-Youtube-Client-Name": "1",
            "X-Youtube-Client-Version": ver
          },
          body: JSON.stringify({ context, params })
        });
        if (!r.ok) continue;
        const j = await r.json();
        const segs = findAll(j, "transcriptSegmentRenderer");
        if (!segs.length) continue;
        const entries = dedupe(segs.map((sg) => ({
          start: Number(sg.startMs || 0) / 1000,
          text: clean(runsText(sg.snippet))
        })));
        const menu = findFirst(j, "subMenuItems");
        const lang = Array.isArray(menu) ? (menu.find((m) => m.selected) || {}).title : undefined;
        if (entries.length) return { entries, lang, source: "innertube" };
      } catch (e) { /* on tente la suite */ }
    }
    throw new Error("API de transcription indisponible.");
  }

  async function ytTracks(player, pref) {
    const tracks = (player && player.captions &&
      player.captions.playerCaptionsTracklistRenderer &&
      player.captions.playerCaptionsTracklistRenderer.captionTracks) || [];
    if (!tracks.length) throw new Error("Aucune piste de sous-titres.");
    const lc = (t) => (t.languageCode || "").toLowerCase();
    const asr = tracks.find((t) => t.kind === "asr");
    let pick = null, tlang = null;
    if (pref) {
      pick = tracks.find((t) => lc(t) === pref && t.kind !== "asr") ||
             tracks.find((t) => lc(t).startsWith(pref));
    }
    if (!pick) {
      pick = (asr && tracks.find((t) => t.kind !== "asr" && lc(t) === lc(asr))) || asr || tracks[0];
      if (pref && pick.isTranslatable) tlang = pref;
    }
    let url = pick.baseUrl + "&fmt=json3" + (tlang ? "&tlang=" + encodeURIComponent(tlang) : "");
    if (url.startsWith("/")) url = "https://www.youtube.com" + url;
    const r = await yfetch(url, { credentials: "include" });
    const txt = await r.text();
    if (!txt.trim()) throw new Error("Piste de sous-titres vide.");
    let entries = [];
    if (txt.trim().startsWith("{")) {
      const j = JSON.parse(txt);
      entries = (j.events || [])
        .filter((e) => e.segs)
        .map((e) => ({ start: (e.tStartMs || 0) / 1000, text: clean(e.segs.map((s) => s.utf8 || "").join("")) }));
    } else {
      if (!/^(<\?xml|<transcript|<timedtext)/i.test(txt.trim())) throw new Error("Réponse inattendue de YouTube.");
      entries = [...txt.matchAll(/<(?:text|p)\b([^>]*)>([\s\S]*?)<\/(?:text|p)>/g)].map((m) => {
        const st = (m[1].match(/\bstart="([\d.]+)"/) || [])[1];
        const t = (m[1].match(/\bt="(\d+)"/) || [])[1];
        return {
          start: st != null ? Number(st) : Number(t || 0) / 1000,
          text: clean(m[2].replace(/<[^>]+>/g, ""))
        };
      });
    }
    entries = dedupe(entries);
    const name = runsText(pick.name) + (tlang ? ` → ${tlang}` : "");
    return { entries, lang: name || pick.languageCode, source: "tracks" };
  }

  async function ytDom() {
    const sel = "ytd-transcript-segment-renderer, transcript-segment-view-model";
    let els = document.querySelectorAll(sel);
    let opened = false;
    if (!els.length) {
      const btn = document.querySelector("ytd-video-description-transcript-section-renderer button");
      if (!btn) throw new Error("Bouton de transcription introuvable.");
      btn.click();
      opened = true;
      for (let i = 0; i < 50 && !(els = document.querySelectorAll(sel)).length; i++) await sleep(150);
    }
    const entries = dedupe([...els].map((el) => {
      const ts = el.querySelector(".segment-timestamp, .ytwTranscriptSegmentViewModelTimestamp, [class*='Timestamp']:not([class*='A11y'])");
      const tx = el.querySelector(".segment-text, span[role='text'], [class*='segment-text'], yt-formatted-string");
      return { start: parseTs(ts && ts.textContent), text: clean((tx || el).textContent) };
    }));
    if (opened) {
      const close = document.querySelector(
        "ytd-engagement-panel-section-list-renderer[target-id*='transcript'] #visibility-button button");
      if (close) close.click();
    }
    if (!entries.length) throw new Error("Transcription vide.");
    return { entries, source: "dom" };
  }

  async function youtube(platform, id, s, opts) {
    const pref = (s.lang || "").trim().toLowerCase();
    const hl = pref || (document.documentElement.lang || "fr").split("-")[0];
    const res = await yfetch(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}&hl=${hl}`, { credentials: "include" });
    const html = await res.text();
    const player = extractJsonAfter(html, "ytInitialPlayerResponse = ");
    const vd = (player && player.videoDetails) || {};

    const status = player && player.playabilityStatus && player.playabilityStatus.status;
    const base = {
      platform: ETY_PLATFORM_LABELS[platform],
      title: vd.title || document.title.replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube$/, ""),
      author: vd.author,
      url: platform === "shorts" ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`
    };

    const steps = [() => ytPanel(id, html, player, pref, hl), () => ytInnertube(html, hl), () => ytTracks(player, pref)];
    // Traduction demandée : on essaie d'abord la piste de YouTube dans cette langue ou sa traduction automatique officielle.
    if (s.translateTo) steps.unshift(() => ytTracks(player, s.translateTo));
    const onThisPage = ETY.detectPlatform() === "youtube" && ETY.getVideoId("youtube") === id;
    if (opts.allowDom !== false && onThisPage) steps.push(ytDom);

    for (const step of steps) {
      try {
        const r = await step();
        if (r && r.entries && r.entries.length) return Object.assign({}, base, r);
      } catch (e) { /* stratégie suivante */ }
    }
    if (status && status !== "OK") throw new Error("Vidéo indisponible ou privée.");
    const hasAny = html.includes("getTranscriptEndpoint") || html.includes("PAmodern_transcript_view") ||
      !!(player && player.captions && player.captions.playerCaptionsTracklistRenderer);
    if (!hasAny) throw new Error("Cette vidéo n'a pas de sous-titres.");
    throw new Error("Transcription introuvable. Réessayez dans un instant.");
  }

  /* ---------------------------------------------------------------- TikTok */

  function ttParse(html) {
    for (const id of ["__UNIVERSAL_DATA_FOR_REHYDRATION__", "SIGI_STATE", "__NEXT_DATA__"]) {
      const m = html.match(new RegExp(`<script[^>]+id="${id}"[^>]*>([\\s\\S]*?)</script>`));
      if (m) { try { return JSON.parse(m[1]); } catch (e) { /* suivant */ } }
    }
    return null;
  }

  function ttItem(data, id) {
    if (!data) return null;
    const items = findAll(data, "itemStruct").filter(Boolean);
    let it = items.find((i) => String(i.id) === id) || null;
    if (!it) {
      const mod = findFirst(data, "ItemModule");
      if (mod && mod[id]) it = mod[id];
    }
    return it;
  }

  async function tiktok(platform, id, s) {
    let item = null;
    const el = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
    if (el) { try { item = ttItem(JSON.parse(el.textContent), id); } catch (e) { item = null; } }
    if (!item) {
      // "/@/video/<id>" fonctionne sans connaître l'auteur (utile dans le fil "Pour toi").
      const html = await (await fetch(`/@/video/${id}`, { credentials: "include" })).text();
      item = ttItem(ttParse(html), id);
    }
    if (!item) throw new Error("Impossible de lire les données de ce TikTok.");

    const v = item.video || {};
    const authorName = item.author && (item.author.uniqueId || (typeof item.author === "string" ? item.author : ""));
    let subs = (v.subtitleInfos || []).map((x) => ({
      lang: x.LanguageCodeName || x.LanguageID, url: x.Url, source: x.Source
    }));
    if (!subs.length && v.claInfo && Array.isArray(v.claInfo.captionInfos)) {
      subs = v.claInfo.captionInfos.map((x) => ({
        lang: x.language || x.languageCode, url: x.url || (x.urlList || [])[0], source: x.isAutoGen ? "ASR" : ""
      }));
    }
    subs = subs.filter((x) => x.url);
    if (!subs.length) throw new Error("Ce TikTok n'a pas de sous-titres.");

    const pref = (s.lang || "").trim().toLowerCase();
    const orig = v.claInfo && v.claInfo.originalLanguageInfo && v.claInfo.originalLanguageInfo.language;
    const low = (x) => String(x.lang || "").toLowerCase();
    const pick = (pref && subs.find((x) => low(x).startsWith(pref))) ||
                 (orig && subs.find((x) => low(x).startsWith(String(orig).toLowerCase().split("-")[0]))) ||
                 subs.find((x) => x.source === "ASR") || subs[0];

    const entries = parseVtt(await bgFetch(pick.url));
    if (!entries.length) throw new Error("Sous-titres TikTok vides.");
    return {
      platform: ETY_PLATFORM_LABELS[platform],
      title: clean(item.desc || ""),
      author: authorName ? "@" + authorName.replace(/^@/, "") : "",
      url: `https://www.tiktok.com/@${authorName || ""}/video/${id}`,
      lang: pick.lang,
      entries,
      source: "tiktok"
    };
  }

  /* ------------------------------------------------------------- Instagram */

  function igMediaId(code) {
    const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let n = 0n;
    for (const c of code.slice(0, 11)) n = n * 64n + BigInt(a.indexOf(c));
    return n.toString();
  }

  function igFindSubs(txt) {
    const m = String(txt).match(/"video_subtitles_uri":"((?:[^"\\]|\\.)*)"/);
    if (!m) return null;
    try { return JSON.parse('"' + m[1] + '"'); } catch (e) { return null; }
  }

  async function instagram(platform, id) {
    let info = null;
    try {
      const r = await fetch(`/api/v1/media/${igMediaId(id)}/info/`, {
        credentials: "include",
        headers: { "X-IG-App-ID": "936619743392459", "X-Requested-With": "XMLHttpRequest" }
      });
      if (r.ok) info = ((await r.json()).items || [])[0] || null;
    } catch (e) { info = null; }

    let uri = info && info.video_subtitles_uri;
    let caption = info && info.caption && info.caption.text;
    let author = info && info.user && info.user.username;

    if (!uri) {
      for (const sc of document.querySelectorAll('script[type="application/json"]')) {
        if (sc.textContent.includes(id) && (uri = igFindSubs(sc.textContent))) break;
      }
    }
    if (!uri || !caption) {
      try {
        const html = await (await fetch(`/reel/${id}/`, { credentials: "include" })).text();
        uri = uri || igFindSubs(html);
        if (!caption) {
          const m = html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]*)"/);
          if (m) caption = decodeEntities(m[1]);
        }
      } catch (e) { /* ignoré */ }
    }

    const base = {
      platform: ETY_PLATFORM_LABELS[platform],
      title: caption ? clean(caption).slice(0, 120) : `Reel ${id}`,
      author: author ? "@" + author : "",
      url: `https://www.instagram.com/reel/${id}/`
    };

    if (uri) {
      const entries = parseVtt(await bgFetch(uri));
      if (entries.length) return Object.assign(base, { entries, source: "instagram" });
    }
    if (caption && caption.trim()) {
      const entries = caption.split(/\n+/).map((t) => ({ start: null, text: t.trim() })).filter((e) => e.text);
      return Object.assign(base, { entries, fallback: true, source: "caption" });
    }
    throw new Error("Ce Reel n'a pas de sous-titres disponibles.");
  }

  /* ------------------------------------------------------------- dispatch */

  ETY.extract = async function (platform, id, settings, opts = {}) {
    const s = Object.assign({}, ETY_DEFAULTS, settings || {});
    switch (platform) {
      case "youtube":
      case "shorts": return youtube(platform, id, s, opts);
      case "tiktok": return tiktok(platform, id, s, opts);
      case "instagram": return instagram(platform, id, s, opts);
    }
    throw new Error("Plateforme non prise en charge.");
  };
})();
