#include "hub.hpp"
#include <pdh.h>
#include <pdhmsg.h>
#include <iphlpapi.h>
#include <netioapi.h>
#include <mmreg.h>
#include <dxgi1_4.h>
#include <mmdeviceapi.h>
#include <endpointvolume.h>
#include <functiondiscoverykeys_devpkey.h>
#include <winrt/base.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Media.Control.h>
#include <winrt/Windows.Media.Ocr.h>
#include <winrt/Windows.Graphics.Imaging.h>
#include <winrt/Windows.Storage.h>
#include <winrt/Windows.Storage.Streams.h>
#include <bcrypt.h>
#include <wincrypt.h>
#include <ws2tcpip.h>
namespace hub {
static uint64_t ft(FILETIME t) {
    return (uint64_t(t.dwHighDateTime) << 32) | t.dwLowDateTime;
}
void sampleMetrics(App &a, bool first) {
    static FILETIME pi{}, pk{}, pu{};
    static uint64_t pin = 0, pout = 0, ptime = 0;
    Metrics m;
    FILETIME i, k, u;
    GetSystemTimes(&i, &k, &u);
    uint64_t total = ft(k) - ft(pk) + ft(u) - ft(pu), idle = ft(i) - ft(pi);
    if (!first && total)
        m.cpu = std::clamp(100. * double(total - idle) / total, 0., 100.);
    pi = i;
    pk = k;
    pu = u;
    MEMORYSTATUSEX ms{sizeof(ms)};
    GlobalMemoryStatusEx(&ms);
    m.ram = ms.dwMemoryLoad;
    m.ramTotal = ms.ullTotalPhys;
    m.ramUsed = ms.ullTotalPhys - ms.ullAvailPhys;
    ULARGE_INTEGER free{}, totalDisk{};
    GetDiskFreeSpaceExW(L"C:\\", &free, &totalDisk, nullptr);
    m.diskFree = free.QuadPart;
    m.diskTotal = totalDisk.QuadPart;
    MIB_IF_TABLE2 *table = nullptr;
    uint64_t in = 0, out = 0;
    if (GetIfTable2(&table) == NO_ERROR) {
        for (ULONG r = 0; r < table->NumEntries; r++) {
            auto &x = table->Table[r];
            if (x.OperStatus == IfOperStatusUp && x.Type != IF_TYPE_SOFTWARE_LOOPBACK &&
                x.InterfaceAndOperStatusFlags.HardwareInterface) {
                in += x.InOctets;
                out += x.OutOctets;
            }
        }
        FreeMibTable(table);
    }
    uint64_t t = GetTickCount64();
    if (ptime && t > ptime) {
        m.down = in >= pin ? double(in - pin) / (t - ptime) * 1000 : 0;
        m.up = out >= pout ? double(out - pout) / (t - ptime) * 1000 : 0;
    }
    pin = in;
    pout = out;
    ptime = t;
    struct Counters {
        PDH_HQUERY q{};
        PDH_HCOUNTER disk{}, gpu{}, gpuMemory{};
        Counters() {
            PdhOpenQueryW(nullptr, 0, &q);
            PdhAddEnglishCounterW(q, L"\\PhysicalDisk(_Total)\\% Disk Time", 0, &disk);
            PdhAddEnglishCounterW(q, L"\\GPU Engine(*)\\Utilization Percentage", 0, &gpu);
            PdhAddEnglishCounterW(q, L"\\GPU Adapter Memory(*)\\Dedicated Usage", 0, &gpuMemory);
            PdhCollectQueryData(q);
        }
        ~Counters() {
            if (q)
                PdhCloseQuery(q);
        }
    };
    static Counters c;
    PdhCollectQueryData(c.q);
    PDH_FMT_COUNTERVALUE val{};
    if (PdhGetFormattedCounterValue(c.disk, PDH_FMT_DOUBLE, nullptr, &val) == ERROR_SUCCESS)
        m.diskActivity = std::clamp(val.doubleValue, 0., 100.);
    std::map<std::wstring, double> gpuLoads;
    DWORD size = 0, count = 0;
    if (PdhGetFormattedCounterArrayW(c.gpu, PDH_FMT_DOUBLE, &size, &count, nullptr) == PDH_MORE_DATA &&
        size < 4 * 1024 * 1024) {
        std::vector<BYTE> b(size);
        if (PdhGetFormattedCounterArrayW(c.gpu, PDH_FMT_DOUBLE, &size, &count,
                                         (PDH_FMT_COUNTERVALUE_ITEM_W *)b.data()) == ERROR_SUCCESS) {
            std::map<std::wstring, double> engines;
            auto items = (PDH_FMT_COUNTERVALUE_ITEM_W *)b.data();
            for (DWORD n = 0; n < count; n++) {
                std::wstring name = lower(items[n].szName);
                auto p = name.find(L"luid_");
                if (p != std::wstring::npos && items[n].FmtValue.CStatus <= PDH_CSTATUS_NEW_DATA)
                    engines[name.substr(p)] += items[n].FmtValue.doubleValue;
            }
            for (auto &[name, v] : engines) {
                auto key = name.substr(0, name.find(L"_phys_"));
                gpuLoads[key] = std::max(gpuLoads[key], std::min(v, 100.));
            }
        }
    }
    std::map<std::wstring, uint64_t> memoryUsage;
    size = count = 0;
    if (PdhGetFormattedCounterArrayW(c.gpuMemory, PDH_FMT_LARGE, &size, &count, nullptr) == PDH_MORE_DATA &&
        size < 1024 * 1024) {
        std::vector<BYTE> b(size);
        if (PdhGetFormattedCounterArrayW(c.gpuMemory, PDH_FMT_LARGE, &size, &count,
                                         (PDH_FMT_COUNTERVALUE_ITEM_W *)b.data()) == ERROR_SUCCESS) {
            auto items = (PDH_FMT_COUNTERVALUE_ITEM_W *)b.data();
            for (DWORD n = 0; n < count; n++)
                if (items[n].FmtValue.CStatus <= PDH_CSTATUS_NEW_DATA) {
                    std::wstring name = lower(items[n].szName);
                    auto pos = name.find(L"luid_");
                    if (pos != std::wstring::npos) {
                        auto key = name.substr(pos, name.find(L"_phys_", pos) - pos);
                        memoryUsage[key] += (uint64_t)items[n].FmtValue.largeValue;
                    }
                }
        }
    }
    static ComPtr<IDXGIFactory1> factory;
    if (!factory)
        CreateDXGIFactory1(IID_PPV_ARGS(&factory));
    if (factory) {
        for (UINT n = 0;; n++) {
            ComPtr<IDXGIAdapter1> adapter;
            if (factory->EnumAdapters1(n, &adapter) == DXGI_ERROR_NOT_FOUND)
                break;
            DXGI_ADAPTER_DESC1 d{};
            adapter->GetDesc1(&d);
            if (d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)
                continue;
            Gpu g;
            g.name = d.Description;
            g.total = d.DedicatedVideoMemory;
            wchar_t luid[64];
            swprintf_s(luid, L"luid_0x%08x_0x%08x", d.AdapterLuid.HighPart, d.AdapterLuid.LowPart);
            g.load = gpuLoads.count(luid) ? gpuLoads[luid] : -1;
            if (memoryUsage.count(luid)) {
                g.used = memoryUsage[luid];
                g.memoryAvailable = true;
            }
            m.gpu.push_back(g);
        }
    }
    struct Nvml {
        HMODULE lib{};
        using Device = void *;
        using Init = int (*)();
        using Handle = int (*)(unsigned, Device *);
        using Temp = int (*)(Device, unsigned, unsigned *);
        struct Util {
            unsigned gpu, memory;
        };
        using GetUtil = int (*)(Device, Util *);
        struct Mem {
            unsigned long long total, free, used;
        };
        using GetMem = int (*)(Device, Mem *);
        Handle handle{};
        Temp temp{};
        GetUtil util{};
        GetMem memory{};
        Nvml() {
            lib = LoadLibraryExW(L"nvml.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
            if (!lib)
                return;
            auto init = (Init)GetProcAddress(lib, "nvmlInit_v2");
            if (!init || init() != 0)
                return;
            handle = (Handle)GetProcAddress(lib, "nvmlDeviceGetHandleByIndex_v2");
            temp = (Temp)GetProcAddress(lib, "nvmlDeviceGetTemperature");
            util = (GetUtil)GetProcAddress(lib, "nvmlDeviceGetUtilizationRates");
            memory = (GetMem)GetProcAddress(lib, "nvmlDeviceGetMemoryInfo");
        }
        ~Nvml() {
            if (lib) {
                auto shutdown = (Init)GetProcAddress(lib, "nvmlShutdown");
                if (shutdown)
                    shutdown();
                FreeLibrary(lib);
            }
        }
    };
    static Nvml nv;
    for (auto &g : m.gpu) {
        if (g.name.find(L"NVIDIA") != std::wstring::npos && nv.handle) {
            void *d{};
            if (!nv.handle(0, &d)) {
                unsigned temp{};
                Nvml::Util u{};
                Nvml::Mem mm{};
                if (nv.temp && !nv.temp(d, 0, &temp))
                    g.temp = temp;
                if (nv.util && !nv.util(d, &u))
                    g.load = u.gpu;
                if (nv.memory && !nv.memory(d, &mm)) {
                    g.used = mm.used;
                    g.total = mm.total;
                    g.memoryAvailable = true;
                }
            }
        }
    }
    {
        std::lock_guard lock(a.metricsMutex);
        a.metrics = std::move(m);
    }
    PostMessageW(a.bar, WM_REFRESH, 0, 0);
}
std::wstring performOcr(const fs::path &path) {
    using namespace winrt::Windows;
    auto file = Storage::StorageFile::GetFileFromPathAsync(path.wstring()).get();
    auto stream = file.OpenAsync(Storage::FileAccessMode::Read).get();
    auto decoder = Graphics::Imaging::BitmapDecoder::CreateAsync(stream).get();
    auto engine = Media::Ocr::OcrEngine::TryCreateFromUserProfileLanguages();
    if (!engine)
        throw std::runtime_error("Instala un idioma de reconocimiento en Configuración de Windows.");
    Graphics::Imaging::BitmapTransform transform;
    double scale = std::min(1., double(Media::Ocr::OcrEngine::MaxImageDimension()) /
                                    std::max(decoder.PixelWidth(), decoder.PixelHeight()));
    transform.ScaledWidth(uint32_t(decoder.PixelWidth() * scale));
    transform.ScaledHeight(uint32_t(decoder.PixelHeight() * scale));
    auto bitmap = decoder
                      .GetSoftwareBitmapAsync(Graphics::Imaging::BitmapPixelFormat::Bgra8,
                                              Graphics::Imaging::BitmapAlphaMode::Ignore, transform,
                                              Graphics::Imaging::ExifOrientationMode::IgnoreExifOrientation,
                                              Graphics::Imaging::ColorManagementMode::DoNotColorManage)
                      .get();
    auto result = engine.RecognizeAsync(bitmap).get();
    return std::wstring(result.Text());
}
void setMediaAction(int action) {
    using namespace winrt::Windows::Media::Control;
    auto manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync().get();
    auto s = manager.GetCurrentSession();
    if (!s)
        throw std::runtime_error("No hay un reproductor compatible activo.");
    bool ok = action == MediaPrev   ? s.TrySkipPreviousAsync().get()
              : action == MediaNext ? s.TrySkipNextAsync().get()
                                    : s.TryTogglePlayPauseAsync().get();
    if (!ok)
        throw std::runtime_error("El reproductor no permite esa acción.");
}
std::vector<std::pair<std::wstring, std::wstring>> audioDevices(bool capture) {
    ComPtr<IMMDeviceEnumerator> enumerator;
    CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator));
    ComPtr<IMMDeviceCollection> collection;
    if (!enumerator || FAILED(enumerator->EnumAudioEndpoints(capture ? eCapture : eRender,
                                                             DEVICE_STATE_ACTIVE, &collection)))
        return {};
    UINT n;
    collection->GetCount(&n);
    std::vector<std::pair<std::wstring, std::wstring>> out;
    for (UINT i = 0; i < n; i++) {
        ComPtr<IMMDevice> d;
        collection->Item(i, &d);
        LPWSTR id{};
        d->GetId(&id);
        ComPtr<IPropertyStore> ps;
        d->OpenPropertyStore(STGM_READ, &ps);
        PROPVARIANT v{};
        ps->GetValue(PKEY_Device_FriendlyName, &v);
        out.emplace_back(id, v.vt == VT_LPWSTR ? v.pwszVal : L"Dispositivo");
        PropVariantClear(&v);
        CoTaskMemFree(id);
    }
    return out;
}
// Windows desktop default-endpoint policy interface; fall back to Settings if unavailable.
struct __declspec(uuid("f8679f50-850a-41cf-9c72-430f290290c8")) Policy : IUnknown {
    virtual HRESULT GetMixFormat(PCWSTR, WAVEFORMATEX **) = 0;
    virtual HRESULT GetDeviceFormat(PCWSTR, INT, WAVEFORMATEX **) = 0;
    virtual HRESULT ResetDeviceFormat(PCWSTR) = 0;
    virtual HRESULT SetDeviceFormat(PCWSTR, WAVEFORMATEX *, WAVEFORMATEX *) = 0;
    virtual HRESULT GetProcessingPeriod(PCWSTR, INT, INT64 *, INT64 *) = 0;
    virtual HRESULT SetProcessingPeriod(PCWSTR, INT64 *) = 0;
    virtual HRESULT GetShareMode(PCWSTR, void *) = 0;
    virtual HRESULT SetShareMode(PCWSTR, void *) = 0;
    virtual HRESULT GetPropertyValue(PCWSTR, const PROPERTYKEY &, PROPVARIANT *) = 0;
    virtual HRESULT SetPropertyValue(PCWSTR, const PROPERTYKEY &, PROPVARIANT *) = 0;
    virtual HRESULT SetDefaultEndpoint(PCWSTR, ERole) = 0;
    virtual HRESULT SetEndpointVisibility(PCWSTR, INT) = 0;
};
void setAudioDevice(const std::wstring &id, bool) {
    CLSID cls;
    CLSIDFromString(L"{870af99c-171d-4f9e-af0d-e63df40c2bc9}", &cls);
    ComPtr<Policy> p;
    HRESULT hr = CoCreateInstance(cls, nullptr, CLSCTX_ALL, __uuidof(Policy), (void **)p.GetAddressOf());
    if (FAILED(hr) || !p || FAILED(p->SetDefaultEndpoint(id.c_str(), eConsole))) {
        open(L"ms-settings:sound");
        return;
    }
    p->SetDefaultEndpoint(id.c_str(), eMultimedia);
    p->SetDefaultEndpoint(id.c_str(), eCommunications);
}
void changeVolume(int delta, bool mic) {
    ComPtr<IMMDeviceEnumerator> e;
    CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&e));
    ComPtr<IMMDevice> d;
    if (!e || FAILED(e->GetDefaultAudioEndpoint(mic ? eCapture : eRender, eConsole, &d)))
        throw std::runtime_error("No hay un dispositivo de audio predeterminado.");
    ComPtr<IAudioEndpointVolume> v;
    d->Activate(__uuidof(IAudioEndpointVolume), CLSCTX_ALL, nullptr, (void **)v.GetAddressOf());
    if (!v)
        return;
    if (!delta) {
        BOOL muted;
        v->GetMute(&muted);
        v->SetMute(!muted, nullptr);
    } else {
        float x;
        v->GetMasterVolumeLevelScalar(&x);
        v->SetMasterVolumeLevelScalar(std::clamp(x + delta / 100.f, 0.f, 1.f), nullptr);
    }
}
int64_t parseIsoTime(const std::string &s) {
    std::string digits;
    for (char c : s)
        if (isdigit((unsigned char)c))
            digits += c;
    if (digits.size() < 8)
        return 0;
    tm t{};
    try {
        t.tm_year = stoi(digits.substr(0, 4)) - 1900;
        t.tm_mon = stoi(digits.substr(4, 2)) - 1;
        t.tm_mday = stoi(digits.substr(6, 2));
        if (digits.size() >= 14) {
            t.tm_hour = stoi(digits.substr(8, 2));
            t.tm_min = stoi(digits.substr(10, 2));
            t.tm_sec = stoi(digits.substr(12, 2));
        }
    } catch (...) {
        return 0;
    }
    t.tm_isdst = -1;
    if (s.ends_with("Z"))
        return _mkgmtime64(&t);
    auto off = s.find_last_of("+-");
    if (off != std::string::npos && off > 10 && s.size() - off >= 6) {
        int seconds = (stoi(s.substr(off + 1, 2)) * 60 + stoi(s.substr(off + 4, 2))) * 60;
        return _mkgmtime64(&t) - (s[off] == '+' ? seconds : -seconds);
    }
    return _mktime64(&t);
}
static BOOL CALLBACK enumMonitors(HMONITOR h, HDC, LPRECT, LPARAM context) {
    auto out = (std::vector<std::pair<std::wstring, std::wstring>> *)context;
    MONITORINFOEXW mi{};
    mi.cbSize = sizeof(mi);
    GetMonitorInfoW(h, &mi);
    out->push_back(
        {mi.szDevice, std::wstring(mi.dwFlags & MONITORINFOF_PRIMARY ? L"Principal · " : L"Pantalla · ") +
                          std::to_wstring(mi.rcMonitor.right - mi.rcMonitor.left) + L" × " +
                          std::to_wstring(mi.rcMonitor.bottom - mi.rcMonitor.top) + L" · " + mi.szDevice});
    return TRUE;
}
std::vector<std::pair<std::wstring, std::wstring>> monitors() {
    std::vector<std::pair<std::wstring, std::wstring>> result;
    EnumDisplayMonitors(nullptr, nullptr, enumMonitors, (LPARAM)&result);
    return result;
}
HMONITOR selectedMonitor(const std::string &device) {
    struct Context {
        std::wstring name;
        HMONITOR result;
    };
    Context c{wide(device), MonitorFromPoint({0, 0}, MONITOR_DEFAULTTOPRIMARY)};
    EnumDisplayMonitors(
        nullptr, nullptr,
        [](HMONITOR h, HDC, LPRECT, LPARAM p) -> BOOL {
            auto c = (Context *)p;
            MONITORINFOEXW mi{};
            mi.cbSize = sizeof(mi);
            GetMonitorInfoW(h, &mi);
            if (c->name == mi.szDevice)
                c->result = h;
            return TRUE;
        },
        (LPARAM)&c);
    return c.result;
}
} // namespace hub
