param([string]$Action = 'installer')
# Téléchargeur YouTube — installation / lancement / désinstallation
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$prog      = $PSScriptRoot
$racine    = Split-Path -Parent $prog
$outils    = Join-Path $prog 'outils'
$extension = $racine   # le manifest.json de l'extension est à la racine du dossier
$vbs       = Join-Path $prog 'lancer-cache.vbs'
$raccourci = Join-Path ([Environment]::GetFolderPath('Startup')) 'Youtube Extractor.lnk'
$ancienRaccourci = Join-Path ([Environment]::GetFolderPath('Startup')) 'Telechargeur YouTube.lnk'
$api       = 'http://127.0.0.1:47823/ping'

function Etape($n, $total, $texte) { Write-Host ''; Write-Host " [$n/$total] $texte" -ForegroundColor Cyan }
function Ok($texte)    { Write-Host "       OK  $texte" -ForegroundColor Green }
function Info($texte)  { Write-Host "       $texte" -ForegroundColor Gray }
function Fin {
  Write-Host ''
  Read-Host ' Appuie sur Entrée pour fermer cette fenêtre' | Out-Null
}

function Programme-Tourne {
  try { $r = Invoke-RestMethod -Uri $api -TimeoutSec 2; return [bool]$r.ok } catch { return $false }
}

function Arreter-Programme {
  Get-CimInstance Win32_Process -Filter "Name='deno.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*serveur.js*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 500
}

function Lancer-Programme {
  if (Programme-Tourne) { return $true }
  if (-not (Test-Path (Join-Path $outils 'deno.exe'))) { return $false }
  Start-Process -FilePath "$env:WINDIR\System32\wscript.exe" -ArgumentList "`"$vbs`"" -WorkingDirectory $prog
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if (Programme-Tourne) { return $true }
  }
  return $false
}

function Telecharger($url, $destination) {
  for ($essai = 1; $essai -le 3; $essai++) {
    try {
      if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
        & curl.exe -L --fail --progress-bar --retry 2 -o "$destination" "$url"
        if ($LASTEXITCODE -eq 0) { return }
      } else {
        Invoke-WebRequest -Uri $url -OutFile $destination -UseBasicParsing
        return
      }
    } catch {}
    Info "Nouvel essai ($essai/3)..."
    Start-Sleep -Seconds 2
  }
  throw "Impossible de télécharger : $url`n       Vérifie ta connexion internet puis relance INSTALLER.bat."
}

# Sort seulement les fichiers utiles d'un zip (bien plus rapide que tout décompresser)
function Extraire($zip, [string[]]$noms, $vers = $outils) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [IO.Compression.ZipFile]::OpenRead($zip)
  try {
    foreach ($nom in $noms) {
      $entree = $archive.Entries | Where-Object { $_.Name -eq $nom } | Select-Object -First 1
      if (-not $entree) { throw "$nom introuvable dans le fichier téléchargé." }
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entree, (Join-Path $vers $nom), $true)
    }
  } finally { $archive.Dispose() }
}

# Télécharge yt-dlp, FFmpeg et Deno dans le dossier $vers
function Telecharger-Outils($vers, $temp) {
  New-Item -ItemType Directory -Force -Path $vers, $temp | Out-Null
  Etape 2 5 'Téléchargement de yt-dlp (le moteur de téléchargement)'
  Telecharger 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' (Join-Path $vers 'yt-dlp.exe')
  Ok 'yt-dlp prêt'

  Etape 3 5 'Téléchargement de FFmpeg (pour le MP3 et l''assemblage des vidéos) - le plus long'
  $zipFF = Join-Path $temp 'ffmpeg.zip'
  Telecharger 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip' $zipFF
  Info 'Décompression...'
  Extraire $zipFF 'ffmpeg.exe', 'ffprobe.exe' $vers
  Ok 'FFmpeg prêt'

  Etape 4 5 'Téléchargement de Deno (fait tourner le programme + nécessaire à yt-dlp pour YouTube)'
  $zipDeno = Join-Path $temp 'deno.zip'
  Telecharger 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip' $zipDeno
  Extraire $zipDeno 'deno.exe' $vers
  Ok 'Deno prêt'
}

$fichierMaj = Join-Path $prog 'maj.json'
function Ecrire-Maj($etat, $message) {
  $json = @{ etat = $etat; message = $message; date = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() } | ConvertTo-Json
  [IO.File]::WriteAllText($fichierMaj, $json, (New-Object Text.UTF8Encoding $false))
}

$fichierConfig = Join-Path $prog 'config.json'

function Lire-Dossier {
  try {
    $c = [IO.File]::ReadAllText($fichierConfig) | ConvertFrom-Json
    if ($c.dossier) { return [string]$c.dossier }
  } catch {}
  return $null
}

function Ecrire-Dossier($dossier) {
  $json = @{ dossier = $dossier } | ConvertTo-Json
  [IO.File]::WriteAllText($fichierConfig, $json, (New-Object Text.UTF8Encoding $false))
}

function Dossier-Par-Defaut {
  $dl = $null
  try { $dl = (New-Object -ComObject Shell.Application).Namespace('shell:Downloads').Self.Path } catch {}
  if (-not $dl) { $dl = Join-Path $env:USERPROFILE 'Downloads' }
  return (Join-Path $dl 'YouTube')
}

# =====================================================================
#  LANCER
# =====================================================================
if ($Action -eq 'lancer') {
  $Host.UI.RawUI.WindowTitle = 'Youtube Extractor'
  Write-Host ''
  if (-not (Test-Path (Join-Path $outils 'yt-dlp.exe'))) {
    Write-Host ' Le programme n''est pas encore installé : double-clique d''abord sur INSTALLER.bat' -ForegroundColor Yellow
    Fin; exit
  }
  if (Lancer-Programme) {
    Write-Host ' C''est bon, le programme tourne !' -ForegroundColor Green
    Write-Host ' Tu peux fermer cette fenêtre et télécharger tes vidéos.' -ForegroundColor Gray
    Start-Sleep -Seconds 4
  } else {
    Write-Host ' Le programme n''a pas réussi à démarrer.' -ForegroundColor Red
    Write-Host ' Relance INSTALLER.bat, ça répare tout.' -ForegroundColor Yellow
    Fin
  }
  exit
}

# Ancien fichier CHANGER-DOSSIER.bat (versions précédentes) : c'est maintenant dans le menu de l'extension
if ($Action -eq 'dossier') {
  Write-Host ''
  Write-Host ' Le changement de dossier se fait maintenant depuis le menu de l''extension :' -ForegroundColor Yellow
  Write-Host ' clique sur l''icône de l''extension > Réglages > Changer...' -ForegroundColor White
  Write-Host ' (Tu peux supprimer le fichier CHANGER-DOSSIER.bat, il ne sert plus.)' -ForegroundColor Gray
  Fin; exit
}

# =====================================================================
#  MISE À JOUR SILENCIEUSE (lancée depuis le menu de l'extension)
# =====================================================================
if ($Action -eq 'maj') {
  $temp = Join-Path $env:TEMP ('telechargeur-yt-maj-' + [guid]::NewGuid().ToString('N'))
  $nouveaux = Join-Path $temp 'outils'
  try {
    Ecrire-Maj 'en cours' 'Téléchargement des nouvelles versions...'
    # 1) On télécharge tout à côté pendant que le programme continue de tourner
    Telecharger-Outils $nouveaux $temp
    # 2) On arrête le programme juste le temps de remplacer les fichiers
    Ecrire-Maj 'en cours' 'Installation...'
    Arreter-Programme
    foreach ($nom in 'yt-dlp.exe', 'ffmpeg.exe', 'ffprobe.exe', 'deno.exe') {
      $copie = $false
      for ($essai = 1; $essai -le 10 -and -not $copie; $essai++) {
        try { Copy-Item -LiteralPath (Join-Path $nouveaux $nom) -Destination (Join-Path $outils $nom) -Force; $copie = $true }
        catch { Start-Sleep -Milliseconds 700 }
      }
      if (-not $copie) { throw "Impossible de remplacer $nom (fichier utilisé)." }
    }
    Ecrire-Maj 'ok' 'Tout est à jour.'
  } catch {
    Ecrire-Maj 'erreur' ("La mise à jour a échoué : " + $_.Exception.Message)
  } finally {
    Lancer-Programme | Out-Null
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
  }
  exit
}

# =====================================================================
#  DÉSINSTALLER
# =====================================================================
if ($Action -eq 'desinstaller') {
  $Host.UI.RawUI.WindowTitle = 'Youtube Extractor - Désinstallation'
  Write-Host ''
  Arreter-Programme
  Remove-Item -LiteralPath $raccourci, $ancienRaccourci -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $outils -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host ' Programme arrêté et retiré du démarrage de Windows.' -ForegroundColor Green
  Write-Host ''
  Write-Host ' Il te reste 2 choses à faire toi-même :' -ForegroundColor Yellow
  Write-Host '   1. Dans ton navigateur, page des extensions : clique "Supprimer" sur Youtube Extractor'
  Write-Host '   2. Supprime ce dossier'
  Write-Host ''
  Write-Host ' Tes vidéos déjà téléchargées ne sont pas touchées.' -ForegroundColor Gray
  Fin; exit
}

# =====================================================================
#  INSTALLER
# =====================================================================
$Host.UI.RawUI.WindowTitle = 'Youtube Extractor - Installation'
Clear-Host
Write-Host ''
Write-Host '  ============================================' -ForegroundColor Red
Write-Host '     YOUTUBE EXTRACTOR  -  Installation' -ForegroundColor White
Write-Host '  ============================================' -ForegroundColor Red
Write-Host '  Ne ferme pas cette fenêtre, ça prend 1 à 3 minutes.' -ForegroundColor Gray

try {
  # Lancé depuis l'intérieur du zip sans l'extraire ?
  if ($racine -like "$env:TEMP*" -or $racine -like '*\AppData\Local\Temp\*') {
    Write-Host ''
    Write-Host ' STOP : tu as lancé le fichier directement depuis le .zip.' -ForegroundColor Red
    Write-Host ' Fais clic droit sur le .zip  >  "Extraire tout..."  puis relance INSTALLER.bat' -ForegroundColor Yellow
    Write-Host ' depuis le dossier extrait (mets-le par exemple dans Documents).' -ForegroundColor Yellow
    Fin; exit
  }

  $temp = Join-Path $env:TEMP ('telechargeur-yt-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $outils, $temp | Out-Null
  Get-ChildItem -LiteralPath $racine -Recurse -File | Unblock-File -ErrorAction SilentlyContinue

  Etape 1 5 'Arrêt de l''ancienne version (si elle tourne)'
  Arreter-Programme
  Ok 'Fait'

  Telecharger-Outils $outils $temp

  Etape 5 5 'Réglages et démarrage'
  $premiereFois = -not (Test-Path $fichierConfig)
  $dossierDl = Lire-Dossier
  if (-not $dossierDl) { $dossierDl = Dossier-Par-Defaut }
  New-Item -ItemType Directory -Force -Path $dossierDl | Out-Null
  Ecrire-Dossier $dossierDl
  Ok "Tes téléchargements iront dans : $dossierDl"
  Info '(Pour changer : menu de l''extension > Changer)'

  Remove-Item -LiteralPath $ancienRaccourci -Force -ErrorAction SilentlyContinue
  $ws = New-Object -ComObject WScript.Shell
  $sc = $ws.CreateShortcut($raccourci)
  $sc.TargetPath = "$env:WINDIR\System32\wscript.exe"
  $sc.Arguments = "`"$vbs`""
  $sc.WorkingDirectory = $prog
  $sc.Description = 'Youtube Extractor (programme local)'
  $sc.Save()
  Ok 'Démarre tout seul avec Windows (invisible, tu n''as rien à faire)'

  if (Lancer-Programme) { Ok 'Programme lancé' }
  else { throw 'Le programme ne démarre pas. Regarde le fichier programme\journal.txt' }

  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
  if (-not $premiereFois) {
    # Simple mise à jour : l'extension est déjà installée, pas besoin du guide.
    Write-Host ''
    Write-Host '  ============================================' -ForegroundColor Green
    Write-Host '     MISE À JOUR TERMINÉE !' -ForegroundColor White
    Write-Host '  ============================================' -ForegroundColor Green
    Write-Host ''
    Write-Host '  Tout est prêt, tu peux fermer cette fenêtre.' -ForegroundColor Gray
    Write-Host '  (Si les boutons ne changent pas sur YouTube : page des extensions > flèche de rechargement, puis F5.)' -ForegroundColor Gray
    Fin; exit
  }

  try { Set-Clipboard -Value $extension } catch {}
  $pageExt = 'chrome://extensions   (Edge : edge://extensions, Brave : brave://extensions, Opera : opera://extensions)'

  Write-Host ''
  Write-Host '  ============================================' -ForegroundColor Green
  Write-Host '     INSTALLATION TERMINÉE !' -ForegroundColor White
  Write-Host '  ============================================' -ForegroundColor Green
  Write-Host ''
  Write-Host '  Dernière étape : ajouter l''extension dans ton navigateur.' -ForegroundColor Yellow
  Write-Host ''
  Write-Host '   1. Dans un nouvel onglet, va sur :' -ForegroundColor White
  Write-Host "      $pageExt" -ForegroundColor Gray
  Write-Host '   2. Active le "Mode développeur" (en haut à droite)' -ForegroundColor White
  Write-Host '   3. Clique sur "Charger l''extension non empaquetée"' -ForegroundColor White
  Write-Host '   4. Dans la fenêtre qui s''ouvre, clique dans la barre d''adresse en haut,' -ForegroundColor White
  Write-Host '      fais Ctrl+V (le chemin est déjà copié), Entrée, puis "Sélectionner un dossier"' -ForegroundColor White
  Write-Host ''
  Write-Host "      Chemin : $extension" -ForegroundColor Gray
  Write-Host ''
  Write-Host '  Le guide complet est dans le fichier README.md du dossier.' -ForegroundColor Gray
  Write-Host ''
  $rep = Read-Host '  Ouvrir ce guide maintenant ? Tape O puis Entrée pour l''ouvrir, ou juste Entrée pour fermer'
  if ($rep -match '^\s*[oOyY]') {
    try { Start-Process -FilePath 'explorer.exe' -ArgumentList "`"$(Join-Path $racine 'README.md')`"" } catch {}
  }
  exit
} catch {
  Write-Host ''
  Write-Host ' ÇA N''A PAS MARCHÉ :' -ForegroundColor Red
  Write-Host " $($_.Exception.Message)" -ForegroundColor Yellow
  Write-Host ''
  Write-Host ' Vérifie ta connexion internet et relance INSTALLER.bat.' -ForegroundColor Gray
  Write-Host ' Si ton antivirus a bloqué quelque chose, autorise-le puis relance.' -ForegroundColor Gray
}
Fin
