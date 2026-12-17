Option Explicit

Dim shell, fso, appDir, nodeExe, scriptPath, trigger, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

appDir = fso.GetParentFolderName(WScript.ScriptFullName)
nodeExe = "node.exe"

scriptPath = fso.BuildPath(appDir, "src\scheduled.js")
trigger = "scheduled"
If WScript.Arguments.Count > 0 Then trigger = WScript.Arguments(0)

command = Chr(34) & nodeExe & Chr(34) & " " & Chr(34) & scriptPath & Chr(34) & " " & trigger
WScript.Quit shell.Run(command, 0, True)
