; Compiles electron-builder's complete installer script (TEMPLATES\installer.nsi)
; together with build/installer.nsh, the way electron-builder assembles them, to
; exercise what happens before any of installer.nsh's own code can run: the
; start of .onInit and of un.onInit.
;
; It is not ARCONTE's installer: it has its own product name and registry
; identity (PRODUCT, a name unique to the run), no application inside, and it
; stops at the template's customCheckAppRunning hook, which is the first thing
; the install section does and the first thing a silent uninstaller does. At
; that point it writes $INSTDIR to the file given in /OUT= and exits with 0.
;
; With -DBUILD_UNINSTALLER it builds the program that writes the uninstaller
; (UNINSTALLER_OUT_FILE), as electron-builder's first compilation does.
;
; Like electron-builder, feed this script to makensis on standard input with
; TEMPLATES as the working directory: the template's own includes ("common.nsh",
; "multiUser.nsh") resolve against the working directory, and from anywhere
; else "multiUser.nsh" would find NSIS's unrelated MultiUser.nsh first.
Unicode true
!include "${TEMPLATES}\include\StdUtils.nsh"
!addincludedir "${TEMPLATES}\include"

; Same definitions electron-builder writes at the top of its script.
!macro _isUpdated _a _b _t _f
  ${StdUtils.TestParameter} $R9 "updated"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isUpdated `"" isUpdated ""`
!macro _isForceRun _a _b _t _f
  ${StdUtils.TestParameter} $R9 "force-run"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isForceRun `"" isForceRun ""`
!macro _isKeepShortcuts _a _b _t _f
  ${StdUtils.TestParameter} $R9 "keep-shortcuts"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isKeepShortcuts `"" isKeepShortcuts ""`
!macro _isNoDesktopShortcut _a _b _t _f
  ${StdUtils.TestParameter} $R9 "no-desktop-shortcut"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isNoDesktopShortcut `"" isNoDesktopShortcut ""`
!macro _isDeleteAppData _a _b _t _f
  ${StdUtils.TestParameter} $R9 "delete-app-data"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isDeleteAppData `"" isDeleteAppData ""`
!macro _isForAllUsers _a _b _t _f
  ${StdUtils.TestParameter} $R9 "allusers"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isForAllUsers `"" isForAllUsers ""`
!macro _isForCurrentUser _a _b _t _f
  ${StdUtils.TestParameter} $R9 "currentuser"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isForCurrentUser `"" isForCurrentUser ""`
!macro addLangs
  !insertmacro MUI_LANGUAGE "English"
  !insertmacro MUI_LANGUAGE "SpanishInternational"
!macroend

; What electron-builder defines for this project's configuration.
!define APP_ID "com.arconte.harness"
!define APP_GUID "${PRODUCT}"
!define UNINSTALL_APP_KEY "${PRODUCT}"
!define PRODUCT_NAME "${PRODUCT}"
!define PRODUCT_FILENAME "${PRODUCT}"
!define APP_FILENAME "${PRODUCT}"
!define APP_PACKAGE_NAME "${PRODUCT}"
!define APP_DESCRIPTION "NSIS harness"
!define /ifndef VERSION "0.0.0"
!define SHORTCUT_NAME "${PRODUCT}"
!define UNINSTALL_DISPLAY_NAME "${PRODUCT} ${VERSION}"
!define INSTALL_MODE_PER_ALL_USERS_REQUIRED
!define allowToChangeInstallationDirectory
!define MUI_WELCOMEFINISHPAGE_BITMAP "${NSISDIR}\Contrib\Graphics\Wizard\nsis3-metro.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${NSISDIR}\Contrib\Graphics\Wizard\nsis3-metro.bmp"
; A folder with one placeholder file stands in for the application; it is never extracted.
!define APP_BUILD_DIR "${PAYLOAD}"
!define ARCONTE_GENERATED_MANIFEST "${MANIFEST}"
; Everything the installer registers stays under keys of the harness's own.
!define APP_INSTALLER_STORE_FILE "${PRODUCT}-updater\installer.exe"
!define UNINSTALL_REGISTRY_KEY "Software\${PRODUCT}-uninstall"
!define ARCONTE_RUNONCE_KEY "Software\${PRODUCT}-runonce"
!define ARCONTE_BAR_RUN_KEY "Software\${PRODUCT}-bar-run"
; The data folder the uninstaller may be asked to clean is the harness's own:
; no harness program names the real one.
!define ARCONTE_DATA_DIRECTORY "${PRODUCT}-data\state"

!ifdef UPDATE_HARNESS
  ; Holds the uninstaller between removing the application and deleting the
  ; user's data, so that a case can lock the data exactly then. With
  ; /HOLD=<file> it creates that file and waits until somebody removes it.
  !ifdef BUILD_UNINSTALLER
    ; Without this declaration installer-data.nsh refuses the seam.
    !define ARCONTE_TEST_HARNESS
    !macro ArconteDataBeforePurge
      ${GetParameters} $R0
      ClearErrors
      ${GetOptions} $R0 "/HOLD=" $R1
      ${IfNot} ${Errors}
        FileOpen $R2 "$R1" w
        FileClose $R2
        StrCpy $R2 0
        ${DoWhile} ${FileExists} "$R1"
          Sleep 100
          IntOp $R2 $R2 + 1
          ${If} $R2 > 200
            ${ExitDo}
          ${EndIf}
        ${Loop}
      ${EndIf}
      ClearErrors
    !macroend
  !endif
  ; The whole installation runs, on a synthetic application, with the shortcuts
  ; sent to the folders given in /DESKTOP= and /MENU= instead of the real ones.
  ; This is the first thing the install section does after working out the
  ; real shortcut paths.
  !macro customCheckAppRunning
    !ifndef BUILD_UNINSTALLER
      ${GetParameters} $R0
      ${GetOptions} $R0 "/DESKTOP=" $newDesktopLink
      ${GetOptions} $R0 "/MENU=" $newStartMenuLink
      StrCpy $oldDesktopLink $newDesktopLink
      StrCpy $oldStartMenuLink $newStartMenuLink
    !endif
  !macroend
!else
!define DO_NOT_CREATE_DESKTOP_SHORTCUT
!define DO_NOT_CREATE_START_MENU_SHORTCUT

; Stops both programs before they install or remove anything.
!macro customCheckAppRunning
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/OUT=" $R1
  ${IfNot} ${Errors}
    FileOpen $R2 $R1 w
    FileWriteUTF16LE /BOM $R2 "$INSTDIR"
    FileClose $R2
  ${EndIf}
  SetErrorLevel 0
  Quit
!macroend
!endif

!addincludedir "${BUILD}"
!include "${BUILD}\installer.nsh"
!include "${MESSAGES}"
!addplugindir /x86-unicode "${PLUGINS}"
OutFile "${OUT}"
!include "${TEMPLATES}\installer.nsi"
