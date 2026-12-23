// Traducteur local (modèles Opus-MT de Helsinki-NLP, exécutés sur ce PC).
// Lancé par serveur.js ; une demande JSON par ligne sur l'entrée standard, réponses préfixées par "@@".
// Seul le téléchargement des modèles passe par Internet (Hugging Face, une fois par paire de langues).
import { pipeline, env } from "@huggingface/transformers";

env.cacheDir = decodeURIComponent(new URL("../modeles/", import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1");

const modeles = new Map();
let courant = null; // demande en cours, pour les messages de progression

const dire = (o) => Deno.stdout.writeSync(new TextEncoder().encode("@@" + JSON.stringify(o) + "\n"));

async function charger(nom) {
  if (!modeles.has(nom)) {
    modeles.set(nom, await pipeline("translation", nom, {
      dtype: "q8",
      progress_callback: (p) => {
        if (p.status === "progress" && /onnx/.test(p.file || "")) {
          dire({ id: courant, etape: "modele", progres: Math.round(p.progress) });
        }
      }
    }));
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

// Les sous-titres coupent les phrases : on les regroupe (fin de phrase ou ~200 caractères).
function regrouper(lignes) {
  const groupes = [];
  let g = [], long = 0;
  for (const l of lignes) {
    g.push(l);
    long += l.length + 1;
    if (long >= 200 || (/[.!?…]["»”)]?$/.test(l.trim()) && long >= 40)) { groupes.push(g); g = []; long = 0; }
  }
  if (g.length) groupes.push(g);
  return groupes;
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
  for (let i = 0; i < groupes.length; i += 8) {
    const lot = groupes.slice(i, i + 8);
    let textes = lot.map((g) => g.join(" ").trim() || ".");
    for (const e of etapes) {
      const r = await e.tr(textes.map((t) => e.prefixe + t));
      textes = r.map((x) => x.translation_text);
    }
    lot.forEach((g, k) => sortie.push(...repartir(textes[k], g)));
    dire({ id, etape: "traduction", progres: Math.round((sortie.length / lignes.length) * 100) });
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
      dire({ id: d.id, fini: true, erreur: String((e && e.message) || e).slice(0, 300) });
    }
  }
}
