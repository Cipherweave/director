Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
Name "Director"
OutFile "${OUT}\Director-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\Director"
SetCompressor /SOLID zlib
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Director"
!define MUI_ICON "icons\director.ico"
!define MUI_UNICON "icons\director.ico"
!define MUI_WELCOMEPAGE_TITLE "Install Director for your account"
!define MUI_WELCOMEPAGE_TEXT "Windows will warn about an unknown publisher because this installer is unsigned. Only continue if you trust your download.$\r$\n$\r$\nClose Director before installing. Your saved work stays in your Director data folder."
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
  IfFileExists "$INSTDIR\app\*.*" 0 install
  IfFileExists "$INSTDIR\app\.director-install" install
  MessageBox MB_OK "The Director app folder belongs to another program."
  Abort
  install:
  SetOutPath "$INSTDIR\app"
  File /r "${OUT}\win-unpacked\*.*"
  FileOpen $0 "$INSTDIR\app\.director-install" w
  FileWrite $0 "director.private.v1"
  FileClose $0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Director.lnk" "$INSTDIR\app\Director.exe"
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
  IfFileExists "$INSTDIR\app\.director-install" owned
  Abort
  owned:
  Delete "$INSTDIR\app\Director.exe"
  IfErrors busy
  RMDir /r "$INSTDIR\app"
  Delete "$SMPROGRAMS\Director.lnk"
  DeleteRegKey HKCU "${KEY}"
  MessageBox MB_YESNO|MB_DEFBUTTON2 "Also permanently delete your Director chats and settings?" /SD IDNO IDNO keep
  RMDir /r "$INSTDIR\data"
  keep:
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto done
  busy:
  MessageBox MB_OK "Close Director and run the uninstaller again."
  Abort
  done:
SectionEnd
