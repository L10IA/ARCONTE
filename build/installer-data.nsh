; ARCONTE: express removal of the user's tasks and history when uninstalling.
; Included by installer.nsh in the uninstaller build only.
;
; The uninstaller keeps everything unless it is asked, and then removes one
; thing: the task database, when it can show that it is ARCONTE's.
;
; What it tells the user it removes is that and no more: the local database
; ARCONTE uses on this computer. It does not look for copies of it (the
; temporary one the application makes to check a database before opening it,
; if another program kept that from being deleted; backups; anything the user
; copied), and it does not say that what it deleted cannot be recovered.
;
;   where   %LOCALAPPDATA%\ARCONTE\state of the current user, and only there.
;           It must be a real folder reached through no link, and carry the
;           marker the application puts in it. ARCONTE_DATA_DIR is not read.
;   what    arconte.sqlite, recognised by its content through the very handle
;           it is deleted with: a SQLite file whose header carries ARCONTE's
;           application_id. Its -wal, -shm and -journal go with it only if
;           each of them is what its name says; otherwise nothing is deleted.
;
; Everything else stays: the interface's profile (what Chromium keeps in that
; folder), any file the uninstaller does not recognise, every link, and
; whatever is in other folders. This is not a retention policy.
;
; Consent:
;   with a window   one box, unchecked, on a page of its own, and a
;                   confirmation that names what will be deleted;
;   silent          --arconte-delete-data=eliminar-mis-datos-de-arconte
;                   /S alone never deletes. Any other value, or
;                   electron-builder's own --delete-app-data, stops the
;                   uninstaller before it does anything.
;
; When: after the application's files are gone for good and before the
; uninstaller removes itself and its registration. If the database cannot be
; deleted then, the uninstaller says so, returns 2 and stays installed, so
; that it can be run again.
;
; The files are deleted together as far as a running system allows: all are
; opened and checked first, with nobody else allowed to have them open, and
; only then marked for deletion. It is not a transaction: a power cut between
; two of those marks can leave some of them behind.
;
; Exit codes this adds: 2 as above; 3 when the application was uninstalled
; but what was asked for was not recognised and therefore kept.

; ArconteDataBeforePurge is a seam for the test harness (see ArconteDataPurgeNow).
; An installer of ARCONTE, ordinary or QA fixture, never has it: a program that
; defines it without declaring itself the harness does not compile, and
; build/after-pack.cjs refuses to build while anything under build/ defines
; either name.
!ifmacrodef ArconteDataBeforePurge
  !ifndef ARCONTE_TEST_HARNESS
    !error "ArconteDataBeforePurge is a seam of the test harness: an installer of ARCONTE must not define it."
  !endif
!endif

!define /ifndef ARCONTE_DATA_DIRECTORY "ARCONTE\state"
!define ARCONTE_DATA_MARKER ".arconte-data-root"
!define ARCONTE_DATA_MARKER_TEXT "ARCONTE data root 1$\r$\n"
!define ARCONTE_DATA_MARKER_LENGTH 21
!define ARCONTE_DATA_DATABASE "arconte.sqlite"
!define ARCONTE_DATA_PHRASE "eliminar-mis-datos-de-arconte"

Var ArconteDataRoot      ; the recognised data folder, or empty
Var ArconteDataWanted    ; 1: the user asked for the data to be deleted
Var ArconteDataResult    ; of the database: removed, absent, unknown or busy
Var ArconteDataCheck
Var ArconteDataRead     ; set by un.ArconteDataReadStart
Var ArconteDataFirst
Var ArconteDataSecond

; Pieces of un.ArconteDataRemoveDatabase. $0 is the database's path; the handles
; are in $1 (database), $2 (-wal), $3 (-shm) and $4 (-journal).
!macro ArconteDataOpenCompanion _SUFFIX _HANDLE _CHECK
  ${If} $ArconteDataResult == ready
  ${AndIf} ${FileExists} "$0${_SUFFIX}"
    Push "$0${_SUFFIX}"
    Push 0
    Call un.ArconteDataOpen
    Pop ${_HANDLE}
    ${If} ${_HANDLE} == ""
      ; In use, or not a plain file. Which of the two decides whether it is
      ; worth trying again.
      Push "$0${_SUFFIX}"
      Call un.ArconteDataIsPlainFile
      Pop $ArconteDataResult
      ${If} $ArconteDataResult == 1
        StrCpy $ArconteDataResult busy
      ${Else}
        StrCpy $ArconteDataResult unknown
      ${EndIf}
    ${Else}
      Push ${_HANDLE}
      Call ${_CHECK}
      Pop $ArconteDataResult
      ${If} $ArconteDataResult == 1
        StrCpy $ArconteDataResult ready
      ${Else}
        StrCpy $ArconteDataResult unknown
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro ArconteDataDispose _HANDLE
  ${If} ${_HANDLE} != ""
    System::Call 'kernel32::SetFileInformationByHandle(p ${_HANDLE}, i 4, *i 1, i 4) i.s'
    Exch $6
    ${If} $6 = 0
      StrCpy $ArconteDataResult busy
    ${EndIf}
    Pop $6
  ${EndIf}
!macroend

!macro ArconteDataKeep _HANDLE
  ${If} ${_HANDLE} != ""
    System::Call 'kernel32::SetFileInformationByHandle(p ${_HANDLE}, i 4, *i 0, i 4)'
  ${EndIf}
!macroend

!macro ArconteDataClose _HANDLE
  ${If} ${_HANDLE} != ""
    System::Call 'kernel32::CloseHandle(p ${_HANDLE})'
  ${EndIf}
!macroend

!macro ArconteDefineDataFunctions
  ; Opens the file on the stack without following a link. Above it: 0 to open
  ; it for deletion, sharing it with nobody; 1 to read it, sharing it.
  ; Leaves the handle, or nothing when it cannot be opened so, or is a
  ; directory or a reparse point of any kind.
  Function un.ArconteDataOpen
    Exch $1   ; 0 exclusive, 1 shared
    Exch
    Exch $0   ; path
    Push $2
    Push $3
    ${If} $1 == 0
      ; GENERIC_READ | DELETE, no sharing, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT
      System::Call 'kernel32::CreateFileW(w r0, i 0x80010000, i 0, p 0, i 3, i 0x00200000, p 0) p.r2'
    ${Else}
      System::Call 'kernel32::CreateFileW(w r0, i 0x80000000, i 7, p 0, i 3, i 0x00200000, p 0) p.r2'
    ${EndIf}
    StrCpy $0 ""
    ${If} $2 <> -1
      ; BY_HANDLE_FILE_INFORMATION; its first member is the attributes.
      System::Call '*(i, l, l, l, i, i, i, i, i, i) p.r3'
      System::Call 'kernel32::GetFileInformationByHandle(p r2, p r3) i.r1'
      ${If} $1 <> 0
        System::Call '*$3(i .r1)'
        IntOp $1 $1 & 0x410   ; reparse point or directory
        ${If} $1 = 0
          StrCpy $0 $2
        ${EndIf}
      ${EndIf}
      System::Free $3
      ${If} $0 == ""
        System::Call 'kernel32::CloseHandle(p r2)'
      ${EndIf}
    ${EndIf}
    Pop $3
    Pop $2
    ; After "Exch $1 / Exch / Exch $0" the old $0 is on top of the old $1.
    Exch
    Pop $1
    Exch $0
  FunctionEnd

  ; Replaces the path on the stack with 1 when it names a file that is neither
  ; a directory nor a reparse point of any kind.
  Function un.ArconteDataIsPlainFile
    Exch $0
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r0'
    ${If} $0 = -1
      StrCpy $0 0
    ${Else}
      IntOp $0 $0 & 0x410
      ${If} $0 = 0
        StrCpy $0 1
      ${Else}
        StrCpy $0 0
      ${EndIf}
    ${EndIf}
    Exch $0
  FunctionEnd

  ; Replaces the handle on the stack with 1 when the file it is open on is a
  ; SQLite database that carries ARCONTE's application_id ("ARCO", offset 68).
  Function un.ArconteDataIsDatabase
    Exch $0
    Push $1
    Push $2
    Push $3
    Push $4
    System::Alloc 100
    Pop $1
    System::Call 'kernel32::ReadFile(p r0, p r1, i 100, *i .r2, p 0) i.r3'
    StrCpy $0 0
    ${If} $3 <> 0
    ${AndIf} $2 = 100
      ; 16 bytes of magic, 52 bytes, 4 bytes of application_id.
      System::Call '*$1(&m16 .r3, i, i, i, i, i, i, i, i, i, i, i, i, i, &m4 .r4)'
      ${If} $3 S== "SQLite format 3"
      ${AndIf} $4 S== "ARCO"
        StrCpy $0 1
      ${EndIf}
    ${EndIf}
    System::Free $1
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Exch $0
  FunctionEnd

  ; Reads the first eight bytes of the file the handle on the stack is open on.
  ; $ArconteDataRead: how many were read, 0 to 8, or -1 when reading failed.
  ; $ArconteDataFirst, $ArconteDataSecond: the first four bytes and the next
  ; four, each as a little-endian number.
  Function un.ArconteDataReadStart
    Exch $0
    Push $1
    Push $2
    System::Alloc 8
    Pop $1
    System::Call 'kernel32::ReadFile(p r0, p r1, i 8, *i .r2, p 0) i.r0'
    ${If} $0 = 0
      StrCpy $ArconteDataRead -1
    ${Else}
      StrCpy $ArconteDataRead $2
    ${EndIf}
    System::Call '*$1(i .r0, i .r2)'
    StrCpy $ArconteDataFirst $0
    StrCpy $ArconteDataSecond $2
    System::Free $1
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; The three that follow replace the handle on the stack with 1 when the file
  ; it is open on is what its name says, and with 0 when it is anything else.

  ; A write-ahead log: empty, or beginning with exactly 37 7F 06 82 or
  ; 37 7F 06 83 (0x377f0682, 0x377f0683).
  Function un.ArconteDataIsLog
    Call un.ArconteDataReadStart
    Push $0
    Push $1
    StrCpy $0 0
    ${If} $ArconteDataRead = 0
      StrCpy $0 1
    ${ElseIf} $ArconteDataRead >= 4
      IntOp $1 $ArconteDataFirst >> 24
      IntOp $1 $1 & 0xFF
      IntOp $ArconteDataFirst $ArconteDataFirst & 0x00FFFFFF
      ${If} $ArconteDataFirst = 0x067F37
        ${If} $1 = 0x82
        ${OrIf} $1 = 0x83
          StrCpy $0 1
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $1
    Exch $0
  FunctionEnd

  ; The shared-memory index of a write-ahead log: empty, or beginning with
  ; its format number, 3007000, in either byte order.
  Function un.ArconteDataIsIndex
    Call un.ArconteDataReadStart
    Push $0
    StrCpy $0 0
    ${If} $ArconteDataRead = 0
      StrCpy $0 1
    ${ElseIf} $ArconteDataRead >= 4
      ${If} $ArconteDataFirst = 3007000
      ${OrIf} $ArconteDataFirst = 0x18E22D00
        StrCpy $0 1
      ${EndIf}
    ${EndIf}
    Exch $0
  FunctionEnd

  ; A rollback journal: empty, or beginning with D9 D5 05 F9 20 A1 63 D7, or
  ; with the eight zero bytes SQLite leaves when it invalidates one.
  Function un.ArconteDataIsJournal
    Call un.ArconteDataReadStart
    Push $0
    Push $1
    Push $2
    StrCpy $0 0
    ${If} $ArconteDataRead = 0
      StrCpy $0 1
    ${ElseIf} $ArconteDataRead = 8
      ${If} $ArconteDataFirst = 0
      ${AndIf} $ArconteDataSecond = 0
        StrCpy $0 1
      ${Else}
        ; Compared sixteen bits at a time: F905 D5D9, then D763 A120.
        IntOp $1 $ArconteDataFirst & 0xFFFF
        IntOp $2 $ArconteDataFirst >> 16
        IntOp $2 $2 & 0xFFFF
        ${If} $1 = 0xD5D9
        ${AndIf} $2 = 0xF905
          IntOp $1 $ArconteDataSecond & 0xFFFF
          IntOp $2 $ArconteDataSecond >> 16
          IntOp $2 $2 & 0xFFFF
          ${If} $1 = 0xA120
          ${AndIf} $2 = 0xD763
            StrCpy $0 1
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $2
    Pop $1
    Exch $0
  FunctionEnd

  ; Replaces the expected length on the stack with 1 when the file below the
  ; expected text is a plain file, not a link, that holds exactly that text
  ; and nothing more. Stack: path, text, length.
  Function un.ArconteDataIsMarker
    Exch $2   ; length
    Exch
    Exch $1   ; text
    Exch 2
    Exch $0   ; path
    Push $3
    Push $4
    Push "$0"
    Push 1
    Call un.ArconteDataOpen
    Pop $3
    StrCpy $0 0
    ${If} $3 != ""
      ; One byte more than the marker is asked for: a longer file is not it.
      IntOp $4 $2 + 1
      System::Call 'kernel32::ReadFile(p r3, m .r0, i r4, *i .r4, p 0)'
      System::Call 'kernel32::CloseHandle(p r3)'
      ${If} $4 = $2
        StrCpy $0 $0 $2
        ${If} $0 S== $1
          StrCpy $0 1
        ${Else}
          StrCpy $0 0
        ${EndIf}
      ${Else}
        StrCpy $0 0
      ${EndIf}
    ${EndIf}
    Pop $4
    Pop $3
    ; After "Exch $2 / Exch / Exch $1 / Exch 2 / Exch $0" the stack holds, from
    ; the top: the old $0, the old $2, the old $1.
    Exch
    Pop $2
    Exch
    Pop $1
    Exch $0
  FunctionEnd

  ; Finds the data folder of the current user and checks that it is ARCONTE's
  ; default one. $ArconteDataRoot: its path, or empty.
  Function un.ArconteDataLocate
    Push $0
    Push $1
    Push $2
    StrCpy $ArconteDataRoot ""
    StrCpy $0 "$LOCALAPPDATA\${ARCONTE_DATA_DIRECTORY}"
    System::Call 'kernel32::GetFullPathNameW(w r0, i ${NSIS_MAX_STRLEN}, w .r1, p 0) i.r2'
    ${If} $2 <> 0
    ${AndIf} $1 == $0
    ${AndIf} ${FileExists} "$0\*.*"
      Push $0
      Call un.ArconteHasReparseAncestor
      Pop $2
      ${If} $2 != 1
        Push "$0\${ARCONTE_DATA_MARKER}"
        Push "${ARCONTE_DATA_MARKER_TEXT}"
        Push ${ARCONTE_DATA_MARKER_LENGTH}
        Call un.ArconteDataIsMarker
        Pop $1
        ${If} $1 == 1
          StrCpy $ArconteDataRoot $0
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Deletes the database and its companions, all of them or none. With 1 on
  ; the stack it only finds out whether that would be possible.
  ; $ArconteDataResult: removed (or removable), absent, unknown, busy.
  Function un.ArconteDataRemoveDatabase
    Exch $5   ; 1: only probe
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $6
    StrCpy $0 "$ArconteDataRoot\${ARCONTE_DATA_DATABASE}"
    StrCpy $ArconteDataResult absent
    ${If} ${FileExists} "$0"
      StrCpy $6 0
      ${Do}
        StrCpy $1 ""
        StrCpy $2 ""
        StrCpy $3 ""
        StrCpy $4 ""
        Push "$0"
        Push 0
        Call un.ArconteDataOpen
        Pop $1
        ${If} $1 == ""
          ; In use, unless it is a link or a folder of that name, which is
          ; not a database of ours.
          Push "$0"
          Call un.ArconteDataIsPlainFile
          Pop $ArconteDataResult
          ${If} $ArconteDataResult == 1
            StrCpy $ArconteDataResult busy
          ${Else}
            StrCpy $ArconteDataResult unknown
          ${EndIf}
        ${Else}
          Push $1
          Call un.ArconteDataIsDatabase
          Pop $ArconteDataResult
          ${If} $ArconteDataResult == 1
            StrCpy $ArconteDataResult ready
          ${Else}
            StrCpy $ArconteDataResult unknown
          ${EndIf}
          ; A companion that is not what its name says keeps everything.
          !insertmacro ArconteDataOpenCompanion "-wal" $2 un.ArconteDataIsLog
          !insertmacro ArconteDataOpenCompanion "-shm" $3 un.ArconteDataIsIndex
          !insertmacro ArconteDataOpenCompanion "-journal" $4 un.ArconteDataIsJournal
          ${If} $ArconteDataResult == ready
          ${AndIf} $5 != 1
            ; Marked through the handles they were recognised with; they go
            ; when the handles are closed.
            !insertmacro ArconteDataDispose $2
            !insertmacro ArconteDataDispose $3
            !insertmacro ArconteDataDispose $4
            !insertmacro ArconteDataDispose $1
            ${If} $ArconteDataResult != ready
              ; One could not be marked: take every mark back.
              !insertmacro ArconteDataKeep $1
              !insertmacro ArconteDataKeep $2
              !insertmacro ArconteDataKeep $3
              !insertmacro ArconteDataKeep $4
            ${EndIf}
          ${EndIf}
        ${EndIf}
        !insertmacro ArconteDataClose $2
        !insertmacro ArconteDataClose $3
        !insertmacro ArconteDataClose $4
        !insertmacro ArconteDataClose $1
        ${If} $ArconteDataResult == ready
          StrCpy $ArconteDataResult removed
          ${If} $5 != 1
            ${If} ${FileExists} "$0"
            ${OrIf} ${FileExists} "$0-wal"
            ${OrIf} ${FileExists} "$0-shm"
            ${OrIf} ${FileExists} "$0-journal"
              StrCpy $ArconteDataResult busy
            ${EndIf}
          ${EndIf}
        ${EndIf}
        ; Only a file in use is worth waiting for, and not for long.
        ${If} $ArconteDataResult != busy
          ${ExitDo}
        ${EndIf}
        IntOp $6 $6 + 1
        ${If} $6 >= 5
          ${ExitDo}
        ${EndIf}
        Sleep 400
      ${Loop}
    ${EndIf}
    Pop $6
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    Pop $5
  FunctionEnd

  ; Once the database is gone: if the data folder holds nothing but the
  ; marker, the marker has nothing left to mark. It goes, and the folders go
  ; if that leaves them empty. Anything else in the folder keeps all of it.
  Function un.ArconteDataTidy
    Push $0
    Push $1
    Push $2
    StrCpy $2 0   ; 1: there is something besides the marker, or it cannot be told
    ClearErrors
    FindFirst $0 $1 "$ArconteDataRoot\*"
    ${If} ${Errors}
      StrCpy $2 1
    ${Else}
      ${DoWhile} $1 != ""
        ${If} $1 != "."
        ${AndIf} $1 != ".."
        ${AndIf} $1 != "${ARCONTE_DATA_MARKER}"
          StrCpy $2 1
        ${EndIf}
        FindNext $0 $1
      ${Loop}
      FindClose $0
    ${EndIf}
    ClearErrors
    ${If} $2 == 0
      Push "$ArconteDataRoot\${ARCONTE_DATA_MARKER}"
      Push "${ARCONTE_DATA_MARKER_TEXT}"
      Push ${ARCONTE_DATA_MARKER_LENGTH}
      Call un.ArconteDataIsMarker
      Pop $1
      ${If} $1 == 1
        Delete "$ArconteDataRoot\${ARCONTE_DATA_MARKER}"
        RMDir "$ArconteDataRoot"
        ${GetParent} "$ArconteDataRoot" $0
        RMDir "$0"
      ${EndIf}
    ${EndIf}
    ClearErrors
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd
!macroend

; The page, for an uninstaller that has pages. Inserted where they are declared.
!macro ArconteDefineDataPage
  Function un.ArconteDataPage
    ${If} ${Silent}
      Abort
    ${EndIf}
    Call un.ArconteDataLocate
    ${If} $ArconteDataRoot == ""
      Abort
    ${EndIf}
    Push 1
    Call un.ArconteDataRemoveDatabase
    ${If} $ArconteDataResult != removed
    ${AndIf} $ArconteDataResult != busy
      ; Nothing here that this uninstaller could delete: nothing to ask.
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "$(ArconteDataTitle)" "$(ArconteDataSubtitle)"
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateLabel} 0 0 100% 48u "$(ArconteDataIntro)"
    Pop $0
    ${NSD_CreateCheckBox} 0 54u 100% 12u "$(ArconteDataDelete)"
    Pop $ArconteDataCheck
    ${If} $ArconteDataWanted == 1
      ${NSD_Check} $ArconteDataCheck
    ${EndIf}
    ${NSD_CreateLabel} 0 72u 100% 48u "$(ArconteDataRetain)"
    Pop $0
    !ifmacrodef ArconteDataPagePresentation
      !insertmacro ArconteDataPagePresentation
    !endif
    nsDialogs::Show
  FunctionEnd

  Function un.ArconteDataPageLeave
    ${NSD_GetState} $ArconteDataCheck $0
    StrCpy $ArconteDataWanted 0
    ${If} $0 == ${BST_CHECKED}
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$(ArconteDataConfirm)" IDYES arconte_data_confirmed
      ; Not confirmed: nothing is to be deleted, and the page says so.
      ${NSD_Uncheck} $ArconteDataCheck
      Abort
      arconte_data_confirmed:
      StrCpy $ArconteDataWanted 1
    ${EndIf}
  FunctionEnd
!macroend

; In un.onInit, before anything else of ARCONTE's: what the command line asks.
!macro ArconteDataReadConsent
  StrCpy $ArconteDataWanted 0
  ${StdUtils.GetParameter} $0 "arconte-delete-data" "?"
  ${StdUtils.TestParameter} $2 "delete-app-data"
  StrCpy $3 ""
  ${If} $0 S== "${ARCONTE_DATA_PHRASE}"
    StrCpy $ArconteDataWanted 1
  ${ElseIf} $0 != "?"
    StrCpy $3 "--arconte-delete-data"
  ${EndIf}
  ${If} $2 == "true"
    StrCpy $3 "--delete-app-data"
  ${EndIf}
  ${If} $3 != ""
    ; Something was asked for that this uninstaller does not take as consent.
    ; Going on and keeping the data would look like having obeyed.
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteDataInvalid)" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ; Replacing a version is not uninstalling it.
  ${If} ${isUpdated}
    StrCpy $ArconteDataWanted 0
  ${EndIf}
!macroend

; In customRemoveFiles, before anything is moved: data that is open somewhere
; is found out while nothing has been changed yet.
!macro ArconteDataPreflight
  ${If} $ArconteRemoveError == ""
  ${AndIf} $ArconteDataWanted == 1
    Call un.ArconteDataLocate
    ${If} $ArconteDataRoot != ""
      Push 1
      Call un.ArconteDataRemoveDatabase
      ${If} $ArconteDataResult == busy
        StrCpy $ArconteRemoveError "$(ArconteDataBusy)"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; In customRemoveFiles, once the application's files are gone for good and
; before the uninstaller removes itself and its registration.
!macro ArconteDataPurgeNow
  ; Asked for, and nothing less: a variable nobody set is not a request.
  ${If} $ArconteDataWanted == 1
    ; A seam for the test harness, which defines this macro to hold the
    ; uninstaller here. Nothing else defines it.
    !ifmacrodef ArconteDataBeforePurge
      !insertmacro ArconteDataBeforePurge
    !endif
    Call un.ArconteDataLocate
    StrCpy $ArconteDataResult unknown
    ${If} $ArconteDataRoot != ""
      Push 0
      Call un.ArconteDataRemoveDatabase
      ${If} $ArconteDataResult == removed
      ${OrIf} $ArconteDataResult == absent
        Call un.ArconteDataTidy
      ${EndIf}
    ${EndIf}
    ${If} $ArconteDataResult == busy
      !ifmacrodef ArconteVisualOperationStopped
        !insertmacro ArconteVisualOperationStopped
      !endif
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(ArconteDataRemains)" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    ${If} $ArconteDataResult == unknown
      !ifmacrodef ArconteVisualOperationStopped
        !insertmacro ArconteVisualOperationStopped
      !endif
      MessageBox MB_OK|MB_ICONINFORMATION "$(ArconteDataUnknown)" /SD IDOK
      SetErrorLevel 3
    ${EndIf}
  ${EndIf}
!macroend
