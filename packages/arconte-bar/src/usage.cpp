#include "hub.hpp"
#include "codex-process.hpp"
#include <condition_variable>
#include <winhttp.h>
#include <wincrypt.h>

namespace hub {
namespace {
const json &objectAt(const json &j, const char *key) {
    static const json empty = json::object();
    auto it = j.find(key);
    return it != j.end() && it->is_object() ? *it : empty;
}
std::string stringAt(const json &j, const char *key) {
    auto it = j.find(key);
    return it != j.end() && it->is_string() ? it->get<std::string>() : "";
}
int64_t integerAt(const json &j, const char *key) {
    auto it = j.find(key);
    return it != j.end() && it->is_number_integer() ? it->get<int64_t>() : 0;
}
double percentage(const json &j, const char *key) {
    auto it = j.find(key);
    if (it == j.end() || !it->is_number()) return -1;
    double n = it->get<double>();
    return std::isfinite(n) && n >= 0 && n <= 100 ? n : -1;
}
int64_t resetAt(const json &j, const char *key) {
    auto it = j.find(key);
    return it != j.end() && it->is_string() ? parseIsoTime(it->get<std::string>()) : integerAt(j,key);
}
struct Handle {
    HANDLE h = nullptr;
    Handle() = default;
    Handle(const Handle &) = delete;
    Handle &operator=(const Handle &) = delete;
    ~Handle() { close(); }
    void close() { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); h = nullptr; }
};

// This identifier binds a subscription to its account and workspace without putting
// account details in the shared file. The provider accounts are already verified.
std::string quotaAccount(const char *provider, const std::string &account, const std::string &workspace) {
    if (account.empty() || workspace.empty()) return {};
    auto encoded = json::array({provider,account,workspace}).dump();
    BYTE digest[32];
    DWORD length = sizeof(digest);
    if (!CryptHashCertificate2(L"SHA256",0,nullptr,reinterpret_cast<const BYTE *>(encoded.data()),
                               static_cast<DWORD>(encoded.size()),digest,&length) || length != sizeof(digest)) return {};
    std::ostringstream hex;
    for (BYTE value : digest) hex << std::hex << std::setfill('0') << std::setw(2) << unsigned(value);
    return hex.str();
}

void codexCheckpointBalance(Usage &u, const json &limits, const json &byId) {
    const auto &resets = objectAt(limits,"rateLimitResetCredits");
    if (!byId.contains("codex") || !resets.contains("availableCount") || resets["availableCount"] != 0) return;
    double leastUsed = 100, mostUsed = 0;
    int64_t firstReset = 0;
    for (const auto &[id, bucket] : byId.items()) {
        if (!bucket.is_object() || stringAt(bucket,"limitId") != id) return;
        const auto &credits = objectAt(bucket,"credits");
        if (!credits.contains("hasCredits") || credits["hasCredits"] != false ||
            !credits.contains("unlimited") || credits["unlimited"] != false) return;
        // Weekly-only plans use primary. Never promote a short or model-only
        // window to the account balance merely because it is exhausted.
        const auto &window = bucket.contains("secondary") && !bucket["secondary"].is_null()
            ? objectAt(bucket,"secondary") : objectAt(bucket,"primary");
        const double used = percentage(window,"usedPercent");
        const auto end = integerAt(window,"resetsAt");
        if (integerAt(window,"windowDurationMins") != 10080 || used < 0 || end <= u.updated) return;
        leastUsed = std::min(leastUsed,used);
        mostUsed = std::max(mostUsed,used);
        if (!firstReset || end < firstReset) firstReset = end;
    }
    // If denominators were not disclosed and the reported pools straddle
    // the threshold, no side of it can be established for the account.
    if (leastUsed < 98 && mostUsed >= 98) return;
    u.checkpointUsed = leastUsed;
    u.checkpointReset = firstReset;
}

// A short-lived, hidden, read-only official Codex protocol client. No log scans,
// copied credentials, model requests, or resident helper process.
class CodexReader {
    Handle output, input, process, job;
    std::string pending;
    const std::atomic<bool> &closing;
    const std::stop_token stop;
    ULONGLONG deadline = GetTickCount64() + 12000;
    size_t received = 0;
    void check() const {
        if (closing || stop.stop_requested() || GetTickCount64() >= deadline)
            throw std::runtime_error("La consulta de cuota a Codex se canceló o tardó demasiado");
    }
  public:
    CodexReader(const std::atomic<bool> &c, std::stop_token s) : closing(c), stop(s) {}
    ~CodexReader() {
        input.close();
        if (process.h && WaitForSingleObject(process.h, 500) == WAIT_TIMEOUT)
            TerminateProcess(process.h, 0); // Only the exact child created by this reader.
        job.close(); // Also releases any child-owned helpers on timeout/exit.
    }
    static fs::path findCodexExecutable() {
        auto validExe = [](const fs::path &p) {
            std::error_code ec;
            auto s = p.wstring();
            if (p.empty() || !p.is_absolute() || s.starts_with(L"\\\\") || s.starts_with(L"//")) return false;
            return lower(p.filename().wstring()) == L"codex.exe" && fs::exists(p, ec) && !fs::is_symlink(p, ec) &&
                   fs::is_regular_file(p, ec);
        };
        wchar_t buf[32768]{};
        if (DWORD n = GetEnvironmentVariableW(L"CODEX_BIN", buf, 32768); n && n < 32768) {
            fs::path custom(buf);
            if (validExe(custom)) return custom;
        }
        if (DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", buf, 32768); n && n < 32768) {
            fs::path legacy = fs::path(buf) / L"Programs" / L"OpenAI" / L"Codex" / L"bin" / L"codex.exe";
            if (validExe(legacy)) return legacy;
        }
        if (DWORD n = GetEnvironmentVariableW(L"ProgramFiles", buf, 32768); n && n < 32768) {
            fs::path apps = fs::path(buf) / L"WindowsApps";
            std::error_code ec;
            if (fs::is_directory(apps, ec)) {
                std::vector<fs::path> found;
                for (const auto &entry : fs::directory_iterator(apps, ec)) {
                    auto name = entry.path().filename().wstring();
                    if (name.starts_with(L"OpenAI.Codex_")) {
                        fs::path candidate = entry.path() / L"app" / L"resources" / L"codex.exe";
                        if (validExe(candidate)) found.push_back(candidate);
                    }
                }
                if (!found.empty()) {
                    std::sort(found.begin(), found.end());
                    return found.back();
                }
            }
        }
        return {};
    }
    void start() {
        fs::path executable = findCodexExecutable();
        if (executable.empty())
            throw std::runtime_error("No se encontró el ejecutable de Codex");
        SECURITY_ATTRIBUTES sa{sizeof(sa),nullptr,TRUE};
        Handle childInput, childOutput, error;
        if (!CreatePipe(&childInput.h,&input.h,nullptr,0) ||
            !CreatePipe(&output.h,&childOutput.h,nullptr,0) ||
            !SetHandleInformation(childInput.h,HANDLE_FLAG_INHERIT,HANDLE_FLAG_INHERIT) ||
            !SetHandleInformation(childOutput.h,HANDLE_FLAG_INHERIT,HANDLE_FLAG_INHERIT))
            throw std::runtime_error("No se pudieron abrir los canales de Codex");
        error.h = CreateFileW(L"NUL",GENERIC_WRITE,FILE_SHARE_READ|FILE_SHARE_WRITE,&sa,OPEN_EXISTING,0,nullptr);
        if (error.h == INVALID_HANDLE_VALUE) throw std::runtime_error("No se pudo redirigir la salida de Codex");
        auto info = startSuspendedCodexReader(executable, childInput.h, childOutput.h, error.h);
        process.h = info.hProcess;
        Handle thread; thread.h = info.hThread;
        job.h = CreateJobObjectW(nullptr,nullptr);
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit{};
        limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!job.h || !SetInformationJobObject(job.h,JobObjectExtendedLimitInformation,&limit,sizeof(limit)) ||
            !AssignProcessToJobObject(job.h,process.h))
            throw std::runtime_error("No se pudo aislar el proceso de Codex");
        if (ResumeThread(thread.h) == DWORD(-1)) throw std::runtime_error("No se pudo iniciar Codex");
    }
    void send(const json &request) {
        check();
        auto line = request.dump()+"\n";
        DWORD count = 0;
        if (!WriteFile(input.h,line.data(),DWORD(line.size()),&count,nullptr) || count != line.size())
            throw std::runtime_error("No se pudo enviar la consulta a Codex");
    }
    json response(int id) {
        while (true) {
            check();
            auto end = pending.find('\n');
            if (end != std::string::npos) {
                auto message = json::parse(pending.substr(0,end),nullptr,false);
                pending.erase(0,end+1);
                if (message.is_object() && message.contains("id") && message["id"] == id) {
                    if (!message.contains("result") || !message["result"].is_object())
                        throw std::runtime_error("Codex rechazó la consulta de cuota");
                    return message["result"];
                }
                continue;
            }
            DWORD available = 0;
            if (!PeekNamedPipe(output.h,nullptr,0,nullptr,&available,nullptr))
                throw std::runtime_error("Se cerró la comunicación con Codex");
            if (available) {
                char chunk[8192]; DWORD count = 0;
                if (!ReadFile(output.h,chunk,std::min<DWORD>(available,sizeof(chunk)),&count,nullptr))
                    throw std::runtime_error("Error al leer la respuesta de Codex");
                received += count;
                if (received > 1024*1024) throw std::runtime_error("La respuesta de Codex superó el límite");
                pending.append(chunk,count);
            } else {
                if (WaitForSingleObject(process.h,0) == WAIT_OBJECT_0)
                    throw std::runtime_error("El proceso de Codex finalizó antes de responder");
                Sleep(25);
            }
        }
    }
};
Usage fetchCodex(const std::atomic<bool> &closing, std::stop_token stop) {
    try {
        CodexReader reader(closing,stop);
        reader.start();
        reader.send({{"id",1},{"method","initialize"},{"params",{
            {"clientInfo",{{"name","arconte_bar"},{"version","1.0.0"}}},
            {"capabilities",{{"experimentalApi",true}}}}}});
        reader.response(1);
        reader.send({{"method","initialized"},{"params",json::object()}});
        reader.send({{"id",2},{"method","account/read"},{"params",{{"refreshToken",false}}}});
        auto account = reader.response(2);
        reader.send({{"id",3},{"method","account/rateLimits/read"},
                     {"params",{{"excludeResetCreditDetails",true}}}});
        auto limits = reader.response(3);
        reader.send({{"id",4},{"method","account/read"},{"params",{{"refreshToken",false}}}});
        auto latest = reader.response(4);
        if (objectAt(latest,"workspaceRouting") != objectAt(account,"workspaceRouting") ||
            objectAt(latest,"account") != objectAt(account,"account")) return {};
        return parseCodexUsage(latest,limits,now());
    } catch (const std::exception &e) {
        Usage u; u.source = wide(e.what()); return u;
    } catch (...) {
        Usage u; u.source = L"No se pudo verificar la cuenta de Codex"; return u;
    }
}

fs::path claudeDirectory() {
    wchar_t value[32768]{};
    if (GetEnvironmentVariableW(L"CLAUDE_CONFIG_DIR",value,32768)) return fs::path(value);
    GetEnvironmentVariableW(L"USERPROFILE",value,32768);
    return fs::path(value)/L".claude";
}
json claudeIdentity() {
    wchar_t custom[32768]{};
    fs::path config;
    if (GetEnvironmentVariableW(L"CLAUDE_CONFIG_DIR",custom,32768)) config = fs::path(custom)/L".claude.json";
    else {
        wchar_t profile[32768]{}; GetEnvironmentVariableW(L"USERPROFILE",profile,32768);
        config = fs::path(profile)/L".claude.json";
    }
    auto j = json::parse(readFile(config,2*1024*1024),nullptr,false);
    return objectAt(j,"oauthAccount");
}
template<class T> struct SecretText {
    T value;
    ~SecretText() { if (!value.empty()) SecureZeroMemory(value.data(),value.size()*sizeof(typename T::value_type)); }
};
struct UsageError {
    std::wstring message;
    int retry = 60;
};
struct WebHandle {
    HINTERNET h{};
    ~WebHandle() { if (h) WinHttpCloseHandle(h); }
    operator HINTERNET() const { return h; }
};
json claudeGet(const wchar_t *path, const std::wstring &headers,
               const std::atomic<bool> &closing, std::stop_token stop) {
    auto check = [&] {
        if (closing || stop.stop_requested()) throw UsageError{L"Consulta cancelada"};
    };
    check();
    // Two fixed read-only HTTPS routes. Never follow redirects with the bearer,
    // change credentials, refresh OAuth, or call an inference endpoint.
    WebHandle session{WinHttpOpen(L"ArconteBar/1.0",WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,nullptr,nullptr,0)};
    if (!session.h) throw UsageError{L"No se pudo iniciar la conexión"};
    WinHttpSetTimeouts(session,2000,3000,3000,5000);
    WebHandle connection{WinHttpConnect(session,L"api.anthropic.com",INTERNET_DEFAULT_HTTPS_PORT,0)};
    WebHandle request{WinHttpOpenRequest(connection,L"GET",path,nullptr,WINHTTP_NO_REFERER,
                                        WINHTTP_DEFAULT_ACCEPT_TYPES,WINHTTP_FLAG_SECURE)};
    DWORD redirects = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
    if (!request.h || !WinHttpSetOption(request,WINHTTP_OPTION_REDIRECT_POLICY,&redirects,sizeof(redirects)))
        throw UsageError{L"No se pudo abrir la conexión"};
    if (!WinHttpSendRequest(request,headers.c_str(),DWORD(headers.size()),nullptr,0,0,0) ||
        !WinHttpReceiveResponse(request,nullptr)) throw UsageError{L"Sin conexión · vuelve a intentar"};
    check();
    DWORD status = 0, size = sizeof(status);
    WinHttpQueryHeaders(request,WINHTTP_QUERY_STATUS_CODE|WINHTTP_QUERY_FLAG_NUMBER,nullptr,&status,&size,nullptr);
    if (status == 401 || status == 403)
        throw UsageError{L"Renueva tu sesión en Claude Code",300};
    if (status == 429) {
        wchar_t value[64]{}; size = sizeof(value);
        int retry = 300;
        if (WinHttpQueryHeaders(request,WINHTTP_QUERY_CUSTOM,L"Retry-After",value,&size,nullptr)) {
            wchar_t *end = nullptr; long n = wcstol(value,&end,10);
            if (end != value && !*end) retry = int(std::clamp(n,60L,3600L));
        }
        throw UsageError{L"Claude pide esperar antes de actualizar",retry};
    }
    if (status != 200) throw UsageError{L"Servicio de uso no disponible",180};
    std::string body;
    const auto deadline = GetTickCount64()+6000;
    while (true) {
        check();
        char buffer[8192]; DWORD count = 0;
        if (GetTickCount64() >= deadline || !WinHttpReadData(request,buffer,sizeof(buffer),&count))
            throw UsageError{L"La consulta tardó demasiado",120};
        if (!count) break;
        if (body.size()+count > 256*1024) throw UsageError{L"Respuesta de uso no reconocida",300};
        body.append(buffer,count);
    }
    auto result = json::parse(body,nullptr,false);
    if (!result.is_object()) throw UsageError{L"Respuesta de uso no reconocida",300};
    return result;
}
Usage fetchClaude(const std::atomic<bool> &closing, std::stop_token stop) {
    Usage u;
    try {
        auto identity = claudeIdentity();
        u.account = wide(stringAt(identity,"emailAddress"));
        if (stringAt(identity,"accountUuid").empty())
            throw UsageError{L"Inicia sesión en Claude Code",300};
        SecretText<std::string> raw{readFile(claudeDirectory()/L".credentials.json",512*1024)};
        // Discard unrelated MCP credentials and the refresh token at parse time.
        auto credentials = json::parse(raw.value,[](int depth,json::parse_event_t event,json &v) {
            if (event != json::parse_event_t::key) return true;
            if (depth == 1) return v == "claudeAiOauth";
            if (depth == 2) return v == "accessToken" || v == "expiresAt";
            return true;
        },false);
        auto &auth = credentials["claudeAiOauth"];
        if (!auth.is_object() || !auth.contains("accessToken") || !auth["accessToken"].is_string())
            throw UsageError{L"Inicia sesión en Claude Code",300};
        SecretText<std::string> token{std::move(auth["accessToken"].get_ref<std::string&>())};
        if (token.value.empty() || token.value.size() > 16384 ||
            token.value.find_first_of("\r\n") != std::string::npos)
            throw UsageError{L"Sesión de Claude Code no disponible",300};
        auto expires = integerAt(auth,"expiresAt");
        if (expires > 0 && expires/1000 <= now()+5)
            throw UsageError{L"Renueva tu sesión en Claude Code",300};
        SecretText<std::wstring> headers{L"Authorization: Bearer "};
        for (unsigned char ch : token.value) headers.value.push_back(wchar_t(ch));
        headers.value += L"\r\nanthropic-beta: oauth-2025-04-20\r\nAccept: application/json\r\nCache-Control: no-cache\r\n";
        auto profile = claudeGet(L"/api/oauth/profile",headers.value,closing,stop);
        if (stringAt(objectAt(profile,"account"),"uuid") != stringAt(identity,"accountUuid") ||
            stringAt(objectAt(profile,"organization"),"uuid") != stringAt(identity,"organizationUuid"))
            throw UsageError{L"La sesión cambió · vuelve a abrir Claude Code",120};
        auto limits = claudeGet(L"/api/oauth/usage",headers.value,closing,stop);
        // A login switch during either request must never relabel the old quota.
        auto after = claudeIdentity();
        if (stringAt(after,"accountUuid") != stringAt(identity,"accountUuid") ||
            stringAt(after,"organizationUuid") != stringAt(identity,"organizationUuid"))
            throw UsageError{L"La cuenta cambió durante la consulta",60};
        return parseClaudeAccountUsage(identity,profile,limits,now());
    } catch (const UsageError &e) {
        u.source = e.message; u.retryAt = now()+e.retry;
    } catch (...) {
        u.source = L"No se pudo leer la sesión de Claude Code"; u.retryAt = now()+120;
    }
    return u;
}
} // namespace

bool usageFresh(const Usage &u, int64_t at) {
    return u.updated > 0 && u.updated <= at + 5 && at-u.updated <= u.maxAge &&
           (!u.reset || u.reset > at);
}
double usageAvailable(const Usage &u, int64_t at) {
    return usageFresh(u,at) && u.primary >= 0 && u.primary <= 100 ? 100-u.primary : -1;
}
std::wstring usageWindow(int minutes) {
    if (minutes == 10080) return L"Ventana semanal";
    if (minutes == 300) return L"Ventana de 5 horas";
    if (minutes <= 0) return L"Período no disponible";
    return minutes%60 == 0 ? L"Ventana de "+std::to_wstring(minutes/60)+L" horas" :
                            L"Ventana de "+std::to_wstring(minutes)+L" minutos";
}
Usage parseCodexUsage(const json &account, const json &limits, int64_t at) {
    Usage u;
    u.source = L"Cuenta o límites de Codex sin verificar";
    auto id = stringAt(objectAt(account,"workspaceRouting"),"chatgptAccountId");
    if (stringAt(objectAt(account,"account"),"type") != "chatgpt" || id.empty() ||
        id != stringAt(limits,"accountId")) return u;
    const auto &byId = objectAt(limits,"rateLimitsByLimitId");
    const auto &rate = byId.empty() ? objectAt(limits,"rateLimits") : objectAt(byId,"codex");
    if (stringAt(rate,"limitId") != "codex") return u;
    const auto &p = objectAt(rate,"primary"), &s = objectAt(rate,"secondary");
    u.primary = percentage(p,"usedPercent");
    u.weekly = percentage(s,"usedPercent");
    u.primaryMinutes = int(integerAt(p,"windowDurationMins"));
    u.secondaryMinutes = int(integerAt(s,"windowDurationMins"));
    u.reset = integerAt(p,"resetsAt");
    u.secondaryReset = integerAt(s,"resetsAt");
    u.updated = at;
    u.accountId = id;
    u.account = wide(stringAt(objectAt(account,"account"),"email"));
    u.source = L"Codex · cuenta actual verificada";
    u.checkpointAccount = quotaAccount("codex",stringAt(objectAt(account,"account"),"email"),id);
    codexCheckpointBalance(u,limits,byId);
    return u;
}
Usage parseClaudeUsage(const json &j, int64_t at) {
    Usage u;
    u.source = L"Claude Code · sin lectura reciente";
    u.updated = integerAt(j,"hub_updated");
    if (!usageFresh(u,at)) return u;
    const auto &rate = objectAt(j,"rate_limits");
    const auto &p = objectAt(rate,"five_hour"), &s = objectAt(rate,"seven_day");
    u.primary = percentage(p,"used_percentage");
    u.weekly = percentage(s,"used_percentage");
    u.primaryMinutes = 300; u.secondaryMinutes = 10080;
    u.reset = resetAt(p,"resets_at"); u.secondaryReset = resetAt(s,"resets_at");
    u.source = L"Claude Code · línea de estado local";
    return u;
}
Usage parseClaudeAccountUsage(const json &identity, const json &profile, const json &rate, int64_t at) {
    Usage u;
    u.source = L"Cuenta o límites de Claude sin verificar";
    const auto &account = objectAt(profile,"account"), &org = objectAt(profile,"organization");
    auto id = stringAt(identity,"accountUuid"), organization = stringAt(identity,"organizationUuid");
    if (id.empty() || organization.empty() || id != stringAt(account,"uuid") ||
        organization != stringAt(org,"uuid")) return u;
    u.accountId = id;
    u.account = wide(stringAt(account,"email"));
    u.checkpointAccount = quotaAccount("claude-code",id,organization);
    // Organization type can differ from the user's seat/subscription. Only
    // display an explicit server-provided plan name, never infer one from it.
    u.plan = wide(stringAt(org,"plan_display_name")).substr(0,48);
    if (rate.contains("limits") && rate["limits"].is_array()) {
        for (const auto &row : rate["limits"]) {
            if (u.limits.size() >= 8 || !row.is_object()) continue;
            double used = percentage(row,"percent");
            auto kind = stringAt(row,"kind"), group = stringAt(row,"group");
            if (used < 0 || (group != "session" && group != "weekly")) continue;
            const auto &scope = objectAt(row,"scope");
            auto model = stringAt(objectAt(scope,"model"),"display_name");
            auto surface = stringAt(objectAt(scope,"surface"),"display_name");
            std::wstring label = kind == "session" ? L"Sesión · 5 horas" :
                                 kind == "weekly_all" ? L"Semana · todos los modelos" :
                                 group == "weekly" ? L"Semana" : L"Sesión";
            if (!model.empty()) label += L" · "+wide(model).substr(0,48);
            if (!surface.empty()) label += L" · "+wide(surface).substr(0,48);
            bool active = row.contains("is_active") && row["is_active"].is_boolean() && row["is_active"].get<bool>();
            u.limits.push_back({label,used,group == "weekly" ? 10080 : 300,resetAt(row,"resets_at"),active});
        }
    } else {
        // Older servers publish the same percentages under fixed window keys.
        for (const auto &[key,label,minutes] : std::vector<std::tuple<const char*,const wchar_t*,int>>{
                {"five_hour",L"Sesión · 5 horas",300},{"seven_day",L"Semana · todos los modelos",10080}}) {
            const auto &row = objectAt(rate,key);
            double used = percentage(row,"utilization");
            if (used >= 0) u.limits.push_back({label,used,minutes,resetAt(row,"resets_at"),false});
        }
    }
    if (u.limits.empty()) { u.source = L"La cuenta no publica límites de suscripción"; return u; }
    // Respect the server's active limit; a scoped weekly row is not the global week.
    auto active = std::find_if(u.limits.begin(),u.limits.end(),[](const auto &x){ return x.active; });
    if (active == u.limits.end()) active = u.limits.begin();
    u.primary = active->used; u.primaryMinutes = active->minutes;
    u.primaryLabel = active->label; u.reset = active->reset;
    for (const auto &row : u.limits) if (row.minutes == 10080 && row.label == L"Semana · todos los modelos") {
        u.weekly = row.used; u.secondaryMinutes = 10080; u.secondaryReset = row.reset;
    }
    u.updated = at;
    u.source = L"Claude Code · cuenta verificada";
    const auto &extra = objectAt(rate,"extra_usage");
    if (extra.contains("is_enabled") && extra["is_enabled"] == false) {
        // Use the raw scope. A label is display text and cannot prove coverage.
        if (rate.contains("limits") && rate["limits"].is_array()) {
            int matches = 0;
            for (const auto &row : rate["limits"]) {
                if (!row.is_object() || stringAt(row,"kind") != "weekly_all" || stringAt(row,"group") != "weekly") continue;
                if (row.contains("scope") && !row["scope"].is_null()) {
                    const auto &scope = row["scope"];
                    if (!scope.is_object() || std::any_of(scope.begin(),scope.end(),[](const json &field){return !field.is_null();})) continue;
                }
                ++matches;
                u.checkpointUsed = percentage(row,"percent");
                u.checkpointReset = resetAt(row,"resets_at");
            }
            if (matches != 1) u.checkpointUsed = -1;
        } else {
            const auto &all = objectAt(rate,"seven_day");
            u.checkpointUsed = percentage(all,"utilization");
            u.checkpointReset = resetAt(all,"resets_at");
        }
    }
    return u;
}
json quotaPool(const Usage &u) {
    if (u.checkpointAccount.empty() || u.checkpointUsed < 0 || u.checkpointUsed > 100 ||
        u.updated <= 0 || u.checkpointReset <= u.updated) return nullptr;
    return {{"account",u.checkpointAccount},{"remainingPercent",100-u.checkpointUsed},
            {"observedAt",u.updated},{"expiresAt",std::min(u.updated+u.maxAge,u.checkpointReset)},{"resetsAt",u.checkpointReset}};
}

void App::publishQuotaPools() {
    // Also called on consent changes on the UI thread. Serializing the capture
    // and replacement prevents an older polling result overwriting a revocation.
    std::lock_guard lock(metricsMutex);
    auto pools = json::object();
    if (!closing && store.setting("codex_usage_enabled","0") == "1") pools["codex"] = quotaPool(codex);
    if (!closing && store.setting("claude_usage_enabled","0") == "1") pools["claude-code"] = quotaPool(claude);
    try { atomicWrite(dataRoot()/L"global-quota-pools-v1.json",json{{"version",1},{"pools",pools}}.dump()); }
    catch (...) { /* An unavailable profile cannot publish. Existing samples have a bounded lifetime. */ }
}
int usageInterval(const std::string &value, int fallback) {
    if (value == "60") return 60;
    if (value == "120") return 120;
    if (value == "300") return 300;
    return fallback;
}
void App::pollUsage() {
    usageWorker = std::jthread([this](std::stop_token stop) {
        ULONGLONG nextCodex = 0, nextClaude = 0, lastCodex = 0, lastClaude = 0;
        ULONGLONG nextIdentityCheck = 0;
        unsigned pending = 0;
        publishQuotaPools();
        while (!stop.stop_requested() && !closing) {
            bool changed = false;
            pending |= usageRefresh.exchange(0);
            if (GetTickCount64() >= nextIdentityCheck && store.setting("claude_usage_enabled","0") == "1") {
                std::string activeAccount;
                try {
                    const auto identity = claudeIdentity();
                    activeAccount = quotaAccount("claude-code",stringAt(identity,"accountUuid"),stringAt(identity,"organizationUuid"));
                } catch (...) { /* A temporarily unreadable identity cannot attest a pool. */ }
                {
                    std::lock_guard lock(metricsMutex);
                    if (!claude.checkpointAccount.empty() && activeAccount != claude.checkpointAccount) {
                        claude = {}; claude.source = L"Cuenta cambiada · verificando…";
                        nextClaude = 0; pending |= 2; changed = true;
                    }
                }
                if (changed) publishQuotaPools();
                nextIdentityCheck = GetTickCount64()+10000;
            }
            for (unsigned bit : {1u,2u}) {
                auto &next = bit == 1 ? nextCodex : nextClaude;
                auto &last = bit == 1 ? lastCodex : lastClaude;
                auto &usage = bit == 1 ? codex : claude;
                std::string prefix = bit == 1 ? "codex" : "claude";
                int seconds = usageInterval(store.setting(prefix+"_usage_seconds"),bit == 1 ? 60 : 120);
                if (store.setting(prefix+"_usage_enabled","0") != "1") {
                    std::lock_guard lock(metricsMutex);
                    if (usage.source != L"Conexión pausada en Ajustes") {
                        usage = {}; usage.source = L"Conexión pausada en Ajustes"; changed = true;
                    }
                    pending &= ~bit; next = 0;
                    continue;
                }
                if (GetTickCount64() < next && !(pending & bit)) continue;
                // Coalesce repeated clicks; respect a server-requested cooldown.
                unsigned revision;
                { std::lock_guard lock(metricsMutex);
                  if ((last && GetTickCount64()-last < 15000) || usage.retryAt > now()) continue;
                  revision = usageConsentRevision[bit-1];
                  usage.refreshing = true; }
                if (!closing) PostMessageW(bar,WM_REFRESH,1,0);
                pending &= ~bit; last = GetTickCount64();
                auto result = bit == 1 ? fetchCodex(closing,stop) : fetchClaude(closing,stop);
                result.maxAge = seconds+120;
                if (store.setting(prefix+"_usage_enabled","0") != "1") {
                    result = {}; result.source = L"Conexión pausada en Ajustes";
                }
                {
                    std::lock_guard lock(metricsMutex);
                    if (usageConsentRevision[bit-1] != revision) { last = 0; next = 0; continue; }
                    usage = std::move(result);
                }
                next = GetTickCount64()+seconds*1000;
                changed = true;
            }
            if (changed && !closing) {
                publishQuotaPools();
                PostMessageW(bar,WM_REFRESH,1,0);
            }
            std::mutex mutex; std::unique_lock lock(mutex); std::condition_variable_any cv;
            cv.wait_for(lock,stop,std::chrono::seconds(2),[]{ return false; });
        }
    });
}
} // namespace hub
