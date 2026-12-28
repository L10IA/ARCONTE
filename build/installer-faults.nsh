; QA fixtures only. installer.nsh includes this file when the installer is
; compiled with the environment variable ARCONTE_INSTALLER_FAULTS=1, and
; verify-installer-build.cjs refuses such a build unless its file name says
; FAULTS and it is written outside dist. The installer that is shipped does not
; contain this code: there ArconteFaultPoint is an empty macro.
;
; A fixture fails or dies at a named point of the update when asked to:
;   --arconte-fault=<point>          the point, see ArconteFaultPoint in installer-update.nsh
;   --arconte-fault-kind=fail        the update reports an error there (default)
;                        undo        the reversal reports an error there
;                        kill        the process ends at once, as if it had been killed
;                        corrupt     the extracted program file is altered
;   --arconte-fault-hit=<n>          at the n-th time the point is reached (default 1)
; A second fault in the same run uses --arconte-fault2, -fault2-kind, -fault2-hit.
;
; When a fault fires, the fixture records it under
;   HKCU\<installation key>-qa-faults\<token>   arconte-fault = <point>|<kind>|<hit>
; where <token> is --arconte-fault-token=<any unique text> ("sin-token" if
; none). A test that sees the previous version intact can thus tell that the
; update got as far as the point it asked for, and did not stop earlier.
!define ARCONTE_FAULT_BUILD

Var ArconteFaultHits
Var ArconteFault2Hits

!macro ArconteFaultPoint _NAME
  Push "${_NAME}"
  Call ArconteFault
!macroend

!macro ArconteFaultCheck _PARAMETER _HITS
  ${StdUtils.GetParameter} $1 "${_PARAMETER}" ""
  ${If} $1 == $0
    IntOp ${_HITS} ${_HITS} + 1
    ${StdUtils.GetParameter} $2 "${_PARAMETER}-hit" "1"
    ${If} ${_HITS} = $2
      ${StdUtils.GetParameter} $2 "${_PARAMETER}-kind" "fail"
      ; Evidence, apart from the journal, that this point was really reached:
      ; point|kind|hit under the token the test passed. Written before acting.
      ${StdUtils.GetParameter} $1 "arconte-fault-token" "sin-token"
      WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}-qa-faults\$1" "${_PARAMETER}" "$0|$2|${_HITS}"
      ${If} $2 == "kill"
        System::Call 'kernel32::GetCurrentProcess() p.r1'
        System::Call 'kernel32::TerminateProcess(p r1, i 77)'
      ${ElseIf} $2 == "undo"
        StrCpy $ArconteTxUndoError "Fallo provocado en $0."
      ${ElseIf} $2 == "corrupt"
        FileOpen $1 "$ArconteTxNew\new\${APP_EXECUTABLE_FILENAME}" a
        FileSeek $1 0 END
        FileWrite $1 "x"
        FileClose $1
      ${ElseIf} $ArconteTxError == ""
        StrCpy $ArconteTxError "Fallo provocado en $0."
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro ArconteDefineFaultFunctions
  BrandingText "${PRODUCT_NAME} ${VERSION} - FIXTURE CON FALLOS DE PRUEBA"

  Function ArconteFault
    Exch $0
    Push $1
    Push $2
    !insertmacro ArconteFaultCheck "arconte-fault" $ArconteFaultHits
    !insertmacro ArconteFaultCheck "arconte-fault2" $ArconteFault2Hits
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd
!macroend
