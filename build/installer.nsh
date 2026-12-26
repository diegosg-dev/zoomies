; The installer keeps a copy of itself (150 MB) for updates. Gone with the app, but not during an update.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\zoomies-updater"
  ${endIf}
!macroend

; An AI program keeps one Zoomies.exe (cli.js) open after the window is closed. The check of electron-builder
; counts a single process as none in Windows PowerShell 5.1, and the update then fails on the locked file.
!macro customInit
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "Get-CimInstance Win32_Process | ? { $$_.Name -eq '${APP_EXECUTABLE_FILENAME}' -and $$_.Path -and $$_.Path.StartsWith('$INSTDIR\', 'CurrentCultureIgnoreCase') -and $$_.CommandLine -match 'cli\.js' } | % { Stop-Process -Id $$_.ProcessId -Force }"`
  Pop $0
  Sleep 300
!macroend
