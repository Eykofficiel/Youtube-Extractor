param([string]$Depart = '', [string]$Description = 'Choisis un dossier')
# Fenêtre Windows pour choisir un dossier (ouverte depuis le menu de l'extension ou au moment d'un téléchargement).
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()

# Fenêtre invisible « toujours au premier plan » pour que le choix ne s'ouvre pas derrière le navigateur
$proprio = New-Object System.Windows.Forms.Form
$proprio.TopMost = $true
$proprio.ShowInTaskbar = $false
$proprio.FormBorderStyle = 'None'
$proprio.Opacity = 0
$proprio.Size = New-Object System.Drawing.Size(1, 1)
$proprio.StartPosition = 'CenterScreen'
$proprio.Show()
$proprio.Activate()

$choix = New-Object System.Windows.Forms.FolderBrowserDialog
$choix.Description = $Description
$choix.ShowNewFolderButton = $true
if ($Depart -and (Test-Path -LiteralPath $Depart)) { $choix.SelectedPath = $Depart }

$resultat = $choix.ShowDialog($proprio)
$proprio.Close()
if ($resultat -ne [System.Windows.Forms.DialogResult]::OK -or -not $choix.SelectedPath) {
  'ANNULE'
  exit
}

# Chemin encodé en base64 pour ne jamais abîmer les accents
'DOSSIER:' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($choix.SelectedPath))
