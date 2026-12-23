---
name: youtube-extractor
description: Récupère la transcription (sous-titres) d'une vidéo, d'un Short, d'une playlist ou d'une chaîne YouTube, ou télécharge une vidéo en MP4 / un son en MP3, par commande, sans ouvrir de navigateur. À utiliser dès qu'on donne une URL YouTube à lire, résumer, citer, traduire ou télécharger.
---

# Youtube Extractor (CLI)

Outil en ligne de commande, **bien moins coûteux que de naviguer sur YouTube** : une commande, le texte sort sur stdout.
Lanceur : `__CLI__` (Deno requis, déjà installé).

## Transcription
```powershell
& "__CLI__" transcript <url|id> --no-header            # texte brut
& "__CLI__" transcript <url|id> -t -p                  # avec [mm:ss] et paragraphes
& "__CLI__" transcript <url|id> -l fr                  # piste de langue préférée (fr, en, es…)
& "__CLI__" transcript <url|id> --json                 # {id,title,author,url,lang,entries:[{start,text}]}
& "__CLI__" transcript <url|id> -f srt -o video.srt    # sous-titres SRT dans un fichier
& "__CLI__" transcript <url|id> --list-langs           # pistes disponibles
```
- Plusieurs URL ou une **playlist / chaîne** en une fois : `transcript "<url playlist>" --limit 20 -o transcripts\` (un fichier `<id>.txt` par vidéo).
- **Traduction** : lisez la transcription puis traduisez-la vous-même (c'est le plus fiable). `--translate fr` ne tente que la traduction officielle de YouTube, souvent refusée ; la CLI le signale sur stderr et renvoie le texte d'origine.

## Lister une playlist ou une chaîne
```powershell
& "__CLI__" playlist "<url playlist ou chaîne>" --limit 30 --json     # [{id,title,url}]
```
Seulement les premiers éléments de la page (~100 pour une playlist, ~30 pour une chaîne), sans pagination.

## Téléchargement (nécessite le dossier `programme/` installé via INSTALLER.bat)
```powershell
& "__CLI__" download <url|id> [--audio] [--quality 1080|2160] [-o dossier] [--json]
```
Imprime le chemin du fichier créé. Par défaut : dossier choisi dans les réglages du programme.

## Règles pratiques
- Sortie utile sur **stdout**, messages et erreurs sur **stderr**. Code de sortie 1 si au moins une vidéo a échoué (pas de sous-titres, vidéo privée…), 2 si mauvais usage.
- Une vidéo sans sous-titres ne peut pas être transcrite : le dire à l'utilisateur plutôt que d'inventer.
- Ne pas contourner cet outil en ouvrant YouTube dans un navigateur.
