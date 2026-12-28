; electron-builder calls this hook before installing or uninstalling. The
; bootstrap harness provides its own hook to stop before any real operation.
!ifmacrondef customCheckAppRunning
  LangString ArconteProcessesBusy 3082 "Hay componentes de ARCONTE en uso. Guarda tu trabajo y cierra ARCONTE, la Barra y los clientes MCP conectados a ARCONTE. Después, vuelve a intentarlo."
  LangString ArconteProcessesBusy 1033 "ARCONTE components are in use. Save your work and close ARCONTE, the top bar and any MCP clients connected to ARCONTE. Then try again."
  LangString ArconteProcessesUnknown 3082 "Windows no pudo comprobar si ARCONTE está en uso. Vuelve a intentarlo o cancela la operación."
  LangString ArconteProcessesUnknown 1033 "Windows could not check whether ARCONTE is in use. Try again or cancel the operation."

  !macro customCheckAppRunning
    Push $0
    Push $1
  arconte_process_check:
    StrCpy $0 ""
    !ifndef BUILD_UNINSTALLER
      ; A move must also protect the copy still at its registered location.
      ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    !endif
    ClearErrors
    ArconteProgress::CheckApplications /NOUNLOAD "$INSTDIR" "$0"
    Pop $1
    IfErrors arconte_process_unknown
    StrCmp $1 "clear" arconte_process_clear
    StrCmp $1 "busy" 0 arconte_process_unknown
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(ArconteProcessesBusy)" /SD IDCANCEL IDRETRY arconte_process_check
    Goto arconte_process_cancel
  arconte_process_unknown:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(ArconteProcessesUnknown)" /SD IDCANCEL IDRETRY arconte_process_check
  arconte_process_cancel:
    !insertmacro ArconteVisualOperationStopped
    SetErrorLevel 2
    Quit
  arconte_process_clear:
    Pop $1
    Pop $0
    ClearErrors
  !macroend
!endif
