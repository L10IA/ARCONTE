/* Synthetic process inventory. Query only this test process with the same
   limited rights as setup. Exercise the exported entry and the NSIS stack. */
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <tlhelp32.h>
#include <stdio.h>

static const WCHAR *testImage;
static unsigned int opens, checks, failures;
static unsigned int slept, closesAfter;
static DWORD openCode = ERROR_ACCESS_DENIED;
static BOOL snapshotError, firstError, nextError, openError, imageError, exited;

static HANDLE Snapshot(DWORD flags, DWORD id)
{
    if (snapshotError || flags != TH32CS_SNAPPROCESS || id) return INVALID_HANDLE_VALUE;
    return CreateEventW(NULL, FALSE, FALSE, NULL);
}

static BOOL First(HANDLE snapshot, PROCESSENTRY32W *entry)
{
    if (closesAfter && slept >= closesAfter) { SetLastError(ERROR_NO_MORE_FILES); lstrcpynW(entry->szExeFile, L"otro.exe", MAX_PATH); return TRUE; }
    if (!snapshot || firstError || entry->dwSize != sizeof(*entry)) return FALSE;
    entry->th32ProcessID = GetCurrentProcessId();
    lstrcpynW(entry->szExeFile, wcsrchr(testImage, L'\\') + 1, MAX_PATH);
    return TRUE;
}

static BOOL Next(HANDLE snapshot, PROCESSENTRY32W *entry)
{
    (void)snapshot;
    (void)entry;
    SetLastError(nextError ? ERROR_ACCESS_DENIED : ERROR_NO_MORE_FILES);
    return FALSE;
}

static HANDLE Open(DWORD rights, BOOL inherit, DWORD id)
{
    ++opens;
    if (openError) { SetLastError(openCode); return NULL; }
    if (rights != PROCESS_QUERY_LIMITED_INFORMATION || inherit || id != GetCurrentProcessId()) return NULL;
    return OpenProcess(rights, inherit, id);
}

static BOOL Query(HANDLE process, DWORD flags, WCHAR *path, DWORD *length)
{
    DWORD capacity = *length;
    if (imageError || flags || !QueryFullProcessImageNameW(process, flags, path, length)) return FALSE;
    lstrcpynW(path, testImage, (int)capacity);
    *length = (DWORD)lstrlenW(path);
    return TRUE;
}

static BOOL ExitCode(HANDLE process, DWORD *code)
{
    if (!process) return FALSE;
    *code = exited ? 0 : STILL_ACTIVE;
    return TRUE;
}

static void Wait(DWORD milliseconds) { slept += milliseconds; }

#define CreateToolhelp32Snapshot Snapshot
#define GetExitCodeProcess ExitCode
#define Sleep Wait
#define Process32FirstW First
#define Process32NextW Next
#define OpenProcess Open
#define QueryFullProcessImageNameW Query
#include "under-test.c"

static void Check(const WCHAR *directory, const WCHAR *previous, const WCHAR *running, const WCHAR *want)
{
    stack_t *stack = NULL;
    WCHAR reply[64], sentinel[64];
    testImage = running;
    opens = 0;
    slept = 0;
    Push(&stack, L"sentinel", 1024);
    Push(&stack, previous, 1024);
    Push(&stack, directory, 1024);
    CheckApplications(NULL, 1024, NULL, &stack, NULL);
    ++checks;
    if (!Pop(&stack, reply, 64) || lstrcmpW(reply, want) ||
        !Pop(&stack, sentinel, 64) || lstrcmpW(sentinel, L"sentinel") || stack) {
        fprintf(stderr, "Unexpected reply or stack for check %u\n", checks);
        ++failures;
    }
}

int main(void)
{
    const WCHAR *dir = L"C:\\Datos\\ARCONTE";
    const WCHAR *exe = L"C:\\Datos\\ARCONTE\\ARCONTE.exe";
    DWORD before, after;
    /* Warm up the C runtime before comparing handle counts. */
    Check(dir, L"", exe, L"busy");
    if (!GetProcessHandleCount(GetCurrentProcess(), &before)) return 99;
    Check(L"C:\\Datos\\ARCONTE\\", L"", L"c:\\datos\\Arconte\\arconte.EXE", L"busy");
    Check(dir, L"", L"C:\\Datos\\ARCONTE\\resources\\arconte-bar\\ArconteBar.exe", L"busy");
    Check(dir, L"", L"C:\\Datos\\ARCONTE\\resources\\arconte-mcp\\ArconteMcp.exe", L"busy");
    Check(dir, L"", L"C:\\Datos\\ARCONTE\\resources\\elevate.exe", L"busy");
    Check(L"D:\\New", dir, exe, L"busy");
    Check(dir, L"", L"C:\\Datos\\ARCONTE-beta\\ARCONTE.exe", L"clear");
    Check(dir, L"", L"C:\\Datos\\ARCONTE\\backup\\ARCONTE.exe", L"clear");
    Check(dir, L"", L"C:\\Datos\\ARCONTE\\Otro.exe", L"clear");
    if (opens) ++failures;
    Check(L"", L"", exe, L"unknown");
    Check(dir, L"relative", exe, L"unknown");
    snapshotError = TRUE;
    Check(dir, L"", exe, L"unknown");
    snapshotError = FALSE;
    firstError = TRUE;
    Check(dir, L"", exe, L"unknown");
    firstError = FALSE;
    nextError = TRUE;
    Check(dir, L"", L"C:\\Elsewhere\\ARCONTE.exe", L"unknown");
    nextError = FALSE;
    openError = TRUE;
    Check(dir, L"", exe, L"unknown");
    if (slept != 3000) ++failures;
    /* The process ended between the snapshot and the query. */
    openCode = ERROR_INVALID_PARAMETER;
    Check(dir, L"", exe, L"clear");
    if (slept) ++failures;
    openError = FALSE;
    imageError = TRUE;
    Check(dir, L"", exe, L"unknown");
    exited = TRUE;
    Check(dir, L"", exe, L"clear");
    if (slept) ++failures;
    exited = FALSE;
    /* ARCONTE finishes closing while Setup waits. */
    closesAfter = 400;
    Check(dir, L"", exe, L"clear");
    if (slept != 400) ++failures;
    imageError = FALSE;
    Check(dir, L"", exe, L"clear");
    if (slept != 400) ++failures;
    closesAfter = 0;
    Check(dir, L"", exe, L"busy");
    if (slept != 3000) ++failures;
    if (!GetProcessHandleCount(GetCurrentProcess(), &after) || after != before) ++failures;
    printf("{\"syntheticInventory\":true,\"checks\":%u,\"failures\":%u}\n", checks, failures);
    return failures ? 1 : 0;
}
