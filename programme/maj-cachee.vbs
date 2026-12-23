' Lance la mise a jour (yt-dlp, FFmpeg, Deno) en arriere-plan, sans fenetre.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dossier = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dossier
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dossier & "\installer.ps1"" -Action maj", 0, False
