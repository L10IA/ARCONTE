!include nsDialogs.nsh
!include FileFunc.nsh

; The generated DLL is built locally from build/native-progress/ArconteProgress.c.
; Its identity is verified by after-pack and recorded with the installer build.
!define ARCONTE_VISUAL_NATIVE_PROGRESS "${__FILEDIR__}\generated\native-progress"

; Presentation only: the panel at the left of the window and its pictures. Its
; functions are defined in customHeader and called from the pages below, and only
; in a program that has pages: where Modern UI is not included (the small programs
; of tests/installer/nsis) none of it is compiled and nothing here changes.
!include "${__FILEDIR__}\installer-visual.nsh"
!include "${__FILEDIR__}\installer-processes.nsh"
!ifdef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.ArconteVisualGuiInit
!else
  !define MUI_CUSTOMFUNCTION_GUIINIT ArconteVisualGuiInit
!endif

; The uninstaller embeds the installer's icon (MUI_UNICON). electron-builder's
; optional loose icon is written directly to $INSTDIR, outside our transaction.
; Refuse explicit configuration or automatic discovery of that extra file.
!ifdef UNINSTALLER_ICON
  !error "ARCONTE requires an embedded uninstaller icon: remove nsis.uninstallerIcon and build/uninstallerIcon.ico. MUI_UNICON inherits installerIcon."
!endif

!define MUI_DIRECTORYPAGE_TEXT_TOP "$(ArconteSetupDirectory)"

; Set by installers whose uninstaller removes only the packaged files.
!define ARCONTE_MANIFEST_UNINSTALL_VALUE "ManifestUninstall"
!define ARCONTE_BAR_EXE "resources\arconte-bar\ArconteBar.exe"
!ifndef ARCONTE_BAR_RUN_KEY
  !define ARCONTE_BAR_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!endif
Var ArconteHadBar
Var ArconteBarInventory

; Only pre-manifest releases have to fall back to the path. A damaged or
; missing option must not make a file outside the old manifest ours.
!macro ArconteReadBarOwnership _DIR
  StrCpy $ArconteHadBar 0
  StrCpy $ArconteBarInventory 0
  ${If} "${_DIR}" != ""
    Push $R8
    ClearErrors
    EnumRegValue $R8 HKCU "${INSTALL_REGISTRY_KEY}\Files" 0
    ${IfNot} ${Errors}
      StrCpy $ArconteBarInventory 1
    ${EndIf}
    ClearErrors
    ReadRegDWORD $ArconteHadBar HKCU "${INSTALL_REGISTRY_KEY}" "BarInstalled"
    ${If} ${Errors}
      StrCpy $ArconteHadBar 0
      ${If} $ArconteBarInventory == 1
        ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}\Files" "${ARCONTE_BAR_EXE}"
        StrLen $R8 $R8
        ${If} $R8 == 64
          StrCpy $ArconteHadBar 1
        ${EndIf}
      ${ElseIf} ${FileExists} "${_DIR}\${ARCONTE_BAR_EXE}"
        StrCpy $ArconteHadBar 1
      ${EndIf}
    ${EndIf}
    Pop $R8
    ClearErrors
  ${EndIf}
!macroend

; Called immediately after Exch $0 in a one-argument file/directory callback.
; Unselected components must never make an unrelated file ours.
!macro ArconteSkipUnownedBar _KIND
  Push $R8
  StrCpy $R8 "$0\" 22
  ${If} $R8 == "resources\arconte-bar\"
    StrCpy $R8 $ArconteHadBar
    !if "${_KIND}" == "file"
      ${If} $ArconteBarInventory == 1
      ${AndIf} $ArconteHadBar == 1
        ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}\Files" "$0"
        StrLen $R8 $R8
        ClearErrors
        ${If} $R8 == 64
          StrCpy $R8 1
        ${Else}
          StrCpy $R8 0
        ${EndIf}
      ${EndIf}
    !endif
    ${If} $R8 != 1
      Pop $R8
      Pop $0
      Return
    ${EndIf}
  ${EndIf}
  Pop $R8
!macroend
; The packaged files are withdrawn into a directory created for that purpose
; inside the installation directory, so every move stays on the same volume.
; Its name is this prefix plus a new GUID, and its path and phase ("staging"
; or "discarding") are recorded under the installation's registry key. Only a
; directory named by that record is ever treated as ours.
!define ARCONTE_STAGE_PREFIX ".arconte-uninstall-"
!define ARCONTE_PENDING_REMOVAL_VALUE "PendingRemoval"
!define ARCONTE_PENDING_PHASE_VALUE "PendingRemovalPhase"

; Writes the phase of the recorded removal. Every use is followed by reading
; the value back. A test may define this macro beforehand to stand in for a
; write that does not persist.
!ifmacrondef ArconteWritePendingPhase
  !macro ArconteWritePendingPhase _PHASE
    WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_PHASE_VALUE}" "${_PHASE}"
  !macroend
!endif

; Packaged file list written by after-pack.cjs (macros only).
!ifndef ARCONTE_GENERATED_MANIFEST
  !define ARCONTE_GENERATED_MANIFEST "${__FILEDIR__}\generated\remove-files.nsh"
!endif
!include "${ARCONTE_GENERATED_MANIFEST}"

!ifndef BUILD_UNINSTALLER
  ; QA fixtures only: with ARCONTE_INSTALLER_FAULTS=1 in the environment of the
  ; build, the installer can be told to fail at named points of an update.
  !if "$%ARCONTE_INSTALLER_FAULTS%" == "1"
    !include "${__FILEDIR__}\installer-faults.nsh"
  !endif

  ; The installer checks the uninstaller it carries like every other file, so
  ; its SHA-256 is taken here, while the installer is being compiled.
  !ifndef ARCONTE_UNINSTALLER_SHA256
    !system 'node "${__FILEDIR__}\hash-file.cjs" "${UNINSTALLER_OUT_FILE}" "${__FILEDIR__}\generated\uninstaller.sha256"' = 0
    !define /file ARCONTE_UNINSTALLER_SHA256 "${__FILEDIR__}\generated\uninstaller.sha256"
  !endif

  !include "${__FILEDIR__}\installer-update.nsh"
!endif

!macro ArconteDefineReparseFunctions _PREFIX
  ; Replaces the path on the stack with 1 when it is a junction, symbolic link
  ; or mount point, and with 0 when it is not or does not exist. Only reparse
  ; points that stand in for another location count (the name-surrogate bit of
  ; the tag): the placeholders of a sync client such as OneDrive also carry the
  ; reparse attribute but lead nowhere else.
  Function ${_PREFIX}ArconteIsReparse
    Exch $0
    Push $1
    Push $2
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
    ${If} $1 = -1
      StrCpy $0 0
    ${Else}
      IntOp $1 $1 & 0x400
      ${If} $1 = 0
        StrCpy $0 0
      ${Else}
        ; WIN32_FIND_DATAW; the reparse tag is its dwReserved0 member.
        System::Call '*(i, l, l, l, i, i, i, i, &w260, &w14) p.r1'
        System::Call 'kernel32::FindFirstFileW(w r0, p r1) p.r2'
        ; An unreadable tag is treated as a link.
        StrCpy $0 1
        ${If} $2 <> -1
          System::Call 'kernel32::FindClose(p r2)'
          System::Call '*$1(i, l, l, l, i, i, i .r2)'
          IntOp $2 $2 & 0x20000000
          ${If} $2 = 0
            StrCpy $0 0
          ${EndIf}
        ${EndIf}
        System::Free $1
      ${EndIf}
    ${EndIf}
    Pop $2
    Pop $1
    Exch $0
  FunctionEnd

  ; Replaces the absolute path on the stack with 1 when it or one of its
  ; ancestors is a reparse point. The walk stops at the volume root: a bare
  ; drive designator would be read as the current directory of that drive.
  Function ${_PREFIX}ArconteHasReparseAncestor
    Exch $0
    Push $1
    arconte_ancestor:
      StrLen $1 $0
      IntCmp $1 3 arconte_ancestor_clean arconte_ancestor_clean
      Push $0
      Call ${_PREFIX}ArconteIsReparse
      Pop $1
      StrCmp $1 1 arconte_ancestor_linked
      ${GetParent} "$0" $1
      StrCmp $1 "" arconte_ancestor_clean
      StrCmp $1 $0 arconte_ancestor_clean
      StrCpy $0 $1
      Goto arconte_ancestor
    arconte_ancestor_linked:
      StrCpy $0 1
      Goto arconte_ancestor_done
    arconte_ancestor_clean:
      StrCpy $0 0
    arconte_ancestor_done:
    Pop $1
    Exch $0
  FunctionEnd
!macroend

; Leaves 1 on the stack when the string on the stack is a GUID without braces,
; and 0 otherwise. Preserves all registers cleanly across caller scopes.
!macro ArconteDefineIsGuid _PREFIX
  Function ${_PREFIX}ArconteIsGuid
    Exch $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $R0
    StrCpy $3 0
    StrLen $1 $0
    ${If} $1 = 36
      StrCpy $3 1
      ${For} $1 0 35
        StrCpy $2 $0 1 $1
        ${If} $1 = 8
        ${OrIf} $1 = 13
        ${OrIf} $1 = 18
        ${OrIf} $1 = 23
          ${If} $2 != "-"
            StrCpy $3 0
            ${ExitFor}
          ${EndIf}
        ${Else}
          StrCpy $4 0
          ${For} $5 0 15
            StrCpy $R0 "0123456789abcdef" 1 $5
            ${If} $2 == $R0
              StrCpy $4 1
              ${ExitFor}
            ${EndIf}
          ${Next}
          ${If} $4 = 0
            StrCpy $3 0
            ${ExitFor}
          ${EndIf}
        ${EndIf}
      ${Next}
    ${EndIf}
    StrCpy $0 $3
    Pop $R0
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Exch $0
  FunctionEnd
!macroend

!macro ArconteDefineShortcutFunctions _PREFIX
  ; Takes the expected target and, above it, the path of a shortcut. Leaves 1
  ; when the shortcut can be read and points at that target, and 0 otherwise,
  ; so a shortcut that cannot be read is never taken for ARCONTE's own.
  Function ${_PREFIX}ArconteShortcutPointsTo
    Exch $0
    Exch
    Exch $1
    Push $2
    Push $3
    Push $4
    Push $5
    StrCpy $5 0
    ; CLSID_ShellLink, IShellLinkW
    System::Call 'ole32::CoCreateInstance(g "{00021401-0000-0000-C000-000000000046}", p 0, i 1, g "{000214F9-0000-0000-C000-000000000046}", *p .r2) i.r3'
    ${If} $3 = 0
      ; IUnknown::QueryInterface for IPersistFile
      System::Call '$2->0(g "{0000010B-0000-0000-C000-000000000046}", *p .r3) i.r4'
      ${If} $4 = 0
        ; IPersistFile::Load, read-only
        System::Call '$3->5(w r0, i 0) i.r4'
        ${If} $4 = 0
          ; IShellLinkW::GetPath
          System::Call '$2->3(w .r4, i ${NSIS_MAX_STRLEN}, p 0, i 0) i.r0'
          ${If} $0 = 0
          ${AndIf} $4 != ""
          ${AndIf} $4 == $1
            StrCpy $5 1
          ${EndIf}
        ${EndIf}
        System::Call '$3->2()'
      ${EndIf}
      System::Call '$2->2()'
    ${EndIf}
    StrCpy $0 $5
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Exch $0
  FunctionEnd
!macroend

!ifdef BUILD_UNINSTALLER
  ; Express removal of data and cache; see the file.
  !include "${__FILEDIR__}\installer-data.nsh"
  Var ArconteStage
  Var ArcontePhase
  Var ArconteRemoveError
  Var ArconteRestoreError
  Var ArconteDiscardError
  !insertmacro ArconteRemoveStrings
  !insertmacro ArconteDataStrings

  ; The helpers that receive a packaged relative path on the stack do nothing
  ; once a failure is recorded, so the first cause is the one reported.
  !macro customHeader
    !insertmacro ArconteDefineReparseFunctions "un."
    !insertmacro ArconteDefineIsGuid "un."
    !insertmacro ArconteDefineShortcutFunctions "un."
    !insertmacro ArconteDefineDataFunctions

    ; The panel, and the picture of each page. The pages between the first and
    ; the last keep the colours Windows gives them: the page that asks about the
    ; user's data is drawn by installer-data.nsh, which this does not touch.
    !ifdef MUI_INCLUDED
      !insertmacro ArconteVisualDeclare
      !insertmacro ArconteVisualDefineFunctions "un."
      !insertmacro ArconteVisualDefinePageShow "un." Welcome "conservar" Wide $mui.WelcomePage
      !insertmacro ArconteVisualDefinePageShow "un." Removed "ubicacion" Wide $mui.FinishPage
    !endif

    Function un.ArconteRejectLinkedDirectory
      Exch $0
      Push $1
      ${If} $ArconteRemoveError == ""
        Push "$INSTDIR\$0"
        Call un.ArconteIsReparse
        Pop $1
        ${If} $1 != 1
        ${AndIf} $ArconteStage != ""
          Push "$ArconteStage\$0"
          Call un.ArconteIsReparse
          Pop $1
        ${EndIf}
        ${If} $1 == 1
          StrCpy $ArconteRemoveError "$(ArconteRemoveFolderLink)"
        ${EndIf}
      ${EndIf}
      Pop $1
      Pop $0
    FunctionEnd

    ; Windows lets a running program or a loaded library be renamed but not
    ; deleted, so a move alone would not notice it. Opening the file for
    ; writing fails with a sharing violation in that case and changes nothing.
    Function un.ArconteProbeFile
      Exch $0
      !insertmacro ArconteSkipUnownedBar file
      Push $1
      Push $2
      ${If} $ArconteRemoveError == ""
      ${AndIf} ${FileExists} "$INSTDIR\$0"
        StrCpy $1 "$INSTDIR\$0"
        System::Call 'kernel32::CreateFileW(w r1, i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r1 ?e'
        Pop $2
        ${If} $1 = -1
          ${If} $2 = 32
            StrCpy $ArconteRemoveError "$(ArconteRemoveFileBusy)"
          ${EndIf}
        ${Else}
          System::Call 'kernel32::CloseHandle(p r1)'
        ${EndIf}
      ${EndIf}
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd

    ; Reads the removal recorded for this installation, if any. A path is
    ; adopted into $ArconteStage only when its provenance holds: a directory
    ; directly inside this installation, named like the ones created by
    ; un.ArconteCreateStage, not a link, with a known phase. Anything else is
    ; of unknown origin and is reported without being touched.
    Function un.ArconteAdoptRecordedStage
      Push $0
      Push $1
      Push $2
      Push $3
      StrCpy $ArconteStage ""
      ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_REMOVAL_VALUE}"
      ReadRegStr $ArcontePhase HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_PHASE_VALUE}"
      ${If} $0 != ""
        ${If} ${FileExists} "$0\*.*"
          ${GetParent} "$0" $1
          ${GetFileName} "$0" $2
          StrLen $3 "${ARCONTE_STAGE_PREFIX}"
          StrCpy $2 $2 $3
          Push $0
          Call un.ArconteIsReparse
          Pop $3
          ${If} $1 != $INSTDIR
          ${OrIf} $2 != "${ARCONTE_STAGE_PREFIX}"
          ${OrIf} $3 == 1
            StrCpy $ArconteRemoveError "$(ArconteRemoveUnknownStage)"
          ${ElseIf} $ArcontePhase != "staging"
          ${AndIf} $ArcontePhase != "discarding"
            StrCpy $ArconteRemoveError "$(ArconteRemoveUnknownState)"
          ${Else}
            StrCpy $ArconteStage $0
          ${EndIf}
        ${Else}
          ; The recorded directory is gone: nothing is left to recover.
          DeleteRegValue HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_REMOVAL_VALUE}"
          DeleteRegValue HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_PHASE_VALUE}"
        ${EndIf}
      ${EndIf}
      Pop $3
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd

    ; Creates the staging directory under a name nobody else has (a new GUID)
    ; with CreateDirectoryW, which fails if the name exists, so a directory the
    ; user already had is never taken for ours. The path is recorded for this
    ; installation before any file is moved into it.
    Function un.ArconteCreateStage
      Push $0
      Push $1
      Push $2
      StrCpy $ArconteStage ""
      StrCpy $2 0
      arconte_stage_attempt:
        System::Call 'ole32::CoCreateGuid(g .r0) i.r1'
        StrCpy $0 $0 36 1
        StrLen $1 $0
        IntCmp $1 36 0 arconte_stage_failed arconte_stage_failed
        StrCpy $0 "$INSTDIR\${ARCONTE_STAGE_PREFIX}$0"
        System::Call 'kernel32::CreateDirectoryW(w r0, p 0) i.r1'
        IntCmp $1 0 0 arconte_stage_created arconte_stage_created
        IntOp $2 $2 + 1
        IntCmp $2 3 arconte_stage_failed arconte_stage_attempt arconte_stage_failed
      arconte_stage_created:
        WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_REMOVAL_VALUE}" "$0"
        !insertmacro ArconteWritePendingPhase "staging"
        ; Nothing is moved unless both the path and the phase read back.
        ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_REMOVAL_VALUE}"
        ReadRegStr $2 HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_PHASE_VALUE}"
        ${If} $1 == $0
        ${AndIf} $2 == "staging"
          StrCpy $ArconteStage $0
          Goto arconte_stage_done
        ${EndIf}
        RMDir "$0"
        ${If} $1 == $0
          ; Only the path was written: do not leave half a record behind.
          DeleteRegValue HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_REMOVAL_VALUE}"
          DeleteRegValue HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_PHASE_VALUE}"
        ${EndIf}
        StrCpy $ArconteRemoveError "$(ArconteRemoveNoRecord)"
        Goto arconte_stage_done
      arconte_stage_failed:
        StrCpy $ArconteRemoveError "$(ArconteRemoveNoStage)"
      arconte_stage_done:
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd

    Function un.ArconteForgetStage
      DeleteRegValue HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_REMOVAL_VALUE}"
      DeleteRegValue HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_PHASE_VALUE}"
      StrCpy $ArconteStage ""
    FunctionEnd

    Function un.ArconteCreateStageDirectory
      Exch $0
      ${If} $ArconteRemoveError == ""
        ClearErrors
        CreateDirectory "$ArconteStage\$0"
        ${If} ${Errors}
          StrCpy $ArconteRemoveError "$(ArconteRemoveStageFile)"
        ${EndIf}
      ${EndIf}
      Pop $0
    FunctionEnd

    Function un.ArconteStageFile
      Exch $0
      !insertmacro ArconteSkipUnownedBar file
      ${If} $ArconteRemoveError == ""
      ${AndIf} ${FileExists} "$INSTDIR\$0"
        ClearErrors
        Rename "$INSTDIR\$0" "$ArconteStage\$0"
        ${If} ${Errors}
          StrCpy $ArconteRemoveError "$(ArconteRemoveRemoveFile)"
        ${EndIf}
      ${EndIf}
      Pop $0
    FunctionEnd

    ; A file present both in the installation and in a staging directory left
    ; by an interrupted removal cannot be explained: neither copy is touched.
    Function un.ArconteRejectRestoreConflict
      Exch $0
      ${If} $ArconteRemoveError == ""
      ${AndIf} $ArconteStage != ""
      ${AndIf} ${FileExists} "$ArconteStage\$0"
      ${AndIf} ${FileExists} "$INSTDIR\$0"
        StrCpy $ArconteRemoveError "$(ArconteRemoveDuplicate)"
      ${EndIf}
      Pop $0
    FunctionEnd

    ; Puts a withdrawn file back. It never overwrites or deletes anything.
    Function un.ArconteRestoreStagedFile
      Exch $0
      Push $1
      ${If} $ArconteStage != ""
      ${AndIf} ${FileExists} "$ArconteStage\$0"
        ${If} ${FileExists} "$INSTDIR\$0"
          StrCpy $ArconteRestoreError "$0"
        ${Else}
          ${GetParent} "$INSTDIR\$0" $1
          CreateDirectory "$1"
          ClearErrors
          Rename "$ArconteStage\$0" "$INSTDIR\$0"
          ${If} ${Errors}
            StrCpy $ArconteRestoreError "$0"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      Pop $1
      Pop $0
    FunctionEnd

    ; Deletes a withdrawn file and checks that it is really gone.
    Function un.ArconteDiscardStagedFile
      Exch $0
      ${If} $ArconteStage != ""
        Delete "$ArconteStage\$0"
        ${If} ${FileExists} "$ArconteStage\$0"
        ${AndIf} $ArconteDiscardError == ""
          StrCpy $ArconteDiscardError "$0"
        ${EndIf}
      ${EndIf}
      Pop $0
    FunctionEnd

    ; RMDir without /r removes a directory only when it is empty.
    Function un.ArconteRemoveStageDirectory
      Exch $0
      ${If} $ArconteStage != ""
        RMDir "$ArconteStage\$0"
      ${EndIf}
      Pop $0
    FunctionEnd

    Function un.ArconteRemoveDirectory
      Exch $0
      !insertmacro ArconteSkipUnownedBar directory
      RMDir "$INSTDIR\$0"
      Pop $0
    FunctionEnd
  !macroend

  ; electron-builder deletes $oldDesktopLink and $oldStartMenuLink after the
  ; files are removed. A shortcut of that name that does not point at this
  ; installation belongs to the user: aim the variable at a path that does not
  ; exist so that the shortcut is left alone.
  !macro ArconteKeepForeignShortcut _LINK _PLACEHOLDER
    ${If} ${FileExists} "${_LINK}"
      Push "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      Push "${_LINK}"
      Call un.ArconteShortcutPointsTo
      Pop $0
      ${If} $0 != 1
        StrCpy ${_LINK} "$PLUGINSDIR\${_PLACEHOLDER}"
      ${EndIf}
    ${EndIf}
  !macroend

  ; An update that did not finish is settled by its own agent before anything
  ; is removed: uninstalling a half-replaced installation would mix two
  ; versions. The agent is run only if it is the file the journal describes.
  ; The welcome page, and then the one that asks about the user's data.
  !macro customUnWelcomePage
    !insertmacro ArconteVisualDeclare
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ArconteVisualWelcomeShow
    !insertmacro MUI_UNPAGE_WELCOME
    !insertmacro ArconteDefineDataPage
    UninstPage custom un.ArconteDataPage un.ArconteDataPageLeave
  !macroend

  ; Called after the data page has created its header and controls.
  !macro ArconteDataPagePresentation
    !ifdef MUI_INCLUDED
      Push "conservar"
      Call un.ArconteVisualScene
    !endif
  !macroend

  ; Inserted immediately before MUI_UNPAGE_INSTFILES by our checked template copy.
  !macro ArconteUninstallProgressPage
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ArconteVisualRemovingShow
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ArconteVisualRemovingLeave
    Function un.ArconteVisualRemovingShow
      Push "instalando"
      Call un.ArconteVisualScene
      StrCpy $ArconteVisualOperation "$(ArconteRemoveTitle)"
      Call un.ArconteVisualProgressBegin
    FunctionEnd
    Function un.ArconteVisualRemovingLeave
      !insertmacro ArconteVisualOperationStopped
    FunctionEnd
  !macroend

  ; The template's hook between the page that removes and the last page.
  !macro customUninstallPage
    !insertmacro ArconteVisualDeclare
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ArconteVisualRemovedShow
  !macroend

  !macro customUnInit
    !insertmacro ArconteLanguageDialog
    !insertmacro ArconteDataReadConsent
    ; $7: 1 when an update was found unfinished.
    StrCpy $7 0
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}-update" "Id"
    ${If} $0 != ""
      StrCpy $7 1
      Push "$0"
      Call un.ArconteIsGuid
      Pop $3
      ${If} $3 == 1
        ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $4
        ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}-update" "AgentPath"
        ReadRegStr $2 HKCU "${INSTALL_REGISTRY_KEY}-update" "AgentSha256"
        StrLen $3 $2
        ${If} $1 == "$4\arconte-recover-$0.exe"
        ${AndIf} $3 = 64
        ${AndIf} ${FileExists} "$1"
          Push "$1"
          Call un.ArconteHasReparseAncestor
          Pop $3
          ${If} $3 != 1
            ${StdUtils.HashFile} $3 "SHA2-256" "$1"
            ${If} $3 == $2
              ExecWait '"$1" --arconte-recover=$0' $3
              ; The template chose the directory to uninstall before this, when the
              ; registration may have been set aside by the unfinished update. Choose
              ; again, now that it is back.
              !ifmacrodef setInstallModePerUser
                !insertmacro setInstallModePerUser
              !endif
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}-update" "Id"
      ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}-update" "Phase"
      ${If} $0 != ""
      ${AndIf} $1 != "committed"
      ${AndIf} $1 != "rolled-back"
        ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}-update" "OldDirectory"
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteRemovePending)" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
    ; An agent that settled an update could not delete itself while it ran, and
    ; after an uninstallation no installer may ever run again to do it. With no
    ; update open, remove every listed agent that is still the recorded file in
    ; the agents' directory; an entry goes only when its agent is gone or is
    ; provably another file.
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}-update" "Id"
    ${If} $0 == ""
      ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $4
      StrCpy $5 0
      ${Do}
        ClearErrors
        EnumRegValue $1 HKCU "${INSTALL_REGISTRY_KEY}-update-agents" $5
        ${If} ${Errors}
          ${ExitDo}
        ${EndIf}
        ReadRegStr $2 HKCU "${INSTALL_REGISTRY_KEY}-update-agents" "$1"
        ${GetParent} "$1" $3
        ; $6: 1 when the entry can be forgotten.
        StrCpy $6 1
        ${If} $3 == $4
        ${AndIf} ${FileExists} "$1"
          StrCpy $6 0
          Push "$1"
          Call un.ArconteHasReparseAncestor
          Pop $3
          ${If} $3 != 1
            ${StdUtils.HashFile} $3 "SHA2-256" "$1"
            StrLen $0 $3
            ${If} $0 = 64
              ${If} $3 == $2
                Delete "$1"
                ${IfNot} ${FileExists} "$1"
                  StrCpy $6 1
                ${EndIf}
              ${Else}
                StrCpy $6 1
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
        ${If} $6 == 1
          DeleteRegValue HKCU "${INSTALL_REGISTRY_KEY}-update-agents" "$1"
        ${Else}
          IntOp $5 $5 + 1
        ${EndIf}
      ${Loop}
      ; /ifempty alone would delete a key that still holds values (NSIS 3.04).
      ClearErrors
      EnumRegValue $1 HKCU "${INSTALL_REGISTRY_KEY}-update-agents" 0
      ${If} ${Errors}
        DeleteRegKey /ifempty HKCU "${INSTALL_REGISTRY_KEY}-update-agents"
        RMDir "$4"
      ${EndIf}
      ClearErrors
    ${EndIf}
    ; Settling the update may have put the previous version back. This
    ; uninstaller only knows the files of its own version, and would call the
    ; removal complete while leaving files of the other. So unless it is the
    ; very uninstaller that is now installed, it removes nothing: the installed
    ; one has to be run.
    ${If} $7 == 1
    ${AndIf} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
      ${StdUtils.HashFile} $1 "SHA2-256" "$EXEPATH"
      ${StdUtils.HashFile} $2 "SHA2-256" "$INSTDIR\${UNINSTALL_FILENAME}"
      StrLen $3 $1
      ${If} $3 != 64
      ${OrIf} $1 != $2
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteRemoveChanged)" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customUnInstall
    InitPluginsDir
    !insertmacro ArconteKeepForeignShortcut $oldDesktopLink "arconte-desktop.lnk"
    !insertmacro ArconteKeepForeignShortcut $oldStartMenuLink "arconte-start-menu.lnk"
  !macroend

  !macro ArconteFailRemoval
    !insertmacro ArconteVisualOperationStopped
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteRemoveFailed)" /SD IDOK
    SetErrorLevel 2
    Quit
  !macroend

  ; Replaces electron-builder's recursive removal. Only packaged files are
  ; removed, and all of them or none: they are first moved into a staging
  ; directory of this installation, and moved back if any cannot be withdrawn.
  !macro customRemoveFiles
    SetOutPath "$TEMP"
    StrCpy $ArconteRemoveError ""
    StrCpy $ArconteRestoreError ""
    StrCpy $ArconteDiscardError ""
    StrCpy $ArconteStage ""
    !insertmacro ArconteReadBarOwnership $INSTDIR

    ; 1. Refuse links before touching anything.
    Push "$INSTDIR"
    Call un.ArconteHasReparseAncestor
    Pop $0
    ${If} $0 == 1
      StrCpy $ArconteRemoveError "$(ArconteRemoveLinkedFolder)"
    ${EndIf}
    !insertmacro ArcontePackagedDirectoriesTopDown un.ArconteRejectLinkedDirectory

    ; Data the user asked to delete and that is open somewhere stops the
    ; uninstallation here, while nothing has been changed.
    !insertmacro ArconteDataPreflight

    ; 2. Settle a removal recorded for this installation that did not finish.
    ${If} $ArconteRemoveError == ""
      Call un.ArconteAdoptRecordedStage
    ${EndIf}
    ${If} $ArconteRemoveError == ""
    ${AndIf} $ArconteStage != ""
      !insertmacro ArcontePackagedDirectoriesTopDown un.ArconteRejectLinkedDirectory
      ${If} $ArconteRemoveError == ""
        ${If} $ArcontePhase == "staging"
          ; Interrupted while withdrawing: put the files back and start over.
          !insertmacro ArcontePackagedFiles un.ArconteRejectRestoreConflict
          ${If} $ArconteRemoveError == ""
            !insertmacro ArcontePackagedFiles un.ArconteRestoreStagedFile
            ${If} $ArconteRestoreError != ""
              StrCpy $ArconteRemoveError "$(ArconteRemoveRestoreFailed)"
            ${EndIf}
          ${EndIf}
        ${Else}
          ; Every file had been withdrawn: finish discarding them.
          !insertmacro ArcontePackagedFiles un.ArconteDiscardStagedFile
          ${If} $ArconteDiscardError != ""
            StrCpy $ArconteRemoveError "$(ArconteRemoveDiscardFailed)"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ${If} $ArconteRemoveError == ""
        ; Nothing of ours is left in it. If the user put files there the
        ; directory is not empty and stays.
        !insertmacro ArcontePackagedDirectoriesBottomUp un.ArconteRemoveStageDirectory
        RMDir "$ArconteStage"
        Call un.ArconteForgetStage
      ${EndIf}
    ${EndIf}

    ; 3. Detect files in use, then withdraw every packaged file. When the
    ; directory no longer exists there is nothing to withdraw.
    !insertmacro ArcontePackagedFiles un.ArconteProbeFile
    ${If} $ArconteRemoveError == ""
    ${AndIf} ${FileExists} "$INSTDIR\*.*"
      Call un.ArconteCreateStage
      !insertmacro ArcontePackagedDirectoriesTopDown un.ArconteCreateStageDirectory
      !insertmacro ArcontePackagedFiles un.ArconteStageFile
      ${If} $ArconteRemoveError != ""
      ${AndIf} $ArconteStage != ""
        !insertmacro ArcontePackagedFiles un.ArconteRestoreStagedFile
        ${If} $ArconteRestoreError == ""
          StrCpy $ArconteRemoveError "$(ArconteRemoveRecovered)"
          !insertmacro ArcontePackagedDirectoriesBottomUp un.ArconteRemoveStageDirectory
          RMDir "$ArconteStage"
          Call un.ArconteForgetStage
        ${Else}
          ; The record is kept so that the next run can finish putting them back.
          StrCpy $ArconteRemoveError "$(ArconteRemoveIncomplete)"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ${If} $ArconteRemoveError != ""
      !insertmacro ArconteFailRemoval
    ${EndIf}

    ; 4. Every packaged file is out of the way: discard them, checking each
    ; one. On failure the record keeps pointing at what is left.
    ${If} $ArconteStage != ""
      !insertmacro ArconteWritePendingPhase "discarding"
      ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_PENDING_PHASE_VALUE}"
      ${If} $0 != "discarding"
        ; Without the recorded phase an interrupted discard would later be
        ; taken for an interrupted withdrawal. Delete nothing: put it all back.
        !insertmacro ArcontePackagedFiles un.ArconteRestoreStagedFile
        ${If} $ArconteRestoreError == ""
          StrCpy $ArconteRemoveError "$(ArconteRemoveSaveFailed)"
          !insertmacro ArcontePackagedDirectoriesBottomUp un.ArconteRemoveStageDirectory
          RMDir "$ArconteStage"
          Call un.ArconteForgetStage
        ${Else}
          StrCpy $ArconteRemoveError "$(ArconteRemoveSaveRestoreFailed)"
        ${EndIf}
        !insertmacro ArconteFailRemoval
      ${EndIf}
      !insertmacro ArcontePackagedFiles un.ArconteDiscardStagedFile
      ${If} $ArconteDiscardError != ""
        StrCpy $ArconteRemoveError "$(ArconteRemoveLeftovers)"
        !insertmacro ArconteFailRemoval
      ${EndIf}
      !insertmacro ArcontePackagedDirectoriesBottomUp un.ArconteRemoveStageDirectory
      RMDir "$ArconteStage"
      Call un.ArconteForgetStage
    ${EndIf}

    ; The application is gone. Only now, and only if asked, the user's data.
    ; Only after successful withdrawal. Never remove a different program's Run entry.
    ${If} $ArconteHadBar == 1
      ReadRegStr $0 HKCU "${ARCONTE_BAR_RUN_KEY}" "ArconteBar"
      ${If} $0 == '"$INSTDIR\${ARCONTE_BAR_EXE}"'
        DeleteRegValue HKCU "${ARCONTE_BAR_RUN_KEY}" "ArconteBar"
        ReadRegStr $0 HKCU "${ARCONTE_BAR_RUN_KEY}" "ArconteBar"
        ${If} $0 == '"$INSTDIR\${ARCONTE_BAR_EXE}"'
          StrCpy $ArconteRemoveError "$(ArconteRemoveBarStartup)"
          !insertmacro ArconteFailRemoval
        ${EndIf}
      ${EndIf}
      ClearErrors
    ${EndIf}
    !insertmacro ArconteDataPurgeNow

    ; 5. Directories are removed only when empty, so files added by the user
    ; stay where they are.
    !insertmacro ArcontePackagedDirectoriesBottomUp un.ArconteRemoveDirectory
    ; Nothing else is deleted by name here: a file that is not in the manifest
    ; is the user's, whatever it is called.
    Delete "$INSTDIR\${UNINSTALL_FILENAME}"
    RMDir "$INSTDIR"
  !macroend
!endif

!define MUI_BGCOLOR "F5EFE2"
!define MUI_TEXTCOLOR "211E1B"
!ifdef BUILD_UNINSTALLER
  !define MUI_WELCOMEPAGE_TITLE "$(ArconteRemoveTitle)"
  !define MUI_WELCOMEPAGE_TEXT "$(ArconteRemoveIntro)"
  !define MUI_FINISHPAGE_TITLE "$(ArconteRemoveFinished)"
  !define MUI_FINISHPAGE_TEXT "$(ArconteRemoveDone)"
!else
!define MUI_WELCOMEPAGE_TITLE "$(ArconteSetupWelcome)"
!define MUI_WELCOMEPAGE_TEXT "$(ArconteSetupIntro)"
!define MUI_FINISHPAGE_TITLE "$(ArconteSetupFinished)"
!define MUI_FINISHPAGE_TEXT "$(ArconteSetupDone)"
!endif

!ifndef BUILD_UNINSTALLER
  Var ArconteDesktopBox
  Var ArconteMenuBox
  Var ArconteBarBox
  Var ArconteBarState
  Var ArconteDesktopState
  Var ArconteMenuState
  Var ArcontePathValid
  Var ArconteScanRoot
  Var ArconteForeignEntry
  Var ArcontePreviousExe
  Var ArconteDesktopLinkForeign
  Var ArconteMenuLinkForeign
  !insertmacro ArconteSetupStrings

  ; Presentation: the name of what the page that installs is doing, for the step
  ; in course. It is an update when a version is registered for this user and its
  ; folder is there, which is how installer-update.nsh tells the two apart; this
  ; reads the same value and decides nothing.
  !macro ArconteVisualNameOperation
    StrCpy $ArconteVisualOperation "$(ArconteSetupInstall)"
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $0 != ""
    ${AndIf} ${FileExists} "$0\*.*"
      StrCpy $ArconteVisualOperation "$(ArconteSetupUpdate)"
    ${EndIf}
  !macroend

  !macro customHeader
    !insertmacro ArconteDefineReparseFunctions ""
    !insertmacro ArconteDefineIsGuid ""
    !insertmacro ArconteDefineShortcutFunctions ""
    !insertmacro ArconteDefinePackagedKind ArcontePackagedKind
    !ifmacrodef ArconteDefineFaultFunctions
      !insertmacro ArconteDefineFaultFunctions
    !endif
    !insertmacro ArconteDefineUpdateFunctions

    ; The panel, the picture of each page, and the page that sums up the choices.
    !ifdef MUI_INCLUDED
      !insertmacro ArconteVisualDeclare
      !insertmacro ArconteVisualDefineFunctions ""
      !insertmacro ArconteVisualDefineInner ""
      !insertmacro ArconteVisualDefinePageShow "" Welcome "bienvenida" Wide $mui.WelcomePage
      !insertmacro ArconteVisualDefineOwnPageShow "" Directory "ubicacion" 1019
      !insertmacro ArconteVisualDefineInstallingPage ArconteVisualNameOperation
      !insertmacro ArconteVisualDefinePageShow "" Finish "listo" Wide $mui.FinishPage
      !insertmacro ArconteVisualDefineSummaryPage $ArconteDesktopState $ArconteMenuState
    !endif

    ; Replaces the shortcut path on the stack with 1 when a shortcut exists
    ; there and belongs to someone else: it points neither at the application
    ; being installed nor at the installation registered before it.
    Function ArconteIsForeignShortcut
      Exch $0
      Push $1
      StrCpy $1 0
      ${If} ${FileExists} "$0"
        Push "$appExe"
        Push "$0"
        Call ArconteShortcutPointsTo
        Pop $1
        ${If} $1 != 1
        ${AndIf} $ArcontePreviousExe != ""
          Push "$ArcontePreviousExe"
          Push "$0"
          Call ArconteShortcutPointsTo
          Pop $1
        ${EndIf}
        ${If} $1 == 1
          StrCpy $1 0
        ${Else}
          StrCpy $1 1
        ${EndIf}
      ${EndIf}
      StrCpy $0 $1
      Pop $1
      Exch $0
    FunctionEnd

    ; Replaces the path on the stack with its absolute form without a trailing
    ; backslash, or with "" when it cannot be resolved. The path need not
    ; exist, unlike with GetFullPathName, which returns "" for a new folder.
    Function ArconteNormalizePath
      Exch $0
      Push $1
      System::Call 'kernel32::GetFullPathNameW(w r0, i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r1'
      ${If} $1 <= 0
      ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
        StrCpy $0 ""
      ${Else}
        StrCpy $1 $0 1 -1
        ${If} $1 == "\"
          StrLen $1 $0
          ${If} $1 > 3
            StrCpy $0 $0 -1
          ${EndIf}
        ${EndIf}
      ${EndIf}
      Pop $1
      Exch $0
    FunctionEnd

    ; Sets $ArcontePathValid to 1 when the directory on the stack is safe to
    ; install into: no link on its path, and either missing, empty, or exactly
    ; the registered ARCONTE installation. The directory need not exist yet.
    Function ArconteValidateDirectory
      Exch $0
      Push $1
      Push $2
      StrCpy $ArcontePathValid 0
      Push $0
      Call ArconteNormalizePath
      Pop $0
      StrCmp $0 "" arconte_validate_done
      Push $0
      Call ArconteHasReparseAncestor
      Pop $1
      StrCmp $1 1 arconte_validate_done
      ; An existing file cannot be the installation directory.
      ${If} ${FileExists} "$0"
      ${AndIfNot} ${FileExists} "$0\*.*"
        Goto arconte_validate_done
      ${EndIf}
      ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $1 != ""
        Push $1
        Call ArconteNormalizePath
        Pop $1
        ; The executable may be missing after a removal that could not be
        ; completed; the registered uninstaller is what finishes it.
        ${If} $1 == $0
        ${AndIf} ${FileExists} "$0\${UNINSTALL_FILENAME}"
          StrCpy $ArcontePathValid 1
          Goto arconte_validate_done
        ${EndIf}
      ${EndIf}
      ClearErrors
      FindFirst $1 $2 "$0\*"
      ${If} ${Errors}
        ; Nothing to list: the directory does not exist yet.
        StrCpy $ArcontePathValid 1
        Goto arconte_validate_done
      ${EndIf}
      arconte_validate_entry:
        StrCmp $2 "" arconte_validate_empty
        StrCmp $2 "." arconte_validate_next
        StrCmp $2 ".." arconte_validate_next
        Goto arconte_validate_close
      arconte_validate_next:
        FindNext $1 $2
        Goto arconte_validate_entry
      arconte_validate_empty:
        StrCpy $ArcontePathValid 1
      arconte_validate_close:
        FindClose $1
      arconte_validate_done:
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd

    ; Walks one directory of a previous installation; the stack holds its path
    ; relative to $ArconteScanRoot ("" for the root, otherwise with a leading
    ; backslash). Reads only. Stores in $ArconteForeignEntry the first entry
    ; that is a link or is not part of the packaged file list.
    Function ArconteScanPreviousDirectory
      Exch $R0
      Push $R1
      Push $R2
      Push $R3
      ClearErrors
      FindFirst $R1 $R2 "$ArconteScanRoot$R0\*"
      IfErrors arconte_scan_done
      arconte_scan_entry:
        StrCmp $R2 "" arconte_scan_close
        StrCmp $R2 "." arconte_scan_next
        StrCmp $R2 ".." arconte_scan_next
        Push "$ArconteScanRoot$R0\$R2"
        Call ArconteIsReparse
        Pop $R3
        StrCmp $R3 1 arconte_scan_foreign
        ${If} $R0 == ""
          StrCmp $R2 "${UNINSTALL_FILENAME}" arconte_scan_next
        ${EndIf}
        StrCpy $R3 "$R0\$R2" "" 1
        Push $R3
        Call ArcontePackagedKind
        Pop $R3
        ${If} ${FileExists} "$ArconteScanRoot$R0\$R2\*.*"
          StrCmp $R3 "dir" 0 arconte_scan_foreign
          Push "$R0\$R2"
          Call ArconteScanPreviousDirectory
          StrCmp $ArconteForeignEntry "" arconte_scan_next arconte_scan_close
        ${EndIf}
        StrCmp $R3 "file" arconte_scan_next arconte_scan_foreign
      arconte_scan_next:
        FindNext $R1 $R2
        Goto arconte_scan_entry
      arconte_scan_foreign:
        StrCpy $ArconteForeignEntry "$ArconteScanRoot$R0\$R2"
      arconte_scan_close:
        FindClose $R1
      arconte_scan_done:
      Pop $R3
      Pop $R2
      Pop $R1
      Pop $R0
    FunctionEnd

    ; electron-builder runs the uninstaller of the registered version before
    ; installing. Versions that predate the manifest-based uninstaller delete
    ; their whole directory recursively, so let that happen only when the
    ; directory holds nothing but ARCONTE's packaged files and no links.
    ; $ArconteForeignEntry is "" when it is safe to continue.
    Function ArconteCheckPreviousInstall
      Push $0
      Push $1
      StrCpy $ArconteForeignEntry ""
      StrCpy $ArconteScanRoot ""
      ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
      !ifdef UNINSTALL_REGISTRY_KEY_2
        ${If} $0 == ""
          ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
        ${EndIf}
      !endif
      ; Without a registered uninstaller nothing is removed.
      StrCmp $0 "" arconte_previous_done
      ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_MANIFEST_UNINSTALL_VALUE}"
      StrCmp $1 "1" arconte_previous_done
      ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      Push $1
      Call ArconteNormalizePath
      Pop $ArconteScanRoot
      ${If} $ArconteScanRoot == ""
        ; The location that would be deleted cannot be determined: fail closed.
        StrCpy $ArconteForeignEntry "$(ArconteSetupUnknown)"
        Goto arconte_previous_done
      ${EndIf}
      Push $ArconteScanRoot
      Call ArconteHasReparseAncestor
      Pop $1
      ${If} $1 == 1
        StrCpy $ArconteForeignEntry "$ArconteScanRoot"
        Goto arconte_previous_done
      ${EndIf}
      Push ""
      Call ArconteScanPreviousDirectory
      arconte_previous_done:
      Pop $1
      Pop $0
    FunctionEnd

    ; Disables Siguiente while the chosen directory is not acceptable.
    Function .onVerifyInstDir
      ; Presentation, and nothing else: NSIS calls this when the page of the
      ; folder appears and at every change of the folder, and never in a silent
      ; installation. The call draws; it keeps every register and decides nothing.
      ; In a program without pages it is not compiled.
      !ifdef MUI_INCLUDED
        Call ArconteVisualDirectoryShow
      !endif
      Push $0
      StrCpy $0 "$INSTDIR"
      !ifdef allowToChangeInstallationDirectory
        ; electron-builder appends the application folder before installing
        ; when the chosen path does not mention it. Validate that destination.
        Push $1
        ${StrContains} $1 "${APP_FILENAME}" "$INSTDIR"
        ${If} $1 == ""
          StrCpy $0 "$INSTDIR\${APP_FILENAME}"
        ${EndIf}
        Pop $1
      !endif
      Push $0
      Call ArconteValidateDirectory
      Pop $0
      ${If} $ArcontePathValid != 1
        Abort
      ${EndIf}
    FunctionEnd

    ; Runs before electron-builder's install section, in silent mode too:
    ; before extracting files or invoking the previous uninstaller.
    Section "-Validate directory"
      SectionIn RO
      ; Remember where the registered version runs from before its uninstaller
      ; removes the registration: its shortcuts are ARCONTE's own.
      StrCpy $ArcontePreviousExe ""
      ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${If} $0 != ""
        StrCpy $ArcontePreviousExe "$0\${APP_EXECUTABLE_FILENAME}"
      ${EndIf}
      ; Every check below reads the per-user registration.
      ${If} $installMode == "all"
        !insertmacro ArconteVisualOperationStopped
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteSetupCurrentOnly)" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
      Push "$INSTDIR"
      Call ArconteValidateDirectory
      ${If} $ArcontePathValid != 1
        !insertmacro ArconteVisualOperationStopped
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteSetupInvalidPath)" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
      Call ArconteCheckPreviousInstall
      ${If} $ArconteForeignEntry != ""
        !insertmacro ArconteVisualOperationStopped
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteSetupForeign)" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    SectionEnd
  !macroend

  ; Runs before the template's single-instance check.
  !macro preInit
    !insertmacro ArconteUpdateAgentMode
    !insertmacro ArconteLanguageDialog
  !macroend

  !macro customInit
    StrCpy $ArconteDesktopState ${BST_CHECKED}
    StrCpy $ArconteMenuState ${BST_CHECKED}
    !insertmacro ArconteUpdateSettlePending
    Push $0
    Push $1
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    !insertmacro ArconteReadBarOwnership $0
    StrCpy $ArconteBarState ${BST_UNCHECKED}
    ${If} $ArconteHadBar == 1
      StrCpy $ArconteBarState ${BST_CHECKED}
    ${EndIf}
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} "$0" "/ARCONTE_BAR=" $1
    ${IfNot} ${Errors}
      ${If} $1 == "1"
        StrCpy $ArconteBarState ${BST_CHECKED}
      ${ElseIf} $1 == "0"
        StrCpy $ArconteBarState ${BST_UNCHECKED}
      ${Else}
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
    ClearErrors
    Pop $1
    Pop $0
  !macroend

  !macro customInstallMode
    StrCpy $isForceCurrentInstall "1"
  !macroend

  !macro customWelcomePage
    !insertmacro ArconteVisualDeclare
    !insertmacro skipPageIfUpdated
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW ArconteVisualWelcomeShow
    !insertmacro MUI_PAGE_WELCOME
    ; Nothing is named here for the page of the folder. The template's page of
    ; the installation mode comes first and takes any callback named at this
    ; point for itself, in a function that never gets that far in ARCONTE. The
    ; picture of the folder page is set from .onVerifyInstDir, which Windows
    ; makes NSIS call when that page appears.
  !macroend

  !macro customPageAfterChangeDir
    !insertmacro ArconteVisualDeclare
    Page custom ArconteShortcutsShow ArconteShortcutsLeave
    ; What was chosen, before anything is installed. Reads only.
    Page custom ArconteSummaryShow
    ; The next Modern UI page of the template is the one that installs: its
    ; picture, its bar and the step in course when it is shown, and the step in
    ; course taken away when its sections have ended.
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW ArconteVisualInstallingShow
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE ArconteVisualInstallingLeave

    Function ArconteShortcutsShow
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}

      StrCpy $ArconteVisualPage $0
      !insertmacro MUI_HEADER_TEXT "$(ArconteSetupShortcuts)" "$(ArconteSetupHint)"
      ${NSD_CreateCheckbox} 0 8u 100% 12u "$(ArconteSetupDesktop)"
      Pop $ArconteDesktopBox
      ${NSD_SetState} $ArconteDesktopBox $ArconteDesktopState
      ${NSD_OnClick} $ArconteDesktopBox ArconteShortcutsChanged
      ${NSD_CreateCheckbox} 0 29u 100% 12u "$(ArconteSetupMenu)"
      Pop $ArconteMenuBox
      ${NSD_SetState} $ArconteMenuBox $ArconteMenuState
      ${NSD_OnClick} $ArconteMenuBox ArconteShortcutsChanged
      ${NSD_CreateCheckbox} 0 52u 100% 13u "$(ArconteSetupBar)"
      Pop $ArconteBarBox
      ${NSD_SetState} $ArconteBarBox $ArconteBarState
      ${NSD_OnClick} $ArconteBarBox ArconteShortcutsChanged
      ${NSD_CreateLabel} 12u 69u 92% 36u "$(ArconteSetupBarInfo)"
      Pop $0
      Push "accesos"
      Call ArconteVisualScene
      Call ArconteVisualInner
      nsDialogs::Show
    FunctionEnd

    ; NSIS does not call the leave callback when navigating Back. Persist each
    ; selection when it changes so the next visit restores the user's choices.
    Function ArconteShortcutsChanged
      Pop $0
      ${NSD_GetState} $ArconteDesktopBox $ArconteDesktopState
      ${NSD_GetState} $ArconteMenuBox $ArconteMenuState
      ${NSD_GetState} $ArconteBarBox $ArconteBarState
    FunctionEnd

    Function ArconteShortcutsLeave
      ${NSD_GetState} $ArconteDesktopBox $ArconteDesktopState
      ${NSD_GetState} $ArconteMenuBox $ArconteMenuState
      ${NSD_GetState} $ArconteBarBox $ArconteBarState
    FunctionEnd
  !macroend

  ; The last page. The template offers no callback for the page it inserts; it
  ; offers this macro in place of that page. What follows is the template's own
  ; block (assistedInstaller.nsh of app-builder-lib 26.18.0), to the letter, plus
  ; the one line that names the callback. If the template changes that block,
  ; this copy must change with it.
  !macro customFinishPage
    !ifndef HIDE_RUN_AFTER_FINISH
      Function StartApp
        ${if} ${isUpdated}
          StrCpy $1 "--updated"
        ${else}
          StrCpy $1 ""
        ${endif}
        ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
      FunctionEnd

      !define MUI_FINISHPAGE_RUN
      !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
    !endif
    !insertmacro ArconteVisualDeclare
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW ArconteVisualFinishShow
    !insertmacro MUI_PAGE_FINISH
  !macroend

  ; electron-builder creates or replaces $newDesktopLink and $newStartMenuLink
  ; right after the files are extracted. Where a shortcut of that name already
  ; exists and is not ARCONTE's, aim the variables at the installer's temporary
  ; directory instead: the user's shortcut is neither replaced nor, later,
  ; deleted, and ARCONTE gets no shortcut in that place.
  !macro ArconteSpareForeignShortcut _NEW _OLD _FLAG _PLACEHOLDER
    StrCpy ${_FLAG} 0
    Push "${_NEW}"
    Call ArconteIsForeignShortcut
    Pop $0
    ${If} $0 == 1
      StrCpy ${_FLAG} 1
      ${If} ${_OLD} == ${_NEW}
        StrCpy ${_OLD} "$PLUGINSDIR\${_PLACEHOLDER}"
      ${EndIf}
      StrCpy ${_NEW} "$PLUGINSDIR\${_PLACEHOLDER}"
    ${EndIf}
  !macroend

  !macro ArconteSpareForeignShortcuts
    InitPluginsDir
    !insertmacro ArconteSpareForeignShortcut $newDesktopLink $oldDesktopLink $ArconteDesktopLinkForeign "arconte-desktop.lnk"
    !insertmacro ArconteSpareForeignShortcut $newStartMenuLink $oldStartMenuLink $ArconteMenuLinkForeign "arconte-start-menu.lnk"
  !macroend

  ; The only hooks electron-builder offers between extracting the files and
  ; creating the shortcuts, one per architecture.
  !macro customFiles_x64
    !insertmacro ArconteSpareForeignShortcuts
  !macroend
  !macro customFiles_ia32
    !insertmacro ArconteSpareForeignShortcuts
  !macroend
  !macro customFiles_arm64
    !insertmacro ArconteSpareForeignShortcuts
  !macroend

  !macro customInstall
    ; This version's uninstaller removes only the packaged files.
    WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" "${ARCONTE_MANIFEST_UNINSTALL_VALUE}" "1"
    ${If} $ArconteMenuLinkForeign == 1
      ; The Start menu entry is the user's own: open the application itself.
      StrCpy $launchLink "$appExe"
    ${EndIf}
    ${If} $ArconteDesktopState == ${BST_UNCHECKED}
      WinShell::UninstShortcut "$newDesktopLink"
      Delete "$newDesktopLink"
    ${EndIf}
    ${If} $ArconteMenuState == ${BST_UNCHECKED}
      WinShell::UninstShortcut "$newStartMenuLink"
      Delete "$newStartMenuLink"
      StrCpy $launchLink "$appExe"
    ${EndIf}
    ; Last of all: everything above is still undone if this does not commit.
    !insertmacro ArconteUpdateCommit
  !macroend
!endif
