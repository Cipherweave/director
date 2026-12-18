#define _WIN32_WINNT 0x0601
#include <windows.h>
#include <shellapi.h>
#include <tlhelp32.h>

static BOOL CALLBACK request_close(HWND window, LPARAM expected) {
    DWORD pid = 0;
    WCHAR name[100];
    GetWindowThreadProcessId(window, &pid);
    if (pid == (DWORD)expected && GetClassNameW(window, name, 100)
        && !lstrcmpW(name, L"Chrome_WidgetWin_1"))
        PostMessageW(window, WM_CLOSE, 0, 0);
    return TRUE;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR line, int show) {
    int count;
    WCHAR **args = CommandLineToArgvW(GetCommandLineW(), &count);
    if (!args || count != 2) return 1;
    HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot == INVALID_HANDLE_VALUE) return 2;
    PROCESSENTRY32W entry = {.dwSize = sizeof(entry)};
    if (!Process32FirstW(snapshot, &entry)) return 3;
    HANDLE processes[512];
    int size = 0;
    do {
        if (lstrcmpiW(entry.szExeFile, L"Director.exe") && lstrcmpiW(entry.szExeFile, L"Director Dev.exe")) continue;
        HANDLE process = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, entry.th32ProcessID);
        if (!process) continue;
        WCHAR path[32768];
        DWORD len = 32768;
        if (!QueryFullProcessImageNameW(process, 0, path, &len) || lstrcmpiW(path, args[1])) {
            CloseHandle(process);
            continue;
        }
        if (size == 512) return 4;
        processes[size++] = process;
        if (WaitForSingleObject(process, 0) == WAIT_TIMEOUT)
            EnumWindows(request_close, entry.th32ProcessID);
    } while (Process32NextW(snapshot, &entry));
    CloseHandle(snapshot);
    ULONGLONG end = GetTickCount64() + 25000;
    for (int i = 0; i < size; ++i) {
        ULONGLONG now = GetTickCount64();
        if (WaitForSingleObject(processes[i], now < end ? (DWORD)(end - now) : 0) != WAIT_OBJECT_0) return 5;
        CloseHandle(processes[i]);
    }
    return 0;
}
