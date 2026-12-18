Unicode true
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
  StrCmp $1 "director.private.v1" owned
  foreign:
  MessageBox MB_OK "The Director app folder belongs to another program." /SD IDOK
  Abort
  owned:
!macroend

!macro Shortcut
  StrCpy $3 ""
  StrCpy $4 "unknown"
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    StrCpy $1 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("$SMPROGRAMS\Director.lnk",0).r2'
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
Name "Director"
OutFile "${OUT}\Director-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\Director"
SetCompressor /SOLID zlib
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Director"
!define MUI_ICON "icons\director.ico"
!define MUI_UNICON "icons\director.ico"
!define MUI_WELCOMEPAGE_TITLE "Install Director for your account"
!define MUI_WELCOMEPAGE_TEXT "Windows will warn about an unknown publisher because this installer is unsigned. Only continue if you trust your download.$\r$\n$\r$\nDirector will close to save your sessions before updating. Your saved work stays in your Director data folder."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  StrCpy $INSTDIR "$LOCALAPPDATA\Director"
  ${IfNot} ${RunningX64}
    MessageBox MB_OK "Director requires 64 bit Windows."
    Abort
  ${EndIf}
FunctionEnd

Section
  SetShellVarContext current
  IfFileExists "$INSTDIR\Uninstall.exe" check
  IfFileExists "$INSTDIR\app\*.*" check install
  check:
  !insertmacro CheckOwner
  InitPluginsDir
  File "/oname=$PLUGINSDIR\close-for-update.exe" "${OUT}\..\close-for-update.exe"
  ClearErrors
  ExecWait '"$PLUGINSDIR\close-for-update.exe" "$INSTDIR\app\Director.exe"' $0
  IfErrors busy
  StrCmp $0 0 install
  busy:
  MessageBox MB_OK "Director could not finish closing. Your installation has not changed. Close Director and try again." /SD IDOK
  Abort
  install:
  SetOutPath "$INSTDIR\app"
  File /r "${OUT}\win-unpacked\*.*"
  FileOpen $0 "$INSTDIR\app\.director-install" w
  FileWrite $0 "director.private.v1"
  FileClose $0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfFileExists "$SMPROGRAMS\Director.lnk" 0 shortcut
  !insertmacro Shortcut
  StrCmp $3 "$INSTDIR\app\Director.exe" 0 ask
  StrCmp $4 "" shortcut
  ask:
  MessageBox MB_YESNO|MB_DEFBUTTON2 "Replace the existing Director Start menu shortcut?" /SD IDNO IDNO keep
  shortcut:
  CreateShortcut "$SMPROGRAMS\Director.lnk" "$INSTDIR\app\Director.exe"
  keep:
  WriteRegStr HKCU "${KEY}" "DisplayName" "Director"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\app\Director.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Director"
  !insertmacro CheckOwner
  !insertmacro Shortcut
  ClearErrors
  Delete "$INSTDIR\app\Director.exe"
  IfErrors busy
  !include "${OUT}\remove-files.nsh"
  Delete "$INSTDIR\app\.director-install"
  RMDir "$INSTDIR\app"
  StrCmp $3 "$INSTDIR\app\Director.exe" 0 keep
  StrCmp $4 "" 0 keep
  Delete "$SMPROGRAMS\Director.lnk"
  keep:
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto done
  busy:
  MessageBox MB_OK "Close Director and run the uninstaller again." /SD IDOK
  Abort
  done:
SectionEnd
