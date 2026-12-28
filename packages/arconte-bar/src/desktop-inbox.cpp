#include "hub.hpp"
#include "bar-icons.hpp"

namespace hub {
// A pipe belongs to one Desktop launch. No listener, disk mailbox or credentials.
bool App::sendDesktop(const std::string &command) {
    if (!desktopAttached || (!desktopOnline && command != "ready")) return false;
    auto line = command + '\n';
    DWORD written = 0;
    return WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), line.data(), DWORD(line.size()), &written, nullptr) &&
           written == line.size();
}

void App::readDesktop() {
    HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    DWORD available = 0, received = 0;
    char bytes[2048];
    if (!PeekNamedPipe(input, nullptr, 0, nullptr, &available, nullptr) ||
        (available && !ReadFile(input, bytes, std::min<DWORD>(available, sizeof(bytes)), &received, nullptr))) {
        KillTimer(bar, 3);
        desktopOnline = false;
        reviewId.clear();
        // A companion instance must not retain stale controls or block a fresh launch.
        PostMessageW(bar, WM_CLOSE, 0, 0);
        return;
    }
    desktopBuffer.append(bytes, received);
    for (auto cut = desktopBuffer.find('\n'); cut != std::string::npos; cut = desktopBuffer.find('\n')) {
        auto message = json::parse(desktopBuffer.substr(0, cut), nullptr, false);
        desktopBuffer.erase(0, cut + 1);
        if (message.is_object()) desktopMessage(message);
    }
    if (desktopBuffer.size() > 4096) desktopBuffer.clear();
    if (available <= received && agentPopups.due(GetTickCount64())) announceAgent();
}

void App::announceAgent(const std::wstring &label) {
    if (agentPopups.managed()) return;
    const bool enabled = desktopOnline && !hidden && !(panel && page == Inbox) &&
        store.setting("desktop_alerts", "1") == "1";
    auto text = agentPopups.take(GetTickCount64(), enabled, label);
    if (!text.empty()) balloon(L"ARCONTE", text + L". Consulta la actividad en la campana.");
}

namespace {
bool isReference(const std::string &value) {
    if (value.size()!=36) return false;
    for (size_t i=0; i<value.size(); ++i) {
        const bool separator=i==8 || i==13 || i==18 || i==23;
        if (separator ? value[i]!='-' : !std::isxdigit(static_cast<unsigned char>(value[i]))) return false;
    }
    return true;
}
std::wstring agentLabel(const std::string &name) {
    if (name == "codex") return L"Codex";
    if (name == "claude-code") return L"Claude Code";
    if (name == "antigravity") return L"Antigravity";
    if (name == "opencode") return L"OpenCode";
    if (name == "kimi") return L"Kimi";
    if (name == "deepseek") return L"DeepSeek";
    return L"ARCONTE";
}
std::wstring statusLabel(const std::string &code) {
    if (code == "succeeded") return L"Trabajo terminado";
    if (code == "failed") return L"El trabajo falló";
    if (code == "interrupted") return L"Trabajo interrumpido";
    if (code == "cancelled") return L"Trabajo cancelado";
    if (code == "waiting-input") return L"Falta tu respuesta";
    if (code == "waiting-quota") return L"En espera de cuota";
    if (code == "permission") return L"Permiso pendiente";
    if (code == "review") return L"Revisión pendiente";
    if (code == "question") return L"Pregunta pendiente";
    if (code == "running") return L"Trabajando";
    if (code == "idle") return L"Actividad";
    return {};
}
int noticeIcon(const std::string &code) {
    if (code == "succeeded") return SuccessIcon;
    if (code == "question" || code == "waiting-input") return PromptIcon;
    if (code == "permission" || code == "review") return ApproveIcon;
    if (code == "failed" || code == "interrupted") return ErrorIcon;
    return OffIcon;
}

// Only offer the automatic handoff from a packaged installation. Pin the complete
// chain while starting its sibling executable. Never search PATH or accept arguments.
bool connectInstalled() {
    const auto directory = exeDir(), resources = directory.parent_path(), install = resources.parent_path();
    if (directory.filename()!=L"arconte-bar" || resources.filename()!=L"resources" ||
        !directory.is_absolute() || directory.native().starts_with(L"\\") ||
        GetDriveTypeW(directory.root_path().c_str())!=DRIVE_FIXED) return false;
    struct Pins {
        std::vector<HANDLE> handles;
        ~Pins() { for (auto h:handles) CloseHandle(h); }
        bool pin(const fs::path &path, bool folder) {
            auto h=CreateFileW(path.c_str(),FILE_READ_ATTRIBUTES,FILE_SHARE_READ|(folder ? FILE_SHARE_WRITE : 0),
                               nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT|FILE_FLAG_BACKUP_SEMANTICS,nullptr);
            if (h==INVALID_HANDLE_VALUE) return false;
            handles.push_back(h);
            BY_HANDLE_FILE_INFORMATION data{};
            return GetFileInformationByHandle(h,&data) && !(data.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT) &&
                   bool(data.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY)==folder && (folder || data.nNumberOfLinks==1);
        }
    } pins;
    auto path=directory.root_path();
    for (const auto &part: directory.relative_path()) {
        path/=part;
        if (!pins.pin(path,true)) return false;
    }
    auto target=install/L"ARCONTE.exe";
    if (!pins.pin(directory/L"ArconteBar.exe",false) || !pins.pin(resources/L"app.asar",false) ||
        !pins.pin(target,false)) return false;
    std::wstring command=L"\""+target.wstring()+L"\" --connect-bar";
    STARTUPINFOW startup{sizeof(startup)};
    PROCESS_INFORMATION process{};
    if (!CreateProcessW(target.c_str(),command.data(),nullptr,nullptr,FALSE,0,nullptr,install.c_str(),&startup,&process))
        return false;
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return true;
}
} // namespace

std::wstring App::activityLabel(bool compact) const {
    if (!desktopOnline) return compact ? L"Sin conectar" : L"Conectar con ARCONTE";
    if (!reviewId.empty()) return compact ? L"Permiso" : reviewAgent + L" · " + L"Permiso";
    if (!centerOnline || attention=="idle") return compact ? L"Actividad" : L"Centro de actividad";
    const auto who = compact ? std::wstring() : agentLabel(attentionAgent)+L" · ";
    if (attention=="question") return who+L"Responder";
    if (attention=="review") return who+L"Revisar";
    if (attention=="permission") return who+L"Permiso";
    if (attention=="succeeded") return who+L"Terminado";
    if (attention=="failed") return who+L"Falló";
    if (attention=="cancelled") return who+L"Cancelado";
    return who+L"Trabajando";
}

void App::openActivity() {
    if (!desktopOnline) { showPanel(Inbox); return; }
    // No capability or approval decision crosses this pipe. Both shortcuts
    // request the trusted surface of the launching Desktop.
    if (reviewId.empty() && !centerOnline) { action(Inbox); return; }
    if (sendDesktop(reviewId.empty() ? "inbox" : "review "+reviewId)) {
        closePanel();
        return;
    }
    notice(L"La solicitud cambió. Revisa ARCONTE.");
}

void App::desktopMessage(const json &msg) {
    auto token = [&](const char *name) {
        auto it = msg.find(name);
        return it != msg.end() && it->is_string() ? it->get<std::string>() : std::string{};
    };
    const auto kind = token("kind");
    const bool opened = panel && page == Inbox;
    auto remember = [&](const std::string &status, const std::string &agent, bool project, bool center,
                        const std::string &ref=std::string{}) {
        if (!ref.empty()) {
            if (std::find(recentRefs.begin(),recentRefs.end(),ref)!=recentRefs.end()) {
                for (auto &row:alerts) if (row.ref==ref) row.status=status;
                return;
            }
            recentRefs.push_back(ref);
            if (recentRefs.size()>64) recentRefs.erase(recentRefs.begin());
        }
        SYSTEMTIME t;
        GetLocalTime(&t);
        wchar_t when[8];
        swprintf_s(when,L"%02u:%02u",t.wHour,t.wMinute);
        alerts.insert(alerts.begin(), Alert{when,status,agent,project,center,ref});
        if (alerts.size() > 6) alerts.pop_back();
        if (!opened) unread=std::min(6u, unread+1);
        announceAgent(center ? agentLabel(agent)+L" · "+statusLabel(status) : statusLabel(status));
    };
    if (kind == "online" && !desktopOnline) {
        desktopOnline = true;
        agentPopups.negotiate(GetTickCount64());
        sendDesktop("center-v1");
        sendDesktop("push-v1");
    } else if (kind == "push-managed" && desktopOnline && msg.size()==1 && !agentPopups.managed()) {
        // Desktop owns push preferences for this pipe only. Do not rewrite
        // desktop_alerts, which is still used when an older Desktop starts us.
        agentPopups.manage();
    } else if (kind == "theme" && desktopOnline) {
        syncThemeFromDesktop(true);
        layout();
        return;
    } else if (kind == "permission" && desktopOnline) {
        auto id = token("id");
        if (!isReference(id) || reviewId==id) return;
        reviewAgent = agentLabel(token("agent"));
        reviewId = id;
        announceAgent(reviewAgent + L" solicita permiso");
    } else if (kind == "resolved" && !reviewId.empty() && token("id") == reviewId) {
        agentPopups.resolved(reviewAgent + L" solicita permiso");
        reviewId.clear();
    } else if (kind == "attention" && desktopOnline) {
        auto state=token("status"), agent=token("agent");
        auto count=msg.find("pending");
        if (statusLabel(state).empty() || state=="waiting-input" || state=="waiting-quota" || state=="interrupted" ||
            count==msg.end() || !count->is_number_unsigned()) return;
        if (agent!="codex" && agent!="claude-code" && agent!="antigravity") agent="other";
        auto nextCount=unsigned(std::min<uint64_t>(999,count->get<uint64_t>()));
        auto ref=token("ref");
        if (!isReference(ref)) ref.clear();
        if (centerOnline && state==attention && attentionAgent==agent && pendingCount==nextCount && attentionRef==ref) return;
        const bool changed=state!=attention || attentionAgent!=agent || nextCount>pendingCount || ref!=attentionRef;
        centerOnline=true;
        attention=state;
        attentionAgent=agent;
        attentionRef=ref;
        pendingCount=nextCount;
        if (changed && state!="idle" && state!="running" && (reviewId.empty() || state!="permission"))
            remember(state,agent,false,true,ref);
    } else if (kind == "status" && desktopOnline) {
        auto code=token("status");
        if (code!="succeeded" && code!="failed" && code!="interrupted" && code!="cancelled" &&
            code!="waiting-input" && code!="waiting-quota") return;
        remember(code,"other",msg.contains("project") && msg["project"]==true,false);
    } else return;
    layout();
    if (opened) {
        // A new arrival invalidates old controls. Never transfer keyboard focus
        // to a decision, particularly when an older request has just expired.
        const bool hadFocus=IsChild(panel,GetFocus());
        buildPanel();
        if (hadFocus && panel && GetForegroundWindow()==panel) SetFocus(GetNextDlgTabItem(panel,nullptr,FALSE));
    }
}

void App::inboxPanel(int w) {
    agentPopups.dismiss();
    title(L"Notificaciones", !desktopOnline ? L"Sin conexión con ARCONTE" :
        inboxHotkey ? L"Esta sesión    ·    Ctrl + Alt + N" : L"Actividad de esta sesión");
    int y = 84;
    if (!desktopOnline) {
        style(label(L"Conecta el chat con la Barra", 22, y, w, 28),Section);
        label(L"Recibe avisos al terminar un trabajo, contesta preguntas y revisa permisos sin abrir la ventana principal.",22,y+32,w,88);
        style(button(L"Conectar con ARCONTE",22,y+132,w,42,[this] {
            if (!desktopAttached && !desktopOnline && connectInstalled()) {
                PostMessageW(bar,WM_CLOSE,0,0);
            } else {
                notice(L"No se pudo conectar. Cierra la Barra y ábrela desde ARCONTE.");
            }
        }),Primary,ConnectBar);
        style(label(L"ARCONTE volverá a abrir la Barra. Tus ajustes se conservarán.",22,y+185,w,72),Muted);
        return;
    }
    if (!reviewId.empty()) {
        style(label(reviewAgent + L" solicita permiso", 22, y, w, 24), Section);
        style(label(L"Revisa la cuenta, el proyecto y la acción antes de decidir.",22,y+25,w,50),Muted);
        const auto request=reviewId;
        style(button(L"Revisar permiso",22,y+79,w,40,[this,request] {
            if (reviewId==request) openActivity();
        }),Primary,ApproveIcon);
        style(button(L"Denegar",22,y+127,w,36,[this,request] {
            if (reviewId==request && sendDesktop("deny "+request)) closePanel();
        }),Destructive);
        y+=181;
    } else if (centerOnline) {
        const auto cta = attention=="question" || attention=="succeeded" ? L"Ver y responder" :
            attention=="permission" ? L"Revisar permiso" : attention=="review" ? L"Revisar propuesta" : L"Abrir actividad";
        style(button(cta,22,y,w,40,[this] { openActivity(); }),Primary,
            attention=="permission" || attention=="review" ? int(ApproveIcon) : DesktopChat);
        y+=56;
    }
    if (agentPopups.managed()) {
        style(button(L"Configurar avisos",22,y,w,36,[this] {
            if (desktopOnline && agentPopups.managed() && sendDesktop("notification-settings")) closePanel();
        }),Ghost,Settings);
        y+=48;
    }
    style(label(L"Actividad reciente",22,y,w-86,26),Section);
    if (!alerts.empty()) {
        style(button(L"Limpiar",22+w-78,y-4,78,30,[this] {
            alerts.clear(); unread=0; layout(); buildPanel();
            SetFocus(GetNextDlgTabItem(panel,nullptr,FALSE));
        }),Ghost);
    }
    y+=36;
    if (alerts.empty()) {
        style(label(L"Aquí verás cuándo termina un trabajo o necesita tu atención.",22,y,w,54),Muted);
        y+=65;
    }
    for (const auto &alert : alerts) {
        auto where = alert.center ? agentLabel(alert.agent) : std::wstring(alert.project ? L"Proyectos" : L"Tareas");
        auto label = (alert.status=="permission" ? std::wstring(L"Solicitud de permiso") : statusLabel(alert.status))+
            L"\n"+alert.time+L"   ·   "+where;
        style(button(label,22,y,w,50,[this,project=alert.project,center=alert.center,ref=alert.ref] {
            if (center) {
                if (sendDesktop(ref.empty() ? "inbox" : "inbox "+ref)) closePanel();
            } else if (sendDesktop(project ? "projects" : "tasks")) closePanel();
        }),NoticeRow,noticeIcon(alert.status));
        y+=56;
    }
    if (agentPopups.managed()) return;
    const bool popups = store.setting("desktop_alerts", "1") == "1";
    style(button(popups ? L"Silenciar avisos emergentes" : L"Activar avisos emergentes",22,y+8,w,36,[this,popups] {
        if (agentPopups.managed()) return;
        store.settingSet("desktop_alerts",popups ? "0" : "1");
        buildPanel();
        SetFocus(GetNextDlgTabItem(panel,nullptr,FALSE));
    }),Ghost,popups ? int(QuietIcon) : Inbox);
}
} // namespace hub
