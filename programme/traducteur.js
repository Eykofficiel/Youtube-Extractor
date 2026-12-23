// Pilote le processus de traduction (traducteur/traducteur.js) pour serveur.js.
const ICI = new URL("./traducteur/", import.meta.url);
const chemin = (u) => decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, "$1");
const LANGUES = ["fr", "en", "es", "de", "it", "pt"];
const travaux = new Map();
let proc = null, entree = null, repos = null;

function demarrer() {
  if (proc) return;
  proc = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--no-prompt", "--config", chemin(new URL("deno.json", ICI)), chemin(new URL("traducteur.js", ICI))],
    stdin: "piped", stdout: "piped", stderr: "inherit"
  }).spawn();
  entree = proc.stdin.getWriter();
  const moi = proc;
  (async () => {
    let reste = "";
    for await (const m of moi.stdout.pipeThrough(new TextDecoderStream())) {
      reste += m;
      let n;
      while ((n = reste.indexOf("\n")) >= 0) {
        const l = reste.slice(0, n);
        reste = reste.slice(n + 1);
        if (!l.startsWith("@@")) continue;
        const r = JSON.parse(l.slice(2));
        const t = travaux.get(r.id);
        if (t) Object.assign(t, r);
      }
    }
    // Processus arrêté : les travaux non terminés échouent.
    for (const t of travaux.values()) {
      if (!t.fini) Object.assign(t, { fini: true, erreur: "Le traducteur local s'est arrêté (vérifiez la connexion Internet au premier lancement)." });
    }
    if (proc === moi) proc = null;
  })();
}

// Libère la mémoire après 10 minutes sans traduction.
function programmerArret() {
  clearTimeout(repos);
  repos = setTimeout(() => {
    if ([...travaux.values()].some((t) => !t.fini)) return programmerArret();
    try { proc && proc.kill(); } catch { /* déjà arrêté */ }
    proc = null;
  }, 600000);
}

export async function lancerTraduction({ de, vers, lignes }) {
  if (!LANGUES.includes(de) || !LANGUES.includes(vers) || de === vers) {
    return { ok: false, erreur: "Langues non prises en charge par le traducteur local." };
  }
  if (!Array.isArray(lignes) || !lignes.length || lignes.length > 20000) return { ok: false, erreur: "Texte invalide." };
  demarrer();
  programmerArret();
  const id = crypto.randomUUID();
  travaux.set(id, { id, fini: false, etape: "preparation", progres: 0 });
  if (travaux.size > 20) travaux.delete(travaux.keys().next().value);
  await entree.write(new TextEncoder().encode(JSON.stringify({ id, de, vers, lignes: lignes.map((l) => String(l).replace(/\s+/g, " ")) }) + "\n"));
  return { ok: true, id };
}

export function etatTraduction(id) {
  const t = travaux.get(id);
  return t ? Object.assign({ ok: true }, t) : { ok: false, erreur: "Traduction introuvable." };
}
