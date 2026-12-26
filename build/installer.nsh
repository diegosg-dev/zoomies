; The installer keeps a copy of itself (150 MB) for updates. Gone with the app, but not during an update.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\zoomies-updater"
  ${endIf}
!macroend

; An AI program keeps one Zoomies.exe (cli.js) open after the window is closed, and may start it again at any
; moment. The check of electron-builder counts a single process as none in Windows PowerShell 5.1, and the update
; then fails on the locked file. So: close it now, and again whenever it comes back while this installer runs.
!define CLOSE_HELPERS "Get-CimInstance Win32_Process | ? { $$_.Name -eq '${APP_EXECUTABLE_FILENAME}' -and $$_.Path -and $$_.Path.StartsWith('$INSTDIR\', 'CurrentCultureIgnoreCase') -and $$_.CommandLine -match 'cli\.js' } | % { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"
!macro customInit
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "${CLOSE_HELPERS}"`
  Pop $0
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  ExecShell "" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" `-NoProfile -NonInteractive -C "while (Get-Process -Id $0 -ErrorAction SilentlyContinue) { ${CLOSE_HELPERS}; Start-Sleep -Milliseconds 200 }"` SW_HIDE
!macroend

; Without a window nobody can answer a message: give up, the next close tries again.
!macro stopWhenOldStays
  ${if} ${errors}
    DetailPrint "The uninstaller of the old version could not be started."
  ${elseif} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
    SetErrorLevel 2
    Quit
  ${endif}
!macroend
!macro customUnInstallCheck
  !insertmacro stopWhenOldStays
!macroend
!macro customUnInstallCheckCurrentUser
  !insertmacro stopWhenOldStays
!macroend
