// Arconte Hub -> ARCONTE Desktop (E8-4).
// La barra lee el archivo de encuentro que Desktop publica mientras el conector está activado
// y habla con él por HTTP en 127.0.0.1 con la llave del turno. Sin sondeo: solo cuando el
// usuario elige «Enviar a ARCONTE…». Lo enviado entra en ARCONTE como borrador no confiable.
#include "hub.hpp"
#include <winhttp.h>
#include <wincrypt.h>
#include <nlohmann/json.hpp>
#include <fstream>

namespace hub {
namespace {
using json = nlohmann::json;

struct NetHandle {
    HINTERNET h{};
    ~NetHandle() {
        if (h)
            WinHttpCloseHandle(h);
    }
};

struct HubEndpoint {
    INTERNET_PORT port = 0;
    std::string token;
};

struct HubReply {
    DWORD status = 0;
    json body;
};

fs::path hubEndpointPath() {
    wchar_t buf[32768];
    DWORD n = GetEnvironmentVariableW(L"ARCONTE_HUB_ENDPOINT", buf, 32768);
    if (n && n < 32768) {
        std::wstring raw(buf, n);
        fs::path custom(raw);
        if (raw.starts_with(L"\\\\") || raw.starts_with(L"//") || !custom.is_absolute())
            throw std::runtime_error("ARCONTE_HUB_ENDPOINT debe ser una ruta local absoluta.");
        return custom;
    }
    PWSTR p = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &p)))
        throw std::runtime_error("No se encontró la carpeta local del usuario.");
    fs::path r = fs::path(p) / L"ARCONTE" / L"state" / L"local-bridge" / L"endpoint-v1.json";
    CoTaskMemFree(p);
    return r;
}

std::optional<HubEndpoint> readHubEndpoint() {
    auto path = hubEndpointPath();
    std::error_code ec;
    if (!fs::is_regular_file(fs::symlink_status(path, ec)) || fs::file_size(path, ec) > 4096)
        return std::nullopt;
    std::ifstream in(path, std::ios::binary);
    std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    auto doc = json::parse(text, nullptr, false);
    if (doc.is_discarded() || !doc.is_object() || doc.value("format", "") != "arconte-hub-endpoint" ||
        doc.value("version", 0) != 1 || doc.value("protocolVersion", "") != "1.0.0" ||
        doc.value("host", "") != "127.0.0.1")
        return std::nullopt;
    int port = doc.value("port", 0);
    std::string token = doc.value("token", "");
    if (port <= 0 || port > 65535 || token.size() < 32 || token.size() > 128)
        return std::nullopt;
    for (char c : token)
        if (!(isalnum(static_cast<unsigned char>(c)) || c == '-' || c == '_'))
            return std::nullopt;
    return HubEndpoint{static_cast<INTERNET_PORT>(port), token};
}

HubReply hubCall(const HubEndpoint &endpoint, const wchar_t *verb, const wchar_t *path, const std::string &body) {
    NetHandle session{WinHttpOpen(L"ArconteBar/1.0 Hub", WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME,
                                  WINHTTP_NO_PROXY_BYPASS, 0)};
    if (!session.h)
        throw std::runtime_error("No se pudo preparar la conexión con ARCONTE.");
    WinHttpSetTimeouts(session.h, 3000, 3000, 10000, 10000);
    NetHandle connection{WinHttpConnect(session.h, L"127.0.0.1", endpoint.port, 0)};
    if (!connection.h)
        throw std::runtime_error("ARCONTE no responde. Ábrelo y comprueba que el Puente local esté activado.");
    NetHandle request{WinHttpOpenRequest(connection.h, verb, path, nullptr, WINHTTP_NO_REFERER,
                                         WINHTTP_DEFAULT_ACCEPT_TYPES, 0)};
    if (!request.h)
        throw std::runtime_error("No se pudo preparar la solicitud a ARCONTE.");
    DWORD redirectPolicy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
    if (!WinHttpSetOption(request.h, WINHTTP_OPTION_REDIRECT_POLICY, &redirectPolicy, sizeof(redirectPolicy)))
        throw std::runtime_error("No se pudo limitar la conexión al equipo local.");
    std::wstring headers = L"Authorization: Bearer " + wide(endpoint.token) + L"\r\n";
    if (!body.empty())
        headers += L"Content-Type: application/json\r\n";
    if (!WinHttpSendRequest(request.h, headers.c_str(), static_cast<DWORD>(-1L),
                            body.empty() ? WINHTTP_NO_REQUEST_DATA : const_cast<char *>(body.data()),
                            static_cast<DWORD>(body.size()), static_cast<DWORD>(body.size()), 0) ||
        !WinHttpReceiveResponse(request.h, nullptr))
        throw std::runtime_error("ARCONTE no responde. Ábrelo y comprueba que el Puente local esté activado.");
    DWORD status = 0, size = sizeof(status);
    WinHttpQueryHeaders(request.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
                        &status, &size, WINHTTP_NO_HEADER_INDEX);
    std::string text;
    for (;;) {
        DWORD available = 0;
        if (!WinHttpQueryDataAvailable(request.h, &available))
            throw std::runtime_error("Se interrumpió la respuesta de ARCONTE.");
        if (!available)
            break;
        if (text.size() + available > 1024 * 1024)
            throw std::runtime_error("La respuesta de ARCONTE es demasiado grande.");
        std::string chunk(available, '\0');
        DWORD read = 0;
        if (!WinHttpReadData(request.h, chunk.data(), available, &read) || !read)
            throw std::runtime_error("No se recibió la respuesta completa de ARCONTE.");
        text.append(chunk.data(), read);
    }
    auto parsed = json::parse(text, nullptr, false);
    return {status, parsed.is_discarded() ? json::object() : parsed};
}

std::runtime_error hubFailure(const HubReply &reply) {
    if (reply.status == 403)
        return std::runtime_error("ARCONTE rechazó la llave de la barra. Desactiva y vuelve a activar el Puente local.");
    auto message = reply.body.is_object() ? reply.body.value("errorMessage", std::string{}) : std::string{};
    return std::runtime_error(message.empty() ? "ARCONTE no aceptó el envío." : message);
}

std::string shortPreview(const std::string &text, size_t limit) {
    std::wstring w = wide(text);
    for (auto &c : w)
        if (c == L'\r' || c == L'\n' || c == L'\t')
            c = L' ';
    if (w.size() > limit)
        w = w.substr(0, limit) + L"…";
    return utf8(w);
}

std::string sizeLabel(size_t bytes) {
    if (bytes < 1024)
        return std::to_string(bytes) + " B";
    char buf[32];
    snprintf(buf, sizeof(buf), "%.1f KB", bytes / 1024.0);
    return buf;
}
} // namespace

// El orden y la fecha cambian al fijar o volver a copiar el mismo elemento.
std::string hubRequestId(const Item &item, const std::string &projectId) {
    const auto encoded = json::array({item.id, item.body, item.path, projectId}).dump();
    BYTE digest[32];
    DWORD length = sizeof(digest);
    if (!CryptHashCertificate2(L"SHA256", 0, nullptr, reinterpret_cast<const BYTE *>(encoded.data()),
                               static_cast<DWORD>(encoded.size()), digest, &length) || length != sizeof(digest))
        throw std::runtime_error("No se pudo identificar el envío al proyecto.");
    std::ostringstream id;
    id << "bar-" << std::hex << std::setfill('0');
    for (BYTE value : digest)
        id << std::setw(2) << unsigned(value);
    return id.str();
}

void App::sendToArconte() {
    auto item = store.get(selected);
    if (!item) {
        notice(L"Selecciona un elemento del historial.");
        return;
    }
    if (item->collection == "files") {
        notice(L"Para enviar archivos usa «Elegir archivo» en Puente local de ARCONTE.");
        return;
    }
    if (item->body.empty() && item->path.empty()) {
        notice(L"Ese elemento no tiene contenido para enviar.");
        return;
    }
    std::optional<HubEndpoint> endpoint;
    try {
        endpoint = readHubEndpoint();
    } catch (const std::exception &e) {
        notice(wide(e.what()));
        return;
    }
    if (!endpoint) {
        notice(L"ARCONTE no está conectado. Ábrelo y activa «Puente local» en Configuración → Integraciones.");
        return;
    }
    auto projects = std::make_shared<std::vector<std::pair<std::string, std::string>>>();
    auto target = *endpoint;
    launchJob(
        [target, projects] {
            auto reply = hubCall(target, L"GET", L"/v1/hello", "");
            if (reply.status != 200)
                throw hubFailure(reply);
            if (!reply.body.value("ok", false) || reply.body.value("protocolVersion", "") != "1.0.0")
                throw std::runtime_error("La versión del Puente local no es compatible.");
            if (!reply.body.value("enabled", false))
                throw std::runtime_error("El Puente local está desactivado en ARCONTE (Configuración → Integraciones).");
            for (const auto &p : reply.body.value("projects", json::array()))
                if (p.is_object() && p.contains("id") && p.contains("name"))
                    projects->emplace_back(p.value("id", ""), p.value("name", ""));
            if (projects->empty())
                throw std::runtime_error("ARCONTE todavía no tiene proyectos registrados.");
        },
        [this, target, projects, it = *item] {
            // Vista previa y destino: el usuario ve qué se envía y elige el proyecto.
            const bool isFile = it.body.empty() && !it.path.empty();
            std::string what = isFile ? utf8(fs::path(wide(it.path)).filename().wstring())
                                      : shortPreview(it.body, 60) + " · " + sizeLabel(it.body.size());
            HMENU m = CreatePopupMenu();
            AppendMenuW(m, MF_STRING | MF_GRAYED, 0, (L"Enviar a ARCONTE: " + wide(what)).c_str());
            AppendMenuW(m, MF_SEPARATOR, 0, nullptr);
            const UINT first = 40000;
            for (size_t i = 0; i < projects->size() && i < 40; ++i)
                AppendMenuW(m, MF_STRING, first + static_cast<UINT>(i), wide((*projects)[i].second).c_str());
            AppendMenuW(m, MF_SEPARATOR, 0, nullptr);
            AppendMenuW(m, MF_STRING, 1, L"Cancelar");
            POINT pt{};
            GetCursorPos(&pt);
            HWND owner = panel && IsWindow(panel) ? panel : bar;
            SetForegroundWindow(owner);
            UINT chosen = TrackPopupMenu(m, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON, pt.x, pt.y, 0, owner, nullptr);
            DestroyMenu(m);
            if (chosen < first || chosen >= first + projects->size()) {
                notice(L"Envío cancelado. No se escribió nada en ARCONTE.");
                return;
            }
            auto project = (*projects)[chosen - first];
            std::string requestId;
            try {
                requestId = hubRequestId(it, project.first);
            } catch (const std::exception &e) {
                notice(wide(e.what()));
                return;
            }
            json payload;
            const wchar_t *route = L"/v1/text";
            if (isFile) {
                route = L"/v1/file";
                payload = {{"requestId", requestId}, {"projectId", project.first}, {"sourcePath", it.path}, {"mode", "copy"}};
            } else {
                const bool isLink = it.body.rfind("http://", 0) == 0 || it.body.rfind("https://", 0) == 0;
                payload = {{"requestId", requestId},
                           {"projectId", project.first},
                           {"kind", isLink && it.body.find_first_of(" \r\n") == std::string::npos ? "link" : "text"},
                           {"title", shortPreview(it.title.empty() ? it.body : it.title, 80)},
                           {"content", it.body}};
            }
            auto body = payload.dump();
            auto projectName = wide(project.second);
            launchJob(
                [target, route, body, requestId, projectId = project.first] {
                    auto reply = hubCall(target, L"POST", route, body);
                    if (reply.status != 200 || !reply.body.value("ok", false))
                        throw hubFailure(reply);
                    const auto ack = reply.body.value("item", json::object());
                    if (ack.value("requestId", "") != requestId || ack.value("projectId", "") != projectId)
                        throw std::runtime_error("ARCONTE no confirmó el envío. Vuelve a intentarlo.");
                },
                [this, projectName] {
                    balloon(L"Enviado a ARCONTE",
                            L"Quedó como borrador en «" + projectName + L"». No se inició ningún agente.");
                });
        });
}
} // namespace hub
