#include "hub.hpp"
#include "bar-icons.hpp"
#include <uxtheme.h>

namespace hub {
namespace {
D2D1_COLOR_F ink(COLORREF c, float a = 1) {
    return D2D1::ColorF(GetRValue(c) / 255.f, GetGValue(c) / 255.f, GetBValue(c) / 255.f, a);
}
// One DC target is shared by the popover and all its native semantic controls.
// The top-down DIB preserves alpha for DWM; no texture is retained per control.
struct Canvas {
    App &a;
    HWND window;
    PAINTSTRUCT ps{};
    HDC destination = nullptr, dc = nullptr;
    HPAINTBUFFER buffer = nullptr;
    RECT bounds{};
    ID2D1DCRenderTarget *rt = nullptr;
    ComPtr<ID2D1SolidColorBrush> b;
    bool painting = false;
    float w = 0, h = 0;
    Canvas(App &state, HWND hwnd, HDC supplied = nullptr) : a(state), window(hwnd) {
        GetClientRect(hwnd, &bounds);
        destination = supplied ? supplied : BeginPaint(hwnd, &ps);
        painting = !supplied;
        if (!a.factory || !a.write || !destination) return;
        if (!a.controlTarget) {
            auto props = D2D1::RenderTargetProperties(D2D1_RENDER_TARGET_TYPE_SOFTWARE,
                D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED),
                float(a.dpi), float(a.dpi));
            a.factory->CreateDCRenderTarget(&props, &a.controlTarget);
        }
        if (!a.controlTarget) return;
        if (a.visualFonts.empty()) {
            // Body, metadata, title, section, icon, large figure.
            const float sizes[] = {13, 12, 20, 13, 18, 30};
            for (int i = 0; i < 6; ++i) {
                ComPtr<IDWriteTextFormat> f;
                a.write->CreateTextFormat(i == 4 ? L"Segoe Fluent Icons" : i == 2 ? L"Bahnschrift" : L"Segoe UI", nullptr,
                    i == 2 || i == 3 ? DWRITE_FONT_WEIGHT_SEMI_BOLD : DWRITE_FONT_WEIGHT_NORMAL,
                    DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, sizes[i], L"es-MX", &f);
                f->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
                f->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
                a.visualFonts.push_back(f);
            }
        }
        BP_PAINTPARAMS params{sizeof(params)};
        params.dwFlags = BPPF_ERASE;
        buffer = BeginBufferedPaint(destination, &bounds, BPBF_TOPDOWNDIB, &params, &dc);
        if (!buffer) dc = destination;
        rt = a.controlTarget.Get();
        rt->BindDC(dc, &bounds);
        rt->SetDpi(float(a.dpi), float(a.dpi));
        rt->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
        rt->CreateSolidColorBrush(ink(a.theme.text), &b);
        rt->BeginDraw();
        w = a.dp(bounds.right); h = a.dp(bounds.bottom);
    }
    ~Canvas() {
        if (rt) {
            if (rt->EndDraw() == D2DERR_RECREATE_TARGET) a.controlTarget.Reset();
        }
        if (buffer) EndBufferedPaint(buffer, TRUE);
        if (painting) EndPaint(window, &ps);
    }
    void fill(D2D1_RECT_F r, COLORREF c, float alpha = 1, float radius = 0) {
        b->SetColor(ink(c, alpha));
        if (radius) rt->FillRoundedRectangle(D2D1::RoundedRect(r, radius, radius), b.Get());
        else rt->FillRectangle(r, b.Get());
    }
    void edge(D2D1_RECT_F r, COLORREF c, float alpha, float radius, float thickness = 1) {
        b->SetColor(ink(c, alpha));
        rt->DrawRoundedRectangle(D2D1::RoundedRect(r, radius, radius), b.Get(), thickness);
    }
    void line(float x, float y, float x2, float y2, COLORREF c, float alpha = 1) {
        b->SetColor(ink(c, alpha)); rt->DrawLine({x,y},{x2,y2},b.Get());
    }
    void text(const std::wstring &s, D2D1_RECT_F r, int size = 0, bool centered = false,
              bool muted = false, COLORREF custom = CLR_INVALID) {
        auto f = a.visualFonts[size].Get();
        f->SetWordWrapping(a.page == Inbox && (r.bottom - r.top) >= 40 ? DWRITE_WORD_WRAPPING_WRAP : DWRITE_WORD_WRAPPING_NO_WRAP);
        f->SetTextAlignment(centered ? DWRITE_TEXT_ALIGNMENT_CENTER : DWRITE_TEXT_ALIGNMENT_LEADING);
        b->SetColor(ink(custom != CLR_INVALID ? custom : muted ? a.theme.muted : a.theme.text));
        rt->DrawTextW(s.c_str(), (UINT32)s.size(), f, r, b.Get(), D2D1_DRAW_TEXT_OPTIONS_CLIP);
    }
    void base(float yOffset = 0) {
        bool glass = a.panelGlass && !a.theme.highContrast;
        if (a.page == Inbox) {
            rt->Clear(ink(a.theme.bg));
            return;
        }
        rt->Clear(ink(a.theme.bg, glass ? a.glassTint : 1));
        // Quiet reflected light, fixed in the panel's coordinates (also on labels).
        const float extent = 180;
        for (int y = 0; y < int(h); ++y) {
            float t = std::max(0.f, 1 - (y + yOffset) / extent);
            if (t > 0) fill(D2D1::RectF(0,float(y),w,float(y + 1)), RGB(255,253,248),
                            (a.theme.light ? .07f : .065f) * t * t);
        }
    }
};

LRESULT CALLBACK visualProc(HWND w, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR, DWORD_PTR data) {
    auto &a = *reinterpret_cast<App *>(data);
    auto found = a.visuals.find(w);
    if (found == a.visuals.end()) return DefSubclassProc(w,msg,wp,lp);
    switch (msg) {
    case WM_ERASEBKGND: return 1;
    case WM_PAINT: a.paintControl(w); return 0;
    case WM_PRINTCLIENT: a.paintControl(w, (HDC)wp); return 0;
    case WM_MOUSEMOVE:
        if (!found->second.hover) {
            found->second.hover = true;
            TRACKMOUSEEVENT t{sizeof(t),TME_LEAVE,w,0}; TrackMouseEvent(&t);
            InvalidateRect(w,nullptr,FALSE);
        }
        break;
    case WM_MOUSELEAVE:
        found->second.hover = false; InvalidateRect(w,nullptr,FALSE); break;
    case WM_SETFOCUS:
        if (a.panel && !a.building && a.page==Inbox && a.contentHeight>0) {
            RECT client{},child{};
            GetClientRect(a.panel,&client);
            GetWindowRect(w,&child);
            MapWindowPoints(nullptr,a.panel,reinterpret_cast<POINT*>(&child),2);
            int delta = child.bottom>client.bottom ? child.bottom-client.bottom :
                        child.top<0 ? child.top : 0;
            if (delta) {
                const int next=std::clamp(a.scrollY+delta,0,std::max(0,a.contentHeight-int(client.bottom)));
                ScrollWindowEx(a.panel,0,a.scrollY-next,nullptr,nullptr,nullptr,nullptr,
                               SW_SCROLLCHILDREN|SW_INVALIDATE|SW_ERASE);
                a.scrollY=next;
                SetScrollPos(a.panel,SB_VERT,next,TRUE);
            }
        }
        [[fallthrough]];
    case WM_KILLFOCUS: case BM_SETSTATE: case WM_ENABLE:
        InvalidateRect(w,nullptr,FALSE); break;
    case WM_SETTEXT: {
        auto result = DefSubclassProc(w,msg,wp,lp); InvalidateRect(w,nullptr,FALSE); return result;
    }
    case CB_SETCURSEL: case CB_SHOWDROPDOWN: {
        auto result = DefSubclassProc(w,msg,wp,lp);
        InvalidateRect(w,nullptr,FALSE);
        // UI Automation selects through CB_SETCURSEL, which does not send
        // CBN_SELCHANGE. Persist these preferences for both input routes.
        if (msg == CB_SETCURSEL && result != CB_ERR && !a.building && a.page == Settings && (a.offset == 6 || a.offset == 1)) {
            auto callback = a.callbacks.find(GetDlgCtrlID(w));
            if (callback != a.callbacks.end()) { auto f = callback->second; f(); }
        }
        return result;
    }
    case HKM_SETHOTKEY: case WM_KEYDOWN: case WM_KEYUP: case WM_SYSKEYDOWN: case WM_SYSKEYUP: {
        auto result = DefSubclassProc(w,msg,wp,lp); InvalidateRect(w,nullptr,FALSE); return result;
    }
    case WM_NCDESTROY:
        a.visuals.erase(w); RemoveWindowSubclass(w,visualProc,1); break;
    }
    return DefSubclassProc(w,msg,wp,lp);
}
struct FieldData { bool multi; std::wstring cue; };
LRESULT CALLBACK fieldProc(HWND w, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR, DWORD_PTR data) {
    auto &f = *reinterpret_cast<FieldData*>(data);
    if (!app) return DefSubclassProc(w,msg,wp,lp);
    if (msg == EM_SETCUEBANNER) {
        f.cue = lp ? (const wchar_t*)lp : L"";
        InvalidateRect(w,nullptr,FALSE);
        if (f.multi) return TRUE;
    }
    if (msg == WM_PAINT || msg == WM_PRINTCLIENT) {
        PAINTSTRUCT ps{};
        HDC out = msg == WM_PAINT ? BeginPaint(w,&ps) : (HDC)wp;
        RECT r; GetClientRect(w,&r);
        HDC dc = nullptr;
        HPAINTBUFFER buffer = BeginBufferedPaint(out,&r,BPBF_TOPDOWNDIB,nullptr,&dc);
        if (!buffer) dc = out;
        DefSubclassProc(w,WM_PRINTCLIENT,(WPARAM)dc,PRF_CLIENT);
        if (!GetWindowTextLengthW(w) && !f.cue.empty()) {
            FillRect(dc,&r,app->surfaceBrush);
            auto font = SelectObject(dc,app->fonts[0]);
            SetBkMode(dc,TRANSPARENT); SetTextColor(dc,app->theme.muted);
            DrawTextW(dc,f.cue.c_str(),-1,&r,DT_LEFT|(f.multi?DT_WORDBREAK:DT_SINGLELINE|DT_VCENTER)|DT_END_ELLIPSIS);
            SelectObject(dc,font);
        }
        if (buffer) { BufferedPaintSetAlpha(buffer,nullptr,255); EndBufferedPaint(buffer,TRUE); }
        if (msg == WM_PAINT) EndPaint(w,&ps);
        return 0;
    }
    if (msg == WM_NCDESTROY) { delete &f; RemoveWindowSubclass(w,fieldProc,2); }
    return DefSubclassProc(w,msg,wp,lp);
}
} // namespace

void skinInput(HWND w, bool multi) { SetWindowSubclass(w,fieldProc,2,(DWORD_PTR)new FieldData{multi,{}}); }

void App::material(HWND w, bool isPanel) {
    BOOL composition = FALSE;
    HIGHCONTRASTW hc{sizeof(hc)};
    DwmIsCompositionEnabled(&composition);
    SystemParametersInfoW(SPI_GETHIGHCONTRAST,sizeof(hc),&hc,0);
    BOOL dark = !theme.light;
    DwmSetWindowAttribute(w,DWMWA_USE_IMMERSIVE_DARK_MODE,&dark,sizeof(dark));
    const auto corner = isPanel ? DWMWCP_ROUND : DWMWCP_DONOTROUND;
    DwmSetWindowAttribute(w,DWMWA_WINDOW_CORNER_PREFERENCE,&corner,sizeof(corner));
    COLORREF border = DWMWA_COLOR_NONE;
    DwmSetWindowAttribute(w,DWMWA_BORDER_COLOR,&border,sizeof(border));
    DWORD transparency = 1, bytes = sizeof(transparency);
    RegGetValueW(HKEY_CURRENT_USER,L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                 L"EnableTransparency",RRF_RT_REG_DWORD,nullptr,&transparency,&bytes);
    SYSTEM_POWER_STATUS power{}; GetSystemPowerStatus(&power);
    bool enabled = composition && transparency && !(hc.dwFlags & HCF_HIGHCONTRASTON) && !power.SystemStatusFlag;
    DWM_SYSTEMBACKDROP_TYPE backdrop = enabled ? DWMSBT_TRANSIENTWINDOW : DWMSBT_NONE;
    HRESULT hr = DwmSetWindowAttribute(w,DWMWA_SYSTEMBACKDROP_TYPE,&backdrop,sizeof(backdrop));
    enabled = enabled && SUCCEEDED(hr);
    // DWM's standard Acrylic becomes solid for inactive windows, whereas a
    // desktop bar must stay usable without taking focus. Use the compositor's
    // accent policy on our own HWND only; keep the documented backdrop as the
    // compatibility fallback. Resolve dynamically, never hook Explorer.
    struct Accent { int state; UINT flags; DWORD tint; LONG animation; };
    struct CompositionData { int attribute; void *data; SIZE_T bytes; };
    using SetComposition = BOOL (WINAPI *)(HWND,const CompositionData*);
    static auto setComposition = reinterpret_cast<SetComposition>(
        GetProcAddress(GetModuleHandleW(L"user32.dll"),"SetWindowCompositionAttribute"));
    if (setComposition) {
        Accent accent{enabled ? 4 : 0,2,DWORD(theme.bg) | 0x50000000,0};
        CompositionData data{19,&accent,sizeof(accent)};
        if (setComposition(w,&data) && enabled) {
            backdrop = DWMSBT_NONE;
            DwmSetWindowAttribute(w,DWMWA_SYSTEMBACKDROP_TYPE,&backdrop,sizeof(backdrop));
        }
    }
    MARGINS margins = enabled ? MARGINS{-1,-1,-1,-1} : MARGINS{0,0,0,0};
    DwmExtendFrameIntoClientArea(w,&margins);
    if (isPanel) panelGlass = enabled; else barGlass = enabled;
    glassTint = .12f + (parseIntSetting(store.setting("opacity","230"),230,180,255)-180) / 75.f * .30f;
}

void App::style(HWND w, VisualKind kind, int icon, const std::wstring &detail) {
    visuals[w] = {kind,icon,detail,false};
    SetWindowSubclass(w,visualProc,1,(DWORD_PTR)this);
}
void App::releasePanelRender() {
    controlTarget.Reset();
    // Formats are shared for the process lifetime, only six small immutable objects.
}
void App::paintSurface(HWND w, HDC supplied) {
    Canvas c(*this,w,supplied);
    if (!c.rt) return;
    c.base();
    c.edge(D2D1::RectF(.6f,.6f,c.w-.6f,c.h-.6f),theme.line,theme.light ? .75f : .65f,6);
    c.line(12,1.2f,c.w-12,1.2f,theme.light ? RGB(255,253,247) : theme.line,.35f);
}
void App::paintControl(HWND w, HDC supplied, UINT state) {
    auto it = visuals.find(w);
    if (it == visuals.end()) return;
    auto v = it->second;
    Canvas c(*this,w,supplied);
    if (!c.rt) return;
    POINT origin{0,0}; MapWindowPoints(w,panel,&origin,1);
    c.base(dp(origin.y));
    auto text = windowText(w);
    const auto rect = D2D1::RectF(0,0,c.w,c.h);
    if (v.kind == Field || v.kind == Select || v.kind == Hotkey) {
        c.fill(D2D1::RectF(.5f,.5f,c.w-.5f,c.h-.5f),theme.surface,1,4);
        c.edge(D2D1::RectF(.5f,.5f,c.w-.5f,c.h-.5f),theme.line,.85f,4);
        if (v.kind == Select) {
            int index = int(SendMessageW(w,CB_GETCURSEL,0,0));
            int length = int(SendMessageW(w,CB_GETLBTEXTLEN,index,0));
            if (index >= 0 && length >= 0 && length < 4096) {
                std::wstring selected(length+1,L'\0');
                SendMessageW(w,CB_GETLBTEXT,index,(LPARAM)selected.data()); selected.resize(length);
                c.text(selected,D2D1::RectF(10,0,c.w-34,c.h));
            }
            c.text(L"\uE70D",D2D1::RectF(c.w-28,0,c.w-8,c.h),4,true,true);
            if (GetFocus()==w) c.edge(D2D1::RectF(1.5f,1.5f,c.w-1.5f,c.h-1.5f),theme.accent,1.f,4,1.8f);
        }
        if (v.kind == Hotkey) {
            WORD key = WORD(SendMessageW(w,HKM_GETHOTKEY,0,0));
            std::wstring name;
            if (HIBYTE(key)&HOTKEYF_CONTROL) name += L"Ctrl + ";
            if (HIBYTE(key)&HOTKEYF_ALT) name += L"Alt + ";
            if (HIBYTE(key)&HOTKEYF_SHIFT) name += L"Mayús + ";
            wchar_t keyName[96]{};
            LONG scan = MapVirtualKeyW(LOBYTE(key),MAPVK_VK_TO_VSC)<<16;
            if (HIBYTE(key)&HOTKEYF_EXT) scan |= 1<<24;
            GetKeyNameTextW(scan,keyName,96);
            name += LOBYTE(key) == VK_SPACE ? L"Espacio" : keyName;
            if (!LOBYTE(key)) name = L"Pulsa una combinación…";
            c.text(name,D2D1::RectF(10,0,c.w-10,c.h));
            if (GetFocus()==w) c.edge(D2D1::RectF(1.5f,1.5f,c.w-1.5f,c.h-1.5f),theme.accent,1.f,4,1.8f);
        }
        return;
    }
    if (v.kind == Text || v.kind == Heading || v.kind == Muted || v.kind == Section) {
        c.text(text,rect,v.kind == Heading ? 2 : v.kind == Section ? 3 : v.kind == Muted ? 1 : 0,
               false,v.kind == Muted);
        return;
    }
    if (v.kind == Empty) {
        c.fill(D2D1::RectF(.5f,.5f,c.w-.5f,c.h-.5f),theme.surface,.6f,4);
        c.edge(D2D1::RectF(.5f,.5f,c.w-.5f,c.h-.5f),theme.line,.65f,4);
        float middle = c.h/2;
        c.b->SetColor(ink(theme.muted));
        if (!drawIcon(c.rt,c.b.Get(),v.icon,c.w/2-12,middle-46,24))
            c.text(glyph(v.icon),D2D1::RectF(0,middle-48,c.w,middle-20),4,true,true);
        c.text(text,D2D1::RectF(12,middle-12,c.w-12,middle+12),3,true);
        c.text(v.detail,D2D1::RectF(12,middle+16,c.w-12,middle+40),1,true,true);
        return;
    }
    bool down = (SendMessageW(w,BM_GETSTATE,0,0)&BST_PUSHED) || (state&ODS_SELECTED);
    bool focus = GetFocus() == w || (state&ODS_FOCUS);
    bool enabled = IsWindowEnabled(w) != FALSE;
    const auto box = D2D1::RectF(.5f,.5f,c.w-.5f,c.h-.5f);
    bool primary = v.kind == Primary;
    COLORREF foreground = !enabled ? theme.muted : primary ? theme.onAccent : theme.text;
    if (primary) {
        if (enabled) c.fill(box,theme.accent,down ? .82f : v.hover ? 1.f : .94f,4.f);
        else { c.fill(box,theme.surface,.85f,4.f); c.edge(box,theme.line,.7f,4.f); }
    } else if (v.kind != Ghost || v.hover || down) {
        c.fill(box,v.hover || down ? theme.hover : theme.surface,down ? .95f : v.hover ? .88f : .72f,4.f);
        if (v.kind != Ghost) c.edge(box,theme.line,v.hover ? 1.f : .75f,4.f);
    }
    if (v.kind == NoticeRow) {
        auto tint = v.icon == SuccessIcon ? theme.success : v.icon == ErrorIcon ? theme.danger :
            v.icon == ApproveIcon || v.icon == PromptIcon ? (theme.highContrast ? theme.text : theme.accent) : theme.info;
        c.b->SetColor(ink(tint));
        drawIcon(c.rt,c.b.Get(),v.icon,12,c.h/2-10);
        auto split=text.find(L'\n');
        c.text(text.substr(0,split),D2D1::RectF(42,4,c.w-30,25),3,false,false,tint);
        if (split!=std::wstring::npos) c.text(text.substr(split+1),D2D1::RectF(42,25,c.w-30,c.h-4),1,false,true);
        drawIcon(c.rt,c.b.Get(),ChevronIcon,c.w-27,c.h/2-8,16);
    } else if (v.kind == Destructive) {
        c.edge(box,theme.danger,.84f,4);
        c.text(text,D2D1::RectF(6,0,c.w-6,c.h),3,true,false,theme.danger);
    } else if (v.kind == EventRow) {
        auto split=text.find(L'\n');
        c.text(text.substr(0,split),D2D1::RectF(14,8,c.w-30,34),3);
        c.text(split==std::wstring::npos ? L"" : text.substr(split+1),D2D1::RectF(14,35,c.w-16,c.h-7),1,false,true);
        c.text(L"\uE76C",D2D1::RectF(c.w-26,10,c.w-10,32),4,false,true);
    } else if (v.kind == WindowLayout) {
        const float left = (c.w-54)/2, top = 13;
        c.edge(D2D1::RectF(left,top,left+54,top+29),theme.text,.65f,3);
        if (v.icon == 2) {
            c.line(left+18,top+1,left+18,top+28,theme.text,.65f);
            c.line(left+36,top+1,left+36,top+28,theme.text,.65f);
        } else c.line(left+(v.icon==1 ? 36 : 27),top+1,left+(v.icon==1 ? 36 : 27),top+28,theme.text,.65f);
        c.text(text,D2D1::RectF(3,47,c.w-3,c.h-6),1,true);
    } else if (v.kind == ToolTile) {
        c.b->SetColor(ink(theme.highContrast ? theme.text : theme.accent));
        if (!drawIcon(c.rt,c.b.Get(),v.icon,14,c.h/2-10))
            c.text(glyph(v.icon),D2D1::RectF(14,0,36,c.h),4,false,false,foreground);
        c.text(text,D2D1::RectF(46,0,c.w-8,c.h),0,false,false,foreground);
    } else {
        if (v.icon) {
            c.b->SetColor(ink(foreground));
            if (!drawIcon(c.rt,c.b.Get(),v.icon,14,c.h/2-10))
                c.text(glyph(v.icon),D2D1::RectF(14,0,34,c.h),4,false,false,foreground);
            c.text(text,D2D1::RectF(42,0,c.w-12,c.h),0,false,false,foreground);
        } else if (text == L"×") {
            c.line(c.w/2-5,c.h/2-5,c.w/2+5,c.h/2+5,foreground,.9f);
            c.line(c.w/2+5,c.h/2-5,c.w/2-5,c.h/2+5,foreground,.9f);
        } else c.text(text,D2D1::RectF(5,0,c.w-5,c.h),0,true,false,foreground);
    }
    if (focus) c.edge(D2D1::RectF(2,2,c.w-2,c.h-2),primary ? theme.onAccent : theme.accent,1.f,4.f,2);
}

void App::emptyState(const std::wstring &text, const std::wstring &hint, int icon,
                     int x,int y,int w,int h) {
    auto c = label(text,x,y,w,h);
    style(c,Empty,icon,hint);
    emptyView = c;
}

void App::compactPanel() {
    // Legacy forms retain their layout and semantics; scale their grid (not the
    // body type) once after building. Main panels use purpose-designed geometry.
    bool bespoke = page == Tools || page == Moodboard || page == Notes || page == Performance || page == Codex || page == Claude || page == Calendar;
    if (bespoke || page == Inbox || page == Settings) return;
    RECT r; GetClientRect(panel,&r);
    float ratio = (dp(r.right)-44)/(560.f-44);
    if (ratio >= .99f) return;
    for (HWND child = GetWindow(panel,GW_CHILD); child; child = GetWindow(child,GW_HWNDNEXT)) {
        RECT q; GetWindowRect(child,&q); MapWindowPoints(nullptr,panel,(POINT*)&q,2);
        auto v = visuals.find(child);
        const bool title = v != visuals.end() && v->second.kind == Heading && q.top < px(40);
        // Title/close/status are already positioned in the actual panel width.
        if (title || q.top < px(76) || child==status) continue;
        MoveWindow(child,px(22)+int((q.left-px(22))*ratio),q.top,int((q.right-q.left)*ratio),q.bottom-q.top,FALSE);
    }
}
} // namespace hub
