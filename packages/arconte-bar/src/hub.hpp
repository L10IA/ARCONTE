#pragma once
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <windowsx.h>
#include <shellapi.h>
#include <shlobj.h>
#include <commctrl.h>
#include <commdlg.h>
#include <dwmapi.h>
#include <wrl/client.h>
#include <d2d1.h>
#include <dwrite.h>
#include <wincodec.h>
#include <winsqlite/winsqlite3.h>
#include <nlohmann/json.hpp>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <iomanip>
#include <string>
#include <vector>
#include <map>
#include <set>
#include <mutex>
#include <thread>
#include <atomic>
#include <functional>
#include <optional>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <memory>
namespace fs = std::filesystem;
using json = nlohmann::json;
using Microsoft::WRL::ComPtr;
namespace hub {
// Idioma de los textos. La versión inglesa de cada literal se añade al compilar (build/i18n/bar.mjs).
bool english();
bool refreshLanguage();
void refreshCommands();
inline constexpr wchar_t ClassName[] = L"ArconteBar.AppBar";
inline constexpr UINT WM_RELAYOUT = WM_APP + 1, WM_REFRESH = WM_APP + 2, WM_JOBDONE = WM_APP + 3,
                      WM_TRAY = WM_APP + 4, WM_APPBAR = WM_APP + 5, WM_CALENDAR_DONE = WM_APP + 6,
                      WM_SYNC_THEME = WM_APP + 8;
std::string utf8(const std::wstring &);
std::wstring wide(const std::string &);
std::wstring lower(std::wstring);
fs::path dataRoot();
fs::path exeDir();
int64_t now();
std::wstring stamp(int64_t);
std::wstring number(double, int = 1);
int parseIntField(const std::wstring &, const wchar_t *, int, int);
int parseIntSetting(const std::string &, int, int = INT_MIN, int = INT_MAX);
double parseDoubleSetting(const std::string &, double, double, double);
void log(const std::string &);
std::wstring windowText(HWND);
void open(const std::wstring &, const std::wstring & = L"", const std::wstring & = L"");
void copyText(HWND, const std::wstring &);
std::wstring clipboardText(HWND);
std::wstring pickFile(HWND, bool = false, const wchar_t * = L"Todos\0*.*\0", const wchar_t * = L"png");
void atomicWrite(const fs::path &, const std::string &);
std::string readFile(const fs::path &, size_t = 8 * 1024 * 1024);
int64_t parseIsoTime(const std::string &);
int64_t nextOccurrence(int64_t, const std::string &, int64_t);
std::vector<std::pair<std::wstring, std::wstring>> monitors();
HMONITOR selectedMonitor(const std::string &);
std::string protect(const std::string &);
std::string unprotect(const std::string &);
std::string http(const std::wstring &, const std::string & = "", const std::wstring & = L"",
                 const std::wstring & = L"GET", size_t = 12 * 1024 * 1024);
std::wstring urlEncode(const std::wstring &);
struct Item {
    int64_t id = 0;
    std::string kind, title, body, path, source, collection;
    int status = 0, pinned = 0;
    int64_t due = 0;
    std::string repeat;
    int64_t updated = 0;
};
class Store {
    sqlite3 *db = nullptr;
    mutable std::recursive_mutex m;

  public:
    ~Store();
    void init(const fs::path &);
    void sql(const char *);
    int64_t save(Item &);
    void erase(int64_t);
    std::vector<Item> list(const std::string &, const std::string & = "", int = 100, int = 0);
    std::optional<Item> get(int64_t);
    std::string setting(const std::string &, const std::string & = "");
    void settingSet(const std::string &, const std::string &);
    void pruneClips(int, int);
    void clearClips();
    void replaceKind(const std::string &, std::vector<Item>);
    void completeTask(int64_t);
    std::vector<Item> due();
};
double calculate(const std::wstring &);
double convert(double, const std::wstring &, const std::wstring &);
struct Gpu {
    std::wstring name;
    double load = -1, temp = -1;
    uint64_t used = 0, total = 0;
    bool memoryAvailable = false;
};
struct Metrics {
    double cpu = 0, ram = 0, diskActivity = -1, down = 0, up = 0;
    uint64_t ramUsed = 0, ramTotal = 0, diskFree = 0, diskTotal = 0;
    std::vector<Gpu> gpu;
};
struct UsageLimit {
    std::wstring label;
    double used = -1;
    int minutes = 0;
    int64_t reset = 0;
    bool active = false;
};
struct Usage {
    double primary = -1, weekly = -1;
    int primaryMinutes = 0, secondaryMinutes = 0;
    int64_t reset = 0, secondaryReset = 0, updated = 0;
    int maxAge = 180;
    int64_t retryAt = 0;
    bool refreshing = false;
    std::wstring source, account, primaryLabel, plan;
    std::string accountId;
    std::vector<UsageLimit> limits;
    std::string checkpointAccount;
    double checkpointUsed = -1;
    int64_t checkpointReset = 0;
};
json quotaPool(const Usage &usage);
bool usageFresh(const Usage &, int64_t);
double usageAvailable(const Usage &, int64_t);
std::wstring usageWindow(int);
Usage parseCodexUsage(const json &, const json &, int64_t);
Usage parseClaudeUsage(const json &, int64_t);
Usage parseClaudeAccountUsage(const json &, const json &, const json &, int64_t);
int usageInterval(const std::string &, int);
struct Theme {
    COLORREF bg = RGB(27, 24, 21), surface = RGB(43, 38, 33), hover = RGB(53, 48, 42),
             text = RGB(241, 230, 212), muted = RGB(204, 194, 178), line = RGB(92, 81, 69),
             accent = RGB(234, 180, 103), onAccent = RGB(33, 26, 19), signal = RGB(234, 180, 103);
    bool light = false, highContrast = false;
    COLORREF success = RGB(173,208,183), danger = RGB(243,171,162), info = RGB(174,208,214);
};
enum Action {
    Home = 100,
    Performance,
    Codex,
    Claude,
    Chat,
    Search,
    Tools,
    Notes,
    Tasks,
    Calendar,
    Focus,
    Clipboard,
    Moodboard,
    Reading,
    Terminal,
    Shortcuts,
    Audio,
    Settings,
    MediaPrev,
    MediaPlay,
    MediaNext,
    Calculator,
    Converter,
    Capture,
    ColorPicker,
    Ruler,
    ImageTools,
    QR,
    Layouts,
    Director,
    Quit,
    HideBar,
    OpenArconte,
    MoodPreview,
    DesktopChat,
    DesktopLienzo,
    DesktopForge,
    Inbox,
    Activity,
    ConnectBar
};
struct BarButton {
    int action;
    std::wstring text, tip;
    RECT rect{};
};
enum VisualKind { Text, Heading, Muted, Button, Primary, ToolTile, WindowLayout, Ghost, Empty, Section, Field, Select, Hotkey, EventRow, NoticeRow, Destructive };
struct VisualControl {
    VisualKind kind = Text;
    int icon = 0;
    std::wstring detail;
    bool hover = false;
};
std::wstring glyph(int);
void skinInput(HWND, bool);
// La preferencia guardada y la suscripción de Windows pueden fallar por separado.
// Incluso si Windows aún envía avisos, una pausa siempre bloquea la lectura local.
class ClipboardCapture {
    bool enabled = false;
    bool listening = false;

  public:
    bool active() const { return enabled; }

    template<class Listen, class Cancel, class Save>
    const wchar_t *change(bool enable, Listen listen, Cancel cancelTimer, Save save) {
        if (enable && enabled) return nullptr;
        if (!enable) {
            enabled = false;
            cancelTimer();
            if (listening) listening = !listen(false);
            try {
                save(false);
            } catch (...) {
                return L"Pausa temporal. Al reiniciar podría volver la captura.";
            }
            return listening ? L"Captura pausada. Reinicia la barra para desconectarla." : nullptr;
        }
        // Reintenta una baja fallida antes de dar de alta el mismo identificador de ventana.
        if (listening && !listen(false))
            return L"La captura sigue pausada. Reinicia la barra.";
        listening = listen(true);
        if (!listening)
            return L"Windows no activó la captura. Inténtalo de nuevo.";
        try {
            save(true);
        } catch (...) {
            listening = !listen(false);
            return L"Captura pausada. No se guardó la preferencia.";
        }
        enabled = true;
        return nullptr;
    }
};

// The private pipe is tied to one Desktop process. A managed session must
// never fall back to a native toast when Desktop has opted a category out.
class AgentPopups {
    bool managed_ = false;
    ULONGLONG until_ = 0;
    std::wstring deferred_;
  public:
    void negotiate(ULONGLONG now) { until_ = now + 1500; }
    void manage() { managed_ = true; dismiss(); }
    void dismiss() { deferred_.clear(); }
    void resolved(const std::wstring &label) { if (deferred_==label) dismiss(); }
    bool managed() const { return managed_; }
    bool due(ULONGLONG now) const { return !deferred_.empty() && now >= until_; }
    std::wstring take(ULONGLONG now, bool enabled, const std::wstring &label = {}) {
        if (managed_ || !enabled) { dismiss(); return {}; }
        // Coalesce only the initial toast. All events stay in the bell.
        if (!label.empty()) deferred_ = label;
        std::wstring result;
        if (due(now)) result.swap(deferred_);
        return result;
    }
};

struct App {
    HINSTANCE instance{};
    HWND bar{}, panel{}, overlay{};
    UINT dpi = 96, taskbarCreated = 0;
    bool registered = false, positioning = false, relayoutPending = false, hidden = false;
    std::atomic<bool> closing = false;
    HMONITOR monitor{};
    RECT barRect{};
    int height = 48;
    Theme theme;
    Store store;
    std::mutex metricsMutex;
    Metrics metrics;
    Usage codex, claude;
    std::jthread worker, usageWorker;
    std::jthread calendarWorker;
    std::mutex calendarMutex;
    std::atomic<bool> calendarBusy = false;
    bool calendarAdvanced = false;
    unsigned calendarGeneration = 0;
    int64_t calendarNext = 0, calendarLastAttempt = 0;
    std::atomic<unsigned> usageRefresh = 0; // bit 0: Codex, bit 1: Claude
    unsigned usageConsentRevision[2]{}; // Protected by metricsMutex.
    std::vector<HWND> connectionLabels;
    std::atomic<bool> busy = false;
    std::atomic<int> tickCount = 0;
    std::mutex jobMutex;
    std::vector<std::jthread> jobs;
    std::vector<std::function<void()>> completions;
    std::vector<BarButton> buttons;
    std::vector<int> order;
    int hovered = -1, dragIndex = -1;
    POINT downPoint{};
    HWND tooltip{};
    bool desktopAttached = false, desktopOnline = false, inboxHotkey = false;
    std::string desktopBuffer, reviewId;
    std::wstring reviewAgent;
    // Only bounded status codes, local time and known agents. No remote strings.
    struct Alert { std::wstring time; std::string status, agent; bool project, center; std::string ref; };
    bool centerOnline = false;
    AgentPopups agentPopups;
    void announceAgent(const std::wstring & = {});
    std::string attention = "idle", attentionAgent, attentionRef;
    bool brandBeat = false;
    std::vector<std::string> recentRefs;
    unsigned pendingCount = 0;
    std::wstring activityLabel(bool compact = false) const;
    void openActivity();
    std::vector<Alert> alerts;
    unsigned unread = 0;
    bool sendDesktop(const std::string &);
    void readDesktop();
    void desktopMessage(const json &);
    void inboxPanel(int width);
    void prepareBarFonts();
    void drawBar(ID2D1RenderTarget *, const RECT &);
    ComPtr<ID2D1Factory> factory;
    ComPtr<IDWriteFactory> write;
    ComPtr<ID2D1HwndRenderTarget> target;
    ComPtr<ID2D1SolidColorBrush> brush;
    ComPtr<ID2D1StrokeStyle> brandStroke;
    ComPtr<IDWriteTextFormat> font, smallFont, barLabel;
    ComPtr<ID2D1DCRenderTarget> controlTarget;
    std::vector<ComPtr<IDWriteTextFormat>> visualFonts;
    std::map<HWND, VisualControl> visuals;
    bool barGlass = false, panelGlass = false;
    float glassTint = .48f;
    void material(HWND, bool);
    void style(HWND, VisualKind, int = 0, const std::wstring & = L"");
    void paintSurface(HWND, HDC = nullptr);
    void paintControl(HWND, HDC = nullptr, UINT = 0);
    void emptyState(const std::wstring &, const std::wstring &, int, int, int, int, int);
    void compactPanel();
    void releasePanelRender();
    int page = 0;
    int64_t selected = 0, pendingDeleteId = 0;
    int offset = 0, scrollY = 0, contentHeight = 0;
    bool editorDirty = false, itemDragging = false, building = false, pendingClearClips = false;
    int64_t draggedItem = 0;
    std::vector<Item> rows;
    std::set<int64_t> chosen;
    std::vector<HWND> kanbanLists;
    HWND edit{}, edit2{}, list{}, combo{}, combo2{}, status{}, preview{}, emptyView{};
    std::map<int, std::function<void()>> callbacks;
    int nextControl = 2000;
    HIMAGELIST imageList{};
    HBITMAP panelBitmap{};
    std::vector<HWND> perfLabels;
    void refreshPerformance();
    std::vector<HFONT> fonts;
    HBRUSH backgroundBrush{}, surfaceBrush{};
    std::wstring lastError;
    std::wstring toolResult;
    fs::path toolImage;
    std::vector<ComPtr<IWICBitmapSource>> thumbnails;
    int64_t focusEnd = 0, focusRemaining = 25 * 60;
    bool focusRunning = false;
    std::wstring focusTask;
    int64_t lastClip = 0;
    DWORD ownClipSequence = 0;
    ClipboardCapture clipboardCapture;
    uint64_t clipboardHash = 0;
    HWND lastExternal{};
    std::wstring moodQuery, activeCollection;
    bool captureOcr = true;
    int overlayMode = 0;
    POINT selectionStart{}, selectionEnd{};
    bool selecting = false;
    void init();
    void registerBar();
    void unregisterBar();
    void position();
    void layout();
    void paint();
    void releaseRender();
    void showPanel(int);
    void closePanel();
    void action(int);
    void buildPanel();
    void title(const std::wstring &, const std::wstring & = L"");
    HWND label(const std::wstring &, int, int, int, int, bool = false);
    HWND input(const std::wstring &, int, int, int, int, bool = false);
    HWND button(const std::wstring &, int, int, int, int, std::function<void()>);
    HWND dropdown(const std::vector<std::wstring> &, int, int, int, int);
    HWND itemList(int, int, int, int);
    void fillList(const std::vector<Item> &);
    void notice(const std::wstring &);
    void balloon(const std::wstring &, const std::wstring &);
    void fillMoodboard();
    void pruneClipboardFiles();
    void saveEditor();
    void selectRow();
    void refreshRows();
    void copyItem(const Item &);
    void deleteSelected();
    void importImage(const fs::path &, const std::string & = "");
    void pasteMoodboard();
    void setClipboardCapture(bool enable, bool persist);
    void captureClipboard();
    void startOverlay(int);
    void finishOverlay();
    void tick();
    void settings();
    void setTheme();
    void syncThemeFromDesktop(bool = false);
    void launchJob(std::function<void()>, std::function<void()> = {});
    void completeJobs();
    void pollUsage();
    void publishQuotaPools();
    void refreshConnections();
    void refreshCalendar();
    void calendarComplete();
    void connectLocalCalendar(const fs::path &);
    void connectCalendarFeed(const std::wstring &, const std::wstring &);
    void disconnectCalendar();
    void calendarPanel();
    void calendarSettings();
    void askAI(const std::wstring &);
    void dumpStatus(const fs::path &);
    void snap(int);
    void saveLayout();
    void restoreLayout();
    void media(int);
    void volume(int, bool = false);
    void clipboardToMoodboard();
    void sendToArconte();
    int px(int v) const {
        return MulDiv(v, dpi, 96);
    }
    float dp(int v) const {
        return float(v) * 96 / dpi;
    }
};
extern App *app;
LRESULT CALLBACK barProc(HWND, UINT, WPARAM, LPARAM);
LRESULT CALLBACK panelProc(HWND, UINT, WPARAM, LPARAM);
LRESULT CALLBACK overlayProc(HWND, UINT, WPARAM, LPARAM);
void sampleMetrics(App &, bool);
std::wstring performOcr(const fs::path &);
struct ImageInfo {
    UINT width = 0, height = 0;
    uint64_t bytes = 0;
    std::wstring format;
};
ImageInfo inspectImage(const fs::path &);
void resizeImage(const fs::path &, const fs::path &, int, int, int = 88);
void saveBitmap(HBITMAP, const fs::path &);
HBITMAP loadBitmap(const fs::path &, int = 0, int = 0);
std::vector<unsigned char> imagePixels(const fs::path &, int &, int &);
void createQR(const std::wstring &, const fs::path &);
std::wstring readQR(const fs::path &);
std::vector<std::pair<std::wstring, std::wstring>> audioDevices(bool = false);
void setAudioDevice(const std::wstring &, bool = false);
void setMediaAction(int);
void changeVolume(int, bool);
std::string hubRequestId(const Item &, const std::string &);
bool selfTest();
bool verifyAppbar(const fs::path &);
std::vector<Item> parseCalendarWindow(const std::string &, int64_t, int64_t, size_t = 60);
std::string googleCalendarAccount(const std::wstring &);
int calendarInterval(const std::string &);
int64_t calendarEventEnd(const Item &);
bool calendarAllDay(const Item &);
std::wstring calendarEventTime(const Item &);
std::wstring calendarDay(int64_t);
} // namespace hub
