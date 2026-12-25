; The app was called Promptly Projects before 0.4 and lay in a folder of that name. Windows takes
; one with another name for another program, so its installer clears the old one away: a person has
; one app, and the data folder (%LOCALAPPDATA%\PromptlyProjects) is the same for both.
!ifndef BEFORE_NAME
  !define BEFORE_NAME "Promptly Projects"
  !define BEFORE_EXE "promptly-projects.exe"
!endif

; What Windows' settings show Promptly with among the browsers one can choose from, and what its
; pages open with. The names are also in src/links.rs. Choosing is only possible there, by hand.
!ifndef AS_BROWSER
  !define AS_BROWSER "Promptly"
  !define AS_PAGES "PromptlyHTML"
!endif

!macro TELL_WINDOWS_OF_BROWSERS
  ; SHCNE_ASSOCCHANGED
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro REGISTER_BROWSER
  Push $R2
  Push $R3
  ; Named here, as this file is read before the name is there.
  StrCpy $R3 "$INSTDIR\${MAINBINARYNAME}.exe"
  StrCpy $R2 "Software\Clients\StartMenuInternet\${AS_BROWSER}"
  WriteRegStr HKCU "$R2" "" "${AS_BROWSER}"
  WriteRegStr HKCU "$R2\DefaultIcon" "" "$R3,0"
  WriteRegStr HKCU "$R2\shell\open\command" "" '"$R3"'
  WriteRegStr HKCU "$R2\Capabilities" "ApplicationName" "${AS_BROWSER}"
  WriteRegStr HKCU "$R2\Capabilities" "ApplicationIcon" "$R3,0"
  WriteRegStr HKCU "$R2\Capabilities" "ApplicationDescription" "Your Promptly, and a browser with your passwords built in."
  WriteRegStr HKCU "$R2\Capabilities\StartMenu" "StartMenuInternet" "${AS_BROWSER}"
  WriteRegStr HKCU "$R2\Capabilities\URLAssociations" "http" "${AS_PAGES}"
  WriteRegStr HKCU "$R2\Capabilities\URLAssociations" "https" "${AS_PAGES}"
  WriteRegStr HKCU "$R2\Capabilities\FileAssociations" ".htm" "${AS_PAGES}"
  WriteRegStr HKCU "$R2\Capabilities\FileAssociations" ".html" "${AS_PAGES}"
  WriteRegStr HKCU "Software\RegisteredApplications" "${AS_BROWSER}" "$R2\Capabilities"
  StrCpy $R2 "Software\Classes\${AS_PAGES}"
  WriteRegStr HKCU "$R2" "" "${AS_BROWSER} page"
  WriteRegStr HKCU "$R2" "URL Protocol" ""
  WriteRegStr HKCU "$R2\DefaultIcon" "" "$R3,0"
  WriteRegStr HKCU "$R2\Application" "ApplicationName" "${AS_BROWSER}"
  WriteRegStr HKCU "$R2\Application" "ApplicationIcon" "$R3,0"
  WriteRegStr HKCU "$R2\shell\open\command" "" '"$R3" "%1"'
  WriteRegStr HKCU "Software\Classes\.htm\OpenWithProgids" "${AS_PAGES}" ""
  WriteRegStr HKCU "Software\Classes\.html\OpenWithProgids" "${AS_PAGES}" ""
  Pop $R3
  Pop $R2
  !insertmacro TELL_WINDOWS_OF_BROWSERS
!macroend

!macro UNREGISTER_BROWSER
  DeleteRegKey HKCU "Software\Clients\StartMenuInternet\${AS_BROWSER}"
  DeleteRegValue HKCU "Software\RegisteredApplications" "${AS_BROWSER}"
  DeleteRegKey HKCU "Software\Classes\${AS_PAGES}"
  DeleteRegValue HKCU "Software\Classes\.htm\OpenWithProgids" "${AS_PAGES}"
  DeleteRegValue HKCU "Software\Classes\.html\OpenWithProgids" "${AS_PAGES}"
  !insertmacro TELL_WINDOWS_OF_BROWSERS
!macroend

Var WasBefore

!macro NSIS_HOOK_PREINSTALL
  StrCpy $WasBefore ""
  ReadRegStr $WasBefore HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${BEFORE_NAME}" "InstallLocation"
  ; It is written there in quotes.
  ${If} $WasBefore != ""
    StrCpy $R0 $WasBefore 1
    ${If} $R0 == '"'
      StrCpy $WasBefore $WasBefore -1 1
    ${EndIf}
  ${EndIf}
  ${If} $WasBefore != ""
  ${AndIf} ${FileExists} "$WasBefore\${BEFORE_EXE}"
    !insertmacro CheckIfAppIsRunning "$WasBefore\${BEFORE_EXE}" "${BEFORE_NAME}"
    ; An update makes no shortcuts, as they are there already. Under this name they are not.
    StrCpy $UpdateMode 0
  ${Else}
    StrCpy $WasBefore ""
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; At an update too: the versions before this one did not say so.
  !insertmacro REGISTER_BROWSER
  ; The download's name has the address of the person's Promptly in it, as in
  ; "Promptly-Setup (home.example.org).exe". The app reads it once, checks it, and opens that
  ; one without asking (src/promptly/from_setup.rs).
  ${If} $UpdateMode <> 1
    ClearErrors
    FileOpen $R1 "$INSTDIR\installed-as.txt" w
    ${IfNot} ${Errors}
      FileWrite $R1 "$EXEFILE"
      FileClose $R1
    ${EndIf}
  ${EndIf}
  ${If} $WasBefore != ""
    ; Its own uninstaller, without questions: the program, its shortcuts and its entry in
    ; Windows' list of apps. It never touches the data folder.
    ExecWait '"$WasBefore\uninstall.exe" /S _?=$WasBefore' $R0
    ${If} $R0 = 0
      Delete "$WasBefore\uninstall.exe"
      RMDir "$WasBefore"
    ${EndIf}
  ${EndIf}
!macroend

; Written by the app itself ("Open when I sign in"). Kept when an update reinstalls over the top.
!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\installed-as.txt"
  RMDir "$INSTDIR"
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${BUNDLEID}"
    !insertmacro UNREGISTER_BROWSER
  ${EndIf}
!macroend
