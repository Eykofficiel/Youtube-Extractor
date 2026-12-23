// Traducteur local (modèles Opus-MT de Helsinki-NLP, exécutés sur ce PC).
// Lancé par serveur.js ; une demande JSON par ligne sur l'entrée standard, réponses préfixées par "@@".
// Seuls le moteur (22 Mo, une fois) et les modèles (environ 110 Mo par paire de langues) viennent d'Internet.
// Moteur en WebAssembly : aucune DLL, donc pas besoin de Visual C++ sur un PC vierge.
globalThis.process = undefined; // sinon la bibliothèque se croit dans Node et cherche des DLL

const dossier = (nom) => new URL("../" + nom + "/", import.meta.url);
const MOTEUR = dossier("moteur");
const MODELES = dossier("modeles");
const SOURCE = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/";
const WASM = "ort-wasm-simd-threaded.jsep.wasm";
// Fichiers du moteur : taille et empreinte SHA-256 attendues
const FICHIERS = {
  "ort-wasm-simd-threaded.jsep.mjs": [44484, "08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9"],
  "ort-wasm-simd-threaded.jsep.wasm": [21596019, "c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39"],
  "transformers.min.js": [888173, "aa5002b70e789798da263f5f99c62bd3e8fcd0c119258a493c40c180648365fa"]
};

const modeles = new Map();
let courant = null; // demande en cours, pour les messages de progression
let pipeline = null;
let gardien = null;

const dire = (o) => {
  const octets = new TextEncoder().encode("@@" + JSON.stringify(o) + "\n");
  for (let n = 0; n < octets.length;) n += Deno.stdout.writeSync(octets.subarray(n));
};

// Pendant un téléchargement : sans nouvelle donnée pendant 60 s, on abandonne avec un message clair.
function surveiller(actif) {
  clearTimeout(gardien);
  if (!actif) return;
  gardien = setTimeout(() => {
    dire({ id: courant, fini: true, erreur: "Téléchargement du traducteur bloqué. Vérifiez la connexion Internet, l'antivirus ou le pare-feu, puis réessayez." });
    Deno.exit(1);
  }, 60000);
}

// Écrit à côté puis renomme : un téléchargement interrompu ne laisse jamais de fichier incomplet.
async function ecrire(url, donnees) {
  await Deno.mkdir(new URL("./", url), { recursive: true });
  const partiel = new URL(url.href + ".partiel");
  await Deno.writeFile(partiel, donnees);
  await Deno.rename(partiel, url);
}

const taille = async (url) => { try { return (await Deno.stat(url)).size; } catch { return -1; } };

async function preparerMoteur() {
  if (pipeline) return;
  const total = Object.values(FICHIERS).reduce((n, [t]) => n + t, 0);
  let recu = 0, affiche = -1;
  for (const [nom, [attendu, empreinte]] of Object.entries(FICHIERS)) {
    const cible = new URL(nom, MOTEUR);
    if (await taille(cible) === attendu) { recu += attendu; continue; }
    const r = await fetch(SOURCE + nom);
    if (!r.ok) throw new Error("téléchargement du moteur impossible (" + r.status + ")");
    const morceaux = [];
    for await (const m of r.body) {
      morceaux.push(m);
      recu += m.length;
      surveiller(true);
      const p = Math.min(100, Math.floor((recu / total) * 100));
      if (p !== affiche) { affiche = p; dire({ id: courant, etape: "moteur", progres: p }); }
    }
    const donnees = new Uint8Array(await new Blob(morceaux).arrayBuffer());
    const h = new Uint8Array(await crypto.subtle.digest("SHA-256", donnees));
    if ([...h].map((b) => b.toString(16).padStart(2, "0")).join("") !== empreinte) throw new Error("moteur téléchargé incorrect, réessayez");
    await ecrire(cible, donnees);
  }
  const lib = await import(new URL("transformers.min.js", MOTEUR).href);
  const { env } = lib;
  env.backends.onnx.wasm.wasmPaths = MOTEUR.href;
  env.backends.onnx.wasm.wasmBinary = (await Deno.readFile(new URL(WASM, MOTEUR))).buffer;
  env.backends.onnx.wasm.numThreads = 1;
  env.allowLocalModels = false;
  env.useBrowserCache = false;
  env.useCustomCache = true;
  // https://huggingface.co/<modèle>/resolve/main/<fichier> → modeles/<modèle>/<fichier>
  const fichier = (cle) => new URL(new URL(String(cle)).pathname.slice(1).replace("/resolve/main/", "/"), MODELES);
  env.customCache = {
    async match(cle) { try { return new Response(await Deno.readFile(fichier(cle))); } catch { return undefined; } },
    async put(cle, reponse) { await ecrire(fichier(cle), new Uint8Array(await reponse.arrayBuffer())); }
  };
  pipeline = lib.pipeline;
}

async function charger(nom) {
  if (!modeles.has(nom)) {
    surveiller(true);
    try {
      await preparerMoteur();
      const parts = {};
      let affiche = -1;
      modeles.set(nom, await pipeline("translation", nom, {
        dtype: "q8",
        device: "wasm",
        progress_callback: (p) => {
          surveiller(true);
          if (p.status !== "progress" || !/onnx/.test(p.file || "") || !p.total) return;
          parts[p.file] = [p.loaded, p.total];
          const v = Object.values(parts);
          const n = Math.floor((v.reduce((a, x) => a + x[0], 0) / v.reduce((a, x) => a + x[1], 0)) * 100);
          if (n > affiche) { affiche = n; dire({ id: courant, etape: "modele", progres: n }); }
        }
      }));
    } finally { surveiller(false); }
  }
  return modeles.get(nom);
}

// Liste des passages à faire pour aller de `de` vers `vers` (au besoin en passant par l'anglais).
async function chaine(de, vers) {
  if (de !== "en" && vers !== "en") {
    try { return [{ tr: await charger(`Xenova/opus-mt-${de}-${vers}`), prefixe: "" }]; }
    catch { return [...await chaine(de, "en"), ...await chaine("en", vers)]; }
  }
  if (de === "pt") return [{ tr: await charger("Xenova/opus-mt-ROMANCE-en"), prefixe: "" }];
  if (vers === "pt") return [{ tr: await charger("Xenova/opus-mt-en-ROMANCE"), prefixe: ">>pt<< " }];
  return [{ tr: await charger(`Xenova/opus-mt-${de}-${vers}`), prefixe: "" }];
}

const aGarder = (l) => /^\s*(?:[\[(][^\])]*[\])]|[♪♫\s]*)\s*$/.test(l);

// Les sous-titres coupent les phrases : on les regroupe (fin de phrase ou ~200 caractères).
function regrouper(lignes) {
  const groupes = [];
  let g = [], long = 0;
  for (const l of lignes) {
    if (aGarder(l)) { // ligne vide ou « [Musique] » : seule dans son groupe, recopiée telle quelle
      if (g.length) groupes.push(g);
      groupes.push([l]);
      g = []; long = 0;
      continue;
    }
    g.push(l);
    long += l.length + 1;
    if (long >= 200 || /[.!?…]["»”)]?$/.test(l.trim())) { groupes.push(g); g = []; long = 0; }
  }
  if (g.length) groupes.push(g);
  return groupes;
}

// Les modèles traduisent une phrase à la fois : avec plusieurs phrases, ils en oublient parfois.
function phrases(texte) {
  const sortie = [];
  for (const p of texte.split(/(?<=[.!?…]["»”)]?)\s+(?=[\p{Lu}\d"«“¿¡(\[-])/u)) {
    const avant = sortie[sortie.length - 1];
    // « Dr. Smith », « J. Doe » : ce point ne termine pas la phrase
    if (avant && /(?:^|\s)(?:Mr|Mrs|Ms|Dr|St|Sr|Sra|Jr|Prof|vs|No|M|\p{Lu})\.$/u.test(avant)) sortie[sortie.length - 1] = avant + " " + p;
    else sortie.push(p);
  }
  return sortie;
}

// Redistribue la phrase traduite sur les lignes d'origine, en proportion de leur longueur.
function repartir(texte, origines) {
  const mots = texte.split(/\s+/).filter(Boolean);
  const total = origines.reduce((n, l) => n + l.length, 0) || 1;
  let cumul = 0, debut = 0;
  return origines.map((l, i) => {
    cumul += l.length;
    const fin = i === origines.length - 1 ? mots.length : Math.round((cumul / total) * mots.length);
    const part = mots.slice(debut, fin).join(" ");
    debut = fin;
    return part;
  });
}

async function traduire({ id, de, vers, lignes }) {
  courant = id;
  const etapes = await chaine(de, vers);
  const groupes = regrouper(lignes);
  const sortie = [];
  dire({ id, etape: "traduction", progres: 0 });
  let affiche = 0;
  for (const g of groupes) {
    if (aGarder(g[0])) { sortie.push(g[0]); continue; }
    // Une phrase par appel : en lot, les phrases courtes ressortent répétées (« Bom dia. Bom dia. Bom dia. »).
    const traduites = [];
    for (let texte of phrases(g.join(" ").trim())) {
      for (const e of etapes) texte = (await e.tr(e.prefixe + texte))[0].translation_text;
      traduites.push(texte);
    }
    sortie.push(...repartir(traduites.join(" "), g));
    const p = Math.round((sortie.length / lignes.length) * 100);
    if (p !== affiche) { affiche = p; dire({ id, etape: "traduction", progres: p }); }
  }
  return sortie;
}

let reste = "";
for await (const morceau of Deno.stdin.readable.pipeThrough(new TextDecoderStream())) {
  reste += morceau;
  let n;
  while ((n = reste.indexOf("\n")) >= 0) {
    const ligne = reste.slice(0, n);
    reste = reste.slice(n + 1);
    if (!ligne.trim()) continue;
    let d = {};
    try {
      d = JSON.parse(ligne);
      dire({ id: d.id, fini: true, lignes: await traduire(d) });
    } catch (e) {
      const m = String((e && e.message) || e);
      dire({ id: d.id, fini: true, erreur: /fetch|error sending|connection|dns/i.test(m)
        ? "téléchargement impossible. Vérifiez la connexion Internet, l'antivirus ou le pare-feu, puis réessayez."
        : m.slice(0, 300) });
    }
  }
}
