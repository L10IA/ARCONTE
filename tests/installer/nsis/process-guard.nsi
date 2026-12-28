; No installation, no account and no registry writes. Supply /DGUARD=<installer-processes.nsh>
; /DPLUGIN=<x86-unicode directory> /DOUT=<new folder>\ARCONTE.exe.
; Run as ARCONTE.exe for a real matching process (exit 2), with /other
; for a sibling directory (exit 0), /unknown for an invalid path (exit 2).
; /DBUILD_UNINSTALLER exercises the uninstaller variant of the same hook.
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "${OUT}"
Name "ARCONTE process check test"
LoadLanguageFile "${NSISDIR}\Contrib\Language files\SpanishInternational.nlf"
LoadLanguageFile "${NSISDIR}\Contrib\Language files\English.nlf"
!include FileFunc.nsh
!addplugindir /x86-unicode "${PLUGIN}"
!define INSTALL_REGISTRY_KEY "Software\ArconteProcessTest-779448f8"
!macro ArconteVisualOperationStopped
!macroend
!include "${GUARD}"

Section
  ${GetParameters} $0
  StrCpy $INSTDIR "$EXEDIR"
  StrCmp $0 "/other" 0 +2
    StrCpy $INSTDIR "$EXEDIR-other"
  StrCmp $0 "/unknown" 0 +2
    StrCpy $INSTDIR ""
  StrCpy $0 "first"
  StrCpy $1 "second"
  Push "marker"
  !insertmacro customCheckAppRunning
  Pop $2
  SetErrorLevel 9
  StrCmp "$0$1$2" "firstsecondmarker" 0 +2
    SetErrorLevel 0
SectionEnd
