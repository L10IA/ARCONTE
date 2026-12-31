/*
 * ArconteProgress: an NSIS plug-in that draws a progress bar control with round ends.
 *
 *   ArconteProgress::Attach <control> <bar COLORREF> <track COLORREF> <ground COLORREF> <radius in pixels>
 *   Pop $0   ; "ok" (attached), "left to Windows" (native visuals restored),
 *            ; "native restore incomplete" (native procedure retained, reset partly failed),
 *            ; or a rejection (the control is exactly as it was given).
 *
 * What it is for. Windows draws the filled part of a progress bar as a rectangle. The approved
 * design rounds the end of the filled part as well as the ends of the track. That end moves each
 * time the position changes, so something has to draw each time the position changes; an NSIS
 * script cannot (NSIS runs no script when it moves its bar, and running script from a timer while
 * the sections run would run two pieces of script at once over the state they share).
 *
 * What it does. It takes the place of the window procedure of ONE control, the progress bar given
 * to Attach, and answers three messages itself: WM_PAINT, WM_PRINTCLIENT and WM_ERASEBKGND. Every
 * other message goes to the control's own procedure untouched, so the control keeps its range, its
 * position, its state and what it tells assistive technology. To paint, it ASKS the control for its
 * range and position (PBM_GETRANGE, PBM_GETPOS): it keeps no position of its own and has no clock.
 * After a message that can change the position it asks the control to be painted again.
 *
 * When it steps aside. The control is given back to Windows, for good, the first time any of these
 * is true when it is about to paint: Windows is in high contrast; the control is not in its normal
 * state (error, paused); the control has no position (marquee). Giving back means: the colours the
 * script set are returned to the defaults, the visual style of Windows is put back on the control,
 * and from then on every message, painting included, goes to the control's own procedure. And if a
 * picture cannot be made or copied, painting is returned to Windows as well. A failed copy after
 * BeginPaint is followed by a fresh invalidation before the native procedure paints.
 *
 * What Attach does not do. No files, no registry, no network, no processes, no threads, no hooks, no
 * other window. It allocates one small block per control and frees it when the control is destroyed,
 * where it also puts the control's own procedure back.
 *
 * It stays loaded until the installer ends (it registers the plug-in callback NSIS offers for that),
 * because the control's procedure is code of this library while the control exists. If it cannot
 * register, it attaches nothing.
 *
 * Attach runs on the control's owning thread, from the progress page SHOW callback before the
 * section worker starts. Calls from other threads are rejected without modifying the control
 * or registering a plug-in callback. The state is stored before the window procedure changes.
 *
 *   ArconteProgress::AttachPalette <window>
 *   Pop $0   ; "ok", or why nothing or not everything was taken
 *
 * A second, separate entry. It takes the place of the window procedure of the window given and of
 * every dialog (#32770) inside it, and answers five messages itself, and only while Windows is in
 * high contrast: WM_CTLCOLORDLG, STATIC, BTN, EDIT and LISTBOX, with the user's system colours and
 * a brush that belongs to Windows. Otherwise, and for every other message, the window's own
 * procedure answers, so the colours the script set are exactly as before. After a message that
 * says the colours changed (WM_SYSCOLORCHANGE, WM_SETTINGCHANGE, WM_THEMECHANGED) it asks for the
 * window and what is in it to be painted again; it runs no script and changes no control. It
 * allocates nothing: a property holds the window's own procedure, which is put back when the
 * window is destroyed. Calling it again takes the dialogs made since and leaves the rest alone.
 * Same rules as Attach: the window's own thread only, and nothing is taken if it cannot stay loaded.
 *
 * CheckApplications is independent of the UI. It takes a process snapshot, requests only
 * limited query rights for names shipped with ARCONTE and never closes an application. It waits
 * up to three seconds for ARCONTE to finish closing before it answers busy or unknown.
 *
 * Build: build.ps1 next to this file (MSVC, x86, Unicode; the kind of plug-in NSIS 3 Unicode loads).
 */
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <tlhelp32.h>
#include <commctrl.h>
#include <uxtheme.h>
#include <stdlib.h>

/* The part of the NSIS plug-in interface this library uses (NSIS 3, Contrib/ExDLL/pluginapi.h). */
typedef struct _stack_t { struct _stack_t *next; WCHAR text[1]; } stack_t;
enum NSPIM { NSPIM_UNLOAD, NSPIM_GUIUNLOAD };
typedef UINT_PTR (*NSISPLUGINCALLBACK)(enum NSPIM);
typedef struct {
    void *exec_flags;
    int (__stdcall *ExecuteCodeSegment)(int, HWND);
    void (__stdcall *validate_filename)(LPWSTR);
    int (__stdcall *RegisterPluginCallback)(HMODULE, NSISPLUGINCALLBACK);
} extra_parameters;

typedef struct {
    WNDPROC own;        /* the control's own procedure */
    COLORREF bar, track, ground;
    int radius;
    BOOL givenBack;     /* the control is Windows's again: nothing is painted here any more */
} State;

static HMODULE g_module;
static BOOL g_registered;
static const WCHAR PROPERTY[] = L"ArconteProgressState";

/* Drawn four times larger and averaged down, which is what gives a round edge a smooth outline. */
#define OVER 4

/* Whether Windows is in high contrast now. Asked each time: nothing is remembered. */
static BOOL HighContrast(void)
{
    HIGHCONTRASTW contrast;
    contrast.cbSize = sizeof(contrast);
    contrast.dwFlags = 0;
    contrast.lpszDefaultScheme = NULL;
    return SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(contrast), &contrast, 0) && (contrast.dwFlags & HCF_HIGHCONTRASTON);
}

/* Whether the bar should be Windows's own: the user's colours, a state with a meaning of its own,
   or no position to show. */
static BOOL BelongsToWindows(HWND control, const State *state)
{
    if (HighContrast()) return TRUE;
    if (GetWindowLongPtrW(control, GWL_STYLE) & PBS_MARQUEE) return TRUE;
    if (CallWindowProcW(state->own, control, PBM_GETSTATE, 0, 0) > PBST_NORMAL) return TRUE;
    return FALSE;
}

static BOOL RestoreNative(HWND control, const State *state)
{
    BOOL restored = SetWindowRgn(control, NULL, FALSE) != 0;
    CallWindowProcW(state->own, control, PBM_SETBARCOLOR, 0, (LPARAM)CLR_DEFAULT);
    CallWindowProcW(state->own, control, PBM_SETBKCOLOR, 0, (LPARAM)CLR_DEFAULT);
    if (FAILED(SetWindowTheme(control, NULL, NULL))) restored = FALSE;
    InvalidateRect(control, NULL, TRUE);
    return restored;
}

static void GiveBack(HWND control, State *state)
{
    if (state->givenBack) return;
    state->givenBack = TRUE;
    RestoreNative(control, state);
}

/* These DCs belong only to this painting and are destroyed before their objects are deleted. */
static BOOL SelectChecked(HDC dc, HGDIOBJ object)
{
    HGDIOBJ old = SelectObject(dc, object);
    return old && old != HGDI_ERROR;
}

/* The picture of the control as it is now, or NULL if it could not be made. */
static HBITMAP Compose(HWND control, const State *state, int *widthOut, int *heightOut)
{
    RECT client;
    int width, height, low, high, position, filled, round;
    HDC screen, large = NULL, small = NULL;
    HBITMAP largeBitmap = NULL, smallBitmap = NULL, result = NULL;
    HBRUSH trackBrush = NULL, barBrush = NULL, groundBrush = NULL;
    HRGN shape = NULL;

    if (!GetClientRect(control, &client)) return NULL;
    width = client.right;
    height = client.bottom;
    if (width <= 0 || height <= 0 || width > 16384 || height > 4096) return NULL;

    /* The control's own range and position: asked of its own procedure. */
    low = (int)CallWindowProcW(state->own, control, PBM_GETRANGE, TRUE, 0);
    high = (int)CallWindowProcW(state->own, control, PBM_GETRANGE, FALSE, 0);
    position = (int)CallWindowProcW(state->own, control, PBM_GETPOS, 0, 0);
    filled = 0;
    if (high > low) {
        if (position < low) position = low;
        if (position > high) position = high;
        filled = MulDiv(position - low, width, high - low);
    }
    round = state->radius * 2 * OVER;

    screen = GetDC(NULL);
    if (!screen) return NULL;
    large = CreateCompatibleDC(screen);
    small = CreateCompatibleDC(screen);
    largeBitmap = CreateCompatibleBitmap(screen, width * OVER, height * OVER);
    smallBitmap = CreateCompatibleBitmap(screen, width, height);
    ReleaseDC(NULL, screen);
    groundBrush = CreateSolidBrush(state->ground);
    trackBrush = CreateSolidBrush(state->track);
    barBrush = CreateSolidBrush(state->bar);
    shape = CreateRoundRectRgn(0, 0, width * OVER + 1, height * OVER + 1, round, round);

    if (!(large && small && largeBitmap && smallBitmap && groundBrush && trackBrush && barBrush && shape)) goto cleanup;
    if (!SelectChecked(large, largeBitmap) || !SelectChecked(small, smallBitmap) ||
        !SelectChecked(large, GetStockObject(NULL_PEN))) goto cleanup;

    client.right = width * OVER;
    client.bottom = height * OVER;
    if (!FillRect(large, &client, groundBrush) || !SelectChecked(large, trackBrush) ||
        !RoundRect(large, 0, 0, width * OVER + 1, height * OVER + 1, round, round)) goto cleanup;
    if (filled > 0) {
        if (SelectClipRgn(large, shape) == ERROR || !SelectChecked(large, barBrush) ||
            !RoundRect(large, -round, 0, filled * OVER + 1, height * OVER + 1, round, round) ||
            SelectClipRgn(large, NULL) == ERROR) goto cleanup;
    }
    if (!SetStretchBltMode(small, HALFTONE) || !SetBrushOrgEx(small, 0, 0, NULL) ||
        !StretchBlt(small, 0, 0, width, height, large, 0, 0, width * OVER, height * OVER, SRCCOPY)) goto cleanup;
    result = smallBitmap;
    smallBitmap = NULL;
    *widthOut = width;
    *heightOut = height;

cleanup:
    /* Deleting the private DCs first releases every selection, including on an early failure. */
    if (large) DeleteDC(large);
    if (small) DeleteDC(small);
    if (shape) DeleteObject(shape);
    if (groundBrush) DeleteObject(groundBrush);
    if (trackBrush) DeleteObject(trackBrush);
    if (barBrush) DeleteObject(barBrush);
    if (largeBitmap) DeleteObject(largeBitmap);
    if (smallBitmap) DeleteObject(smallBitmap);
    return result;
}

/* Puts the picture on a device context. FALSE if it could not. */
static BOOL Put(HDC target, HBITMAP picture, int width, int height)
{
    HDC memory = CreateCompatibleDC(target);
    BOOL done;
    if (!memory) return FALSE;
    done = SelectChecked(memory, picture) && BitBlt(target, 0, 0, width, height, memory, 0, 0, SRCCOPY);
    DeleteDC(memory);
    return done;
}

static LRESULT CALLBACK Procedure(HWND control, UINT message, WPARAM wParam, LPARAM lParam)
{
    State *state = (State *)GetPropW(control, PROPERTY);
    WNDPROC own;
    LRESULT result;
    HBITMAP picture;
    BOOL painted;
    int width = 0, height = 0;

    if (!state) return DefWindowProcW(control, message, wParam, lParam);
    own = state->own;
    switch (message) {
    case WM_ERASEBKGND:
    case WM_PAINT:
    case WM_PRINTCLIENT:
        if (!state->givenBack && BelongsToWindows(control, state)) GiveBack(control, state);
        if (state->givenBack) break;
        if (message == WM_ERASEBKGND) return 1;
        /* The picture first: if it cannot be made, this painting is the control's own. */
        picture = Compose(control, state, &width, &height);
        if (!picture) { GiveBack(control, state); break; }
        painted = FALSE;
        if (message == WM_PAINT) {
            PAINTSTRUCT paint;
            HDC dc = BeginPaint(control, &paint);
            if (dc) painted = Put(dc, picture, width, height);
            if (!EndPaint(control, &paint)) painted = FALSE;
        } else {
            painted = Put((HDC)wParam, picture, width, height);
        }
        DeleteObject(picture);
        if (painted) return 0;
        /* EndPaint validated the old update region. GiveBack invalidates it again, so the
           native WM_PAINT below receives a real region and can recover the visible bar. */
        GiveBack(control, state);
        break;
    /* What can change the position or the range: the control does it, without painting, and is
       then asked to be painted again. */
    case PBM_SETPOS:
    case PBM_DELTAPOS:
    case PBM_STEPIT:
    case PBM_SETRANGE:
    case PBM_SETRANGE32:
        if (state->givenBack) break;
        CallWindowProcW(own, control, WM_SETREDRAW, FALSE, 0);
        result = CallWindowProcW(own, control, message, wParam, lParam);
        CallWindowProcW(own, control, WM_SETREDRAW, TRUE, 0);
        InvalidateRect(control, NULL, FALSE);
        return result;
    /* A change of state or of style may be the moment to step aside: seen at the next painting. */
    case PBM_SETSTATE:
    case PBM_SETMARQUEE:
    case WM_STYLECHANGED:
    case WM_SYSCOLORCHANGE:
    case WM_SETTINGCHANGE:
        result = CallWindowProcW(own, control, message, wParam, lParam);
        InvalidateRect(control, NULL, FALSE);
        return result;
    case WM_NCDESTROY:
        /* The control is going: its own procedure back in its place, and the block freed. */
        RemovePropW(control, PROPERTY);
        SetWindowLongPtrW(control, GWLP_WNDPROC, (LONG_PTR)own);
        HeapFree(GetProcessHeap(), 0, state);
        return CallWindowProcW(own, control, message, wParam, lParam);
    }
    return CallWindowProcW(own, control, message, wParam, lParam);
}

/* NSIS calls this when it is about to let go of the library. Nothing to do: by then the windows
   are gone. Having registered it is what keeps the library loaded until then. */
static UINT_PTR PluginCallback(enum NSPIM message)
{
    (void)message;
    return 0;
}

static BOOL Pop(stack_t **top, WCHAR *text, int size)
{
    stack_t *item;
    if (!top || !*top) return FALSE;
    item = *top;
    lstrcpynW(text, item->text, size);
    *top = item->next;
    GlobalFree((HGLOBAL)item);
    return TRUE;
}

static void Push(stack_t **top, const WCHAR *text, int size)
{
    stack_t *item;
    if (!top) return;
    item = (stack_t *)GlobalAlloc(GPTR, sizeof(stack_t) + size * sizeof(WCHAR));
    if (!item) return;
    lstrcpynW(item->text, text, size);
    item->next = *top;
    *top = item;
}

__declspec(dllexport) void __cdecl Attach(HWND parent, int size, WCHAR *variables, stack_t **top, extra_parameters *extra)
{
    WCHAR text[5][64];
    WCHAR className[64];
    HWND control;
    State *state;
    int i;
    (void)parent;
    (void)variables;

    for (i = 0; i < 5; i++) {
        if (!Pop(top, text[i], 64)) { Push(top, L"arguments", size); return; }
    }
    control = (HWND)(UINT_PTR)wcstoul(text[0], NULL, 0);
    if (!control || !IsWindow(control)) { Push(top, L"no control", size); return; }
    /* Subclassing and the direct calls to the original procedure belong to the
       window's thread. Decline before registering the callback or changing anything. */
    if (GetWindowThreadProcessId(control, NULL) != GetCurrentThreadId()) {
        Push(top, L"wrong thread", size);
        return;
    }
    /* Loaded until the installer ends: without this NSIS unloads the library when this call returns. */
    if (!g_registered) {
        if (!extra || !extra->RegisterPluginCallback || extra->RegisterPluginCallback(g_module, PluginCallback) < 0) { Push(top, L"cannot stay loaded", size); return; }
        g_registered = TRUE;
    }
    if (!GetClassNameW(control, className, 64) || lstrcmpiW(className, PROGRESS_CLASSW) != 0) { Push(top, L"not a progress bar", size); return; }
    if (GetPropW(control, PROPERTY)) { Push(top, L"ok", size); return; }

    state = (State *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(State));
    if (!state) { Push(top, L"memory", size); return; }
    state->bar = (COLORREF)wcstoul(text[1], NULL, 0);
    state->track = (COLORREF)wcstoul(text[2], NULL, 0);
    state->ground = (COLORREF)wcstoul(text[3], NULL, 0);
    state->radius = (int)wcstoul(text[4], NULL, 0);
    if (state->radius < 0 || state->radius > 4096) state->radius = 0;
    state->own = (WNDPROC)GetWindowLongPtrW(control, GWLP_WNDPROC);
    if (!state->own) { HeapFree(GetProcessHeap(), 0, state); Push(top, L"cannot attach", size); return; }
    /* The script already styled this control. Before leaving it to Windows, undo that
       visual setup without changing its values or installing a procedure/property. */
    if (BelongsToWindows(control, state)) {
        BOOL restored = RestoreNative(control, state);
        HeapFree(GetProcessHeap(), 0, state);
        Push(top, restored ? L"left to Windows" : L"native restore incomplete", size);
        return;
    }
    /* The block first, then the pointer; and the pointer is checked. If it did not change, the
       control is left exactly as it was. */
    if (!SetPropW(control, PROPERTY, (HANDLE)state)) { HeapFree(GetProcessHeap(), 0, state); Push(top, L"cannot attach", size); return; }
    SetLastError(0);
    if ((!SetWindowLongPtrW(control, GWLP_WNDPROC, (LONG_PTR)Procedure) && GetLastError() != 0)
        || (WNDPROC)GetWindowLongPtrW(control, GWLP_WNDPROC) != Procedure) {
        if ((WNDPROC)GetWindowLongPtrW(control, GWLP_WNDPROC) == Procedure) SetWindowLongPtrW(control, GWLP_WNDPROC, (LONG_PTR)state->own);
        RemovePropW(control, PROPERTY);
        HeapFree(GetProcessHeap(), 0, state);
        Push(top, L"cannot attach", size);
        return;
    }
    /* The shape the script gave the control is no longer needed: the corners are painted here. */
    SetWindowRgn(control, NULL, FALSE);
    InvalidateRect(control, NULL, FALSE);
    Push(top, L"ok", size);
}

/* ---- the user's colours in high contrast ---- */

static const WCHAR PALETTE_PROPERTY[] = L"ArcontePaletteOwn";

static LRESULT CALLBACK PaletteProcedure(HWND window, UINT message, WPARAM wParam, LPARAM lParam)
{
    WNDPROC own = (WNDPROC)(UINT_PTR)GetPropW(window, PALETTE_PROPERTY);
    LRESULT result;
    int text, ground;

    if (!own) return DefWindowProcW(window, message, wParam, lParam);
    switch (message) {
    case WM_CTLCOLORDLG:
    case WM_CTLCOLORSTATIC:
    case WM_CTLCOLORBTN:
    case WM_CTLCOLOREDIT:
    case WM_CTLCOLORLISTBOX:
        /* Not in high contrast: the window's own answer, whatever it is. */
        if (!HighContrast()) break;
        if (message == WM_CTLCOLORBTN) {
            text = COLOR_BTNTEXT;
            ground = COLOR_3DFACE;
        } else {
            text = COLOR_WINDOWTEXT;
            ground = COLOR_WINDOW;
        }
        if (lParam && !IsWindowEnabled((HWND)lParam)) text = COLOR_GRAYTEXT;
        SetTextColor((HDC)wParam, GetSysColor(text));
        SetBkColor((HDC)wParam, GetSysColor(ground));
        SetBkMode((HDC)wParam, OPAQUE);
        /* A brush of Windows's own: never deleted here. */
        return (LRESULT)GetSysColorBrush(ground);
    case WM_SYSCOLORCHANGE:
    case WM_SETTINGCHANGE:
    case WM_THEMECHANGED:
        /* The window hears it first, unchanged; then it and what is in it are painted again. */
        result = CallWindowProcW(own, window, message, wParam, lParam);
        RedrawWindow(window, NULL, NULL, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN);
        return result;
    case WM_NCDESTROY:
        /* The window is going: its own procedure back in its place. Nothing to free. */
        RemovePropW(window, PALETTE_PROPERTY);
        /* A later subclass can still be on the call stack. Do not replace its slot. */
        if ((WNDPROC)GetWindowLongPtrW(window, GWLP_WNDPROC) == PaletteProcedure)
            SetWindowLongPtrW(window, GWLP_WNDPROC, (LONG_PTR)own);
        return CallWindowProcW(own, window, message, wParam, lParam);
    }
    return CallWindowProcW(own, window, message, wParam, lParam);
}

/* Takes one window, once. TRUE if it is taken now or already was. On failure it is as it was. */
static BOOL TakePalette(HWND window)
{
    WNDPROC own;
    if (GetPropW(window, PALETTE_PROPERTY)) return TRUE;
    own = (WNDPROC)GetWindowLongPtrW(window, GWLP_WNDPROC);
    if (!own || own == PaletteProcedure) return FALSE;
    /* The property first, then the pointer; and the pointer is checked. */
    if (!SetPropW(window, PALETTE_PROPERTY, (HANDLE)(UINT_PTR)own)) return FALSE;
    SetLastError(0);
    if ((!SetWindowLongPtrW(window, GWLP_WNDPROC, (LONG_PTR)PaletteProcedure) && GetLastError() != 0)
        || (WNDPROC)GetWindowLongPtrW(window, GWLP_WNDPROC) != PaletteProcedure) {
        if ((WNDPROC)GetWindowLongPtrW(window, GWLP_WNDPROC) == PaletteProcedure) SetWindowLongPtrW(window, GWLP_WNDPROC, (LONG_PTR)own);
        RemovePropW(window, PALETTE_PROPERTY);
        return FALSE;
    }
    return TRUE;
}

/* Every dialog inside the window, of this thread. Other windows are not touched. */
static BOOL CALLBACK TakeDialog(HWND child, LPARAM all)
{
    WCHAR className[16];
    if (GetClassNameW(child, className, 16) && lstrcmpW(className, L"#32770") == 0) {
        if (GetWindowThreadProcessId(child, NULL) != GetCurrentThreadId() || !TakePalette(child)) *(BOOL *)all = FALSE;
    }
    return TRUE;
}

__declspec(dllexport) void __cdecl AttachPalette(HWND parent, int size, WCHAR *variables, stack_t **top, extra_parameters *extra)
{
    WCHAR text[64];
    HWND window;
    BOOL all = TRUE;
    (void)parent;
    (void)variables;

    if (!Pop(top, text, 64)) { Push(top, L"arguments", size); return; }
    window = (HWND)(UINT_PTR)wcstoul(text, NULL, 0);
    if (!window || !IsWindow(window)) { Push(top, L"no window", size); return; }
    /* As in Attach: the window's own thread, and decline before changing anything. */
    if (GetWindowThreadProcessId(window, NULL) != GetCurrentThreadId()) {
        Push(top, L"wrong thread", size);
        return;
    }
    if (!g_registered) {
        if (!extra || !extra->RegisterPluginCallback || extra->RegisterPluginCallback(g_module, PluginCallback) < 0) { Push(top, L"cannot stay loaded", size); return; }
        g_registered = TRUE;
    }
    if (!TakePalette(window)) { Push(top, L"cannot attach", size); return; }
    EnumChildWindows(window, TakeDialog, (LPARAM)&all);
    Push(top, all ? L"ok" : L"partial", size);
}

/* ---- Setup and uninstall: replace the template's shell/PowerShell process check. ----
   Examine full paths, never a folder prefix or a name alone. Do not follow a path
   supplied by another process or open its files. The separate file sharing and
   reparse-point checks still run before we move any installed file. */
static const WCHAR *const Images[] = {
    L"\\ARCONTE.exe", L"\\resources\\arconte-bar\\ArconteBar.exe",
    L"\\resources\\arconte-mcp\\ArconteMcp.exe", L"\\resources\\elevate.exe"
};

enum Inspection { NotRunning, Running, Indeterminate };
/* An update starts Setup while ARCONTE is still closing its processes. */
#define CLOSING_WAIT_MS 3000
#define CLOSING_POLL_MS 100
#define IMAGE_CAPACITY 32768
typedef struct {
    WCHAR destination[IMAGE_CAPACITY], previous[IMAGE_CAPACITY], image[IMAGE_CAPACITY];
} InspectionPaths;

static BOOL PrepareDirectory(const WCHAR *input, WCHAR *directory)
{
    DWORD n;
    if (!input[0]) return FALSE;
    if (!(input[1] == L':' && input[2] == L'\\') && !(input[0] == L'\\' && input[1] == L'\\')) return FALSE;
    n = GetFullPathNameW(input, IMAGE_CAPACITY, directory, NULL);
    if (!n || n >= IMAGE_CAPACITY) return FALSE;
    while (n && directory[n - 1] == L'\\') directory[--n] = 0;
    return n != 0;
}

static BOOL ImageMatches(const WCHAR *directory, const WCHAR *relative, const WCHAR *image)
{
    int n = lstrlenW(directory);
    return n && lstrlenW(image) > n &&
        CompareStringOrdinal(directory, n, image, n, TRUE) == CSTR_EQUAL &&
        CompareStringOrdinal(image + n, -1, relative, -1, TRUE) == CSTR_EQUAL;
}

/* A process that ended after the snapshot is not running. Any other refusal stays unknown. */
static BOOL HasEnded(HANDLE process)
{
    DWORD code;
    return GetExitCodeProcess(process, &code) && code != STILL_ACTIVE;
}

static enum Inspection InspectEntry(const PROCESSENTRY32W *entry, InspectionPaths *paths)
{
    size_t i;
    for (i = 0; i < ARRAYSIZE(Images); ++i) {
        const WCHAR *name = wcsrchr(Images[i], L'\\') + 1;
        DWORD length = IMAGE_CAPACITY;
        HANDLE process;
        BOOL queried, ended;
        if (CompareStringOrdinal(name, -1, entry->szExeFile, -1, TRUE) != CSTR_EQUAL) continue;
        process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, entry->th32ProcessID);
        if (!process) return GetLastError() == ERROR_INVALID_PARAMETER ? NotRunning : Indeterminate;
        queried = QueryFullProcessImageNameW(process, 0, paths->image, &length);
        ended = !queried && HasEnded(process);
        CloseHandle(process);
        if (ended) return NotRunning;
        if (!queried || !length || length >= IMAGE_CAPACITY) return Indeterminate;
        if (ImageMatches(paths->destination, Images[i], paths->image) ||
            ImageMatches(paths->previous, Images[i], paths->image)) return Running;
    }
    return NotRunning;
}

static enum Inspection InspectApplications(InspectionPaths *paths)
{
    PROCESSENTRY32W entry = {0};
    enum Inspection result = Indeterminate;
    HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot == INVALID_HANDLE_VALUE) return Indeterminate;
    entry.dwSize = sizeof(entry);
    if (Process32FirstW(snapshot, &entry)) {
        do {
            result = InspectEntry(&entry, paths);
            if (result != NotRunning) break;
        } while (Process32NextW(snapshot, &entry));
        if (result == NotRunning && GetLastError() != ERROR_NO_MORE_FILES) result = Indeterminate;
    }
    CloseHandle(snapshot);
    return result;
}

static enum Inspection InspectUntilClosed(InspectionPaths *paths)
{
    DWORD waited = 0;
    enum Inspection result = InspectApplications(paths);
    while (result != NotRunning && waited < CLOSING_WAIT_MS) {
        Sleep(CLOSING_POLL_MS);
        waited += CLOSING_POLL_MS;
        result = InspectApplications(paths);
    }
    return result;
}

/* Reuse the first input slot as the reply. A failure to allocate storage for
   the inspection must never pop a caller's register as a successful result. */
__declspec(dllexport) void __cdecl CheckApplications(HWND parent, int size, WCHAR *variables, stack_t **top, extra_parameters *extra)
{
    enum Inspection result = Indeterminate;
    InspectionPaths *paths;
    stack_t *destination, *previous;
    (void)parent;
    (void)variables;
    (void)extra;
    if (!top || !(destination = *top)) return;
    if ((previous = destination->next) != NULL) {
        paths = (InspectionPaths *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(*paths));
        if (paths) {
            if (PrepareDirectory(destination->text, paths->destination) &&
                (!previous->text[0] || PrepareDirectory(previous->text, paths->previous)))
                result = InspectUntilClosed(paths);
            HeapFree(GetProcessHeap(), 0, paths);
        }
        destination->next = previous->next;
        GlobalFree((HGLOBAL)previous);
    }
    lstrcpynW(destination->text, result == NotRunning ? L"clear" : result == Running ? L"busy" : L"unknown", size);
}

BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID reserved)
{
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        g_module = instance;
        DisableThreadLibraryCalls(instance);
    }
    return TRUE;
}
