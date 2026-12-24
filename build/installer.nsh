; The installer keeps a copy of itself (150 MB) for updates. Gone with the app, but not during an update.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\zoomies-updater"
  ${endIf}
!macroend
