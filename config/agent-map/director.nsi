Unicode true
!ifdef DEV
!define PRODUCT "Director Dev"
!define MARKER "director-dev.private.v1"
!define ICONS "icons-dev"
!else
!define PRODUCT "Director"
!define MARKER "director.private.v1"
!define ICONS "icons"
!endif
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
!include "Win\COM.nsh"

!macro CheckOwner
  ClearErrors
  FileOpen $0 "$INSTDIR\app\.director-install" r
  IfErrors foreign
  FileRead $0 $1
  FileClose $0
  StrCmp $1 "${MARKER}" owned
  foreign:
  MessageBox MB_OK "The ${PRODUCT} app folder belongs to another program." /SD IDOK
  Abort
  owned:
!macroend

; What no list of this version knows: the names of the display files change with every version. Only the
; files right in the folder, and never through a link that somebody put there (0x400).
!macro RemoveOldFiles
  Delete "$INSTDIR\app\resources\app\release.json"
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\app\resources\app\ui\assets") i .r5'
  IntOp $5 $5 & 0x400
  ${If} $5 = 0
    Delete "$INSTDIR\app\resources\app\ui\assets\*.*"
    RMDir "$INSTDIR\app\resources\app\ui\assets"
  ${EndIf}
!macroend

!define HELPER "$INSTDIR\app\resources\app\bin\director"

; Chats call the small helper for Windows several times a second, and up to 1.4.15 a last signal could
; keep it starting itself without end. Windows never lets an open program be written, but it may be
; renamed: under its old name nothing starts any more, and what still runs ends by itself. Only this
; one file, by its full path; no program is stopped. $6 is 100 when it did not work.
!macro FreeHelper
  StrCpy $6 0
  ${DoWhile} $6 < 100
    Delete "${HELPER}.old.exe"
    ${IfNot} ${FileExists} "${HELPER}.exe"
      ${Break}
    ${EndIf}
    ClearErrors
    Rename "${HELPER}.exe" "${HELPER}.old.exe"
    ${IfNot} ${Errors}
      ${Break}
    ${EndIf}
    Sleep 100
    IntOp $6 $6 + 1
  ${Loop}
!macroend

; What still stays after five seconds goes with the next update.
!macro RemoveHelper
  StrCpy $7 0
  ${DoWhile} $7 < 50
    Delete "${HELPER}.old.exe"
    ${IfNot} ${FileExists} "${HELPER}.old.exe"
      ${Break}
    ${EndIf}
    Sleep 100
    IntOp $7 $7 + 1
  ${Loop}
!macroend

!macro Mark
  FileOpen $0 "$INSTDIR\app\.director-install" w
  FileWrite $0 "${MARKER}"
  FileClose $0
!macroend

!macro Shortcut
  StrCpy $3 ""
  StrCpy $4 "unknown"
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    StrCpy $1 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("$SMPROGRAMS\${PRODUCT}.lnk",0).r2'
      ${If} $2 = 0
        ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,0).r2'
        ${If} $2 = 0
          ${IShellLink::GetArguments} $0 '(.r4,${NSIS_MAX_STRLEN}).r2'
          ${If} $2 <> 0
            StrCpy $3 ""
          ${EndIf}
        ${Else}
          StrCpy $3 ""
        ${EndIf}
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
!macroend
Name "${PRODUCT}"
OutFile "${OUT}\${PRODUCT}-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\${PRODUCT}"
SetCompressor /SOLID zlib
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT}"
!define MUI_ICON "${ICONS}\director.ico"
!define MUI_UNICON "${ICONS}\director.ico"
!define MUI_WELCOMEPAGE_TITLE "Install ${PRODUCT} for your account"
!define MUI_WELCOMEPAGE_TEXT "Windows will warn about an unknown publisher because this installer is unsigned. Only continue if you trust your download.$\r$\n$\r$\n${PRODUCT} will close to save your sessions before updating. Your saved work stays in your ${PRODUCT} data folder."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var Updating

Function .onInstSuccess
  StrCmp $Updating "1" 0 done
  ClearErrors
  ExecWait '"$PLUGINSDIR\close-for-update.exe" --reopen "$INSTDIR\app\${PRODUCT}.exe"' $0
  IfErrors reopenFailed
  StrCmp $0 0 done
  reopenFailed:
  MessageBox MB_OK "${PRODUCT} was updated. Open it from the Start menu." /SD IDOK
  done:
FunctionEnd

Function .onInit
  StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCT}"
  ${IfNot} ${RunningX64}
    MessageBox MB_OK "${PRODUCT} requires 64 bit Windows."
    Abort
  ${EndIf}
FunctionEnd

Section
  SetShellVarContext current
  IfFileExists "$INSTDIR\Uninstall.exe" check
  ; Earlier uninstallers left files they did not know, and no marker. The list of updates is only ours.
  IfFileExists "$INSTDIR\app\${PRODUCT}.exe" check
  IfFileExists "$INSTDIR\.director-updates" 0 look
  !insertmacro RemoveOldFiles
  Goto install
  look:
  IfFileExists "$INSTDIR\app\*.*" check install
  check:
  !insertmacro CheckOwner
  InitPluginsDir
  File "/oname=$PLUGINSDIR\close-for-update.exe" "${OUT}\..\close-for-update.exe"
  ClearErrors
  ExecWait '"$PLUGINSDIR\close-for-update.exe" "$INSTDIR\app\${PRODUCT}.exe"' $0
  IfErrors busy
  StrCmp $0 0 0 busy
  !insertmacro FreeHelper
  IntCmp $6 100 busy update busy
  busy:
  MessageBox MB_OK "${PRODUCT} could not finish closing. Your installation has not changed. Close ${PRODUCT} and try again." /SD IDOK
  Abort
  update:
  StrCpy $Updating "1"
  !insertmacro RemoveOldFiles
  install:
  SetOutPath "$INSTDIR\app"
  ; Before the files: an install that broke off can be run again.
  !insertmacro Mark
  ClearErrors
  File /r "${OUT}\win-unpacked\*.*"
  IfErrors 0 +3
  MessageBox MB_OK "${PRODUCT} could not finish installing. Run the installer again." /SD IDOK
  Abort
  !insertmacro RemoveHelper
  ExecWait '"$INSTDIR\app\resources\app\bin\director.exe" --host updates record "${VERSION}" "$EXEPATH"' $0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfFileExists "$SMPROGRAMS\${PRODUCT}.lnk" 0 shortcut
  !insertmacro Shortcut
  StrCmp $3 "$INSTDIR\app\${PRODUCT}.exe" 0 ask
  StrCmp $4 "" shortcut
  ask:
  MessageBox MB_YESNO|MB_DEFBUTTON2 "Replace the existing ${PRODUCT} Start menu shortcut?" /SD IDNO IDNO keep
  shortcut:
  CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\app\${PRODUCT}.exe"
  keep:
  WriteRegStr HKCU "${KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\app\${PRODUCT}.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCT}"
  !insertmacro CheckOwner
  !insertmacro Shortcut
  ClearErrors
  Delete "$INSTDIR\app\${PRODUCT}.exe"
  IfErrors busy
  !insertmacro FreeHelper
  !insertmacro RemoveHelper
  !insertmacro RemoveOldFiles
  !include "${OUT}\remove-files.nsh"
  Delete "$INSTDIR\app\.director-install"
  RMDir "$INSTDIR\app"
  ; A file that is not ours stays, and the folder with it: it must still be known at the next install.
  ${If} ${FileExists} "$INSTDIR\app\*.*"
    !insertmacro Mark
  ${EndIf}
  StrCmp $3 "$INSTDIR\app\${PRODUCT}.exe" 0 keep
  StrCmp $4 "" 0 keep
  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  keep:
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto done
  busy:
  MessageBox MB_OK "Close ${PRODUCT} and run the uninstaller again." /SD IDOK
  Abort
  done:
SectionEnd
