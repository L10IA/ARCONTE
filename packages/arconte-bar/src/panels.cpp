#include "hub.hpp"
#include "panel-layout.hpp"
#include <uxtheme.h>
#include <psapi.h>
namespace hub {
// The optional installer can remove the Run value without deleting user settings.
static std::optional<bool> startupState() {
    wchar_t raw[32768]{};
    DWORD bytes = sizeof(raw);
    const auto result = RegGetValueW(HKEY_CURRENT_USER,
        L"Software\\Microsoft\\Windows\\CurrentVersion\\Run", L"ArconteBar", RRF_RT_REG_SZ,
        nullptr, raw, &bytes);
    if (result == ERROR_FILE_NOT_FOUND || result == ERROR_PATH_NOT_FOUND) return false;
    if (result != ERROR_SUCCESS || !raw[0]) return std::nullopt;
    auto target = (exeDir() / L"ArconteBar.exe").wstring();
    std::wstring value(raw);
    if (value.size() >= 2 && value.front() == L'"' && value.back() == L'"')
        value = value.substr(1, value.size() - 2);
    if (CompareStringOrdinal(value.c_str(), -1, target.c_str(), -1, TRUE) == CSTR_EQUAL) return true;
    return std::nullopt; // Do not replace or remove a registration owned by another installation.
}

static std::vector<std::pair<int, std::wstring>> commandNames() {
    return {{Notes, L"Notas locales"},
            {Tasks, L"Pendientes y Kanban"},
            {Calendar, L"Agenda (.ics)"},
            {Focus, L"Enfoque"},
            {Moodboard, L"Tablero de referencias"},
            {Clipboard, L"Portapapeles"},
            {Capture, L"Captura + OCR"},
            {ColorPicker, L"Cuentagotas"},
            {Ruler, L"Regla de pantalla"},
            {Calculator, L"Calculadora"},
            {Converter, L"Conversor"},
            {ImageTools, L"Imágenes (WIC)"},
            {QR, L"QR"},
            {Reading, L"Leer después"},
            {Layouts, L"Ventanas"},
            {Director, L"Modo director"},
            {Shortcuts, L"Accesos"},
            {Audio, L"Audio y micrófono"},
            {Performance, L"Rendimiento"},
            {Settings, L"Ajustes"},
            {Codex, L"Cuota de Codex"},
            {Claude, L"Cuota de Claude"},
            {Chat, L"ChatGPT en la web"},
            {Inbox, L"Notificaciones"}};
}
static auto commands = commandNames();
void refreshCommands() { commands = commandNames(); }
static void controlFont(App &a, HWND w, int index = 0) {
    SendMessageW(w, WM_SETFONT, (WPARAM)a.fonts[index], TRUE);
    SetWindowTheme(w, a.theme.light ? L"Explorer" : L"DarkMode_Explorer", nullptr);
}
HWND App::label(const std::wstring &text, int x, int y, int w, int h, bool heading) {
    auto c = CreateWindowExW(0, L"STATIC", text.c_str(), WS_CHILD | WS_VISIBLE | SS_LEFT, px(x), px(y), px(w),
                             px(h), panel, nullptr, instance, nullptr);
    controlFont(*this, c, heading ? 2 : 1);
    style(c, heading ? Heading : Text);
    return c;
}
HWND App::input(const std::wstring &text, int x, int y, int w, int h, bool multi) {
    style(label(L"",x,y,w,h),Field);
    const int insetY = multi ? 10 : std::max(3,(h-18)/2);
    auto c =
        CreateWindowExW(0, L"EDIT", text.c_str(),
                        WS_CHILD | WS_VISIBLE | WS_TABSTOP | ES_AUTOVSCROLL |
                            (multi ? ES_MULTILINE | ES_WANTRETURN | WS_VSCROLL : ES_AUTOHSCROLL),
                        px(x+10), px(y+insetY), px(w-20), px(h-insetY*2), panel, (HMENU)(INT_PTR)nextControl++, instance, nullptr);
    controlFont(*this, c);
    skinInput(c,multi);
    SendMessageW(c, EM_SETLIMITTEXT, multi ? 1000000 : 4096, 0);
    SendMessageW(c, EM_SETMARGINS, EC_LEFTMARGIN | EC_RIGHTMARGIN, MAKELPARAM(0,0));
    if (multi) {
        RECT area{0,0,px(w-38),px(h-insetY*2)};
        SendMessageW(c, EM_SETRECT, 0, (LPARAM)&area);
    }
    return c;
}
HWND App::button(const std::wstring &text, int x, int y, int w, int h, std::function<void()> action) {
    int id = nextControl++;
    callbacks[id] = std::move(action);
    auto c = CreateWindowExW(0, L"BUTTON", text.c_str(), WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_OWNERDRAW,
                             px(x), px(y), px(w), px(h), panel, (HMENU)(INT_PTR)id, instance, nullptr);
    controlFont(*this, c);
    style(c, text == L"×" ? Ghost : Button);
    return c;
}
HWND App::dropdown(const std::vector<std::wstring> &labels, int x, int y, int w, int h) {
    auto c = CreateWindowExW(0, WC_COMBOBOXW, L"",
                             WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST | CBS_OWNERDRAWFIXED |
                                 CBS_HASSTRINGS | WS_VSCROLL, px(x), px(y),
                             px(w), px(h + 220), panel, (HMENU)(INT_PTR)nextControl++, instance, nullptr);
    controlFont(*this, c);
    SendMessageW(c,CB_SETITEMHEIGHT,-1,px(std::max(18,h-8)));
    SendMessageW(c,CB_SETITEMHEIGHT,0,px(28));
    style(c,Select);
    for (auto &s : labels)
        SendMessageW(c, CB_ADDSTRING, 0, (LPARAM)s.c_str());
    SendMessageW(c, CB_SETCURSEL, 0, 0);
    return c;
}
HWND App::itemList(int x, int y, int w, int h) {
    auto c =
        CreateWindowExW(0, WC_LISTVIEWW, L"",
                        WS_CHILD | WS_VISIBLE | WS_TABSTOP | LVS_REPORT | LVS_SINGLESEL | LVS_SHOWSELALWAYS |
                            LVS_NOCOLUMNHEADER,
                        px(x), px(y), px(w), px(h), panel, (HMENU)(INT_PTR)nextControl++, instance, nullptr);
    controlFont(*this, c);
    ListView_SetExtendedListViewStyle(c, LVS_EX_FULLROWSELECT | LVS_EX_DOUBLEBUFFER);
    ListView_SetBkColor(c, theme.surface);
    ListView_SetTextBkColor(c, theme.surface);
    ListView_SetTextColor(c, theme.text);
    LVCOLUMNW col{};
    col.mask = LVCF_WIDTH;
    col.cx = px(w - 18);
    ListView_InsertColumn(c, 0, &col);
    return c;
}
void App::title(const std::wstring &text, const std::wstring &subtitle) {
    SetWindowTextW(panel, (L"Barra ARCONTE · " + text).c_str());
    RECT r;
    GetClientRect(panel, &r);
    int width = int(dp(r.right));
    label(text, 22, 18, width-80, 28, true);
    if (!subtitle.empty()) style(label(subtitle, 22, 49, width-44, 24), Muted);
    button(L"×", width - 50, 18, 28, 28, [this] { closePanel(); });
}
void App::fillList(const std::vector<Item> &data) {
    if (!list)
        return;
    ListView_DeleteAllItems(list);
    rows = data;
    for (size_t n = 0; n < rows.size(); n++) {
        auto &i = rows[n];
        std::wstring t = (i.pinned ? L"★  " : L"") + wide(i.title);
        if (i.kind == "task")
            t = (i.status == 2 ? L"✓  " : i.status == 1 ? L"◐  " : L"○  ") + t;
        if (i.kind == "event")
            t = stamp(i.due) + L"  " + t;
        LVITEMW item{};
        item.mask = LVIF_TEXT | LVIF_PARAM;
        item.iItem = (int)n;
        item.pszText = t.data();
        item.lParam = (LPARAM)i.id;
        ListView_InsertItem(list, &item);
        if (i.id == selected)
            ListView_SetItemState(list, (int)n, LVIS_SELECTED | LVIS_FOCUSED, LVIS_SELECTED | LVIS_FOCUSED);
    }
}
static int64_t parseDue(const std::wstring &s) {
    if (s.empty())
        return 0;
    int y = 0, m = 0, d = 0, h = 0, mm = 0;
    if (swscanf_s(s.c_str(), L"%d-%d-%d %d:%d", &y, &m, &d, &h, &mm) != 5 || y < 2020 || m < 1 || m > 12 ||
        d < 1 || d > 31 || h < 0 || h > 23 || mm < 0 || mm > 59)
        throw std::runtime_error("Usa fecha y hora: AAAA-MM-DD HH:MM.");
    tm t{};
    t.tm_year = y - 1900;
    t.tm_mon = m - 1;
    t.tm_mday = d;
    t.tm_hour = h;
    t.tm_min = mm;
    t.tm_isdst = -1;
    auto result = _mktime64(&t);
    if (result < 0 || t.tm_year != y - 1900 || t.tm_mon != m - 1 || t.tm_mday != d)
        throw std::runtime_error("Esa fecha no existe.");
    return result;
}
static std::wstring editDate(int64_t due) {
    if (!due)
        return {};
    tm t{};
    time_t time = due;
    localtime_s(&t, &time);
    wchar_t b[40];
    wcsftime(b, 40, L"%Y-%m-%d %H:%M", &t);
    return b;
}
void App::saveEditor() {
    if (page != Notes || !editorDirty || !edit || !edit2)
        return;
    Item i;
    if (selected)
        if (auto old = store.get(selected))
            i = *old;
    i.kind = "note";
    i.title = utf8(windowText(edit));
    i.body = utf8(windowText(edit2));
    if (i.title.empty() && i.body.empty()) {
        editorDirty = false;
        return;
    }
    if (i.title.empty())
        i.title = "Sin título";
    selected = store.save(i);
    editorDirty = false;
    notice(L"Guardado automáticamente");
}
void App::selectRow() {
    if (building || !list)
        return;
    int n = ListView_GetNextItem(list, -1, LVNI_SELECTED);
    if (n < 0)
        return;
    LVITEMW v{};
    v.mask = LVIF_PARAM;
    v.iItem = n;
    ListView_GetItem(list, &v);
    if (page == Notes) {
        if (v.lParam == selected)
            return;
        saveEditor();
        if (v.lParam != selected) {
        pendingDeleteId = 0;
    }
    selected = v.lParam;
        buildPanel();
        return;
    }
    if (v.lParam != selected) {
        pendingDeleteId = 0;
    }
    selected = v.lParam;
    if (auto i = store.get(selected)) {
        if (page == Tasks && edit) {
            SetWindowTextW(edit, wide(i->title).c_str());
            SetWindowTextW(edit2, editDate(i->due).c_str());
            SendMessageW(combo, CB_SETCURSEL, i->repeat == "daily" ? 1 : i->repeat == "weekly" ? 2 : 0, 0);
        } else if (page == Clipboard) {
            if (edit2)
                SetWindowTextW(edit2, wide(i->body.empty() ? i->path : i->body).c_str());
        } else if (page == Reading || page == Shortcuts) {
            if (edit)
                SetWindowTextW(edit, wide(i->title).c_str());
            if (edit2)
                SetWindowTextW(edit2, wide(i->source.empty() ? i->path : i->source).c_str());
        }
    }
}
void App::refreshRows() {
    std::string kind = page == Notes       ? "note"
                       : page == Tasks     ? "task"
                       : page == Clipboard ? "clip"
                       : page == Moodboard ? "mood"
                       : page == Reading   ? "reading"
                       : page == Shortcuts ? "shortcut"
                       : page == Calendar  ? "event"
                                           : "";
    fillList(store.list(kind, edit && page == Search ? utf8(windowText(edit)) : "", 100, offset));
}
void App::deleteSelected() {
    if (!selected)
        return;
    if (pendingDeleteId != selected) {
        pendingDeleteId = selected;
        buildPanel();
        notice(L"Pulsa «Confirmar» otra vez para eliminar este elemento.");
        return;
    }
    auto id = selected;
    selected = 0;
    pendingDeleteId = 0;
    editorDirty = false;
    store.erase(id);
    pruneClipboardFiles();
    buildPanel();
    notice(L"Elemento eliminado");
}
void App::refreshPerformance() {
    if (page != Performance || !panel || perfLabels.size() < 5)
        return;
    Metrics m;
    {
        std::lock_guard lock(metricsMutex);
        m = metrics;
    }
    std::vector<std::wstring> values = {
        number(m.cpu, 1) + L" %",
        number(m.ramUsed / 1073741824.) + L" / " + number(m.ramTotal / 1073741824.) + L" GB",
        number(m.diskFree / 1073741824., 0) + L" / " + number(m.diskTotal / 1073741824., 0) + L" GB",
        m.diskActivity < 0 ? L"—" : number(m.diskActivity, 0) + L" %",
        number(m.down / 1048576.) + L" / " + number(m.up / 1048576.) + L" MB/s"};
    int n = parseIntSetting(store.setting("gpu", "0"), 0, 0, std::max(0, (int)m.gpu.size() - 1));
    if (!m.gpu.empty()) {
        auto &g = m.gpu[n];
        values.push_back(L"Uso: " + (g.load < 0 ? L"—" : number(g.load, 0) + L" %") + L"     Temperatura: " +
                         (g.temp < 0 ? L"—" : number(g.temp, 0) + L" °C"));
        values.push_back(g.memoryAvailable ? L"VRAM: " + number(g.used / 1073741824.) + L" / " +
                                                 number(g.total / 1073741824.) + L" GB"
                                           : L"VRAM utilizada: —");
    }
    for (size_t i = 0; i < std::min(values.size(), perfLabels.size()); i++)
        if (IsWindow(perfLabels[i]))
            SetWindowTextW(perfLabels[i], values[i].c_str());
}
void App::fillMoodboard() {
    if (!list || !imageList)
        return;
    bool was = building;
    building = true;
    ListView_DeleteAllItems(list);
    ImageList_RemoveAll(imageList);
    rows = store.list("mood", moodQuery.starts_with(L"https://") ? "" : utf8(moodQuery), 24, offset);
    for (auto &i : rows) {
        try {
            HBITMAP b = loadBitmap(wide(i.path), px(174), px(102));
            int index = ImageList_Add(imageList, b, nullptr);
            DeleteObject(b);
            std::wstring name = (i.pinned ? L"★ " : L"") + wide(i.title);
            LVITEMW v{};
            v.mask = LVIF_TEXT | LVIF_IMAGE | LVIF_PARAM;
            v.iItem = ListView_GetItemCount(list);
            v.iImage = index;
            v.pszText = name.data();
            v.lParam = i.id;
            ListView_InsertItem(list, &v);
            if (i.id == selected)
                ListView_SetItemState(list, v.iItem, LVIS_SELECTED, LVIS_SELECTED);
        } catch (...) {
        }
    }
    building = was;
    InvalidateRect(list,nullptr,FALSE);
    if (page == Moodboard) {
        if (!rows.empty()) {
            if (emptyView) { DestroyWindow(emptyView); emptyView = nullptr; }
            ShowWindow(list,SW_SHOW);
        } else {
            ShowWindow(list,SW_HIDE);
            const auto text = moodQuery.empty() ? L"Tu próxima idea empieza aquí" : L"Sin coincidencias";
            const auto hint = moodQuery.empty() ? L"Pega una imagen o importa tus referencias" : L"Prueba otro título o colección";
            if (!emptyView) emptyState(text,hint,Moodboard,22,174,396,268);
            else { SetWindowTextW(emptyView,text); visuals[emptyView].detail = hint; }
        }
    }
}
void App::buildPanel() {
    if (!panel || building)
        return;
    building = true;
    struct Guard {
        bool &v;
        ~Guard() {
            v = false;
        }
    } guard{building};
    SendMessageW(panel, WM_SETREDRAW, FALSE, 0);
    HWND child = GetWindow(panel, GW_CHILD);
    while (child) {
        HWND next = GetWindow(child, GW_HWNDNEXT);
        DestroyWindow(child);
        child = next;
    }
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
    connectionLabels.clear();
    kanbanLists.clear();
    scrollY = 0;
    contentHeight = 0;
    nextControl = 2000;
    edit = edit2 = list = combo = combo2 = status = preview = emptyView = nullptr;
    RECT rect;
    if (page == Tools) {
        MONITORINFO mi{sizeof(mi)};
        if (GetMonitorInfoW(monitor, &mi)) {
            int room = std::max(px(100), int(mi.rcWork.bottom-barRect.bottom)-px(12));
            SetWindowPos(panel, nullptr, 0, 0, std::min<int>(px(404), mi.rcWork.right-mi.rcWork.left-2*px(8)),
                         std::min(room, px(offset ? 686 : 492)), SWP_NOMOVE|SWP_NOZORDER|SWP_NOACTIVATE);
        }
    }
    const bool scrollable = page == Settings || page == Inbox || page == Tools;
    if (page == Inbox || page == Tools) ShowScrollBar(panel, SB_VERT, TRUE);
    GetClientRect(panel, &rect);
    bool bespoke = page == Tools || page == Moodboard || page == Notes || page == Performance ||
                   page == Inbox || page == Settings || page == Codex || page == Claude || page == Calendar || page == Calculator;
    int W = bespoke ? int(dp(rect.right)) : 560, H = int(dp(rect.bottom)), cw = W - 44;
    int bottom = H - 56;
    auto selectedItem = selected ? store.get(selected) : std::optional<Item>{};
    if (page == Tools) {
        GetClientRect(panel,&rect); H = int(dp(rect.bottom));
        title(L"Herramientas", L"Captura, crea y organiza tu espacio");
        int w = (cw - 12) / 2;
        if (offset == 0) {
            std::vector<std::pair<int, std::wstring>> quick = {
                {Capture, L"Captura + OCR"},  {ColorPicker, L"Cuentagotas"}, {Ruler, L"Regla"},
                {Calculator, L"Calculadora"}, {Converter, L"Conversor"},     {ImageTools, L"Imágenes"},
                {QR, L"Código QR"},           {Reading, L"Leer después"}};
            for (size_t i = 0; i < quick.size(); i++) {
                auto [id, name] = quick[i];
                style(button(name, 22 + int(i % 2) * (w + 12), 90 + int(i / 2) * 50, w, 42,
                       [this, id] { action(id); }),ToolTile,id);
            }
            style(label(L"Distribuir ventanas", 22, 306, cw, 24),Section);
            style(button(L"Mitades", 22, 340, (cw - 16) / 3, 70, [this] { snap(0); }),WindowLayout,0);
            style(button(L"2/3 + 1/3", 30 + (cw - 16) / 3, 340, (cw - 16) / 3, 70, [this] { snap(1); }),WindowLayout,1);
            style(button(L"Tres columnas", 38 + 2 * ((cw - 16) / 3), 340, (cw - 16) / 3, 70, [this] { snap(2); }),WindowLayout,2);
            style(button(L"Todos los módulos  →", 22, 426, cw, 32, [this] {
                offset = 1;
                buildPanel();
            }),Ghost,Settings);
        } else {
            for (size_t i = 0; i < commands.size(); i++) {
                int id = commands[i].first;
                button(commands[i].second, 22 + int(i % 2) * (w + 12), 88 + int(i / 2) * 44, w, 36,
                       [this, id] { action(id); });
            }
            style(button(L"← Herramientas rápidas", 22, 620, cw, 34, [this] {
                offset = 0;
                buildPanel();
            }),Ghost);
        }
    } else if (page == Performance) {
        title(L"Rendimiento", L"Tu equipo, en tiempo real · cada 2 s");
        Metrics m;
        {
            std::lock_guard lock(metricsMutex);
            m = metrics;
        }
        style(label(L"Procesador", 22, 92, 170, 22),Muted);
        perfLabels.push_back(label(number(m.cpu, 1) + L" %", 22, 118, 170, 32, true));
        style(label(L"Memoria RAM", 222, 92, 176, 22),Muted);
        perfLabels.push_back(
            label(number(m.ramUsed / 1073741824.) + L" / " + number(m.ramTotal / 1073741824.) + L" GB", 222,
                  118, 176, 32, true));
        style(label(L"Disco C: disponible", 22, 174, 170, 22),Muted);
        perfLabels.push_back(label(number(m.diskFree / 1073741824., 0) + L" / " +
                                       number(m.diskTotal / 1073741824., 0) + L" GB",
                                   22, 200, 170, 32, true));
        style(label(L"Actividad del disco", 222, 174, 176, 22),Muted);
        perfLabels.push_back(
            label(m.diskActivity < 0 ? L"—" : number(m.diskActivity, 0) + L" %", 222, 200, 176, 32,true));
        style(label(L"Red · descarga / subida", 22, 254, cw, 22),Muted);
        perfLabels.push_back(label(number(m.down / 1048576.) + L" / " + number(m.up / 1048576.) + L" MB/s",
                                   22, 280, cw, 26));
        std::vector<std::wstring> names;
        for (auto &g : m.gpu)
            names.push_back(g.name);
        if (names.empty())
            names.push_back(L"GPU no disponible");
        combo = dropdown(names, 22, 326, cw, 34);
        int n = parseIntSetting(store.setting("gpu", "0"), 0, 0, std::max(0, int(m.gpu.size()) - 1));
        SendMessageW(combo, CB_SETCURSEL, n, 0);
        if (!m.gpu.empty()) {
            auto &g = m.gpu[n];
            perfLabels.push_back(label(L"Uso: " + (g.load < 0 ? L"—" : number(g.load, 0) + L" %") +
                                           L"     Temperatura: " +
                                           (g.temp < 0 ? L"—" : number(g.temp, 0) + L" °C"),
                                       22, 372, cw, 26));
            perfLabels.push_back(label(L"VRAM: " + number(g.used / 1073741824.) + L" / " +
                                           number(g.total / 1073741824.) + L" GB",
                                       22, 402, cw, 24));
        }
        style(button(L"Administrador de tareas", 22, 450, cw, 34, [] { open(L"taskmgr.exe"); }),Button,Performance);
    } else if (page == Codex || page == Claude) {
        title(page == Codex ? L"Cuota de Codex" : L"Cuota de Claude Code", L"Cuota de agentes · lectura oficial de tu cuenta");
        Usage u;
        {
            std::lock_guard lock(metricsMutex);
            u = page == Codex ? codex : claude;
        }
        const double available = usageAvailable(u,now());
        style(label(u.primaryLabel.empty() ? usageWindow(u.primaryMinutes) : u.primaryLabel,22,92,cw,22),Muted);
        label(available < 0 ? L"Sin datos recientes" : number(available,0)+L" % disponible",22,122,cw,36,true);
        style(label(available < 0 ? L"El indicador permanece en — hasta verificar la lectura." :
                    number(u.primary,0)+L" % consumido",22,164,cw,40),Muted);
        if (page == Claude) {
            int y = 216;
            if (u.limits.empty()) style(label(u.source,22,y,cw,48),Muted);
            for (const auto &row : u.limits) {
                if (y > 356) break;
                bool fresh = usageFresh(u,now()) && (!row.reset || row.reset > now());
                style(label(row.label,22,y,cw-106,22),Section);
                label(fresh ? number(100-row.used,0)+L" % libre" : L"—",22+cw-100,y,100,22);
                style(label(L"Reinicia: "+stamp(row.reset),22,y+25,cw,20),Muted);
                y += 64;
            }
            style(label(u.account.empty() ? L"Cuenta sin verificar" : u.account+(u.plan.empty()?L"":L" · "+u.plan),22,408,cw,24),Muted);
            style(label(u.refreshing ? L"Actualizando tu cuenta…" : L"Última lectura: "+stamp(u.updated),22,434,cw,24),Muted);
            style(label(L"Antigravity: sin lectura de cuota disponible.",22,462,cw,22),Muted);
            style(button(L"Actualizar",22,500,(cw-12)/2,36,[this] {
                usageRefresh.fetch_or(2);
            }),Button,Claude);
            button(L"Conexión",28+cw/2,500,(cw-12)/2,36,[this] {
                showPanel(Settings); offset = 6; buildPanel();
            });
        } else {
        bool secondary = usageFresh(u,now()) && u.weekly >= 0 && (!u.secondaryReset || u.secondaryReset > now());
        if (secondary) {
            label(usageWindow(u.secondaryMinutes)+L": "+number(100-u.weekly,0)+L" % libre",22,216,cw,26);
        } else style(label(available < 0 ? L"Se necesita una lectura actual de la sesión." :
                           L"Este plan informa un único límite.",22,216,cw,26),Muted);
        label(L"Reinicio: " + stamp(u.reset),22,262,cw,26);
        style(label(L"Última lectura: " + stamp(u.updated),22,294,cw,26),Muted);
        style(label(u.source,22,326,cw,26),Muted);
        if (!u.account.empty()) style(label(u.account,22,356,cw,24),Muted);
        style(label(L"Antigravity: sin lectura de cuota disponible.",22,388,cw,22),Muted);
        style(button(L"Actualizar ahora",22,432,cw,34,[this] {
            usageRefresh.fetch_or(1);
        }),Button,Codex);
        }
    } else if (page == Notes) {
        title(L"Notas", L"Notas locales de la barra · guardadas automáticamente");
        list = itemList(22, 86, cw, 118);
        fillList(store.list("note", "", 100, offset));
        if (rows.empty()) {
            ShowWindow(list,SW_HIDE);
            emptyState(L"Un lugar para tus ideas",L"Escribe tu primera nota abajo",Notes,22,86,cw,118);
        }
        edit = input(selectedItem ? wide(selectedItem->title) : L"", 22, 224, cw, 36);
        SendMessageW(edit, EM_SETCUEBANNER, TRUE, (LPARAM)L"Título");
        edit2 = input(selectedItem ? wide(selectedItem->body) : L"", 22, 272, cw, std::max(100, bottom - 290),
                      true);
        SendMessageW(edit2,EM_SETCUEBANNER,TRUE,(LPARAM)L"Una idea, un enlace, algo para recordar…");
        int col = (cw-24)/4;
        button(L"+ Nueva", 22, bottom, col, 32, [this] {
            saveEditor();
            selected = 0;
            pendingDeleteId = 0;
            buildPanel();
        });
        style(button(L"Guardar", 30+col, bottom, col, 32, [this] {
            editorDirty = true;
            saveEditor();
        }),Primary);
        button(L"Recordar", 38+2*col, bottom, col, 32, [this] {
            saveEditor();
            if (auto i = store.get(selected)) {
                Item t;
                t.kind = "task";
                t.title = i->title;
                t.body = i->body;
                t.due = now() + 3600;
                store.save(t);
                notice(L"Recordatorio creado para dentro de una hora");
            }
        });
        bool confirmDel = selected != 0 && pendingDeleteId == selected;
        style(button(confirmDel ? L"Confirmar" : L"Eliminar", 46+3*col, bottom, col, 32, [this] { deleteSelected(); }),
              confirmDel ? Primary : Ghost);
        editorDirty = false;
    } else if (page == Tasks) {
        title(L"Pendientes", L"Pendientes locales de la barra · organiza, recuerda y completa");
        bool kanban = store.setting("task_view", "list") == "kanban";
        button(kanban ? L"Vista lista" : L"Vista Kanban", 22, 86, 150, 32, [this, kanban] {
            store.settingSet("task_view", kanban ? "list" : "kanban");
            buildPanel();
        });
        if (!kanban) {
            list = itemList(22, 130, cw, 200);
            fillList(store.list("task"));
        } else {
            auto tasks = store.list("task");
            int w = (cw - 16) / 3;
            const wchar_t *names[] = {L"Por hacer", L"En curso", L"Terminado"};
            for (int col = 0; col < 3; col++) {
                label(names[col], 22 + col * (w + 8), 128, w, 24);
                HWND board = itemList(22 + col * (w + 8), 156, w, 174);
                kanbanLists.push_back(board);
                for (auto &i : tasks)
                    if (i.status == col) {
                        std::wstring name = wide(i.title);
                        LVITEMW item{};
                        item.mask = LVIF_TEXT | LVIF_PARAM;
                        item.iItem = ListView_GetItemCount(board);
                        item.pszText = name.data();
                        item.lParam = i.id;
                        int idx = ListView_InsertItem(board, &item);
                        if (i.id == selected) {
                            ListView_SetItemState(board, idx, LVIS_SELECTED | LVIS_FOCUSED, LVIS_SELECTED | LVIS_FOCUSED);
                            list = board;
                        }
                    }
                if (!list)
                    list = board;
            }
        }
        edit = input(selectedItem ? wide(selectedItem->title) : L"", 22, 346, cw, 34);
        SendMessageW(edit, EM_SETCUEBANNER, TRUE, (LPARAM)L"Nuevo pendiente o título del seleccionado");
        label(L"Recordatorio · AAAA-MM-DD HH:MM", 22, 390, 300, 22);
        edit2 = input(selectedItem ? editDate(selectedItem->due) : L"", 22, 418, 280, 34);
        combo = dropdown({L"Sin repetición", L"Cada día", L"Cada semana"}, 316, 418, cw - 294, 34);
        if (selectedItem)
            SendMessageW(combo, CB_SETCURSEL,
                         selectedItem->repeat == "daily"    ? 1
                         : selectedItem->repeat == "weekly" ? 2
                                                            : 0,
                         0);
        button(L"Guardar", 22, 467, 122, 36, [this] {
            auto title = windowText(edit);
            if (title.empty())
                throw std::runtime_error("Escribe el pendiente.");
            Item i;
            if (selected)
                if (auto old = store.get(selected))
                    i = *old;
            i.kind = "task";
            i.title = utf8(title);
            i.due = parseDue(windowText(edit2));
            int repeat = (int)SendMessageW(combo, CB_GETCURSEL, 0, 0);
            i.repeat = repeat == 1 ? "daily" : repeat == 2 ? "weekly" : "";
            selected = store.save(i);
            pendingDeleteId = 0;
            buildPanel();
        });
        button(L"+ Nuevo", 154, 467, 122, 36, [this] {
            selected = 0;
            pendingDeleteId = 0;
            buildPanel();
        });
        button(L"Enfocar", 286, 467, 110, 36, [this] {
            if (auto i = store.get(selected)) {
                focusTask = wide(i->title);
                action(Focus);
            }
        });
        bool confirmDelTask = selected != 0 && pendingDeleteId == selected;
        style(button(confirmDelTask ? L"Confirmar" : L"Eliminar", 406, 467, cw - 384, 36, [this] { deleteSelected(); }),
              confirmDelTask ? Primary : Button);
        const wchar_t *names[] = {L"Por hacer", L"En curso", L"Terminado"};
        for (int s = 0; s < 3; s++)
            button(names[s], 22 + s * ((cw - 16) / 3 + 8), 516, (cw - 16) / 3, 36, [this, s] {
                if (auto i = store.get(selected)) {
                    if (s == 2)
                        store.completeTask(selected);
                    else {
                        i->status = s;
                        store.save(*i);
                    }
                    buildPanel();
                }
            });
    } else if (page == Search) {
        title(L"Buscar", L"Notas, pendientes, referencias, enlaces y herramientas");
        edit = input(L"", 22, 86, cw, 38);
        SendMessageW(edit, EM_SETCUEBANNER, TRUE, (LPARAM)L"Escribe para buscar…");
        list = itemList(22, 140, cw, bottom - 160);
        std::vector<Item> items;
        for (auto &[action, name] : commands) {
            Item i;
            i.id = -action;
            i.kind = "command";
            i.title = utf8(name);
            items.push_back(i);
        }
        fillList(items);
        button(L"Abrir seleccionado", 22, bottom, cw, 36, [this] {
            if (selected < 0) {
                action((int)-selected);
                return;
            }
            if (auto i = store.get(selected)) {
                int p = i->kind == "note"       ? Notes
                        : i->kind == "task"     ? Tasks
                        : i->kind == "mood"     ? Moodboard
                        : i->kind == "clip"     ? Clipboard
                        : i->kind == "shortcut" ? Shortcuts
                        : i->kind == "event"    ? Calendar
                                                : Reading;
                auto id = i->id;
                showPanel(p);
                selected = id;
                buildPanel();
            }
        });
    } else if (page == Focus) {
        title(L"Enfoque", focusTask.empty() ? L"Un bloque de tiempo para avanzar" : focusTask);
        auto sec = focusRunning ? std::max<int64_t>(0, focusEnd - now()) : focusRemaining;
        preview =
            label(std::to_wstring(sec / 60) + L":" + (sec % 60 < 10 ? L"0" : L"") + std::to_wstring(sec % 60),
                  22, 120, cw, 64, true);
        label(L"Duración en minutos", 22, 214, cw, 24);
        edit = input(std::to_wstring(focusRemaining / 60), 22, 248, cw, 36);
        edit2 = input(focusTask, 22, 310, cw, 38);
        SendMessageW(edit2, EM_SETCUEBANNER, TRUE, (LPARAM)L"¿En qué vas a trabajar?");
        button(focusRunning ? L"Pausar" : L"Comenzar", 22, 382, 240, 44, [this] {
            if (focusRunning) {
                focusRemaining = std::max<int64_t>(0, focusEnd - now());
                focusRunning = false;
            } else {
                focusRemaining = parseIntField(windowText(edit), L"Duración", 1, 240) * 60;
                focusTask = windowText(edit2);
                focusEnd = now() + focusRemaining;
                focusRunning = true;
            }
            buildPanel();
            layout();
        });
        button(L"Reiniciar", 276, 382, cw - 254, 44, [this] {
            focusRunning = false;
            focusRemaining = 25 * 60;
            buildPanel();
            layout();
        });
    } else if (page == Clipboard) {
        title(L"Portapapeles",
              clipboardCapture.active() ? L"Historial local · texto, imágenes y archivos"
                                        : L"Captura pausada · actívala para guardar copias nuevas");
        list = itemList(22, 86, cw, 250);
        fillList(store.list("clip", "", 80, offset));
        edit2 = input(
            selectedItem ? wide(selectedItem->body.empty() ? selectedItem->path : selectedItem->body) : L"",
            22, 350, cw, 100, true);
        SendMessageW(edit2, EM_SETREADONLY, TRUE, 0);
        button(L"Copiar", 22, 466, 100, 36, [this] {
            if (auto i = store.get(selected))
                copyItem(*i);
        });
        button(L"Fijar / soltar", 130, 466, 128, 36, [this] {
            if (auto i = store.get(selected)) {
                i->pinned = !i->pinned;
                store.save(*i);
                layout();
                buildPanel();
            }
        });
        button(L"Al tablero", 266, 466, 124, 36, [this] { clipboardToMoodboard(); });
        bool confirmDelClip = selected != 0 && pendingDeleteId == selected;
        style(button(confirmDelClip ? L"Confirmar" : L"Eliminar", 398, 466, cw - 376, 36, [this] { deleteSelected(); }),
              confirmDelClip ? Primary : Button);
        style(button(L"Enviar a ARCONTE…", 22, 516, 180, 36, [this] { sendToArconte(); }), Primary);
        button(clipboardCapture.active() ? L"Pausar captura" : L"Activar captura", 210, 516, 150, 36,
               [this] { setClipboardCapture(!clipboardCapture.active(), true); });
        button(L"Personalizar", 368, 516, cw - 346, 36, [this] {
            showPanel(Settings);
            offset = 3;
            buildPanel();
        });
    } else if (page == Moodboard) {
        title(L"Tablero de referencias", L"Tablero local de la barra · tu archivo de inspiración");
        edit = input(moodQuery, 22, 86, cw - 98, 34);
        SendMessageW(edit, EM_SETCUEBANNER, TRUE,
                     (LPARAM)L"Buscar o pegar un enlace…");
        button(L"Importar", W - 112, 86, 90, 34, [this] {
            auto p = pickFile(panel, false,
                              L"Imágenes\0*.png;*.jpg;*.jpeg;*.bmp;*.gif;*.webp;*.tif\0Todos\0*.*\0");
            if (!p.empty()) {
                importImage(p);
                buildPanel();
            }
        });
        style(button(L"Pegar", 22, 130, 76, 30, [this] {
            auto text = windowText(edit);
            if (text.starts_with(L"https://"))
                copyText(panel, text);
            pasteMoodboard();
        }),Ghost);
        edit2 = input(activeCollection, 108, 130, cw - 86, 30);
        SendMessageW(edit2, EM_SETCUEBANNER, TRUE, (LPARAM)L"Colección, etiquetas");
        imageList = ImageList_Create(px(174), px(102), ILC_COLOR32, 1, 24);
        list = CreateWindowExW(0, WC_LISTVIEWW, L"",
                               WS_CHILD | WS_VISIBLE | WS_TABSTOP | LVS_ICON | LVS_SHOWSELALWAYS, px(22),
                               px(174), px(cw), px(268), panel,
                               (HMENU)(INT_PTR)nextControl++, instance, nullptr);
        controlFont(*this, list);
        ListView_SetBkColor(list, theme.surface);
        ListView_SetTextBkColor(list, theme.surface);
        ListView_SetTextColor(list, theme.text);
        ListView_SetImageList(list, imageList, LVSIL_NORMAL);
        ListView_SetIconSpacing(list, px(190), px(132));
        fillMoodboard();
        button(L"Pegar imagen", 22, 450, 106, 30, [this] { pasteMoodboard(); });
        button(L"Colección", 134, 450, 82, 30, [this] {
            activeCollection = windowText(edit2);
            if (auto i = store.get(selected)) {
                i->collection = utf8(activeCollection);
                store.save(*i);
                notice(L"Colección guardada");
            }
        });
        button(L"★", 222, 450, 32, 30, [this] {
            if (auto i = store.get(selected)) {
                i->pinned = !i->pinned;
                store.save(*i);
                layout();
                buildPanel();
            }
        });
        button(L"Abrir", 260, 450, 58, 30, [this] {
            if (selected) {
                auto id = selected;
                showPanel(MoodPreview);
                selected = id;
                buildPanel();
            }
        });
        bool confirmDelMood = selected != 0 && pendingDeleteId == selected;
        style(button(confirmDelMood ? L"Confirmar" : L"Eliminar", 324, 450, cw - 302, 30, [this] { deleteSelected(); }),
              confirmDelMood ? Primary : Button);
        style(label(L"Alquimia visual · local (WIC)", 22, 492, cw, 22),Section);
        style(button(L"Optimizar o convertir (WIC)", 22, 524, cw - 76, 34, [this] {
            if (selected) {
                if (auto i = store.get(selected))
                    if (!i->path.empty())
                        toolImage = wide(i->path);
            }
            showPanel(ImageTools);
        }),Primary,ImageTools);
        style(button(L"Más →", W - 86, 524, 64, 34, [this] {
            offset += 24;
            if (store.list("mood", utf8(moodQuery), 1, offset).empty())
                offset = 0;
            buildPanel();
        }),Ghost);
    } else if (page == MoodPreview) {
        std::wstring meta = L"Vista ampliada";
        if (selectedItem && !selectedItem->path.empty()) {
            try {
                auto info = inspectImage(wide(selectedItem->path));
                meta = std::to_wstring(info.width) + L" × " + std::to_wstring(info.height) + L" px · " +
                       info.format + L" · " + std::to_wstring(std::max<uint64_t>(1, info.bytes / 1024)) + L" KB";
            } catch (...) {}
        }
        title(selectedItem ? wide(selectedItem->title) : L"Referencia", meta);
        if (selectedItem && !selectedItem->path.empty()) {
            panelBitmap = loadBitmap(wide(selectedItem->path), px(cw), px(std::max(100, bottom - 140)));
            preview = CreateWindowExW(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_BITMAP | SS_CENTERIMAGE,
                                      px(22), px(90), px(cw), px(std::max(100, bottom - 140)), panel, nullptr,
                                      instance, nullptr);
            SendMessageW(preview, STM_SETIMAGE, IMAGE_BITMAP, (LPARAM)panelBitmap);
            label(wide(selectedItem->collection), 22, bottom - 40, cw, 28);
            if (!selectedItem->source.empty())
                button(L"Abrir origen ↗", 280, bottom, cw - 258, 36,
                       [source = selectedItem->source] { open(wide(source)); });
        }
        button(L"← Tablero", 22, bottom, 240, 36, [this] { showPanel(Moodboard); });
    } else if (page == Calendar) {
        calendarPanel();
    } else if (page == Reading || page == Shortcuts) {
        bool reading = page == Reading;
        title(reading ? L"Leer después" : L"Accesos",
              reading ? L"Páginas, artículos y documentos" : L"Aplicaciones, carpetas y páginas");
        list = itemList(22, 86, cw, 240);
        fillList(store.list(reading ? "reading" : "shortcut"));
        edit = input(selectedItem ? wide(selectedItem->title) : L"", 22, 342, cw, 34);
        SendMessageW(edit, EM_SETCUEBANNER, TRUE, (LPARAM)L"Nombre");
        edit2 = input(selectedItem
                          ? wide(selectedItem->source.empty() ? selectedItem->path : selectedItem->source)
                          : L"",
                      22, 391, cw, 34);
        SendMessageW(edit2, EM_SETCUEBANNER, TRUE, (LPARAM)L"Enlace o ruta");
        button(L"Guardar", 22, 444, 115, 36, [this, reading] {
            Item i;
            if (selected)
                if (auto old = store.get(selected))
                    i = *old;
            i.kind = reading ? "reading" : "shortcut";
            i.title = utf8(windowText(edit));
            auto target = windowText(edit2);
            if (target.empty())
                throw std::runtime_error("Escribe un enlace o una ruta.");
            if (target.starts_with(L"https://") || target.starts_with(L"http://"))
                i.source = utf8(target);
            else if (fs::exists(target))
                i.path = utf8(target);
            else
                throw std::runtime_error("Usa un enlace HTTP(S) o un archivo existente.");
            if (i.title.empty())
                i.title = utf8(target);
            store.save(i);
            selected = 0;
            buildPanel();
        });
        button(L"Abrir", 147, 444, 110, 36, [this] {
            if (auto i = store.get(selected))
                open(wide(i->source.empty() ? i->path : i->source));
        });
        button(L"+ Nuevo", 267, 444, 110, 36, [this] {
            selected = 0;
            pendingDeleteId = 0;
            buildPanel();
        });
        bool confirmDelRead = selected != 0 && pendingDeleteId == selected;
        style(button(confirmDelRead ? L"Confirmar" : L"Eliminar", 387, 444, cw - 365, 36, [this] { deleteSelected(); }),
              confirmDelRead ? Primary : Button);
        button(L"Elegir archivo", 22, 498, 220, 36, [this] {
            auto p = pickFile(panel);
            if (!p.empty()) {
                SetWindowTextW(edit2, p.c_str());
                SetWindowTextW(edit, fs::path(p).filename().c_str());
            }
        });
        button(L"Fijar / soltar", 256, 498, cw - 234, 36, [this] {
            if (auto i = store.get(selected)) {
                i->pinned = !i->pinned;
                store.save(*i);
                layout();
                buildPanel();
            }
        });
    } else if (page == Calculator) {
        title(L"Calculadora", L"Operaciones, porcentajes, paréntesis y funciones");
        edit = input(L"", 22, 90, cw, 46);
        SendMessageW(edit, EM_SETCUEBANNER, TRUE, (LPARAM)L"Ej. (128 × 4) + 10%");
        preview = label(toolResult.empty() ? L"0" : toolResult, 22, 155, cw, 50, true);
        std::vector<std::wstring> keys = {L"7", L"8", L"9", L"/", L"4", L"5", L"6", L"*",
                                          L"1", L"2", L"3", L"-", L"0", L".", L"%", L"+"};
        int width = (cw - 30) / 4;
        for (int i = 0; i < 16; i++) {
            auto key = keys[i];
            button(key, 22 + (i % 4) * (width + 10), 230 + (i / 4) * 54, width, 44, [this, key] {
                SendMessageW(edit, EM_REPLACESEL, TRUE, (LPARAM)key.c_str());
                SetFocus(edit);
            });
        }
        const int actionWidth = (cw - 20) / 3;
        button(L"Limpiar", 22, 465, actionWidth, 42, [this] {
            SetWindowTextW(edit, L"");
            SetWindowTextW(preview, L"");
        });
        button(L"Copiar", 32 + actionWidth, 465, actionWidth, 42, [this] { copyText(panel, windowText(preview)); });
        button(L"=", 42 + actionWidth * 2, 465, cw - actionWidth * 2 - 20, 42, [this] {
            toolResult = number(calculate(windowText(edit)), 8);
            while (toolResult.size() > 1 && toolResult.back() == L'0')
                toolResult.pop_back();
            if (toolResult.back() == L'.')
                toolResult.pop_back();
            SetWindowTextW(preview, toolResult.c_str());
            Item i;
            i.kind = "calc";
            i.title = utf8(windowText(edit));
            i.body = utf8(toolResult);
            store.save(i);
        });
    } else if (page == Converter) {
        title(L"Conversor", L"Longitud, peso, temperatura, datos y tiempo");
        edit = input(L"1", 22, 100, cw, 44);
        std::vector<std::wstring> units = {L"m",  L"cm",  L"mm",  L"km", L"in",  L"ft", L"kg",
                                           L"g",  L"lb",  L"oz",  L"°C", L"°F",  L"K",  L"MB",
                                           L"GB", L"MiB", L"GiB", L"s",  L"min", L"h"};
        combo = dropdown(units, 22, 180, 230, 38);
        combo2 = dropdown(units, 275, 180, cw - 253, 38);
        SendMessageW(combo2, CB_SETCURSEL, 1, 0);
        preview = label(L"", 22, 260, cw, 60, true);
        button(L"Convertir", 22, 355, cw, 44, [this, units] {
            double value = calculate(windowText(edit));
            int from = (int)SendMessageW(combo, CB_GETCURSEL, 0, 0),
                to = (int)SendMessageW(combo2, CB_GETCURSEL, 0, 0);
            toolResult = number(convert(value, units[from], units[to]), 6) + L" " + units[to];
            SetWindowTextW(preview, toolResult.c_str());
        });
        button(L"Copiar resultado", 22, 425, cw, 38, [this] { copyText(panel, toolResult); });
    } else if (page == Capture) {
        title(L"Captura + OCR", L"Selecciona un área y extrae su texto");
        button(L"Seleccionar área", 22, 88, 230, 38, [this] {
            captureOcr = true;
            startOverlay(Capture);
        });
        button(L"Abrir imagen para OCR", 266, 88, cw - 244, 38, [this] {
            auto p = pickFile(panel, false, L"Imágenes\0*.png;*.jpg;*.jpeg;*.bmp;*.webp;*.gif;*.tif;*.tiff\0", L"png");
            if (!p.empty()) {
                auto ext = lower(fs::path(p).extension().wstring());
                if (ext != L".png" && ext != L".jpg" && ext != L".jpeg" && ext != L".bmp" &&
                    ext != L".webp" && ext != L".gif" && ext != L".tif" && ext != L".tiff") {
                    toolImage.clear();
                    throw std::runtime_error("Elige un archivo de imagen válido.");
                }
                HBITMAP probe = nullptr;
                try {
                    probe = loadBitmap(p, 1, 1);
                } catch (...) {
                    toolImage.clear();
                    throw std::runtime_error("No se pudo decodificar la imagen seleccionada.");
                }
                DeleteObject(probe);
                auto path = fs::path(p);
                auto result = std::make_shared<std::wstring>();
                launchJob([result, path] { *result = performOcr(path); },
                          [this, path, result] {
                              toolImage = path;
                              toolResult = *result;
                              if (page == Capture)
                                  buildPanel();
                          });
            }
        });
        edit2 = input(toolResult, 22, 150, cw, bottom - 220, true);
        button(L"Copiar texto", 22, bottom, 150, 36, [this] { copyText(panel, windowText(edit2)); });
        button(L"Guardar nota", 182, bottom, 160, 36, [this] {
            Item i;
            i.kind = "note";
            i.title = "Texto de captura";
            i.body = utf8(windowText(edit2));
            store.save(i);
            notice(L"Nota guardada");
        });
        button(L"Ver captura", 352, bottom, cw - 330, 36, [this] {
            if (toolImage.empty())
                return;
            auto ext = lower(toolImage.extension().wstring());
            if (ext != L".png" && ext != L".jpg" && ext != L".jpeg" && ext != L".bmp" &&
                ext != L".webp" && ext != L".gif" && ext != L".tif" && ext != L".tiff") {
                toolImage.clear();
                throw std::runtime_error("La captura seleccionada no es una imagen válida.");
            }
            HBITMAP probe = loadBitmap(toolImage, 1, 1);
            DeleteObject(probe);
            open(toolImage.wstring());
        });
    } else if (page == ColorPicker) {
        title(L"Cuentagotas", L"El color seleccionado está copiado al portapapeles");
        label(toolResult, 22, 130, cw, 70, true);
        button(L"Elegir otro color", 22, 250, cw, 44, [this] { startOverlay(ColorPicker); });
        button(L"Guardar en notas", 22, 320, cw, 38, [this] {
            Item i;
            i.kind = "note";
            i.title = "Color " + utf8(toolResult);
            i.body = utf8(toolResult);
            store.save(i);
            notice(L"Color guardado");
        });
    } else if (page == ImageTools) {
        title(L"Imágenes (WIC)", L"Convierte y optimiza localmente conservando el original");
        button(L"Elegir imagen", 22, 90, cw, 38, [this] {
            auto p = pickFile(panel, false, L"Imágenes\0*.png;*.jpg;*.jpeg;*.bmp;*.webp;*.gif;*.tif;*.tiff\0", L"png");
            if (!p.empty()) {
                HBITMAP probe = loadBitmap(p, 1, 1);
                DeleteObject(probe);
                toolImage = p;
                buildPanel();
            }
        });
        std::wstring imageMeta = L"Sin imagen seleccionada";
        if (!toolImage.empty()) {
            imageMeta = toolImage.filename().wstring();
            try {
                auto info = inspectImage(toolImage);
                imageMeta += L" · " + std::to_wstring(info.width) + L" × " + std::to_wstring(info.height) +
                             L" px · " + info.format + L" · " +
                             std::to_wstring(std::max<uint64_t>(1, info.bytes / 1024)) + L" KB";
            } catch (...) {}
        }
        style(label(imageMeta, 22, 147, cw, 42), Muted);
        label(L"Ancho máximo", 22, 215, 220, 24);
        edit = input(L"1600", 22, 248, 230, 36);
        label(L"Alto máximo", 275, 215, 220, 24);
        edit2 = input(L"1600", 275, 248, cw - 253, 36);
        combo = dropdown({L"PNG", L"JPEG", L"BMP"}, 22, 324, cw, 36);
        label(L"Calidad JPEG (10–100)", 22, 387, 260, 24);
        auto quality = input(L"88", 310, 380, cw - 288, 34);
        style(button(L"Guardar copia optimizada…", 22, 449, cw, 44, [this, quality] {
            if (toolImage.empty())
                throw std::runtime_error("Selecciona una imagen.");
            int format = (int)SendMessageW(combo, CB_GETCURSEL, 0, 0);
            auto destination = pickFile(panel, true,
                                        format == 1   ? L"JPEG\0*.jpg\0"
                                        : format == 2 ? L"BMP\0*.bmp\0"
                                                      : L"PNG\0*.png\0",
                                        format == 1   ? L"jpg"
                                        : format == 2 ? L"bmp"
                                                      : L"png");
            if (destination.empty())
                return;
            fs::path p = destination;
            if (lower(p.extension().wstring()) != (format == 1 ? L".jpg" : format == 2 ? L".bmp" : L".png"))
                throw std::runtime_error("Usa la extensión del formato seleccionado.");
            int w = parseIntField(windowText(edit), L"Ancho máximo", 1, 8192);
            int h = parseIntField(windowText(edit2), L"Alto máximo", 1, 8192);
            int q = parseIntField(windowText(quality), L"Calidad JPEG", 10, 100);
            auto src = toolImage;
            launchJob([src, p, w, h, q] { resizeImage(src, p, w, h, q); });
        }), Primary);
    } else if (page == QR) {
        title(L"Código QR", L"Generar desde texto o leer una imagen");
        edit = input(L"", 22, 90, cw, 70, true);
        button(L"Generar QR", 22, 178, 240, 36, [this] {
            auto value = windowText(edit);
            toolImage = dataRoot() / L"cache" / L"qr.png";
            createQR(value, toolImage);
            auto bitmap = loadBitmap(toolImage, px(220), px(220));
            SendMessageW(preview, STM_SETIMAGE, IMAGE_BITMAP, (LPARAM)bitmap);
            if (panelBitmap)
                DeleteObject(panelBitmap);
            panelBitmap = bitmap;
        });
        button(L"Leer QR", 276, 178, cw - 254, 36, [this] {
            auto p = pickFile(panel);
            if (!p.empty()) {
                toolResult = readQR(p);
                SetWindowTextW(edit, toolResult.c_str());
                notice(L"QR leído");
            }
        });
        preview = CreateWindowExW(0, L"STATIC", L"", WS_CHILD | WS_VISIBLE | SS_BITMAP | SS_CENTERIMAGE,
                                  px(22), px(235), px(cw), px(230), panel, nullptr, instance, nullptr);
        button(L"Copiar texto", 22, 490, 240, 38, [this] { copyText(panel, windowText(edit)); });
        button(L"Guardar QR", 276, 490, cw - 254, 38, [this] {
            if (toolImage.empty())
                return;
            auto p = pickFile(panel, true);
            if (!p.empty())
                fs::copy_file(toolImage, p, fs::copy_options::overwrite_existing);
        });
    } else if (page == Layouts) {
        title(L"Ventanas", L"Las distribuciones respetan el espacio de la barra");
        button(L"▯ ▯     Mitades", 22, 100, cw, 60, [this] { snap(0); });
        button(L"▯ ▏     Dos tercios + un tercio", 22, 182, cw, 60, [this] { snap(1); });
        button(L"▯ ▯ ▯     Tres columnas", 22, 264, cw, 60, [this] { snap(2); });
        button(L"Guardar distribución actual", 22, 370, cw, 42, [this] { saveLayout(); });
        button(L"Restaurar distribución guardada", 22, 434, cw, 42, [this] { restoreLayout(); });
        label(L"Se usan las ventanas abiertas de esta pantalla. La reserva de la barra también se aplica al "
              L"maximizar.",
              22, 510, cw, 65);
    } else if (page == Audio) {
        title(L"Audio", L"Salida, micrófono y reproducción");
        auto outputs = audioDevices(false), inputs = audioDevices(true);
        std::vector<std::wstring> names;
        for (auto &x : outputs)
            names.push_back(x.second);
        if (names.empty())
            names.push_back(L"No disponible");
        label(L"Salida", 22, 96, cw, 25);
        combo = dropdown(names, 22, 130, cw, 36);
        button(L"Usar esta salida", 22, 185, cw, 36, [this, outputs] {
            int n = (int)SendMessageW(combo, CB_GETCURSEL, 0, 0);
            if (n >= 0 && n < (int)outputs.size())
                setAudioDevice(outputs[n].first);
        });
        names.clear();
        for (auto &x : inputs)
            names.push_back(x.second);
        if (names.empty())
            names.push_back(L"No disponible");
        label(L"Micrófono", 22, 250, cw, 25);
        combo2 = dropdown(names, 22, 285, cw, 36);
        button(L"Usar micrófono", 22, 340, 240, 36, [this, inputs] {
            int n = (int)SendMessageW(combo2, CB_GETCURSEL, 0, 0);
            if (n >= 0 && n < (int)inputs.size())
                setAudioDevice(inputs[n].first, true);
        });
        button(L"Silenciar / activar micrófono", 276, 340, cw - 254, 36, [this] { volume(0, true); });
        button(L"Volumen −", 22, 415, 155, 40, [this] { volume(-5); });
        button(L"Silenciar", 187, 415, 155, 40, [this] { volume(0); });
        button(L"Volumen +", 352, 415, cw - 330, 40, [this] { volume(5); });
        button(L"Anterior", 22, 485, 155, 40, [this] { media(MediaPrev); });
        button(L"Reproducir / pausar", 187, 485, 155, 40, [this] { media(MediaPlay); });
        button(L"Siguiente", 352, 485, cw - 330, 40, [this] { media(MediaNext); });
    } else if (page == Chat) {
        title(L"ChatGPT", L"Tu cuenta web de ChatGPT · copiar y abrir");
        edit = input(L"", 22, 88, cw, 220, true);
        SendMessageW(edit, EM_SETCUEBANNER, TRUE, (LPARAM)L"¿Qué quieres preguntar en ChatGPT?");
        style(button(L"Copiar y abrir ChatGPT", 22, 326, cw, 40, [this] {
            auto s = windowText(edit);
            if (s.empty())
                throw std::runtime_error("Escribe una pregunta antes de abrir ChatGPT.");
            askAI(s);
        }), Primary);
        style(label(L"La barra copia tu texto al portapapeles y abre chatgpt.com en tu navegador, sin claves API ni cobros.", 22, 382, cw, 44), Muted);
        button(L"Ver detalle en Ajustes", 22, bottom, cw, 36, [this] {
            showPanel(Settings);
            offset = 2;
            buildPanel();
        });
    } else if (page == Director) {
        title(L"Modo director", L"Prepara una sesión local y ajústala antes de comenzar");
        edit = input(L"", 22, 90, cw, 70, true);
        SendMessageW(edit, EM_SETCUEBANNER, TRUE, (LPARAM)L"¿Qué quieres dejar terminado?");
        auto duration = input(L"45", 22, 178, 90, 34);
        label(L"minutos disponibles", 126, 184, 270, 26);
        edit2 = input(L"", 22, 284, cw, std::max(120, bottom - 350), true);
        button(L"Preparar plan local", 22, 230, 230, 36, [this, duration] {
            int minutes = parseIntField(windowText(duration), L"Duración", 10, 240);
            std::wstring plan =
                L"Objetivo: " + windowText(edit) + L"\r\n\r\n" + std::to_wstring(minutes / 9) +
                L" min · Definir el resultado\r\n" + std::to_wstring(minutes / 6) +
                L" min · Ordenar materiales\r\n" +
                std::to_wstring(minutes - minutes / 9 - minutes / 6 - minutes / 5 - minutes / 9) +
                L" min · Desarrollar el trabajo\r\n" + std::to_wstring(minutes / 5) + L" min · Revisar\r\n" +
                std::to_wstring(minutes / 9) + L" min · Guardar y anotar siguiente paso";
            SetWindowTextW(edit2, plan.c_str());
        });
        button(L"Preparar en ChatGPT", 264, 230, cw - 242, 36, [this, duration] {
            int minutes = parseIntField(windowText(duration), L"Duración", 10, 240);
            askAI(L"Prepara una sesión de " + std::to_wstring(minutes) +
                  L" minutos, con pasos y tiempos editables, para: " + windowText(edit));
        });
        style(button(L"Guardar e iniciar", 22, bottom, cw, 38, [this, duration] {
            auto text = windowText(edit2);
            if (text.empty())
                throw std::runtime_error("Prepara o escribe un plan primero.");
            Item i;
            i.kind = "note";
            i.title = "Sesión: " + utf8(windowText(edit));
            i.body = utf8(text);
            store.save(i);
            focusRemaining = parseIntField(windowText(duration), L"Duración", 1, 240) * 60;
            focusTask = windowText(edit);
            focusEnd = now() + focusRemaining;
            focusRunning = true;
            showPanel(Focus);
        }), Primary);
    } else if (page == Inbox) {
        inboxPanel(cw);
    } else if (page == Settings) {
        settings();
    }
    RECT finalRect;
    GetClientRect(panel, &finalRect);
    int clientH = finalRect.bottom;
    int maxBottom = 0;
    for (HWND c = GetWindow(panel, GW_CHILD); c; c = GetWindow(c, GW_HWNDNEXT)) {
        RECT cr{};
        GetWindowRect(c, &cr);
        MapWindowPoints(nullptr, panel, (POINT *)&cr, 2);
        maxBottom = std::max<int>(maxBottom, cr.bottom);
    }
    int statusY = scrollable ? std::max(H - 21, int(dp(maxBottom)) + 10) : H - 21;
    status = label(L"", 22, statusY, int(dp(rect.right))-44, 18);
    style(status,Muted);
    compactPanel();
    if (scrollable) {
        contentHeight = std::max<int>(clientH, px(statusY + 26));
        if (contentHeight > clientH) {
            SCROLLINFO si{sizeof(si), SIF_RANGE | SIF_PAGE | SIF_POS, 0, contentHeight - 1, UINT(clientH), 0};
            SetScrollInfo(panel, SB_VERT, &si, TRUE);
            ShowScrollBar(panel, SB_VERT, TRUE);
        } else {
            ShowScrollBar(panel, SB_VERT, FALSE);
        }
    } else {
        ShowScrollBar(panel, SB_VERT, FALSE);
    }
    SendMessageW(panel, WM_SETREDRAW, TRUE, 0);
    RedrawWindow(panel, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW);
    refreshPerformance();
}
void App::refreshConnections() {
    if (!panel || page != Settings || offset != 6 || connectionLabels.size() != 6) return;
    Usage values[2];
    { std::lock_guard lock(metricsMutex); values[0] = codex; values[1] = claude; }
    for (int n = 0; n < 2; n++) {
        const auto &u = values[n];
        std::wstring account = u.account.empty() ? L"Sin cuenta verificada" : u.account;
        std::wstring state = u.refreshing ? L"Actualizando…" : usageAvailable(u,now()) >= 0 ?
            L"Conectado · "+number(usageAvailable(u,now()),0)+L" % disponible" :
            u.source.empty() ? L"Esperando la primera lectura…" : u.source;
        if (u.retryAt > now() && !u.refreshing) state += L" · reintento pendiente";
        std::wstring last = u.updated ? L"Última lectura: "+stamp(u.updated) : L"Aún no hay una lectura actual";
        const std::wstring lines[] = {account,state,last};
        for (int row = 0; row < 3; row++) if (IsWindow(connectionLabels[n*3+row]))
            SetWindowTextW(connectionLabels[n*3+row],lines[row].c_str());
    }
}
void App::settings() {
    RECT r;
    GetClientRect(panel, &r);
    int W = int(dp(r.right)), cw = W - 44;
    title(L"Ajustes", L"Personaliza la barra y sus conexiones");
    std::vector<std::pair<std::wstring,int>> tabs = {{L"General",0},{L"Cuotas",6},{L"Agenda",1},
        {L"ChatGPT",2},{L"Barra",4},{L"Historial",3},{L"Alertas",5}};
    for (int n = 0; n < int(tabs.size()); n++) {
        int tab = tabs[n].second;
        style(button(tabs[n].first,22+n*(cw/7),88,cw/7-4,32,[this,tab] {
            offset = tab;
            pendingClearClips = false;
            buildPanel();
        }),offset == tab ? Primary : Ghost);
    }
    if (offset == 0) {
        style(label(L"Apariencia",22,148,cw,26),Section);
        label(L"Tema",22,194,200,25);
        combo = dropdown({L"Oscuro (#15120F)",L"Claro (#F6F2EB)"},252,188,cw-230,34);
        SendMessageW(combo, CB_SETCURSEL, theme.light ? 1 : 0, 0);
        label(L"Altura de la barra",22,250,200,25);
        edit = input(std::to_wstring(height),252,244,cw-230,34);
        label(L"Cristal",22,306,200,25);
        int currentAlpha = parseIntSetting(store.setting("opacity","248"),248,180,255);
        std::vector<int> alphas = {190,220,248};
        std::vector<std::wstring> glassLabels = {L"Más transparente",L"Equilibrado",L"Más contraste"};
        auto found = std::find(alphas.begin(),alphas.end(),currentAlpha);
        int selectedAlpha = int(found-alphas.begin());
        if (found == alphas.end()) { alphas.push_back(currentAlpha); glassLabels.push_back(L"Personalizado"); }
        HWND glass = dropdown(glassLabels,252,300,cw-230,34);
        SendMessageW(glass,CB_SETCURSEL,selectedAlpha,0);
        label(L"Atajo de búsqueda",22,362,200,25);
        HWND hot = CreateWindowExW(0, HOTKEY_CLASSW, L"", WS_CHILD | WS_VISIBLE | WS_TABSTOP, px(252),
                                   px(356), px(cw-230), px(34), panel, nullptr, instance, nullptr);
        controlFont(*this, hot);
        SetWindowLongPtrW(hot,GWL_STYLE,GetWindowLongPtrW(hot,GWL_STYLE)&~WS_BORDER);
        SetWindowLongPtrW(hot,GWL_EXSTYLE,GetWindowLongPtrW(hot,GWL_EXSTYLE)&~(WS_EX_CLIENTEDGE|WS_EX_STATICEDGE));
        SetWindowPos(hot,nullptr,0,0,0,0,SWP_FRAMECHANGED|SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER|SWP_NOACTIVATE);
        style(hot,Hotkey);
        SendMessageW(hot, HKM_SETHOTKEY,
                     parseIntSetting(store.setting(
                         "hotkey", std::to_string(MAKEWORD(VK_SPACE, HOTKEYF_CONTROL | HOTKEYF_ALT))),
                         MAKEWORD(VK_SPACE, HOTKEYF_CONTROL | HOTKEYF_ALT)),
                     0);
        style(button(L"Aplicar cambios",22,414,cw,40,[this,hot,glass,alphas] {
            int h = parseIntField(windowText(edit), L"Altura de la barra", 36, 72),
                alpha = alphas[std::clamp(int(SendMessageW(glass,CB_GETCURSEL,0,0)),0,int(alphas.size())-1)];
            store.settingSet("height", std::to_string(h));
            store.settingSet("opacity", std::to_string(alpha));
            store.settingSet("theme", SendMessageW(combo, CB_GETCURSEL, 0, 0) == 1 ? "light" : "dark");
            height = h;
            WORD key = (WORD)SendMessageW(hot, HKM_GETHOTKEY, 0, 0);
            UINT mods = MOD_NOREPEAT;
            if (HIBYTE(key) & HOTKEYF_CONTROL)
                mods |= MOD_CONTROL;
            if (HIBYTE(key) & HOTKEYF_ALT)
                mods |= MOD_ALT;
            if (HIBYTE(key) & HOTKEYF_SHIFT)
                mods |= MOD_SHIFT;
            if ((mods & (MOD_CONTROL | MOD_ALT)) && LOBYTE(key)) {
                UnregisterHotKey(bar, 1);
                if (RegisterHotKey(bar, 1, mods, LOBYTE(key))) {
                    store.settingSet("hotkey", std::to_string(key));
                } else {
                    RegisterHotKey(bar, 1, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_SPACE);
                    notice(L"Atajo ocupado. Se mantiene Ctrl+Alt+Espacio.");
                }
            }
            setTheme();
            position();
            buildPanel();
        }),Primary);
        style(label(L"A tu manera",22,478,cw,26),Section);
        button(store.setting("alerts", "1") == "1" ? L"Alertas: activadas" : L"Alertas: desactivadas", 22,
               518,cw/2-6,36,[this] {
                   store.settingSet("alerts", store.setting("alerts", "1") == "1" ? "0" : "1");
                   buildPanel();
               });
        const auto startup = startupState();
        button(!startup ? L"Verificar inicio automático" :
               *startup ? L"Inicio automático: sí" : L"Inicio automático: no",
               28+cw/2,518,cw/2-6,36,[this] {
                   const auto registered = startupState();
                   if (!registered) {
                       notice(L"Revisa la entrada de inicio de Barra ARCONTE en Windows.");
                       return;
                   }
                   const bool enable = !*registered;
                   // Si el registro no se puede abrir, la clave queda sin valor: antes se
                   // usaba igualmente (comportamiento indefinido) y el ajuste se marcaba
                   // como cambiado aunque Windows no hubiera registrado nada.
                   HKEY key = nullptr;
                   LSTATUS status =
                       RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Run", 0,
                                       nullptr, 0, KEY_SET_VALUE, nullptr, &key, nullptr);
                   if (status == ERROR_SUCCESS) {
                       if (enable) {
                           auto value = L"\"" + (exeDir() / L"ArconteBar.exe").wstring() + L"\"";
                           status = RegSetValueExW(key, L"ArconteBar", 0, REG_SZ, (BYTE *)value.c_str(),
                                                   DWORD((value.size() + 1) * 2));
                       } else {
                           status = RegDeleteValueW(key, L"ArconteBar");
                           if (status == ERROR_FILE_NOT_FOUND) status = ERROR_SUCCESS;
                       }
                       RegCloseKey(key);
                   }
                   buildPanel();
                   if (status != ERROR_SUCCESS) notice(L"Windows no pudo cambiar el inicio automático.");
               });
        button(L"Abrir datos locales",22,568,cw/2-6,36,[] { open(dataRoot().wstring()); });
        button(L"Salir de la barra",28+cw/2,568,cw/2-6,36,[this] { action(Quit); });
        PROCESS_MEMORY_COUNTERS_EX m{sizeof(m)};
        GetProcessMemoryInfo(GetCurrentProcess(), (PROCESS_MEMORY_COUNTERS *)&m, sizeof(m));
        style(label(L"Memoria de la barra: "+number(m.PrivateUsage/1048576.,0)+L" MB",22,628,cw,24),Muted);
        style(label(L"Las ventanas respetan el espacio reservado arriba.",22,656,cw,24),Muted);
    } else if (offset == 1) {
        calendarSettings();
    } else if (offset == 2) {
        style(label(L"ChatGPT en tu navegador", 22, 148, cw, 26), Section);
        label(L"La barra copia tu pregunta al portapapeles y abre tu cuenta web de ChatGPT para pegarla.", 22, 184, cw, 44);
        style(label(L"Sin claves API ni facturación por uso: esta versión no envía consultas ni imágenes a servicios externos de pago.", 22, 238, cw, 44), Muted);
        style(button(L"Abrir ChatGPT en el navegador", 22, 304, cw, 38, [] { open(L"https://chatgpt.com/"); }), Primary);
        button(L"Ver cuota de agentes (Codex y Claude)", 22, 358, cw, 36, [this] {
            offset = 6; buildPanel();
        });
    } else if (offset == 3) {
        label(L"Límite de elementos recientes", 22, 150, cw, 24);
        edit = input(wide(store.setting("clipboard_limit", "200")), 22, 184, cw, 34);
        label(L"Conservar durante (días)", 22, 238, cw, 24);
        edit2 = input(wide(store.setting("clipboard_days", "30")), 22, 270, cw, 34);
        label(L"Aplicaciones excluidas · nombres separados por ;", 22, 326, cw, 24);
        auto exclusions = input(wide(store.setting("clipboard_excluded",
                                                   "bitwarden.exe;1password.exe;keepass.exe;keepassxc.exe")),
                                22, 360, cw, 80, true);
        button(L"Guardar preferencias", 22, 463, cw, 38, [this, exclusions] {
            store.settingSet("clipboard_limit",
                             std::to_string(parseIntField(windowText(edit), L"Límite de elementos", 10, 1000)));
            store.settingSet("clipboard_days",
                             std::to_string(parseIntField(windowText(edit2), L"Días de retención", 1, 365)));
            store.settingSet("clipboard_excluded", utf8(windowText(exclusions)));
            notice(L"Preferencias guardadas");
        });
        button(clipboardCapture.active() ? L"Pausar captura" : L"Activar captura", 22, 514, cw / 2 - 6, 38,
               [this] { setClipboardCapture(!clipboardCapture.active(), true); });
        style(button(pendingClearClips ? L"Confirmar borrado" : L"Borrar historial", 28 + cw / 2, 514, cw / 2 - 6, 38, [this] {
            if (!pendingClearClips) {
                pendingClearClips = true;
                buildPanel();
                notice(L"Pulsa «Confirmar borrado» para limpiar el historial no fijado.");
                return;
            }
            pendingClearClips = false;
            store.clearClips();
            pruneClipboardFiles();
            buildPanel();
            notice(L"Historial no fijado borrado");
        }), pendingClearClips ? Primary : Button);
        label(L"Activa la captura solo cuando quieras guardar tu portapapeles local.", 22, 574, cw, 55);
    } else if (offset == 4) {
        label(L"Accesos visibles · arrástralos en la barra para ordenar", 22, 140, cw, 28);
        list = itemList(22, 182, cw, 280);
        ListView_SetExtendedListViewStyle(list,
                                          LVS_EX_CHECKBOXES | LVS_EX_FULLROWSELECT | LVS_EX_DOUBLEBUFFER);
        auto hidden = json::parse(store.setting("hidden_actions", "[]"), nullptr, false);
        std::set<int> hide;
        if (hidden.is_array())
            for (auto &v : hidden)
                if (v.is_number_integer())
                    hide.insert(v.get<int>());
        std::map<int, std::wstring> names;
        for (auto &[id, name] : commands)
            names[id] = name;
        names[Home] = L"Inicio";
        names[Codex] = L"Uso de Codex";
        names[Claude] = L"Uso de Claude Code";
        names[Chat] = L"ChatGPT";
        names[Terminal] = L"PowerShell";
        names[MediaPrev] = L"Pista anterior";
        names[MediaPlay] = L"Reproducir / pausar";
        names[MediaNext] = L"Pista siguiente";
        for (int id : order) {
            if (id == Search || id == Tools || id == Calendar || id == Home || (desktopOnline && id == Chat))
                continue;
            std::wstring text = names[id];
            if (text.empty())
                continue;
            LVITEMW v{};
            v.mask = LVIF_TEXT | LVIF_PARAM;
            v.iItem = ListView_GetItemCount(list);
            v.pszText = text.data();
            v.lParam = id;
            int n = ListView_InsertItem(list, &v);
            ListView_SetCheckState(list, n, !hide.count(id));
        }
        label(L"Pantalla de la barra", 22, 482, cw, 24);
        auto screens = monitors();
        std::vector<std::wstring> labels;
        int selection = 0;
        for (size_t n = 0; n < screens.size(); n++) {
            labels.push_back(screens[n].second);
            if (utf8(screens[n].first) == store.setting("monitor"))
                selection = (int)n;
        }
        combo = dropdown(labels, 22, 518, cw, 34);
        SendMessageW(combo, CB_SETCURSEL, selection, 0);
        button(L"Guardar accesos y pantalla", 22, 580, cw, 40, [this, screens, hide] {
            std::map<int,bool> shown;
            for (int n = 0; n < ListView_GetItemCount(list); n++) {
                LVITEMW v{};
                v.mask = LVIF_PARAM;
                v.iItem = n;
                if (ListView_GetItem(list, &v))
                    shown[(int)v.lParam] = ListView_GetCheckState(list, n) != 0;
            }
            store.settingSet("hidden_actions", json(mergeHiddenActions(hide, shown)).dump());
            int n = (int)SendMessageW(combo, CB_GETCURSEL, 0, 0);
            if (n >= 0 && n < (int)screens.size())
                store.settingSet("monitor", utf8(screens[n].first));
            closePanel();
            unregisterBar();
            monitor = selectedMonitor(store.setting("monitor"));
            registerBar();
            layout();
        });
    } else if (offset == 6) {
        style(label(L"Cuota de agentes",22,148,cw,26),Section);
        style(label(L"Consulta lo que queda de tus suscripciones desde la barra.",22,182,cw,24),Muted);
        for (int n = 0; n < 2; n++) {
            int y = n == 0 ? 226 : 400;
            std::string prefix = n == 0 ? "codex" : "claude";
            unsigned bit = n == 0 ? 1u : 2u;
            bool enabled = store.setting(prefix+"_usage_enabled","0") == "1";
            style(label(n == 0 ? L"Codex" : L"Claude Code",22,y,cw-140,26),Section);
            button(enabled ? L"Pausar" : L"Conectar",22+cw-116,y-3,116,30,[this,prefix,bit,enabled] {
                store.settingSet(prefix+"_usage_enabled",enabled?"0":"1");
                { std::lock_guard lock(metricsMutex);
                  ++usageConsentRevision[bit-1];
                  auto &u = bit == 1 ? codex : claude;
                  u = {}; u.source = enabled ? L"Conexión pausada en Ajustes" : L"Conectando…"; }
                publishQuotaPools();
                usageRefresh.fetch_or(bit);
                buildPanel(); layout();
            });
            for (int row = 0; row < 3; row++) {
                HWND text = label(L"",22,y+32+row*24,cw,22);
                style(text,row == 0 ? Text : Muted);
                connectionLabels.push_back(text);
            }
            label(L"Actualizar cada",22,y+114,120,24);
            HWND interval = dropdown({L"1 minuto",L"2 minutos",L"5 minutos"},152,y+108,148,34);
            int seconds = usageInterval(store.setting(prefix+"_usage_seconds"),n == 0 ? 60 : 120);
            SendMessageW(interval,CB_SETCURSEL,seconds == 60 ? 0 : seconds == 120 ? 1 : 2,0);
            int id = GetDlgCtrlID(interval);
            callbacks[id] = [this,prefix,interval,bit] {
                int choice = int(SendMessageW(interval,CB_GETCURSEL,0,0));
                store.settingSet(prefix+"_usage_seconds",choice == 0 ? "60" : choice == 1 ? "120" : "300");
                usageRefresh.fetch_or(bit);
            };
            HWND refresh = button(L"Actualizar ahora",316,y+108,cw-294,34,[this,bit,prefix] {
                if (store.setting(prefix+"_usage_enabled","0") != "1") return;
                usageRefresh.fetch_or(bit);
            });
            EnableWindow(interval,enabled);
            EnableWindow(refresh,enabled);
        }
        style(label(L"Antigravity: sin lectura de cuota disponible.",22,568,cw,24),Muted);
        style(label(L"Solo al conectar: Claude lee .credentials.json y Codex consulta tu sesión local.",22,598,cw,38),Muted);
        style(label(L"Para cambiar de cuenta, inicia sesión en la aplicación correspondiente.",22,642,cw,38),Muted);
        refreshConnections();
    } else if (offset == 5) {
        label(L"Avisos como máximo cada cinco minutos", 22, 145, cw, 28);
        label(L"RAM utilizada (%)", 22, 200, 250, 26);
        auto ram = input(wide(store.setting("alert_ram", "90")), 290, 194, cw - 268, 34);
        label(L"CPU utilizada (%)", 22, 258, 250, 26);
        auto cpu = input(wide(store.setting("alert_cpu", "95")), 290, 252, cw - 268, 34);
        label(L"Disco disponible mínimo (GB)", 22, 316, 260, 26);
        auto disk = input(wide(store.setting("alert_disk", "10")), 290, 310, cw - 268, 34);
        label(L"Límite de cuota de agentes (%)", 22, 374, 250, 26);
        auto ai = input(wide(store.setting("alert_ai", "90")), 290, 368, cw - 268, 34);
        style(button(L"Guardar umbrales", 22, 440, cw, 40, [this, ram, cpu, disk, ai] {
            store.settingSet("alert_ram", std::to_string(parseIntField(windowText(ram), L"RAM utilizada", 1, 100)));
            store.settingSet("alert_cpu", std::to_string(parseIntField(windowText(cpu), L"CPU utilizada", 1, 100)));
            store.settingSet("alert_disk", std::to_string(parseIntField(windowText(disk), L"Disco disponible mínimo", 1, 10000)));
            store.settingSet("alert_ai", std::to_string(parseIntField(windowText(ai), L"Límite de cuota", 1, 100)));
            notice(L"Umbrales guardados");
        }), Primary);
        label(L"Los límites de cuota se evalúan solo con lecturas recientes.", 22, 512, cw, 56);
    }
}

LRESULT CALLBACK panelProc(HWND w, UINT msg, WPARAM wp, LPARAM lp) {
    if (!app)
        return DefWindowProcW(w, msg, wp, lp);
    auto &a = *app;
    try {
        switch (msg) {
        case WM_ERASEBKGND: return 1;
        case WM_PAINT: a.paintSurface(w); return 0;
        case WM_PRINTCLIENT: a.paintSurface(w,(HDC)wp); return 0;
        case WM_CTLCOLORSTATIC:
        case WM_CTLCOLOREDIT:
        case WM_CTLCOLORLISTBOX:
            SetTextColor((HDC)wp, a.theme.text);
            SetBkColor((HDC)wp, msg == WM_CTLCOLORSTATIC ? a.theme.bg : a.theme.surface);
            return (LRESULT)(msg == WM_CTLCOLORSTATIC ? a.backgroundBrush : a.surfaceBrush);
        case WM_DRAWITEM: {
            auto d = (DRAWITEMSTRUCT*)lp;
            if (d->CtlType == ODT_BUTTON) a.paintControl(d->hwndItem,d->hDC,d->itemState);
            if (d->CtlType == ODT_COMBOBOX) {
                RECT rect = d->rcItem;
                bool selected = (d->itemState & ODS_SELECTED) != 0;
                auto background = CreateSolidBrush(selected ? a.theme.hover : a.theme.surface);
                FillRect(d->hDC,&rect,background); DeleteObject(background);
                if (d->itemID != UINT(-1)) {
                    int length = int(SendMessageW(d->hwndItem,CB_GETLBTEXTLEN,d->itemID,0));
                    if (length >= 0 && length < 4096) {
                        std::wstring text(length+1,L'\0');
                        SendMessageW(d->hwndItem,CB_GETLBTEXT,d->itemID,(LPARAM)text.data());
                        auto old = SelectObject(d->hDC,a.fonts[0]);
                        SetBkMode(d->hDC,TRANSPARENT); SetTextColor(d->hDC,a.theme.text);
                        rect.left += a.px(10); rect.right -= a.px(8);
                        DrawTextW(d->hDC,text.c_str(),length,&rect,DT_LEFT|DT_VCENTER|DT_SINGLELINE|DT_END_ELLIPSIS);
                        SelectObject(d->hDC,old);
                    }
                }
            }
            return TRUE;
        }
        case WM_COMMAND: {
            int id = LOWORD(wp), code = HIWORD(wp);
            if (a.building)
                return 0;
            if (code == BN_CLICKED && a.callbacks.count(id)) {
                auto f = a.callbacks[id];
                f();
                return 0;
            }
            if (code == EN_CHANGE) {
                if (a.page == Notes && ((HWND)lp == a.edit || (HWND)lp == a.edit2)) {
                    a.editorDirty = true;
                    SetTimer(w, 1, 500, nullptr);
                } else if (a.page == Search && (HWND)lp == a.edit) {
                    auto query = lower(windowText(a.edit));
                    auto items = a.store.list("", utf8(query), 60);
                    for (auto &[action, name] : commands)
                        if (lower(name).find(query) != std::wstring::npos) {
                            Item i;
                            i.id = -action;
                            i.kind = "command";
                            i.title = utf8(name);
                            items.insert(items.begin(), i);
                        }
                    a.fillList(items);
                } else if (a.page == Moodboard && (HWND)lp == a.edit) {
                    a.moodQuery = windowText(a.edit);
                    a.offset = 0;
                    SetTimer(w, 2, 250, nullptr);
                } else if (a.page == Moodboard && (HWND)lp == a.edit2)
                    a.activeCollection = windowText(a.edit2);
            }
            if (code == CBN_SELCHANGE && a.page == Performance) {
                int n = (int)SendMessageW(a.combo, CB_GETCURSEL, 0, 0);
                a.store.settingSet("gpu", std::to_string(n));
                // The combo is still inside COMCTL32's selection callback. Keep
                // its HWND alive; rebuilding here destroys the active control.
                a.refreshPerformance();
                PostMessageW(a.bar,WM_REFRESH,0,0);
            }
            if ((code == CBN_SELCHANGE || code == CBN_CLOSEUP) && a.page == Settings && (a.offset == 6 || a.offset == 1) && a.callbacks.count(id)) {
                auto f = a.callbacks[id]; f(); // Keep the active combo HWND alive.
            }
            return 0;
        }
        case WM_TIMER:
            if (wp == 1) {
                KillTimer(w, 1);
                a.saveEditor();
            } else if (wp == 2) {
                KillTimer(w, 2);
                a.fillMoodboard();
            }
            return 0;
        case WM_NOTIFY: {
            auto n = (NMHDR *)lp;
            if (n->code == LVN_ITEMCHANGED) {
                auto change = (NMLISTVIEW *)lp;
                if (change->uNewState & LVIS_SELECTED) {
                    if (a.page == Tasks && !a.kanbanLists.empty()) {
                        for (HWND other : a.kanbanLists) {
                            if (other && other != n->hwndFrom) {
                                ListView_SetItemState(other, -1, 0, LVIS_SELECTED | LVIS_FOCUSED);
                            }
                        }
                    }
                    a.list = n->hwndFrom;
                    a.selectRow();
                }
                return 0;
            }
            if (n->code == NM_DBLCLK) {
                if (a.selected < 0) {
                    a.action((int)-a.selected);
                    return 0;
                }
                if (auto i = a.store.get(a.selected)) {
                    if (a.page == Clipboard)
                        a.copyItem(*i);
                    else if (a.page == Moodboard) {
                        auto id = i->id;
                        a.showPanel(MoodPreview);
                        a.selected = id;
                        a.buildPanel();
                    } else if (a.page == Reading || a.page == Calendar || a.page == Shortcuts)
                        open(wide(i->source.empty() ? i->path : i->source));
                    else if (a.page == Search) {
                        int p = i->kind == "note"       ? Notes
                                : i->kind == "task"     ? Tasks
                                : i->kind == "mood"     ? Moodboard
                                : i->kind == "clip"     ? Clipboard
                                : i->kind == "shortcut" ? Shortcuts
                                : i->kind == "event"    ? Calendar
                                                        : Reading;
                        auto id = i->id;
                        a.showPanel(p);
                        a.selected = id;
                        a.buildPanel();
                    }
                }
                return 0;
            }
            if (n->code == LVN_BEGINDRAG && (a.page == Notes || a.page == Tasks)) {
                a.itemDragging = true;
                a.draggedItem = a.selected;
                SetCapture(w);
                return 0;
            }
            break;
        }
        case WM_LBUTTONUP:
            if (a.itemDragging) {
                a.itemDragging = false;
                ReleaseCapture();
                POINT p{GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
                ClientToScreen(w, &p);
                ScreenToClient(a.bar, &p);
                if (auto i = a.store.get(a.draggedItem))
                    for (auto &b : a.buttons)
                        if (PtInRect(&b.rect, p)) {
                            if (b.action == Focus) {
                                a.focusTask = wide(i->title);
                                a.showPanel(Focus);
                            } else if (b.action == Calendar) {
                                Item t;
                                t.kind = "task";
                                t.title = i->title;
                                t.body = i->body;
                                t.due = now() + 3600;
                                a.store.save(t);
                                a.notice(L"Recordatorio creado para dentro de una hora");
                            }
                            break;
                        }
                return 0;
            }
            break;
        case WM_DROPFILES: {
            HDROP drop = (HDROP)wp;
            UINT count = DragQueryFileW(drop, 0xffffffff, nullptr, 0);
            for (UINT i = 0; i < std::min(count, 24u); i++) {
                wchar_t path[32768];
                DragQueryFileW(drop, i, path, 32768);
                if (a.page == Moodboard)
                    a.importImage(path);
                else if (a.page == ImageTools)
                    a.toolImage = path;
            }
            DragFinish(drop);
            a.buildPanel();
            return 0;
        }
        case WM_ACTIVATE:
            if (LOWORD(wp) == WA_INACTIVE && !a.itemDragging) {
                HWND next = (HWND)lp;
                DWORD pid = 0;
                GetWindowThreadProcessId(next, &pid);
                if (pid != GetCurrentProcessId())
                    PostMessageW(w, WM_CLOSE, 0, 0);
            }
            break;
        case WM_VSCROLL:
        case WM_MOUSEWHEEL: {
            if ((a.page == Settings || a.page == Inbox || a.page == Tools) && a.contentHeight > 0) {
                RECT cr{};
                GetClientRect(w, &cr);
                int maxScroll = std::max(0, a.contentHeight - int(cr.bottom));
                int nextY = a.scrollY;
                if (msg == WM_MOUSEWHEEL) {
                    int delta = GET_WHEEL_DELTA_WPARAM(wp);
                    nextY -= (delta / WHEEL_DELTA) * a.px(36);
                } else {
                    SCROLLINFO si{sizeof(si), SIF_ALL};
                    GetScrollInfo(w, SB_VERT, &si);
                    switch (LOWORD(wp)) {
                    case SB_LINEUP: nextY -= a.px(24); break;
                    case SB_LINEDOWN: nextY += a.px(24); break;
                    case SB_PAGEUP: nextY -= int(cr.bottom); break;
                    case SB_PAGEDOWN: nextY += int(cr.bottom); break;
                    case SB_THUMBTRACK: nextY = si.nTrackPos; break;
                    }
                }
                nextY = std::clamp(nextY, 0, maxScroll);
                if (nextY != a.scrollY) {
                    int diff = a.scrollY - nextY;
                    a.scrollY = nextY;
                    ScrollWindowEx(w, 0, diff, nullptr, nullptr, nullptr, nullptr, SW_SCROLLCHILDREN | SW_INVALIDATE | SW_ERASE);
                    SetScrollPos(w, SB_VERT, a.scrollY, TRUE);
                    RedrawWindow(w, nullptr, nullptr, RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW);
                }
                return 0;
            }
            break;
        }
        case WM_CLOSE:
            a.closePanel();
            return 0;
        }
    } catch (const std::exception &e) {
        a.notice(wide(e.what()));
    } catch (...) {
        a.notice(L"No se pudo completar esa acción.");
    }
    return DefWindowProcW(w, msg, wp, lp);
}
} // namespace hub
