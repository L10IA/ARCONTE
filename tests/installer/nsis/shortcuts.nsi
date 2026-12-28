; Exercises how build/installer.nsh treats shortcuts, on synthetic folders that
; stand in for the desktop and the Start menu. It never resolves $DESKTOP or
; $SMPROGRAMS: the shortcut paths come from the command line.
;
; Without BUILD_UNINSTALLER it reproduces the part of electron-builder's install
; section between extracting the files and customInstall, using the template's
; own addStartMenuLink and addDesktopLink macros.
;   /DIR=  /DESKTOP=<lnk>  /MENU=<lnk>  /KEEP=true|false  /DESKTOPBOX=0|1  /MENUBOX=0|1  /OUT=<file>
;
; With BUILD_UNINSTALLER it writes an uninstaller (UNOUT) that runs
; customUnInstall and then deletes the two shortcuts exactly as the template's
; uninstall section does.
;   /DESKTOP=<lnk>  /MENU=<lnk>  _?=<dir>
Unicode true
!include LogicLib.nsh
!include FileFunc.nsh
!addincludedir "${TEMPLATES}\include"
!addplugindir /x86-unicode "${PLUGINS}"
!include StdUtils.nsh
!include StrContains.nsh

; Same definitions electron-builder writes at the top of its script.
!macro _isUpdated _a _b _t _f
  ${StdUtils.TestParameter} $R9 "updated"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isUpdated `"" isUpdated ""`
!macro _isNoDesktopShortcut _a _b _t _f
  ${StdUtils.TestParameter} $R9 "no-desktop-shortcut"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isNoDesktopShortcut `"" isNoDesktopShortcut ""`

!define allowToChangeInstallationDirectory
!define APP_FILENAME "ARCONTE"
!define APP_ID "com.arconte.harness"
!define APP_DESCRIPTION "ARCONTE harness"
!define SHORTCUT_NAME "ARCONTE"
!define INSTALL_REGISTRY_KEY "${REGKEY}"
!define UNINSTALL_REGISTRY_KEY "${REGKEY}\Uninstall"
!define APP_EXECUTABLE_FILENAME "ARCONTE.exe"
!define UNINSTALL_FILENAME "Uninstall ARCONTE.exe"
!define ARCONTE_GENERATED_MANIFEST "${MANIFEST}"
!define PRODUCT_NAME "ARCONTE"
!define VERSION "0.0.0"
!define APP_INSTALLER_STORE_FILE "nsis-harness-updater\installer.exe"
; No harness program refers to the real RunOnce key.
!define ARCONTE_RUNONCE_KEY "${REGKEY}-runonce"
!define ARCONTE_BAR_RUN_KEY "${REGKEY}\SyntheticBarRun"
!define ARCONTE_UNINSTALLER_SHA256 "0000000000000000000000000000000000000000000000000000000000000000"

; Variables that electron-builder's installer.nsi and install section declare.
Var newStartMenuLink
Var oldStartMenuLink
Var newDesktopLink
Var oldDesktopLink
Var oldMenuDirectory
Var installMode
Var appExe
Var launchLink
Var keepShortcuts
Var HarnessOut

; No harness program names the real data folder.
!define ARCONTE_DATA_DIRECTORY "nsis-harness-data-never-created\state"
!include "${NSH}"
OutFile "${OUT}"
; Without version information Microsoft Defender takes some of these small test
; programs for unwanted software (PUADlManager:Win32/iBryteInstaller).
VIProductVersion 1.0.0.0
VIAddVersionKey ProductName "ARCONTE installer test harness"
VIAddVersionKey FileDescription "ARCONTE installer test harness"
VIAddVersionKey FileVersion "1.0.0.0"
VIAddVersionKey LegalCopyright "Test program, not for distribution"
RequestExecutionLevel user
SilentInstall silent
!insertmacro customHeader

!ifndef BUILD_UNINSTALLER
  !include "${TEMPLATES}\include\installer.nsh"

  Function .onInit
    StrCpy $installMode "CurrentUser"
    !insertmacro customInit
    ${GetParameters} $R0
    ${GetOptions} $R0 "/DIR=" $INSTDIR
    ${GetOptions} $R0 "/DESKTOP=" $newDesktopLink
    ${GetOptions} $R0 "/MENU=" $newStartMenuLink
    ${GetOptions} $R0 "/KEEP=" $keepShortcuts
    ${GetOptions} $R0 "/DESKTOPBOX=" $ArconteDesktopState
    ${GetOptions} $R0 "/MENUBOX=" $ArconteMenuState
    ${GetOptions} $R0 "/OUT=" $HarnessOut
    StrCpy $oldDesktopLink $newDesktopLink
    StrCpy $oldStartMenuLink $newStartMenuLink
    StrCpy $oldMenuDirectory ""
  FunctionEnd

  Section
    StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ; Stand-in for the extracted application.
    CreateDirectory "$INSTDIR"
    FileOpen $R1 "$appExe" w
    FileWrite $R1 "synthetic"
    FileClose $R1

    !insertmacro customFiles_x64
    !insertmacro addStartMenuLink $keepShortcuts
    !insertmacro addDesktopLink $keepShortcuts
    ${if} ${FileExists} "$newStartMenuLink"
      StrCpy $launchLink "$newStartMenuLink"
    ${else}
      StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${endIf}
    !insertmacro customInstall

    FileOpen $R1 $HarnessOut w
    FileWriteUTF16LE /BOM $R1 "$launchLink"
    FileClose $R1
    SetErrorLevel 0
  SectionEnd
!else
  SilentUnInstall silent

  Section
    WriteUninstaller "${UNOUT}"
  SectionEnd

  Section "un.Uninstall"
    ${GetParameters} $R0
    ${GetOptions} $R0 "/DESKTOP=" $oldDesktopLink
    ${GetOptions} $R0 "/MENU=" $oldStartMenuLink
    !insertmacro customUnInstall
    WinShell::UninstShortcut "$oldDesktopLink"
    Delete "$oldDesktopLink"
    WinShell::UninstShortcut "$oldStartMenuLink"
    Delete "$oldStartMenuLink"
  SectionEnd
!endif
