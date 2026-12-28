/* Private synthetic test of the exported AttachPalette. The production source has no switches:
   the question "is Windows in high contrast?" is answered here by a stand-in, so the theme of
   the machine that runs this is neither read nor changed. A window procedure of this file
   stands for NSIS and its fixed colours. No claim about NSIS, the installer or a real theme. */
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <commctrl.h>
#include <stdio.h>

static BOOL contrastOn;
static BOOL WINAPI TestParameters(UINT action, UINT size, PVOID data, UINT flags)
{
    if (action == SPI_GETHIGHCONTRAST) { ((HIGHCONTRASTW *)data)->dwFlags = contrastOn ? HCF_HIGHCONTRASTON : 0; return TRUE; }
    return SystemParametersInfoW(action, size, data, flags);
}
#define SystemParametersInfoW TestParameters
#include "under-test.c"
#undef SystemParametersInfoW

#define INK RGB(0x21, 0x1E, 0x1B)
#define CREAM RGB(0xF5, 0xEF, 0xE2)
static const WCHAR NEXT[] = L"ArcontePaletteTestNext";
static HBRUSH cream;
static int colourCalls, changeCalls, destroyed, restoredAtDestroy;
static int registerAnswer, registrations;
static HWND root;
static WCHAR answer[64];
static WNDPROC upperNext;
static int upperDestroyed, upperPreserved;
static LRESULT CALLBACK Upper(HWND h, UINT m, WPARAM w, LPARAM l)
{
    if (m == WM_NCDESTROY) upperDestroyed++;
    return CallWindowProcW(upperNext, h, m, w, l);
}

/* Stands for NSIS: fixed colours, and it counts what reaches it. */
static LRESULT CALLBACK Script(HWND h, UINT m, WPARAM w, LPARAM l)
{
    WNDPROC next = (WNDPROC)(UINT_PTR)GetPropW(h, NEXT);
    switch (m) {
    case WM_CTLCOLORDLG: case WM_CTLCOLORSTATIC: case WM_CTLCOLORBTN: case WM_CTLCOLOREDIT: case WM_CTLCOLORLISTBOX:
        colourCalls++;
        SetTextColor((HDC)w, INK);
        SetBkColor((HDC)w, CREAM);
        return (LRESULT)cream;
    case WM_SYSCOLORCHANGE: case WM_SETTINGCHANGE: case WM_THEMECHANGED:
        changeCalls++;
        break;
    case WM_NCDESTROY:
        destroyed++;
        if ((WNDPROC)GetWindowLongPtrW(h, GWLP_WNDPROC) == Script && !GetPropW(h, PALETTE_PROPERTY)) restoredAtDestroy++;
        if ((WNDPROC)GetWindowLongPtrW(h, GWLP_WNDPROC) == Upper && !GetPropW(h, PALETTE_PROPERTY)) upperPreserved++;
        RemovePropW(h, NEXT);
        break;
    }
    return next ? CallWindowProcW(next, h, m, w, l) : DefWindowProcW(h, m, w, l);
}
static int __stdcall RegisterForTest(HMODULE module, NSISPLUGINCALLBACK cb)
{
    (void)module; (void)cb;
    if (registerAnswer >= 0) registrations++;
    return registerAnswer;
}
static void Invoke(void)
{
    stack_t *stack = NULL;
    extra_parameters extra = {0};
    WCHAR handleText[32];
    extra.RegisterPluginCallback = RegisterForTest;
    wsprintfW(handleText, L"%u", (unsigned int)(UINT_PTR)root);
    Push(&stack, L"sentinel", 1024);
    Push(&stack, handleText, 1024);
    AttachPalette(NULL, 1024, NULL, &stack, &extra);
    answer[0] = 0; Pop(&stack, answer, 64);
    handleText[0] = 0; Pop(&stack, handleText, 32);
    if (lstrcmpW(handleText, L"sentinel") || stack) lstrcpyW(answer, L"stack changed");
}
static DWORD WINAPI Worker(LPVOID argument) { (void)argument; Invoke(); return 0; }

/* What a control would be told: the brush, and the text colour left on its DC. */
static HBRUSH Ask(HWND window, UINT message, HWND control, COLORREF *text)
{
    HDC dc = GetDC(control);
    HBRUSH brush = (HBRUSH)SendMessageW(window, message, (WPARAM)dc, (LPARAM)control);
    *text = GetTextColor(dc);
    ReleaseDC(control, dc);
    return brush;
}
static BOOL Fixed(HWND window, HWND control)
{
    COLORREF text; int before = colourCalls;
    return Ask(window, WM_CTLCOLORSTATIC, control, &text) == cream && text == INK && colourCalls == before + 1;
}
static BOOL System(HWND window, UINT message, HWND control, int textIndex, int groundIndex)
{
    HDC dc = GetDC(control);
    HBRUSH brush;
    BOOL valid;
    int before = colourCalls;
    if (!dc) return FALSE;
    brush = (HBRUSH)SendMessageW(window, message, (WPARAM)dc, (LPARAM)control);
    valid = brush == GetSysColorBrush(groundIndex) && GetTextColor(dc) == GetSysColor(textIndex) &&
        GetBkColor(dc) == GetSysColor(groundIndex) && colourCalls == before;
    ReleaseDC(control, dc);
    return valid;
}
static HWND Dialog(HWND parent)
{
    HWND dialog = CreateWindowExW(0, L"#32770", L"", WS_CHILD | WS_VISIBLE, 0, 40, 280, 50, parent, NULL, g_module, NULL);
    if (dialog) {
        SetPropW(dialog, NEXT, (HANDLE)(UINT_PTR)GetWindowLongPtrW(dialog, GWLP_WNDPROC));
        SetWindowLongPtrW(dialog, GWLP_WNDPROC, (LONG_PTR)Script);
    }
    return dialog;
}
static BOOL Changed(UINT message, HWND label)
{
    WCHAR before[32], after[32];
    HWND focus = GetFocus();
    int calls = changeCalls;
    BOOL invalid;
    GetWindowTextW(label, before, 32);
    RedrawWindow(root, NULL, NULL, RDW_VALIDATE | RDW_ALLCHILDREN);
    SendMessageW(root, message, 0, 0);
    invalid = GetUpdateRect(root, NULL, FALSE) && GetUpdateRect(label, NULL, FALSE);
    GetWindowTextW(label, after, 32);
    return invalid && changeCalls == calls + 1 && GetFocus() == focus && !lstrcmpW(before, after);
}

int main(void)
{
    WNDCLASSW rootClass = {0};
    HWND label, edit, group, check, firstDialog, firstLabel, lateDialog, lateLabel;
    HANDLE thread;
    COLORREF text;
    DWORD objectsBefore, objectsAfter;
    int i, calls;
    BOOL loadRejected, wrongThread, attachedOnce, normal, contrast, disabled, normalAgain, lateControls, changes, noLeak, released, chain;

    g_module = GetModuleHandleW(NULL);
    cream = CreateSolidBrush(CREAM);
    rootClass.lpfnWndProc = Script;
    rootClass.hInstance = g_module;
    rootClass.lpszClassName = L"ArcontePaletteTestRoot";
    if (!cream || !RegisterClassW(&rootClass)) return 99;
    root = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, rootClass.lpszClassName, L"ARCONTE private palette test", WS_POPUP, 100, 100, 300, 160, NULL, NULL, g_module, NULL);
    label = CreateWindowExW(0, L"STATIC", L"label", WS_CHILD | WS_VISIBLE, 0, 0, 120, 16, root, NULL, g_module, NULL);
    edit = CreateWindowExW(0, L"EDIT", L"", WS_CHILD | WS_VISIBLE, 0, 20, 120, 16, root, NULL, g_module, NULL);
    group = CreateWindowExW(0, L"BUTTON", L"group", WS_CHILD | WS_VISIBLE | BS_GROUPBOX, 130, 0, 150, 30, root, NULL, g_module, NULL);
    check = CreateWindowExW(0, L"BUTTON", L"check", WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX, 130, 100, 150, 20, root, NULL, g_module, NULL);
    firstDialog = Dialog(root);
    firstLabel = firstDialog ? CreateWindowExW(0, L"STATIC", L"first", WS_CHILD | WS_VISIBLE, 0, 0, 80, 16, firstDialog, NULL, g_module, NULL) : NULL;
    if (!root || !label || !edit || !group || !check || !firstDialog || !firstLabel) return 98;
    ShowWindow(root, SW_SHOWNOACTIVATE);

    /* The library cannot stay loaded: nothing is taken. */
    registerAnswer = -1;
    Invoke();
    loadRejected = !lstrcmpW(answer, L"cannot stay loaded") && !g_registered && !GetPropW(root, PALETTE_PROPERTY) &&
        (WNDPROC)GetWindowLongPtrW(root, GWLP_WNDPROC) == Script && (WNDPROC)GetWindowLongPtrW(firstDialog, GWLP_WNDPROC) == Script;
    registerAnswer = 0;

    /* Another thread: declined before registering or changing anything. */
    thread = CreateThread(NULL, 0, Worker, NULL, 0, NULL);
    if (!thread || WaitForSingleObject(thread, 2000) != WAIT_OBJECT_0) return 97;
    CloseHandle(thread);
    wrongThread = !lstrcmpW(answer, L"wrong thread") && registrations == 0 && !g_registered && !GetPropW(root, PALETTE_PROPERTY) &&
        (WNDPROC)GetWindowLongPtrW(root, GWLP_WNDPROC) == Script;

    /* Twice: taken once. The property holds the window's own procedure, not this library's. */
    Invoke();
    attachedOnce = !lstrcmpW(answer, L"ok");
    Invoke();
    attachedOnce = attachedOnce && !lstrcmpW(answer, L"ok") && registrations == 1 &&
        (WNDPROC)GetWindowLongPtrW(root, GWLP_WNDPROC) == PaletteProcedure && (WNDPROC)(UINT_PTR)GetPropW(root, PALETTE_PROPERTY) == Script &&
        (WNDPROC)GetWindowLongPtrW(firstDialog, GWLP_WNDPROC) == PaletteProcedure && (WNDPROC)(UINT_PTR)GetPropW(firstDialog, PALETTE_PROPERTY) == Script &&
        !GetPropW(label, PALETTE_PROPERTY) && !GetPropW(edit, PALETTE_PROPERTY);

    /* Normal, high contrast, normal. */
    contrastOn = FALSE;
    normal = Fixed(root, label) && Fixed(firstDialog, firstLabel);
    contrastOn = TRUE;
    contrast = System(root, WM_CTLCOLORSTATIC, label, COLOR_WINDOWTEXT, COLOR_WINDOW) && System(root, WM_CTLCOLORDLG, root, COLOR_WINDOWTEXT, COLOR_WINDOW) &&
        System(root, WM_CTLCOLORBTN, group, COLOR_BTNTEXT, COLOR_3DFACE) && System(root, WM_CTLCOLORBTN, check, COLOR_BTNTEXT, COLOR_3DFACE) &&
        System(root, WM_CTLCOLOREDIT, edit, COLOR_WINDOWTEXT, COLOR_WINDOW) &&
        System(root, WM_CTLCOLORLISTBOX, edit, COLOR_WINDOWTEXT, COLOR_WINDOW) && System(firstDialog, WM_CTLCOLORSTATIC, firstLabel, COLOR_WINDOWTEXT, COLOR_WINDOW);
    EnableWindow(label, FALSE); EnableWindow(edit, FALSE); EnableWindow(check, FALSE);
    disabled = System(root, WM_CTLCOLORSTATIC, label, COLOR_GRAYTEXT, COLOR_WINDOW) &&
        System(root, WM_CTLCOLORSTATIC, edit, COLOR_GRAYTEXT, COLOR_WINDOW) &&
        System(root, WM_CTLCOLORBTN, check, COLOR_GRAYTEXT, COLOR_3DFACE);
    EnableWindow(label, TRUE); EnableWindow(edit, TRUE); EnableWindow(check, TRUE);
    contrastOn = FALSE;
    normalAgain = Fixed(root, label) && Fixed(firstDialog, firstLabel);

    /* A page made afterwards is its own until Attach is asked again; then it follows too. */
    lateDialog = Dialog(root);
    lateLabel = lateDialog ? CreateWindowExW(0, L"STATIC", L"late", WS_CHILD | WS_VISIBLE, 0, 0, 80, 16, lateDialog, NULL, g_module, NULL) : NULL;
    if (!lateDialog || !lateLabel) return 96;
    contrastOn = TRUE;
    lateControls = Ask(lateDialog, WM_CTLCOLORSTATIC, lateLabel, &text) == cream && (WNDPROC)GetWindowLongPtrW(lateDialog, GWLP_WNDPROC) == Script;
    Invoke();
    lateControls = lateControls && !lstrcmpW(answer, L"ok") && registrations == 1 && (WNDPROC)GetWindowLongPtrW(lateDialog, GWLP_WNDPROC) == PaletteProcedure &&
        System(lateDialog, WM_CTLCOLORSTATIC, lateLabel, COLOR_WINDOWTEXT, COLOR_WINDOW) && (WNDPROC)(UINT_PTR)GetPropW(root, PALETTE_PROPERTY) == Script;

    /* The three messages: heard by the window itself, once, and everything asked to be painted again. */
    changes = Changed(WM_SYSCOLORCHANGE, label) && Changed(WM_SETTINGCHANGE, label) && Changed(WM_THEMECHANGED, label);

    /* Answering makes nothing: the brushes are Windows's. */
    for (i = 0; i < 50; i++) Ask(root, WM_CTLCOLORSTATIC, label, &text);
    objectsBefore = GetGuiResources(GetCurrentProcess(), GR_GDIOBJECTS);
    for (i = 0; i < 500; i++) { Ask(root, WM_CTLCOLORSTATIC, label, &text); Ask(root, WM_CTLCOLOREDIT, edit, &text); }
    objectsAfter = GetGuiResources(GetCurrentProcess(), GR_GDIOBJECTS);
    noLeak = objectsAfter == objectsBefore;

    /* Destroyed: each taken window had its own procedure back, and no property, when that procedure heard it. */
    contrastOn = FALSE;
    calls = destroyed;
    DestroyWindow(root);
    released = destroyed == calls + 3 && restoredAtDestroy == 3;
    /* A later GWLP_WNDPROC layer remains in place while its forwarded destroy is handled. */
    root = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, rootClass.lpszClassName, L"chain", WS_POPUP, 0, 0, 100, 100, NULL, NULL, g_module, NULL);
    if (!root) return 95;
    Invoke();
    chain = !lstrcmpW(answer, L"ok");
    upperNext = (WNDPROC)SetWindowLongPtrW(root, GWLP_WNDPROC, (LONG_PTR)Upper);
    calls = destroyed;
    DestroyWindow(root);
    chain = chain && upperNext == PaletteProcedure && upperDestroyed == 1 && upperPreserved == 1 && destroyed == calls + 1;
    DeleteObject(cream);

    printf("{\"scope\":\"synthetic windows and a stand-in for the high contrast query; the host theme is not read or changed; not NSIS, not the installer\","
        "\"loadCallbackRejectedWithoutMutation\":%s,\"wrongThreadDeclinedWithoutMutation\":%s,\"repeatedAttachTakesOnce\":%s,"
        "\"normalDelegates\":%s,\"highContrastUsesSystemColours\":%s,\"normalAgainDelegates\":%s,\"dialogMadeLaterIsTaken\":%s,"
        "\"changeMessagesReachOwnerAndInvalidate\":%s,\"noGdiObjectsMade\":%s,\"ownProcedureBackAtDestroy\":%s,\"disabledUsesGrayText\":%s,\"laterSubclassPreservedAtDestroy\":%s}\n",
        loadRejected ? "true" : "false", wrongThread ? "true" : "false", attachedOnce ? "true" : "false",
        normal ? "true" : "false", contrast ? "true" : "false", normalAgain ? "true" : "false", lateControls ? "true" : "false",
        changes ? "true" : "false", noLeak ? "true" : "false", released ? "true" : "false", disabled ? "true" : "false", chain ? "true" : "false");
    return loadRejected && wrongThread && attachedOnce && normal && contrast && normalAgain && lateControls && changes && noLeak && released && disabled && chain ? 0 : 1;
}
