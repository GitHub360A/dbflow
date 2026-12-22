' Set or restore the desktop Doubao shortcut launcher (v1.10.7).
' ASCII-only source: the shortcut name is matched with ChrW to avoid codepage issues.
' enable: route the shortcut through Launch-Doubao.vbs (DBFlow --companion first,
'         then Doubao with --remote-debugging-port=9222; never closes any process).
' disable: restore the original TargetPath / Arguments / WorkingDirectory from backup.
' Usage: cscript //nologo Set-Doubao-Debug-Shortcut.vbs enable|disable
Option Explicit
Dim sh, fso, desk, folder, file, lnk, key, bak, mode, s, appDir
Dim t, oldTarget, oldArgs, oldWork, lines, wired, cleanArgs
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
desk = sh.SpecialFolders("Desktop")
key = ChrW(&H8C46) & ChrW(&H5305) & ".lnk"   ' Doubao shortcut in Chinese
appDir = fso.GetParentFolderName(WScript.ScriptFullName) & "\"
bak = sh.ExpandEnvironmentStrings("%APPDATA%") & "\DBFlow\logs\doubao-shortcut-orig.txt"
mode = "enable"
If WScript.Arguments.Count > 0 Then mode = LCase(CStr(WScript.Arguments(0)))

lnk = ""
Set folder = fso.GetFolder(desk)
For Each file In folder.Files
  If LCase(Right(file.Name, 4)) = ".lnk" Then
    If InStr(1, file.Name, key, 0) > 0 Then
      lnk = file.Path
      Exit For
    End If
  End If
Next
If lnk = "" Then WScript.Quit 2
Set s = sh.CreateShortcut(lnk)
wired = (InStr(1, s.Arguments, "Launch-Doubao.vbs", 1) > 0)

If mode = "enable" Then
  If wired Then
    WScript.Echo "debug shortcut launcher already wired: " & lnk
    WScript.Quit 0
  End If
  If Not fso.FileExists(bak) Then
    cleanArgs = Replace(CStr(s.Arguments), " --remote-debugging-port=9222", "")
    cleanArgs = Trim(Replace(cleanArgs, "--remote-debugging-port=9222", ""))
    Set t = fso.CreateTextFile(bak, True)
    t.WriteLine s.TargetPath
    t.WriteLine cleanArgs
    t.WriteLine s.WorkingDirectory
    t.Close
  End If
  s.TargetPath = "C:\Windows\System32\wscript.exe"
  s.Arguments = """" & appDir & "Launch-Doubao.vbs"""
  s.WorkingDirectory = appDir
  s.Save
  WScript.Echo "debug shortcut launcher wired: " & lnk
Else
  If fso.FileExists(bak) Then
    Set t = fso.OpenTextFile(bak, 1)
    lines = Split(t.ReadAll, vbCrLf)
    t.Close
    If UBound(lines) >= 0 Then oldTarget = lines(0)
    If UBound(lines) >= 1 Then oldArgs = lines(1)
    If UBound(lines) >= 2 Then oldWork = lines(2)
    s.TargetPath = oldTarget
    s.Arguments = oldArgs
    s.WorkingDirectory = oldWork
    s.Save
    fso.DeleteFile bak
    WScript.Echo "shortcut restored from backup: " & lnk
  ElseIf wired Then
    s.Arguments = Trim(Replace(s.Arguments, "Launch-Doubao.vbs", ""))
    s.Save
    WScript.Echo "shortcut launcher argument removed"
  Else
    s.Arguments = Replace(s.Arguments, " --remote-debugging-port=9222", "")
    s.Arguments = Replace(s.Arguments, "--remote-debugging-port=9222", "")
    s.Save
    WScript.Echo "no backup found, debug port argument removed"
  End If
End If
