; Exercises the installer-side guards of build/installer.nsh. Installs nothing:
; it evaluates the directory given in /DIR= and reports through its exit code.
;   /MODE=section   runs the hidden validation section   0 accepted, 2 rejected
;   /MODE=allusers  the same with the all-users mode     2 rejected
;   /MODE=verify    runs the directory page callback     10 Siguiente enabled
;   /MODE=scan      scans /DIR= as a previous install    20 only packaged files, 21 something else
;   /MODE=registers checks that functions preserve registers and stack   30 all do, 31 some do not
Unicode true
!include LogicLib.nsh
!include FileFunc.nsh
!addincludedir "${TEMPLATES}\include"
!addplugindir /x86-unicode "${PLUGINS}"
!include StdUtils.nsh
!include StrContains.nsh
!define allowToChangeInstallationDirectory
!define APP_FILENAME "ARCONTE"
!define INSTALL_REGISTRY_KEY "${REGKEY}"
!define UNINSTALL_REGISTRY_KEY "${UNREGKEY}"
!define APP_EXECUTABLE_FILENAME "ARCONTE.exe"
!define UNINSTALL_FILENAME "Uninstall ARCONTE.exe"
!define ARCONTE_GENERATED_MANIFEST "${MANIFEST}"
; What the update functions of installer.nsh refer to; none of them runs here.
!define PRODUCT_NAME "ARCONTE"
!define VERSION "0.0.0"
!define SHORTCUT_NAME "ARCONTE"
!define APP_INSTALLER_STORE_FILE "nsis-harness-updater\installer.exe"
; No harness program refers to the real RunOnce key.
!define ARCONTE_RUNONCE_KEY "${REGKEY}-runonce"
; Even the optional read-only guard against a host registration uses a private Run key.
!define ARCONTE_BAR_RUN_KEY "Software\nsis-guard-harness\${REGKEY}\SyntheticBarRun"
!define ARCONTE_UNINSTALLER_SHA256 "0000000000000000000000000000000000000000000000000000000000000000"
Var installMode
Var appExe
Var newStartMenuLink
Var oldStartMenuLink
Var newDesktopLink
Var oldDesktopLink
Var HarnessMode
Var HarnessOut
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

; /MODE=registers: every function that takes arguments is called with all
; twenty general registers holding known values and a marker on the stack. It
; must give every register back as it found it and leave the stack as it was.
; Exit code 30 when all do; otherwise 31, with the offenders in /OUT=.
Var HarnessBad
Var HarnessTop
!macro HarnessCall _FUNCTION
  StrCpy $0 "r0"
  StrCpy $1 "r1"
  StrCpy $2 "r2"
  StrCpy $3 "r3"
  StrCpy $4 "r4"
  StrCpy $5 "r5"
  StrCpy $6 "r6"
  StrCpy $7 "r7"
  StrCpy $8 "r8"
  StrCpy $9 "r9"
  StrCpy $R0 "R0"
  StrCpy $R1 "R1"
  StrCpy $R2 "R2"
  StrCpy $R3 "R3"
  StrCpy $R4 "R4"
  StrCpy $R5 "R5"
  StrCpy $R6 "R6"
  StrCpy $R7 "R7"
  StrCpy $R8 "R8"
  StrCpy $R9 "R9"
  Call ${_FUNCTION}
  Pop $HarnessTop
  ${If} "$0$1$2$3$4$5$6$7$8$9$R0$R1$R2$R3$R4$R5$R6$R7$R8$R9" != "r0r1r2r3r4r5r6r7r8r9R0R1R2R3R4R5R6R7R8R9"
  ${OrIf} $HarnessTop != "marca"
    StrCpy $HarnessBad "$HarnessBad ${_FUNCTION}($0 $1 $2 $3|$HarnessTop)"
  ${EndIf}
!macroend
; A function that returns its result on the stack: the result comes off first.
!macro HarnessCallReturning _FUNCTION
  StrCpy $HarnessTop ""
  !insertmacro HarnessCall HarnessWrap_${_FUNCTION}
!macroend
!macro HarnessWrapper _FUNCTION
  Function HarnessWrap_${_FUNCTION}
    Call ${_FUNCTION}
    Exch $HarnessTop
    Pop $HarnessTop
  FunctionEnd
!macroend
!insertmacro HarnessWrapper ArconteNormalizePath
!insertmacro HarnessWrapper ArconteIsReparse
!insertmacro HarnessWrapper ArconteHasReparseAncestor
!insertmacro HarnessWrapper ArconteShortcutPointsTo
!insertmacro HarnessWrapper ArconteIsForeignShortcut
!insertmacro HarnessWrapper ArcontePackagedKind

Function HarnessRegisters
  StrCpy $HarnessBad ""
  ; Paths that do not exist, so that nothing is moved, deleted or written.
  StrCpy $ArconteTxTarget "$INSTDIR\destino"
  StrCpy $ArconteTxPrevious "$INSTDIR\anterior"
  StrCpy $ArconteTxNew "$INSTDIR\destino\.arconte-update-x"
  StrCpy $ArconteTxOld "$INSTDIR\anterior\.arconte-update-x"
  StrCpy $ArconteTxId "00000000-0000-0000-0000-000000000000"
  ; With an error recorded, the steps that write do nothing beyond taking
  ; their arguments and giving the registers back.
  StrCpy $ArconteTxError "prueba"
  !macro HarnessOne _FUNCTION _A
    Push "marca"
    Push "${_A}"
    !insertmacro HarnessCall ${_FUNCTION}
  !macroend
  !macro HarnessTwo _FUNCTION _A _B
    Push "marca"
    Push "${_A}"
    Push "${_B}"
    !insertmacro HarnessCall ${_FUNCTION}
  !macroend
  !insertmacro HarnessOne ArconteTxHash "$INSTDIR\no-existe"
  !insertmacro HarnessOne ArconteTxFlushFile "$INSTDIR\no-existe"
  !insertmacro HarnessOne ArconteTxSetPhase "prueba"
  !insertmacro HarnessOne ArconteTxIsGuid "00000000-0000-0000-0000-000000000000"
  !insertmacro HarnessOne ArconteTxIsPlainRelative "a\b"
  !insertmacro HarnessOne ArconteTxParentLinked "$INSTDIR\a\b"
  !insertmacro HarnessOne ArconteTxPruneDirectories "$INSTDIR\no-existe"
  !insertmacro HarnessOne ArconteTxSnapshotFile "a.dat"
  !insertmacro HarnessOne ArconteTxSnapshotRecordedFile "a.dat"
  !insertmacro HarnessOne ArconteTxRestoreShortcut "desktop"
  !insertmacro HarnessOne ArconteTxDiscardShortcutCopy "desktop"
  !insertmacro HarnessTwo ArconteTxOwnsDirectory "$INSTDIR\destino" "$INSTDIR\destino\.arconte-update-x"
  !insertmacro HarnessTwo ArconteTxEitherLinked "$INSTDIR\a\b" "$INSTDIR\c\d"
  !insertmacro HarnessTwo ArconteTxCopyRegistryTree "${REGKEY}\no-existe" "${REGKEY}\copia"
  !insertmacro HarnessTwo ArconteTxRegistryContains "${REGKEY}\no-existe" "${REGKEY}\copia"
  !insertmacro HarnessTwo ArconteTxRegistryEqual "${REGKEY}\no-existe" "${REGKEY}\copia"
  !insertmacro HarnessTwo ArconteTxSnapshotRegistry "${REGKEY}\no-existe" "install"
  !insertmacro HarnessTwo ArconteTxRestoreRegistry "${REGKEY}\no-existe" "install"
  !insertmacro HarnessTwo ArconteTxVerifyNewFile "HASH" "a.dat"
  !insertmacro HarnessTwo ArconteTxWithdrawFile "HASH" "a.dat"
  !insertmacro HarnessTwo ArconteTxPlaceFile "HASH" "a.dat"
  !insertmacro HarnessTwo ArconteTxUnplaceFile "HASH" "a.dat"
  !insertmacro HarnessTwo ArconteTxRestoreFile "HASH" "a.dat"
  !insertmacro HarnessTwo ArconteTxDiscardOldFile "HASH" "a.dat"
  !insertmacro HarnessTwo ArconteTxDiscardNewFile "HASH" "a.dat"
  Push "marca"
  Push "desktop"
  Push "$INSTDIR\nuevo.lnk"
  Push "$INSTDIR\viejo.lnk"
  !insertmacro HarnessCall ArconteTxSnapshotShortcut
  ; Functions that leave a result on the stack.
  Push "marca"
  Push "$INSTDIR\x"
  !insertmacro HarnessCallReturning ArconteNormalizePath
  Push "marca"
  Push "$INSTDIR\x"
  !insertmacro HarnessCallReturning ArconteIsReparse
  Push "marca"
  Push "$INSTDIR\x\y"
  !insertmacro HarnessCallReturning ArconteHasReparseAncestor
  Push "marca"
  Push "$INSTDIR\x.exe"
  Push "$INSTDIR\x.lnk"
  !insertmacro HarnessCallReturning ArconteShortcutPointsTo
  Push "marca"
  Push "$INSTDIR\x.lnk"
  !insertmacro HarnessCallReturning ArconteIsForeignShortcut
  Push "marca"
  Push "a.dat"
  !insertmacro HarnessCallReturning ArcontePackagedKind
FunctionEnd

Function .onInit
  StrCpy $installMode "CurrentUser"
  ${GetParameters} $R0
  ${GetOptions} $R0 "/DIR=" $INSTDIR
  ${GetOptions} $R0 "/MODE=" $HarnessMode
  ${GetOptions} $R0 "/OUT=" $HarnessOut
  ${If} $HarnessMode == "allusers"
    StrCpy $installMode "all"
  ${EndIf}
  ${If} $HarnessMode == "registers"
    Call HarnessRegisters
    FileOpen $R1 $HarnessOut w
    FileWriteUTF16LE /BOM $R1 "$HarnessBad"
    FileClose $R1
    ${If} $HarnessBad == ""
      SetErrorLevel 30
    ${Else}
      SetErrorLevel 31
    ${EndIf}
    Quit
  ${EndIf}
  ${If} $HarnessMode == "verify"
    Call .onVerifyInstDir
    SetErrorLevel 10
    Quit
  ${EndIf}
  ${If} $HarnessMode == "scan"
    StrCpy $ArconteForeignEntry ""
    Push $INSTDIR
    Call ArconteNormalizePath
    Pop $ArconteScanRoot
    Push ""
    Call ArconteScanPreviousDirectory
    FileOpen $R1 $HarnessOut w
    FileWriteUTF16LE /BOM $R1 "$ArconteForeignEntry"
    FileClose $R1
    ${If} $ArconteForeignEntry == ""
      SetErrorLevel 20
    ${Else}
      SetErrorLevel 21
    ${EndIf}
    Quit
  ${EndIf}
FunctionEnd
Section
  ${If} $HarnessOut != ""
    FileOpen $R1 $HarnessOut w
    FileWriteUTF16LE /BOM $R1 "previous=$ArconteScanRoot"
    FileClose $R1
  ${EndIf}
  SetErrorLevel 0
SectionEnd
