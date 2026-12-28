/* Synthetic test of the actual exported Attach implementation. No NSIS/window
   lifecycle claim: real SHOW-thread evidence belongs to the packaged VM run. */
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <commctrl.h>
#include <stdio.h>
#include "under-test.c"
static int registrations;
static HWND bar;
static WCHAR answer[64];
static int __stdcall RegisterForTest(HMODULE module, NSISPLUGINCALLBACK cb) {
    (void)module; (void)cb; registrations++; return 0;
}
static void Invoke(void) {
    stack_t *stack = NULL;
    extra_parameters extra = {0};
    WCHAR handleText[32];
    extra.RegisterPluginCallback = RegisterForTest;
    wsprintfW(handleText,L"%u",(unsigned int)(UINT_PTR)bar);
    Push(&stack,L"sentinel",1024);
    Push(&stack,L"6",1024); Push(&stack,L"0x00FFFFFF",1024);
    Push(&stack,L"0x00CFE1EE",1024); Push(&stack,L"0x001D61C7",1024); Push(&stack,handleText,1024);
    Attach(NULL,1024,NULL,&stack,&extra);
    answer[0]=0; Pop(&stack,answer,64);
    handleText[0]=0; Pop(&stack,handleText,32);
    if(lstrcmpW(handleText,L"sentinel") || stack) lstrcpyW(answer,L"stack changed");
}
static DWORD WINAPI Worker(LPVOID argument) { (void)argument; Invoke(); return 0; }
int main(void) {
    INITCOMMONCONTROLSEX controls={sizeof(controls),ICC_PROGRESS_CLASS};
    HWND parent;
    WNDPROC original;
    HANDLE thread;
    BOOL declined, accepted;
    InitCommonControlsEx(&controls);
    g_module=GetModuleHandleW(NULL);
    parent=CreateWindowExW(0,L"STATIC",L"",WS_POPUP,0,0,300,100,NULL,NULL,g_module,NULL);
    bar=CreateWindowExW(0,PROGRESS_CLASSW,L"",WS_CHILD,0,0,240,18,parent,NULL,g_module,NULL);
    if(!bar) return 99;
    SendMessageW(bar,PBM_SETRANGE32,10,90); SendMessageW(bar,PBM_SETPOS,42,0);
    original=(WNDPROC)GetWindowLongPtrW(bar,GWLP_WNDPROC);
    thread=CreateThread(NULL,0,Worker,NULL,0,NULL);
    if(!thread || WaitForSingleObject(thread,2000)!=WAIT_OBJECT_0) return 98;
    CloseHandle(thread);
    declined=!lstrcmpW(answer,L"wrong thread") && registrations==0 && !g_registered &&
        !GetPropW(bar,PROPERTY) && (WNDPROC)GetWindowLongPtrW(bar,GWLP_WNDPROC)==original;
    Invoke();
    accepted=!lstrcmpW(answer,L"ok") && registrations==1 && GetPropW(bar,PROPERTY) &&
        (WNDPROC)GetWindowLongPtrW(bar,GWLP_WNDPROC)==Procedure &&
        SendMessageW(bar,PBM_GETPOS,0,0)==42 && SendMessageW(bar,PBM_GETRANGE,1,0)==10 && SendMessageW(bar,PBM_GETRANGE,0,0)==90;
    DestroyWindow(parent);
    printf("{\"wrongThreadDeclinedWithoutMutation\":%s,\"ownerThreadAttachedPreservingStackAndValues\":%s}\n",declined?"true":"false",accepted?"true":"false");
    return declined && accepted ? 0 : 1;
}
