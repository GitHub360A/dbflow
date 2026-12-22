' Set or restore --remote-debugging-port on the desktop Doubao shortcut (v1.10.5)
' ASCII-only source: the shortcut name is matched with ChrW to avoid codepage issues.
' Usage: cscript //nologo Set-Doubao-Debug-Shortcut.vbs enable|disable
Option Explicit
Dim sh, fso, desk, folder, file, lnk, key, bak, mode, s, args, t, oldArgs, name
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
desk = sh.SpecialFolders("Desktop")
key = ChrW(&H8C46) & ChrW(&H5305) & ".lnk"   ' Doubao shortcut in Chinese
bak = sh.ExpandEnvironmentStrings("%APPDATA%") & "\DBFlow\logs\doubao-shortcut-args.txt"
mode = "enable"
If WScript.Arguments.Count > 0 Then mode = LCase(CStr(WScript.Arguments(0)))

lnk = ""
Set folder = fso.GetFolder(desk)
For Each file In folder.Files
  name = file.Name
  If LCase(Right(name, 4)) = ".lnk" Then
    If InStr(1, name, key, 0) > 0 Then
      lnk = file.Path
      Exit For
    End If
  End If
Next
If lnk = "" Then WScript.Quit 2
Set s = sh.CreateShortcut(lnk)
args = CStr(s.Arguments)

If mode = "enable" Then
  If InStr(1, args, "--remote-debugging-port=9222", 1) = 0 Then
    If Not fso.FileExists(bak) Then
      Set t = fso.CreateTextFile(bak, True)
      t.Write args
      t.Close
    End If
    If Len(args) > 0 Then args = args & " "
    s.Arguments = args & "--remote-debugging-port=9222"
    s.Save
    WScript.Echo "debug port argument added to " & lnk
  Else
    WScript.Echo "debug port argument already present"
  End If
Else
  If fso.FileExists(bak) Then
    Set t = fso.OpenTextFile(bak, 1)
    oldArgs = ""
    If Not t.AtEndOfStream Then oldArgs = t.ReadAll
    t.Close
    s.Arguments = oldArgs
    s.Save
    fso.DeleteFile bak
    WScript.Echo "shortcut arguments restored"
  Else
    s.Arguments = Replace(args, " --remote-debugging-port=9222", "")
    s.Arguments = Replace(s.Arguments, "--remote-debugging-port=9222", "")
    s.Save
    WScript.Echo "debug port argument removed"
  End If
End If
