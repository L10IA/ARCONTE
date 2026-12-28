#pragma once
#include <windows.h>
#include <cwchar>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <vector>

namespace hub {
inline std::vector<wchar_t> codexReaderEnvironment() {
    // CreateProcessW expects case-insensitively sorted entries and a final empty entry.
    constexpr const wchar_t *keys[] = {L"APPDATA", L"CODEX_HOME", L"HOME", L"LOCALAPPDATA",
        L"ProgramData", L"SystemDrive", L"SystemRoot", L"TEMP", L"TMP", L"USERPROFILE", L"WINDIR"};
    std::vector<wchar_t> value(32768);
    std::vector<wchar_t> block;
    for (const auto key : keys) {
        SetLastError(ERROR_SUCCESS);
        DWORD length = GetEnvironmentVariableW(key, value.data(), static_cast<DWORD>(value.size()));
        if (length == 0) {
            DWORD error = GetLastError();
            if ((error != ERROR_SUCCESS && error != ERROR_ENVVAR_NOT_FOUND) || wcscmp(key, L"SystemRoot") == 0)
                throw std::runtime_error("Codex environment unavailable");
            if (error == ERROR_ENVVAR_NOT_FOUND) continue;
        }
        if (length >= value.size()) throw std::runtime_error("Codex environment value too long");
        block.insert(block.end(), key, key + wcslen(key));
        block.push_back(L'=');
        block.insert(block.end(), value.begin(), value.begin() + length);
        block.push_back(L'\0');
    }
    block.push_back(L'\0');
    return block;
}

inline PROCESS_INFORMATION startSuspendedCodexReader(const std::filesystem::path &executable,
                                                     HANDLE input, HANDLE output, HANDLE error) {
    auto environment = codexReaderEnvironment();
    std::wstring command = L"\"" + executable.wstring() + L"\" app-server --stdio";
    auto directory = executable.parent_path();
    SIZE_T bytes = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
    if (bytes == 0) throw std::runtime_error("Process attributes unavailable");
    std::vector<BYTE> storage(bytes);
    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    startup.StartupInfo.wShowWindow = SW_HIDE;
    startup.StartupInfo.hStdInput = input;
    startup.StartupInfo.hStdOutput = output;
    startup.StartupInfo.hStdError = error;
    startup.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
    if (!InitializeProcThreadAttributeList(startup.lpAttributeList, 1, 0, &bytes))
        throw std::runtime_error("Process attributes unavailable");
    HANDLE inherited[] = {input, output, error};
    PROCESS_INFORMATION info{};
    // HANDLE_LIST requires TRUE and limits inheritance to these three stdio handles.
    BOOL created = UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        inherited, sizeof(inherited), nullptr, nullptr) &&
        CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, TRUE,
            CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            environment.data(), directory.c_str(), &startup.StartupInfo, &info);
    DeleteProcThreadAttributeList(startup.lpAttributeList);
    if (!created) throw std::runtime_error("Codex process unavailable");
    return info;
}
} // namespace hub
