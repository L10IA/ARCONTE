; Calls every un.ArconteData* function of build/installer-data.nsh with all
; twenty general registers holding known values and a marker on the stack. Each
; must give every register back as it found it and leave the stack as it was.
;
; Like remove.nsi, the program it builds only writes a real NSIS uninstaller
; (UNOUT); the checks run in that uninstaller's section. The data folder is
; %LOCALAPPDATA%\${DATADIR}, a name of the harness's own.
;
;   /OUT=<file>    where the offenders are written (empty when there are none)
;   /ROOT=<path>   a folder that does not exist, for the calls that must fail
;   /DELETE        the synthetic data folder exists: also go through the calls
;                  that succeed on it, to the end, which deletes the database
; Exit code 30 when everything held, 31 otherwise.
Unicode true
!include LogicLib.nsh
!define BUILD_UNINSTALLER
!define UNINSTALL_FILENAME "Uninstall ARCONTE.exe"
!define APP_EXECUTABLE_FILENAME "ARCONTE.exe"
!define INSTALL_REGISTRY_KEY "${REGKEY}"
!define ARCONTE_BAR_RUN_KEY "${REGKEY}\SyntheticBarRun"
!define ARCONTE_GENERATED_MANIFEST "${MANIFEST}"
!define ARCONTE_DATA_DIRECTORY "${DATADIR}"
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

Var HarnessBad
Var HarnessTop
Var HarnessOut
Var HarnessRoot
Var HarnessDelete
Var HarnessHandle
Var HarnessResult
Var HarnessDb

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
    StrCpy $HarnessBad "$HarnessBad ${_FUNCTION}($0 $1 $2 $3 $4 $5 $6|$HarnessTop)"
  ${EndIf}
!macroend
!macro HarnessNone _FUNCTION
  Push "marca"
  !insertmacro HarnessCall ${_FUNCTION}
!macroend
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
!macro HarnessThree _FUNCTION _A _B _C
  Push "marca"
  Push "${_A}"
  Push "${_B}"
  Push "${_C}"
  !insertmacro HarnessCall ${_FUNCTION}
!macroend
; What a call was expected to find, besides leaving registers and stack alone.
!macro HarnessExpect _VALUE _EXPECTED _WHAT
  ${If} "${_VALUE}" != "${_EXPECTED}"
    StrCpy $HarnessBad "$HarnessBad [${_WHAT}: ${_VALUE}, se esperaba ${_EXPECTED}]"
  ${EndIf}
!macroend
; A function that leaves its result on the stack: the result comes off first.
!macro HarnessWrapper _NAME _FUNCTION _VARIABLE
  Function un.Harness${_NAME}
    Call ${_FUNCTION}
    Pop ${_VARIABLE}
  FunctionEnd
!macroend
!insertmacro HarnessWrapper Open un.ArconteDataOpen $HarnessHandle
!insertmacro HarnessWrapper Plain un.ArconteDataIsPlainFile $HarnessResult
!insertmacro HarnessWrapper Database un.ArconteDataIsDatabase $HarnessResult
!insertmacro HarnessWrapper Log un.ArconteDataIsLog $HarnessResult
!insertmacro HarnessWrapper Index un.ArconteDataIsIndex $HarnessResult
!insertmacro HarnessWrapper Journal un.ArconteDataIsJournal $HarnessResult
!insertmacro HarnessWrapper Marker un.ArconteDataIsMarker $HarnessResult

; Opens a real file of the synthetic data folder, runs the check that goes
; with it through its handle, and expects it to be recognised.
!macro HarnessCompanion _SUFFIX _CHECK
  !insertmacro HarnessTwo un.HarnessOpen "$HarnessDb${_SUFFIX}" 1
  ${If} $HarnessHandle == ""
    StrCpy $HarnessBad "$HarnessBad [no se pudo abrir arconte.sqlite${_SUFFIX}]"
  ${Else}
    !insertmacro HarnessOne un.ArconteDataReadStart "$HarnessHandle"
    System::Call 'kernel32::SetFilePointer(p $HarnessHandle, i 0, p 0, i 0)'
    !insertmacro HarnessOne un.Harness${_CHECK} "$HarnessHandle"
    !insertmacro HarnessExpect $HarnessResult 1 "arconte.sqlite${_SUFFIX} reconocido"
    System::Call 'kernel32::CloseHandle(p $HarnessHandle)'
  ${EndIf}
!macroend

Section
  WriteUninstaller "${UNOUT}"
SectionEnd

Section "un.Uninstall"
  StrCpy $HarnessBad ""
  StrCpy $HarnessDelete 0
  ${un.GetParameters} $R0
  ${un.GetOptions} $R0 "/OUT=" $HarnessOut
  ${un.GetOptions} $R0 "/ROOT=" $HarnessRoot
  ClearErrors
  ${un.GetOptions} $R0 "/DELETE" $R1
  ${IfNot} ${Errors}
    StrCpy $HarnessDelete 1
  ${EndIf}
  ClearErrors

  ; ---------- calls that find nothing ----------
  !insertmacro HarnessOne un.HarnessPlain "$HarnessRoot\no-existe"
  !insertmacro HarnessExpect $HarnessResult 0 "archivo inexistente"
  !insertmacro HarnessTwo un.HarnessOpen "$HarnessRoot\no-existe" 1
  !insertmacro HarnessExpect "$HarnessHandle" "" "abrir inexistente compartido"
  !insertmacro HarnessTwo un.HarnessOpen "$HarnessRoot\no-existe" 0
  !insertmacro HarnessExpect "$HarnessHandle" "" "abrir inexistente en exclusiva"
  !insertmacro HarnessTwo un.HarnessOpen "$TEMP" 1
  !insertmacro HarnessExpect "$HarnessHandle" "" "abrir una carpeta"
  !insertmacro HarnessOne un.HarnessPlain "$TEMP"
  !insertmacro HarnessExpect $HarnessResult 0 "una carpeta no es un archivo"
  !insertmacro HarnessOne un.ArconteDataReadStart ""
  !insertmacro HarnessExpect $ArconteDataRead -1 "leer sin identificador"
  !insertmacro HarnessOne un.HarnessDatabase ""
  !insertmacro HarnessExpect $HarnessResult 0 "base sin identificador"
  !insertmacro HarnessOne un.HarnessLog ""
  !insertmacro HarnessExpect $HarnessResult 0 "wal sin identificador"
  !insertmacro HarnessOne un.HarnessIndex ""
  !insertmacro HarnessExpect $HarnessResult 0 "shm sin identificador"
  !insertmacro HarnessOne un.HarnessJournal ""
  !insertmacro HarnessExpect $HarnessResult 0 "journal sin identificador"
  !insertmacro HarnessThree un.HarnessMarker "$HarnessRoot\no-existe" "${ARCONTE_DATA_MARKER_TEXT}" ${ARCONTE_DATA_MARKER_LENGTH}
  !insertmacro HarnessExpect $HarnessResult 0 "marcador inexistente"
  !insertmacro HarnessThree un.HarnessMarker "$TEMP" "${ARCONTE_DATA_MARKER_TEXT}" ${ARCONTE_DATA_MARKER_LENGTH}
  !insertmacro HarnessExpect $HarnessResult 0 "una carpeta no es un marcador"

  !insertmacro HarnessNone un.ArconteDataLocate
  ${If} $HarnessDelete != 1
    !insertmacro HarnessExpect "$ArconteDataRoot" "" "sin carpeta de datos"
    ; A folder that does not exist: nothing to open, nothing to tidy.
    StrCpy $ArconteDataRoot $HarnessRoot
    !insertmacro HarnessOne un.ArconteDataRemoveDatabase 1
    !insertmacro HarnessExpect $ArconteDataResult absent "sondear sin base"
    !insertmacro HarnessOne un.ArconteDataRemoveDatabase 0
    !insertmacro HarnessExpect $ArconteDataResult absent "eliminar sin base"
    !insertmacro HarnessNone un.ArconteDataTidy
  ${Else}
    ; ---------- calls that succeed, on the synthetic data folder ----------
    ${If} $ArconteDataRoot == ""
      StrCpy $HarnessBad "$HarnessBad [no se reconoció la carpeta de datos sintética]"
    ${Else}
      StrCpy $HarnessDb "$ArconteDataRoot\${ARCONTE_DATA_DATABASE}"
      !insertmacro HarnessOne un.HarnessPlain "$HarnessDb"
      !insertmacro HarnessExpect $HarnessResult 1 "la base es un archivo"
      !insertmacro HarnessThree un.HarnessMarker "$ArconteDataRoot\${ARCONTE_DATA_MARKER}" "${ARCONTE_DATA_MARKER_TEXT}" ${ARCONTE_DATA_MARKER_LENGTH}
      !insertmacro HarnessExpect $HarnessResult 1 "marcador real"
      !insertmacro HarnessCompanion "" Database
      !insertmacro HarnessCompanion "-wal" Log
      !insertmacro HarnessCompanion "-shm" Index
      !insertmacro HarnessCompanion "-journal" Journal
      ; A check given the wrong kind of file says no, and still leaves all as it was.
      !insertmacro HarnessTwo un.HarnessOpen "$HarnessDb" 1
      !insertmacro HarnessOne un.HarnessLog "$HarnessHandle"
      !insertmacro HarnessExpect $HarnessResult 0 "la base no es un wal"
      System::Call 'kernel32::CloseHandle(p $HarnessHandle)'
      !insertmacro HarnessOne un.ArconteDataRemoveDatabase 1
      !insertmacro HarnessExpect $ArconteDataResult removed "sondear la base"
      !insertmacro HarnessOne un.ArconteDataRemoveDatabase 0
      !insertmacro HarnessExpect $ArconteDataResult removed "eliminar la base"
      !insertmacro HarnessNone un.ArconteDataTidy
    ${EndIf}
  ${EndIf}

  FileOpen $R1 $HarnessOut w
  FileWriteUTF16LE /BOM $R1 "$HarnessBad"
  FileClose $R1
  ${If} $HarnessBad == ""
    SetErrorLevel 30
  ${Else}
    SetErrorLevel 31
  ${EndIf}
SectionEnd
