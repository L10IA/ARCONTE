#include "hub.hpp"
#include <MultiFormatWriter.h>
#include <ReadBarcode.h>
#include <BarcodeFormat.h>
#include <BitMatrix.h>
#include <ImageView.h>
#include <winrt/base.h>
#include <wincrypt.h>
#include <shlwapi.h>
#include <psapi.h>
namespace hub {
static ComPtr<IWICImagingFactory> wic() {
    ComPtr<IWICImagingFactory> f;
    HRESULT h = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f));
    if (FAILED(h))
        throw std::runtime_error("No se pudo abrir el procesador de imágenes.");
    return f;
}
static void check(HRESULT h) {
    if (FAILED(h))
        throw std::runtime_error("No se pudo procesar esta imagen.");
}
static void encode(IWICBitmapSource *source, const fs::path &p, int quality = 88) {
    auto f = wic();
    ComPtr<IWICStream> s;
    check(f->CreateStream(&s));
    check(s->InitializeFromFilename(p.c_str(), GENERIC_WRITE));
    auto ext = lower(p.extension().wstring());
    GUID container = ext == L".jpg" || ext == L".jpeg" ? GUID_ContainerFormatJpeg
                     : ext == L".bmp"                  ? GUID_ContainerFormatBmp
                                                       : GUID_ContainerFormatPng;
    ComPtr<IWICBitmapEncoder> encoder;
    check(f->CreateEncoder(container, nullptr, &encoder));
    check(encoder->Initialize(s.Get(), WICBitmapEncoderNoCache));
    ComPtr<IWICBitmapFrameEncode> frame;
    ComPtr<IPropertyBag2> props;
    check(encoder->CreateNewFrame(&frame, &props));
    if (container == GUID_ContainerFormatJpeg) {
        PROPBAG2 option{};
        option.pstrName = const_cast<wchar_t *>(L"ImageQuality");
        VARIANT v{};
        v.vt = VT_R4;
        v.fltVal = std::clamp(quality / 100.f, .1f, 1.f);
        props->Write(1, &option, &v);
    }
    check(frame->Initialize(props.Get()));
    UINT w, h;
    source->GetSize(&w, &h);
    check(frame->SetSize(w, h));
    GUID format =
        container == GUID_ContainerFormatPng ? GUID_WICPixelFormat32bppBGRA : GUID_WICPixelFormat24bppBGR;
    check(frame->SetPixelFormat(&format));
    check(frame->WriteSource(source, nullptr));
    check(frame->Commit());
    check(encoder->Commit());
}
void saveBitmap(HBITMAP bitmap, const fs::path &p) {
    auto f = wic();
    ComPtr<IWICBitmap> b;
    check(f->CreateBitmapFromHBITMAP(bitmap, nullptr, WICBitmapIgnoreAlpha, &b));
    encode(b.Get(), p);
}
static ComPtr<IWICBitmapSource> decoded(const fs::path &p, int maxWidth = 0, int maxHeight = 0) {
    auto f = wic();
    ComPtr<IWICBitmapDecoder> d;
    check(f->CreateDecoderFromFilename(p.c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &d));
    ComPtr<IWICBitmapFrameDecode> frame;
    check(d->GetFrame(0, &frame));
    UINT w, h;
    frame->GetSize(&w, &h);
    if (!w || !h || uint64_t(w) * h > 40000000)
        throw std::runtime_error("La imagen es demasiado grande.");
    ComPtr<IWICBitmapSource> source;
    frame.As(&source);
    if (maxWidth > 0 && maxHeight > 0) {
        double scale = std::min({1., double(maxWidth) / w, double(maxHeight) / h});
        ComPtr<IWICBitmapScaler> s;
        check(f->CreateBitmapScaler(&s));
        check(s->Initialize(source.Get(), std::max(1u, UINT(w * scale)), std::max(1u, UINT(h * scale)),
                            WICBitmapInterpolationModeFant));
        s.As(&source);
    }
    ComPtr<IWICFormatConverter> conv;
    check(f->CreateFormatConverter(&conv));
    check(conv->Initialize(source.Get(), GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, nullptr, 0,
                           WICBitmapPaletteTypeCustom));
    conv.As(&source);
    return source;
}
HBITMAP loadBitmap(const fs::path &p, int mw, int mh) {
    auto source = decoded(p, mw, mh);
    UINT w, h;
    source->GetSize(&w, &h);
    if (uint64_t(w) * h > 16000000)
        throw std::runtime_error("Usa una imagen más pequeña.");
    BITMAPINFO b{};
    b.bmiHeader = {sizeof(BITMAPINFOHEADER), (LONG)w, -(LONG)h, 1, 32, BI_RGB};
    void *bits{};
    HBITMAP bitmap = CreateDIBSection(nullptr, &b, DIB_RGB_COLORS, &bits, nullptr, 0);
    if (!bitmap)
        throw std::bad_alloc();
    HRESULT hr = source->CopyPixels(nullptr, w * 4, w * h * 4, (BYTE *)bits);
    if (FAILED(hr)) {
        DeleteObject(bitmap);
        check(hr);
    }
    return bitmap;
}
std::vector<unsigned char> imagePixels(const fs::path &p, int &w, int &h) {
    auto s = decoded(p, 1600, 1600);
    UINT x, y;
    s->GetSize(&x, &y);
    w = x;
    h = y;
    std::vector<unsigned char> b(size_t(w) * h * 4);
    check(s->CopyPixels(nullptr, w * 4, (UINT)b.size(), b.data()));
    return b;
}
ImageInfo inspectImage(const fs::path &p) {
    std::error_code ec;
    if (p.empty() || !fs::exists(p, ec) || fs::is_symlink(p, ec) || !fs::is_regular_file(p, ec))
        throw std::runtime_error("No se encontró el archivo de imagen.");
    ImageInfo info;
    info.bytes = fs::file_size(p, ec);
    auto f = wic();
    ComPtr<IWICBitmapDecoder> d;
    check(f->CreateDecoderFromFilename(p.c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &d));
    GUID container{};
    if (SUCCEEDED(d->GetContainerFormat(&container))) {
        info.format = container == GUID_ContainerFormatPng    ? L"PNG"
                      : container == GUID_ContainerFormatJpeg ? L"JPEG"
                      : container == GUID_ContainerFormatGif  ? L"GIF"
                      : container == GUID_ContainerFormatBmp  ? L"BMP"
                      : container == GUID_ContainerFormatTiff ? L"TIFF"
                      : container == GUID_ContainerFormatWebp ? L"WebP"
                                                              : L"WIC";
    }
    ComPtr<IWICBitmapFrameDecode> frame;
    check(d->GetFrame(0, &frame));
    check(frame->GetSize(&info.width, &info.height));
    return info;
}
void resizeImage(const fs::path &from, const fs::path &to, int width, int height, int quality) {
    std::error_code pathError;
    if (fs::equivalent(from, to, pathError))
        throw std::runtime_error("Elige un archivo de salida diferente.");
    auto s = decoded(from, std::clamp(width, 1, 8192), std::clamp(height, 1, 8192));
    encode(s.Get(), to, quality);
}
void createQR(const std::wstring &text, const fs::path &p) {
    if (text.empty() || utf8(text).size() > 2500)
        throw std::runtime_error("Escribe hasta 2500 bytes de contenido para el QR.");
    auto matrix =
        ZXing::MultiFormatWriter(ZXing::BarcodeFormat::QRCode).setMargin(4).encode(utf8(text), 512, 512);
    UINT w = matrix.width(), h = matrix.height();
    std::vector<BYTE> bits(w * h * 4, 255);
    for (UINT y = 0; y < h; y++)
        for (UINT x = 0; x < w; x++) {
            BYTE c = matrix.get(x, y) ? 0 : 255;
            auto idx = (y * w + x) * 4;
            bits[idx] = bits[idx + 1] = bits[idx + 2] = c;
        }
    auto f = wic();
    ComPtr<IWICBitmap> b;
    check(f->CreateBitmapFromMemory(w, h, GUID_WICPixelFormat32bppBGRA, w * 4, (UINT)bits.size(), bits.data(),
                                    &b));
    encode(b.Get(), p);
}
std::wstring readQR(const fs::path &p) {
    int w, h;
    auto bits = imagePixels(p, w, h);
    ZXing::ReaderOptions options;
    options.setFormats(ZXing::BarcodeFormat::QRCode).setTryHarder(true);
    auto result = ZXing::ReadBarcode({bits.data(), w, h, ZXing::ImageFormat::BGRA}, options);
    if (!result.isValid())
        throw std::runtime_error("No se encontró un QR legible en esa imagen.");
    return wide(result.text());
}
void App::launchJob(std::function<void()> work, std::function<void()> done) {
    if (busy.exchange(true)) {
        notice(L"Hay una operación en curso.");
        return;
    }
    notice(L"Procesando…");
    jobs.emplace_back([this, work = std::move(work), done = std::move(done)] {
        try {
            winrt::init_apartment(winrt::apartment_type::multi_threaded);
            struct ApartmentCleanup {
                ~ApartmentCleanup() {
                    winrt::uninit_apartment();
                }
            } apartmentCleanup;
            work();
            {
                std::lock_guard lock(jobMutex);
                completions.push_back([this, done] {
                    busy = false;
                    if (done)
                        done();
                    notice(L"Listo");
                });
            }
        } catch (const winrt::hresult_error &e) {
            auto s = std::wstring(e.message());
            std::lock_guard lock(jobMutex);
            completions.push_back([this, s] {
                busy = false;
                notice(s);
            });
        } catch (const std::exception &e) {
            auto s = wide(e.what());
            std::lock_guard lock(jobMutex);
            completions.push_back([this, s] {
                busy = false;
                notice(s);
            });
        } catch (...) {
            std::lock_guard lock(jobMutex);
            completions.push_back([this] {
                busy = false;
                notice(L"No se pudo completar la operación.");
            });
        }
        PostMessageW(bar, WM_JOBDONE, 0, 0);
    });
}
void App::completeJobs() {
    std::vector<std::function<void()>> f;
    {
        std::lock_guard lock(jobMutex);
        f.swap(completions);
    }
    for (auto &cb : f)
        try {
            cb();
        } catch (const std::exception &e) {
            notice(wide(e.what()));
        }
    if (!busy) {
        jobs.clear();
        winrt::clear_factory_cache();
        CoFreeUnusedLibrariesEx(0, 0);
    }
}
void App::media(int x) {
    launchJob([x] { setMediaAction(x); });
}
void App::volume(int delta, bool mic) {
    try {
        changeVolume(delta, mic);
    } catch (const std::exception &e) {
        notice(wide(e.what()));
    }
}
void App::importImage(const fs::path &path, const std::string &source) {
    if (!fs::exists(path) || fs::file_size(path) > 32 * 1024 * 1024)
        throw std::runtime_error("La imagen debe pesar menos de 32 MB.");
    auto checkImage = decoded(path, 8, 8);
    auto target =
        dataRoot() / L"images" /
        (std::to_wstring(now()) + L"-" + std::to_wstring(GetTickCount64()) + path.extension().wstring());
    fs::copy_file(path, target, fs::copy_options::none);
    Item i;
    i.kind = "mood";
    i.title = utf8(path.stem().wstring());
    i.path = utf8(target.wstring());
    i.source = source;
    i.collection = utf8(activeCollection);
    store.save(i);
}
void App::pasteMoodboard() {
    auto text = clipboardText(panel);
    if (text.starts_with(L"https://")) {
        auto collection = activeCollection;
        launchJob(
            [this, text, collection] {
                auto bytes = http(text, "", L"", L"GET", 32 * 1024 * 1024);
                auto p =
                    dataRoot() / L"images" / (L"enlace-" + std::to_wstring(GetTickCount64()) + L".download");
                atomicWrite(p, bytes);
                try {
                    {
                        auto b = decoded(p, 8, 8);
                    }
                    auto factory = wic();
                    ComPtr<IWICBitmapDecoder> decoder;
                    check(factory->CreateDecoderFromFilename(p.c_str(), nullptr, GENERIC_READ,
                                                             WICDecodeMetadataCacheOnDemand, &decoder));
                    GUID container{};
                    check(decoder->GetContainerFormat(&container));
                    const wchar_t *extension = container == GUID_ContainerFormatPng    ? L".png"
                                               : container == GUID_ContainerFormatJpeg ? L".jpg"
                                               : container == GUID_ContainerFormatGif  ? L".gif"
                                               : container == GUID_ContainerFormatBmp  ? L".bmp"
                                               : container == GUID_ContainerFormatTiff ? L".tif"
                                               : container == GUID_ContainerFormatWebp ? L".webp"
                                                                                       : nullptr;
                    if (!extension)
                        throw std::runtime_error("Usa una imagen PNG, JPEG, GIF, BMP, TIFF o WebP.");
                    decoder.Reset();
                    auto target = p;
                    target.replace_extension(extension);
                    fs::rename(p, target);
                    p = target;
                    Item i;
                    i.kind = "mood";
                    i.title = "Referencia web";
                    i.path = utf8(p.wstring());
                    i.source = utf8(text);
                    i.collection = utf8(collection);
                    store.save(i);
                } catch (...) {
                    fs::remove(p);
                    throw;
                }
            },
            [this] { buildPanel(); });
        return;
    }
    if (OpenClipboard(panel)) {
        HBITMAP source = (HBITMAP)GetClipboardData(CF_BITMAP);
        BITMAP dimensions{};
        if (source && (!GetObjectW(source, sizeof(dimensions), &dimensions) ||
                       int64_t(dimensions.bmWidth) * dimensions.bmHeight > 16000000)) {
            CloseClipboard();
            throw std::runtime_error("Importa el archivo para guardar una imagen de más de 16 megapíxeles.");
        }
        HBITMAP copy = source ? (HBITMAP)CopyImage(source, IMAGE_BITMAP, 0, 0, LR_CREATEDIBSECTION) : nullptr;
        CloseClipboard();
        if (copy) {
            auto path = dataRoot() / L"images" / (L"pegada-" + std::to_wstring(GetTickCount64()) + L".png");
            saveBitmap(copy, path);
            DeleteObject(copy);
            Item i;
            i.kind = "mood";
            i.title = "Imagen pegada";
            i.path = utf8(path.wstring());
            i.collection = utf8(activeCollection);
            store.save(i);
            buildPanel();
            return;
        }
    }
    notice(L"Copia una imagen o un enlace HTTPS directo a una imagen.");
}
void App::captureClipboard() {
    if (!clipboardCapture.active() || store.setting("clipboard_enabled", "0") != "1" ||
        GetClipboardSequenceNumber() == ownClipSequence)
        return;
    UINT exclude = RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing"),
         allowed = RegisterClipboardFormatW(L"CanIncludeInClipboardHistory");
    if (!OpenClipboard(bar))
        return;
    if (IsClipboardFormatAvailable(exclude)) {
        CloseClipboard();
        return;
    }
    DWORD pid = 0;
    GetWindowThreadProcessId(GetClipboardOwner(), &pid);
    std::wstring source;
    HANDLE process = pid ? OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid) : nullptr;
    if (process) {
        wchar_t p[32768];
        DWORD n = 32768;
        if (QueryFullProcessImageNameW(process, 0, p, &n))
            source = fs::path(p).filename().wstring();
        CloseHandle(process);
    }
    auto excluded =
        wide(store.setting("clipboard_excluded", "bitwarden.exe;1password.exe;keepass.exe;keepassxc.exe"));
    if (!source.empty() && lower(excluded).find(lower(source)) != std::wstring::npos) {
        CloseClipboard();
        return;
    }
    Item i;
    i.kind = "clip";
    i.source = utf8(source);
    if (IsClipboardFormatAvailable(allowed)) {
        HANDLE h = GetClipboardData(allowed);
        bool skip = !h || GlobalSize(h) < sizeof(DWORD);
        if (!skip) {
            auto p = (const DWORD *)GlobalLock(h);
            skip = !p || !*p;
            if (p)
                GlobalUnlock(h);
        }
        if (skip) {
            CloseClipboard();
            return;
        }
    }
    auto text = GetClipboardData(CF_UNICODETEXT);
    if (text) {
        auto p = (const wchar_t *)GlobalLock(text);
        if (p) {
            size_t n = wcsnlen_s(p, std::min<size_t>(GlobalSize(text) / 2, 65536));
            i.body = utf8(std::wstring(p, n));
            i.title = utf8(std::wstring(p, std::min(n, size_t(90))));
            GlobalUnlock(text);
        }
    }
    HBITMAP bitmap = nullptr;
    if (i.body.empty() && IsClipboardFormatAvailable(CF_BITMAP)) {
        auto h = (HBITMAP)GetClipboardData(CF_BITMAP);
        BITMAP b{};
        if (h && GetObjectW(h, sizeof(b), &b) && int64_t(b.bmWidth) * b.bmHeight <= 8000000)
            bitmap = (HBITMAP)CopyImage(h, IMAGE_BITMAP, 0, 0, LR_CREATEDIBSECTION);
    }
    if (i.body.empty() && !bitmap && IsClipboardFormatAvailable(CF_HDROP)) {
        HDROP h = (HDROP)GetClipboardData(CF_HDROP);
        UINT count = DragQueryFileW(h, 0xffffffff, nullptr, 0);
        for (UINT n = 0; n < std::min(count, 20u); n++) {
            wchar_t p[32768];
            DragQueryFileW(h, n, p, 32768);
            i.body += utf8(p) + "\n";
        }
        i.title = "Archivos · " + std::to_string(count);
        i.collection = "files";
    }
    CloseClipboard();
    if (bitmap) {
        auto p = dataRoot() / L"clipboard-images" / (std::to_wstring(GetTickCount64()) + L".png");
        try {
            saveBitmap(bitmap, p);
            i.path = utf8(p.wstring());
            i.title = "Imagen copiada";
        } catch (...) {
            DeleteObject(bitmap);
            return;
        }
        DeleteObject(bitmap);
    }
    if (i.body.empty() && i.path.empty())
        return;
    uint64_t hash = std::hash<std::string>{}(i.body + i.path);
    if (hash == clipboardHash)
        return;
    clipboardHash = hash;
    auto recent = store.list("clip", "", 20);
    if (!i.body.empty())
        for (auto &r : recent)
            if (r.body == i.body && r.collection == i.collection) {
                i.id = r.id;
                i.pinned = r.pinned;
                break;
            }
    store.save(i);
    store.pruneClips(parseIntSetting(store.setting("clipboard_limit", "200"), 200, 10, 1000),
                     parseIntSetting(store.setting("clipboard_days", "30"), 30, 1, 365));
    pruneClipboardFiles();
    if (page == Clipboard && panel)
        buildPanel();
}
void App::pruneClipboardFiles() {
    std::set<fs::path> retained;
    for (int offset = 0;; offset += 500) {
        auto data = store.list("clip", "", 500, offset);
        for (auto &i : data)
            if (!i.path.empty())
                retained.insert(fs::path(wide(i.path)).lexically_normal());
        if (data.size() < 500)
            break;
    }
    std::error_code ec;
    const auto rawRoot = dataRoot();
    const auto rawFolder = rawRoot / L"clipboard-images";
    if (fs::is_symlink(rawRoot, ec) || fs::is_symlink(rawFolder, ec))
        return;
    const auto rootCanonical = fs::weakly_canonical(rawRoot, ec);
    const auto folder = fs::weakly_canonical(rawFolder, ec);
    if (ec || folder.parent_path() != rootCanonical)
        return;
    // Never follow a link or remove anything outside our own direct image directory.
    for (auto &e : fs::directory_iterator(folder, ec)) {
        if (e.is_symlink(ec) || !e.is_regular_file(ec))
            continue;
        auto p = fs::weakly_canonical(e.path(), ec);
        if (!ec && p.parent_path() == folder && !retained.count(p) && p.extension() == L".png")
            fs::remove(p, ec);
    }
}
void App::copyItem(const Item &i) {
    if (i.collection == "files") {
        std::wistringstream lines(wide(i.body));
        std::wstring line, paths;
        while (std::getline(lines, line)) {
            if (!line.empty() && line.back() == L'\r')
                line.pop_back();
            if (!line.empty()) {
                paths += line;
                paths += L'\0';
            }
        }
        paths += L'\0';
        HGLOBAL data = GlobalAlloc(GMEM_MOVEABLE, sizeof(DROPFILES) + paths.size() * sizeof(wchar_t));
        if (!data)
            throw std::bad_alloc();
        auto drop = (DROPFILES *)GlobalLock(data);
        if (!drop) {
            GlobalFree(data);
            throw std::runtime_error("No se pudo bloquear memoria para el portapapeles.");
        }
        ZeroMemory(drop, sizeof(DROPFILES));
        drop->pFiles = sizeof(DROPFILES);
        drop->fWide = TRUE;
        memcpy((BYTE *)drop + sizeof(DROPFILES), paths.data(), paths.size() * sizeof(wchar_t));
        GlobalUnlock(data);
        if (!OpenClipboard(panel)) {
            GlobalFree(data);
            throw std::runtime_error("El portapapeles está ocupado.");
        }
        EmptyClipboard();
        if (!SetClipboardData(CF_HDROP, data))
            GlobalFree(data);
        CloseClipboard();
        ownClipSequence = GetClipboardSequenceNumber();
    } else if (!i.path.empty() && (i.kind == "mood" || i.kind == "clip")) {
        HBITMAP b = loadBitmap(wide(i.path));
        if (OpenClipboard(panel)) {
            EmptyClipboard();
            if (!SetClipboardData(CF_BITMAP, b))
                DeleteObject(b);
            CloseClipboard();
            ownClipSequence = GetClipboardSequenceNumber();
        } else
            DeleteObject(b);
    } else
        copyText(panel, wide(i.body.empty() ? i.source : i.body));
    notice(L"Copiado");
}
void App::clipboardToMoodboard() {
    if (auto i = store.get(selected)) {
        if (i->path.empty()) {
            notice(L"Selecciona una imagen del historial.");
            return;
        }
        importImage(wide(i->path), i->source);
        notice(L"Guardada en el moodboard");
    }
}
void App::startOverlay(int mode) {
    closePanel();
    overlayMode = mode;
    selecting = false;
    selectionStart = selectionEnd = {};
    int x = GetSystemMetrics(SM_XVIRTUALSCREEN), y = GetSystemMetrics(SM_YVIRTUALSCREEN),
        w = GetSystemMetrics(SM_CXVIRTUALSCREEN), h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
    overlay =
        CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED, L"ArconteBar.Overlay",
                        L"Barra ARCONTE · Selección", WS_POPUP, x, y, w, h, nullptr, nullptr, instance, nullptr);
    SetLayeredWindowAttributes(overlay, RGB(0, 0, 0), mode == ColorPicker ? 1 : 100, LWA_ALPHA);
    ShowWindow(overlay, SW_SHOW);
    SetForegroundWindow(overlay);
    SetFocus(overlay);
}
LRESULT CALLBACK overlayProc(HWND w, UINT msg, WPARAM wp, LPARAM lp) {
    auto &a = *app;
    switch (msg) {
    case WM_KEYDOWN:
        if (wp == VK_ESCAPE) {
            DestroyWindow(w);
            a.overlay = nullptr;
        }
        return 0;
    case WM_LBUTTONDOWN:
        a.selecting = true;
        a.selectionStart = a.selectionEnd = {GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
        SetCapture(w);
        return 0;
    case WM_MOUSEMOVE:
        if (a.selecting) {
            a.selectionEnd = {GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
            InvalidateRect(w, nullptr, FALSE);
        }
        return 0;
    case WM_LBUTTONUP:
        a.selectionEnd = {GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
        a.selecting = false;
        ReleaseCapture();
        if (a.overlayMode != Ruler)
            a.finishOverlay();
        else
            InvalidateRect(w, nullptr, FALSE);
        return 0;
    case WM_PAINT: {
        PAINTSTRUCT ps;
        HDC dc = BeginPaint(w, &ps);
        RECT r;
        GetClientRect(w, &r);
        FillRect(dc, &r, (HBRUSH)GetStockObject(BLACK_BRUSH));
        SetBkMode(dc, TRANSPARENT);
        SetTextColor(dc, RGB(255, 255, 255));
        HFONT f = CreateFontW(24, 0, 0, 0, FW_SEMIBOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, 0, 0, L"Segoe UI");
        auto old = SelectObject(dc, f);
        std::wstring s = a.overlayMode == ColorPicker ? L"Haz clic para copiar el color · Esc cancela"
                         : a.overlayMode == Ruler     ? L"Arrastra para medir · Esc cierra"
                                                      : L"Arrastra un área para capturar · Esc cancela";
        TextOutW(dc, 40, 40, s.c_str(), (int)s.size());
        RECT sel{
            std::min(a.selectionStart.x, a.selectionEnd.x), std::min(a.selectionStart.y, a.selectionEnd.y),
            std::max(a.selectionStart.x, a.selectionEnd.x), std::max(a.selectionStart.y, a.selectionEnd.y)};
        FrameRect(dc, &sel, (HBRUSH)GetStockObject(WHITE_BRUSH));
        auto size =
            std::to_wstring(sel.right - sel.left) + L" × " + std::to_wstring(sel.bottom - sel.top) + L" px";
        TextOutW(dc, sel.left + 4, sel.bottom + 8, size.c_str(), (int)size.size());
        SelectObject(dc, old);
        DeleteObject(f);
        EndPaint(w, &ps);
        return 0;
    }
    }
    return DefWindowProcW(w, msg, wp, lp);
}
void App::finishOverlay() {
    POINT origin{0, 0};
    ClientToScreen(overlay, &origin);
    RECT r{std::min(selectionStart.x, selectionEnd.x) + origin.x,
           std::min(selectionStart.y, selectionEnd.y) + origin.y,
           std::max(selectionStart.x, selectionEnd.x) + origin.x,
           std::max(selectionStart.y, selectionEnd.y) + origin.y};
    int mode = overlayMode;
    DestroyWindow(overlay);
    overlay = nullptr;
    DwmFlush();
    HDC screen = GetDC(nullptr);
    if (mode == ColorPicker) {
        COLORREF c = GetPixel(screen, selectionEnd.x + origin.x, selectionEnd.y + origin.y);
        ReleaseDC(nullptr, screen);
        wchar_t s[16];
        swprintf_s(s, L"#%02X%02X%02X", GetRValue(c), GetGValue(c), GetBValue(c));
        copyText(bar, s);
        toolResult = s;
        showPanel(ColorPicker);
        return;
    }
    int w = r.right - r.left, h = r.bottom - r.top;
    if (w < 2 || h < 2) {
        ReleaseDC(nullptr, screen);
        return;
    }
    if (int64_t(w) * h > 24000000) {
        ReleaseDC(nullptr, screen);
        balloon(L"Captura", L"Selecciona un área más pequeña.");
        return;
    }
    HDC mem = CreateCompatibleDC(screen);
    HBITMAP bitmap = CreateCompatibleBitmap(screen, w, h);
    auto old = SelectObject(mem, bitmap);
    BitBlt(mem, 0, 0, w, h, screen, r.left, r.top, SRCCOPY | CAPTUREBLT);
    SelectObject(mem, old);
    DeleteDC(mem);
    ReleaseDC(nullptr, screen);
    toolImage = dataRoot() / L"captures" / (L"Captura-" + std::to_wstring(now()) + L".png");
    saveBitmap(bitmap, toolImage);
    DeleteObject(bitmap);
    showPanel(Capture);
    if (captureOcr) {
        auto result = std::make_shared<std::wstring>();
        auto path = toolImage;
        launchJob([result, path] { *result = performOcr(path); },
                  [this, result] {
                      toolResult = *result;
                      if (page == Capture)
                          buildPanel();
                  });
    }
}
static BOOL CALLBACK collectWindows(HWND w, LPARAM data) {
    auto out = (std::vector<HWND> *)data;
    DWORD pid = 0;
    GetWindowThreadProcessId(w, &pid);
    if (!IsWindowVisible(w) || IsIconic(w) || pid == GetCurrentProcessId() || GetWindow(w, GW_OWNER) ||
        GetWindowLongPtrW(w, GWL_EXSTYLE) & WS_EX_TOOLWINDOW || GetWindowTextLengthW(w) == 0)
        return TRUE;
    BOOL cloaked = FALSE;
    DwmGetWindowAttribute(w, DWMWA_CLOAKED, &cloaked, sizeof(cloaked));
    if (!cloaked)
        out->push_back(w);
    return TRUE;
}
void App::snap(int layout) {
    std::vector<HWND> windows;
    EnumWindows(collectWindows, (LPARAM)&windows);
    std::vector<HWND> selectedWindows;
    for (auto w : windows)
        if (MonitorFromWindow(w, MONITOR_DEFAULTTONEAREST) == monitor)
            selectedWindows.push_back(w);
    int count = layout == 2 ? 3 : 2;
    if (selectedWindows.size() < size_t(count)) {
        notice(L"Abre al menos " + std::to_wstring(count) + L" ventanas en esta pantalla.");
        return;
    }
    MONITORINFO mi{sizeof(mi)};
    GetMonitorInfoW(monitor, &mi);
    RECT area = mi.rcWork;
    int width = area.right - area.left;
    for (int i = 0; i < count; i++) {
        auto w = selectedWindows[i];
        RECT target = area;
        double left = layout == 1 ? (i == 0 ? 0. : 2. / 3) : double(i) / count,
               right = layout == 1 ? (i == 0 ? 2. / 3 : 1.) : double(i + 1) / count;
        target.left = area.left + int(width * left);
        target.right = area.left + int(width * right);
        ShowWindow(w, SW_RESTORE);
        RECT wr{}, fr{};
        GetWindowRect(w, &wr);
        DwmGetWindowAttribute(w, DWMWA_EXTENDED_FRAME_BOUNDS, &fr, sizeof(fr));
        int l = fr.left - wr.left, t = fr.top - wr.top, rr = wr.right - fr.right, b = wr.bottom - fr.bottom;
        SetWindowPos(w, nullptr, target.left - l, target.top - t, target.right - target.left + l + rr,
                     target.bottom - target.top + t + b, SWP_NOZORDER | SWP_NOACTIVATE);
    }
    notice(L"Distribución aplicada respetando la barra");
}
void App::saveLayout() {
    std::vector<HWND> windows;
    EnumWindows(collectWindows, (LPARAM)&windows);
    json data = json::array();
    for (auto w : windows) {
        if (MonitorFromWindow(w, MONITOR_DEFAULTTONEAREST) != monitor)
            continue;
        RECT r;
        GetWindowRect(w, &r);
        data.push_back({{"hwnd", (uint64_t)w},
                        {"title", utf8(windowText(w))},
                        {"rect", {r.left, r.top, r.right, r.bottom}},
                        {"maximized", bool(IsZoomed(w))}});
    }
    store.settingSet("window_layout", data.dump());
    notice(L"Distribución guardada para las ventanas abiertas");
}
void App::restoreLayout() {
    auto data = json::parse(store.setting("window_layout", "[]"), nullptr, false);
    if (!data.is_array())
        return;
    MONITORINFO mi{sizeof(mi)};
    GetMonitorInfoW(monitor, &mi);
    for (auto &x : data) {
        HWND w = (HWND)x["hwnd"].get<uint64_t>();
        if (!IsWindow(w) || utf8(windowText(w)) != x["title"].get<std::string>())
            continue;
        auto r = x["rect"];
        int left = std::clamp(r[0].get<int>(), (int)mi.rcWork.left, (int)mi.rcWork.right - 100),
            top = std::max(r[1].get<int>(), (int)mi.rcWork.top),
            width = std::min(r[2].get<int>() - r[0].get<int>(), (int)mi.rcWork.right - left),
            height = std::min(r[3].get<int>() - r[1].get<int>(), (int)mi.rcWork.bottom - top);
        ShowWindow(w, SW_RESTORE);
        SetWindowPos(w, nullptr, left, top, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
        if (x.value("maximized", false))
            ShowWindow(w, SW_MAXIMIZE);
    }
    notice(L"Distribución restaurada");
}
void App::askAI(const std::wstring &text) {
    if (text.empty()) {
        notice(L"Escribe una pregunta antes de abrir ChatGPT.");
        return;
    }
    copyText(panel ? panel : bar, text);
    open(L"https://chatgpt.com/");
    notice(L"Pregunta copiada. Pégala en ChatGPT; se abrió en tu navegador.");
}
} // namespace hub
