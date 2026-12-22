' Desktop Doubao shortcut launcher (user session, no admin rights, v1.10.10).
' Order: bring up DBFlow local service first (serve / --companion, never closes
' Doubao or WorkBuddy), then launch Doubao with the debugging port enabled.
' Prefer the official outer launcher (Doubao\Doubao.exe) which forwards
' --remote-debugging-port; only fall back to app\Doubao.exe if the launcher is absent.
' If Doubao is already running, the existing instance is activated, never killed.
Option Explicit
Dim sh, fso, appDir, launcher, doubao
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

appDir = fso.GetParentFolderName(WScript.ScriptFullName) & "\"
launcher = appDir & "DBFlowLauncher.exe"
If Not fso.FileExists(launcher) Then WScript.Quit 1

doubao = "D:\Program Files\Doubao\Doubao.exe"
If Not fso.FileExists(doubao) Then doubao = "D:\Program Files\Doubao\app\Doubao.exe"

sh.Run """" & launcher & """ --companion", 0, False
If fso.FileExists(doubao) Then
  sh.Run """" & doubao & """ --remote-debugging-port=9222", 0, False
End If
