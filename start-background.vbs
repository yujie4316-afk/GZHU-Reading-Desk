Option Explicit
Dim shell, fso, appDir, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = appDir
command = "cmd.exe /d /c " & Chr(34) & Chr(34) & appDir & "\start-background.cmd" & Chr(34) & Chr(34)
shell.Run command, 0, False
