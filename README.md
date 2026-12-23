# Youtube Extractor

Extension (Manifest V3, Chrome / Brave / Edge / Opera / Vivaldi) + petit programme local + CLI : **transcriptions** et **téléchargements MP4 / MP3** de YouTube, Shorts, lives, TikTok et Instagram.

Sites : `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, TikTok, Instagram.

## Installation (un seul dossier)
0. Sur GitHub : **Code → Download ZIP**, puis décompressez dans un dossier que vous garderez (Windows uniquement).
1. Double-clic sur **INSTALLER.bat** : télécharge yt-dlp, FFmpeg et Deno dans `programme\outils`, lance le programme et le met au démarrage de Windows (il remplace l'ancien démarrage « Telechargeur YouTube » s'il existe).
2. Page des extensions (`chrome://extensions`, `opera://extensions`, `brave://extensions`) → Mode développeur → **Charger l'extension non empaquetée** → ce dossier (celui du `manifest.json`).
3. Désinstaller les anciennes extensions (Eyko's Youtube Transcript, Téléchargeur YouTube). **LANCER.bat** relance le programme à la main, **DESINSTALLER.bat** le retire.

Sans le programme local, la transcription fonctionne quand même ; seuls les téléchargements l'exigent.

## Interface
- **Une rangée de boutons** : `Copier la transcription` · `Afficher` · `Vidéo MP4` · `Son MP3` · flèche ▾. Sous le lecteur sur YouTube, flottante et déplaçable (poignée ⋮⋮) ailleurs.
- **Afficher** : transcription défilante ; cliquez sur des lignes (Maj = plage) ou sélectionnez du texte, puis « Copier la sélection ». Recherche, clic sur l'horodatage pour aller à ce moment, et choix de la langue de traduction directement dans l'en-tête.
- **Traduction** (liste « Traduire en » dans ▾, dans « Afficher » et dans le popup) : français, English, español, deutsch, italiano, português, depuis n'importe quelle langue détectée (es→fr, en→fr, fr→en…). Ordre : piste ou traduction officielle de YouTube, puis traduction **locale** de Chrome 138+ (API Translator : le texte ne quitte pas l'ordinateur, modèle téléchargé une fois au premier clic). **Tous navigateurs** (Chrome, Opera, Brave…) : quand YouTube ne fournit pas la traduction, c'est le programme local qui traduit (modèles Opus-MT, sur ce PC, rien n'est envoyé). Au premier usage il télécharge le moteur (environ 400 Mo) puis un modèle par paire de langues (environ 110 Mo). Le traducteur intégré du navigateur ne sert que si le programme ne tourne pas. Traduction par blocs pour garder le contexte, horodatages conservés, texte déjà dans la bonne langue non retraduit. Marche aussi dans « Afficher » et pour les listes.
- **Playlists et chaînes** : sur une page de playlist ou de chaîne, la rangée devient `Transcriptions (N)` · `Vidéos MP4 (N)` · `Sons MP3 (N)` (N = vidéos déjà chargées : faites défiler pour en charger plus). Les transcriptions sont regroupées dans un seul texte (copie, ou .txt via ▾) ; les téléchargements sont envoyés au programme (confirmation au-delà de 15).
- **Téléchargements dans le navigateur** : par défaut, chaque fichier terminé est remis au navigateur et apparaît dans sa liste « Téléchargements » (dossier de téléchargement du navigateur). Si « Choisir la destination à chaque fois » est coché (popup), la fenêtre « Enregistrer sous » du navigateur s'ouvre. Désactivable dans le popup > Interface (« Télécharger via le navigateur ») : le programme range alors les fichiers lui-même dans son dossier. Le fichier est d'abord créé dans programme\temp puis supprimé une fois le téléchargement du navigateur terminé.
- **Popup** (icône de l'extension) : actions, historique des téléchargements, tous les réglages. **Raccourcis** : `Alt+Maj+T` copier, `Alt+Maj+D` télécharger en MP4.
- L'ancienne extension « Téléchargeur YouTube », si elle est encore installée, voit ses boutons masqués.

## CLI (sans navigateur — pour Claude Code, scripts et autres projets)
```powershell
cli\yt-extract.cmd transcript <url|id|playlist|chaîne> [-l fr] [--translate fr] [-t] [-p] [-f text|json|srt] [-o fichier|dossier] [--limit N] [--json]
cli\yt-extract.cmd playlist <url> [--limit N] [--json]
cli\yt-extract.cmd download <url|id>... [--audio] [--quality 1080|2160] [-o dossier] [--json]
```
Résultat sur stdout, messages sur stderr, code de sortie 0/1/2. `--translate` n'utilise que la traduction officielle de YouTube (souvent refusée hors navigateur : la CLI le signale et renvoie l'original — dans ce cas, laissez Claude traduire).

**Skill Claude** : `claude\SKILL.md` décrit la CLI à Claude Code. Une copie avec le chemin absolu est installée dans `~\.claude\skills\youtube-extractor\` : tous les projets Claude Code de ce PC peuvent l'utiliser. Pour un autre PC, copier `claude\SKILL.md` et remplacer `__CLI__` par le chemin de `cli\yt-extract.cmd`.

## Formats vidéo
- **1080p** : H.264 + AAC, lu partout (Premiere Pro, téléphones...).
- **4K** : YouTube ne la propose qu'en VP9/AV1, que Premiere Pro ne lit pas. Le programme la convertit donc en MP4 H.264 + AAC (qualité CRF 18). Ça ajoute un temps de conversion (quelques minutes pour une vidéo de 3-4 min) pendant lequel le bouton reste sur « Finalisation ».

## Limites
- Il faut des sous-titres (manuels ou auto) ; beaucoup de Reels/TikTok n'en ont pas.
- Playlists/chaînes : seulement ce qui est chargé dans la page (extension) ou la première page (CLI : ~100 / ~30).
- YouTube change souvent ses API internes : `src/content/extractors.js` (et `cli/yt-extract.ts`) sont à ajuster si ça casse.

## Structure
```
manifest.json
INSTALLER.bat / LANCER.bat / DESINSTALLER.bat
programme/                 serveur local (Deno) + outils (yt-dlp, FFmpeg, Deno)
cli/yt-extract.ts|.cmd     CLI
claude/SKILL.md            skill Claude Code
src/background.js          pont vers le programme, CDN de sous-titres, relais YouTube (m. / music.), raccourcis
src/shared/settings.js     réglages, mise en forme, langues
src/content/extractors.js  extraction des transcriptions
src/content/main.js        rangée de boutons, visionneuse, traduction, listes
src/popup/                 popup
```

## Droits et vie privée
- Les conditions d'utilisation de YouTube interdisent le téléchargement hors de ses propres fonctions : n'utilisez cet outil que pour vos vidéos ou celles que vous avez le droit de copier.
- Le programme n'écoute que sur ce PC (`127.0.0.1`). Pour Instagram, l'extension lui transmet la session ouverte dans le navigateur ; elle est effacée après le téléchargement.
