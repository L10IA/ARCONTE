/* Initial Windows-owned progress states, with a synthetic HC query. No host
   settings change, no NSIS or real high-contrast painting acceptance. */
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <commctrl.h>
#include <uxtheme.h>
#include <stdio.h>
#pragma comment(linker, "/manifestdependency:\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='x86' publicKeyToken='6595b64144ccf1df' language='*'\"")
static int caseNumber;
static BOOL contrastOn;
static int restoreFault;
static HRESULT WINAPI TestTheme(HWND h, LPCWSTR app, LPCWSTR id)
{ if(restoreFault==1 && !app && !id) return E_FAIL; return SetWindowTheme(h,app,id); }
static int WINAPI TestRegion(HWND h, HRGN region, BOOL redraw)
{ if(restoreFault==2 && !region) { SetLastError(ERROR_ACCESS_DENIED); return 0; } return SetWindowRgn(h,region,redraw); }
static BOOL WINAPI TestParameters(UINT action, UINT size, PVOID data, UINT flags)
{
    if (action == SPI_GETHIGHCONTRAST) { ((HIGHCONTRASTW *)data)->dwFlags = contrastOn ? HCF_HIGHCONTRASTON : 0; return TRUE; }
    return SystemParametersInfoW(action, size, data, flags);
}
#define SystemParametersInfoW TestParameters
#define SetWindowTheme TestTheme
#define SetWindowRgn TestRegion
#include "under-test.c"
#undef SystemParametersInfoW
#undef SetWindowTheme
#undef SetWindowRgn
static int registerAnswer;
static int __stdcall RegisterForTest(HMODULE module, NSISPLUGINCALLBACK cb)
{ (void)module; (void)cb; return registerAnswer; }
static BOOL Run(BOOL hc, int state, BOOL marquee, BOOL reject, int fault)
{
    HWND bar;
    WNDPROC original;
    HRGN region, query;
    stack_t *stack = NULL;
    extra_parameters extra = {0};
    WCHAR handle[32], answer[64], sentinel[32];
    LONG_PTR style;
    LRESULT positionBefore;
    BOOL passed;
    const COLORREF barColour = RGB(188,93,22), background = RGB(243,229,206);
    contrastOn = hc; restoreFault=fault; g_registered = FALSE; registerAnswer = reject ? -1 : 0;
    bar = CreateWindowExW(0, PROGRESS_CLASSW, L"", WS_POPUP | (marquee ? PBS_MARQUEE : 0), 0,0,240,18,NULL,NULL,g_module,NULL);
    if (!bar) return FALSE;
    SetWindowTheme(bar, L" ", L" ");
    SendMessageW(bar, PBM_SETRANGE32, 10, 90);
    if(!marquee) SendMessageW(bar, PBM_SETPOS, 42, 0);
    SendMessageW(bar, PBM_SETSTEP, 7, 0);
    SendMessageW(bar, PBM_SETSTATE, state, 0);
    SendMessageW(bar, PBM_SETBARCOLOR, 0, barColour);
    SendMessageW(bar, PBM_SETBKCOLOR, 0, background);
    region = CreateRoundRectRgn(0,0,240,18,12,12);
    if (!region || !SetWindowRgn(bar, region, FALSE)) { if(region) DeleteObject(region); DestroyWindow(bar); return FALSE; }
    original = (WNDPROC)GetWindowLongPtrW(bar,GWLP_WNDPROC);
    style = GetWindowLongPtrW(bar,GWL_STYLE);
    positionBefore=SendMessageW(bar,PBM_GETPOS,0,0);
    extra.RegisterPluginCallback = RegisterForTest;
    wsprintfW(handle,L"%u",(unsigned int)(UINT_PTR)bar);
    Push(&stack,L"sentinel",1024);
    Push(&stack,L"6",1024); Push(&stack,L"0x00FFFFFF",1024);
    Push(&stack,L"0x00CFE1EE",1024); Push(&stack,L"0x001D61C7",1024); Push(&stack,handle,1024);
    Attach(NULL,1024,NULL,&stack,&extra);
    answer[0]=0; sentinel[0]=0;
    Pop(&stack,answer,64); Pop(&stack,sentinel,32);
    query = CreateRectRgn(0,0,0,0);
    passed = query && !stack && !lstrcmpW(sentinel,L"sentinel") &&
        !lstrcmpW(answer,reject ? L"cannot stay loaded" : fault ? L"native restore incomplete" : L"left to Windows") &&
        !GetPropW(bar,PROPERTY) && (WNDPROC)GetWindowLongPtrW(bar,GWLP_WNDPROC)==original &&
        GetWindowLongPtrW(bar,GWL_STYLE)==style &&
        (marquee || positionBefore==42) && SendMessageW(bar,PBM_GETPOS,0,0)==positionBefore && SendMessageW(bar,PBM_GETRANGE,1,0)==10 &&
        SendMessageW(bar,PBM_GETRANGE,0,0)==90 && SendMessageW(bar,PBM_GETSTATE,0,0)==state &&
        SendMessageW(bar,PBM_GETSTEP,0,0)==7 &&
        (COLORREF)SendMessageW(bar,PBM_GETBARCOLOR,0,0)==(reject ? barColour : CLR_DEFAULT) &&
        (COLORREF)SendMessageW(bar,PBM_GETBKCOLOR,0,0)==(reject ? background : CLR_DEFAULT) &&
        ((reject || fault==2) ? GetWindowRgn(bar,query)!=ERROR : GetWindowRgn(bar,query)==ERROR);
    printf("%s{\"answer\":\"%ls\",\"hc\":%d,\"requestedState\":%d,\"marquee\":%d,\"reject\":%d,\"restoreFault\":%d,\"positionBefore\":%ld,\"position\":%ld,\"low\":%ld,\"high\":%ld,\"state\":%ld,\"step\":%ld,\"barColour\":%lu,\"background\":%lu,\"region\":%d,\"styleUnchanged\":%d,\"passed\":%s}",
        caseNumber++ ? "," : "",answer,hc,state,marquee,reject,fault,(long)positionBefore,
        (long)SendMessageW(bar,PBM_GETPOS,0,0),(long)SendMessageW(bar,PBM_GETRANGE,1,0),(long)SendMessageW(bar,PBM_GETRANGE,0,0),
        (long)SendMessageW(bar,PBM_GETSTATE,0,0),(long)SendMessageW(bar,PBM_GETSTEP,0,0),
        (unsigned long)SendMessageW(bar,PBM_GETBARCOLOR,0,0),(unsigned long)SendMessageW(bar,PBM_GETBKCOLOR,0,0),
        query ? GetWindowRgn(bar,query) : -1,GetWindowLongPtrW(bar,GWL_STYLE)==style,passed?"true":"false");
    if(query) DeleteObject(query);
    DestroyWindow(bar);
    return passed;
}
int main(void)
{
    INITCOMMONCONTROLSEX controls={sizeof(controls),ICC_PROGRESS_CLASS};
    BOOL hc,error,paused,marquee,rejected,themeFailure,regionFailure;
    if(!InitCommonControlsEx(&controls)) return 99;
    g_module=GetModuleHandleW(NULL);
    printf("{\"cases\":[");
    hc=Run(TRUE,PBST_NORMAL,FALSE,FALSE,0);
    error=Run(FALSE,PBST_ERROR,FALSE,FALSE,0);
    paused=Run(FALSE,PBST_PAUSED,FALSE,FALSE,0);
    marquee=Run(FALSE,PBST_NORMAL,TRUE,FALSE,0);
    rejected=Run(TRUE,PBST_ERROR,FALSE,TRUE,0);
    themeFailure=Run(TRUE,PBST_NORMAL,FALSE,FALSE,1);
    regionFailure=Run(TRUE,PBST_NORMAL,FALSE,FALSE,2);
    printf("],\"initialHighContrastRestored\":%s,\"initialErrorRestored\":%s,\"initialPausedRestored\":%s,\"initialMarqueeRestored\":%s,\"callbackRejectionKeepsCustomVisuals\":%s,\"themeFailureReported\":%s,\"regionFailureReported\":%s}\n",
        hc?"true":"false",error?"true":"false",paused?"true":"false",marquee?"true":"false",rejected?"true":"false",themeFailure?"true":"false",regionFailure?"true":"false");
    return hc && error && paused && marquee && rejected && themeFailure && regionFailure ? 0 : 1;
}
