#include "../src/codex-process.hpp"
#include <array>
#include <cstdio>

namespace {
constexpr wchar_t unicodeHome[] = L"C:\\Prueba de sesión\\日本語";

struct Handle {
    HANDLE value = nullptr;
    ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
    Handle() = default;
    Handle(const Handle &) = delete;
    Handle &operator=(const Handle &) = delete;
};

void require(bool ok, const char *message) {
    if (!ok) throw std::runtime_error(message);
}

void verifyChild() {
    wchar_t home[128]{};
    require(GetEnvironmentVariableW(L"CODEX_HOME", home, 128) && std::wstring(home) == unicodeHome,
            "Unicode CODEX_HOME was lost");
    require(GetEnvironmentVariableW(L"SystemRoot", nullptr, 0) > 1, "SystemRoot was lost");
    for (const auto key : {L"OPENAI_API_KEY", L"ARCONTE_UNRELATED_TEST_VALUE"}) {
        require(GetEnvironmentVariableW(key, nullptr, 0) == 0 && GetLastError() == ERROR_ENVVAR_NOT_FOUND,
                "Unexpected variable inherited");
    }
    HANDLE sentinel{};
    DWORD count{};
    require(ReadFile(GetStdHandle(STD_INPUT_HANDLE), &sentinel, sizeof(sentinel), &count, nullptr) &&
            count == sizeof(sentinel), "Child stdin unavailable");
    // If Windows reused that numeric slot for another object, the parent's event still cannot be signalled.
    SetEvent(sentinel);
    for (const auto stream : {STD_OUTPUT_HANDLE, STD_ERROR_HANDLE})
        require(WriteFile(GetStdHandle(stream), "Y", 1, &count, nullptr) && count == 1, "Child output unavailable");
}

void verifyParent() {
    require(SetEnvironmentVariableW(L"CODEX_HOME", unicodeHome) &&
            SetEnvironmentVariableW(L"OPENAI_API_KEY", L"synthetic-test") &&
            SetEnvironmentVariableW(L"ARCONTE_UNRELATED_TEST_VALUE", L"synthetic-test"), "Cannot set test environment");
    SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
    Handle sentinel, input, inputWriter, output, outputReader, error, errorReader, process, thread;
    sentinel.value = CreateEventW(&sa, TRUE, FALSE, nullptr);
    require(sentinel.value && CreatePipe(&input.value, &inputWriter.value, &sa, 0) &&
            CreatePipe(&outputReader.value, &output.value, &sa, 0) &&
            CreatePipe(&errorReader.value, &error.value, &sa, 0), "Test handles unavailable");
    DWORD count{};
    require(WriteFile(inputWriter.value, &sentinel.value, sizeof(HANDLE), &count, nullptr) &&
            count == sizeof(HANDLE), "Cannot write test input");
    std::array<wchar_t, 32768> executable{};
    DWORD length = GetModuleFileNameW(nullptr, executable.data(), static_cast<DWORD>(executable.size()));
    require(length && length < executable.size(), "Test path unavailable");
    auto info = hub::startSuspendedCodexReader(executable.data(), input.value, output.value, error.value);
    process.value = info.hProcess;
    thread.value = info.hThread;
    if (ResumeThread(thread.value) == DWORD(-1) || WaitForSingleObject(process.value, 6000) != WAIT_OBJECT_0) {
        TerminateProcess(process.value, 1);
        throw std::runtime_error("Child could not complete");
    }
    DWORD code{};
    require(GetExitCodeProcess(process.value, &code) && code == 0, "Child environment or stdio check failed");
    require(WaitForSingleObject(sentinel.value, 0) == WAIT_TIMEOUT, "Unrelated handle inherited");
    for (auto stream : {outputReader.value, errorReader.value}) {
        char reply{};
        require(PeekNamedPipe(stream, nullptr, 0, nullptr, &count, nullptr) && count == 1 &&
                ReadFile(stream, &reply, 1, &count, nullptr) && count == 1 && reply == 'Y', "Child reply missing");
    }
}
} // namespace

int wmain(int argc, wchar_t **argv) {
    try {
        if (argc == 1) verifyParent();
        else if (argc == 3 && std::wstring(argv[1]) == L"app-server" && std::wstring(argv[2]) == L"--stdio")
            verifyChild();
        else return 2;
        return 0;
    } catch (const std::exception &error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
}
