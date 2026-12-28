; Presentation-only native MUI labels; no installation, registry or application.
; Compile with /DVISUAL=<installer-visual.nsh> /DOUT=<exe> /DRESULT=<json>.
; /DNO_MUI also checks the no-op used by small silent transaction harnesses.
Unicode true
!define ARCONTE_BAR_RUN_KEY "Software\nsis-visual-harness\SyntheticBarRun"
!include LogicLib.nsh
!ifndef NO_MUI
  !include MUI2.nsh
  !define MUI_CUSTOMFUNCTION_GUIINIT HarnessGuiInit
  !insertmacro MUI_PAGE_INSTFILES
  !insertmacro MUI_LANGUAGE Spanish
!else
  SilentInstall silent
!endif
!include "${VISUAL}"
OutFile "${OUT}"
Name "ARCONTE terminal presentation test"
VIProductVersion 1.0.0.0
VIAddVersionKey ProductName "ARCONTE installer test harness"
VIAddVersionKey FileDescription "ARCONTE terminal presentation test"
VIAddVersionKey FileVersion "1.0.0.0"
VIAddVersionKey LegalCopyright "Test program, not for distribution"
RequestExecutionLevel user
Var HarnessBad
Var HarnessTop
Var HarnessError
Var HarnessFile
Var HarnessCount

!macro HarnessCase _TITLE _DETAIL _ERROR
  IntOp $HarnessCount $HarnessCount + 1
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
  Push "marker"
  ClearErrors
  !if ${_ERROR} = 1
    SetErrors
  !endif
  !insertmacro ArconteVisualTerminalHeader "${_TITLE}" "${_DETAIL}"
  StrCpy $HarnessError 0
  IfErrors 0 +2
  StrCpy $HarnessError 1
  Pop $HarnessTop
  ${If} "$0$1$2$3$4$5$6$7$8$9$R0$R1$R2$R3$R4$R5$R6$R7$R8$R9" != "r0r1r2r3r4r5r6r7r8r9R0R1R2R3R4R5R6R7R8R9"
  ${OrIf} $HarnessTop != "marker"
  ${OrIf} $HarnessError != ${_ERROR}
    StrCpy $HarnessBad "$HarnessBad state-$HarnessCount"
  ${EndIf}
  !ifndef NO_MUI
    System::Call 'user32::GetWindowTextW(p $mui.Header.Text, w .r1, i ${NSIS_MAX_STRLEN})'
    System::Call 'user32::GetWindowTextW(p $mui.Header.SubText, w .r2, i ${NSIS_MAX_STRLEN})'
    ${If} $1 != "${_TITLE}"
    ${OrIf} $2 != "${_DETAIL}"
      StrCpy $HarnessBad "$HarnessBad labels-$HarnessCount"
    ${EndIf}
  !endif
!macroend

!ifndef NO_MUI
Function HarnessGuiInit
  ShowWindow $HWNDPARENT ${SW_HIDE}
!else
Function .onInit
!endif
  StrCpy $HarnessCount 0
  !insertmacro HarnessCase "ARCONTE no se instaló" "No quedó nada a medias." 0
  !insertmacro HarnessCase "ARCONTE no se instaló" "No quedó nada a medias." 1
  !insertmacro HarnessCase "ARCONTE no se actualizó" "Tu versión anterior sigue instalada." 0
  !insertmacro HarnessCase "ARCONTE no se actualizó" "Tu versión anterior sigue instalada." 1
  !insertmacro HarnessCase "Recuperación pendiente" "Vuelve a ejecutar este instalador para continuar." 0
  !insertmacro HarnessCase "Recuperación pendiente" "Vuelve a ejecutar este instalador para continuar." 1
  !insertmacro HarnessCase "Confirmación pendiente" "La actualización necesita terminar de comprobarse." 0
  !insertmacro HarnessCase "Confirmación pendiente" "La actualización necesita terminar de comprobarse." 1
  FileOpen $HarnessFile "${RESULT}" w
  ${If} $HarnessBad == ""
    FileWrite $HarnessFile '{"passed":true,"cases":$HarnessCount,"errors":""}'
    FileClose $HarnessFile
    SetErrorLevel 0
  ${Else}
    FileWrite $HarnessFile '{"passed":false,"cases":$HarnessCount,"errors":"$HarnessBad"}'
    FileClose $HarnessFile
    SetErrorLevel 1
  ${EndIf}
  Quit
FunctionEnd

Section
SectionEnd
