#include "hub.hpp"
#include "panel-layout.hpp"
#include <winhttp.h>
#include <wincrypt.h>
#include <psapi.h>
#include <charconv>
#include <stdexcept>
namespace hub {
App *app = nullptr;
std::string utf8(const std::wstring &s) {
    if (s.empty())
        return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0, nullptr, nullptr);
    std::string out(n, 0);
    WideCharToMultiByte(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n, nullptr, nullptr);
    return out;
}
std::wstring wide(const std::string &s) {
    if (s.empty())
        return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring out(n, 0);
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n);
    return out;
}
std::wstring lower(std::wstring s) {
    for (auto &c : s)
        c = towlower(c);
    return s;
}
// Orden: ARCONTE_LANGUAGE, el idioma que publica ARCONTE y, si no hay ninguno, el de Windows.
static std::atomic<int> languageState{-1};
static bool windowsPrefersEnglish() {
    ULONG count = 0, length = 0;
    if (!GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &count, nullptr, &length) || !length) return true;
    std::wstring names(length, L'\0');
    if (!GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &count, names.data(), &length)) return true;
    for (const wchar_t *name = names.c_str(); *name; name += wcslen(name) + 1) {
        if (!_wcsnicmp(name, L"es", 2)) return false;
        if (!_wcsnicmp(name, L"en", 2)) return true;
    }
    return true;
}
bool refreshLanguage() {
    const int before = languageState;
    // Se fija antes de leer el archivo: los errores de lectura también tienen texto en los dos idiomas.
    int next = windowsPrefersEnglish();
    if (before < 0) languageState = next;
    wchar_t forced[8]{};
    if (const DWORD n = GetEnvironmentVariableW(L"ARCONTE_LANGUAGE", forced, 8); n && n < 8) {
        next = _wcsicmp(forced, L"es") != 0;
    } else if (std::wstring_view(GetCommandLineW()).ends_with(L"--self-test")) {
        next = 0; // La autoprueba compara los textos en español.
    } else {
        try {
            std::error_code ec;
            const auto path = dataRoot() / L"desktop-sync.json";
            if (fs::is_regular_file(path, ec) && !fs::is_symlink(path, ec)) {
                const auto data = json::parse(readFile(path, 64 * 1024), nullptr, false);
                const auto language = data.is_object() ? data.find("language") : data.end();
                if (language != data.end() && language->is_string()) {
                    if (*language == "es") next = 0;
                    if (*language == "en") next = 1;
                }
            }
        } catch (...) {
        }
    }
    languageState = next;
    return before >= 0 && before != next;
}
bool english() {
    if (languageState < 0) refreshLanguage();
    return languageState > 0;
}
fs::path dataRoot() {
    wchar_t custom[32768];
    DWORD n = GetEnvironmentVariableW(L"ARCONTE_BAR_DATA_DIR", custom, 32768);
    if (n && n < 32768) {
        std::wstring raw(custom, n);
        fs::path customPath(raw);
        if (raw.starts_with(L"\\\\") || raw.starts_with(L"//") || !customPath.is_absolute())
            throw std::runtime_error("ARCONTE_BAR_DATA_DIR debe ser una ruta local absoluta.");
        return customPath;
    }
    PWSTR p = nullptr;
    SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &p);
    fs::path r = fs::path(p) / L"ARCONTE" / L"bar";
    CoTaskMemFree(p);
    return r;
}
fs::path exeDir() {
    wchar_t p[32768];
    GetModuleFileNameW(nullptr, p, 32768);
    return fs::path(p).parent_path();
}
int64_t now() {
    return std::chrono::duration_cast<std::chrono::seconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
}
std::wstring stamp(int64_t t) {
    if (!t)
        return L"Sin actualizar";
    tm a{};
    time_t tt = t;
    localtime_s(&a, &tt);
    wchar_t b[80];
    wcsftime(b, 80, L"%d/%m %H:%M", &a);
    return b;
}
std::wstring number(double v, int p) {
    std::wostringstream s;
    s << std::fixed << std::setprecision(p) << v;
    return s.str();
}
int parseIntField(const std::wstring &text, const wchar_t *fieldName, int minVal, int maxVal) {
    auto s = utf8(text);
    auto first = s.find_first_not_of(" \t\r\n");
    if (first == std::string::npos)
        throw std::runtime_error("Escribe un número entero en «" + utf8(fieldName) + "».");
    auto last = s.find_last_not_of(" \t\r\n");
    s = s.substr(first, last - first + 1);
    long long parsed = 0;
    const char *begin = s.data(), *end = s.data() + s.size();
    auto [ptr, ec] = std::from_chars(begin, end, parsed);
    if (ec != std::errc{} || ptr != end)
        throw std::runtime_error("Usa solo dígitos enteros en «" + utf8(fieldName) + "».");
    if (parsed < minVal || parsed > maxVal)
        throw std::runtime_error("El valor de «" + utf8(fieldName) + "» debe estar entre " +
                                 std::to_string(minVal) + " y " + std::to_string(maxVal) + ".");
    return static_cast<int>(parsed);
}
int parseIntSetting(const std::string &value, int fallback, int minVal, int maxVal) {
    auto first = value.find_first_not_of(" \t\r\n");
    if (first == std::string::npos)
        return std::clamp(fallback, minVal, maxVal);
    auto last = value.find_last_not_of(" \t\r\n");
    long long parsed = 0;
    const char *begin = value.data() + first, *end = value.data() + last + 1;
    auto [ptr, ec] = std::from_chars(begin, end, parsed);
    if (ec != std::errc{} || ptr != end)
        return std::clamp(fallback, minVal, maxVal);
    return static_cast<int>(std::clamp<long long>(parsed, minVal, maxVal));
}
double parseDoubleSetting(const std::string &value, double fallback, double minVal, double maxVal) {
    auto first = value.find_first_not_of(" \t\r\n");
    if (first == std::string::npos)
        return std::clamp(fallback, minVal, maxVal);
    auto last = value.find_last_not_of(" \t\r\n");
    double parsed = 0;
    const char *begin = value.data() + first, *end = value.data() + last + 1;
    auto [ptr, ec] = std::from_chars(begin, end, parsed);
    if (ec != std::errc{} || ptr != end || !std::isfinite(parsed))
        return std::clamp(fallback, minVal, maxVal);
    return std::clamp(parsed, minVal, maxVal);
}
void log(const std::string &s) {
    try {
        fs::create_directories(dataRoot());
        auto p = dataRoot() / L"bar.log";
        if (fs::exists(p) && fs::file_size(p) > 512 * 1024) {
            std::error_code e;
            fs::remove(dataRoot() / L"bar.previous.log", e);
            fs::rename(p, dataRoot() / L"bar.previous.log", e);
        }
        std::ofstream(p, std::ios::app) << utf8(stamp(now())) << " " << s << "\n";
    } catch (...) {
    }
}
std::wstring windowText(HWND w) {
    int n = GetWindowTextLengthW(w);
    std::wstring s(n + 1, L'\0');
    GetWindowTextW(w, s.data(), n + 1);
    s.resize(n);
    return s;
}
void open(const std::wstring &target, const std::wstring &params, const std::wstring &directory) {
    if (target.empty() || target.find(L'\0') != std::wstring::npos)
        return;
    if (target.starts_with(L"https://")) {
        if (!params.empty() || !directory.empty() || target.find_first_of(L"\r\n\" ") != std::wstring::npos)
            throw std::runtime_error("Enlace HTTPS inválido.");
        auto r = ShellExecuteW(nullptr, L"open", target.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        if ((INT_PTR)r <= 32)
            throw std::runtime_error("No se pudo abrir el enlace.");
        return;
    }
    if (target.starts_with(L"\\\\") || target.starts_with(L"//") || target.find(L"://") != std::wstring::npos ||
        target.starts_with(L"javascript:") || target.starts_with(L"ms-")) {
        throw std::runtime_error("Destino bloqueado por política de seguridad.");
    }
    std::error_code ec;
    fs::path p(target);
    if (!p.is_absolute() || !fs::exists(p, ec) || fs::is_symlink(p, ec))
        throw std::runtime_error("Solo se pueden abrir rutas locales existentes sin enlaces simbólicos.");
    if (!directory.empty()) {
        if (directory.starts_with(L"\\\\") || directory.starts_with(L"//"))
            throw std::runtime_error("Directorio inicial no permitido.");
        fs::path d(directory);
        if (!d.is_absolute() || !fs::is_directory(d, ec) || fs::is_symlink(d, ec))
            throw std::runtime_error("Directorio inicial inválido.");
    }
    auto r = ShellExecuteW(nullptr, L"open", target.c_str(), params.empty() ? nullptr : params.c_str(),
                           directory.empty() ? nullptr : directory.c_str(), SW_SHOWNORMAL);
    if ((INT_PTR)r <= 32)
        throw std::runtime_error("No se pudo abrir el destino.");
}
void atomicWrite(const fs::path &p, const std::string &s) {
    fs::create_directories(p.parent_path());
    auto tmp = p;
    tmp += L".tmp";
    {
        std::ofstream f(tmp, std::ios::binary | std::ios::trunc);
        if (!f)
            throw std::runtime_error("No se pudo guardar el archivo.");
        f.write(s.data(), s.size());
        f.flush();
        if (!f)
            throw std::runtime_error("No se pudo completar el guardado.");
    }
    if (!MoveFileExW(tmp.c_str(), p.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
        throw std::runtime_error("No se pudo confirmar el guardado.");
}
std::string readFile(const fs::path &p, size_t max) {
    std::ifstream f(p, std::ios::binary);
    if (!f)
        return {};
    f.seekg(0, std::ios::end);
    auto n = f.tellg();
    if (n < 0 || uint64_t(n) > max)
        return {};
    f.seekg(0);
    std::string s((size_t)n, 0);
    f.read(s.data(), n);
    return s;
}
void copyText(HWND owner, const std::wstring &s) {
    if (!OpenClipboard(owner))
        throw std::runtime_error("El portapapeles está ocupado.");
    size_t size = (s.size() + 1) * sizeof(wchar_t);
    HGLOBAL h = GlobalAlloc(GMEM_MOVEABLE, size);
    if (h) {
        auto p = GlobalLock(h);
        if (!p) {
            GlobalFree(h);
            CloseClipboard();
            throw std::runtime_error("No se pudo bloquear memoria para el portapapeles.");
        }
        memcpy(p, s.c_str(), size);
        GlobalUnlock(h);
        EmptyClipboard();
        if (!SetClipboardData(CF_UNICODETEXT, h))
            GlobalFree(h);
    }
    CloseClipboard();
    if (app)
        app->ownClipSequence = GetClipboardSequenceNumber();
}
std::wstring clipboardText(HWND owner) {
    std::wstring s;
    if (OpenClipboard(owner)) {
        auto h = GetClipboardData(CF_UNICODETEXT);
        if (h) {
            auto p = (const wchar_t *)GlobalLock(h);
            if (p) {
                size_t size = GlobalSize(h) / sizeof(wchar_t);
                s.assign(p, wcsnlen_s(p, std::min(size, size_t(65536))));
                GlobalUnlock(h);
            }
        }
        CloseClipboard();
    }
    return s;
}
std::wstring pickFile(HWND owner, bool save, const wchar_t *filter, const wchar_t *extension) {
    wchar_t name[32768]{};
    OPENFILENAMEW o{sizeof(o)};
    o.hwndOwner = owner;
    o.lpstrFilter = filter;
    o.lpstrFile = name;
    o.nMaxFile = 32768;
    o.Flags = OFN_EXPLORER | OFN_NOCHANGEDIR | (save ? OFN_OVERWRITEPROMPT : OFN_FILEMUSTEXIST);
    o.lpstrDefExt = save ? extension : nullptr;
    if (save ? GetSaveFileNameW(&o) : GetOpenFileNameW(&o))
        return name;
    return {};
}
std::string protect(const std::string &s) {
    if (s.empty())
        return {};
    DATA_BLOB in{(DWORD)s.size(), (BYTE *)s.data()}, out{};
    if (!CryptProtectData(&in, L"ArconteBar", nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out))
        throw std::runtime_error("No se pudo proteger la credencial.");
    DWORD n = 0;
    CryptBinaryToStringA(out.pbData, out.cbData, CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, nullptr, &n);
    std::string b(n, 0);
    CryptBinaryToStringA(out.pbData, out.cbData, CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, b.data(), &n);
    LocalFree(out.pbData);
    while (!b.empty() && !b.back())
        b.pop_back();
    return b;
}
std::string unprotect(const std::string &s) {
    if (s.empty())
        return {};
    DWORD n = 0;
    if (!CryptStringToBinaryA(s.data(), (DWORD)s.size(), CRYPT_STRING_BASE64, nullptr, &n, nullptr, nullptr))
        return {};
    std::vector<BYTE> b(n);
    CryptStringToBinaryA(s.data(), (DWORD)s.size(), CRYPT_STRING_BASE64, b.data(), &n, nullptr, nullptr);
    DATA_BLOB in{n, b.data()}, out{};
    if (!CryptUnprotectData(&in, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out))
        return {};
    std::string r((char *)out.pbData, out.cbData);
    if (out.pbData && out.cbData)
        SecureZeroMemory(out.pbData, out.cbData);
    LocalFree(out.pbData);
    return r;
}
struct Internet {
    HINTERNET h{};
    ~Internet() {
        if (h)
            WinHttpCloseHandle(h);
    }
    operator HINTERNET() const {
        return h;
    }
};
std::string http(const std::wstring &url, const std::string &body, const std::wstring &headers,
                 const std::wstring &method, size_t limit) {
    URL_COMPONENTS u{sizeof(u)};
    u.dwHostNameLength = u.dwUrlPathLength = u.dwExtraInfoLength = (DWORD)-1;
    if (!WinHttpCrackUrl(url.c_str(), 0, 0, &u) || u.nScheme != INTERNET_SCHEME_HTTPS)
        throw std::runtime_error("El enlace debe usar HTTPS.");
    std::wstring host(u.lpszHostName, u.dwHostNameLength), path(u.lpszUrlPath, u.dwUrlPathLength);
    if (u.dwExtraInfoLength)
        path.append(u.lpszExtraInfo, u.dwExtraInfoLength);
    Internet session{WinHttpOpen(L"ArconteBar/1.0", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, nullptr, nullptr, 0)};
    if (!session.h)
        throw std::runtime_error("No se pudo iniciar la conexión.");
    WinHttpSetTimeouts(session, 5000, 8000, 15000, 20000);
    Internet connection{WinHttpConnect(session, host.c_str(), u.nPort, 0)};
    Internet request{WinHttpOpenRequest(connection, method.c_str(), path.c_str(), nullptr, WINHTTP_NO_REFERER,
                                        WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE)};
    DWORD redirects = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
    if (!request.h ||
        !WinHttpSetOption(request.h, WINHTTP_OPTION_REDIRECT_POLICY, &redirects, sizeof(redirects)) ||
        !WinHttpSendRequest(request, headers.empty() ? WINHTTP_NO_ADDITIONAL_HEADERS : headers.c_str(),
                            headers.empty() ? 0 : (DWORD)-1,
                            body.empty() ? WINHTTP_NO_REQUEST_DATA : (void *)body.data(), (DWORD)body.size(),
                            (DWORD)body.size(), 0) ||
        !WinHttpReceiveResponse(request, nullptr))
        throw std::runtime_error("No se pudo conectar. Revisa la red.");
    DWORD status = 0, n = sizeof(status);
    WinHttpQueryHeaders(request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &status, &n,
                        nullptr);
    if (status < 200 || status >= 300)
        throw std::runtime_error("El servicio respondió HTTP " + std::to_string(status) + ".");
    std::string result;
    char buffer[16384];
    DWORD got = 0;
    while (WinHttpReadData(request, buffer, sizeof(buffer), &got) && got) {
        if (result.size() + got > limit)
            throw std::runtime_error("El archivo supera el tamaño permitido.");
        result.append(buffer, got);
    }
    return result;
}
std::wstring urlEncode(const std::wstring &s) {
    std::ostringstream o;
    const char *hex = "0123456789ABCDEF";
    for (unsigned char c : utf8(s)) {
        if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~')
            o << c;
        else
            o << '%' << hex[c >> 4] << hex[c & 15];
    }
    return wide(o.str());
}
struct Statement {
    sqlite3_stmt *s{};
    Statement(sqlite3 *db, const char *sql) {
        if (sqlite3_prepare_v2(db, sql, -1, &s, nullptr) != SQLITE_OK)
            throw std::runtime_error(sqlite3_errmsg(db));
    }
    ~Statement() {
        sqlite3_finalize(s);
    }
    void bind(int i, const std::string &v) {
        sqlite3_bind_text(s, i, v.data(), (int)v.size(), SQLITE_TRANSIENT);
    }
    void bind(int i, int64_t v) {
        sqlite3_bind_int64(s, i, v);
    }
};
static std::string str(sqlite3_stmt *s, int i) {
    auto t = sqlite3_column_text(s, i);
    return t ? (const char *)t : "";
}
static Item row(sqlite3_stmt *s) {
    Item x;
    x.id = sqlite3_column_int64(s, 0);
    x.kind = str(s, 1);
    x.title = str(s, 2);
    x.body = str(s, 3);
    x.path = str(s, 4);
    x.source = str(s, 5);
    x.collection = str(s, 6);
    x.status = sqlite3_column_int(s, 7);
    x.pinned = sqlite3_column_int(s, 8);
    x.due = sqlite3_column_int64(s, 9);
    x.repeat = str(s, 10);
    x.updated = sqlite3_column_int64(s, 11);
    return x;
}
Store::~Store() {
    if (db)
        sqlite3_close(db);
}
void Store::init(const fs::path &path) {
    fs::create_directories(path.parent_path());
    if (sqlite3_open_v2(utf8(path.wstring()).c_str(), &db,
                        SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX,
                        nullptr) != SQLITE_OK)
        throw std::runtime_error("No se pudo abrir la base local.");
    sqlite3_busy_timeout(db, 3000);
    sql("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-512; PRAGMA foreign_keys=ON; "
        "CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL "
        "DEFAULT '',body TEXT NOT NULL DEFAULT '',path TEXT NOT NULL DEFAULT '',source TEXT NOT NULL DEFAULT "
        "'',collection TEXT NOT NULL DEFAULT '',status INTEGER NOT NULL DEFAULT 0,pinned INTEGER NOT NULL "
        "DEFAULT 0,due INTEGER NOT NULL DEFAULT 0,repeat TEXT NOT NULL DEFAULT '',updated INTEGER NOT "
        "NULL);CREATE INDEX IF NOT EXISTS items_kind ON items(kind,pinned,updated);CREATE INDEX IF NOT "
        "EXISTS items_due ON items(due);CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT "
        "NOT NULL);PRAGMA user_version=1;");
}
void Store::sql(const char *q) {
    std::lock_guard lock(m);
    char *error = nullptr;
    int c = sqlite3_exec(db, q, nullptr, nullptr, &error);
    if (c != SQLITE_OK) {
        std::string e = error ? error : "Error SQLite";
        sqlite3_free(error);
        throw std::runtime_error(e);
    }
}
int64_t Store::save(Item &i) {
    std::lock_guard lock(m);
    i.updated = now();
    Statement s(
        db, "INSERT INTO items(id,kind,title,body,path,source,collection,status,pinned,due,repeat,updated) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
            "kind=excluded.kind,title=excluded.title,body=excluded.body,path=excluded.path,source=excluded."
            "source,collection=excluded.collection,status=excluded.status,pinned=excluded.pinned,due="
            "excluded.due,repeat=excluded.repeat,updated=excluded.updated");
    if (i.id)
        s.bind(1, i.id);
    else
        sqlite3_bind_null(s.s, 1);
    s.bind(2, i.kind);
    s.bind(3, i.title);
    s.bind(4, i.body);
    s.bind(5, i.path);
    s.bind(6, i.source);
    s.bind(7, i.collection);
    s.bind(8, (int64_t)i.status);
    s.bind(9, (int64_t)i.pinned);
    s.bind(10, i.due);
    s.bind(11, i.repeat);
    s.bind(12, i.updated);
    if (sqlite3_step(s.s) != SQLITE_DONE)
        throw std::runtime_error("No se pudo guardar el elemento.");
    if (!i.id)
        i.id = sqlite3_last_insert_rowid(db);
    return i.id;
}
std::vector<Item> Store::list(const std::string &kind, const std::string &search, int limit, int offset) {
    std::lock_guard lock(m);
    Statement s(db, "SELECT * FROM items WHERE (?='' OR kind=?) AND (?='' OR instr(lower(title||' '||body||' "
                    "'||collection),lower(?))>0) ORDER BY CASE WHEN kind='event' THEN due ELSE 0 END "
                    "ASC,pinned DESC,updated DESC,id DESC LIMIT ? OFFSET ?");
    s.bind(1, kind);
    s.bind(2, kind);
    s.bind(3, search);
    s.bind(4, search);
    s.bind(5, (int64_t)std::clamp(limit, 1, 500));
    s.bind(6, (int64_t)std::max(0, offset));
    std::vector<Item> out;
    while (sqlite3_step(s.s) == SQLITE_ROW)
        out.push_back(row(s.s));
    return out;
}
std::optional<Item> Store::get(int64_t id) {
    std::lock_guard lock(m);
    Statement s(db, "SELECT * FROM items WHERE id=?");
    s.bind(1, id);
    if (sqlite3_step(s.s) == SQLITE_ROW)
        return row(s.s);
    return {};
}
void Store::erase(int64_t id) {
    std::lock_guard lock(m);
    Statement s(db, "DELETE FROM items WHERE id=?");
    s.bind(1, id);
    sqlite3_step(s.s);
}
std::string Store::setting(const std::string &key, const std::string &fallback) {
    std::lock_guard lock(m);
    Statement s(db, "SELECT value FROM settings WHERE key=?");
    s.bind(1, key);
    return sqlite3_step(s.s) == SQLITE_ROW ? str(s.s, 0) : fallback;
}
void Store::settingSet(const std::string &key, const std::string &value) {
    std::lock_guard lock(m);
    Statement s(db, "INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    s.bind(1, key);
    s.bind(2, value);
    if (sqlite3_step(s.s) != SQLITE_DONE)
        throw std::runtime_error("No se guardó la preferencia.");
}
void Store::pruneClips(int count, int days) {
    std::lock_guard lock(m);
    Statement s(db,
                "DELETE FROM items WHERE kind='clip' AND pinned=0 AND (updated<? OR id IN (SELECT id FROM "
                "items WHERE kind='clip' AND pinned=0 ORDER BY updated DESC,id DESC LIMIT -1 OFFSET ?))");
    s.bind(1, now() - std::clamp(days, 1, 365) * 86400LL);
    s.bind(2, (int64_t)std::clamp(count, 10, 1000));
    sqlite3_step(s.s);
}
void Store::clearClips() {
    std::lock_guard lock(m);
    sql("DELETE FROM items WHERE kind='clip' AND pinned=0");
}
void Store::replaceKind(const std::string &kind, std::vector<Item> items) {
    std::lock_guard lock(m);
    sql("BEGIN IMMEDIATE");
    try {
        Statement remove(db, "DELETE FROM items WHERE kind=?");
        remove.bind(1, kind);
        if (sqlite3_step(remove.s) != SQLITE_DONE)
            throw std::runtime_error("No se pudo actualizar la agenda.");
        for (auto &i : items) {
            i.id = 0;
            i.kind = kind;
            save(i);
        }
        sql("COMMIT");
    } catch (...) {
        sql("ROLLBACK");
        throw;
    }
}
int64_t nextOccurrence(int64_t due, const std::string &repeat, int64_t after) {
    if (repeat != "daily" && repeat != "weekly")
        return 0;
    if (!due)
        due = after;
    tm local{};
    time_t t = due;
    localtime_s(&local, &t);
    // Calendar arithmetic preserves the user's wall-clock time across DST changes.
    for (int count = 0; due <= after && count < 40000; count++) {
        local.tm_mday += repeat == "daily" ? 1 : 7;
        local.tm_isdst = -1;
        due = _mktime64(&local);
    }
    return due;
}
void Store::completeTask(int64_t id) {
    std::lock_guard lock(m);
    auto i = get(id);
    if (!i || i->kind != "task" || i->status == 2)
        return;
    sql("BEGIN IMMEDIATE");
    try {
        auto previous = *i;
        i->status = 2;
        save(*i);
        if (!previous.repeat.empty()) {
            previous.id = 0;
            previous.status = 0;
            previous.due = nextOccurrence(previous.due, previous.repeat, now());
            save(previous);
        }
        sql("COMMIT");
    } catch (...) {
        sql("ROLLBACK");
        throw;
    }
}
std::vector<Item> Store::due() {
    std::lock_guard lock(m);
    Statement s(db, "SELECT * FROM items WHERE kind='task' AND status<2 AND due>0 AND due<=? LIMIT 50");
    s.bind(1, now());
    std::vector<Item> r;
    while (sqlite3_step(s.s) == SQLITE_ROW)
        r.push_back(row(s.s));
    return r;
}
class Expression {
    std::wstring s;
    size_t p = 0;
    int depth = 0;
    void ws() {
        while (p < s.size() && iswspace(s[p]))
            p++;
    }
    bool take(wchar_t c) {
        ws();
        if (p < s.size() && s[p] == c) {
            p++;
            return true;
        }
        return false;
    }
    double atom() {
        if (++depth > 64)
            throw std::runtime_error("Expresión demasiado profunda.");
        double v = 0;
        if (take('+'))
            v = atom();
        else if (take('-'))
            v = -atom();
        else if (take('(')) {
            v = sum();
            if (!take(')'))
                throw std::runtime_error("Falta cerrar paréntesis.");
        } else {
            ws();
            if (p < s.size() && iswalpha(s[p])) {
                size_t b = p;
                while (p < s.size() && iswalpha(s[p]))
                    p++;
                auto name = s.substr(b, p - b);
                if (name == L"pi")
                    v = 3.141592653589793;
                else if (name == L"e")
                    v = 2.718281828459045;
                else {
                    if (!take('('))
                        throw std::runtime_error("Usa paréntesis para la función.");
                    double x = sum();
                    if (!take(')'))
                        throw std::runtime_error("Falta cerrar paréntesis.");
                    if (name == L"sqrt")
                        v = sqrt(x);
                    else if (name == L"sin")
                        v = sin(x);
                    else if (name == L"cos")
                        v = cos(x);
                    else if (name == L"abs")
                        v = abs(x);
                    else if (name == L"log")
                        v = log10(x);
                    else
                        throw std::runtime_error("Función desconocida.");
                }
            } else {
                wchar_t *end = nullptr;
                v = wcstod(s.c_str() + p, &end);
                if (end == s.c_str() + p)
                    throw std::runtime_error("Escribe una operación válida.");
                p = end - s.c_str();
            }
        }
        if (take('%'))
            v /= 100;
        depth--;
        return v;
    }
    double power() {
        double v = atom();
        if (take('^'))
            v = pow(v, power());
        return v;
    }
    double product() {
        double v = power();
        for (;;) {
            if (take('*') || take(L'×'))
                v *= power();
            else if (take('/') || take(L'÷')) {
                double n = power();
                if (n == 0)
                    throw std::runtime_error("No se puede dividir entre cero.");
                v /= n;
            } else
                return v;
        }
    }
    double sum() {
        double v = product();
        for (;;) {
            if (take('+'))
                v += product();
            else if (take('-'))
                v -= product();
            else
                return v;
        }
    }

  public:
    Expression(std::wstring x) : s(lower(x)) {
        std::replace(s.begin(), s.end(), L',', L'.');
        if (s.size() > 4096)
            throw std::runtime_error("Expresión demasiado larga.");
    }
    double run() {
        double v = sum();
        ws();
        if (p != s.size() || !std::isfinite(v))
            throw std::runtime_error("Resultado no válido.");
        return v;
    }
};
double calculate(const std::wstring &s) {
    return Expression(s).run();
}
double convert(double v, const std::wstring &from, const std::wstring &to) {
    std::map<std::wstring, std::pair<int, double>> u = {
        {L"m", {0, 1}},          {L"cm", {0, .01}},           {L"mm", {0, .001}}, {L"km", {0, 1000}},
        {L"in", {0, .0254}},     {L"ft", {0, .3048}},         {L"kg", {1, 1}},    {L"g", {1, .001}},
        {L"lb", {1, .45359237}}, {L"oz", {1, .028349523125}}, {L"MB", {2, 1}},    {L"GB", {2, 1000}},
        {L"MiB", {2, 1.048576}}, {L"GiB", {2, 1073.741824}},  {L"s", {3, 1}},     {L"min", {3, 60}},
        {L"h", {3, 3600}}};
    auto temp = [](auto s) { return s == L"°C" || s == L"°F" || s == L"K"; };
    if (temp(from) && temp(to)) {
        double c = from == L"°F" ? (v - 32) * 5 / 9 : from == L"K" ? v - 273.15 : v;
        return to == L"°F" ? c * 9 / 5 + 32 : to == L"K" ? c + 273.15 : c;
    }
    if (!u.count(from) || !u.count(to) || u[from].first != u[to].first)
        throw std::runtime_error("Selecciona unidades de la misma categoría.");
    return v * u[from].second / u[to].second;
}
void App::dumpStatus(const fs::path &p) {
    PROCESS_MEMORY_COUNTERS_EX m{sizeof(m)};
    GetProcessMemoryInfo(GetCurrentProcess(), (PROCESS_MEMORY_COUNTERS *)&m, sizeof(m));
    MONITORINFO mi{sizeof(mi)};
    GetMonitorInfoW(monitor, &mi);
    RECT r{};
    GetWindowRect(bar, &r);
    json j = {{"pid", GetCurrentProcessId()},
              {"privateBytes", m.PrivateUsage},
              {"workingSet", m.WorkingSetSize},
              {"registered", registered},
              {"dpi", dpi},
              {"bar", {r.left, r.top, r.right, r.bottom}},
              {"workArea", {mi.rcWork.left, mi.rcWork.top, mi.rcWork.right, mi.rcWork.bottom}},
              {"monitor", {mi.rcMonitor.left, mi.rcMonitor.top, mi.rcMonitor.right, mi.rcMonitor.bottom}},
              {"panelOpen", panel != nullptr},
              {"updated", now()}};
    {
        std::lock_guard lock(metricsMutex);
        auto usage = [](const Usage &u) {
            return json{{"usedPercent",u.primary},{"availablePercent",usageAvailable(u,now())},
                        {"windowMinutes",u.primaryMinutes},{"updated",u.updated},
                        {"source",utf8(u.source)},{"fresh",usageFresh(u,now())},
                        {"limitCount",u.limits.size()},{"activeLimit",utf8(u.primaryLabel)},
                        {"refreshing",u.refreshing},{"maxAgeSeconds",u.maxAge}};
        };
        j["codex"] = usage(codex);
        j["claude"] = usage(claude);
    }
    auto localPath = store.setting("local_ics_path");
    j["calendar"]={{"configured",!localPath.empty() || !store.setting("google_ics").empty()},
        {"method",!localPath.empty() ? "local-ics" : !store.setting("google_ics").empty() ? "ical" : "none"},
        {"oauthEnabled",false},
        {"connected",!localPath.empty() || !store.setting("google_account").empty()},
        {"refreshing",calendarBusy.load()}, {"paused",store.setting("calendar_enabled","1")!="1"},
        {"intervalSeconds",calendarInterval(store.setting("calendar_interval","300"))},
        {"updated",store.setting("calendar_updated")},{"hasError",!store.setting("calendar_error").empty()},
        {"cachedEvents",store.list("event","",60).size()}, {"lastResponseBytes",store.setting("calendar_last_bytes")}};
    atomicWrite(p, j.dump(2));
}
bool selfTest() {
    json report;
    report["tests"] = json::array();
    auto test = [&](const char *name, auto f) {
        try {
            bool ok = f();
            report["tests"].push_back({{"name", name}, {"passed", ok}});
        } catch (const std::exception &e) {
            report["tests"].push_back({{"name", name}, {"passed", false}, {"error", e.what()}});
        }
    };
    wchar_t temp[MAX_PATH];
    GetTempPathW(MAX_PATH, temp);
    fs::path dir = fs::path(temp) / (L"ArconteBar-test-" + std::to_wstring(GetCurrentProcessId()));
    fs::create_directories(dir);
    test("Taskbar keeps tray and controls disjoint at 100–200% in both connection states", [&] {
        App model;
        model.instance = GetModuleHandleW(nullptr);
        model.store.init(dir / L"test-taskbar.db");
        model.order = {Home, Performance, Codex, Claude, Chat, Search, Calculator, Notes, Tasks, Calendar, Focus,
                       Clipboard, Moodboard, Reading, Terminal, Shortcuts, MediaPrev, MediaPlay, MediaNext, Audio};
        // Hidden, without registering as an AppBar or accessing the user's desktop data.
        model.bar = CreateWindowExW(0, L"STATIC", L"", WS_POPUP, 0, 0, 800, 48, nullptr, nullptr, model.instance, nullptr);
        if (!model.bar) return false;
        bool ok = true;
        for (int dpi : {96,120,144,168,192}) {
            model.dpi = dpi;
            for (int width : {720, 960, 1024, 1280, 1366, 1440, 1536, 1920, 2560, 3840}) {
                SetWindowPos(model.bar, nullptr, 0, 0, width, model.px(48), SWP_NOACTIVATE|SWP_NOZORDER);
                for (bool connected : {false,true}) {
                    model.desktopOnline = connected;
                    model.unread = connected ? 4 : 0;
                    model.layout();
                    int right = 0;
                    std::set<int> actions;
                    for (const auto &button : model.buttons) {
                        const auto &box = button.rect;
                        if (box.left < right || box.right > width || box.right <= box.left || box.bottom <= 0)
                            ok = false;
                        right = box.right;
                        actions.insert(button.action);
                    }
                    if (!actions.count(Inbox) || !actions.count(OpenArconte) || !actions.count(Settings)) ok = false;
                    if (connected && width >= model.px(640) && (!actions.count(DesktopLienzo) ||
                        !actions.count(DesktopForge) || !actions.count(DesktopChat))) ok = false;
                }
            }
        }
        if (model.tooltip) DestroyWindow(model.tooltip);
        DestroyWindow(model.bar);
        return ok;
    });
    test("A press survives a periodic relayout only while its control stays under the pointer", [&] {
        App model;
        model.instance = GetModuleHandleW(nullptr);
        model.store.init(dir / L"test-press.db");
        model.order = {Home, Performance, Codex, Claude, Chat, Search, Calculator, Notes, Tasks, Calendar, Focus,
                       Clipboard, Moodboard, Reading, Terminal, Shortcuts, MediaPrev, MediaPlay, MediaNext, Audio};
        model.bar = CreateWindowExW(0, L"STATIC", L"", WS_POPUP, 0, 0, 1920, 48, nullptr, nullptr, model.instance, nullptr);
        if (!model.bar) return false;
        SetWindowPos(model.bar, nullptr, 0, 0, 1920, model.px(48), SWP_NOACTIVATE|SWP_NOZORDER);
        model.layout();
        auto find = [&](int action) {
            for (size_t i = 0; i < model.buttons.size(); i++)
                if (model.buttons[i].action == action) return (int)i;
            return -1;
        };
        bool ok = false;
        if (int index = find(Search); index >= 0) {
            const RECT box = model.buttons[index].rect;
            model.downPoint = {(box.left + box.right) / 2, (box.top + box.bottom) / 2};
            model.dragIndex = index;
            model.layout(); // the Focus timer, with nothing moved
            ok = model.dragIndex >= 0 && model.buttons[model.dragIndex].action == Search;
            model.desktopOnline = true; // Desktop connects and its controls shift the rest
            model.unread = 4;
            model.layout();
            int after = find(Search);
            int expected = after >= 0 && PtInRect(&model.buttons[after].rect, model.downPoint) ? after : -1;
            if (model.dragIndex != expected) ok = false;
            model.dragIndex = find(Search);
            model.downPoint = {-5, -5}; // nothing is under this point any more
            model.layout();
            if (model.dragIndex != -1) ok = false;
        }
        if (model.tooltip) DestroyWindow(model.tooltip);
        DestroyWindow(model.bar);
        return ok;
    });
    test("Agent popups stay quiet during handoff, honor a legacy mute and never duplicate Desktop pushes", [] {
        AgentPopups legacy, managed;
        legacy.negotiate(1000);
        if (!legacy.take(1000,true,L"first").empty() || !legacy.take(2499,true,L"last").empty()) return false;
        if (legacy.due(2499) || !legacy.due(2500) || legacy.take(2500,true)!=L"last") return false;
        if (!legacy.take(2501,true).empty() || !legacy.take(2600,false,L"muted").empty()) return false;
        if (legacy.take(2700,true,L"now")!=L"now") return false;
        managed.negotiate(1000);
        if (!managed.take(1100,true,L"first").empty()) return false;
        managed.resolved(L"first"); // never announce a permission already resolved
        if (managed.due(3000) || !managed.take(1200,true,L"second").empty()) return false;
        managed.manage();
        return managed.managed() && !managed.due(3000) && managed.take(3000,true,L"third").empty();
    });
    test("Desktop activity is private, bounded and independent from review requests", [&] {
        App state;
        state.hidden=true; // no system alerts, AppBar registration, hotkeys, clients or clipboard
        state.instance=GetModuleHandleW(nullptr);
        state.store.init(dir/L"activity.db");
        state.bar=CreateWindowExW(0,L"STATIC",L"",WS_POPUP,0,0,1280,48,nullptr,nullptr,state.instance,nullptr);
        if (!state.bar) return false;
        bool ok=true;
        auto packet=[](std::string code,unsigned pending) {
            return json{{"kind","attention"},{"status",code},{"agent","claude-code"},{"pending",pending}};
        };
        state.desktopMessage(packet("question",1));
        state.desktopMessage({{"kind","push-managed"}});
        ok &= !state.centerOnline && state.alerts.empty() && !state.agentPopups.managed();
        state.desktopMessage({{"kind","online"}});
        state.desktopMessage({{"kind","push-managed"},{"unexpected",true}});
        ok &= !state.agentPopups.managed();
        state.store.settingSet("desktop_alerts","0");
        state.fonts.assign(3,reinterpret_cast<HFONT>(GetStockObject(DEFAULT_GUI_FONT)));
        auto verifyControls=[&](bool managed) {
            // Build real controls under the hidden test parent, without App::init.
            state.panel=CreateWindowExW(0,L"STATIC",L"",WS_CHILD,0,0,416,548,state.bar,nullptr,state.instance,nullptr);
            if (!state.panel) return false;
            state.page=Inbox;
            state.inboxPanel(372);
            bool configure=false, enable=false, disable=false;
            for (const auto &[w,v]:state.visuals) {
                configure |= windowText(w)==L"Configurar avisos";
                enable |= windowText(w)==L"Activar avisos emergentes";
                disable |= windowText(w)==L"Silenciar avisos emergentes";
            }
            state.closePanel();
            return configure==managed && enable!=managed && !disable;
        };
        ok &= verifyControls(false);
        state.desktopMessage({{"kind","push-managed"}});
        ok &= state.agentPopups.managed() && state.store.setting("desktop_alerts","")=="0";
        state.desktopMessage(packet("idle",0));
        state.desktopMessage(packet("running",0));
        ok &= state.centerOnline && state.unread==0;
        state.desktopMessage(packet("question",1));
        state.desktopMessage(packet("question",1));
        ok &= state.unread==1 && state.pendingCount==1 && state.alerts.size()==1;
        auto row=std::find_if(state.buttons.begin(),state.buttons.end(),[](auto &b){return b.action==Activity;});
        ok &= row!=state.buttons.end() && row->text.find(L"Claude Code")!=std::wstring::npos;
        const std::string id="e0bf33ee-1839-42fa-916f-3d7bdefe1234";
        state.desktopMessage({{"kind","permission"},{"agent","codex"},{"id",id}});
        state.desktopMessage({{"kind","resolved"},{"id","stale"}});
        state.desktopMessage({{"kind","approve"},{"id",id}});
        state.desktopMessage({{"kind","attention"},{"status","question"},{"agent","not a client"},{"pending",-1}});
        ok &= state.reviewId==id && state.attentionAgent=="claude-code" && state.pendingCount==1;
        state.desktopMessage({{"kind","resolved"},{"id",id}});
        state.desktopMessage({{"kind","attention"},{"status","review"},{"agent","not a client"},{"pending",1u}});
        ok &= state.reviewId.empty() && state.alerts.front().agent=="other";
        auto notice=packet("question",1);
        notice["ref"]=id;
        state.desktopMessage(notice);
        state.desktopMessage(packet("idle",0));
        state.desktopMessage(notice);
        ok &= state.alerts.size()==3 && state.alerts.front().ref==id;
        notice["ref"]="c93520b1-5bdf-4dd8-af3d-4d859930192f";
        state.desktopMessage(notice);
        ok &= state.alerts.size()==4 && state.alerts.front().ref!=id;
        notice["ref"]="\nreview "+id;
        state.desktopMessage(notice);
        ok &= state.alerts.front().ref.empty();
        for (auto code:{"failed","cancelled","review","permission","succeeded"}) state.desktopMessage(packet(code,0));
        ok &= state.alerts.size()==6 && state.unread==6 && state.alerts.front().status=="succeeded";
        state.desktopMessage(packet("idle",0));
        ok &= state.pendingCount==0 && state.alerts.size()==6;
        ok &= verifyControls(true) && state.alerts.size()==6;
        if (state.tooltip) DestroyWindow(state.tooltip);
        DestroyWindow(state.bar);
        return ok;
    });
    test("Panels stay inside the work area with scaled insets and secondary monitors", [] {
        App model;
        for (int dpi : {96,120,144,168,192}) {
            model.dpi = dpi;
            for (int width : {720, 960, 1024, 1280, 1366, 1440, 1536, 1920, 2560, 3840}) {
                for (int left : {-width, 0, 1920}) for (int anchor : {left, left+width/2, left+width})
                    for (int desired : {404, 620}) {
                        const int pad = model.px(8);
                        auto span = fitPanel(left, left+width, anchor, model.px(desired), pad);
                        if (span.x < left+pad || span.x+span.width > left+width-pad ||
                            span.width != std::min(width-2*pad,model.px(desired))) return false;
                    }
            }
        }
        auto span = fitPanel(0,720,715,808,16);
        return span.x == 16 && span.width == 688;
    });
    test("Saving visible shortcuts preserves hidden ChatGPT and unavailable commands", [] {
        auto hide = mergeHiddenActions({Chat, Claude, 9999}, {{Claude, true}, {Codex, false}});
        if (hide != std::set<int>{Chat, Codex, 9999}) return false;
        return mergeHiddenActions(hide, {{Chat, true}}) == std::set<int>{Codex, 9999};
    });
    test("Clipboard capture starts off and cancels pending reads when paused", [] {
        ClipboardCapture capture;
        std::string events;
        auto change = [&](bool enable) {
            return capture.change(enable,
                [&](bool add) { events += add ? '+' : '-'; return true; },
                [&] { events += capture.active() ? '!' : 'x'; },
                [&](bool on) { events += on ? '1' : '0'; });
        };
        if (capture.active() || change(true) || !capture.active()) return false;
        if (change(true) || events != "+1") return false;
        if (change(false) || capture.active() || events != "+1x-0") return false;
        return !change(true) && capture.active() && events == "+1x-0+1";
    });
    test("Clipboard registration and persistence failures leave capture paused", [] {
        ClipboardCapture capture;
        int adds = 0, removes = 0, saves = 0;
        bool refuseAdd = true, refuseRemove = false, refuseSave = false;
        auto change = [&](bool enable) {
            return capture.change(enable,
                [&](bool add) {
                    if (add) { ++adds; return !refuseAdd; }
                    ++removes;
                    return !refuseRemove;
                },
                [] {},
                [&](bool) {
                    ++saves;
                    if (refuseSave) throw std::runtime_error("test");
                });
        };
        if (!change(true) || capture.active() || saves != 0) return false;
        refuseAdd = false;
        refuseSave = true;
        if (!change(true) || capture.active() || removes != 1) return false;
        refuseSave = false;
        if (change(true) || !capture.active()) return false;
        refuseRemove = true;
        if (!change(false) || capture.active() || saves != 3) return false;
        if (!change(true) || capture.active() || adds != 3) return false;
        refuseRemove = false;
        if (change(true) || !capture.active()) return false;
        refuseSave = true;
        return change(false) && !capture.active() && removes == 5;
    });
    test("hub retry, pin and full project identity", [] {
        Item clip;
        clip.id = 19;
        clip.body = "Idea con acento á";
        const std::string prefix(48, 'p');
        const auto id = hubRequestId(clip, prefix + "1");
        clip.pinned = 1;
        ++clip.updated;
        if (id.size() != 68 || id != hubRequestId(clip, prefix + "1") || id == hubRequestId(clip, prefix + "2"))
            return false;
        clip.body += "!";
        return id != hubRequestId(clip, prefix + "1");
    });
    test("calculator precedence", [] { return calculate(L"2+3*4") == 14 && calculate(L"(2+3)*4") == 20; });
    test("calculator percent and functions",
         [] { return calculate(L"200*10%") == 20 && calculate(L"sqrt(81)") == 9; });
    test("calculator rejects invalid", [] {
        try {
            calculate(L"1/0");
            return false;
        } catch (...) {
            return true;
        }
    });
    test("unit conversion",
         [] { return abs(convert(1, L"in", L"cm") - 2.54) < 1e-9 && convert(32, L"°F", L"°C") == 0; });
    test("UTF-8", [] { return wide(utf8(L"ARCONTE · imágenes 日本語")) == L"ARCONTE · imágenes 日本語"; });
    const json account = {{"account",{{"type","chatgpt"}}},
                          {"workspaceRouting",{{"chatgptAccountId","test-account"}}}};
    const json rate = {{"limitId","codex"},{"primary",{{"usedPercent",42},
                       {"windowDurationMins",10080},{"resetsAt",2000}}},{"secondary",nullptr}};
    const json limits = {{"accountId","test-account"},{"rateLimitsByLimitId",{{"codex",rate}}}};
    test("Codex weekly primary is not a five-hour limit", [&] {
        auto u = parseCodexUsage(account,limits,1000);
        return u.primary == 42 && usageAvailable(u,1000) == 58 && u.primaryMinutes == 10080 && u.weekly == -1;
    });
    test("Codex rejects another account and another limit bucket", [&] {
        auto different = limits;
        different["accountId"] = "another-account";
        if (parseCodexUsage(account,different,1000).primary >= 0) return false;
        different = limits;
        different["rateLimitsByLimitId"] = {{"other-model",rate}};
        different["rateLimits"] = rate;
        return parseCodexUsage(account,different,1000).primary < 0;
    });
    test("Codex missing and invalid percentages never become zero", [&] {
        for (const auto &p : {json(nullptr),json(-5),json(120),json("42")}) {
            auto invalid = limits;
            invalid["rateLimitsByLimitId"]["codex"]["primary"]["usedPercent"] = p;
            if (usageAvailable(parseCodexUsage(account,invalid,1000),1000) >= 0) return false;
        }
        return usageAvailable(parseCodexUsage(json::object(),json::object(),1000),1000) < 0;
    });
    test("Usage expires after three minutes or reset", [&] {
        auto u = parseCodexUsage(account,limits,1000);
        if (usageAvailable(u,1181) >= 0 || usageAvailable(u,990) >= 0) return false;
        u.reset = 1050;
        return usageAvailable(u,1051) < 0;
    });
    test("Claude ignores stale session snapshots", [] {
        json j = {{"hub_updated",1000},{"rate_limits",{
            {"five_hour",{{"used_percentage",25},{"resets_at",2000}}},
            {"seven_day",{{"used_percentage",60}}}}}};
        auto current = parseClaudeUsage(j,1100);
        return usageAvailable(current,1100) == 75 && current.weekly == 60 &&
               usageAvailable(parseClaudeUsage(j,1400),1400) < 0;
    });
    const json claudeIdentity = {{"accountUuid","claude-test"},{"organizationUuid","org-test"}};
    const json claudeProfile = {{"account",{{"uuid","claude-test"},{"email","test@example.invalid"}}},
                               {"organization",{{"uuid","org-test"},{"organization_type","claude_pro"}}}};
    const json claudeLimits = {{"limits",json::array({
        {{"kind","session"},{"group","session"},{"percent",31},{"resets_at",2000},{"is_active",false}},
        {{"kind","weekly_all"},{"group","weekly"},{"percent",17},{"resets_at",3000},{"is_active",false}},
        {{"kind","weekly_scoped"},{"group","weekly"},{"percent",33},{"resets_at",3000},{"is_active",true},
         {"scope",{{"model",{{"display_name","Modelo A"}}}}}}
    })}};
    test("Claude respects the active scoped limit and keeps each window", [&] {
        auto u = parseClaudeAccountUsage(claudeIdentity,claudeProfile,claudeLimits,1000);
        return u.limits.size() == 3 && u.primary == 33 && usageAvailable(u,1000) == 67 &&
               u.primaryMinutes == 10080 && u.weekly == 17 && u.reset == 3000 &&
               u.primaryLabel == L"Semana · Modelo A" && u.account == L"test@example.invalid";
    });
    test("Codex exports only a complete weekly subscription without add-on or reset credit", [&] {
        auto current = account;
        current["account"]["email"] = "test@example.invalid";
        auto complete = limits;
        auto &bucket = complete["rateLimitsByLimitId"]["codex"];
        bucket["credits"] = {{"hasCredits",false},{"unlimited",false}};
        complete["rateLimitResetCredits"] = {{"availableCount",0}};
        bucket["primary"]["usedPercent"] = 98.0;
        const auto sample = [&] { return quotaPool(parseCodexUsage(current,complete,1000)); };
        const json expected = {{"account","3569cabf28d0961958b12d220e1ebc2ae0ecaaaa29459202e0aa2f215e38ed5e"},
            {"remainingPercent",2.0},{"observedAt",1000},{"expiresAt",1180},{"resetsAt",2000}};
        if (sample() != expected) return false;
        bucket["primary"]["usedPercent"] = 97.999;
        if (sample()["remainingPercent"].get<double>() <= 2) return false;
        complete["rateLimitResetCredits"]["availableCount"] = 1;
        if (!sample().is_null()) return false;
        complete["rateLimitResetCredits"]["availableCount"] = 0;
        complete["rateLimitsByLimitId"]["more"] = json::object();
        if (!sample().is_null()) return false;
        auto &another = complete["rateLimitsByLimitId"]["more"];
        another = bucket;
        another["limitId"] = "more";
        another["primary"]["usedPercent"] = 99;
        if (!sample().is_null()) return false; // 2.001 % available in one pool and 1 % in the other.
        bucket["primary"]["usedPercent"] = 99.5;
        if (sample()["remainingPercent"] != 1.0) return false;
        complete["rateLimitsByLimitId"].erase("more");
        bucket["credits"]["hasCredits"] = true;
        if (!sample().is_null()) return false;
        bucket.erase("credits");
        return sample().is_null();
    });
    test("Claude exports verified weekly_all, never a scoped window or unknown extra usage", [&] {
        auto complete = claudeLimits;
        complete["extra_usage"] = {{"is_enabled",false}};
        const auto sample = [&] { return quotaPool(parseClaudeAccountUsage(claudeIdentity,claudeProfile,complete,1000)); };
        const json expected = {{"account","a6a3b2ff69253659e70da32ed840a83f4562ae783e80a9144f2216475b0581d5"},
            {"remainingPercent",83.0},{"observedAt",1000},{"expiresAt",1180},{"resetsAt",3000}};
        if (sample() != expected) return false;
        complete["extra_usage"]["is_enabled"] = true;
        if (!sample().is_null()) return false;
        complete.erase("extra_usage");
        if (!sample().is_null()) return false;
        complete["extra_usage"] = {{"is_enabled",false}};
        complete["limits"][1]["scope"] = {{"model",{{"id","scoped"}}}};
        if (!sample().is_null()) return false;
        complete["limits"].erase(1);
        return sample().is_null();
    });
    test("Claude rejects another account or organization", [&] {
        auto profile = claudeProfile; profile["account"]["uuid"] = "another-account";
        if (parseClaudeAccountUsage(claudeIdentity,profile,claudeLimits,1000).primary >= 0) return false;
        profile = claudeProfile; profile["organization"]["uuid"] = "another-org";
        return parseClaudeAccountUsage(claudeIdentity,profile,claudeLimits,1000).primary < 0;
    });
    test("Claude missing limits and extra credits are never plan percentages", [&] {
        auto rate = json{{"limits",nullptr},{"extra_usage",{{"utilization",52}}}};
        if (parseClaudeAccountUsage(claudeIdentity,claudeProfile,rate,1000).primary >= 0) return false;
        rate = claudeLimits;
        for (auto &row : rate["limits"]) row["percent"] = nullptr;
        return parseClaudeAccountUsage(claudeIdentity,claudeProfile,rate,1000).primary < 0;
    });
    test("Claude reads legacy windows without estimating unknown values", [&] {
        auto rate = json{{"five_hour",{{"utilization",0},{"resets_at","2026-11-14T03:50:00.035605+00:00"}}},
                         {"seven_day",{{"utilization",24}}}};
        auto u = parseClaudeAccountUsage(claudeIdentity,claudeProfile,rate,1000);
        return usageAvailable(u,1000) == 100 && u.weekly == 24 &&
               u.reset == parseIsoTime("2026-11-14T03:50:00Z");
    });
    test("Usage freshness follows bounded polling settings", [&] {
        auto u = parseClaudeAccountUsage(claudeIdentity,claudeProfile,claudeLimits,1000);
        u.maxAge = usageInterval("300",120)+120;
        return usageAvailable(u,1400) == 67 && usageAvailable(u,1421) < 0 &&
               usageInterval("-1",120) == 120 && usageInterval("999999",60) == 60;
    });
    test("DPAPI", [] { return unprotect(protect("local-test-value")) == "local-test-value"; });
    test("SQLite persistence and safe search", [&] {
        int64_t id;
        {
            Store db;
            db.init(dir / L"test.db");
            Item i;
            i.kind = "note";
            i.title = "ARCONTE note";
            i.body = "línea uno\nlínea dos";
            id = db.save(i);
            if (db.list("note", "' OR 1=1 --").size() != 0)
                return false;
            db.settingSet("theme", "light");
        }
        {
            Store db;
            db.init(dir / L"test.db");
            auto i = db.get(id);
            if (!i || i->body != "línea uno\nlínea dos" || db.setting("theme") != "light")
                return false;
            i->body = "editada";
            db.save(*i);
            db.erase(id);
            return db.list("note").empty();
        }
    });
    test("recurring tasks survive completion", [&] {
        Store db;
        db.init(dir / L"recurring.db");
        Item i;
        i.kind = "task";
        i.title = "Diaria";
        i.repeat = "daily";
        i.due = now() - 3600;
        db.save(i);
        db.completeTask(i.id);
        db.completeTask(i.id);
        auto tasks = db.list("task");
        int active = 0, done = 0;
        for (auto &t : tasks) {
            if (t.status == 2)
                done++;
            else if (t.due > now())
                active++;
        }
        return active == 1 && done == 1;
    });
    test("calendar ISO offset",
         [] { return parseIsoTime("2026-11-13T09:30:00-06:00") == parseIsoTime("2026-11-13T15:30:00Z"); });
    test("calendar replacement is persistent", [&] {
        Store db;
        db.init(dir / L"calendar.db");
        Item a;
        a.title = "Antes";
        db.replaceKind("event", {a});
        Item b;
        b.title = "Después";
        db.replaceKind("event", {b});
        auto events = db.list("event");
        return events.size() == 1 && events[0].title == "Después";
    });
    test("QR round trip", [&] {
        auto path = dir / L"qr.png";
        createQR(L"ARCONTE Bar · prueba", path);
        return readQR(path) == L"ARCONTE Bar · prueba";
    });
    test("ICS unfolding", [] {
        auto r = parseCalendarWindow(
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20991113T180000Z\r\nSUMMARY:Trabajo\r\nDESCRIPTION:"
            "Una nota\r\n continuada\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
            parseIsoTime("2099-11-13T00:00:00Z"),parseIsoTime("2099-11-14T00:00:00Z"));
        return r.size() == 1 && r[0].title == "Trabajo";
    });
    const auto calFrom=parseIsoTime("2026-11-13T00:00:00Z"),calUntil=parseIsoTime("2026-12-13T00:00:00Z");
    auto calendar=[](const std::string &events) { return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//ARCONTE Bar tests//ES\r\n"+events+"END:VCALENDAR\r\n"; };
    test("Calendar validates Google origin and exact private feed account", [] {
        const std::wstring key=L"0123456789abcdef0123456789abcdef";
        auto valid=L"https://calendar.google.com/calendar/ical/test%40example.invalid/private-"+key+L"/basic.ics";
        if (googleCalendarAccount(valid)!="test@example.invalid") return false;
        for (const auto &bad:std::vector<std::wstring>{L"http://calendar.google.com/calendar/ical/test%40example.invalid/private-"+key+L"/basic.ics",
                      L"https://calendar.google.com.evil.invalid/calendar/ical/test%40example.invalid/private-"+key+L"/basic.ics",
                      L"https://calendar.google.com/calendar/ical/test%40example.invalid/public/basic.ics",
                      valid+L"?other=account",valid+L"\r\nInjected: 1"}) {
            try { googleCalendarAccount(bad); return false; } catch (...) {}
        }
        return true;
    });
    test("Calendar refuses another account before replacing saved settings", [&] {
        App isolated; isolated.store.init(dir/L"calendar-account.db");
        isolated.store.settingSet("google_expected_account","wanted@example.invalid");
        try { isolated.connectCalendarFeed(L"https://calendar.google.com/calendar/ical/other%40example.invalid/private-0123456789abcdef0123456789abcdef/basic.ics",L"wanted@example.invalid"); return false; }
        catch (...) { return isolated.store.setting("google_expected_account")=="wanted@example.invalid" && isolated.store.setting("google_ics").empty(); }
    });
    test("Calendar recurrence honors exclusions, moved instances and cancellations", [&] {
        auto r=parseCalendarWindow(calendar(
            "BEGIN:VEVENT\r\nUID:weekly\r\nDTSTART:20261113T150000Z\r\nDTEND:20261113T160000Z\r\nSUMMARY:Weekly\r\nRRULE:FREQ=WEEKLY;COUNT=4\r\nEXDATE:20261120T150000Z\r\nEND:VEVENT\r\n"
            "BEGIN:VEVENT\r\nUID:weekly\r\nRECURRENCE-ID:20261127T150000Z\r\nDTSTART:20261128T170000Z\r\nDTEND:20261128T180000Z\r\nSUMMARY:Moved\r\nEND:VEVENT\r\n"
            "BEGIN:VEVENT\r\nUID:weekly\r\nRECURRENCE-ID:20261204T150000Z\r\nDTSTART:20261204T150000Z\r\nSTATUS:CANCELLED\r\nEND:VEVENT\r\n"),calFrom,calUntil);
        return r.size()==2 && r[0].title=="Weekly" && r[1].title=="Moved" && r[1].due==parseIsoTime("2026-11-28T17:00:00Z");
    });
    test("Calendar includes ongoing and all-day events with exclusive end", [&] {
        auto begin=parseIsoTime("2026-11-13T12:00:00Z");
        auto r=parseCalendarWindow(calendar(
            "BEGIN:VEVENT\r\nUID:done\r\nDTSTART:20261113T100000Z\r\nDTEND:20261113T120000Z\r\nSUMMARY:Ended\r\nEND:VEVENT\r\n"
            "BEGIN:VEVENT\r\nUID:ongoing\r\nDTSTART:20261113T110000Z\r\nDTEND:20261113T130000Z\r\nSUMMARY:Ongoing\r\nEND:VEVENT\r\n"
            "BEGIN:VEVENT\r\nUID:date\r\nDTSTART;VALUE=DATE:20261114\r\nDTEND;VALUE=DATE:20261116\r\nSUMMARY:All day\r\nEND:VEVENT\r\n"),begin,calUntil);
        return r.size()==2 && r[0].title=="Ongoing" && calendarEventEnd(r[0])==parseIsoTime("2026-11-13T13:00:00Z") &&
               calendarAllDay(r[1]) && r[1].due==parseIsoTime("2026-11-14") && calendarEventEnd(r[1])==parseIsoTime("2026-11-16");
    });
    test("Calendar expands monthly rules and extra dates without duplicate instances", [&] {
        auto r=parseCalendarWindow(calendar(
            "BEGIN:VEVENT\r\nUID:monthly\r\nDTSTART:20261001T150000Z\r\nDTEND:20261001T160000Z\r\nSUMMARY:Monthly\r\nRRULE:FREQ=MONTHLY;BYDAY=1TH;COUNT=3\r\nRDATE:20261105T150000Z,20261120T150000Z\r\nEND:VEVENT\r\n"),calFrom,calUntil);
        return r.size()==2 && r[0].due==parseIsoTime("2026-11-20T15:00:00Z") && r[1].due==parseIsoTime("2026-12-03T15:00:00Z");
    });
    test("Calendar preserves wall clock across timezone daylight transitions", [&] {
        auto r=parseCalendarWindow(calendar(
            "X-WR-TIMEZONE:America/New_York\r\n"
            "BEGIN:VEVENT\r\nUID:dst\r\nDTSTART;TZID=America/New_York:20261030T090000\r\nDTEND;TZID=America/New_York:20261030T100000\r\nSUMMARY:DST\r\nRRULE:FREQ=WEEKLY;COUNT=2\r\nEND:VEVENT\r\n"),parseIsoTime("2026-10-29T00:00:00Z"),parseIsoTime("2026-11-08T00:00:00Z"));
        return r.size()==2 && r[0].due==parseIsoTime("2026-10-30T13:00:00Z") && r[1].due==parseIsoTime("2026-11-06T14:00:00Z");
    });
    test("Calendar caps the cache to the nearest events regardless of feed order", [&] {
        auto r=parseCalendarWindow(calendar(
            "BEGIN:VEVENT\r\nUID:daily\r\nDTSTART:20200101T150000Z\r\nSUMMARY:Daily\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\n"),calFrom,calUntil,4);
        return r.size()==4 && r[0].due==parseIsoTime("2026-11-13T15:00:00Z") && r[3].due==parseIsoTime("2026-11-16T15:00:00Z");
    });
    test("Calendar rejects partial responses and bounds refresh preferences", [&] {
        try { parseCalendarWindow("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n",calFrom,calUntil); return false; }
        catch (...) { return calendarInterval("600")==600 && calendarInterval("1")==300 && calendarInterval("bad")==300; }
    });
    test("parseIntField and settings parsers reject invalid input safely", [] {
        if (parseIntField(L" 48 ", L"Altura", 36, 72) != 48) return false;
        for (const auto &bad : std::vector<std::wstring>{L"", L"abc", L"48px", L"10", L"999"}) {
            try { parseIntField(bad, L"Altura", 36, 72); return false; } catch (...) {}
        }
        return parseIntSetting("invalid", 48, 36, 72) == 48 &&
               parseIntSetting("100", 48, 36, 72) == 72 &&
               parseDoubleSetting("bad", 90.0, 1.0, 100.0) == 90.0;
    });
    test("Local ICS loads events and disconnect purges DPAPI credentials", [&] {
        auto icsPath = dir / L"local-agenda.ics";
        atomicWrite(icsPath, calendar(
            "BEGIN:VEVENT\r\nUID:local-1\r\nDTSTART:20991113T180000Z\r\nDTEND:20991113T190000Z\r\nSUMMARY:Revisión local\r\nEND:VEVENT\r\n"));
        App isolated; isolated.store.init(dir / L"local-ics.db");
        isolated.store.settingSet("google_refresh", protect("secret-refresh"));
        isolated.store.settingSet("google_client_secret", protect("secret-client"));
        isolated.store.settingSet("google_client_id", "test.apps.googleusercontent.com");
        isolated.connectLocalCalendar(icsPath);
        if (isolated.store.setting("local_ics_path").empty() ||
            !isolated.store.setting("google_refresh").empty() ||
            !isolated.store.setting("google_client_secret").empty()) return false;
        isolated.disconnectCalendar();
        return isolated.store.setting("local_ics_path").empty() &&
               isolated.store.setting("google_ics").empty() &&
               isolated.store.setting("google_account").empty() &&
               isolated.store.list("event").empty();
    });
    bool ok = true;
    for (auto &t : report["tests"])
        ok = ok && t["passed"].get<bool>();
    report["passed"] = ok;
    atomicWrite(exeDir() / L"self-test.json", report.dump(2));
    return ok;
}
} // namespace hub
