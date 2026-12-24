; The app was called Promptly Projects before 0.4 and lay in a folder of that name. Windows takes
; one with another name for another program, so its installer clears the old one away: a person has
; one app, and the data folder (%LOCALAPPDATA%\PromptlyProjects) is the same for both.
!ifndef BEFORE_NAME
  !define BEFORE_NAME "Promptly Projects"
  !define BEFORE_EXE "promptly-projects.exe"
!endif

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
  ${EndIf}
!macroend
