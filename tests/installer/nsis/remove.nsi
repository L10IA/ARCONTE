; Exercises customRemoveFiles of build/installer.nsh. The program it builds only
; writes a real NSIS uninstaller (UNOUT) whose single section runs that macro
; on the directory given with _?=. A registry key of the harness's own (REGKEY)
; stands in for the installation's key.
;
; -DFAULT=staging or -DFAULT=discarding builds an uninstaller in which writing
; that phase of the removal record does not persist.
Unicode true
!include LogicLib.nsh
!define BUILD_UNINSTALLER
!define UNINSTALL_FILENAME "Uninstall ARCONTE.exe"
!define APP_EXECUTABLE_FILENAME "ARCONTE.exe"
!define INSTALL_REGISTRY_KEY "${REGKEY}"
!define ARCONTE_BAR_RUN_KEY "${REGKEY}\SyntheticBarRun"
!define ARCONTE_GENERATED_MANIFEST "${MANIFEST}"
!ifdef FAULT
  !macro ArconteWritePendingPhase _PHASE
    !if "${_PHASE}" != "${FAULT}"
      WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_PHASE_VALUE}" "${_PHASE}"
    !endif
  !macroend
!endif
; No harness program names the real data folder.
!define ARCONTE_DATA_DIRECTORY "nsis-harness-data-never-created\state"
; -DDEFINE_PURGE_SEAM defines the seam that only the harness may have; without
; -DARCONTE_TEST_HARNESS as well, installer-data.nsh must refuse to compile.
!ifdef DEFINE_PURGE_SEAM
  !macro ArconteDataBeforePurge
  !macroend
!endif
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
SilentUnInstall silent
!insertmacro customHeader
Section
  WriteUninstaller "${UNOUT}"
SectionEnd
Section "un.Uninstall"
  !insertmacro customRemoveFiles
SectionEnd
