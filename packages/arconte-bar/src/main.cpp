#include "hub.hpp"
#include "panel-layout.hpp"
#include "bar-icons.hpp"
#include <uxtheme.h>
#include <psapi.h>
#include <winrt/base.h>
#include <condition_variable>
namespace hub {
static D2D1_COLOR_F color(COLORREF c, float alpha = 1) {
    return D2D1::ColorF(GetRValue(c) / 255.f, GetGValue(c) / 255.f, GetBValue(c) / 255.f, alpha);
}
// Match the approved marks in ui/icons.tsx and forja.svg at taskbar size.
static void studioMark(ID2D1Factory *factory, ID2D1RenderTarget *canvas, ID2D1SolidColorBrush *brush,
                       int action, float x, float y, bool light) {
    const bool ink = action == DesktopLienzo;
    auto p = [&](float u, float v) {
        return ink ? D2D1::Point2F(x+(u-7)*20/242.f, y+(v-21)*20/242.f)
                   : D2D1::Point2F(x+u*20/24.f, y+v*20/24.f);
    };
    auto shape = [&](auto draw) {
        ComPtr<ID2D1PathGeometry> path;
        ComPtr<ID2D1GeometrySink> sink;
        if (FAILED(factory->CreatePathGeometry(&path)) || FAILED(path->Open(&sink))) return;
        draw(sink.Get());
        sink->EndFigure(D2D1_FIGURE_END_CLOSED);
        if (SUCCEEDED(sink->Close())) canvas->FillGeometry(path.Get(), brush);
    };
    if (ink) {
        shape([&](ID2D1GeometrySink *s) {
            s->BeginFigure(p(17,214), D2D1_FIGURE_BEGIN_FILLED);
            auto curve = [&](float a, float b, float c, float d, float u, float v) {
                s->AddBezier(D2D1::BezierSegment(p(a,b),p(c,d),p(u,v)));
            };
            curve(16,208,39,195,67,178); curve(85,166,109,149,115,139);
            curve(119,133,116,128,110,128); curve(102,129,94,129,93,124);
            curve(90,116,96,106,104,97); curve(118,82,137,71,156,67);
            curve(176,63,190,67,197,74); curve(204,82,203,95,199,104);
            curve(194,117,182,127,175,132); curve(145,152,105,172,51,195);
            curve(96,185,129,173,154,161); curve(174,150,197,136,211,136);
            curve(227,133,235,140,235,152); curve(236,168,226,182,213,194);
            curve(192,211,169,217,149,218); s->AddLine(p(36,218)); curve(23,218,16,218,17,214);
            s->EndFigure(D2D1_FIGURE_END_CLOSED);
            s->BeginFigure(p(168,145),D2D1_FIGURE_BEGIN_FILLED);
            curve(182,130,210,104,219,82); s->AddLine(p(239,81));
            curve(234,99,221,113,209,123); curve(197,133,181,143,168,145);
        });
    } else {
        auto polygon = [&](std::initializer_list<D2D1_POINT_2F> points) {
            shape([&](ID2D1GeometrySink *s) {
                s->BeginFigure(*points.begin(), D2D1_FIGURE_BEGIN_FILLED);
                s->AddLines(points.begin()+1, UINT32(points.size()-1));
            });
        };
        polygon({p(7,11),p(16,11),p(16,14),p(7,14)});
        polygon({p(15,9),p(20,9),p(19,12),p(20,16),p(16,16),p(16,11),p(15,10)});
        auto saved = brush->GetColor();
        brush->SetColor(color(light ? RGB(154,73,38) : RGB(228,174,137)));
        polygon({p(8,3),p(21,3),p(17,7),p(10,7),p(7,10),p(7,18),p(3,22),p(3,8)});
        brush->SetColor(saved);
    }
}

std::wstring glyph(int a) {
    if (a >= 100000)
        return L"\uE8A7";
    switch (a) {
    case DesktopChat: return L"\uE8F2";
    case DesktopLienzo: return L"\uE70F";
    case DesktopForge: return L"\uE90F";
    case Inbox: return L"\uEA8F";
    case Home:
        return L"\uE80F";
    case Performance:
        return L"\uE950";
    case Codex:
        return L"\uE943";
    case Claude:
        return L"\uEA80";
    case Search:
        return L"\uE721";
    case Tools:
        return L"\uE71D";
    case Notes:
        return L"\uE70B";
    case Tasks:
        return L"\uE73A";
    case Calendar:
        return L"\uE787";
    case Focus:
        return L"\uE916";
    case Clipboard:
        return L"\uE77F";
    case Moodboard:
        return L"\uEB9F";
    case Reading:
        return L"\uE8A4";
    case Terminal:
        return L"\uE756";
    case Shortcuts:
        return L"\uE710";
    case Audio:
        return L"\uE767";
    case Settings:
        return L"\uE713";
    case MediaPrev:
        return L"\uE892";
    case MediaPlay:
        return L"\uE768";
    case MediaNext:
        return L"\uE893";
    case Calculator: return L"\uE8EF";
    case Capture: return L"\uE722";
    case ColorPicker: return L"\uEF3C";
    case Ruler: return L"\uED5E";
    case Converter: return L"\uE8AB";
    case ImageTools: return L"\uEB9F";
    case QR: return L"\uED14";
    case Layouts: return L"\uE737";
    case Chat: return L"\uE8F2";
    case Director: return L"\uE734";
    default:
        return L"";
    }
}
void App::setTheme() {
    theme = Theme{};
    auto choice = store.setting("theme", "dark");
    if (choice == "light") {
        theme.light = true;
        theme.bg = RGB(229, 225, 216);
        theme.surface = RGB(250, 249, 245);
        theme.hover = RGB(250, 249, 245);
        theme.text = RGB(41, 40, 36);
        theme.muted = RGB(92, 89, 80);
        theme.line = RGB(179, 173, 159);
        theme.accent = RGB(157, 70, 47);
        theme.signal = RGB(201, 119, 26);
        theme.onAccent = RGB(250, 249, 245);
        theme.success = RGB(47,99,68);
        theme.danger = RGB(162,51,50);
        theme.info = RGB(41,89,100);
    }
    HIGHCONTRASTW hc{sizeof(hc)};
    if (SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(hc), &hc, 0) && (hc.dwFlags & HCF_HIGHCONTRASTON)) {
        theme.highContrast = true;
        theme.bg = theme.hover = theme.surface = GetSysColor(COLOR_WINDOW);
        theme.text = theme.muted = theme.line = GetSysColor(COLOR_WINDOWTEXT);
        theme.info = theme.success = theme.danger = theme.text;
        theme.accent = theme.signal = GetSysColor(COLOR_HIGHLIGHT);
        theme.onAccent = GetSysColor(COLOR_HIGHLIGHTTEXT);
    }
    if (backgroundBrush)
        DeleteObject(backgroundBrush);
    if (surfaceBrush)
        DeleteObject(surfaceBrush);
    backgroundBrush = CreateSolidBrush(theme.bg);
    surfaceBrush = CreateSolidBrush(theme.surface);
    for (auto f : fonts)
        DeleteObject(f);
    fonts.clear();
    for (auto size : {13, 12, 22})
        fonts.push_back(CreateFontW(-px(size), 0, 0, 0, size == 22 ? FW_SEMIBOLD : FW_NORMAL, FALSE, FALSE,
                                    FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                                    CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI"));
    if (bar) {
        BOOL dark = !theme.light;
        DwmSetWindowAttribute(bar, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof(dark));
    }
    releaseRender();
    controlTarget.Reset();
    visualFonts.clear();
    if (bar) material(bar, false);
    if (panel) material(panel, true);
}
static std::string resolveSystemTheme() {
    DWORD appsLight = 0, bytes = sizeof(appsLight);
    if (RegGetValueW(HKEY_CURRENT_USER,
                     L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                     L"AppsUseLightTheme", RRF_RT_REG_DWORD, nullptr, &appsLight, &bytes) == ERROR_SUCCESS)
        return appsLight ? "light" : "dark";
    return "dark";
}
void App::syncThemeFromDesktop(bool force) {
    if (refreshLanguage()) {
        refreshCommands();
        if (bar) {
            InvalidateRect(bar, nullptr, FALSE);
            if (panel) buildPanel();
        }
    }
    try {
        std::error_code ec;
        auto syncPath = dataRoot() / L"desktop-sync.json";
        if (!fs::exists(syncPath, ec) || fs::is_symlink(syncPath, ec) || !fs::is_regular_file(syncPath, ec))
            return;
        auto raw = readFile(syncPath, 64 * 1024);
        if (raw.empty())
            return;
        auto data = json::parse(raw, nullptr, false);
        if (!data.is_object() || !data.contains("theme") || !data["theme"].is_string())
            return;
        auto requested = data["theme"].get<std::string>();
        if (requested != "light" && requested != "dark" && requested != "system")
            return;
        std::string stampValue = requested;
        if (data.contains("updatedAt"))
            stampValue += "|" + data["updatedAt"].dump();
        if (!force && stampValue == store.setting("desktop_sync_stamp"))
            return;
        std::string resolved = requested == "system" ? resolveSystemTheme() : requested;
        store.settingSet("theme", resolved);
        store.settingSet("desktop_sync_stamp", stampValue);
        if (bar) {
            setTheme();
            InvalidateRect(bar, nullptr, FALSE);
            if (panel)
                buildPanel();
        }
    } catch (...) {
    }
}
void App::setClipboardCapture(bool enable, bool persist) {
    auto error = clipboardCapture.change(enable,
        [this](bool add) {
            return add ? AddClipboardFormatListener(bar) : RemoveClipboardFormatListener(bar);
        },
        [this] { KillTimer(bar, 2); },
        [this, persist](bool active) {
            if (persist) store.settingSet("clipboard_enabled", active ? "1" : "0");
        });
    // Un aviso o temporizador en cola no debe importar lo copiado durante la pausa.
    if (clipboardCapture.active()) ownClipSequence = GetClipboardSequenceNumber();
    if (persist) buildPanel();
    if (error && !closing) notice(error);
}

void App::init() {
    fs::create_directories(dataRoot());
    for (auto p : {L"images", L"clipboard-images", L"captures", L"cache"})
        fs::create_directories(dataRoot() / p);
    store.init(dataRoot() / L"hub.db");
    syncThemeFromDesktop(false);
    height = parseIntSetting(store.setting("height", "48"), 48, 36, 72);
    store.pruneClips(parseIntSetting(store.setting("clipboard_limit", "200"), 200, 10, 1000),
                     parseIntSetting(store.setting("clipboard_days", "30"), 30, 1, 365));
    pruneClipboardFiles();
    auto saved = json::parse(store.setting("bar_order", "[]"), nullptr, false);
    if (saved.is_array())
        for (auto &i : saved)
            if (i.is_number_integer())
                order.push_back(i.get<int>());
    // The calculator-shaped bar button opens the calculator. The ARCONTE logo still opens all tools.
    // Preserve the user's existing position when upgrading the former Tools slot.
    for (auto &action : order)
        if (action == Tools) action = Calculator;
    if (std::count(order.begin(), order.end(), Calculator) > 1) {
        bool kept = false;
        order.erase(std::remove_if(order.begin(), order.end(), [&](int action) {
            if (action != Calculator) return false;
            if (kept) return true;
            kept = true;
            return false;
        }), order.end());
    }
    std::vector<int> defaults = {Home,     Performance, Codex,     Claude,    Chat,      Search,    Calculator,
                                 Notes,    Tasks,       Calendar,  Focus,     Clipboard, Moodboard, Reading,
                                 Terminal, Shortcuts,   MediaPrev, MediaPlay, MediaNext, Audio};
    for (int i : defaults)
        if (std::find(order.begin(), order.end(), i) == order.end())
            order.push_back(i);
    WNDCLASSEXW c{sizeof(c)};
    c.hInstance = instance;
    c.lpfnWndProc = barProc;
    c.lpszClassName = ClassName;
    c.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    c.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(101));
    RegisterClassExW(&c);
    c.lpfnWndProc = panelProc;
    c.lpszClassName = L"ArconteBar.Panel";
    c.style = CS_DROPSHADOW;
    RegisterClassExW(&c);
    c.lpfnWndProc = overlayProc;
    c.lpszClassName = L"ArconteBar.Overlay";
    c.style = 0;
    c.hCursor = LoadCursorW(nullptr, IDC_CROSS);
    RegisterClassExW(&c);
    monitor = selectedMonitor(store.setting("monitor"));
    bar = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, ClassName, L"Barra ARCONTE",
                          WS_POPUP | WS_CLIPCHILDREN, 0, 0, 100, 48, nullptr, nullptr, instance, nullptr);
    dpi = GetDpiForWindow(bar);
    setTheme();
    D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, factory.GetAddressOf());
    DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory),
                        (IUnknown **)write.GetAddressOf());
    taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
    registerBar();
    material(bar, false);
    ShowWindow(bar, SW_SHOWNOACTIVATE);
    DragAcceptFiles(bar, TRUE);
    WORD savedKey = (WORD)parseIntSetting(
        store.setting("hotkey", std::to_string(MAKEWORD(VK_SPACE, HOTKEYF_CONTROL | HOTKEYF_ALT))),
        MAKEWORD(VK_SPACE, HOTKEYF_CONTROL | HOTKEYF_ALT));
    UINT mods = MOD_NOREPEAT;
    if (HIBYTE(savedKey) & HOTKEYF_CONTROL)
        mods |= MOD_CONTROL;
    if (HIBYTE(savedKey) & HOTKEYF_ALT)
        mods |= MOD_ALT;
    if (HIBYTE(savedKey) & HOTKEYF_SHIFT)
        mods |= MOD_SHIFT;
    if (!RegisterHotKey(bar, 1, mods, LOBYTE(savedKey)))
        RegisterHotKey(bar, 1, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_SPACE);
    RegisterHotKey(bar, 2, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, 'V');
    NOTIFYICONDATAW tray{sizeof(tray)};
    tray.hWnd = bar;
    tray.uID = 1;
    tray.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    tray.uCallbackMessage = WM_TRAY;
    tray.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(101));
    wcscpy_s(tray.szTip, L"Barra ARCONTE · Ctrl+Alt+Espacio");
    Shell_NotifyIconW(NIM_ADD, &tray);
    if (store.setting("clipboard_enabled", "0") == "1") setClipboardCapture(true, false);
    SetTimer(bar, 1, 1000, nullptr);
    inboxHotkey = RegisterHotKey(bar, 3, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, 'N') != 0;
    if (desktopAttached && (!SetTimer(bar, 3, 250, nullptr) || !sendDesktop("ready")))
        PostMessageW(bar, WM_CLOSE, 0, 0);
    worker = std::jthread([this](std::stop_token stop) {
        winrt::init_apartment(winrt::apartment_type::multi_threaded);
        bool first = true;
        while (!stop.stop_requested()) {
            try {
                sampleMetrics(*this, first);
                first = false;
            } catch (...) {
                log("No se pudo actualizar un sensor.");
            }
            std::mutex m;
            std::unique_lock lock(m);
            std::condition_variable_any cv;
            cv.wait_for(lock, stop, std::chrono::seconds(2), [] { return false; });
        }
    });
    pollUsage();
}
void App::registerBar() {
    if (registered || hidden)
        return;
    APPBARDATA d{sizeof(d)};
    d.hWnd = bar;
    d.uCallbackMessage = WM_APPBAR;
    registered = SHAppBarMessage(ABM_NEW, &d) != 0;
    if (!registered)
        throw std::runtime_error("Windows no pudo registrar la barra de escritorio.");
    position();
}
void App::unregisterBar() {
    if (!registered)
        return;
    APPBARDATA d{sizeof(d)};
    d.hWnd = bar;
    SHAppBarMessage(ABM_REMOVE, &d);
    registered = false;
}
void App::position() {
    if (positioning || !registered)
        return;
    positioning = true;
    MONITORINFO mi{sizeof(mi)};
    if (!GetMonitorInfoW(monitor, &mi)) {
        monitor = MonitorFromPoint({0, 0}, MONITOR_DEFAULTTOPRIMARY);
        GetMonitorInfoW(monitor, &mi);
    }
    APPBARDATA d{sizeof(d)};
    d.hWnd = bar;
    d.uEdge = ABE_TOP;
    d.rc = mi.rcMonitor;
    d.rc.bottom = d.rc.top + px(height);
    SHAppBarMessage(ABM_QUERYPOS, &d);
    d.rc.bottom = d.rc.top + px(height);
    SHAppBarMessage(ABM_SETPOS, &d);
    barRect = d.rc;
    SetWindowPos(bar, HWND_TOPMOST, d.rc.left, d.rc.top, d.rc.right - d.rc.left, d.rc.bottom - d.rc.top,
                 SWP_NOACTIVATE);
    positioning = false;
    layout();
}
void App::releaseRender() {
    brush.Reset();
    target.Reset();
    font.Reset();
    smallFont.Reset();
    barLabel.Reset();
}
void App::layout() {
    RECT r;
    GetClientRect(bar, &r);
    int total = int(dp(r.right));
    // Status or badge changes may move controls between mouse-down and mouse-up.
    // A gesture from the old layout must not launch whatever occupies it now, so a press
    // survives only while the same control stays under the pressed point. Focus lays out
    // once per second: dropping every press there would lose clicks at random.
    const int pressed = dragIndex >= 0 && dragIndex < (int)buttons.size() ? buttons[dragIndex].action : -1;
    dragIndex = -1;
    buttons.clear();
    Metrics m;
    Usage co, cl;
    {
        std::lock_guard lock(metricsMutex);
        m = metrics;
        co = codex;
        cl = claude;
    }
    bool compact = total < 1450;
    auto hidden = json::parse(store.setting("hidden_actions", "[]"), nullptr, false);
    std::set<int> hide;
    if (hidden.is_array())
        for (auto &v : hidden)
            if (v.is_number_integer())
                hide.insert(v.get<int>());
    // Reserve the tray first. Every item uses this same fit test, including Calculator.
    // Coordinates are logical pixels until both edges are converted for hit testing.
    const bool labels = total >= 970;
    const int edge = total >= 600 ? 10 : 4;
    int x = edge, end = total - edge;
    auto traySlot = [&](int id, int width, std::wstring text, std::wstring tip) {
        if (end - width < x + 40) return;
        buttons.push_back({id, text, tip, {px(end - width), 0, px(end), r.bottom}});
        end -= width;
    };
    SYSTEMTIME time;
    GetLocalTime(&time);
    wchar_t clock[32];
    swprintf_s(clock, L"%02u:%02u  %02u/%02u", time.wHour, time.wMinute,
               english() ? time.wMonth : time.wDay, english() ? time.wDay : time.wMonth);
    if (total >= 260) traySlot(Settings, 38, L"", L"Personalizar Barra ARCONTE");
    if (total >= 740) traySlot(Calendar, 104, clock, L"Hora, fecha y agenda");
    const auto count = std::max(unread, pendingCount) + (reviewId.empty() ? 0u : 1u);
    auto bellTip = reviewId.empty() ? L"Notificaciones" : L"Permiso pendiente";
    traySlot(Inbox, count ? 64 : 40, count ? (count > 99 ? L"99+" : std::to_wstring(count)) : L"",
             std::wstring(bellTip) + (inboxHotkey ? L" · Ctrl+Alt+N" : L""));
    if (total >= 580) {
        // The attention affordance is reserved before widgets, even at high DPI.
        const bool compactStatus = total < 1190;
        traySlot(Activity, compactStatus ? 150 : 236, activityLabel(compactStatus), activityLabel());
        end -= 8;
    }
    end -= 8;
    auto slot = [&](int id, int width, const std::wstring &text, const std::wstring &tip) {
        if (x + width > end) return false;
        buttons.push_back({id, text, tip, {px(x), 0, px(x + width), r.bottom}});
        x += width;
        return true;
    };
    const bool brand = total >= 820 || (!desktopOnline && total >= 540);
    slot(OpenArconte, brand ? 122 : 42, brand ? L"ARCONTE" : L"", L"Abrir ARCONTE");
    x += 10;
    if (desktopOnline) {
        slot(DesktopChat, labels ? 88 : 40, labels ? L"Chat" : L"", L"Chat directo");
        slot(DesktopLienzo, labels ? 98 : 40, labels ? L"LIENZO" : L"", L"Abrir LIENZO");
        slot(DesktopForge, labels ? 90 : 40, labels ? L"FORJA" : L"", L"Abrir FORJA");
        x += 10;
    }
    slot(Tools, total >= 1350 ? 142 : 38, total >= 1350 ? L"Herramientas" : L"", L"Todas las herramientas");
    slot(Search, 38, L"", L"Buscar · Ctrl+Alt+Espacio");
    x += 12;
    for (auto &i : store.list("shortcut", "", 12)) {
        if (!i.pinned) continue;
        if (!slot(100000 + (int)i.id, 96, wide(i.title).substr(0, 10),
                  wide(i.title) + L" · " + wide(i.source.empty() ? i.path : i.source))) break;
    }
    for (int action : order) {
        if (action == Home || action == Search || action == Tools || action == Calendar ||
            (action == Chat && desktopOnline)) continue;
        if (action != Tools && action != Search && hide.count(action))
            continue;
        std::wstring text, tip;
        int w = compact ? 36 : 38;
        switch (action) {
        case Home:
            tip = L"Barra ARCONTE · Herramientas";
            w = 42;
            break;
        case Performance:
            text = L"CPU " + number(m.cpu, 0) + L"%   RAM " + number(m.ram, 0) + L"%";
            if (total > 1250) {
                int gpu =
                    parseIntSetting(store.setting("gpu", "0"), 0, 0, std::max(0, (int)m.gpu.size() - 1));
                if (!m.gpu.empty())
                    text += L"   GPU " + (m.gpu[gpu].load < 0 ? L"—" : number(m.gpu[gpu].load, 0) + L"%");
            }
            text += L"   " + number(m.diskFree / 1073741824., 0) + L" GB";
            w = total > 1400 ? 354 : 246;
            tip = L"Rendimiento · CPU, RAM, GPU, disco y red";
            break;
        case Codex:
            text = L"Codex " + (usageAvailable(co,now()) < 0 ? L"—" : number(usageAvailable(co,now()), 0) + L"% libre");
            w = 146;
            tip = L"Cuota de Codex · " + usageWindow(co.primaryMinutes) + L"\n" + co.source +
                  L"\nÚltima consulta: " + stamp(co.updated);
            break;
        case Claude:
            text = L"Claude " + (usageAvailable(cl,now()) < 0 ? L"—" : number(usageAvailable(cl,now()), 0) + L"% libre");
            w = 146;
            tip = L"Cuota de Claude Code · " + (cl.primaryLabel.empty() ? usageWindow(cl.primaryMinutes) : cl.primaryLabel) + L"\n" + cl.source +
                  L"\nÚltima lectura: " + stamp(cl.updated);
            break;
        case Chat:
            text = compact ? L"ChatGPT…" : L"Pregúntale a ChatGPT…";
            w = compact ? 160 : 210;
            tip = L"Copiar pregunta y abrir ChatGPT";
            break;
        case Search:
            tip = L"Buscar en todo · Ctrl+Alt+Espacio";
            break;
        case Tools:
            tip = L"Herramientas";
            break;
        case Calculator:
            tip = L"Calculadora";
            break;
        case Notes:
            tip = L"Notas locales";
            break;
        case Tasks:
            tip = L"Pendientes y Kanban locales";
            break;
        case Calendar:
            tip = L"Agenda (.ics)";
            break;
        case Focus:
            tip = L"Temporizador de enfoque";
            if (focusRunning) {
                auto sec = std::max<int64_t>(0, focusEnd - now());
                text = std::to_wstring(sec / 60) + L":" + (sec % 60 < 10 ? L"0" : L"") +
                       std::to_wstring(sec % 60);
                w = 82;
            }
            break;
        case Clipboard:
            tip = L"Portapapeles · Ctrl+Alt+V";
            break;
        case Moodboard:
            tip = L"Tablero de referencias · WIC";
            break;
        case Reading:
            tip = L"Leer después";
            break;
        case Terminal:
            tip = L"PowerShell";
            break;
        case Shortcuts:
            tip = L"Accesos personalizados";
            break;
        case MediaPrev:
            tip = L"Pista anterior";
            w = 27;
            break;
        case MediaPlay:
            tip = L"Reproducir / pausar";
            w = 27;
            break;
        case MediaNext:
            tip = L"Pista siguiente";
            w = 27;
            break;
        case Audio:
            tip = L"Audio y micrófono";
            break;
        default:
            continue;
        }
        if (action == Performance && (total < 1820 || x + w > end)) { w = 38; text.clear(); }
        if ((action == Codex || action == Claude) && total < 1580) {
            w = total < 1280 ? 38 : 90;
            text = total < 1280 ? L"" : (action == Codex ? L"Codex" : L"Claude");
        }
        if (action == MediaPrev && x + 81 > end) continue;
        if ((action == MediaPlay || action == MediaNext) &&
            (buttons.empty() || buttons.back().action != action - 1)) continue;
        if (slot(action, w, text, tip) && (action == Performance || action == Claude)) x += 8;
    }
    std::sort(buttons.begin(), buttons.end(), [](auto &a, auto &b) { return a.rect.left < b.rect.left; });
    for (size_t i = 0; pressed != -1 && i < buttons.size(); i++)
        if (buttons[i].action == pressed && PtInRect(&buttons[i].rect, downPoint)) {
            dragIndex = (int)i;
            break;
        }
    if (hovered >= int(buttons.size())) hovered = -1;
    if (tooltip)
        DestroyWindow(tooltip);
    tooltip = CreateWindowExW(WS_EX_TOPMOST, TOOLTIPS_CLASSW, nullptr, WS_POPUP | TTS_ALWAYSTIP, 0, 0, 0, 0,
                              bar, nullptr, instance, nullptr);
    SendMessageW(tooltip, TTM_SETDELAYTIME, TTDT_INITIAL, 450);
    for (size_t i = 0; i < buttons.size(); i++) {
        TOOLINFOW t{sizeof(t)};
        t.uFlags = TTF_SUBCLASS;
        t.hwnd = bar;
        t.uId = i + 1;
        t.rect = buttons[i].rect;
        t.lpszText = buttons[i].tip.data();
        SendMessageW(tooltip, TTM_ADDTOOLW, 0, (LPARAM)&t);
    }
    InvalidateRect(bar, nullptr, FALSE);
}
void App::paint() {
    PAINTSTRUCT ps;
    BeginPaint(bar, &ps);
    RECT r;
    GetClientRect(bar, &r);
    if (!factory || !write) {
        EndPaint(bar, &ps);
        return;
    }
    if (!target) {
        factory->CreateHwndRenderTarget(D2D1::RenderTargetProperties(D2D1_RENDER_TARGET_TYPE_DEFAULT,
            D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM,D2D1_ALPHA_MODE_PREMULTIPLIED)),
                                        D2D1::HwndRenderTargetProperties(bar, D2D1::SizeU(r.right, r.bottom)),
                                        &target);
        if (target) {
            target->SetDpi(float(dpi), float(dpi));
            target->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
            target->CreateSolidColorBrush(color(theme.text), &brush);
            prepareBarFonts();
        }
    }
    if (target) {
        target->BeginDraw();
        drawBar(target.Get(), r);
        HRESULT hr = target->EndDraw();
        if (hr == D2DERR_RECREATE_TARGET)
            releaseRender();
    }
    EndPaint(bar, &ps);
}

void App::prepareBarFonts() {
    write->CreateTextFormat(L"Segoe UI", nullptr, DWRITE_FONT_WEIGHT_SEMI_BOLD, DWRITE_FONT_STYLE_NORMAL,
                            DWRITE_FONT_STRETCH_NORMAL, 13, L"es-MX", &font);
    write->CreateTextFormat(L"Segoe UI", nullptr, DWRITE_FONT_WEIGHT_NORMAL, DWRITE_FONT_STYLE_NORMAL,
                            DWRITE_FONT_STRETCH_NORMAL, 12, L"es-MX", &smallFont);
    write->CreateTextFormat(L"Bahnschrift", nullptr, DWRITE_FONT_WEIGHT_BOLD, DWRITE_FONT_STYLE_NORMAL,
                            DWRITE_FONT_STRETCH_NORMAL, 15, L"es-MX", &barLabel);
    for (auto f : {font.Get(), smallFont.Get(), barLabel.Get()}) {
        f->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
        f->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
    }
}
void App::drawBar(ID2D1RenderTarget *canvas, const RECT &r) {
    canvas->Clear(color(theme.bg, barGlass ? std::max(.86f, glassTint) : 1));
    auto width = dp(r.right), h = dp(r.bottom);
    brush->SetColor(color(theme.text,.19f));
    canvas->DrawLine({0, h - .5f}, {width, h - .5f}, brush.Get());
    for (size_t i = 0; i < buttons.size(); i++) {
        auto &b = buttons[i];
        auto box = D2D1::RectF(dp(b.rect.left) + 2, 5, dp(b.rect.right) - 2, h - 5);
        if (b.action == Chat || b.action == DesktopChat) {
            box.top = 7; box.bottom = h-7;
            brush->SetColor(color(theme.surface, .85f));
            canvas->FillRoundedRectangle(D2D1::RoundedRect(box, 6, 6), brush.Get());
            brush->SetColor(color(theme.line, .85f));
            canvas->DrawRoundedRectangle(D2D1::RoundedRect(box, 6, 6), brush.Get());
        }
        if ((int)i == hovered || page == b.action && panel) {
            brush->SetColor(color(theme.hover, .85f));
            canvas->FillRoundedRectangle(D2D1::RoundedRect(box, 4, 4), brush.Get());
        }
        brush->SetColor(color(theme.text));
        float x = box.left + 7;
        if (b.action == OpenArconte) {
            if (!brandStroke) {
                auto properties = D2D1::StrokeStyleProperties();
                properties.startCap = properties.endCap = D2D1_CAP_STYLE_SQUARE;
                properties.lineJoin = D2D1_LINE_JOIN_MITER;
                factory->CreateStrokeStyle(properties, nullptr, 0, &brandStroke);
            }
            float logo = 26.f, s = logo / 100.f;
            float ox = b.text.empty() ? (box.left + box.right) / 2.f - logo / 2.f : box.left + 7;
            float oy = h / 2.f - logo / 2.f;
            auto p = [&](float px0, float py0) { return D2D1::Point2F(ox + px0 * s, oy + py0 * s); };
            ComPtr<ID2D1PathGeometry> geo;
            ComPtr<ID2D1GeometrySink> sink;
            if (SUCCEEDED(factory->CreatePathGeometry(&geo)) && SUCCEEDED(geo->Open(&sink))) {
                sink->BeginFigure(p(19.f, 15.f), D2D1_FIGURE_BEGIN_HOLLOW);
                sink->AddLine(p(8.f, 15.f));
                sink->AddLine(p(8.f, 85.f));
                sink->AddLine(p(19.f, 85.f));
                sink->EndFigure(D2D1_FIGURE_END_OPEN);

                sink->BeginFigure(p(81.f, 15.f), D2D1_FIGURE_BEGIN_HOLLOW);
                sink->AddLine(p(92.f, 15.f));
                sink->AddLine(p(92.f, 85.f));
                sink->AddLine(p(81.f, 85.f));
                sink->EndFigure(D2D1_FIGURE_END_OPEN);

                sink->BeginFigure(p(29.f, 68.f), D2D1_FIGURE_BEGIN_HOLLOW);
                sink->AddLine(p(50.f, 32.f));
                sink->AddLine(p(71.f, 68.f));
                sink->EndFigure(D2D1_FIGURE_END_OPEN);
                sink->Close();

                brush->SetColor(color(theme.text));
                canvas->DrawGeometry(geo.Get(), brush.Get(), 9.f * s, brandStroke.Get());
            }
            // The amber square beats while agents work and stops, outlined, when a person is needed.
            const bool needsYou = !reviewId.empty() || pendingCount || attention == "permission" ||
                                  attention == "question" || attention == "review";
            const bool beating = desktopOnline && !needsYou && attention == "running";
            brush->SetColor(color(theme.signal, beating && brandBeat ? .4f : 1.f));
            const auto core = D2D1::RectF(ox + 43.f * s, oy + 61.f * s, ox + 57.f * s, oy + 75.f * s);
            canvas->FillRectangle(core, brush.Get());
            if (needsYou) canvas->DrawRectangle(core, brush.Get(), 1.5f);
            if (!b.text.empty()) {
                brush->SetColor(color(theme.text));
                canvas->DrawTextW(b.text.c_str(), UINT32(b.text.size()), barLabel.Get(),
                    D2D1::RectF(ox+32, 0, box.right-3, h), brush.Get(), D2D1_DRAW_TEXT_OPTIONS_CLIP);
            }
            brush->SetColor(color(theme.line));
            canvas->DrawLine({box.right+6,h/2-11},{box.right+6,h/2+11},brush.Get());
            continue;
        }
        if (b.action == DesktopLienzo)
            brush->SetColor(color(theme.light ? RGB(35,73,178) : RGB(135,175,255)));
        if (b.action == DesktopForge)
            brush->SetColor(color(theme.light ? RGB(171,32,43) : RGB(255,129,121)));
        if (b.action == Activity) {
            const bool urgent = !reviewId.empty() || pendingCount || attention == "permission" ||
                                attention == "question" || attention == "review";
            const auto tint = theme.highContrast ? theme.text : urgent || !desktopOnline ? theme.accent :
                attention == "failed" ? theme.danger : attention == "succeeded" ? theme.success : theme.info;
            box.top = std::max(2.f, h/2-16); box.bottom = h-box.top;
            brush->SetColor(color(tint,(int)i == hovered ? .19f : .09f));
            canvas->FillRoundedRectangle(D2D1::RoundedRect(box,6,6),brush.Get());
            brush->SetColor(color(tint,theme.highContrast ? 1.f : urgent ? .75f : .35f));
            canvas->DrawRoundedRectangle(D2D1::RoundedRect(box,6,6),brush.Get());
            brush->SetColor(color(tint));
            const auto icon = !desktopOnline ? ConnectBar : !reviewId.empty() || attention=="permission" ? int(ApproveIcon) :
                attention=="question" ? int(PromptIcon) : attention=="failed" ? int(ErrorIcon) :
                attention=="succeeded" ? int(SuccessIcon) : Activity;
            drawIcon(canvas,brush.Get(),icon,x+1,h/2-9,18);
            drawIcon(canvas,brush.Get(),ChevronIcon,box.right-21,h/2-8,16);
            canvas->DrawTextW(b.text.c_str(),UINT32(b.text.size()),font.Get(),
                D2D1::RectF(x+25,0,box.right-22,h),brush.Get(),D2D1_DRAW_TEXT_OPTIONS_CLIP);
            continue;
        }
        if (b.action == Inbox) {
            const auto lit = !b.text.empty();
            brush->SetColor(color(lit && !theme.highContrast ? theme.accent : theme.text));
            drawIcon(canvas,brush.Get(),Inbox,lit ? x : (box.left+box.right)/2-10,h/2-10,20);
            if (lit) {
                auto badge = D2D1::RectF(x+20,h/2-11,box.right-2,h/2+9);
                brush->SetColor(color(theme.accent));
                canvas->FillRoundedRectangle(D2D1::RoundedRect(badge,4,4),brush.Get());
                brush->SetColor(color(theme.onAccent));
                smallFont->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);
                canvas->DrawTextW(b.text.c_str(),UINT32(b.text.size()),smallFont.Get(),badge,brush.Get());
                smallFont->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_LEADING);
            }
            continue;
        }
        if (b.action == Performance && !b.text.empty()) {
            Metrics m; { std::lock_guard lock(metricsMutex); m = metrics; }
            int gpu = parseIntSetting(store.setting("gpu","0"),0,0,std::max(0,int(m.gpu.size())-1));
            std::vector<std::wstring> values = {L"CPU " + number(m.cpu,0)+L"%", L"RAM " + number(m.ram,0)+L"%"};
            if (dp(b.rect.right-b.rect.left)>300)
                values.push_back(L"GPU "+(m.gpu.empty() || m.gpu[gpu].load<0 ? L"—" : number(m.gpu[gpu].load,0)+L"%"));
            values.push_back(number(m.diskFree/1073741824.,0)+L" GB");
            brush->SetColor(color(theme.muted));
            drawIcon(canvas,brush.Get(),Performance,x,h/2-10);
            x += 28;
            float cell = (box.right-x)/values.size();
            for (auto &value : values) {
                canvas->DrawTextW(value.c_str(),(UINT32)value.size(),smallFont.Get(),D2D1::RectF(x,0,x+cell-3,h),brush.Get(),D2D1_DRAW_TEXT_OPTIONS_CLIP);
                x+=cell;
            }
            continue;
        }
        if (b.action == DesktopLienzo || b.action == DesktopForge) {
            float left = b.text.empty() ? (box.left+box.right)/2-10 : x;
            if (theme.highContrast) brush->SetColor(color(theme.text));
            studioMark(factory.Get(), canvas, brush.Get(), b.action, left, h/2-10, theme.light);
            x += 25;
        } else if (b.action == Chat) {
            brush->SetColor(color(theme.muted));
            x = box.left + 12;
            drawIcon(canvas,brush.Get(),ArrowIcon,box.right-26,h/2-9,18);
        } else if (b.action != Calendar || b.text.empty()) {
            float left=b.text.empty() ? (box.left + box.right) / 2 - 10 : x;
            if (b.action == DesktopChat && !theme.highContrast) brush->SetColor(color(theme.accent));
            if (drawIcon(canvas,brush.Get(),b.action,left,h/2-10)) x += 25;
            brush->SetColor(color(theme.text));
        }
        auto textRect = D2D1::RectF(x, 0, box.right - 4, h);
        if (!b.text.empty())
            canvas->DrawTextW(b.text.c_str(), (UINT32)b.text.size(),
                              b.action == Performance ? smallFont.Get() : font.Get(), textRect,
                              brush.Get(), D2D1_DRAW_TEXT_OPTIONS_CLIP);
        if (b.action == DesktopForge || b.action == Search) {
            brush->SetColor(color(theme.text,.20f));
            float divider = dp(b.rect.right) + 4;
            canvas->DrawLine({divider,15},{divider,h-15},brush.Get());
        }
        if (page == b.action && panel) {
            brush->SetColor(color(theme.accent));
            canvas->FillRoundedRectangle(
                D2D1::RoundedRect(D2D1::RectF((box.left+box.right)/2-9, h - 4, (box.left+box.right)/2+9, h-1.5f), 1, 1), brush.Get());
        }
    }
}
void App::balloon(const std::wstring &title, const std::wstring &msg) {
    NOTIFYICONDATAW t{sizeof(t)};
    t.hWnd = bar;
    t.uID = 1;
    t.uFlags = NIF_INFO;
    t.dwInfoFlags = NIIF_INFO;
    wcsncpy_s(t.szInfoTitle, title.c_str(), _TRUNCATE);
    wcsncpy_s(t.szInfo, msg.c_str(), _TRUNCATE);
    Shell_NotifyIconW(NIM_MODIFY, &t);
}
void App::notice(const std::wstring &s) {
    if (status && IsWindow(status))
        SetWindowTextW(status, s.c_str());
    else if (!s.empty() && s != L"Listo" && s != L"Procesando…")
        balloon(L"Barra ARCONTE", s);
}
void App::showPanel(int action) {
    if (panel && page == action) {
        closePanel();
        return;
    }
    HWND foreground = GetForegroundWindow();
    DWORD pid;
    GetWindowThreadProcessId(foreground, &pid);
    if (pid != GetCurrentProcessId())
        lastExternal = foreground;
    closePanel();
    page = action;
    selected = 0;
    pendingDeleteId = 0;
    pendingClearClips = false;
    offset = 0;
    scrollY = 0;
    contentHeight = 0;
    toolResult = action == Capture || action == ColorPicker ? toolResult : L"";
    MONITORINFO mi{sizeof(mi)};
    GetMonitorInfoW(monitor, &mi);
    int logicalWidth = 460, logicalHeight = 610;
    switch (action) {
    case Inbox: logicalWidth = 416; logicalHeight = 548; break;
    case Tools: logicalWidth = 404; logicalHeight = 486; break;
    case Moodboard: logicalWidth = 440; logicalHeight = 584; break;
    case Notes: logicalWidth = 440; logicalHeight = 552; break;
    case Performance: logicalWidth = 420; logicalHeight = 506; break;
    case Codex: logicalWidth = 420; logicalHeight = 500; break;
    case Claude: logicalWidth = 460; logicalHeight = 580; break;
    case Focus: logicalWidth = 380; logicalHeight = 472; break;
    case Calculator: logicalWidth = 380; logicalHeight = 554; break;
    case Converter: logicalWidth = 400; logicalHeight = 506; break;
    case ColorPicker: logicalWidth = 400; logicalHeight = 404; break;
    case Audio: logicalWidth = 476; logicalHeight = 570; break;
    case Chat: logicalWidth = 460; logicalHeight = 536; break;
    case Calendar: logicalWidth = 460; logicalHeight = 610; break;
    case Settings: logicalWidth = 620; logicalHeight = 720; break;
    }
    int height = std::max(1, std::min(px(logicalHeight), int(mi.rcWork.bottom - barRect.bottom - px(12))));
    int anchor = barRect.right - px(logicalWidth) - px(12);
    for (auto &b : buttons)
        if (b.action == action || (action == MoodPreview && b.action == Moodboard)) {
            anchor = barRect.left + b.rect.left;
            break;
        }
    const auto span = fitPanel(mi.rcWork.left, mi.rcWork.right, anchor, px(logicalWidth), px(8));
    panel = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, L"ArconteBar.Panel", L"Barra ARCONTE",
                            WS_POPUP | WS_CLIPCHILDREN | ((action == Settings || action == Inbox || action == Tools) ? WS_VSCROLL : 0),
                            span.x, barRect.bottom + px(6), span.width, height,
                            bar, nullptr, instance, nullptr);
    material(panel, true);
    DragAcceptFiles(panel, TRUE);
    buildPanel();
    ShowWindow(panel, SW_SHOW);
    SetForegroundWindow(panel);
    if (edit)
        SetFocus(edit);
    else if (action == Inbox)
        SetFocus(GetNextDlgTabItem(panel, nullptr, FALSE));
    RedrawWindow(panel, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW);
    InvalidateRect(bar, nullptr, FALSE);
}
void App::closePanel() {
    if (!panel)
        return;
    saveEditor();
    auto w = panel;
    panel = nullptr;
    DestroyWindow(w);
    visuals.clear();
    releasePanelRender();
    if (imageList) {
        ImageList_Destroy(imageList);
        imageList = nullptr;
    }
    if (panelBitmap) {
        DeleteObject(panelBitmap);
        panelBitmap = nullptr;
    }
    callbacks.clear();
    perfLabels.clear();
    kanbanLists.clear();
    rows.clear();
    chosen.clear();
    thumbnails.clear();
    edit = edit2 = list = combo = combo2 = status = preview = nullptr;
    page = 0;
    selected = 0;
    pendingDeleteId = 0;
    pendingClearClips = false;
    scrollY = 0;
    contentHeight = 0;
    editorDirty = false;
    InvalidateRect(bar, nullptr, FALSE);
}
void App::action(int a) {
    try {
        if (a >= 100000) {
            if (auto i = store.get(a - 100000))
                open(wide(i->source.empty() ? i->path : i->source));
            return;
        }
        switch (a) {
        case Quit:
            PostMessageW(bar, WM_CLOSE, 0, 0);
            break;
        case DesktopChat: case DesktopForge: case DesktopLienzo:
            closePanel();
            if (!sendDesktop(a == DesktopChat ? "chat" : a == DesktopForge ? "forge" : "lienzo"))
                notice(L"Abre la Barra desde ARCONTE para conectarla.");
            break;
        case Activity:
            openActivity();
            break;
        case Inbox:
            unread = 0;
            layout();
            showPanel(Inbox);
            break;
        case OpenArconte: {
            if (desktopOnline && sendDesktop("home")) { closePanel(); break; }
            std::vector<fs::path> candidates = {
                exeDir().parent_path().parent_path() / L"ARCONTE.exe",
                exeDir().parent_path() / L"ARCONTE.exe",
                exeDir() / L"ARCONTE.exe",
            };
            fs::path target;
            for (const auto &c : candidates) {
                std::error_code ec;
                if (fs::exists(c, ec) && !fs::is_symlink(c, ec) && fs::is_regular_file(c, ec)) {
                    target = c;
                    break;
                }
            }
            if (target.empty())
                throw std::runtime_error("No se encontró ARCONTE.exe junto a la barra.");
            STARTUPINFOW si{sizeof(si)};
            PROCESS_INFORMATION pi{};
            if (!CreateProcessW(target.c_str(), nullptr, nullptr, nullptr, FALSE, 0, nullptr,
                                target.parent_path().c_str(), &si, &pi))
                throw std::runtime_error("No se pudo abrir ARCONTE.");
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            break;
        }
        case HideBar:
            closePanel();
            hidden = !hidden;
            if (hidden) {
                unregisterBar();
                ShowWindow(bar, SW_HIDE);
            } else {
                registerBar();
                ShowWindow(bar, SW_SHOWNOACTIVATE);
            }
            break;
        case Home:
            showPanel(Tools);
            break;
        case Terminal: {
            PWSTR profilePath = nullptr;
            if (FAILED(SHGetKnownFolderPath(FOLDERID_Profile, 0, nullptr, &profilePath)))
                throw std::runtime_error("No se pudo localizar tu carpeta personal para abrir PowerShell.");
            std::wstring directory(profilePath);
            CoTaskMemFree(profilePath);
            wchar_t systemDirectory[MAX_PATH]{};
            auto length = GetSystemDirectoryW(systemDirectory, MAX_PATH);
            if (!length || length >= MAX_PATH)
                throw std::runtime_error("No se pudo localizar Windows PowerShell.");
            // Match the normal Windows PowerShell shortcut, with profiles enabled.
            // An explicit initial directory avoids inheriting the bar's working folder.
            open((fs::path(systemDirectory) / L"WindowsPowerShell" / L"v1.0" / L"powershell.exe").wstring(),
                 L"", directory);
            break;
        }
        case MediaPrev:
        case MediaPlay:
        case MediaNext:
            media(a);
            break;
        case ColorPicker:
            startOverlay(ColorPicker);
            break;
        case Ruler:
            startOverlay(Ruler);
            break;
        default:
            showPanel(a);
            break;
        }
    } catch (const std::exception &e) {
        notice(wide(e.what()));
    }
}
void App::tick() {
    tickCount++;
    HWND fg = GetForegroundWindow();
    DWORD pid = 0;
    GetWindowThreadProcessId(fg, &pid);
    if (pid != GetCurrentProcessId())
        lastExternal = fg;
    if (focusRunning && focusEnd <= now()) {
        focusRunning = false;
        focusRemaining = 25 * 60;
        balloon(L"Sesión terminada", focusTask.empty() ? L"Buen momento para tomar un descanso." : focusTask);
    }
    if (focusRunning || tickCount % 15 == 0)
        layout();
    BOOL animated = TRUE;
    if (desktopOnline && attention == "running" && SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &animated, 0) && animated) {
        brandBeat = !brandBeat;
        InvalidateRect(bar, nullptr, FALSE);
    } else brandBeat = false;
    if (page == Focus && preview) {
        auto sec = focusRunning ? std::max<int64_t>(0, focusEnd - now()) : focusRemaining;
        auto text =
            std::to_wstring(sec / 60) + L":" + (sec % 60 < 10 ? L"0" : L"") + std::to_wstring(sec % 60);
        SetWindowTextW(preview, text.c_str());
    }
    if (tickCount % 10 == 0) {
        for (auto &i : store.due()) {
            balloon(L"Recordatorio", wide(i.title));
            i.due = nextOccurrence(i.due, i.repeat, now());
            store.save(i);
        }
    }
    if (tickCount % 15 == 0) {
        dumpStatus(dataRoot() / L"diagnostics.json");
        if (store.setting("alerts", "1") == "1" && tickCount % 300 == 15) {
            Metrics m;
            {
                std::lock_guard lock(metricsMutex);
                m = metrics;
            }
            if (m.ram >= parseDoubleSetting(store.setting("alert_ram", "90"), 90, 1, 100))
                balloon(L"Memoria", L"RAM utilizada: " + number(m.ram, 0) + L"%.");
            if (m.cpu >= parseDoubleSetting(store.setting("alert_cpu", "95"), 95, 1, 100))
                balloon(L"Procesador", L"CPU utilizada: " + number(m.cpu, 0) + L"%.");
            if (m.diskFree && m.diskFree < parseDoubleSetting(store.setting("alert_disk", "10"), 10, 1, 10000) * 1073741824.)
                balloon(L"Disco",
                        L"Espacio disponible: " + number(m.diskFree / 1073741824., 1) + L" GB en C:.");
            Usage co, cl;
            {
                std::lock_guard lock(metricsMutex);
                co = codex;
                cl = claude;
            }
            double threshold = parseDoubleSetting(store.setting("alert_ai", "90"), 90, 1, 100);
            if (usageFresh(co,now()) && std::max(co.primary, co.weekly) >= threshold)
                balloon(L"Codex", L"Tu uso se acerca al límite configurado.");
            if (usageFresh(cl,now()) && std::max(cl.primary, cl.weekly) >= threshold)
                balloon(L"Claude Code", L"Tu uso se acerca al límite configurado.");
        }
    }
    if (tickCount % 3600 == 0)
        pruneClipboardFiles();
    if (tickCount % 5 == 0 && now() >= calendarNext &&
        store.setting("calendar_enabled","1") == "1" &&
        (!store.setting("local_ics_path").empty() || !store.setting("google_ics").empty()) && !calendarBusy)
        refreshCalendar();
    if (tickCount % 60 == 0 && panel && page == Calendar && !calendarBusy) buildPanel();
}
LRESULT CALLBACK barProc(HWND w, UINT msg, WPARAM wp, LPARAM lp) {
    if (!app)
        return DefWindowProcW(w, msg, wp, lp);
    auto &a = *app;
    try {
        if (a.taskbarCreated && msg == a.taskbarCreated) {
            a.registered = false;
            a.registerBar();
            return 0;
        }
        switch (msg) {
        case WM_PAINT:
            a.paint();
            return 0;
        case WM_MOUSEACTIVATE: {
            HWND foreground = GetForegroundWindow();
            DWORD pid = 0;
            GetWindowThreadProcessId(foreground, &pid);
            if (pid != GetCurrentProcessId())
                a.lastExternal = foreground;
            break;
        }
        case WM_ERASEBKGND:
            return 1;
        case WM_SIZE:
            if (a.target)
                a.target->Resize(D2D1::SizeU(LOWORD(lp), HIWORD(lp)));
            return 0;
        case WM_DPICHANGED:
            a.closePanel();
            a.dpi = HIWORD(wp);
            a.setTheme();
            PostMessageW(w, WM_RELAYOUT, 0, 0);
            return 0;
        case WM_DISPLAYCHANGE:
        case WM_SETTINGCHANGE:
            if (msg == WM_SETTINGCHANGE && wp==SPI_SETHIGHCONTRAST) {
                a.closePanel();
                a.setTheme();
                InvalidateRect(w,nullptr,FALSE);
            }
            a.material(w,false);
            if (a.panel) a.material(a.panel,true);
            if (!a.positioning && !a.relayoutPending) {
                a.relayoutPending = true;
                PostMessageW(w, WM_RELAYOUT, 0, 0);
            }
            return 0;
        case WM_RELAYOUT:
            a.relayoutPending = false;
            a.position();
            return 0;
        case WM_APPBAR:
            if (wp == ABN_POSCHANGED && !a.positioning && !a.relayoutPending) {
                a.relayoutPending = true;
                PostMessageW(w, WM_RELAYOUT, 0, 0);
            }
            if (wp == ABN_FULLSCREENAPP) {
                SetWindowPos(w, lp ? HWND_BOTTOM : HWND_TOPMOST, 0, 0, 0, 0,
                             SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            }
            return 0;
        case WM_ACTIVATE:
            if (a.registered) {
                APPBARDATA d{sizeof(d)};
                d.hWnd = w;
                SHAppBarMessage(ABM_ACTIVATE, &d);
            }
            return 0;
        case WM_WINDOWPOSCHANGED:
            if (a.registered && !a.positioning) {
                APPBARDATA d{sizeof(d)};
                d.hWnd = w;
                SHAppBarMessage(ABM_WINDOWPOSCHANGED, &d);
            }
            break;
        case WM_REFRESH:
            a.layout();
            a.refreshPerformance();
            if (wp && a.panel && (a.page == Codex || a.page == Claude)) a.buildPanel();
            if (wp) a.refreshConnections();
            return 0;
        case WM_JOBDONE:
            a.completeJobs();
            return 0;
        case WM_CALENDAR_DONE:
            a.calendarComplete();
            return 0;
        case WM_SYNC_THEME:
            a.syncThemeFromDesktop(true);
            return 0;
        case WM_TIMER:
            if (wp == 1)
                a.tick();
            else if (wp == 3) a.readDesktop();
            else if (wp == 2) {
                KillTimer(w, 2);
                if (a.clipboardCapture.active()) a.captureClipboard();
            }
            return 0;
        case WM_CLIPBOARDUPDATE:
            if (a.clipboardCapture.active() && !SetTimer(w, 2, 150, nullptr))
                a.notice(L"No se guardó esta copia. Vuelve a copiar el contenido.");
            return 0;
        case WM_HOTKEY:
            if (a.hidden) {
                a.hidden = false;
                a.registerBar();
                ShowWindow(w, SW_SHOWNOACTIVATE);
            }
            a.action(wp == 2 ? Clipboard : wp == 3 ? Inbox : Search);
            return 0;
        case WM_MOUSEMOVE: {
            POINT p{GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
            int hover = -1;
            for (size_t i = 0; i < a.buttons.size(); i++)
                if (PtInRect(&a.buttons[i].rect, p)) {
                    hover = (int)i;
                    break;
                }
            if (hover != a.hovered) {
                a.hovered = hover;
                InvalidateRect(w, nullptr, FALSE);
            }
            TRACKMOUSEEVENT t{sizeof(t), TME_LEAVE, w, 0};
            TrackMouseEvent(&t);
            return 0;
        }
        case WM_MOUSELEAVE:
            a.hovered = -1;
            InvalidateRect(w, nullptr, FALSE);
            return 0;
        case WM_LBUTTONDOWN: {
            a.downPoint = {GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
            a.dragIndex = -1;
            for (size_t i = 0; i < a.buttons.size(); i++)
                if (PtInRect(&a.buttons[i].rect, a.downPoint)) {
                    a.dragIndex = (int)i;
                    break;
                }
            SetCapture(w);
            return 0;
        }
        case WM_LBUTTONUP: {
            ReleaseCapture();
            int i = a.dragIndex;
            a.dragIndex = -1;
            if (i >= 0 && i < (int)a.buttons.size()) {
                if (a.hovered >= 0 && a.hovered < (int)a.buttons.size() && a.hovered != i && abs(GET_X_LPARAM(lp) - a.downPoint.x) > a.px(20)) {
                    int from = a.buttons[i].action, to = a.buttons[a.hovered].action;
                    auto f = std::find(a.order.begin(), a.order.end(), from),
                         t = std::find(a.order.begin(), a.order.end(), to);
                    if (f != a.order.end() && t != a.order.end()) {
                        a.order.erase(f);
                        t = std::find(a.order.begin(), a.order.end(), to);
                        a.order.insert(t, from);
                        a.store.settingSet("bar_order", json(a.order).dump());
                        a.layout();
                    }
                } else if (PtInRect(&a.buttons[i].rect, POINT{GET_X_LPARAM(lp), GET_Y_LPARAM(lp)}))
                    a.action(a.buttons[i].action);
            }
            return 0;
        }
        case WM_DROPFILES: {
            HDROP drop = (HDROP)wp;
            POINT p;
            DragQueryPoint(drop, &p);
            int action = Moodboard;
            for (auto &b : a.buttons)
                if (PtInRect(&b.rect, p))
                    action = b.action;
            wchar_t path[32768];
            if (DragQueryFileW(drop, 0, path, 32768)) {
                if (action == Moodboard) {
                    a.importImage(path);
                    a.showPanel(Moodboard);
                } else if (action == Reading) {
                    Item i;
                    i.kind = "reading";
                    i.title = utf8(fs::path(path).filename().wstring());
                    i.path = utf8(path);
                    a.store.save(i);
                    a.showPanel(Reading);
                }
            }
            DragFinish(drop);
            return 0;
        }
        case WM_RBUTTONUP:
        case WM_TRAY:
            if (lp == NIN_BALLOONUSERCLICK && a.desktopOnline && (!a.reviewId.empty() || a.unread)) {
                a.action(Inbox);
                return 0;
            }
            if (msg == WM_RBUTTONUP || lp == WM_RBUTTONUP || lp == WM_CONTEXTMENU) {
                HMENU m = CreatePopupMenu();
                AppendMenuW(m, MF_STRING, OpenArconte, L"Abrir ARCONTE");
                AppendMenuW(m, MF_STRING, Settings, L"Ajustes");
                AppendMenuW(m, MF_STRING, HideBar, a.hidden ? L"Mostrar barra" : L"Modo presentación");
                AppendMenuW(m, MF_SEPARATOR, 0, nullptr);
                AppendMenuW(m, MF_STRING, Quit, L"Salir de Barra ARCONTE");
                POINT p;
                GetCursorPos(&p);
                SetForegroundWindow(w);
                int cmd = TrackPopupMenu(m, TPM_RETURNCMD | TPM_RIGHTBUTTON, p.x, p.y, 0, w, nullptr);
                DestroyMenu(m);
                if (cmd)
                    a.action(cmd);
            } else if (lp == WM_LBUTTONDBLCLK)
                a.action(a.hidden ? HideBar : Tools);
            return 0;
        case WM_QUERYENDSESSION:
            a.saveEditor();
            return TRUE;
        case WM_ENDSESSION:
            if (wp)
                a.unregisterBar();
            return 0;
        case WM_CLOSE:
            a.closing = true;
            a.publishQuotaPools();
            a.worker.request_stop();
            a.usageWorker.request_stop();
            a.closePanel();
            a.unregisterBar();
            a.setClipboardCapture(false, false);
            UnregisterHotKey(w, 1);
            UnregisterHotKey(w, 2);
            if (a.inboxHotkey) UnregisterHotKey(w, 3);
            {
                NOTIFYICONDATAW t{sizeof(t)};
                t.hWnd = w;
                t.uID = 1;
                Shell_NotifyIconW(NIM_DELETE, &t);
            }
            DestroyWindow(w);
            return 0;
        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
        }
    } catch (const std::exception &e) {
        a.notice(wide(e.what()));
    } catch (...) {
        a.notice(L"No se pudo completar esa acción.");
    }
    return DefWindowProcW(w, msg, wp, lp);
}
static LRESULT CALLBACK testWindowProc(HWND w, UINT m, WPARAM p, LPARAM l) {
    return DefWindowProcW(w, m, p, l);
}
bool verifyAppbar(const fs::path &output) {
    HWND bar = FindWindowW(ClassName, nullptr);
    json result;
    result["barFound"] = bar != nullptr;
    if (!bar) {
        atomicWrite(output, result.dump(2));
        return false;
    }
    RECT br;
    GetWindowRect(bar, &br);
    HMONITOR monitor = MonitorFromWindow(bar, MONITOR_DEFAULTTOPRIMARY);
    MONITORINFO mi{sizeof(mi)};
    GetMonitorInfoW(monitor, &mi);
    result["barBottom"] = br.bottom;
    result["workAreaTop"] = mi.rcWork.top;
    result["spaceReserved"] = mi.rcWork.top >= br.bottom;
    WNDCLASSW c{};
    c.lpfnWndProc = testWindowProc;
    c.hInstance = GetModuleHandleW(nullptr);
    c.lpszClassName = L"ArconteBar.GeometryProbe";
    RegisterClassW(&c);
    HWND w = CreateWindowExW(WS_EX_NOACTIVATE, c.lpszClassName, L"Barra ARCONTE · Verificación de espacio",
                             WS_OVERLAPPEDWINDOW, mi.rcWork.left + 40, mi.rcWork.top + 40, 500, 300, nullptr,
                             nullptr, c.hInstance, nullptr);
    ShowWindow(w, SW_SHOWMAXIMIZED);
    SetWindowPos(w, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    MSG msg;
    auto until = GetTickCount64() + 350;
    while (GetTickCount64() < until) {
        while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        Sleep(10);
    }
    RECT frame{};
    DwmGetWindowAttribute(w, DWMWA_EXTENDED_FRAME_BOUNDS, &frame, sizeof(frame));
    result["maximizedFrame"] = {frame.left, frame.top, frame.right, frame.bottom};
    result["maximizedRespectsBar"] = frame.top >= br.bottom;
    ShowWindow(w, SW_RESTORE);
    result["restoreWorks"] = !IsZoomed(w);
    DestroyWindow(w);
    result["passed"] = result["spaceReserved"].get<bool>() && result["maximizedRespectsBar"].get<bool>() &&
                       result["restoreWorks"].get<bool>();
    atomicWrite(output, result.dump(2));
    return result["passed"].get<bool>();
}
} // namespace hub
int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, LPWSTR, int) {
    using namespace hub;
    winrt::init_apartment(winrt::apartment_type::single_threaded);
    INITCOMMONCONTROLSEX ic{sizeof(ic), ICC_STANDARD_CLASSES | ICC_LISTVIEW_CLASSES | ICC_DATE_CLASSES};
    InitCommonControlsEx(&ic);
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    int argc = 0;
    LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    std::vector<std::wstring> args;
    for (int i = 1; i < argc; i++)
        args.push_back(argv[i]);
    LocalFree(argv);
    try {
        if (!args.empty() && args[0] == L"--self-test")
            return selfTest() ? 0 : 1;
        if (args.size() >= 2 && args[0] == L"--verify-appbar")
            return verifyAppbar(args[1]) ? 0 : 1;
        if (!args.empty() && args[0] == L"--exit") {
            if (HWND w = FindWindowW(ClassName, nullptr))
                PostMessageW(w, WM_CLOSE, 0, 0);
            return 0;
        }
        if (!args.empty() && args[0] == L"--sync-theme") {
            if (HWND w = FindWindowW(ClassName, nullptr))
                PostMessageW(w, WM_SYNC_THEME, 0, 0);
            return 0;
        }
        HANDLE mutex = CreateMutexW(nullptr, TRUE, L"Local\\ArconteBar.Singleton");
        if (!mutex)
            throw std::runtime_error("Windows no pudo crear el controlador de instancia única.");
        if (GetLastError() == ERROR_ALREADY_EXISTS) {
            CloseHandle(mutex);
            // A Desktop join must never activate, search or close an independent instance.
            if (args.size() == 1 && args[0] == L"--desktop") return 2;
            if (HWND w = FindWindowW(ClassName, nullptr))
                PostMessageW(w, WM_HOTKEY, 1, 0);
            return 0;
        }
        App state;
        app = &state;
        state.desktopAttached = args.size() == 1 && args[0] == L"--desktop" &&
            GetFileType(GetStdHandle(STD_INPUT_HANDLE)) == FILE_TYPE_PIPE &&
            GetFileType(GetStdHandle(STD_OUTPUT_HANDLE)) == FILE_TYPE_PIPE;
        if (!args.empty() && args[0] == L"--desktop" && !state.desktopAttached) {
            CloseHandle(mutex);
            return 2;
        }
        state.instance = instance;
        state.init();
        MSG msg;
        while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
            if (state.panel && msg.message == WM_KEYDOWN && msg.wParam == VK_ESCAPE) {
                state.closePanel();
                continue;
            }
            if (!state.panel || !IsDialogMessageW(state.panel, &msg)) {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        state.worker.request_stop();
        state.usageWorker.request_stop();
        state.worker.join();
        state.usageWorker.join();
        state.jobs.clear();
        if (state.calendarWorker.joinable()) state.calendarWorker.join();
        for (auto f : state.fonts)
            DeleteObject(f);
        if (state.backgroundBrush)
            DeleteObject(state.backgroundBrush);
        if (state.surfaceBrush)
            DeleteObject(state.surfaceBrush);
        CloseHandle(mutex);
        app = nullptr;
        return 0;
    } catch (const std::exception &e) {
        log(e.what());
        MessageBoxW(nullptr, wide(e.what()).c_str(), L"Barra ARCONTE", MB_ICONERROR);
        return 1;
    } catch (...) {
        MessageBoxW(nullptr, L"No se pudo iniciar Barra ARCONTE.", L"Barra ARCONTE", MB_ICONERROR);
        return 1;
    }
}
