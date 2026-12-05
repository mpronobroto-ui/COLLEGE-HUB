Option Explicit
Dim shell, fso, appDir, startupDir, batPath, shortcut
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
batPath = fso.BuildPath(appDir, "START_COMPANION.bat")
If Not fso.FileExists(batPath) Then
  WScript.Echo "START_COMPANION.bat was not found beside this installer."
  WScript.Quit 1
End If
startupDir = shell.SpecialFolders("Startup")
Set shortcut = shell.CreateShortcut(fso.BuildPath(startupDir, "JARVIS Companion.lnk"))
shortcut.TargetPath = batPath
shortcut.WorkingDirectory = appDir
shortcut.WindowStyle = 1
shortcut.Description = "Visible JARVIS computer companion"
shortcut.Save
WScript.Echo "Startup shortcut installed for the current Windows user."
