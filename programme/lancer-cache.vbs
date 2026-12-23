' Lance le programme en arriere-plan, sans fenetre.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dossier = fso.GetParentFolderName(WScript.ScriptFullName)
Set env = sh.Environment("Process")
env("DENO_NO_UPDATE_CHECK") = "1"
env("DENO_DIR") = dossier & "\outils\cache-deno"
sh.CurrentDirectory = dossier
sh.Run """" & dossier & "\outils\deno.exe"" run -A --no-prompt """ & dossier & "\serveur.js""", 0, False
