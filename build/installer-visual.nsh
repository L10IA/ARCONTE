; Presentation of the installer and of the uninstaller: a panel at the left of the
; window, the same on every page, that shows the mark, the picture of the step and
; the motto; and, on the page that installs or removes, the progress bar in the
; approved orange with the step in course above it. Nothing here decides anything
; about files, the registry, updates, recovery or the user's data: it only draws,
; and moves controls of the window.
;
; Everything is native. The buttons, the folder field, the check boxes, the
; progress bar and the keyboard are the ones NSIS and Windows provide; the pages
; are the same pages, in the same order, with the same texts. The progress bar is
; NSIS's own control, with its own range and position: only its colours, its
; height and the shape of its ends change. What is added are pictures and labels
; without a tab stop.
;
; If high contrast is active when the window opens, custom presentation is skipped.
; The progress helper also yields to Windows when contrast changes while open;
; dynamic contrast for the other custom surfaces still requires qualification.
; If the panel does not fit in the usable area of the screen, or cannot be made,
; the window keeps the place and the size it had and the wizard goes on without
; the panel. A picture that cannot be read leaves its place in the panel empty.
;
; Every function here returns the registers, the stack and the error flag as it
; found them: some are called from where a folder is being validated.
;
; The pictures are files of build/installer-visual, derived from the approved
; artwork by build/generate-installer-visual.ps1 (see manifest.json there), which
; also writes the colours and sizes of the approved complement v7.1 to metrics.nsh.

!include WinMessages.nsh
!include Sections.nsh
; Taken here, where this file is read: inside a macro ${__FILEDIR__} is the folder
; of whoever inserts the macro, which is the template's.
!define ARCONTE_VISUAL_DIRECTORY "${__FILEDIR__}\installer-visual"
!include "${ARCONTE_VISUAL_DIRECTORY}\metrics.nsh"
!include "${__FILEDIR__}\installer-languages.nsh"

; Reading this file changes nothing in the program that reads it: it only defines
; macros. A program with pages (Modern UI) inserts ArconteVisualDeclare where its
; first page is declared; a program without pages, such as the small ones of
; tests/installer/nsis, never does, and is compiled exactly as before.
!macro ArconteVisualDeclare
  !ifndef ARCONTE_VISUAL_DECLARED
    !define ARCONTE_VISUAL_DECLARED
    !insertmacro ArcontePanelStrings
    !ifndef BUILD_UNINSTALLER
      !insertmacro ArconteSummaryStrings
    !endif
    !ifdef ARCONTE_VISUAL_NATIVE_PROGRESS
      !addplugindir /x86-unicode "${ARCONTE_VISUAL_NATIVE_PROGRESS}\x86-unicode"
    !endif
    ; Without this Windows draws the window at 96 dpi and enlarges the result, blurred,
    ; on every screen set above 100 %. With it NSIS lays the dialogs out at the size
    ; of the screen, and the panel is composed at that size.
    !ifndef ARCONTE_VISUAL_DPI_UNAWARE
      ManifestDPIAware true
    !endif
    Var /GLOBAL ArconteVisualOn         ; 1 while this presentation is in use; "" in high contrast or without a window
    Var /GLOBAL ArconteVisualBase       ; pixels of this screen for 164 pixels at 100 %: the measure of everything drawn
    Var /GLOBAL ArconteVisualPanel      ; the picture control; "" while there is no panel
    Var /GLOBAL ArconteVisualBitmap     ; what it shows now
    Var /GLOBAL ArconteVisualWidth      ; of the panel, in pixels of this screen
    Var /GLOBAL ArconteVisualHeight
    Var /GLOBAL ArconteVisualScene      ; name of the picture shown
    Var /GLOBAL ArconteVisualPage       ; the dialog of the page being arranged, given by whoever calls
    Var /GLOBAL ArconteVisualStage      ; the line under the title of the page shown
    Var /GLOBAL ArconteVisualRow        ; the surface of the step in course, with its sign
    Var /GLOBAL ArconteVisualRowName    ; its label: the operation
    Var /GLOBAL ArconteVisualRowState   ; its label: the state
    Var /GLOBAL ArconteVisualRowBitmap
    Var /GLOBAL ArconteVisualRowWidth
    Var /GLOBAL ArconteVisualRowHeight
    Var /GLOBAL ArconteVisualRowGround
    Var /GLOBAL ArconteVisualOperation  ; the operation in course, named by whoever starts it
  !endif
!macroend

; Text of the panel, on its dark ground. COLORREF is 0x00BBGGRR.
!define ARCONTE_VISUAL_TEXT_COLORREF 0x00D4E6F1    ; F1E6D4
!define ARCONTE_VISUAL_ACCENT_COLORREF 0x0067B4EA  ; EAB467
!define ARCONTE_VISUAL_MUTED_COLORREF 0x00AFBCB9   ; B9BCAF
; Width in dialog units of the picture Modern UI gives its welcome page: 164
; pixels at 100 %. Every length here is drawn for that width and brought to the
; width it has on this screen.
!define ARCONTE_VISUAL_SCALE_UNITS 109
; Width of the panel, and the kind of control it is. Both can be given from
; outside; only a harness does, to see what happens when the panel does not fit
; or cannot be made.
!ifndef ARCONTE_VISUAL_PANEL_UNITS
  !define ARCONTE_VISUAL_PANEL_UNITS ${ARCONTE_VISUAL_SCALE_UNITS}
!endif
!ifndef ARCONTE_VISUAL_PANEL_CLASS
  !define ARCONTE_VISUAL_PANEL_CLASS "STATIC"
!endif
; installer.nsh enables the locally built ArconteProgress helper. It paints the
; same native control from its own range and position, rounding the moving fill
; as well as the track. A standalone harness may omit this definition to exercise
; the Windows fallback, whose partial fill has a square end.
; The step in course (installer-orange.css of the complement v7.1, at 100 %): a
; surface 50 high with 5 above and below, 12 at each side; a sign 19 wide, a ring
; 2 thick set 3 in with a point of 3 at its centre; a line of 2 under the title.
!define ARCONTE_VISUAL_ROW_STRIP 60
!define ARCONTE_VISUAL_STATE_WIDTH 96

!macro ArconteVisualSave
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  ; The error flag is the caller's too. (Reading it clears it.)
  Push $0
  StrCpy $0 0
  IfErrors 0 +2
  StrCpy $0 1
  Exch $0
!macroend
!macro ArconteVisualRestore
  Exch $0
  ClearErrors
  StrCmp $0 1 0 +2
  SetErrors
  Pop $0
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; A length drawn for a panel as wide as the pictures (twice the size at 100 %),
; brought to the size it has on this screen.
!macro ArconteVisualScale _OUT _LENGTH
  System::Call 'kernel32::MulDiv(i ${_LENGTH}, i $ArconteVisualBase, i ${ARCONTE_VISUAL_SCENE_WIDTH}) i.s'
  Pop ${_OUT}
!macroend
; The same for a length given in pixels of a screen at 100 %.
!macro ArconteVisualPx _OUT _LENGTH
  IntOp ${_OUT} ${_LENGTH} * 2
  System::Call 'kernel32::MulDiv(i ${_OUT}, i $ArconteVisualBase, i ${ARCONTE_VISUAL_SCENE_WIDTH}) i.s'
  Pop ${_OUT}
!macroend
; And for a picture drawn four times larger, to be made smaller by averaging:
; that is what gives a round shape a smooth edge.
!macro ArconteVisualBig _OUT _LENGTH
  !insertmacro ArconteVisualScale ${_OUT} ${_LENGTH}
  IntOp ${_OUT} ${_OUT} * 4
!macroend

!macro ArconteVisualText _DC _X _Y _TEXT
  StrLen $9 "${_TEXT}"
  System::Call 'gdi32::TextOutW(p ${_DC}, i ${_X}, i ${_Y}, w "${_TEXT}", i $9)'
!macroend

!macro ArconteVisualExtract _FILE
  File "/oname=$PLUGINSDIR\arconte-${_FILE}" "${ARCONTE_VISUAL_DIRECTORY}\${_FILE}"
!macroend

; A filled circle, without an outline. Uses $R5 $R6 $R8 $R9.
!macro ArconteVisualDisc _DC _CX _CY _R
  IntOp $R5 ${_CX} - ${_R}
  IntOp $R6 ${_CY} - ${_R}
  IntOp $R8 ${_CX} + ${_R}
  IntOp $R8 $R8 + 1
  IntOp $R9 ${_CY} + ${_R}
  IntOp $R9 $R9 + 1
  System::Call 'gdi32::Ellipse(p ${_DC}, i $R5, i $R6, i $R8, i $R9)'
!macroend

!macro ArconteVisualRowHide
  ${If} $ArconteVisualRow != ""
    ShowWindow $ArconteVisualRow ${SW_HIDE}
    ShowWindow $ArconteVisualRowName ${SW_HIDE}
    ShowWindow $ArconteVisualRowState ${SW_HIDE}
  ${EndIf}
!macroend

; No register, stack or error-flag changes. Safe for silent/non-MUI harnesses.
; Called before terminal error dialogs as well as when the progress page ends.
!macro ArconteVisualOperationStopped
  !ifdef MUI_INCLUDED
    !insertmacro ArconteVisualRowHide
    ${If} $ArconteVisualStage != ""
      ShowWindow $ArconteVisualStage ${SW_HIDE}
    ${EndIf}
  !endif
!macroend

; A terminal dialog must not leave "Installing" behind it. Call only after the
; operation has stopped, with a title and detail that match its actual outcome.
; The ordinary page-leave hook still uses OperationStopped without this header.
; MUI's native labels retain their theme, including high contrast. Small/silent
; harnesses without MUI compile this to a no-op, as they do the presentation.
!macro ArconteVisualTerminalHeader _TITLE _DETAIL
  !ifdef MUI_INCLUDED
    !insertmacro ArconteVisualSave
    !insertmacro MUI_HEADER_TEXT "${_TITLE}" "${_DETAIL}"
    !insertmacro ArconteVisualRestore
  !endif
!macroend

; _PREFIX is "" for the installer and "un." for the uninstaller.
!macro ArconteVisualDefineFunctions _PREFIX
  ; Shows the picture named on the stack in the panel, and keeps what goes with
  ; the page in step with it: the step in course belongs only to the page that
  ; installs or removes, and the line under the title only to a page with a title.
  Function ${_PREFIX}ArconteVisualScene
    Exch $R0
    !insertmacro ArconteVisualSave
    !ifdef ARCONTE_VISUAL_NATIVE_PROGRESS
      ; The user's colours in high contrast, also when the theme changes while a
      ; page is up: the window and the dialogs it has now. Every page comes
      ; through here on the window's thread; asking again is harmless. A partial
      ; result retains successfully attached dialogs; later pages are retried.
      ArconteProgress::AttachPalette $HWNDPARENT
      Pop $0
    !endif
    ${If} $ArconteVisualOn == 1
      ${If} $R0 != "instalando"
        !insertmacro ArconteVisualRowHide
      ${EndIf}
      ${If} $ArconteVisualPanel != ""
      ${AndIf} $ArconteVisualScene != $R0
        StrCpy $ArconteVisualScene $R0
        System::Call 'user32::GetDC(p 0) p.r0'
        System::Call 'gdi32::CreateCompatibleDC(p $0) p.r1'
        System::Call 'gdi32::CreateCompatibleBitmap(p $0, i $ArconteVisualWidth, i $ArconteVisualHeight) p.r2'
        ${If} $1 != 0
        ${AndIf} $2 != 0
          System::Call 'gdi32::SelectObject(p $1, p $2) p.r3'
          ; The ground.
          System::Call 'gdi32::CreateSolidBrush(i ${ARCONTE_VISUAL_PANEL_COLORREF}) p.r4'
          System::Call '*(i 0, i 0, i $ArconteVisualWidth, i $ArconteVisualHeight) p.r5'
          System::Call 'user32::FillRect(p $1, p $5, p $4)'
          System::Free $5
          System::Call 'gdi32::DeleteObject(p $4)'
          ; Pictures are made smaller by averaging, never by dropping rows.
          System::Call 'gdi32::SetStretchBltMode(p $1, i 4)'
          System::Call 'gdi32::SetBrushOrgEx(p $1, i 0, i 0, p 0)'
          System::Call 'gdi32::CreateCompatibleDC(p $0) p.r4'
          ; The mark with its name, at the top. Both sides by the same factor.
          !insertmacro ArconteVisualScale $R1 28
          !insertmacro ArconteVisualScale $R2 26
          !insertmacro ArconteVisualScale $R3 ${ARCONTE_VISUAL_LOCKUP_WIDTH}
          !insertmacro ArconteVisualScale $R4 ${ARCONTE_VISUAL_LOCKUP_HEIGHT}
          ; A picture that is not there, or cannot be read, leaves its place empty.
          System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\arconte-lockup.bmp", i 0, i 0, i 0, i 0x2010) p.r5'
          ${If} $5 != 0
            System::Call 'gdi32::SelectObject(p $4, p $5) p.r6'
            System::Call 'gdi32::StretchBlt(p $1, i $R1, i $R2, i $R3, i $R4, p $4, i 0, i 0, i ${ARCONTE_VISUAL_LOCKUP_WIDTH}, i ${ARCONTE_VISUAL_LOCKUP_HEIGHT}, i 0x00CC0020)'
            System::Call 'gdi32::SelectObject(p $4, p $6)'
            System::Call 'gdi32::DeleteObject(p $5)'
          ${EndIf}
          ; The picture of the step, as wide as the panel.
          !insertmacro ArconteVisualScale $R5 100
          !insertmacro ArconteVisualScale $R6 ${ARCONTE_VISUAL_SCENE_HEIGHT}
          System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\arconte-scene-$R0.bmp", i 0, i 0, i 0, i 0x2010) p.r5'
          ${If} $5 != 0
            System::Call 'gdi32::SelectObject(p $4, p $5) p.r6'
            System::Call 'gdi32::StretchBlt(p $1, i 0, i $R5, i $ArconteVisualWidth, i $R6, p $4, i 0, i 0, i ${ARCONTE_VISUAL_SCENE_WIDTH}, i ${ARCONTE_VISUAL_SCENE_HEIGHT}, i 0x00CC0020)'
            System::Call 'gdi32::SelectObject(p $4, p $6)'
            System::Call 'gdi32::DeleteObject(p $5)'
          ${EndIf}
          System::Call 'gdi32::DeleteDC(p $4)'
          ; The motto, written by Windows at the size of this screen.
          System::Call 'gdi32::SetBkMode(p $1, i 1)'
          IntOp $R7 $R5 + $R6
          !insertmacro ArconteVisualScale $R8 26
          IntOp $R7 $R7 + $R8
          !insertmacro ArconteVisualScale $R8 30
          System::Call 'gdi32::CreateFontW(i -$R8, i 0, i 0, i 0, i 600, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, w "Bahnschrift") p.r5'
          System::Call 'gdi32::SelectObject(p $1, p $5) p.r6'
          System::Call 'gdi32::SetTextColor(p $1, i ${ARCONTE_VISUAL_TEXT_COLORREF})'
          !insertmacro ArconteVisualText $1 $R1 $R7 "$(ArcontePanelMotto)"
          !insertmacro ArconteVisualScale $R8 36
          IntOp $R7 $R7 + $R8
          System::Call 'gdi32::SetTextColor(p $1, i ${ARCONTE_VISUAL_ACCENT_COLORREF})'
          !insertmacro ArconteVisualText $1 $R1 $R7 "$(ArcontePanelContinues)"
          System::Call 'gdi32::SelectObject(p $1, p $6)'
          System::Call 'gdi32::DeleteObject(p $5)'
          !insertmacro ArconteVisualScale $R8 19
          System::Call 'gdi32::CreateFontW(i -$R8, i 0, i 0, i 0, i 400, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, w "Segoe UI") p.r5'
          System::Call 'gdi32::SelectObject(p $1, p $5) p.r6'
          System::Call 'gdi32::SetTextColor(p $1, i ${ARCONTE_VISUAL_MUTED_COLORREF})'
          !insertmacro ArconteVisualScale $R8 50
          IntOp $R7 $R7 + $R8
          !insertmacro ArconteVisualText $1 $R1 $R7 "$(ArcontePanelGather)"
          !insertmacro ArconteVisualScale $R8 26
          IntOp $R7 $R7 + $R8
          !insertmacro ArconteVisualText $1 $R1 $R7 "$(ArcontePanelContext)"
          ; The last line stays at the foot of the panel, however tall the window is.
          !insertmacro ArconteVisualScale $R8 46
          IntOp $R8 $ArconteVisualHeight - $R8
          ${If} $R8 > $R7
            !insertmacro ArconteVisualScale $R9 30
            IntOp $R7 $R7 + $R9
            ${If} $R8 > $R7
              !insertmacro ArconteVisualText $1 $R1 $R8 "$(ArcontePanelPlatform)"
            ${EndIf}
          ${EndIf}
          System::Call 'gdi32::SelectObject(p $1, p $6)'
          System::Call 'gdi32::DeleteObject(p $5)'
          System::Call 'gdi32::SelectObject(p $1, p $3)'
          SendMessage $ArconteVisualPanel ${STM_SETIMAGE} ${IMAGE_BITMAP} $2
          ${If} $ArconteVisualBitmap != ""
            System::Call 'gdi32::DeleteObject(p $ArconteVisualBitmap)'
          ${EndIf}
          StrCpy $ArconteVisualBitmap $2
        ${ElseIf} $2 != 0
          System::Call 'gdi32::DeleteObject(p $2)'
        ${EndIf}
        ${If} $1 != 0
          System::Call 'gdi32::DeleteDC(p $1)'
        ${EndIf}
        System::Call 'user32::ReleaseDC(p 0, p $0)'
      ${EndIf}
      ; The line under the title of the page: there while Modern UI shows that
      ; title, as long as its text, and gone on the pages that have none.
      ${If} $ArconteVisualStage != ""
        GetDlgItem $0 $HWNDPARENT 1037
        StrCpy $1 0
        StrCpy $3 0
        ${If} $0 != 0
          System::Call 'user32::IsWindowVisible(p $0) i.r1'
        ${EndIf}
        ${If} $1 != 0
          System::Call 'user32::GetWindowTextW(p $0, w .r2, i ${NSIS_MAX_STRLEN}) i.r3'
        ${EndIf}
        ${If} $3 > 0
          SendMessage $0 ${WM_GETFONT} 0 0 $4
          System::Call 'user32::GetDC(p $0) p.r5'
          System::Call 'gdi32::SelectObject(p $5, p $4) p.r6'
          System::Call '*(i 0, i 0) p.r7'
          System::Call 'gdi32::GetTextExtentPoint32W(p $5, w r2, i $3, p $7)'
          System::Call '*$7(i .r8, i .r9)'
          System::Free $7
          System::Call 'gdi32::SelectObject(p $5, p $6)'
          System::Call 'user32::ReleaseDC(p $0, p $5)'
          System::Call '*(i, i, i, i) p.r7'
          System::Call 'user32::GetWindowRect(p $0, p $7)'
          System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p $7, i 2)'
          System::Call '*$7(i .r1, i .r2, i .r3, i .r4)'
          System::Free $7
          ; No longer than the title's own place. The title is one line in a place
          ; taller than its text: the place is made as tall as the text, and the
          ; line goes right under it, where neither the title nor the text below
          ; it paints.
          IntOp $3 $3 - $1
          ${If} $8 > $3
            StrCpy $8 $3
          ${EndIf}
          !insertmacro ArconteVisualPx $R1 2
          ${If} $R1 < 1
            StrCpy $R1 1
          ${EndIf}
          IntOp $4 $4 - $2
          ${If} $9 > 0
          ${AndIf} $9 < $4
            System::Call 'user32::SetWindowPos(p $0, p 0, i 0, i 0, i $3, i $9, i 0x16)'
            StrCpy $4 $9
          ${EndIf}
          IntOp $2 $2 + $4
          System::Call 'user32::SetWindowPos(p $ArconteVisualStage, p 0, i $1, i $2, i $8, i $R1, i 0x0050)'
          System::Call 'user32::RedrawWindow(p $ArconteVisualStage, p 0, p 0, i 0x0105)'
        ${Else}
          ShowWindow $ArconteVisualStage ${SW_HIDE}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    !insertmacro ArconteVisualRestore
    Pop $R0
  FunctionEnd

  ; Run once, when the window exists and no page does yet. Makes the panel and
  ; then makes room for it: every control of the window moves to the right by the
  ; width of the panel and the window grows by as much. The order matters: until
  ; the panel exists nothing has moved, so a window that cannot hold it, or a
  ; panel that cannot be made, leaves the window exactly as NSIS made it.
  Function ${_PREFIX}ArconteVisualGuiInit
    StrCpy $ArconteVisualOn ""
    StrCpy $ArconteVisualPanel ""
    StrCpy $ArconteVisualBitmap ""
    StrCpy $ArconteVisualScene ""
    StrCpy $ArconteVisualStage ""
    StrCpy $ArconteVisualRow ""
    StrCpy $ArconteVisualRowName ""
    StrCpy $ArconteVisualRowState ""
    StrCpy $ArconteVisualRowBitmap ""
    StrCpy $ArconteVisualOperation ""
    !insertmacro ArconteVisualSave
    ; In high contrast the colours are the user's: leave the window as Windows draws it.
    System::Call '*(i 12, i 0, p 0) p.r0'
    System::Call 'user32::SystemParametersInfoW(i 0x0042, i 12, p $0, i 0)'
    System::Call '*$0(i, i .r1, p)'
    System::Free $0
    IntOp $1 $1 & 1
    System::Call '*(i 0, i 0, i ${ARCONTE_VISUAL_SCALE_UNITS}, i 0) p.r0'
    System::Call 'user32::MapDialogRect(p $HWNDPARENT, p $0)'
    System::Call '*$0(i, i, i .r2, i)'
    StrCpy $ArconteVisualBase $2
    System::Call '*$0(i 0, i 0, i ${ARCONTE_VISUAL_PANEL_UNITS}, i 0)'
    System::Call 'user32::MapDialogRect(p $HWNDPARENT, p $0)'
    System::Call '*$0(i, i, i .r2, i)'
    StrCpy $ArconteVisualWidth $2
    ${If} $1 = 0
    ${AndIf} $ArconteVisualBase > 0
      StrCpy $ArconteVisualOn 1
      InitPluginsDir
      !insertmacro ArconteVisualExtract "lockup.bmp"
      !if "${_PREFIX}" == ""
        !insertmacro ArconteVisualExtract "scene-bienvenida.bmp"
        !insertmacro ArconteVisualExtract "scene-ubicacion.bmp"
        !insertmacro ArconteVisualExtract "scene-accesos.bmp"
        !insertmacro ArconteVisualExtract "scene-resumen.bmp"
        !insertmacro ArconteVisualExtract "scene-instalando.bmp"
        !insertmacro ArconteVisualExtract "scene-listo.bmp"
      !else
        !insertmacro ArconteVisualExtract "scene-conservar.bmp"
        !insertmacro ArconteVisualExtract "scene-instalando.bmp"
        !insertmacro ArconteVisualExtract "scene-ubicacion.bmp"
      !endif

      ; ---- the panel ----
      ; Where the window is, and how large: $4 $5 left and top, $6 $7 width and height.
      System::Call 'user32::GetWindowRect(p $HWNDPARENT, p $0)'
      System::Call '*$0(i .r4, i .r5, i .r6, i .r7)'
      IntOp $6 $6 - $4
      IntOp $7 $7 - $5
      ; The usable area of the screen the window is on (without the taskbar and
      ; what else Windows keeps for itself): $R1 $R2 its left and top edges,
      ; $R3 $R4 its right and bottom edges.
      System::Call 'user32::MonitorFromWindow(p $HWNDPARENT, i 2) p.r8'
      System::Call '*(i 40, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0) p.r9'
      System::Call 'user32::GetMonitorInfoW(p $8, p $9) i.r2'
      System::Call '*$9(i, i, i, i, i, i .R1, i .R2, i .R3, i .R4, i)'
      System::Free $9
      IntOp $R5 $6 + $ArconteVisualWidth
      IntOp $R6 $R3 - $R1
      IntOp $R8 $R4 - $R2
      ; The window with the panel must fit in that area, across and down. If it
      ; does not, or the area cannot be known, there is no panel: the controls
      ; that do the work come first, and they stay where they are. (The panel
      ; adds no height; a window already too tall for the area is not made wider.)
      ${If} $2 != 0
      ${AndIf} $ArconteVisualWidth > 0
      ${AndIf} $R5 <= $R6
      ${AndIf} $7 <= $R8
        System::Call 'user32::GetClientRect(p $HWNDPARENT, p $0)'
        System::Call '*$0(i, i, i, i .R7)'
        ; A picture control: no text, no tab stop. Made hidden, and before anything moves.
        System::Call 'user32::CreateWindowExW(i 0, w "${ARCONTE_VISUAL_PANEL_CLASS}", w "", i 0x4000000E, i 0, i 0, i $ArconteVisualWidth, i $R7, p $HWNDPARENT, p 0, p 0, p 0) p.r1'
        ${If} $1 != 0
          StrCpy $3 0
          ${Do}
            System::Call 'user32::FindWindowExW(p $HWNDPARENT, p $3, p 0, p 0) p.r3'
            ${If} $3 = 0
              ${ExitDo}
            ${EndIf}
            ${If} $3 != $1
              System::Call 'user32::GetWindowRect(p $3, p $0)'
              System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p $0, i 2)'
              System::Call '*$0(i .R8, i .R9, i, i)'
              IntOp $R8 $R8 + $ArconteVisualWidth
              System::Call 'user32::SetWindowPos(p $3, p 0, i $R8, i $R9, i 0, i 0, i 0x15)'
            ${EndIf}
          ${Loop}
          ; The window grows to both sides, so that it stays where Windows centred
          ; it, and then is brought inside the usable area, across and down, if it
          ; is not: its right and bottom edges first, and its left and top edges
          ; last, so that the title bar is the part that is never left outside.
          IntOp $8 $ArconteVisualWidth / 2
          IntOp $4 $4 - $8
          IntOp $9 $4 + $R5
          ${If} $9 > $R3
            IntOp $4 $R3 - $R5
          ${EndIf}
          ${If} $4 < $R1
            StrCpy $4 $R1
          ${EndIf}
          IntOp $9 $5 + $7
          ${If} $9 > $R4
            IntOp $5 $R4 - $7
          ${EndIf}
          ${If} $5 < $R2
            StrCpy $5 $R2
          ${EndIf}
          System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i $4, i $5, i $R5, i $7, i 0x14)'
          StrCpy $ArconteVisualHeight $R7
          StrCpy $ArconteVisualPanel $1
          ShowWindow $1 ${SW_SHOWNA}
        ${EndIf}
      ${EndIf}

      ; ---- what the complement v7.1 adds, hidden until its page ----
      ; The line under the title of the page.
      System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x40000000, i 0, i 0, i 0, i 0, p $HWNDPARENT, p 0, p 0, p 0) p.r1'
      ${If} $1 != 0
        StrCpy $ArconteVisualStage $1
        SetCtlColors $1 "" "${ARCONTE_VISUAL_PROGRESS_RGB}"
        ; The line lies on the ground Modern UI paints behind its title (1034), a
        ; control of the same window. That ground is told not to paint where a
        ; control lies on it, or it would paint over the line.
        GetDlgItem $2 $HWNDPARENT 1034
        ${If} $2 != 0
          System::Call 'user32::GetWindowLongW(p $2, i -16) i.r3'
          IntOp $3 $3 | 0x04000000
          System::Call 'user32::SetWindowLongW(p $2, i -16, i $3)'
        ${EndIf}
      ${EndIf}
      ; The step in course: a picture for its surface and sign, and two labels on
      ; it. They belong to the window and are hidden outside progress pages.
      ; All three, or none.
      System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x4400000E, i 0, i 0, i 0, i 0, p $HWNDPARENT, p 0, p 0, p 0) p.r1'
      System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x40000280, i 0, i 0, i 0, i 0, p $HWNDPARENT, p 0, p 0, p 0) p.r2'
      System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "$(ArcontePanelStage)", i 0x40000282, i 0, i 0, i 0, i 0, p $HWNDPARENT, p 0, p 0, p 0) p.r3'
      ${If} $1 != 0
      ${AndIf} $2 != 0
      ${AndIf} $3 != 0
        StrCpy $ArconteVisualRow $1
        StrCpy $ArconteVisualRowName $2
        StrCpy $ArconteVisualRowState $3
        ; The font of the window; for the state, the same with more weight.
        SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $4
        SendMessage $2 ${WM_SETFONT} $4 0
        SendMessage $3 ${WM_SETFONT} $4 0
        System::Alloc 92
        Pop $5
        System::Call 'gdi32::GetObjectW(p $4, i 92, p $5) i.r6'
        ${If} $6 != 0
          System::Call '*$5(i, i, i, i, i 600)'
          System::Call 'gdi32::CreateFontIndirectW(p $5) p.r6'
          ${If} $6 != 0
            SendMessage $3 ${WM_SETFONT} $6 0
          ${EndIf}
        ${EndIf}
        System::Free $5
        SetCtlColors $2 "${MUI_TEXTCOLOR}" "${ARCONTE_VISUAL_TRACK_RGB}"
        SetCtlColors $3 "${ARCONTE_VISUAL_INK_RGB}" "${ARCONTE_VISUAL_TRACK_RGB}"
      ${Else}
        ${If} $1 != 0
          System::Call 'user32::DestroyWindow(p $1)'
        ${EndIf}
        ${If} $2 != 0
          System::Call 'user32::DestroyWindow(p $2)'
        ${EndIf}
        ${If} $3 != 0
          System::Call 'user32::DestroyWindow(p $3)'
        ${EndIf}
      ${EndIf}
    ${EndIf}
    System::Free $0
    !insertmacro ArconteVisualRestore
    !if "${_PREFIX}" == ""
      Push "bienvenida"
    !else
      Push "conservar"
    !endif
    Call ${_PREFIX}ArconteVisualScene
  FunctionEnd

  ; The welcome and finish pages of Modern UI bring a picture of their own at
  ; their left. With the panel there, that picture is hidden and what stood at
  ; its right moves into its place and grows by its width.
  Function ${_PREFIX}ArconteVisualWide
    ${If} $ArconteVisualPanel != ""
      !insertmacro ArconteVisualSave
      ; The dialog of this page is given: while a page is being made, the dialog of
      ; the page before it can still be there, and looking for "the" dialog finds that one.
      StrCpy $0 $ArconteVisualPage
      System::Call '*(i, i, i, i) p.r1'
      StrCpy $6 0
      StrCpy $3 0
      ${Do}
        System::Call 'user32::FindWindowExW(p $0, p $3, p 0, p 0) p.r3'
        ${If} $3 = 0
          ${ExitDo}
        ${EndIf}
        System::Call 'user32::GetWindowRect(p $3, p $1)'
        System::Call 'user32::MapWindowPoints(p 0, p $0, p $1, i 2)'
        System::Call '*$1(i .r4, i .r5, i .r7, i .r8)'
        ${If} $4 = 0
        ${AndIf} $5 = 0
          IntOp $6 $7 - $4
          ShowWindow $3 ${SW_HIDE}
          ${ExitDo}
        ${EndIf}
      ${Loop}
      ${If} $6 > 0
        StrCpy $3 0
        ${Do}
          System::Call 'user32::FindWindowExW(p $0, p $3, p 0, p 0) p.r3'
          ${If} $3 = 0
            ${ExitDo}
          ${EndIf}
          System::Call 'user32::GetWindowRect(p $3, p $1)'
          System::Call 'user32::MapWindowPoints(p 0, p $0, p $1, i 2)'
          System::Call '*$1(i .r4, i .r5, i .r7, i .r8)'
          ${If} $4 >= $6
            IntOp $7 $7 - $4
            IntOp $8 $8 - $5
            IntOp $4 $4 - $6
            IntOp $7 $7 + $6
            System::Call 'user32::SetWindowPos(p $3, p 0, i $4, i $5, i $7, i $8, i 0x14)'
          ${EndIf}
        ${Loop}
      ${EndIf}
      System::Free $1
      !insertmacro ArconteVisualRestore
    ${EndIf}
  FunctionEnd

  ; The surface of the step in course and its sign, as one picture of
  ; $ArconteVisualRowWidth by $ArconteVisualRowHeight on $ArconteVisualRowGround:
  ; a rounded surface in the colour of the track and, at its left, a ring with a
  ; point at its centre. The sign does not move: it is a picture. Drawn four
  ; times larger and averaged down. Leaves the picture in $ArconteVisualRowBitmap,
  ; or "" there if it could not be made.
  Function ${_PREFIX}ArconteVisualRowPicture
    !insertmacro ArconteVisualSave
    StrCpy $R1 $ArconteVisualRowWidth
    StrCpy $R2 $ArconteVisualRowHeight
    IntOp $5 $R1 * 4
    IntOp $6 $R2 * 4
    ${If} $ArconteVisualRowBitmap != ""
      System::Call 'gdi32::DeleteObject(p $ArconteVisualRowBitmap)'
      StrCpy $ArconteVisualRowBitmap ""
    ${EndIf}
    System::Call 'user32::GetDC(p 0) p.r0'
    System::Call 'gdi32::CreateCompatibleDC(p $0) p.r1'
    System::Call 'gdi32::CreateCompatibleBitmap(p $0, i $5, i $6) p.r2'
    ${If} $1 != 0
    ${AndIf} $2 != 0
      System::Call 'gdi32::SelectObject(p $1, p $2) p.r3'
      System::Call 'gdi32::CreateSolidBrush(i $ArconteVisualRowGround) p.r4'
      System::Call '*(i 0, i 0, i $5, i $6) p.r7'
      System::Call 'user32::FillRect(p $1, p $7, p $4)'
      System::Free $7
      System::Call 'gdi32::DeleteObject(p $4)'
      ; Shapes without an outline.
      System::Call 'gdi32::GetStockObject(i 8) p.r7'
      System::Call 'gdi32::SelectObject(p $1, p $7) p.R3'
      ; The surface: 5 from the top, 50 high, corners of the approved radius.
      !insertmacro ArconteVisualBig $7 10
      !insertmacro ArconteVisualBig $8 110
      IntOp $8 $8 + 1
      !insertmacro ArconteVisualPx $9 ${ARCONTE_VISUAL_STAGE_RADIUS}
      IntOp $9 $9 * 8
      IntOp $R7 $5 + 1
      System::Call 'gdi32::CreateSolidBrush(i ${ARCONTE_VISUAL_TRACK_COLORREF}) p.r4'
      System::Call 'gdi32::SelectObject(p $1, p $4) p.R4'
      System::Call 'gdi32::RoundRect(p $1, i 0, i $7, i $R7, i $8, i $9, i $9)'
      ; The sign: 12 from the left, 19 wide; a ring of 13 across and 2 thick, a point of 3.
      !insertmacro ArconteVisualBig $7 43
      !insertmacro ArconteVisualBig $8 60
      System::Call 'gdi32::CreateSolidBrush(i ${ARCONTE_VISUAL_PROGRESS_COLORREF}) p.R7'
      System::Call 'gdi32::SelectObject(p $1, p $R7)'
      !insertmacro ArconteVisualBig $9 13
      !insertmacro ArconteVisualDisc $1 $7 $8 $9
      System::Call 'gdi32::SelectObject(p $1, p $4)'
      !insertmacro ArconteVisualBig $9 9
      !insertmacro ArconteVisualDisc $1 $7 $8 $9
      System::Call 'gdi32::SelectObject(p $1, p $R7)'
      !insertmacro ArconteVisualBig $9 3
      !insertmacro ArconteVisualDisc $1 $7 $8 $9
      System::Call 'gdi32::SelectObject(p $1, p $R4)'
      System::Call 'gdi32::SelectObject(p $1, p $R3)'
      System::Call 'gdi32::DeleteObject(p $4)'
      System::Call 'gdi32::DeleteObject(p $R7)'
      ; To its size, by averaging.
      System::Call 'gdi32::CreateCompatibleDC(p $0) p.r7'
      System::Call 'gdi32::CreateCompatibleBitmap(p $0, i $R1, i $R2) p.r8'
      ${If} $7 != 0
      ${AndIf} $8 != 0
        System::Call 'gdi32::SelectObject(p $7, p $8) p.r9'
        System::Call 'gdi32::SetStretchBltMode(p $7, i 4)'
        System::Call 'gdi32::SetBrushOrgEx(p $7, i 0, i 0, p 0)'
        System::Call 'gdi32::StretchBlt(p $7, i 0, i 0, i $R1, i $R2, p $1, i 0, i 0, i $5, i $6, i 0x00CC0020)'
        System::Call 'gdi32::SelectObject(p $7, p $9)'
        StrCpy $ArconteVisualRowBitmap $8
      ${ElseIf} $8 != 0
        System::Call 'gdi32::DeleteObject(p $8)'
      ${EndIf}
      ${If} $7 != 0
        System::Call 'gdi32::DeleteDC(p $7)'
      ${EndIf}
      System::Call 'gdi32::SelectObject(p $1, p $3)'
    ${EndIf}
    ${If} $2 != 0
      System::Call 'gdi32::DeleteObject(p $2)'
    ${EndIf}
    ${If} $1 != 0
      System::Call 'gdi32::DeleteDC(p $1)'
    ${EndIf}
    System::Call 'user32::ReleaseDC(p 0, p $0)'
    !insertmacro ArconteVisualRestore
  FunctionEnd

  ; Called when the page that installs or removes is on the screen, with the name
  ; of the operation in $ArconteVisualOperation. Once for each such page.
  ;
  ; The progress bar stays NSIS's control, moved by NSIS over its own range: it
  ; is given the approved colours, the approved height and round ends. Windows
  ; only lets a progress bar be coloured when it draws it in its plain style, in
  ; which it also does not animate. The text NSIS writes above the bar takes the
  ; colour of the text that goes with the progress.
  ;
  ; Above the page, in a strip taken from its top, goes the step in course: the
  ; operation that is really running, and its state. NSIS does not say which part
  ; of an installation it is at in a way that could be listed, so nothing is listed.
  ;
  ; Both installers call this from the progress page's SHOW callback, on the
  ; window thread and before NSIS starts its section worker.
  Function ${_PREFIX}ArconteVisualProgressBegin
    !insertmacro ArconteVisualSave
    ${If} $ArconteVisualOn == 1
      ; The page: the dialog that holds the progress bar (1004).
      StrCpy $0 0
      StrCpy $1 0
      ${Do}
        System::Call 'user32::FindWindowExW(p $HWNDPARENT, p $0, w "#32770", p 0) p.r0'
        ${If} $0 = 0
          ${ExitDo}
        ${EndIf}
        System::Call 'user32::GetDlgItem(p $0, i 1004) p.r1'
        ${If} $1 != 0
          ${ExitDo}
        ${EndIf}
      ${Loop}
      StrCpy $2 1
      ${If} $0 != 0
        System::Call 'user32::GetPropW(p $0, w "ArconteVisualProgress") p.r2'
      ${EndIf}
      ${If} $2 = 0
        System::Call 'user32::SetPropW(p $0, w "ArconteVisualProgress", p 1)'
        System::Call '*(i, i, i, i) p.r9'

        ; ---- the bar ----
        ; Changing a progress control's style can reset its position. No worker
        ; is active in this SHOW callback: preserve the existing native values.
        SendMessage $1 0x0407 1 0 $R4
        SendMessage $1 0x0407 0 0 $R5
        SendMessage $1 0x0408 0 0 $R6
        System::Call 'uxtheme::SetWindowTheme(p $1, w " ", w " ")'
        ; No border of its own, and one continuous bar rather than blocks.
        System::Call 'user32::GetWindowLongW(p $1, i -16) i.r2'
        IntOp $2 $2 | 0x00800001
        IntOp $2 $2 ^ 0x00800000
        System::Call 'user32::SetWindowLongW(p $1, i -16, i $2)'
        System::Call 'user32::GetWindowLongW(p $1, i -20) i.r2'
        IntOp $2 $2 | 0x00020200
        IntOp $2 $2 ^ 0x00020200
        System::Call 'user32::SetWindowLongW(p $1, i -20, i $2)'
        SendMessage $1 0x0406 $R4 $R5
        SendMessage $1 0x0402 $R6 0
        SendMessage $1 0x0409 0 ${ARCONTE_VISUAL_PROGRESS_COLORREF}
        SendMessage $1 0x2001 0 ${ARCONTE_VISUAL_TRACK_COLORREF}
        System::Call 'user32::GetWindowRect(p $1, p $9)'
        System::Call 'user32::MapWindowPoints(p 0, p $0, p $9, i 2)'
        System::Call '*$9(i .r3, i .r4, i .r5, i .r6)'
        IntOp $5 $5 - $3
        !insertmacro ArconteVisualPx $7 ${ARCONTE_VISUAL_PROGRESS_HEIGHT}
        ${If} $7 < 4
          StrCpy $7 4
        ${EndIf}
        System::Call 'user32::SetWindowPos(p $1, p 0, i $3, i $4, i $5, i $7, i 0x34)'
        ; Round ends: the shape of the control itself, which Windows then owns.
        IntOp $R1 $5 + 1
        IntOp $R2 $7 + 1
        !insertmacro ArconteVisualPx $R3 ${ARCONTE_VISUAL_PROGRESS_RADIUS}
        IntOp $R3 $R3 * 2
        System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i $R1, i $R2, i $R3, i $R3) p.r8'
        ${If} $8 != 0
          System::Call 'user32::SetWindowRgn(p $1, p $8, i 1) i.r2'
          ${If} $2 = 0
            System::Call 'gdi32::DeleteObject(p $8)'
          ${EndIf}
        ${EndIf}

        ; ---- the text NSIS writes for the bar (1006), on the ground of its page ----
        StrCpy $ArconteVisualRowGround ""
        !if "${_PREFIX}" == ""
          ${If} $ArconteVisualPanel != ""
            System::Call 'user32::GetPropW(p $0, w "ArconteVisualInner") p.r2'
            ${If} $2 != 0
              StrCpy $ArconteVisualRowGround ${MUI_BGCOLOR}
            ${EndIf}
          ${EndIf}
        !endif
        GetDlgItem $2 $0 1006
        ${If} $2 != 0
          ${If} $ArconteVisualRowGround != ""
            SetCtlColors $2 "${ARCONTE_VISUAL_INK_RGB}" "${MUI_BGCOLOR}"
          ${Else}
            SetCtlColors $2 "${ARCONTE_VISUAL_INK_RGB}" SYSCLR:15
          ${EndIf}
        ${EndIf}
        ; The same ground, as a colour to paint with: 0x00BBGGRR.
        ${If} $ArconteVisualRowGround != ""
          StrCpy $2 $ArconteVisualRowGround 2 4
          StrCpy $3 $ArconteVisualRowGround 2 2
          StrCpy $4 $ArconteVisualRowGround 2 0
          StrCpy $ArconteVisualRowGround "0x00$2$3$4"
        ${Else}
          System::Call 'user32::GetSysColor(i 15) i.r2'
          StrCpy $ArconteVisualRowGround $2
        ${EndIf}
        !ifdef ARCONTE_VISUAL_NATIVE_PROGRESS
          ; The same control, painted with the end of its filled part round as well.
          ; Rejected attachments keep this arrangement. A Windows-owned bar
          ; (contrast/error/paused/marquee) restores native colours, theme and shape.
          !insertmacro ArconteVisualPx $2 ${ARCONTE_VISUAL_PROGRESS_RADIUS}
          ArconteProgress::Attach $1 ${ARCONTE_VISUAL_PROGRESS_COLORREF} ${ARCONTE_VISUAL_TRACK_COLORREF} $ArconteVisualRowGround $2
          Pop $2
        !endif

        ; ---- the step in course ----
        ${If} $ArconteVisualRow != ""
          System::Call 'user32::GetWindowRect(p $0, p $9)'
          System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p $9, i 2)'
          System::Call '*$9(i .r3, i .r4, i .r5, i .r6)'
          IntOp $5 $5 - $3
          IntOp $6 $6 - $4
          !insertmacro ArconteVisualPx $R4 ${ARCONTE_VISUAL_ROW_STRIP}
          IntOp $R5 $R4 * 3
          ; Only on a page tall enough to give up the strip and keep its controls.
          ${If} $6 > $R5
          ${AndIf} $5 > 0
            StrCpy $ArconteVisualRowWidth $5
            StrCpy $ArconteVisualRowHeight $R4
            Call ${_PREFIX}ArconteVisualRowPicture
            ${If} $ArconteVisualRowBitmap != ""
              ; The page gives its top to the strip; the list of details keeps its foot inside the page.
              IntOp $7 $4 + $R4
              IntOp $8 $6 - $R4
              System::Call 'user32::SetWindowPos(p $0, p 0, i $3, i $7, i $5, i $8, i 0x14)'
              GetDlgItem $2 $0 1016
              ${If} $2 != 0
                System::Call 'user32::GetWindowRect(p $2, p $9)'
                System::Call '*$9(i .R6, i .R7, i .R8, i .R9)'
                IntOp $R8 $R8 - $R6
                IntOp $R9 $R9 - $R7
                IntOp $R9 $R9 - $R4
                ${If} $R9 > 0
                  System::Call 'user32::SetWindowPos(p $2, p 0, i 0, i 0, i $R8, i $R9, i 0x16)'
                ${EndIf}
              ${EndIf}
              SendMessage $ArconteVisualRow ${STM_SETIMAGE} ${IMAGE_BITMAP} $ArconteVisualRowBitmap
              System::Call 'user32::SetWindowPos(p $ArconteVisualRow, p 0, i $3, i $4, i $5, i $R4, i 0x0050)'
              ; The labels, on the surface: after the sign, and at the right.
              !insertmacro ArconteVisualPx $R6 43
              !insertmacro ArconteVisualPx $R7 12
              !insertmacro ArconteVisualPx $R8 ${ARCONTE_VISUAL_STATE_WIDTH}
              !insertmacro ArconteVisualPx $R9 5
              IntOp $7 $4 + $R9
              !insertmacro ArconteVisualPx $R9 50
              IntOp $2 $3 + $R6
              IntOp $8 $5 - $R6
              IntOp $8 $8 - $R7
              IntOp $8 $8 - $R8
              IntOp $8 $8 - $R7
              ${If} $8 > 0
                SendMessage $ArconteVisualRowName ${WM_SETTEXT} 0 "STR:$ArconteVisualOperation"
                System::Call 'user32::SetWindowPos(p $ArconteVisualRowName, p 0, i $2, i $7, i $8, i $R9, i 0x0050)'
                IntOp $2 $3 + $5
                IntOp $2 $2 - $R7
                IntOp $2 $2 - $R8
                System::Call 'user32::SetWindowPos(p $ArconteVisualRowState, p 0, i $2, i $7, i $R8, i $R9, i 0x0050)'
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
        System::Free $9
      ${EndIf}
    ${EndIf}
    !insertmacro ArconteVisualRestore
  FunctionEnd

!macroend

; Apart from the rest, for the program that uses it: a function nothing calls
; is a warning, and warnings stop the build.
!macro ArconteVisualDefineInner _PREFIX
  ; The page between the header and the buttons takes the ground of the header.
  ; Labels, check boxes, group boxes and read-only fields sit on that ground;
  ; buttons, fields to type in and lists stay as Windows draws them.
  Function ${_PREFIX}ArconteVisualInner
    ${If} $ArconteVisualPanel != ""
      !insertmacro ArconteVisualSave
      StrCpy $0 $ArconteVisualPage
      ; Once for each page: the page carries a mark from the first time. (This is
      ; also called while the folder is typed; then it finds the mark and leaves.)
      System::Call 'user32::GetPropW(p $0, w "ArconteVisualInner") p.r5'
      ${If} $0 != 0
      ${AndIf} $5 = 0
      System::Call 'user32::SetPropW(p $0, w "ArconteVisualInner", p 1)'
      SetCtlColors $0 "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
      StrCpy $3 0
      ${Do}
        System::Call 'user32::FindWindowExW(p $0, p $3, p 0, p 0) p.r3'
        ${If} $3 = 0
          ${ExitDo}
        ${EndIf}
        System::Call 'user32::GetClassNameW(p $3, w .r4, i ${NSIS_MAX_STRLEN})'
        System::Call 'user32::GetWindowLongW(p $3, i -16) i.r5'
        ${If} $4 == "Static"
          SetCtlColors $3 "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
        ${ElseIf} $4 == "Button"
          IntOp $5 $5 & 0xF
          ${If} $5 >= 2
          ${AndIf} $5 <= 9
            SetCtlColors $3 "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
          ${EndIf}
        ${ElseIf} $4 == "Edit"
          IntOp $5 $5 & 0x800
          ${If} $5 != 0
            SetCtlColors $3 "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
          ${EndIf}
        ${EndIf}
      ${Loop}
      ${EndIf}
      !insertmacro ArconteVisualRestore
    ${EndIf}
  FunctionEnd
!macroend

; One callback of a page: the picture of the step, and what the kind of page needs.
; _KIND is Wide for a welcome or finish page, Inner for a page that takes the
; ground of the header, and Plain for a page that only changes the picture.
; _PAGE is the variable that holds the dialog of the page.
!macro ArconteVisualDefinePageShow _PREFIX _NAME _SCENE _KIND _PAGE
  Function ${_PREFIX}ArconteVisual${_NAME}Show
    Push "${_SCENE}"
    Call ${_PREFIX}ArconteVisualScene
    !if "${_KIND}" != "Plain"
      StrCpy $ArconteVisualPage ${_PAGE}
      Call ${_PREFIX}ArconteVisual${_KIND}
    !endif
  FunctionEnd
!macroend

; The same for a page of NSIS's own (the folder, the progress), which has no
; variable for its dialog: the dialog is the one that holds the control _CONTROL
; (1019 is the field of the folder, 1004 the progress bar). It is looked for by
; what it holds because, while a page is being made, the dialog of the page
; before it can still be there.
!macro ArconteVisualDefineOwnPageShow _PREFIX _NAME _SCENE _CONTROL
  Function ${_PREFIX}ArconteVisual${_NAME}Show
    Push "${_SCENE}"
    Call ${_PREFIX}ArconteVisualScene
    !insertmacro ArconteVisualSave
    StrCpy $ArconteVisualPage 0
    StrCpy $0 0
    ${Do}
      System::Call 'user32::FindWindowExW(p $HWNDPARENT, p $0, w "#32770", p 0) p.r0'
      ${If} $0 = 0
        ${ExitDo}
      ${EndIf}
      System::Call 'user32::GetDlgItem(p $0, i ${_CONTROL}) p.r1'
      ${If} $1 != 0
        StrCpy $ArconteVisualPage $0
        ${ExitDo}
      ${EndIf}
    ${Loop}
    !insertmacro ArconteVisualRestore
    Call ${_PREFIX}ArconteVisualInner
  FunctionEnd
!macroend

; The two callbacks of the page that installs, for the installer.
;   _NAMING   a macro that leaves the name of the operation in $ArconteVisualOperation;
;             it may use the registers, which are kept for it
; Show: the picture, the ground of the page, the bar and the step in course.
; Leave: NSIS calls it when the sections have ended, whether they went well or
; not; from then on nothing is in course, so the step in course and the line of
; the title are taken away, and what Modern UI then writes in the title stands alone.
!macro ArconteVisualDefineInstallingPage _NAMING
  !insertmacro ArconteVisualDefineOwnPageShow "" Progress "instalando" 1004
  Function ArconteVisualInstallingShow
    !insertmacro ArconteVisualSave
    !insertmacro ${_NAMING}
    !insertmacro ArconteVisualRestore
    Call ArconteVisualProgressShow
    Call ArconteVisualProgressBegin
  FunctionEnd
  Function ArconteVisualInstallingLeave
    !insertmacro ArconteVisualOperationStopped
  FunctionEnd
!macroend

; The last page before anything is installed: what was chosen, as it will be used.
; It reads; it changes nothing, and Back leaves everything as it was.
;   _DESKTOP, _MENU   variables that hold the state of the two check boxes
!macro ArconteVisualDefineSummaryPage _DESKTOP _MENU
  Function ArconteSummaryShow
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro ArconteVisualSave
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      !insertmacro ArconteVisualRestore
      Abort
    ${EndIf}
    StrCpy $ArconteVisualPage $0
    !insertmacro MUI_HEADER_TEXT "$(ArconteSummaryReady)" "$(ArconteSummaryHint)"

    ; The account this installation is for: the one running the installer.
    StrCpy $1 ""
    System::Call 'advapi32::GetUserNameW(w .r1, *i ${NSIS_MAX_STRLEN})'
    ${NSD_CreateLabel} 0 2u 40% 10u "$(ArconteSummaryFor)"
    Pop $0
    ${If} $1 == ""
      ${NSD_CreateLabel} 40% 2u 60% 10u "$(ArconteSummaryUser)"
    ${Else}
      ${NSD_CreateLabel} 40% 2u 60% 10u "$(ArconteSummaryNamed)"
    ${EndIf}
    Pop $0
    ${NSD_AddStyle} $0 ${SS_RIGHT}
    ${NSD_CreateHLine} 0 16u 100% 1u ""
    Pop $0

    ; The folder, as the installation will use it: the template adds the name of
    ; the application to a folder that does not mention it. Whole, on as many
    ; lines as it needs, and in a field from which it can be selected and copied.
    StrCpy $2 "$INSTDIR"
    !ifdef allowToChangeInstallationDirectory
      ${StrContains} $3 "${APP_FILENAME}" "$INSTDIR"
      ${If} $3 == ""
        StrCpy $2 "$INSTDIR\${APP_FILENAME}"
      ${EndIf}
    !endif
    ${NSD_CreateLabel} 0 21u 100% 10u "$(ArconteSummaryLocation)"
    Pop $0
    nsDialogs::CreateControl EDIT ${WS_VISIBLE}|${WS_CHILD}|${WS_TABSTOP}|${ES_READONLY}|${ES_MULTILINE}|${ES_AUTOVSCROLL} 0 0 32u 100% 26u "$2"
    Pop $0
    ${NSD_CreateHLine} 0 62u 100% 1u ""
    Pop $0

    ${If} ${_DESKTOP} == ${BST_CHECKED}
    ${AndIf} ${_MENU} == ${BST_CHECKED}
      StrCpy $3 "$(ArconteSummaryBoth)"
    ${ElseIf} ${_DESKTOP} == ${BST_CHECKED}
      StrCpy $3 "$(ArconteSummaryDesktop)"
    ${ElseIf} ${_MENU} == ${BST_CHECKED}
      StrCpy $3 "$(ArconteSummaryStart)"
    ${Else}
      StrCpy $3 "$(ArconteSummaryNone)"
    ${EndIf}
    ${NSD_CreateLabel} 0 67u 40% 10u "$(ArconteSummaryShortcuts)"
    Pop $0
    ${NSD_CreateLabel} 40% 67u 60% 10u "$3"
    Pop $0
    ${NSD_AddStyle} $0 ${SS_RIGHT}
    ${NSD_CreateHLine} 0 81u 100% 1u ""
    Pop $0

    ; The space the installer itself asks for: the figure of the folder page.
    StrCpy $4 0
    StrCpy $5 0
    ${Do}
      ClearErrors
      SectionGetFlags $5 $6
      ${If} ${Errors}
        ${ExitDo}
      ${EndIf}
      IntOp $6 $6 & ${SF_SELECTED}
      ${If} $6 != 0
        SectionGetSize $5 $6
        IntOp $4 $4 + $6
      ${EndIf}
      IntOp $5 $5 + 1
    ${Loop}
    ClearErrors
    ${If} $4 >= 1048576
      IntOp $6 $4 / 104858
      StrCpy $7 "GB"
    ${ElseIf} $4 >= 1024
      IntOp $6 $4 * 10
      IntOp $6 $6 / 1024
      StrCpy $7 "MB"
    ${Else}
      IntOp $6 $4 * 10
      StrCpy $7 "KB"
    ${EndIf}
    IntOp $8 $6 / 10
    IntOp $9 $6 % 10
    ${NSD_CreateLabel} 0 86u 40% 10u "$(ArconteSummarySpace)"
    Pop $0
    ${NSD_CreateLabel} 40% 86u 60% 10u "$8.$9 $7"
    Pop $0
    ${NSD_AddStyle} $0 ${SS_RIGHT}

    ${NSD_CreateLabel} 0 99u 40% 10u "$(ArconteSummaryBar)"
    Pop $0
    ${If} $ArconteBarState == ${BST_CHECKED}
      ${NSD_CreateLabel} 40% 99u 60% 10u "$(ArconteSummaryIncluded)"
    ${Else}
      ${NSD_CreateLabel} 40% 99u 60% 10u "$(ArconteSummaryExcluded)"
    ${EndIf}
    Pop $0
    ${NSD_AddStyle} $0 ${SS_RIGHT}
    ${NSD_CreateLabel} 0 113u 100% 15u "$(ArconteSummaryBack)"
    Pop $0

    Push "resumen"
    Call ArconteVisualScene
    Call ArconteVisualInner
    nsDialogs::Show
    !insertmacro ArconteVisualRestore
  FunctionEnd
!macroend
