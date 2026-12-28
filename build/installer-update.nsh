; Update transaction for the installer. Included by installer.nsh.
;
; electron-builder's install section removed the previous version and only then
; extracted the new one. Here the new version is extracted and checked first,
; the previous one is moved aside (never deleted) and everything is undone if
; the update does not reach its commit. The steps are driven by a journal in
; the registry, so a process that dies can be recovered later by the
; transaction's own agent: a verified copy of this installer.
;
; Rules that every step follows:
;   * A phase counts only once it has been written, read back and flushed.
;   * A file is ours only if its SHA-256 is the one recorded for it. Anything
;     else found in its place belongs to someone else and is left alone.
;   * Nothing is deleted recursively. Files are moved or deleted one by one,
;     from the recorded lists.

; Does nothing in the installer that is shipped. QA fixtures are compiled with
; installer-faults.nsh, which defines it to fail or die at a named point.
!ifmacrondef ArconteFaultPoint
  !macro ArconteFaultPoint _NAME
  !macroend
!endif

!define ARCONTE_TX_PREFIX ".arconte-update-"
!define ARCONTE_AGENT_PREFIX "arconte-recover-"
!define ARCONTE_HKCU 0x80000001
!define /ifndef ARCONTE_RUNONCE_KEY "Software\Microsoft\Windows\CurrentVersion\RunOnce"

Var ArconteTxId
Var ArconteTxPhase
Var ArconteTxTarget     ; directory the new version is installed into
Var ArconteTxPrevious   ; directory of the registered previous version, or ""
Var ArconteTxNew        ; transaction directory inside the target
Var ArconteTxOld        ; transaction directory inside the previous directory
Var ArconteTxCreated    ; 1 when this installer created the target directory
Var ArconteTxAgent
Var ArconteTxError      ; why the update cannot continue
Var ArconteTxUndoError  ; why the previous version could not be put back
Var ArconteTxResult
Var ArconteTxCallback
Var ArconteTxIndex
Var ArconteTxPending    ; 1 when something of the transaction that is still ours could not be removed
Var ArconteTxSettled    ; 1 when this run found an earlier transaction and settled it

!macro ArconteDefineUpdateFunctions
  !define /ifndef ARCONTE_UPDATE_REGISTRY_KEY "${INSTALL_REGISTRY_KEY}-update"
  !define /ifndef ARCONTE_RUNONCE_VALUE "${PRODUCT_NAME} update recovery"
  !insertmacro ArconteUpdateStrings

  ; ---------- small helpers ----------

  ; $ArconteTxResult: SHA-256 of the file on the stack, or "" when it cannot be read.
  Function ArconteTxHash
    Exch $0
    Push $1
    StrCpy $ArconteTxResult ""
    ${If} ${FileExists} "$0"
      ${StdUtils.HashFile} $1 "SHA2-256" "$0"
      StrLen $0 $1
      ${If} $0 = 64
        StrCpy $ArconteTxResult $1
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; Writes the file on the stack through to the disk.
  Function ArconteTxFlushFile
    Exch $0
    Push $1
    ${If} $ArconteTxError == ""
      System::Call 'kernel32::CreateFileW(w r0, i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r1'
      ${If} $1 = -1
        StrCpy $ArconteTxError "$(ArconteUpdateSyncFile)"
      ${Else}
        System::Call 'kernel32::FlushFileBuffers(p r1) i.r0'
        System::Call 'kernel32::CloseHandle(p r1)'
        ${If} $0 = 0
          StrCpy $ArconteTxError "$(ArconteUpdateSync)"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; Flushes the journal. A value that reads back is visible, not yet durable.
  Function ArconteTxFlushJournal
    Push $0
    Push $1
    ${If} $ArconteTxError == ""
      System::Call 'advapi32::RegOpenKeyExW(p ${ARCONTE_HKCU}, w "${ARCONTE_UPDATE_REGISTRY_KEY}", i 0, i 0x20019, *p .r0) i.r1'
      ${If} $1 = 0
        System::Call 'advapi32::RegFlushKey(p r0) i.r1'
        System::Call 'advapi32::RegCloseKey(p r0)'
      ${EndIf}
      ${If} $1 <> 0
        StrCpy $ArconteTxError "$(ArconteUpdateSave)"
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; Records the phase on the stack: written, read back and flushed.
  Function ArconteTxSetPhase
    Exch $0
    Push $1
    ${If} $ArconteTxError == ""
      WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Phase" "$0"
      ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Phase"
      ${If} $1 != $0
        ; Not written: the journal and the phase in memory both keep the old one.
        StrCpy $ArconteTxError "$(ArconteUpdatePhase)"
      ${Else}
        ; From here the journal says $0, so memory says the same, whether or
        ; not the flush succeeds. A phase that is visible but not known to be
        ; durable is not compensated by writing the old one back: that write
        ; would be no more durable than this one. The caller decides what is
        ; still safe to do; around the commit, nothing is.
        StrCpy $ArconteTxPhase $0
        Call ArconteTxFlushJournal
        ${If} $0 == "committed"
          !insertmacro ArconteFaultPoint "flush-committed"
        ${ElseIf} $0 == "rolled-back"
          !insertmacro ArconteFaultPoint "flush-rolled-back"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; $ArconteTxResult: 1 when the string on the stack is a GUID as CoCreateGuid
  ; gives it, without braces.
  Function ArconteTxIsGuid
    Call ArconteIsGuid
    Pop $ArconteTxResult
  FunctionEnd

  ; $ArconteTxResult: 1 when the string on the stack is a plain relative path:
  ; it cannot leave the directory it is joined to.
  Function ArconteTxIsPlainRelative
    Exch $0
    Push $1
    StrCpy $ArconteTxResult 1
    ${If} $0 == ""
      StrCpy $ArconteTxResult 0
    ${EndIf}
    StrCpy $1 $0 1
    ${If} $1 == "\"
      StrCpy $ArconteTxResult 0
    ${EndIf}
    ${StrContains} $1 ".." "$0"
    ${If} $1 != ""
      StrCpy $ArconteTxResult 0
    ${EndIf}
    ${StrContains} $1 ":" "$0"
    ${If} $1 != ""
      StrCpy $ArconteTxResult 0
    ${EndIf}
    ${StrContains} $1 "/" "$0"
    ${If} $1 != ""
      StrCpy $ArconteTxResult 0
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; $ArconteTxResult: 1 when the directory holding the file on the stack is
  ; reached through a link. Checked before every move and every deletion, so a
  ; junction slipped into the tree during an interruption is never followed.
  Function ArconteTxParentLinked
    Exch $0
    ${GetParent} "$0" $0
    Push $0
    Call ArconteHasReparseAncestor
    Pop $ArconteTxResult
    Pop $0
  FunctionEnd

  ; $ArconteTxResult: 1 when the directory on the stack is the transaction
  ; directory of $ArconteTxId inside the directory below it, reached through no link.
  Function ArconteTxOwnsDirectory
    Exch $0   ; transaction directory
    Exch
    Exch $1   ; directory that must contain it
    Push $2
    StrCpy $ArconteTxResult 0
    ${If} $0 == "$1\${ARCONTE_TX_PREFIX}$ArconteTxId"
    ${AndIf} $ArconteTxId != ""
    ${AndIf} $1 != ""
      Push $0
      Call ArconteHasReparseAncestor
      Pop $2
      ${If} $2 != 1
        StrCpy $ArconteTxResult 1
      ${EndIf}
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Removes the empty directories below (and including) the one on the stack.
  ; It deletes no file and enters no link.
  Function ArconteTxPruneDirectories
    Exch $R0
    Push $R1
    Push $R2
    Push $R3
    Push $R0
    Call ArconteIsReparse
    Pop $R3
    ${If} $R3 != 1
      ClearErrors
      FindFirst $R1 $R2 "$R0\*"
      ${IfNot} ${Errors}
        ${DoWhile} $R2 != ""
          ${If} $R2 != "."
          ${AndIf} $R2 != ".."
          ${AndIf} ${FileExists} "$R0\$R2\*.*"
            Push "$R0\$R2"
            Call ArconteTxPruneDirectories
          ${EndIf}
          FindNext $R1 $R2
        ${Loop}
        FindClose $R1
      ${EndIf}
      RMDir "$R0"
    ${EndIf}
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
  FunctionEnd

  ; $ArconteTxResult: 1 when either of the two files on the stack sits in a
  ; directory reached through a link.
  Function ArconteTxEitherLinked
    Exch $0
    Exch
    Exch $1
    Push $0
    Call ArconteTxParentLinked
    ${If} $ArconteTxResult != 1
      Push $1
      Call ArconteTxParentLinked
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; ---------- registry snapshots ----------

  ; Copies the HKCU key below the top of the stack onto the HKCU key on top.
  ; $ArconteTxResult: 1 copied, 0 the source does not exist, error.
  Function ArconteTxCopyRegistryTree
    Exch $1   ; destination
    Exch
    Exch $0   ; source
    Push $2
    Push $3
    Push $4
    StrCpy $ArconteTxResult error
    System::Call 'advapi32::RegOpenKeyExW(p ${ARCONTE_HKCU}, w r0, i 0, i 0x20019, *p .r2) i.r4'
    ${If} $4 = 2
      StrCpy $ArconteTxResult 0
    ${ElseIf} $4 = 0
      DeleteRegKey HKCU "$1"
      System::Call 'advapi32::RegCreateKeyExW(p ${ARCONTE_HKCU}, w r1, i 0, p 0, i 0, i 0xF003F, p 0, *p .r3, p 0) i.r4'
      ${If} $4 = 0
        System::Call 'advapi32::RegCopyTreeW(p r2, p 0, p r3) i.r4'
        ${If} $4 = 0
          System::Call 'advapi32::RegFlushKey(p r3) i.r4'
        ${EndIf}
        System::Call 'advapi32::RegCloseKey(p r3)'
        ${If} $4 = 0
          StrCpy $ArconteTxResult 1
        ${EndIf}
      ${EndIf}
      System::Call 'advapi32::RegCloseKey(p r2)'
    ${EndIf}
    Pop $4
    Pop $3
    Pop $2
    ; After "Exch $1 / Exch / Exch $0" the old $0 is on top of the old $1.
    Pop $0
    Pop $1
  FunctionEnd

  ; $ArconteTxResult: 1 when every value (name, type and data) and every subkey
  ; of the HKCU key below the top of the stack is also in the key on top.
  Function ArconteTxRegistryContains
    Exch $1   ; key that must contain everything
    Exch
    Exch $0   ; key whose content is looked for
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    Push $9
    Push $R0
    Push $R1
    Push $R2
    StrCpy $ArconteTxResult 0
    System::Call 'advapi32::RegOpenKeyExW(p ${ARCONTE_HKCU}, w r0, i 0, i 0x20019, *p .r2) i.r4'
    ${If} $4 = 0
      System::Call 'advapi32::RegOpenKeyExW(p ${ARCONTE_HKCU}, w r1, i 0, i 0x20019, *p .r3) i.r4'
      ${If} $4 = 0
        System::Alloc 16384
        Pop $5
        System::Alloc 16384
        Pop $6
        StrCpy $ArconteTxResult 1
        StrCpy $7 0
        ${Do}
          System::Call 'advapi32::RegEnumValueW(p r2, i r7, w .r8, *i ${NSIS_MAX_STRLEN}, p 0, *i .r9, p r5, *i 16384 R0) i.r4'
          ${If} $4 = 259
            ${ExitDo}
          ${EndIf}
          ${If} $4 = 0
            System::Call 'advapi32::RegQueryValueExW(p r3, w r8, p 0, *i .R1, p r6, *i 16384 R2) i.r4'
          ${EndIf}
          ${If} $4 = 0
          ${AndIf} $9 = $R1
          ${AndIf} $R0 = $R2
            System::Call 'ntdll::RtlCompareMemory(p r5, p r6, i R0) i.r4'
            ${If} $4 <> $R0
              StrCpy $ArconteTxResult 0
            ${EndIf}
          ${Else}
            StrCpy $ArconteTxResult 0
          ${EndIf}
          ${If} $ArconteTxResult = 0
            ${ExitDo}
          ${EndIf}
          IntOp $7 $7 + 1
        ${Loop}
        System::Free $5
        System::Free $6
        StrCpy $7 0
        ${DoWhile} $ArconteTxResult = 1
          System::Call 'advapi32::RegEnumKeyExW(p r2, i r7, w .r8, *i ${NSIS_MAX_STRLEN}, p 0, p 0, p 0, p 0) i.r4'
          ${If} $4 = 259
            ${ExitDo}
          ${EndIf}
          ${If} $4 = 0
            Push "$0\$8"
            Push "$1\$8"
            Call ArconteTxRegistryContains
          ${Else}
            StrCpy $ArconteTxResult 0
          ${EndIf}
          IntOp $7 $7 + 1
        ${Loop}
        System::Call 'advapi32::RegCloseKey(p r3)'
      ${EndIf}
      System::Call 'advapi32::RegCloseKey(p r2)'
    ${EndIf}
    Pop $R2
    Pop $R1
    Pop $R0
    Pop $9
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    ; After "Exch $1 / Exch / Exch $0" the old $0 is on top of the old $1.
    Pop $0
    Pop $1
  FunctionEnd

  ; $ArconteTxResult: 1 when the two HKCU keys on the stack hold the same tree.
  Function ArconteTxRegistryEqual
    Exch $1
    Exch
    Exch $0
    Push $0
    Push $1
    Call ArconteTxRegistryContains
    ${If} $ArconteTxResult = 1
      Push $1
      Push $0
      Call ArconteTxRegistryContains
    ${EndIf}
    ; After "Exch $1 / Exch / Exch $0" the old $0 is on top of the old $1.
    Pop $0
    Pop $1
  FunctionEnd

  ; Snapshots the registration key on the stack under the journal name below it
  ; and records whether the key existed. The copy is compared with the original.
  Function ArconteTxSnapshotRegistry
    Exch $1   ; journal name: install or uninstall
    Exch
    Exch $0   ; registration key
    ${If} $ArconteTxError == ""
      Push $0
      Push "${ARCONTE_UPDATE_REGISTRY_KEY}\registry\$1"
      Call ArconteTxCopyRegistryTree
      ${If} $ArconteTxResult == 1
        Push $0
        Push "${ARCONTE_UPDATE_REGISTRY_KEY}\registry\$1"
        Call ArconteTxRegistryEqual
        ${If} $ArconteTxResult != 1
          StrCpy $ArconteTxResult error
        ${EndIf}
      ${EndIf}
      ${If} $ArconteTxResult == error
        StrCpy $ArconteTxError "$(ArconteUpdateCopyRegistry)"
      ${Else}
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Had-$1" "$ArconteTxResult"
      ${EndIf}
    ${EndIf}
    ; After "Exch $1 / Exch / Exch $0" the old $0 is on top of the old $1.
    Pop $0
    Pop $1
  FunctionEnd

  ; Puts the registration key on the stack back as its snapshot says, or
  ; removes it when it did not exist. Records a failure in $ArconteTxUndoError.
  Function ArconteTxRestoreRegistry
    Exch $1   ; journal name
    Exch
    Exch $0   ; registration key
    Push $2
    ReadRegStr $2 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Had-$1"
    ${If} $2 == 0
      ; The key did not exist before: remove what the new version wrote, and
      ; make sure it is gone.
      DeleteRegKey HKCU "$0"
      System::Call 'advapi32::RegOpenKeyExW(p ${ARCONTE_HKCU}, w r0, i 0, i 0x20019, *p .r2) i.r1'
      ${If} $1 = 0
        System::Call 'advapi32::RegCloseKey(p r2)'
        StrCpy $ArconteTxUndoError "$(ArconteUpdateRemoveKey)"
      ${EndIf}
    ${ElseIf} $2 == 1
      Push "${ARCONTE_UPDATE_REGISTRY_KEY}\registry\$1"
      Push $0
      Call ArconteTxRegistryEqual
      ${If} $ArconteTxResult != 1
        Push "${ARCONTE_UPDATE_REGISTRY_KEY}\registry\$1"
        Push $0
        Call ArconteTxCopyRegistryTree
        Push "${ARCONTE_UPDATE_REGISTRY_KEY}\registry\$1"
        Push $0
        Call ArconteTxRegistryEqual
        ${If} $ArconteTxResult != 1
          StrCpy $ArconteTxUndoError "$(ArconteUpdateRestoreRegistry)"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $2
    ; After "Exch $1 / Exch / Exch $0" the old $0 is on top of the old $1.
    Pop $0
    Pop $1
  FunctionEnd

  ; ---------- lists of files ----------

  ; Calls $ArconteTxCallback with (hash, relative path) for every previous file
  ; recorded in the journal.
  Function ArconteTxForEachOldFile
    Push $0
    Push $1
    StrCpy $ArconteTxIndex 0
    ${Do}
      ClearErrors
      EnumRegValue $0 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}\old-files" $ArconteTxIndex
      ; The error flag, not an empty name, marks the end of the values.
      ${If} ${Errors}
        ${ExitDo}
      ${EndIf}
      ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}\old-files" "$0"
      Push $0
      Call ArconteTxIsPlainRelative
      Push $ArconteTxIndex
      StrLen $ArconteTxIndex $1
      ${If} $ArconteTxResult = 1
      ${AndIf} $ArconteTxIndex = 64
        Push $1
        Push $0
        Call $ArconteTxCallback
      ${Else}
        StrCpy $ArconteTxError "$(ArconteUpdateBadJournal)"
        StrCpy $ArconteTxUndoError $ArconteTxError
      ${EndIf}
      Pop $ArconteTxIndex
      IntOp $ArconteTxIndex $ArconteTxIndex + 1
    ${Loop}
    Pop $1
    Pop $0
  FunctionEnd

  ; Calls $ArconteTxCallback with (hash, relative path) for every file of the
  ; new version, the uninstaller included.
  Function ArconteTxForEachNewFile
    !insertmacro ArcontePackagedFileHashes $ArconteTxCallback
    Push "${ARCONTE_UNINSTALLER_SHA256}"
    Push "${UNINSTALL_FILENAME}"
    Call $ArconteTxCallback
  FunctionEnd

  ; Records one file of the previous version, with its SHA-256, if it exists.
  ; A file in use stops the update here, before anything has been moved.
  Function ArconteTxSnapshotFile
    Exch $0
    !insertmacro ArconteSkipUnownedBar file
    Push $1
    Push $2
    ${If} $ArconteTxError == ""
    ${AndIf} ${FileExists} "$ArconteTxPrevious\$0"
    ${AndIfNot} ${FileExists} "$ArconteTxPrevious\$0\*.*"
      StrCpy $1 "$ArconteTxPrevious\$0"
      ; Opening for writing fails with a sharing violation while the file is a
      ; running program or loaded library, and changes nothing.
      System::Call 'kernel32::CreateFileW(w r1, i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r1 ?e'
      Pop $2
      ${If} $1 = -1
        ${If} $2 = 32
          StrCpy $ArconteTxError "$(ArconteUpdateBusy)"
        ${EndIf}
      ${Else}
        System::Call 'kernel32::CloseHandle(p r1)'
      ${EndIf}
      ${If} $ArconteTxError == ""
        Push "$ArconteTxPrevious\$0"
        Call ArconteTxHash
        ${If} $ArconteTxResult == ""
          StrCpy $ArconteTxError "$(ArconteUpdateRead)"
        ${Else}
          WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}\old-files" "$0" "$ArconteTxResult"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Same, for a name read from the registration of the previous version: it is
  ; used only if it is a plain relative path.
  Function ArconteTxSnapshotRecordedFile
    Exch $0
    Push $0
    Call ArconteTxIsPlainRelative
    ${If} $ArconteTxResult = 1
      Push $0
      Call ArconteTxSnapshotFile
    ${EndIf}
    Pop $0
  FunctionEnd

  ; ---------- per-file steps; each receives (hash, relative path) ----------

  ; The extracted new file must be exactly the packaged one.
  Function ArconteTxVerifyNewFile
    Exch $0
    Exch
    Exch $1
    ${If} $ArconteTxError == ""
      Push "$ArconteTxNew\new\$0"
      Call ArconteTxHash
      ${If} $1 == ""
        StrCpy $ArconteTxError "$(ArconteUpdateHash)"
      ${ElseIf} $ArconteTxResult != $1
        StrCpy $ArconteTxError "$(ArconteUpdateMismatch)"
      ${Else}
        Push "$ArconteTxNew\new\$0"
        Call ArconteTxFlushFile
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; Moves one previous file aside. Safe to repeat after an interruption.
  Function ArconteTxWithdrawFile
    Exch $0
    Exch
    Exch $1
    Push $2
    ${If} $ArconteTxError == ""
      Push "$ArconteTxPrevious\$0"
      Push "$ArconteTxOld\old\$0"
      Call ArconteTxEitherLinked
      ${If} $ArconteTxResult == 1
        StrCpy $ArconteTxError "$(ArconteUpdateLink)"
      ${ElseIf} ${FileExists} "$ArconteTxOld\old\$0"
        ; Already moved. Something else in its old place is not ours.
        ${If} ${FileExists} "$ArconteTxPrevious\$0"
          StrCpy $ArconteTxError "$(ArconteUpdateUnexpected)"
        ${EndIf}
      ${ElseIf} ${FileExists} "$ArconteTxPrevious\$0"
        Push "$ArconteTxPrevious\$0"
        Call ArconteTxHash
        ${If} $ArconteTxResult != $1
          StrCpy $ArconteTxError "$(ArconteUpdateChanged)"
        ${Else}
          ${GetParent} "$ArconteTxOld\old\$0" $2
          CreateDirectory "$2"
          ClearErrors
          Rename "$ArconteTxPrevious\$0" "$ArconteTxOld\old\$0"
          ${If} ${Errors}
          ${OrIfNot} ${FileExists} "$ArconteTxOld\old\$0"
            StrCpy $ArconteTxError "$(ArconteUpdateBackup)"
          ${EndIf}
        ${EndIf}
      ${Else}
        StrCpy $ArconteTxError "$(ArconteUpdateDisappeared)"
      ${EndIf}
      !insertmacro ArconteFaultPoint "withdraw-file"
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Moves one new file into the target. Safe to repeat after an interruption.
  Function ArconteTxPlaceFile
    Exch $0
    Exch
    Exch $1
    Push $2
    ; The whole payload was verified in staging. Unselected files stay there
    ; until commit/rollback, so both recovery paths can use the full manifest.
    StrCpy $2 $0 22
    ${If} $ArconteBarState != 1
    ${AndIf} $2 == "resources\arconte-bar\"
      ${If} $0 == "${ARCONTE_BAR_EXE}"
      ${AndIf} ${FileExists} "$ArconteTxTarget\$0"
        StrCpy $ArconteTxError "$(ArconteUpdateForeignBar)"
      ${EndIf}
      Pop $2
      Pop $1
      Pop $0
      Return
    ${EndIf}
    ${If} $ArconteTxError == ""
      Push "$ArconteTxTarget\$0"
      Push "$ArconteTxNew\new\$0"
      Call ArconteTxEitherLinked
      ${If} $ArconteTxResult == 1
        StrCpy $ArconteTxError "$(ArconteUpdateTargetLink)"
      ${ElseIf} ${FileExists} "$ArconteTxTarget\$0"
        ; Either placed already, or somebody else's file is in the way.
        Push "$ArconteTxTarget\$0"
        Call ArconteTxHash
        ${If} ${FileExists} "$ArconteTxNew\new\$0"
        ${OrIf} $ArconteTxResult != $1
          StrCpy $ArconteTxError "$(ArconteUpdateForeign)"
        ${EndIf}
      ${ElseIf} ${FileExists} "$ArconteTxNew\new\$0"
        ${GetParent} "$ArconteTxTarget\$0" $2
        CreateDirectory "$2"
        ClearErrors
        Rename "$ArconteTxNew\new\$0" "$ArconteTxTarget\$0"
        ${If} ${Errors}
        ${OrIfNot} ${FileExists} "$ArconteTxTarget\$0"
          StrCpy $ArconteTxError "$(ArconteUpdatePlace)"
        ${EndIf}
      ${Else}
        StrCpy $ArconteTxError "$(ArconteUpdateMissing)"
      ${EndIf}
      !insertmacro ArconteFaultPoint "place-file"
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Takes one new file back out of the target, but only when it carries the
  ; packaged SHA-256. A file with any other content is somebody else's.
  Function ArconteTxUnplaceFile
    Exch $0
    Exch
    Exch $1
    Push $2
    ${If} ${FileExists} "$ArconteTxTarget\$0"
    ${AndIfNot} ${FileExists} "$ArconteTxNew\new\$0"
      Push "$ArconteTxTarget\$0"
      Push "$ArconteTxNew\new\$0"
      Call ArconteTxEitherLinked
      ${If} $ArconteTxResult == 1
        StrCpy $ArconteTxUndoError "$(ArconteUpdateSkipLink)"
      ${Else}
        Push "$ArconteTxTarget\$0"
        Call ArconteTxHash
        ${If} $ArconteTxResult == $1
          ${GetParent} "$ArconteTxNew\new\$0" $2
          CreateDirectory "$2"
          ClearErrors
          Rename "$ArconteTxTarget\$0" "$ArconteTxNew\new\$0"
          ${If} ${Errors}
            StrCpy $ArconteTxUndoError "$(ArconteUpdateRemove)"
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    !insertmacro ArconteFaultPoint "unplace-file"
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Puts one previous file back. If something else now occupies its place, both
  ; are kept: the previous copy stays in the transaction directory.
  Function ArconteTxRestoreFile
    Exch $0
    Exch
    Exch $1
    Push $2
    Push "$ArconteTxPrevious\$0"
    Push "$ArconteTxOld\old\$0"
    Call ArconteTxEitherLinked
    ${If} $ArconteTxResult == 1
      StrCpy $ArconteTxUndoError "$(ArconteUpdateRestoreLink)"
    ${ElseIf} ${FileExists} "$ArconteTxOld\old\$0"
      Push "$ArconteTxOld\old\$0"
      Call ArconteTxHash
      ${If} $ArconteTxResult != $1
        StrCpy $ArconteTxUndoError "$(ArconteUpdateModified)"
      ${ElseIf} ${FileExists} "$ArconteTxPrevious\$0"
        Push "$ArconteTxPrevious\$0"
        Call ArconteTxHash
        ${If} $ArconteTxResult != $1
          StrCpy $ArconteTxUndoError "$(ArconteUpdateConflict)"
        ${EndIf}
      ${Else}
        ${GetParent} "$ArconteTxPrevious\$0" $2
        CreateDirectory "$2"
        ClearErrors
        Rename "$ArconteTxOld\old\$0" "$ArconteTxPrevious\$0"
        ${If} ${Errors}
          StrCpy $ArconteTxUndoError "$(ArconteUpdateRestore)"
        ${EndIf}
      ${EndIf}
    ${Else}
      Push "$ArconteTxPrevious\$0"
      Call ArconteTxHash
      ${If} $ArconteTxResult != $1
        StrCpy $ArconteTxUndoError "$(ArconteUpdateLost)"
      ${EndIf}
    ${EndIf}
    !insertmacro ArconteFaultPoint "restore-file"
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Deletes one file that was moved aside or extracted, if it is still the
  ; recorded one. Leaves $ArconteTxResult untouched; a leftover is not an error.
  Function ArconteTxDiscardOldFile
    Exch $0
    Exch
    Exch $1
    ${If} ${FileExists} "$ArconteTxOld\old\$0"
      Push "$ArconteTxOld\old\$0"
      Call ArconteTxParentLinked
      ${If} $ArconteTxResult == 1
        ; Not followed. It has to be looked at again before the journal goes.
        StrCpy $ArconteTxPending 1
      ${Else}
        Push "$ArconteTxOld\old\$0"
        Call ArconteTxHash
        ${If} $ArconteTxResult == ""
          ; Unreadable, most likely in use. That does not make it somebody
          ; else's: it has to be looked at again.
          StrCpy $ArconteTxPending 1
        ${EndIf}
        ${If} $ArconteTxResult == $1
          Delete "$ArconteTxOld\old\$0"
          ${If} ${FileExists} "$ArconteTxOld\old\$0"
            StrCpy $ArconteTxPending 1
          ${EndIf}
        ${EndIf}
        ; A file with any other content is no longer ours: it stays, and
        ; nothing more is owed to it.
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  Function ArconteTxDiscardNewFile
    Exch $0
    Exch
    Exch $1
    ${If} ${FileExists} "$ArconteTxNew\new\$0"
      Push "$ArconteTxNew\new\$0"
      Call ArconteTxParentLinked
      ${If} $ArconteTxResult == 1
        ; Not followed. It has to be looked at again before the journal goes.
        StrCpy $ArconteTxPending 1
      ${Else}
        Push "$ArconteTxNew\new\$0"
        Call ArconteTxHash
        ; Only the recorded content makes it ours, also for the process that
        ; extracted it: that process cannot tell a file it wrote badly from
        ; one somebody replaced meanwhile. Anything else stays for
        ; ArconteTxConserve.
        ${If} $ArconteTxResult == ""
          ; Unreadable, most likely in use. That does not make it somebody
          ; else's: it has to be looked at again.
          StrCpy $ArconteTxPending 1
        ${EndIf}
        ${If} $ArconteTxResult == $1
          Delete "$ArconteTxNew\new\$0"
          ${If} ${FileExists} "$ArconteTxNew\new\$0"
            StrCpy $ArconteTxPending 1
          ${EndIf}
        ${EndIf}
        ; A file with any other content is not known to be ours: it is not
        ; deleted.
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; Records one installed file in the registration, for the next update.
  Function ArconteTxRecordInstalledFile
    Exch $0
    Exch
    Exch $1
    Push $2
    StrCpy $2 $0 22
    ${If} $ArconteBarState == 1
    ${OrIf} $2 != "resources\arconte-bar\"
      ClearErrors
      WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}\Files" "$0" "$1"
      ${If} ${Errors}
        StrCpy $ArconteTxError "$(ArconteUpdateRecord)"
      ${EndIf}
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; ---------- shortcuts ----------

  ; Snapshots ARCONTE's own shortcut. Stack: journal name, path where the new
  ; version will have its shortcut, path of the existing one.
  Function ArconteTxSnapshotShortcut
    Exch $2   ; existing shortcut
    Exch 2
    Exch $0   ; journal name: desktop or start-menu
    Exch
    Exch $1   ; shortcut of the new version
    ${If} $ArconteTxError == ""
      WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0" "$1"
      WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0-saved" ""
      ; Whether anything was already where the new shortcut will go: a file
      ; that appears there later was most likely created by this update.
      ${If} ${FileExists} "$1"
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0-present" "1"
      ${Else}
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0-present" "0"
      ${EndIf}
      ${If} ${FileExists} "$2"
        Push "$2"
        Call ArconteTxHash
        StrCpy $1 $ArconteTxResult
        CopyFiles /SILENT "$2" "$ArconteTxNew\links\$0.lnk"
        Push "$ArconteTxNew\links\$0.lnk"
        Call ArconteTxHash
        ${If} $1 == ""
        ${OrIf} $ArconteTxResult != $1
          StrCpy $ArconteTxError "$(ArconteUpdateBackupShortcut)"
        ${Else}
          Push "$ArconteTxNew\links\$0.lnk"
          Call ArconteTxFlushFile
          WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0-saved" "$2"
          WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0-sha256" "$1"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
    Pop $2
  FunctionEnd

  ; Puts the shortcut named on the stack back as it was. A shortcut found in
  ; its place that is neither the saved one nor the new version's is kept.
  Function ArconteTxRestoreShortcut
    Exch $0
    Push $1
    Push $2
    Push $3
    ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0"
    ReadRegStr $2 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0-saved"
    ReadRegStr $3 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0-sha256"
    ; Paths read from the journal are used only if they name ARCONTE's shortcut.
    ${GetFileName} "$1" $ArconteTxResult
    ${If} $ArconteTxResult != "${SHORTCUT_NAME}.lnk"
      StrCpy $1 ""
    ${EndIf}
    ${GetFileName} "$2" $ArconteTxResult
    ${If} $ArconteTxResult != "${SHORTCUT_NAME}.lnk"
      StrCpy $2 ""
    ${EndIf}
    ; A shortcut the new version created is the only kind removed here.
    ${If} $1 != ""
    ${AndIf} $1 != $2
    ${AndIf} ${FileExists} "$1"
      Push "$1"
      Call ArconteTxHash
      ${If} $ArconteTxResult == ""
        ; It cannot be read, most likely because it is in use. If nothing was
        ; there when the update began, that is no proof that it is somebody
        ; else's: look again later. If something already was, it is not ours.
        ReadRegStr $ArconteTxResult HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0-present"
        ${If} $ArconteTxResult != 1
          StrCpy $ArconteTxUndoError "$(ArconteUpdateVerifyShortcut)"
        ${EndIf}
      ${Else}
        Push "$ArconteTxTarget\${APP_EXECUTABLE_FILENAME}"
        Push "$1"
        Call ArconteShortcutPointsTo
        Pop $ArconteTxResult
        ${If} $ArconteTxResult == 1
          Delete "$1"
          ${If} ${FileExists} "$1"
            StrCpy $ArconteTxUndoError "$(ArconteUpdateRemoveShortcut)"
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ${If} $2 != ""
      Push "$2"
      Call ArconteTxHash
      ${If} $ArconteTxResult != $3
        StrCpy $1 1
        ${If} ${FileExists} "$2"
          ; Replace it only if it is the new version's own shortcut.
          Push "$ArconteTxTarget\${APP_EXECUTABLE_FILENAME}"
          Push "$2"
          Call ArconteShortcutPointsTo
          Pop $1
        ${EndIf}
        ${If} $1 == 1
          CopyFiles /SILENT "$ArconteTxNew\links\$0.lnk" "$2"
          Push "$2"
          Call ArconteTxHash
        ${EndIf}
        ${If} $ArconteTxResult != $3
          StrCpy $ArconteTxUndoError "$(ArconteUpdateRestoreShortcut)"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  Function ArconteTxDiscardShortcutCopy
    Exch $0
    Push $1
    ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Link-$0-sha256"
    ${If} ${FileExists} "$ArconteTxNew\links\$0.lnk"
      Push "$ArconteTxNew\links\$0.lnk"
      Call ArconteTxHash
      ${If} $ArconteTxResult == ""
        StrCpy $ArconteTxPending 1
      ${ElseIf} $ArconteTxResult == $1
        Delete "$ArconteTxNew\links\$0.lnk"
        ${If} ${FileExists} "$ArconteTxNew\links\$0.lnk"
          StrCpy $ArconteTxPending 1
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; ---------- remains of uncertain identity ----------

  ; Records a folder of conserved remains where the record outlives the
  ; journal, and lists it among those still to be announced.
  ; $ArconteTxResult: 1 when both records are durable.
  Function ArconteTxIndexRecovered
    Exch $0
    Push $1
    Push $2
    Push $3
    StrCpy $ArconteTxResult 0
    WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-recovered" "$0" "$ArconteTxId"
    WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-recovered\notice" "$0" "$ArconteTxId"
    ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-recovered" "$0"
    ReadRegStr $2 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-recovered\notice" "$0"
    ${If} $1 == $ArconteTxId
    ${AndIf} $2 == $ArconteTxId
      StrCpy $3 1   ; 0 only when both keys have been flushed
      System::Call 'advapi32::RegOpenKeyExW(p ${ARCONTE_HKCU}, w "${ARCONTE_UPDATE_REGISTRY_KEY}-recovered\notice", i 0, i 0x20019, *p .r1) i.r2'
      ${If} $2 = 0
        System::Call 'advapi32::RegFlushKey(p r1) i.r2'
        System::Call 'advapi32::RegCloseKey(p r1)'
      ${EndIf}
      ${If} $2 = 0
        System::Call 'advapi32::RegOpenKeyExW(p ${ARCONTE_HKCU}, w "${ARCONTE_UPDATE_REGISTRY_KEY}-recovered", i 0, i 0x20019, *p .r1) i.r2'
        ${If} $2 = 0
          System::Call 'advapi32::RegFlushKey(p r1) i.r2'
          System::Call 'advapi32::RegCloseKey(p r1)'
        ${EndIf}
        ${If} $2 = 0
          StrCpy $3 0
        ${EndIf}
      ${EndIf}
      Push $ArconteTxError
      StrCpy $ArconteTxError ""
      !insertmacro ArconteFaultPoint "flush-recovered-index"
      ${If} $ArconteTxError != ""
        StrCpy $3 1
      ${EndIf}
      Pop $ArconteTxError
      ${If} $3 = 0
        StrCpy $ArconteTxResult 1
      ${EndIf}
    ${EndIf}
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; What is still in a transaction folder once everything recognised by its
  ; content has been deleted cannot be told apart: a file half written by an
  ; installer that died, or a file somebody put there. None of it is deleted
  ; and nothing is written into it. The folder goes, whole and with a single
  ; rename, out of the installation and next to it, on the same volume: the
  ; rename happens or it does not, it looks into nothing and follows no link.
  ; A name that exists is never used. The name is in the journal before the
  ; rename, and in a record of its own before the journal may go.
  ;
  ; Whatever keeps this from being finished and recorded leaves the tidying up
  ; pending: the folder is in use, the place next to the installation cannot
  ; be written or is reached through a link, every name is taken, a record
  ; cannot be made durable, or the folder is in neither place while the
  ; journal says it was to be moved.
  ; Stack: journal name (new or old), below it the transaction folder.
  Function ArconteTxConserve
    Exch $1   ; journal name
    Exch
    Exch $0   ; transaction folder
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    StrCpy $6 0   ; 1 once nothing is owed any more
    ${GetParent} "$0" $3     ; the installation folder
    ${GetFileName} "$3" $4   ; its name
    ${GetParent} "$3" $3     ; where it is
    StrCpy $7 "$3\$4.arconte-recovered-$ArconteTxId"
    ; $8: 1 when remains may be put next to the installation.
    StrCpy $8 0
    ${If} $3 != ""
    ${AndIf} $4 != ""
    ${AndIf} $ArconteTxId != ""
      Push "$3\$4"
      Call ArconteTxParentLinked
      ${If} $ArconteTxResult != 1
        StrCpy $8 1
      ${EndIf}
    ${EndIf}
    ; The name the journal gives is trusted only if it is one of those this
    ; function chooses: never a path from anywhere else.
    ReadRegStr $2 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Recovery-$1"
    StrCpy $5 0
    ${If} $2 == $7
      StrCpy $5 1
    ${Else}
      StrCpy $ArconteTxResult 2
      ${DoWhile} $ArconteTxResult <= 9
        ${If} $2 == "$7-$ArconteTxResult"
          StrCpy $5 1
        ${EndIf}
        IntOp $ArconteTxResult $ArconteTxResult + 1
      ${Loop}
    ${EndIf}
    ${IfNot} ${FileExists} "$0"
      ${If} $2 == ""
        ; Nothing was left in it and nothing was ever to be moved.
        StrCpy $6 1
      ${ElseIf} $5 == 1
      ${AndIf} $8 == 1
        ReadRegStr $5 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-recovered" "$2"
        Push $2
        Call ArconteIsReparse
        Pop $3
        ${If} $5 == $ArconteTxId
          ; Recorded by an earlier run. What became of the folder since is
          ; its owner's business; make sure the record is durable.
          Push $2
          Call ArconteTxIndexRecovered
          StrCpy $6 $ArconteTxResult
        ${ElseIf} ${FileExists} "$2\*.*"
        ${AndIf} $3 != 1
          ; Moved by a run that died before it could record it.
          Push $2
          Call ArconteTxIndexRecovered
          StrCpy $6 $ArconteTxResult
        ${EndIf}
        ; In neither place, or a link where it should be: not finished.
      ${EndIf}
    ${Else}
      Push $0
      Call ArconteIsReparse
      Pop $5
      ${If} $5 != 1
      ${AndIf} $8 == 1
        StrCpy $5 1
        ${Do}
          StrCpy $2 $7
          ${If} $5 > 1
            StrCpy $2 "$7-$5"
          ${EndIf}
          ${IfNot} ${FileExists} "$2"
            Push $ArconteTxError
            StrCpy $ArconteTxError ""
            WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Recovery-$1" "$2"
            Call ArconteTxFlushJournal
            !insertmacro ArconteFaultPoint "flush-recovery"
            StrCpy $ArconteTxResult $ArconteTxError
            Pop $ArconteTxError
            ReadRegStr $3 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Recovery-$1"
            ${If} $ArconteTxResult != ""
            ${OrIf} $3 != $2
              ${ExitDo}
            ${EndIf}
            !insertmacro ArconteFaultPoint "conserve-recorded"
            ; No copy and no replacement: a rename, or nothing.
            System::Call 'kernel32::MoveFileW(w r0, w r2) i.s'
            Pop $ArconteTxResult
            ${If} $ArconteTxResult <> 0
              !insertmacro ArconteFaultPoint "conserve-moved"
              Push $2
              Call ArconteTxIndexRecovered
              StrCpy $6 $ArconteTxResult
              ${ExitDo}
            ${EndIf}
            ; Not moved. Unless somebody took the name meanwhile, another
            ; name would fare no better.
            ${IfNot} ${FileExists} "$2"
              ${ExitDo}
            ${EndIf}
          ${EndIf}
          IntOp $5 $5 + 1
          ${If} $5 > 9
            ${ExitDo}
          ${EndIf}
        ${Loop}
      ${EndIf}
    ${EndIf}
    ${If} $6 != 1
      StrCpy $ArconteTxPending 1
    ${EndIf}
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    ; After "Exch $1 / Exch / Exch $0" the old $0 is on top of the old $1.
    Pop $0
    Pop $1
  FunctionEnd

  ; ---------- recovery agent ----------

  ; $ArconteTxResult: where the agent of $ArconteTxId lives.
  Function ArconteTxAgentPath
    Push $0
    ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $0
    StrCpy $ArconteTxResult "$0\${ARCONTE_AGENT_PREFIX}$ArconteTxId.exe"
    Pop $0
  FunctionEnd

  ; Makes a verified copy of this installer that can finish or undo the
  ; transaction later, and arms it for the next sign-in.
  Function ArconteTxPrepareAgent
    Push $0
    Push $1
    Push $2
    ${If} $ArconteTxError == ""
      Call ArconteTxAgentPath
      StrCpy $0 $ArconteTxResult
      ${GetParent} "$0" $2
      CreateDirectory "$2"
      Push "$0"
      Call ArconteTxParentLinked
      StrCpy $2 $ArconteTxResult
      Push "$EXEPATH"
      Call ArconteTxHash
      StrCpy $1 $ArconteTxResult
      ${If} $2 == 1
      ${OrIf} $1 == ""
        StrCpy $ArconteTxError "$(ArconteUpdatePrepareRecovery)"
      ${Else}
        ; Listed before it exists, so that a copy left behind by a process
        ; that dies right here is still found and removed by a later run.
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-agents" "$0" "$1"
        ; An independent copy, never a link to the downloaded file, which may
        ; be replaced while the transaction is open. CopyFileW with its last
        ; argument set refuses to write over an existing file.
        StrCpy $2 "$EXEPATH"
        System::Call 'kernel32::CopyFileW(w r2, w r0, i 1) i.r2'
        ${If} $2 = 0
          DeleteRegValue HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-agents" "$0"
          StrCpy $ArconteTxError "$(ArconteUpdateCreateRecovery)"
        ${Else}
          Push "$0"
          Call ArconteTxHash
          ${If} $ArconteTxResult != $1
            StrCpy $ArconteTxError "$(ArconteUpdateVerifyRecovery)"
          ${Else}
            Push "$0"
            Call ArconteTxFlushFile
            StrCpy $ArconteTxAgent $0
            WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "AgentPath" "$0"
            WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "AgentSha256" "$1"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      !insertmacro ArconteFaultPoint "agent"
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; $ArconteTxResult: 1 when the journal names an agent that is where this
  ; transaction's agent belongs and still has the recorded SHA-256.
  Function ArconteTxAgentIsValid
    Push $0
    Push $1
    Push $2
    ReadRegStr $0 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "AgentPath"
    ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "AgentSha256"
    Push "$ArconteTxId"
    Call ArconteIsGuid
    Pop $2
    ${If} $2 == 1
      Call ArconteTxAgentPath
      StrLen $2 $1
      ${If} $0 == $ArconteTxResult
      ${AndIf} $2 = 64
        Push "$0"
        Call ArconteHasReparseAncestor
        Pop $2
        ${If} $2 != 1
          Push "$0"
          Call ArconteTxHash
          ${If} $ArconteTxResult == $1
            StrCpy $ArconteTxAgent $0
            StrCpy $ArconteTxResult 1
          ${Else}
            StrCpy $ArconteTxResult 0
          ${EndIf}
        ${Else}
          StrCpy $ArconteTxResult 0
        ${EndIf}
      ${Else}
        StrCpy $ArconteTxResult 0
      ${EndIf}
    ${Else}
      StrCpy $ArconteTxResult 0
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Deletes agents of finished transactions, each only if it is still the
  ; recorded file in the agents' directory.
  Function ArconteTxRemoveSpentAgents
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $3
    ReadRegStr $4 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "AgentPath"
    StrCpy $5 0
    ${Do}
      ClearErrors
      EnumRegValue $0 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-agents" $5
      ${If} ${Errors}
        ${ExitDo}
      ${EndIf}
      ${If} $0 == $4
      ${OrIf} $0 == $EXEPATH
        ; The agent of the open transaction, or this very program, which
        ; cannot delete itself: left for a later run.
        IntOp $5 $5 + 1
      ${Else}
        ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-agents" "$0"
        ${GetParent} "$0" $2
        ; $2: 1 when the entry can be forgotten.
        ${If} $2 != $3
          ; Not in the agents' directory: never ours to delete.
          StrCpy $2 1
        ${ElseIfNot} ${FileExists} "$0"
          StrCpy $2 1
        ${Else}
          StrCpy $2 0
          Push "$0"
          Call ArconteTxParentLinked
          ${If} $ArconteTxResult != 1
            Push "$0"
            Call ArconteTxHash
            ${If} $ArconteTxResult == $1
              Delete "$0"
              ${IfNot} ${FileExists} "$0"
                StrCpy $2 1
              ${EndIf}
            ${ElseIf} $ArconteTxResult != ""
              ; Another file now: no longer the agent that was recorded.
              StrCpy $2 1
            ${EndIf}
            ; Unreadable or still there, most likely running: the entry
            ; stays, so that a later run finds it.
          ${EndIf}
        ${EndIf}
        ${If} $2 == 1
          DeleteRegValue HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-agents" "$0"
        ${Else}
          IntOp $5 $5 + 1
        ${EndIf}
      ${EndIf}
    ${Loop}
    ; The NSIS that electron-builder ships (3.04) takes /ifempty to mean "has
    ; no subkeys" and deletes a key that still holds values: the index of the
    ; agents left for later. So look for a value first.
    ClearErrors
    EnumRegValue $0 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-agents" 0
    ${If} ${Errors}
      DeleteRegKey /ifempty HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-agents"
    ${EndIf}
    ClearErrors
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; ---------- the transaction ----------

  ; Opens the transaction: its directories and its journal.
  Function ArconteTxBegin
    Push $0
    Push $1
    StrCpy $ArconteTxError ""
    StrCpy $ArconteTxUndoError ""
    StrCpy $ArconteTxPhase ""
    StrCpy $ArconteTxAgent ""
    StrCpy $ArconteTxCreated 0
    StrCpy $ArconteTxId ""
    StrCpy $ArconteTxNew ""
    StrCpy $ArconteTxOld ""
    Push "$INSTDIR"
    Call ArconteNormalizePath
    Pop $ArconteTxTarget
    StrCpy $ArconteTxPrevious ""
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $0 != ""
      Push $0
      Call ArconteNormalizePath
      Pop $0
      ${If} ${FileExists} "$0\*.*"
        StrCpy $ArconteTxPrevious $0
      ${EndIf}
    ${EndIf}
    System::Call 'ole32::CoCreateGuid(g .r0) i.r1'
    StrCpy $0 $0 36 1
    Push $0
    Call ArconteTxIsGuid
    ${If} $ArconteTxResult != 1
    ${OrIf} $ArconteTxTarget == ""
      StrCpy $ArconteTxError "$(ArconteUpdateStart)"
    ${Else}
      StrCpy $ArconteTxId $0
      StrCpy $ArconteTxNew "$ArconteTxTarget\${ARCONTE_TX_PREFIX}$ArconteTxId"
      StrCpy $ArconteTxOld $ArconteTxNew
      ${If} $ArconteTxPrevious != ""
      ${AndIf} $ArconteTxPrevious != $ArconteTxTarget
        StrCpy $ArconteTxOld "$ArconteTxPrevious\${ARCONTE_TX_PREFIX}$ArconteTxId"
      ${EndIf}
      ${IfNot} ${FileExists} "$ArconteTxTarget\*.*"
        StrCpy $ArconteTxCreated 1
      ${EndIf}
      ; Order matters. The agent exists and is verified before the journal is
      ; published; the journal is durable, with its phase, before the first
      ; directory is created. So whatever a later run finds on disk, it finds
      ; the journal that explains it and the agent that can settle it.
      DeleteRegKey HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}"
      Call ArconteTxPrepareAgent
      ${If} $ArconteTxError == ""
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Target" "$ArconteTxTarget"
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Previous" "$ArconteTxPrevious"
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "NewDirectory" "$ArconteTxNew"
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "OldDirectory" "$ArconteTxOld"
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "CreatedTarget" "$ArconteTxCreated"
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Version" "${VERSION}"
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Phase" "extracting"
        ; The identifier goes last: a journal without it is not a transaction,
        ; and one with it always has a phase.
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Id" "$ArconteTxId"
        ReadRegStr $0 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Id"
        ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "NewDirectory"
        ${If} $0 != $ArconteTxId
        ${OrIf} $1 != $ArconteTxNew
          StrCpy $ArconteTxError "$(ArconteUpdateRegister)"
        ${Else}
          StrCpy $ArconteTxPhase "extracting"
          Call ArconteTxFlushJournal
        ${EndIf}
      ${EndIf}
      ${If} $ArconteTxError == ""
        WriteRegStr HKCU "${ARCONTE_RUNONCE_KEY}" "${ARCONTE_RUNONCE_VALUE}" '"$ArconteTxAgent" --arconte-recover=$ArconteTxId'
        ReadRegStr $0 HKCU "${ARCONTE_RUNONCE_KEY}" "${ARCONTE_RUNONCE_VALUE}"
        ${If} $0 == ""
          StrCpy $ArconteTxError "$(ArconteUpdateSchedule)"
        ${EndIf}
      ${EndIf}
      !insertmacro ArconteFaultPoint "journal"
      ${If} $ArconteTxError != ""
        ; No directory has been created yet. Only the agent's copy and perhaps
        ; part of the journal exist: withdraw them and there is no transaction.
        DeleteRegValue HKCU "${ARCONTE_RUNONCE_KEY}" "${ARCONTE_RUNONCE_VALUE}"
        DeleteRegKey HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}"
        StrCpy $ArconteTxId ""
        Call ArconteTxRemoveSpentAgents
      ${Else}
        ${If} $ArconteTxCreated == 1
          CreateDirectory "$ArconteTxTarget"
        ${EndIf}
        ; CreateDirectoryW fails if the name exists: a folder somebody
        ; already had can never be taken for the transaction's.
        StrCpy $0 $ArconteTxNew
        System::Call 'kernel32::CreateDirectoryW(w r0, p 0) i.r1'
        ${If} $1 <> 0
        ${AndIf} $ArconteTxOld != $ArconteTxNew
          StrCpy $0 $ArconteTxOld
          System::Call 'kernel32::CreateDirectoryW(w r0, p 0) i.r1'
        ${EndIf}
        ${If} $1 = 0
          StrCpy $ArconteTxError "$(ArconteUpdateFolder)"
        ${Else}
          CreateDirectory "$ArconteTxNew\new"
          CreateDirectory "$ArconteTxNew\links"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; Everything that must exist, complete and checked, before the previous
  ; version is touched: the agent, the list of its files with their hashes,
  ; and copies of its registration and of its shortcuts.
  Function ArconteTxSnapshotPrevious
    Push $0
    Push $1
    !insertmacro ArconteReadBarOwnership $ArconteTxPrevious
    ${If} $ArconteTxError == ""
      DeleteRegKey HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}\old-files"
      ${If} $ArconteTxPrevious != ""
        ; What the previous installer recorded, where it did.
        StrCpy $ArconteTxIndex 0
        ${Do}
          ClearErrors
          EnumRegValue $0 HKCU "${INSTALL_REGISTRY_KEY}\Files" $ArconteTxIndex
          ${If} ${Errors}
            ${ExitDo}
          ${EndIf}
          Push $ArconteTxIndex
          Push $0
          Call ArconteTxSnapshotRecordedFile
          Pop $ArconteTxIndex
          IntOp $ArconteTxIndex $ArconteTxIndex + 1
        ${Loop}
        ; And what this version installs, which earlier versions installed too.
        !insertmacro ArcontePackagedFiles ArconteTxSnapshotFile
        !insertmacro ArcontePreviousOnlyFiles ArconteTxSnapshotFile
        Push "${UNINSTALL_FILENAME}"
        Call ArconteTxSnapshotFile
      ${EndIf}
    ${EndIf}
    Push "${INSTALL_REGISTRY_KEY}"
    Push "install"
    Call ArconteTxSnapshotRegistry
    Push "${UNINSTALL_REGISTRY_KEY}"
    Push "uninstall"
    Call ArconteTxSnapshotRegistry
    Push "desktop"
    Push "$newDesktopLink"
    Push "$oldDesktopLink"
    Call ArconteTxSnapshotShortcut
    Push "start-menu"
    Push "$newStartMenuLink"
    Push "$oldStartMenuLink"
    Call ArconteTxSnapshotShortcut
    !insertmacro ArconteFaultPoint "snapshot"
    Push "prepared"
    Call ArconteTxSetPhase
    Pop $1
    Pop $0
  FunctionEnd

  Function ArconteTxRemoveBarDirectory
    Exch $0
    Push $1
    StrCpy $1 "$0\" 22
    ${If} $1 == "resources\arconte-bar\"
      RMDir "$ArconteTxPrevious\$0"
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; Reconcile only a pre-existing, exact Run command belonging to the previous
  ; installation. Also runs if the recovery agent finishes a committed update.
  Function ArconteTxFinishBar
    Push $0
    Push $1
    ReadRegStr $0 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}\old-files" "${ARCONTE_BAR_EXE}"
    ${If} $0 == ""
      ReadRegDWORD $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}\registry\install" "BarInstalled"
      ${If} $1 == 1
        StrCpy $0 "1"
      ${EndIf}
    ${EndIf}
    ${If} $ArconteTxPrevious != ""
    ${AndIf} $0 != ""
      ClearErrors
      ReadRegDWORD $1 HKCU "${INSTALL_REGISTRY_KEY}" "BarInstalled"
      ${IfNot} ${Errors}
        ReadRegStr $0 HKCU "${ARCONTE_BAR_RUN_KEY}" "ArconteBar"
        ${If} $0 == '"$ArconteTxPrevious\${ARCONTE_BAR_EXE}"'
          ${If} $1 == 0
            DeleteRegValue HKCU "${ARCONTE_BAR_RUN_KEY}" "ArconteBar"
            ReadRegStr $0 HKCU "${ARCONTE_BAR_RUN_KEY}" "ArconteBar"
            ${If} $0 == '"$ArconteTxPrevious\${ARCONTE_BAR_EXE}"'
              StrCpy $ArconteTxPending 1
            ${EndIf}
          ${ElseIf} $1 == 1
          ${AndIf} $ArconteTxPrevious != $ArconteTxTarget
          ${AndIf} ${FileExists} "$ArconteTxTarget\${ARCONTE_BAR_EXE}"
            WriteRegStr HKCU "${ARCONTE_BAR_RUN_KEY}" "ArconteBar" '"$ArconteTxTarget\${ARCONTE_BAR_EXE}"'
            ReadRegStr $0 HKCU "${ARCONTE_BAR_RUN_KEY}" "ArconteBar"
            ${If} $0 != '"$ArconteTxTarget\${ARCONTE_BAR_EXE}"'
              StrCpy $ArconteTxPending 1
            ${EndIf}
          ${EndIf}
        ${EndIf}
        ${If} $1 == 0
        ${AndIf} $ArconteTxPrevious == $ArconteTxTarget
          !insertmacro ArcontePackagedDirectoriesBottomUp ArconteTxRemoveBarDirectory
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ClearErrors
    Pop $1
    Pop $0
  FunctionEnd

  ; Removes only what the transaction created for itself.
  Function ArconteTxDiscard
    Push $0
    Push $1
    Push $2
    ; Without an identifier there are no transaction directories to speak of.
    StrCmp $ArconteTxId "" arconte_discard_done
    StrCpy $ArconteTxPending 0
    ${If} $ArconteTxPhase == "committed"
      ClearErrors
      Call ArconteTxFinishBar
    ${EndIf}
    ; The template leaves this process working in the destination. Windows
    ; does not remove a directory some process is working in, so step out of
    ; every directory that may have to go.
    StrCpy $2 $OUTDIR
    SetOutPath "$TEMP"
    !insertmacro ArconteFaultPoint "discard"
    GetFunctionAddress $ArconteTxCallback ArconteTxDiscardNewFile
    Call ArconteTxForEachNewFile
    !insertmacro ArconteFaultPoint "discard-new-done"
    Push "$ArconteTxNew\new"
    Call ArconteTxPruneDirectories
    Push "desktop"
    Call ArconteTxDiscardShortcutCopy
    Push "start-menu"
    Call ArconteTxDiscardShortcutCopy
    RMDir "$ArconteTxNew\links"
    ${If} $ArconteTxPhase == "committed"
      GetFunctionAddress $ArconteTxCallback ArconteTxDiscardOldFile
      Call ArconteTxForEachOldFile
    ${EndIf}
    Push "$ArconteTxOld\old"
    Call ArconteTxPruneDirectories
    RMDir "$ArconteTxOld"
    RMDir "$ArconteTxNew"
    ; What is left in them is of nobody we can name. It is kept, outside the
    ; installation. Not while something is still pending: that comes first.
    ${If} $ArconteTxPending != 1
      Push "$ArconteTxNew"
      Push "new"
      Call ArconteTxConserve
      ${If} $ArconteTxOld != $ArconteTxNew
        Push "$ArconteTxOld"
        Push "old"
        Call ArconteTxConserve
      ${EndIf}
    ${EndIf}
    ${If} $ArconteTxPhase == "committed"
    ${AndIf} $ArconteTxPrevious != ""
    ${AndIf} $ArconteTxPrevious != $ArconteTxTarget
      ; The previous directory is no longer the installation.
      Push "$ArconteTxPrevious"
      Call ArconteTxPruneDirectories
    ${EndIf}
    ${If} $ArconteTxPhase != "committed"
    ${AndIf} $ArconteTxCreated == 1
      Push "$ArconteTxTarget"
      Call ArconteTxPruneDirectories
    ${EndIf}
    ${If} $ArconteTxPending == 1
      ; Something that is still ours could not be removed, typically a file in
      ; use. The journal, the agent and RunOnce stay, so that a later run
      ; tries again; the phase already says that only tidying up is left, and
      ; no other transaction starts until this one is finished.
      StrCpy $ArconteTxUndoError "$(ArconteUpdateSomeBusy)"
      StrCpy $ArconteTxResult leftover
    ${Else}
      ; Whatever is still in the transaction's directories is not ours any
      ; more, and stays there.
      DeleteRegValue HKCU "${ARCONTE_RUNONCE_KEY}" "${ARCONTE_RUNONCE_VALUE}"
      ; The agent is removed now when another program is running, or later.
      ReadRegStr $0 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "AgentPath"
      ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "AgentSha256"
      ${If} $0 != ""
        WriteRegStr HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-agents" "$0" "$1"
      ${EndIf}
      ; Without its identifier the journal is no longer a transaction, even if
      ; some part of the key cannot be deleted.
      DeleteRegValue HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Id"
      DeleteRegValue HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "AgentPath"
      DeleteRegKey HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}"
      Call ArconteTxRemoveSpentAgents
      StrCpy $ArconteTxResult done
    ${EndIf}
    ; After a commit the installer goes on, where it was.
    ${If} $ArconteTxPhase == "committed"
    ${AndIf} $2 != ""
    ${AndIf} ${FileExists} "$2\*.*"
      SetOutPath "$2"
    ${EndIf}
    StrCpy $ArconteTxId ""
    arconte_discard_done:
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Returns the machine to the previous version. Works from the journal and the
  ; recorded hashes alone, so it gives the same result when run again after
  ; being interrupted. Leaves the reason in $ArconteTxUndoError if it cannot
  ; finish; the transaction then stays open for another attempt.
  Function ArconteTxRollback
    StrCpy $ArconteTxUndoError ""
    ${If} $ArconteTxId == ""
      Return
    ${EndIf}
    ; Once the previous version is back, only tidying up is left, and it must
    ; never be mistaken for an unfinished reversal: a restored file can have
    ; the same content as its replacement.
    ; Out of the destination, which may have to be removed (see ArconteTxDiscard).
    SetOutPath "$TEMP"
    StrCmp $ArconteTxPhase "rolled-back" arconte_rollback_discard
    ${If} $ArconteTxPhase == "withdrawing"
    ${OrIf} $ArconteTxPhase == "placing"
    ${OrIf} $ArconteTxPhase == "registering"
      GetFunctionAddress $ArconteTxCallback ArconteTxUnplaceFile
      Call ArconteTxForEachNewFile
      !insertmacro ArconteFaultPoint "rollback-unplaced"
      ${If} $ArconteTxUndoError == ""
      ${AndIf} $ArconteTxPrevious != ""
        GetFunctionAddress $ArconteTxCallback ArconteTxRestoreFile
        Call ArconteTxForEachOldFile
      ${EndIf}
      !insertmacro ArconteFaultPoint "rollback-restored"
      ${If} $ArconteTxUndoError == ""
        Push "${INSTALL_REGISTRY_KEY}"
        Push "install"
        Call ArconteTxRestoreRegistry
        Push "${UNINSTALL_REGISTRY_KEY}"
        Push "uninstall"
        Call ArconteTxRestoreRegistry
        Push "desktop"
        Call ArconteTxRestoreShortcut
        Push "start-menu"
        Call ArconteTxRestoreShortcut
      ${EndIf}
    ${EndIf}
    ${If} $ArconteTxUndoError == ""
      Push $ArconteTxError
      StrCpy $ArconteTxError ""
      Push "rolled-back"
      Call ArconteTxSetPhase
      ${If} $ArconteTxError != ""
        StrCpy $ArconteTxUndoError "$(ArconteUpdateRollback)"
      ${EndIf}
      Pop $ArconteTxError
    ${EndIf}
    arconte_rollback_discard:
    ${If} $ArconteTxUndoError == ""
      Call ArconteTxDiscard
    ${EndIf}
  FunctionEnd

  ; Undoes the update in progress, tells the user and ends the installer.
  Function ArconteTxAbort
    Call ArconteTxRollback
    !ifmacrodef ArconteVisualOperationStopped
      !insertmacro ArconteVisualOperationStopped
    !endif
    ${If} $ArconteTxUndoError == ""
      ${If} $ArconteTxPrevious == ""
        !ifmacrodef ArconteVisualTerminalHeader
          !insertmacro ArconteVisualTerminalHeader "$(ArconteUpdateNotInstalled)" "$(ArconteUpdateClean)"
        !endif
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteUpdateFailed)" /SD IDOK
      ${Else}
        !ifmacrodef ArconteVisualTerminalHeader
          !insertmacro ArconteVisualTerminalHeader "$(ArconteUpdateNotUpdated)" "$(ArconteUpdatePrevious)"
        !endif
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteUpdateRolledBack)" /SD IDOK
      ${EndIf}
    ${Else}
      !ifmacrodef ArconteVisualTerminalHeader
        !insertmacro ArconteVisualTerminalHeader "$(ArconteUpdatePending)" "$(ArconteUpdateRetry)"
      !endif
      MessageBox MB_OK|MB_ICONSTOP "$(ArconteUpdateUnresolved)" /SD IDOK
    ${EndIf}
    SetErrorLevel 2
    Quit
  FunctionEnd

  ; Loads the open transaction from the journal. $ArconteTxResult: 1 loaded,
  ; 0 there is none, error when what the journal says cannot be trusted.
  Function ArconteTxLoad
    Push $0
    StrCpy $ArconteTxResult 0
    ReadRegStr $ArconteTxId HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Id"
    ${If} $ArconteTxId != ""
      ReadRegStr $ArconteTxPhase HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Phase"
      ReadRegStr $ArconteTxTarget HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Target"
      ReadRegStr $ArconteTxPrevious HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Previous"
      ReadRegStr $ArconteTxNew HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "NewDirectory"
      ReadRegStr $ArconteTxOld HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "OldDirectory"
      ReadRegStr $ArconteTxCreated HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "CreatedTarget"
      StrCpy $0 1
      Push $ArconteTxId
      Call ArconteTxIsGuid
      ${If} $ArconteTxResult != 1
        StrCpy $0 0
      ${EndIf}
      ; The directories must be written exactly as this installer writes them.
      Push "$ArconteTxTarget"
      Call ArconteNormalizePath
      Pop $ArconteTxResult
      ${If} $ArconteTxResult != $ArconteTxTarget
      ${OrIf} $ArconteTxTarget == ""
        StrCpy $0 0
      ${EndIf}
      ${If} $ArconteTxPrevious != ""
        Push "$ArconteTxPrevious"
        Call ArconteNormalizePath
        Pop $ArconteTxResult
        ${If} $ArconteTxResult != $ArconteTxPrevious
          StrCpy $0 0
        ${EndIf}
      ${EndIf}
      Push "$ArconteTxTarget"
      Push "$ArconteTxNew"
      Call ArconteTxOwnsDirectory
      ${If} $ArconteTxResult != 1
        StrCpy $0 0
      ${EndIf}
      ${If} $ArconteTxOld != $ArconteTxNew
        Push "$ArconteTxPrevious"
        Push "$ArconteTxOld"
        Call ArconteTxOwnsDirectory
        ${If} $ArconteTxResult != 1
          StrCpy $0 0
        ${EndIf}
      ${EndIf}
      StrCpy $ArconteTxResult error
      ${If} $0 = 1
        ${If} $ArconteTxPhase == "extracting"
        ${OrIf} $ArconteTxPhase == "staged"
        ${OrIf} $ArconteTxPhase == "prepared"
        ${OrIf} $ArconteTxPhase == "withdrawing"
        ${OrIf} $ArconteTxPhase == "placing"
        ${OrIf} $ArconteTxPhase == "registering"
        ${OrIf} $ArconteTxPhase == "committed"
        ${OrIf} $ArconteTxPhase == "rolled-back"
          StrCpy $ArconteTxResult 1
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $0
  FunctionEnd

  ; Run by the agent: settles the open transaction. Before the commit the
  ; previous version is put back; after it, only the cleaning up is finished.
  ; $ArconteTxResult: 0 done, 2 still open (see $ArconteTxUndoError).
  Function ArconteTxRecover
    Call ArconteTxLoad
    ${If} $ArconteTxResult == 1
      ; Before acting on the phase that is read, make sure it is the durable
      ; one: the process that wrote it may have died before it reached the
      ; disk. If it cannot be established, nothing is touched.
      StrCpy $ArconteTxError ""
      StrCpy $ArconteTxUndoError ""
      Push $ArconteTxPhase
      Call ArconteTxSetPhase
      ${If} $ArconteTxError != ""
        StrCpy $ArconteTxUndoError "$(ArconteUpdateNotSaved)"
      ${ElseIf} $ArconteTxPhase == "committed"
        Call ArconteTxDiscard
      ${Else}
        ; Covers "rolled-back" too: there it only finishes tidying up.
        Call ArconteTxRollback
      ${EndIf}
      ${If} $ArconteTxUndoError == ""
        StrCpy $ArconteTxResult 0
      ${Else}
        StrCpy $ArconteTxResult 2
      ${EndIf}
    ${ElseIf} $ArconteTxResult == 0
      StrCpy $ArconteTxResult 0
    ${Else}
      StrCpy $ArconteTxUndoError "$(ArconteUpdateWrongPaths)"
      StrCpy $ArconteTxResult 2
    ${EndIf}
  FunctionEnd

  ; Run at the start of every installer. If an update was left unfinished, its
  ; own agent settles it; this program never does it on the agent's behalf,
  ; because only the agent has the file list of that update.
  Function ArconteTxSettlePending
    Push $0
    Push $1
    StrCpy $ArconteTxError ""
    StrCpy $ArconteTxSettled 0
    ReadRegStr $ArconteTxId HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Id"
    ${If} $ArconteTxId != ""
      Call ArconteTxAgentIsValid
      ${If} $ArconteTxResult == 1
        ExecWait '"$ArconteTxAgent" --arconte-recover=$ArconteTxId' $0
      ${EndIf}
      StrCpy $ArconteTxSettled 1
      ReadRegStr $1 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Id"
      ReadRegStr $0 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Phase"
      ; If the agent is gone before the previous version was touched, keep
      ; every extracted file together. No file list from this installer can
      ; establish ownership of another version's extraction.
      ${If} $1 != ""
      ${AndIf} $ArconteTxResult != 1
        ${If} $0 == "extracting"
        ${OrIf} $0 == "staged"
        ${OrIf} $0 == "prepared"
          ; Without the agent's list nothing in the transaction folders can
          ; be recognised. They are kept, whole, outside the installation;
          ; if they cannot be, or the journal cannot be trusted, the
          ; transaction stays open.
          Call ArconteTxLoad
          ${If} $ArconteTxResult == 1
            StrCpy $ArconteTxPending 0
            Push "$ArconteTxNew"
            Call ArconteTxPruneDirectories
            Push "$ArconteTxNew"
            Push "new"
            Call ArconteTxConserve
            ${If} $ArconteTxOld != $ArconteTxNew
              Push "$ArconteTxOld"
              Call ArconteTxPruneDirectories
              Push "$ArconteTxOld"
              Push "old"
              Call ArconteTxConserve
            ${EndIf}
            ${If} $ArconteTxPending != 1
              ${If} $ArconteTxCreated == 1
                ; Only if empty: the folder this installer had created.
                RMDir "$ArconteTxTarget"
              ${EndIf}
              DeleteRegValue HKCU "${ARCONTE_RUNONCE_KEY}" "${ARCONTE_RUNONCE_VALUE}"
              DeleteRegValue HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Id"
              DeleteRegKey HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}"
              StrCpy $1 ""
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ${If} $1 != ""
        ; Another transaction would replace this journal, and with it the only
        ; record of what is still to be done.
        ${If} $0 == "committed"
        ${OrIf} $0 == "rolled-back"
          StrCpy $ArconteTxError "$(ArconteUpdateCleanup)"
        ${Else}
          StrCpy $ArconteTxError "$(ArconteUpdateIncomplete)"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    StrCpy $ArconteTxId ""
    Call ArconteTxRemoveSpentAgents
    Pop $1
    Pop $0
  FunctionEnd
!macroend

; In .onInit. A program started as a recovery agent only ever recovers: it
; checks that it is the agent the journal names, for the transaction it was
; asked about, and otherwise ends without doing anything.
;
; This is the template's preInit hook, which runs before its single-instance
; check: an installer waiting for the agent holds that lock.
!macro ArconteUpdateAgentMode
  ${StdUtils.GetParameter} $R8 "arconte-recover" "?"
  ${If} $R8 != "?"
    SetSilent silent
    StrCpy $R9 3
    ReadRegStr $ArconteTxId HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}" "Id"
    ${If} $R8 != ""
    ${AndIf} $R8 == $ArconteTxId
      Call ArconteTxAgentIsValid
      ${If} $ArconteTxResult == 1
      ${AndIf} $ArconteTxAgent == $EXEPATH
        Call ArconteTxRecover
        StrCpy $R9 $ArconteTxResult
      ${EndIf}
    ${EndIf}
    SetErrorLevel $R9
    Quit
  ${EndIf}
!macroend

; In customInit: an update left unfinished is settled before anything else.
!macro ArconteUpdateSettlePending
  Call ArconteTxSettlePending
  ${If} $ArconteTxError != ""
    MessageBox MB_OK|MB_ICONEXCLAMATION "$ArconteTxError" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ; The template chose the installation directory before the unfinished update
  ; was settled, when the registration it reads may have been missing. Choose
  ; again with its own macro, which still lets an explicit /D= decide.
  !ifmacrodef setInstallModePerUser
    ${If} $ArconteTxSettled == 1
      !insertmacro setInstallModePerUser
    ${EndIf}
  !endif
  ; Show every pending path in bounded pages. Do not require registry knowledge
  ; and do not discard notices until the user has seen all the pages.
  ${IfNot} ${Silent}
    StrCpy $0 0
    StrCpy $1 ""
    ${Do}
      ClearErrors
      EnumRegValue $2 HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-recovered\notice" $0
      ${If} ${Errors}
        ${ExitDo}
      ${EndIf}
      IntOp $0 $0 + 1
      StrLen $3 "$1$2"
      ${If} $3 > 600
      ${AndIf} $1 != ""
        MessageBox MB_OK|MB_ICONINFORMATION "$(ArconteUpdateUnknownMore)"
        StrCpy $1 ""
      ${EndIf}
      StrCpy $1 "$1$\r$\n$2"
    ${Loop}
    ClearErrors
    ${If} $0 > 0
      MessageBox MB_OK|MB_ICONINFORMATION "$(ArconteUpdateUnknown)"
      DeleteRegKey HKCU "${ARCONTE_UPDATE_REGISTRY_KEY}-recovered\notice"
    ${EndIf}
  ${EndIf}
!macroend

; In the install section, before the template would have run the previous
; uninstaller: extract and check the new version, snapshot the previous one,
; and only then move it aside.
!macro ArconteUpdatePrepare
  Call ArconteTxBegin
  !insertmacro ArconteFaultPoint "begin"
  ${If} $ArconteTxError == ""
    SetOutPath "$ArconteTxNew\new"
    !insertmacro installApplicationFiles
    SetOutPath "$TEMP"
    !insertmacro ArconteFaultPoint "extract"
    GetFunctionAddress $ArconteTxCallback ArconteTxVerifyNewFile
    Call ArconteTxForEachNewFile
    Push "staged"
    Call ArconteTxSetPhase
    Call ArconteTxSnapshotPrevious
  ${EndIf}
  ${If} $ArconteTxError == ""
    ; From here on the previous version is being taken apart.
    Push "withdrawing"
    Call ArconteTxSetPhase
  ${EndIf}
  ${If} $ArconteTxError == ""
    !insertmacro ArconteFaultPoint "withdrawing"
    ${If} $ArconteTxPrevious != ""
      GetFunctionAddress $ArconteTxCallback ArconteTxWithdrawFile
      Call ArconteTxForEachOldFile
    ${EndIf}
  ${EndIf}
  ${If} $ArconteTxError == ""
    !insertmacro ArconteFaultPoint "withdrawn"
    ; With its registration gone, the template finds no previous uninstaller
    ; to run. The registration is in the journal.
    DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
    DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
    ; The template runs whatever uninstaller is still registered. Prove that
    ; none is before letting it continue.
    ClearErrors
    ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
    ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ReadRegStr $2 HKCU "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
      StrCpy $0 "$0$2"
    !endif
    !insertmacro ArconteFaultPoint "registration-removed"
    ${If} "$0$1" != ""
    ${AndIf} $ArconteTxError == ""
      StrCpy $ArconteTxError "$(ArconteUpdateUnregister)"
    ${EndIf}
    Push "placing"
    Call ArconteTxSetPhase
  ${EndIf}
  ${If} $ArconteTxError != ""
    Call ArconteTxAbort
  ${EndIf}
!macroend

; In the install section, where the template extracted the files.
!macro ArconteUpdatePlace
  GetFunctionAddress $ArconteTxCallback ArconteTxPlaceFile
  Call ArconteTxForEachNewFile
  !insertmacro ArconteFaultPoint "placed"
  Push "registering"
  Call ArconteTxSetPhase
  ${If} $ArconteTxError != ""
    Call ArconteTxAbort
  ${EndIf}
!macroend

; At the end of customInstall: check what the template registered, then
; publish the commit. Only after it is the previous version discarded, and a
; failure of that tidying up no longer undoes the update.
!macro ArconteUpdateCommit
  ${If} $ArconteTxId != ""
    !insertmacro ArconteFaultPoint "registry"
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $1 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
    ReadRegStr $2 HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
    ${If} $ArconteTxError == ""
      ${If} $0 != $INSTDIR
      ${OrIf} $1 == ""
      ${OrIf} $2 != "${VERSION}"
        StrCpy $ArconteTxError "$(ArconteUpdateRegisterNew)"
      ${EndIf}
    ${EndIf}
    !insertmacro ArconteFaultPoint "shortcuts"
    ${If} $ArconteTxError == ""
    ${AndIf} $keepShortcuts == "false"
      ${If} $ArconteDesktopState == ${BST_CHECKED}
      ${AndIfNot} ${isNoDesktopShortcut}
        Push "$appExe"
        Push "$newDesktopLink"
        Call ArconteShortcutPointsTo
        Pop $0
        ${If} $0 != 1
          StrCpy $ArconteTxError "$(ArconteUpdateDesktop)"
        ${EndIf}
      ${EndIf}
      ${If} $ArconteMenuState == ${BST_CHECKED}
        Push "$appExe"
        Push "$newStartMenuLink"
        Call ArconteShortcutPointsTo
        Pop $0
        ${If} $0 != 1
          StrCpy $ArconteTxError "$(ArconteUpdateMenu)"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ${If} $ArconteTxError == ""
      DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}\Files"
      GetFunctionAddress $ArconteTxCallback ArconteTxRecordInstalledFile
      Call ArconteTxForEachNewFile
      ClearErrors
      WriteRegDWORD HKCU "${INSTALL_REGISTRY_KEY}" "BarInstalled" $ArconteBarState
      ReadRegDWORD $0 HKCU "${INSTALL_REGISTRY_KEY}" "BarInstalled"
      ${If} ${Errors}
      ${OrIf} $0 != $ArconteBarState
        StrCpy $ArconteTxError "$(ArconteUpdateBar)"
      ${EndIf}
      !insertmacro ArconteFaultPoint "before-commit"
    ${EndIf}
    ${If} $ArconteTxError != ""
      Call ArconteTxAbort
    ${EndIf}
    Push "committed"
    Call ArconteTxSetPhase
    ${If} $ArconteTxError != ""
      ${If} $ArconteTxPhase == "committed"
        ; The commit is visible but could not be made durable. Going back
        ; could contradict what is on disk, and so could discarding the
        ; previous version. Both stay, with the journal; the agent decides
        ; once it can establish the durable phase.
        !ifmacrodef ArconteVisualOperationStopped
          !insertmacro ArconteVisualOperationStopped
        !endif
        !ifmacrodef ArconteVisualTerminalHeader
          !insertmacro ArconteVisualTerminalHeader "$(ArconteUpdateConfirm)" "$(ArconteUpdateChecking)"
        !endif
        MessageBox MB_OK|MB_ICONSTOP "$(ArconteUpdateUnconfirmed)" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
      Call ArconteTxAbort
    ${EndIf}
    !insertmacro ArconteFaultPoint "committed"
    Call ArconteTxDiscard
    ; The template measured the directory while the previous version was still
    ; set aside inside it.
    ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
    IntFmt $0 "0x%08X" $0
    WriteRegDWORD HKCU "${UNINSTALL_REGISTRY_KEY}" "EstimatedSize" "$0"
  ${EndIf}
!macroend
