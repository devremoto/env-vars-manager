!macro customInstall
  ; Register "env-vars" in Windows App Paths so Win+R -> "env-vars" launches the app directly
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\App Paths\env-vars.exe" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\App Paths\env-vars.exe" "Path" "$INSTDIR"

  ; Explicitly bind Start Menu and Desktop shortcuts to resources\icon.ico (preserving AppUserModelID)
  ; so Windows Jump Lists and Taskbar never display a stale cached Electron icon
  ${if} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
  ${if} ${FileExists} "$newDesktopLink"
    CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\icon.ico" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${endIf}

  ; Update any already-pinned Taskbar shortcut as well
  ${if} ${FileExists} "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk"
    CreateShortCut "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk" "$appExe" "" "$INSTDIR\resources\icon.ico" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk" "${APP_ID}"
  ${endIf}

  ; Refresh Windows Shell / Taskbar / Jump List icon cache immediately
  ExecWait '"$SYSDIR\ie4uinit.exe" -show'
  System::Call 'shell32.dll::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  DeleteRegKey SHCTX "Software\Microsoft\Windows\CurrentVersion\App Paths\env-vars.exe"
  ExecWait '"$SYSDIR\ie4uinit.exe" -show'
  System::Call 'shell32.dll::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend
