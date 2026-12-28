/* Private synthetic test. The production source has no fault switches.
   Build with a byte-for-byte source copy named under-test.c beside this file. */
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <commctrl.h>
#include <stdio.h>

enum Fault { QA_NONE, QA_BITMAP, QA_SELECT, QA_FILL, QA_ROUND, QA_CLIP, QA_STRETCHMODE, QA_BRUSHORG, QA_STRETCH, QA_PUTDC, QA_PUTSELECT, QA_BLIT, QA_BEGIN, QA_END };
static enum Fault fault;
static int hit, dcCalls, nativePaints, validNativeRegions, nativePrints;
static BOOL warming;
static WNDPROC nativeProcedure;
static BOOL Fail(enum Fault wanted) { if (fault == wanted && !hit) { hit = 1; return TRUE; } return FALSE; }
static HBITMAP WINAPI TestBitmap(HDC dc, int w, int h) { return Fail(QA_BITMAP) ? NULL : CreateCompatibleBitmap(dc, w, h); }
static HDC WINAPI TestDC(HDC dc) { dcCalls++; return dcCalls == 3 && Fail(QA_PUTDC) ? NULL : CreateCompatibleDC(dc); }
static HGDIOBJ WINAPI TestSelect(HDC dc, HGDIOBJ object) { return Fail(QA_SELECT) || (dcCalls == 3 && Fail(QA_PUTSELECT)) ? NULL : SelectObject(dc, object); }
static int WINAPI TestFill(HDC dc, const RECT *r, HBRUSH b) { return Fail(QA_FILL) ? 0 : FillRect(dc, r, b); }
static BOOL WINAPI TestRound(HDC dc, int l, int t, int r, int b, int w, int h) { return Fail(QA_ROUND) ? FALSE : RoundRect(dc,l,t,r,b,w,h); }
static int WINAPI TestClip(HDC dc, HRGN r) { return Fail(QA_CLIP) ? ERROR : SelectClipRgn(dc,r); }
static int WINAPI TestMode(HDC dc, int mode) { return Fail(QA_STRETCHMODE) ? 0 : SetStretchBltMode(dc,mode); }
static BOOL WINAPI TestOrg(HDC dc, int x, int y, LPPOINT p) { return Fail(QA_BRUSHORG) ? FALSE : SetBrushOrgEx(dc,x,y,p); }
static BOOL WINAPI TestStretch(HDC a,int x,int y,int w,int h,HDC b,int sx,int sy,int sw,int sh,DWORD op) { return Fail(QA_STRETCH) ? FALSE : StretchBlt(a,x,y,w,h,b,sx,sy,sw,sh,op); }
static BOOL WINAPI TestBlit(HDC a,int x,int y,int w,int h,HDC b,int sx,int sy,DWORD op) { return Fail(QA_BLIT) ? FALSE : BitBlt(a,x,y,w,h,b,sx,sy,op); }
static HDC WINAPI TestBegin(HWND h, LPPAINTSTRUCT p) { HDC dc = BeginPaint(h,p); return Fail(QA_BEGIN) ? NULL : dc; }
static BOOL WINAPI TestEnd(HWND h, const PAINTSTRUCT *p) { BOOL ok=EndPaint(h,p); return Fail(QA_END) ? FALSE : ok; }

#define CreateCompatibleBitmap TestBitmap
#define CreateCompatibleDC TestDC
#define SelectObject TestSelect
#define FillRect TestFill
#define RoundRect TestRound
#define SelectClipRgn TestClip
#define SetStretchBltMode TestMode
#define SetBrushOrgEx TestOrg
#define StretchBlt TestStretch
#define BitBlt TestBlit
#define BeginPaint TestBegin
#define EndPaint TestEnd
#include "under-test.c"
#undef CreateCompatibleBitmap
#undef CreateCompatibleDC
#undef SelectObject
#undef FillRect
#undef RoundRect
#undef SelectClipRgn
#undef SetStretchBltMode
#undef SetBrushOrgEx
#undef StretchBlt
#undef BitBlt
#undef BeginPaint
#undef EndPaint

static LRESULT CALLBACK Spy(HWND h, UINT msg, WPARAM w, LPARAM l)
{
    if (msg == WM_PAINT) { nativePaints++; if (GetUpdateRect(h,NULL,FALSE)) validNativeRegions++; }
    if (msg == WM_PRINTCLIENT) nativePrints++;
    return CallWindowProcW(nativeProcedure,h,msg,w,l);
}
static int __stdcall RegisterForTest(HMODULE module, NSISPLUGINCALLBACK cb) { (void)module; (void)cb; return 0; }

static int Run(HWND parent, enum Fault mode, const char *name, BOOL printClient)
{
    HWND bar;
    stack_t *stack=NULL;
    extra_parameters extra={0};
    WCHAR handleText[32], answer[64];
    HDC screen=NULL, memory=NULL;
    HBITMAP bitmap=NULL;
    int passed, position;
    DWORD objectsBefore, objectsAfter;
    fault=QA_NONE; hit=0; dcCalls=0;
    objectsBefore=GetGuiResources(GetCurrentProcess(),GR_GDIOBJECTS);
    bar=CreateWindowExW(0,PROGRESS_CLASSW,L"",WS_CHILD|WS_VISIBLE|PBS_SMOOTH,0,0,240,18,parent,NULL,GetModuleHandleW(NULL),NULL);
    if (!bar) return 1;
    SendMessageW(bar,PBM_SETRANGE32,0,100);
    SendMessageW(bar,PBM_SETPOS,42,0);
    nativeProcedure=(WNDPROC)SetWindowLongPtrW(bar,GWLP_WNDPROC,(LONG_PTR)Spy);
    extra.RegisterPluginCallback=RegisterForTest;
    wsprintfW(handleText,L"%u",(unsigned int)(UINT_PTR)bar);
    Push(&stack,L"6",1024); Push(&stack,L"0x00FFFFFF",1024);
    Push(&stack,L"0x00CFE1EE",1024); Push(&stack,L"0x001D61C7",1024); Push(&stack,handleText,1024);
    Attach(parent,1024,NULL,&stack,&extra);
    answer[0]=0; Pop(&stack,answer,64);
    if (lstrcmpW(answer,L"ok")) { DestroyWindow(bar); return 1; }
    nativePaints=validNativeRegions=nativePrints=0;
    dcCalls=0; fault=mode;
    if (printClient) {
        screen=GetDC(NULL); memory=CreateCompatibleDC(screen); bitmap=CreateCompatibleBitmap(screen,240,18);
        SelectObject(memory,bitmap);
        SendMessageW(bar,WM_PRINTCLIENT,(WPARAM)memory,PRF_CLIENT);
    } else {
        InvalidateRect(bar,NULL,TRUE);
        SendMessageW(bar,WM_PAINT,0,0);
    }
    fault=QA_NONE;
    position=(int)SendMessageW(bar,PBM_GETPOS,0,0);
    passed = position == 42 && (mode == QA_NONE ? !hit && !nativePaints && !nativePrints :
        hit && (printClient ? nativePrints > 0 : nativePaints > 0 && validNativeRegions == nativePaints));
    if (memory) DeleteDC(memory);
    if (bitmap) DeleteObject(bitmap);
    if (screen) ReleaseDC(NULL,screen);
    DestroyWindow(bar);
    objectsAfter=GetGuiResources(GetCurrentProcess(),GR_GDIOBJECTS);
    if (objectsAfter != objectsBefore) passed=0;
    if (!warming) printf("{\"name\":\"%s\",\"passed\":%s,\"faultHit\":%d,\"nativePaints\":%d,\"validNativeRegions\":%d,\"nativePrints\":%d,\"position\":%d,\"gdiDelta\":%ld}",name,passed?"true":"false",hit,nativePaints,validNativeRegions,nativePrints,position,(long)objectsAfter-(long)objectsBefore);
    return !passed;
}

int main(void)
{
    INITCOMMONCONTROLSEX controls={sizeof(controls),ICC_PROGRESS_CLASS};
    const char *names[]={"normal","compose-bitmap","compose-select","compose-fill","compose-round","compose-clip","compose-stretch-mode","compose-brush-origin","compose-stretch","put-dc","put-select","put-blit","begin-paint","end-paint"};
    HWND parent;
    int i, failed=0;
    InitCommonControlsEx(&controls);
    g_module=GetModuleHandleW(NULL);
    parent=CreateWindowExW(WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE,L"STATIC",L"ARCONTE private GDI test",WS_POPUP,100,100,300,100,NULL,NULL,g_module,NULL);
    if (!parent) return 99;
    ShowWindow(parent,SW_SHOWNOACTIVATE);
    /* Warm the Windows theme/GDI caches before measuring leaks in individual cases. */
    warming=TRUE; Run(parent,QA_NONE,"warmup",FALSE); warming=FALSE;
    printf("{\"scope\":\"synthetic no-activate control; not installed product or NSIS lifetime proof\",\"cases\":[");
    for (i=QA_NONE;i<=QA_END;i++) { if(i) printf(","); failed+=Run(parent,(enum Fault)i,names[i],FALSE); }
    printf(","); failed+=Run(parent,QA_BLIT,"print-client-blit",TRUE);
    printf("],\"failed\":%d}\n",failed);
    DestroyWindow(parent);
    return failed ? 1 : 0;
}
