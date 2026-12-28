#include "hub.hpp"
#include <winhttp.h>
#include <libical/ical.h>
#include <cctype>

namespace hub {
namespace {
constexpr size_t FeedLimit = 4 * 1024 * 1024;
std::string cleanAccount(std::string s) {
    auto begin = s.find_first_not_of(" \t\r\n"), end = s.find_last_not_of(" \t\r\n");
    if (begin == std::string::npos) return {};
    s = s.substr(begin,end-begin+1);
    for (auto &c : s) c = char(std::tolower(static_cast<unsigned char>(c)));
    return s;
}
std::string decodePath(const std::wstring &s) {
    auto value = utf8(s);
    std::string out;
    auto hex = [](char c) { return c >= '0' && c <= '9' ? c-'0' :
        c >= 'a' && c <= 'f' ? c-'a'+10 : c >= 'A' && c <= 'F' ? c-'A'+10 : -1; };
    for (size_t n=0;n<value.size();++n) {
        if (value[n]=='%' && n+2<value.size() && hex(value[n+1])>=0 && hex(value[n+2])>=0) {
            out += char(hex(value[n+1])*16+hex(value[n+2])); n+=2;
        } else out += value[n];
    }
    return out;
}
std::string safeText(const char *s, size_t max=512) {
    if (!s) return {};
    std::string value(s);
    if (value.size()>max) {
        size_t end=max;
        while (end && (static_cast<unsigned char>(value[end])&0xc0)==0x80) --end;
        value.resize(end);
    }
    for (auto &c:value) if (static_cast<unsigned char>(c)<32) c=' ';
    return value;
}
int64_t integer(const std::string &s) { try { return std::stoll(s); } catch (...) { return 0; } }
struct IcalDelete { void operator()(icalcomponent *p) const { if (p) icalcomponent_free(p); } };
struct RecurDelete { void operator()(icalrecur_iterator *p) const { if (p) icalrecur_iterator_free(p); } };
using Ical = std::unique_ptr<icalcomponent,IcalDelete>;
using Recur = std::unique_ptr<icalrecur_iterator,RecurDelete>;
icaltimezone *zoneFor(icalcomponent *root, const char *name) {
    if (!name || !*name) return nullptr;
    if (auto z=icalcomponent_get_timezone(root,name)) return z;
    if (std::string(name)=="UTC" || std::string(name)=="Etc/UTC") return icaltimezone_get_utc_timezone();
    // Read the bundled fallback through a wide Windows path (user folders may contain accents).
    std::string key(name);
    if (key.size()>128 || key.starts_with('/') || key.find("..")!=std::string::npos ||
        !std::all_of(key.begin(),key.end(),[](unsigned char c) { return std::isalnum(c) || c=='/' || c=='_' || c=='-' || c=='+'; })) return nullptr;
    auto path=exeDir()/L"zoneinfo"/wide(key+".ics");
    if (!fs::exists(path)) return nullptr;
    Ical source(icalparser_parse_string(readFile(path,256*1024).c_str()));
    if (!source) return nullptr;
    auto zone=icalcomponent_get_first_component(source.get(),ICAL_VTIMEZONE_COMPONENT);
    if (!zone) return nullptr;
    Ical copy(icalcomponent_new_clone(zone));
    auto id=icalcomponent_get_first_property(copy.get(),ICAL_TZID_PROPERTY);
    if (!id) return nullptr;
    icalproperty_set_tzid(id,name);
    icalcomponent_add_component(root,copy.release());
    return icalcomponent_get_timezone(root,name);
}
icaltimetype inZone(icaltimetype t, icalcomponent *root, icalproperty *p, icaltimezone *fallback) {
    if (t.is_date || t.zone || icaltime_is_null_time(t)) return t;
    if (p) if (auto param=icalproperty_get_first_parameter(p,ICAL_TZID_PARAMETER)) {
        auto name=icalparameter_get_tzid(param);
        auto z=zoneFor(root,name);
        if (!z) throw std::runtime_error("No se reconoce una zona horaria del calendario.");
        t.zone=z; return t;
    }
    t.zone=fallback;
    return t;
}
int64_t epoch(icaltimetype t) {
    if (icaltime_is_null_time(t) || !icaltime_is_valid_time(t)) return 0;
    // A date-only event is a civil date, never shifted by a UTC offset.
    if (t.is_date || !t.zone) {
        tm value{}; value.tm_year=t.year-1900; value.tm_mon=t.month-1; value.tm_mday=t.day;
        value.tm_hour=t.hour; value.tm_min=t.minute; value.tm_sec=t.second; value.tm_isdst=-1;
        return _mktime64(&value);
    }
    return icaltime_as_timet_with_zone(t,t.zone);
}
std::string instanceKey(icaltimetype t) {
    return (t.is_date ? "date:" : "time:")+std::to_string(epoch(t));
}
bool cancelled(icalcomponent *c) { return icalcomponent_get_status(c)==ICAL_STATUS_CANCELLED; }
struct NetHandle {
    HINTERNET h{};
    ~NetHandle() { if (h) WinHttpCloseHandle(h); }
    operator HINTERNET() const { return h; }
};
struct FeedResponse { bool unchanged=false; std::string body,etag,modified; };
FeedResponse fetchFeed(const std::wstring &url, const std::string &etag, const std::string &modified,
                       const std::atomic<bool> &closing) {
    // Account validation also pins the HTTPS origin, port, path and credential format.
    googleCalendarAccount(url);
    URL_COMPONENTS u{sizeof(u)};
    u.dwHostNameLength=u.dwUrlPathLength=DWORD(-1);
    if (!WinHttpCrackUrl(url.c_str(),0,0,&u)) throw std::runtime_error("El enlace de Calendar no es válido.");
    std::wstring path(u.lpszUrlPath,u.dwUrlPathLength);
    NetHandle session{WinHttpOpen(L"ArconteBar/1.0 Calendar",WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,nullptr,nullptr,0)};
    if (!session.h) throw std::runtime_error("No se pudo iniciar la conexión con Calendar.");
    WinHttpSetTimeouts(session,4000,5000,7000,8000);
    NetHandle connection{WinHttpConnect(session,L"calendar.google.com",INTERNET_DEFAULT_HTTPS_PORT,0)};
    NetHandle request{WinHttpOpenRequest(connection,L"GET",path.c_str(),nullptr,WINHTTP_NO_REFERER,
                                          WINHTTP_DEFAULT_ACCEPT_TYPES,WINHTTP_FLAG_SECURE)};
    if (!request.h) throw std::runtime_error("No se pudo iniciar la consulta de Calendar.");
    DWORD redirect=WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
    if (!WinHttpSetOption(request,WINHTTP_OPTION_REDIRECT_POLICY,&redirect,sizeof(redirect)))
        throw std::runtime_error("No se pudo fijar la política segura de red para Calendar.");
    std::wstring headers=L"Accept: text/calendar\r\n";
    auto headerSafe=[](const std::string &s) { return s.size()<512 && s.find_first_of("\r\n")==std::string::npos; };
    if (!etag.empty() && headerSafe(etag)) headers+=L"If-None-Match: "+wide(etag)+L"\r\n";
    if (!modified.empty() && headerSafe(modified)) headers+=L"If-Modified-Since: "+wide(modified)+L"\r\n";
    if (!WinHttpSendRequest(request,headers.c_str(),DWORD(-1),nullptr,0,0,0) ||
        !WinHttpReceiveResponse(request,nullptr))
        throw std::runtime_error("Sin conexión. Se conserva la última agenda guardada.");
    DWORD code=0, length=sizeof(code);
    WinHttpQueryHeaders(request,WINHTTP_QUERY_STATUS_CODE|WINHTTP_QUERY_FLAG_NUMBER,nullptr,&code,&length,nullptr);
    if (code==401 || code==403 || code==404 || code==410)
        throw std::runtime_error("El enlace privado expiró o fue revocado. Vuelve a conectarlo en Ajustes > Google.");
    if (code==429 || code>=500) throw std::runtime_error("Google no está disponible. Se reintentará automáticamente.");
    if (code!=200 && code!=304) throw std::runtime_error("Google no devolvió un calendario válido.");
    auto header=[&](DWORD kind) {
        wchar_t buffer[512]{}; DWORD bytes=sizeof(buffer);
        return WinHttpQueryHeaders(request,kind,nullptr,buffer,&bytes,nullptr) ? utf8(buffer) : std::string{};
    };
    FeedResponse result; result.unchanged=code==304;
    result.etag=header(WINHTTP_QUERY_ETAG); result.modified=header(WINHTTP_QUERY_LAST_MODIFIED);
    if (result.unchanged) return result;
    char buffer[16384]; DWORD got=0; ULONGLONG deadline=GetTickCount64()+20000;
    for (;;) {
        if (closing || GetTickCount64()>deadline) throw std::runtime_error("La consulta de Calendar se canceló o tardó demasiado.");
        if (!WinHttpReadData(request,buffer,sizeof(buffer),&got))
            throw std::runtime_error("La descarga se interrumpió. Se conserva la última agenda guardada.");
        if (!got) break;
        if (result.body.size()+got>FeedLimit) throw std::runtime_error("Este calendario supera el límite de 4 MB de la barra.");
        result.body.append(buffer,got);
    }
    return result;
}
} // namespace

std::string googleCalendarAccount(const std::wstring &url) {
    auto invalid=[] { throw std::runtime_error("Usa la dirección secreta iCal del calendario indicado, desde Configuración > Integrar calendario."); };
    if (url.size()>2048 || url.find_first_of(L"\r\n\t ")!=std::wstring::npos) invalid();
    URL_COMPONENTS u{sizeof(u)};
    u.dwHostNameLength=u.dwUrlPathLength=u.dwExtraInfoLength=u.dwUserNameLength=u.dwPasswordLength=DWORD(-1);
    if (!WinHttpCrackUrl(url.c_str(),0,0,&u) || u.nScheme!=INTERNET_SCHEME_HTTPS || u.nPort!=443 ||
        lower(std::wstring(u.lpszHostName,u.dwHostNameLength))!=L"calendar.google.com" ||
        u.dwUserNameLength || u.dwPasswordLength || u.dwExtraInfoLength) invalid();
    std::wstring path(u.lpszUrlPath,u.dwUrlPathLength), prefix=L"/calendar/ical/";
    if (!path.starts_with(prefix) || !path.ends_with(L"/basic.ics")) invalid();
    auto slash=path.find(L'/',prefix.size());
    if (slash==std::wstring::npos) invalid();
    auto privatePart=path.substr(slash+1,path.size()-slash-1-10);
    if (!privatePart.starts_with(L"private-") || privatePart.size()!=40 ||
        !std::all_of(privatePart.begin()+8,privatePart.end(),[](wchar_t c) { return iswxdigit(c)!=0; })) invalid();
    auto account=cleanAccount(decodePath(path.substr(prefix.size(),slash-prefix.size())));
    if (account.empty() || account.find('@')==std::string::npos || account.find_first_of("/\\?# \r\n")!=std::string::npos) invalid();
    return account;
}
int calendarInterval(const std::string &value) {
    auto n=integer(value); return n==300 || n==600 || n==900 ? int(n) : 300;
}
std::vector<Item> parseCalendarWindow(const std::string &raw, int64_t from, int64_t until, size_t limit) {
    static std::mutex parserMutex;
    std::lock_guard lock(parserMutex);
    if (raw.size()>FeedLimit || raw.find("BEGIN:VCALENDAR")==std::string::npos ||
        raw.find("END:VCALENDAR")==std::string::npos || raw.find('\0')!=std::string::npos || until<=from)
        throw std::runtime_error("La respuesta no contiene un calendario completo.");
    struct Cleanup { ~Cleanup() { icaltimezone_free_builtin_timezones(); icalmemory_free_ring(); } } cleanup;
    Ical root(icalparser_parse_string(raw.c_str()));
    if (!root || icalcomponent_isa(root.get())!=ICAL_VCALENDAR_COMPONENT || icalcomponent_count_errors(root.get()))
        throw std::runtime_error("No se pudo interpretar el calendario de Google.");
    icaltimezone *fallback=nullptr;
    for (auto p=icalcomponent_get_first_property(root.get(),ICAL_X_PROPERTY);p;
         p=icalcomponent_get_next_property(root.get(),ICAL_X_PROPERTY))
        if (std::string(icalproperty_get_x_name(p))=="X-WR-TIMEZONE") {
            fallback=zoneFor(root.get(),icalproperty_get_x(p));
            if (!fallback) throw std::runtime_error("La zona horaria del calendario no está disponible.");
        }
    std::vector<icalcomponent *> components;
    std::map<std::string,std::set<std::string>> overrides;
    for (auto c=icalcomponent_get_first_component(root.get(),ICAL_VEVENT_COMPONENT);c;
         c=icalcomponent_get_next_component(root.get(),ICAL_VEVENT_COMPONENT)) {
        if (components.size()>=20000) throw std::runtime_error("El calendario tiene demasiados eventos para la vista compacta.");
        components.push_back(c);
        if (auto p=icalcomponent_get_first_property(c,ICAL_RECURRENCEID_PROPERTY)) {
            if (auto range=icalproperty_get_first_parameter(p,ICAL_RANGE_PARAMETER))
                if (icalparameter_get_range(range)==ICAL_RANGE_THISANDFUTURE)
                    throw std::runtime_error("Esta serie usa una excepción no compatible. Consúltala en Google Calendar.");
            auto id=inZone(icalproperty_get_recurrenceid(p),root.get(),p,fallback);
            overrides[safeText(icalcomponent_get_uid(c))].insert(instanceKey(id));
        }
    }
    std::vector<Item> out; limit=std::clamp<size_t>(limit,1,60); out.reserve(limit+1);
    size_t iterations=0; ULONGLONG deadline=GetTickCount64()+2500;
    auto checkBudget=[&] {
        if (++iterations>100000 || ((iterations&63)==0 && GetTickCount64()>deadline))
            throw std::runtime_error("El calendario requiere demasiadas repeticiones. Se conserva la agenda anterior.");
    };
    for (auto c:components) {
        checkBudget();
        if (cancelled(c)) continue;
        auto startProp=icalcomponent_get_first_property(c,ICAL_DTSTART_PROPERTY);
        if (!startProp) continue;
        auto start=inZone(icalcomponent_get_dtstart(c),root.get(),startProp,fallback);
        auto endProp=icalcomponent_get_first_property(c,ICAL_DTEND_PROPERTY);
        auto end=inZone(icalcomponent_get_dtend(c),root.get(),endProp,fallback);
        if (icaltime_is_null_time(start)) continue;
        auto duration=icaltime_subtract(end,start);
        if (icaltime_is_null_time(end)) duration=icaldurationtype_from_int(start.is_date ? 86400 : 0);
        auto uid=safeText(icalcomponent_get_uid(c));
        bool detached=icalcomponent_get_first_property(c,ICAL_RECURRENCEID_PROPERTY)!=nullptr;
        std::set<std::string> seen;
        auto add=[&](icaltimetype occurrence, std::optional<icaldurationtype> custom=std::nullopt) {
            checkBudget(); occurrence=inZone(occurrence,root.get(),nullptr,start.zone ? const_cast<icaltimezone*>(start.zone) : fallback);
            auto key=instanceKey(occurrence);
            if (!detached && overrides[uid].count(key)) return;
            int64_t begin=epoch(occurrence), finish=epoch(icaltime_add(occurrence,custom.value_or(duration)));
            if (begin>=until || (finish>begin ? finish<=from : begin<from) || !begin) return;
            if (seen.count(key)) return;
            if (icalproperty_recurrence_is_excluded(c,&start,&occurrence)) return;
            seen.insert(key);
            Item item; item.kind="event"; item.due=begin;
            item.title=safeText(icalcomponent_get_summary(c)); if (item.title.empty()) item.title="Sin título";
            item.collection=safeText(icalcomponent_get_location(c),240);
            auto url=icalcomponent_get_first_property(c,ICAL_URL_PROPERTY);
            if (url) { auto value=safeText(icalproperty_get_url(url),2048);
                if (value.starts_with("https://")) item.source=value; }
            item.path=json{{"end",std::max(begin,finish)},{"allDay",bool(start.is_date)},
                           {"uid",uid},{"instance",key}}.dump();
            out.push_back(std::move(item));
            std::stable_sort(out.begin(),out.end(),[](const Item &a,const Item &b) { return a.due<b.due; });
            if (out.size()>limit) out.pop_back();
        };
        add(start);
        if (detached) continue;
        std::vector<icalproperty *> rules,dates;
        for (auto p=icalcomponent_get_first_property(c,ICAL_RRULE_PROPERTY);p;p=icalcomponent_get_next_property(c,ICAL_RRULE_PROPERTY)) rules.push_back(p);
        for (auto p=icalcomponent_get_first_property(c,ICAL_RDATE_PROPERTY);p;p=icalcomponent_get_next_property(c,ICAL_RDATE_PROPERTY)) dates.push_back(p);
        for (auto p:rules) {
            auto rule=icalproperty_get_rrule(p);
            Recur iterator(icalrecur_iterator_new(rule,start));
            if (!iterator) throw std::runtime_error("No se pudo interpretar una repetición del calendario.");
            int64_t earliest=from-std::max<int64_t>(0,icaldurationtype_as_int(duration))-86400;
            if (!rule.count && earliest>epoch(start)) {
                auto seek=icaltime_from_timet_with_zone(earliest,0,start.zone);
                icalrecur_iterator_set_start(iterator.get(),seek);
            }
            for (;;) {
                checkBudget(); auto occurrence=icalrecur_iterator_next(iterator.get());
                if (icaltime_is_null_time(occurrence) || epoch(occurrence)>=until) break;
                add(occurrence);
            }
        }
        for (auto p:dates) {
            auto date=icalproperty_get_rdate(p);
            auto t=icaltime_is_null_time(date.time) ? date.period.start : date.time;
            t=inZone(t,root.get(),p,fallback);
            if (!icaltime_is_null_time(date.period.start)) {
                auto d=icaltime_is_null_time(date.period.end) ? date.period.duration : icaltime_subtract(date.period.end,date.period.start);
                add(t,d);
            } else add(t);
        }
    }
    return out;
}
int64_t calendarEventEnd(const Item &i) {
    auto m=json::parse(i.path,nullptr,false);
    return m.is_object() && m.contains("end") && m["end"].is_number_integer() ? m["end"].get<int64_t>() : i.due;
}
bool calendarAllDay(const Item &i) {
    auto m=json::parse(i.path,nullptr,false); return m.is_object() && m.value("allDay",false);
}
std::wstring calendarDay(int64_t when) {
    time_t t=when, current=now(); tm d{},today{}; localtime_s(&d,&t); localtime_s(&today,&current);
    if (d.tm_year==today.tm_year && d.tm_yday==today.tm_yday) return L"Hoy";
    const wchar_t *days[]={L"Domingo",L"Lunes",L"Martes",L"Miércoles",L"Jueves",L"Viernes",L"Sábado"};
    const wchar_t *months[]={L"ene",L"feb",L"mar",L"abr",L"may",L"jun",L"jul",L"ago",L"sep",L"oct",L"nov",L"dic"};
    if (english()) return std::wstring(days[d.tm_wday])+L", "+months[d.tm_mon]+L" "+std::to_wstring(d.tm_mday);
    return std::wstring(days[d.tm_wday])+L", "+std::to_wstring(d.tm_mday)+L" "+months[d.tm_mon];
}
std::wstring calendarEventTime(const Item &i) {
    auto finish=calendarEventEnd(i);
    if (calendarAllDay(i)) return L"Todo el día"+(finish-i.due>86400 ? L" · hasta "+calendarDay(finish-1) : L"");
    auto time=[](int64_t value) { tm t{}; time_t v=value; localtime_s(&t,&v); wchar_t s[12]{}; wcsftime(s,12,L"%H:%M",&t); return std::wstring(s); };
    auto s=time(i.due);
    if (finish>i.due) s+=L" – "+time(finish);
    if (i.due<=now() && finish>now()) s=L"En curso · "+s;
    return s;
}

void App::connectLocalCalendar(const fs::path &path) {
    std::error_code ec;
    auto rawPath = path.wstring();
    if (path.empty() || !path.is_absolute() || rawPath.starts_with(L"\\\\") || rawPath.starts_with(L"//") ||
        !fs::exists(path, ec) || fs::is_symlink(path, ec) || !fs::is_regular_file(path, ec))
        throw std::runtime_error("Elige un archivo .ics local válido.");
    auto bytes = fs::file_size(path, ec);
    if (ec || bytes == 0 || bytes > FeedLimit)
        throw std::runtime_error("El archivo .ics está vacío o supera el límite de 4 MB.");
    auto raw = readFile(path, FeedLimit);
    auto events = parseCalendarWindow(raw, now(), now() + 30LL * 86400);
    {
        std::lock_guard lock(calendarMutex);
        ++calendarGeneration;
        store.settingSet("local_ics_path", utf8(rawPath));
        for (auto key : {"google_ics", "google_refresh", "google_account", "google_client_id",
                         "google_client_secret", "google_expected_account", "calendar_etag",
                         "calendar_modified", "calendar_error"})
            store.settingSet(key, "");
        store.settingSet("calendar_enabled", "1");
        store.settingSet("calendar_updated", std::to_string(now()));
        store.settingSet("calendar_parsed", std::to_string(now()));
        store.settingSet("calendar_last_bytes", std::to_string(raw.size()));
        store.replaceKind("event", events);
        calendarLastAttempt = now();
        calendarNext = calendarLastAttempt + calendarInterval(store.setting("calendar_interval", "300"));
    }
}
void App::connectCalendarFeed(const std::wstring &value, const std::wstring &email) {
    auto account=googleCalendarAccount(value), expected=cleanAccount(utf8(email));
    if (expected.empty() || account!=expected)
        throw std::runtime_error("El enlace pertenece a otro calendario. Usa el enlace de la cuenta indicada.");
    {
        std::lock_guard lock(calendarMutex);
        ++calendarGeneration;
        store.settingSet("local_ics_path", "");
        store.settingSet("google_expected_account",expected);
        store.settingSet("google_ics",protect(utf8(value)));
        store.settingSet("google_refresh","");
        store.settingSet("google_account","");
        for (auto key:{"calendar_updated","calendar_parsed","calendar_error","calendar_etag","calendar_modified"}) store.settingSet(key,"");
        store.settingSet("calendar_enabled","1");
        store.replaceKind("event",{});
        calendarLastAttempt=0; calendarNext=0;
    }
    refreshCalendar();
}
void App::disconnectCalendar() {
    std::lock_guard lock(calendarMutex);
    ++calendarGeneration;
    calendarWorker.request_stop();
    for (auto key:{"local_ics_path","google_ics","google_refresh","google_account","google_client_id",
                   "google_client_secret","google_expected_account","calendar_updated","calendar_parsed",
                   "calendar_error","calendar_etag","calendar_modified","calendar_last_bytes"}) store.settingSet(key,"");
    store.replaceKind("event",{});
    calendarNext=0; calendarLastAttempt=0;
}
void App::refreshCalendar() {
    auto localIcs = store.setting("local_ics_path");
    if (closing || calendarBusy || (localIcs.empty() && store.setting("google_ics").empty() && store.setting("google_refresh").empty())) return;
    auto moment=now();
    if (moment-calendarLastAttempt<15) return;
    calendarLastAttempt=moment;
    calendarNext=moment+calendarInterval(store.setting("calendar_interval","300"));
    if (calendarWorker.joinable()) calendarWorker.join();
    unsigned generation;
    std::string encrypted,expected,etag,modified,oauthRefresh;
    {
        std::lock_guard lock(calendarMutex);
        generation=calendarGeneration; localIcs=store.setting("local_ics_path");
        encrypted=store.setting("google_ics");
        expected=store.setting("google_expected_account");
        oauthRefresh=store.setting("google_refresh");
        // A full parse every day advances the bounded 30-day cache even when the feed is unchanged.
        if (moment-integer(store.setting("calendar_parsed"))<86400) {
            etag=store.setting("calendar_etag"); modified=store.setting("calendar_modified");
        }
    }
    calendarBusy=true;
    calendarWorker=std::jthread([this,generation,localIcs=std::move(localIcs),encrypted=std::move(encrypted),expected=std::move(expected),etag=std::move(etag),modified=std::move(modified),oauthRefresh=std::move(oauthRefresh)] {
        try {
            FeedResponse result; std::vector<Item> events; std::string account;
            size_t bytes=0;
            if (!localIcs.empty()) {
                fs::path localPath(wide(localIcs));
                std::error_code ec;
                if (!localPath.is_absolute() || !fs::exists(localPath, ec) || fs::is_symlink(localPath, ec) || !fs::is_regular_file(localPath, ec))
                    throw std::runtime_error("No se encontró el archivo .ics local configurado.");
                auto raw = readFile(localPath, FeedLimit);
                if (raw.empty()) throw std::runtime_error("No se pudo leer el archivo .ics local.");
                bytes = raw.size();
                events = parseCalendarWindow(raw, now(), now() + 30LL * 86400);
            } else if (!oauthRefresh.empty()) {
                throw std::runtime_error("Google OAuth está deshabilitado en 1.0. Usa un archivo .ics local o borra credenciales.");
            } else {
                auto value=unprotect(encrypted);
                struct Wipe { std::string &s; ~Wipe() { if (!s.empty()) SecureZeroMemory(s.data(),s.size()); } } wipe{value};
                account=googleCalendarAccount(wide(value));
                if (account!=expected) throw std::runtime_error("El calendario no coincide con la cuenta indicada. Vuelve a conectarlo.");
                result=fetchFeed(wide(value),etag,modified,closing); bytes=result.body.size();
                if (!result.unchanged) events=parseCalendarWindow(result.body,now(),now()+30LL*86400);
            }
            std::lock_guard lock(calendarMutex);
            if (closing || generation!=calendarGeneration) { PostMessageW(bar,WM_CALENDAR_DONE,0,0); return; }
            if (!result.unchanged) {
                store.replaceKind("event",events);
                store.settingSet("calendar_parsed",std::to_string(now()));
                store.settingSet("calendar_etag",result.etag); store.settingSet("calendar_modified",result.modified);
            }
            if (!account.empty()) store.settingSet("google_account",account);
            store.settingSet("calendar_updated",std::to_string(now()));
            store.settingSet("calendar_last_bytes",std::to_string(bytes));
            store.settingSet("calendar_error","");
        } catch (const std::exception &e) {
            std::lock_guard lock(calendarMutex);
            if (!closing && generation==calendarGeneration) store.settingSet("calendar_error",e.what());
        } catch (...) {
            std::lock_guard lock(calendarMutex);
            if (!closing && generation==calendarGeneration) store.settingSet("calendar_error","No se pudo actualizar la agenda. Se conserva la anterior.");
        }
        PostMessageW(bar,WM_CALENDAR_DONE,0,0);
    });
    if (panel && page==Calendar) buildPanel();
}
void App::calendarComplete() {
    if (calendarWorker.joinable()) calendarWorker.join();
    calendarBusy=false;
    if (panel && (page==Calendar || (page==Settings && offset==1))) buildPanel();
}
void App::calendarPanel() {
    RECT rect{}; GetClientRect(panel,&rect);
    int W=int(dp(rect.right)),H=int(dp(rect.bottom)),cw=W-44,bottom=H-56;
    auto localIcs = store.setting("local_ics_path");
    auto account=store.setting("google_account"), expected=store.setting("google_expected_account");
    bool hasLocal = !localIcs.empty(), hasFeed = !store.setting("google_ics").empty(), hasLegacyOAuth = !store.setting("google_refresh").empty();
    bool configured = hasLocal || hasFeed, paused=store.setting("calendar_enabled","1")!="1";
    std::wstring sub = hasLocal ? L"Archivo .ics local · " + fs::path(wide(localIcs)).filename().wstring()
                     : hasFeed ? wide(account.empty() ? expected : account) + L" · enlace .ics"
                     : hasLegacyOAuth ? L"OAuth deshabilitado · usa .ics local"
                                      : L"Calendario local (.ics)";
    title(L"Agenda", sub);
    auto updated=integer(store.setting("calendar_updated")); auto error=store.setting("calendar_error");
    std::wstring freshness=calendarBusy ? L"Actualizando…" : paused ? L"Actualización pausada" :
        !error.empty() ? L"Sin actualizar · se conserva la última agenda" : updated ? L"Actualizado · "+stamp(updated) : L"Sin archivo .ics cargado";
    style(label(freshness,22,88,cw-92,22),Muted);
    style(button(L"Ajustes",W-104,82,82,32,[this] { showPanel(Settings); offset=1; buildPanel(); }),Ghost);
    auto events=store.list("event","",60);
    std::erase_if(events,[](const Item &i) { auto end=calendarEventEnd(i); return (end>i.due ? end<=now() : i.due<now()) || i.due>=now()+30LL*86400; });
    if (events.empty()) {
        auto message=!configured ? L"Tu agenda .ics, aquí" : !error.empty() ? L"No se pudo actualizar" :
                     calendarBusy ? L"Leyendo tu calendario" : updated ? L"Sin próximos eventos" : L"Agenda pendiente";
        auto hint=!configured ? L"Importa un archivo .ics en Ajustes > Agenda" : !error.empty() ? L"Revisa tu fuente .ics en Ajustes > Agenda" :
                  updated ? L"No hay eventos en los próximos 30 días" : L"Los eventos aparecerán aquí al cargar el .ics";
        emptyState(message,hint,Calendar,22,150,cw,260);
    } else {
        int pageSize=std::clamp((bottom-170)/88,1,4);
        offset=std::clamp(offset,0,((int(events.size())-1)/pageSize)*pageSize);
        int last=std::min(offset+pageSize,int(events.size()));
        for (int n=offset;n<last;++n) {
            const auto &event=events[n]; int y=124+(n-offset)*88;
            style(label(calendarDay(event.due),22,y,cw,20),Muted);
            auto detail=calendarEventTime(event);
            if (!event.collection.empty()) detail+=L" · "+wide(event.collection);
            auto item=button(wide(event.title)+L"\n"+detail,22,y+22,cw,60,[event,account,hasFeed] {
                if (!event.source.empty()) { open(wide(event.source)); return; }
                if (hasFeed) {
                    time_t value=event.due; tm d{}; localtime_s(&d,&value);
                    open(L"https://calendar.google.com/calendar/r/day/"+std::to_wstring(d.tm_year+1900)+L"/"+
                         std::to_wstring(d.tm_mon+1)+L"/"+std::to_wstring(d.tm_mday)+L"?authuser="+urlEncode(wide(account)));
                }
            });
            style(item,EventRow);
        }
        style(label(std::to_wstring(offset+1)+L"–"+std::to_wstring(last)+L" de "+std::to_wstring(events.size())+
                    L" · próximos 30 días",22,bottom-48,cw-120,26),Muted);
        if (offset>0) style(button(L"←",W-124,bottom-48,44,30,[this,pageSize] { offset-=pageSize; buildPanel(); }),Ghost);
        if (last<int(events.size())) style(button(L"→",W-70,bottom-48,44,30,[this,pageSize] { offset+=pageSize; buildPanel(); }),Ghost);
    }
    auto refresh=button(calendarBusy ? L"Actualizando…" : L"Actualizar",22,bottom,cw/2-6,36,[this] { refreshCalendar(); });
    EnableWindow(refresh,configured && !calendarBusy);
    if (hasFeed) {
        style(button(L"Abrir Google Calendar",28+cw/2,bottom,cw/2-6,36,[account,expected] {
            open(L"https://calendar.google.com/calendar/?authuser="+urlEncode(wide(account.empty()?expected:account)));
        }),Primary);
    } else {
        style(button(hasLocal ? L"Cambiar archivo .ics" : L"Elegir archivo .ics…",28+cw/2,bottom,cw/2-6,36,[this] {
            auto file = pickFile(panel, false, L"Calendario iCalendar (*.ics)\0*.ics\0", L"ics");
            if (!file.empty()) {
                connectLocalCalendar(file);
                buildPanel();
                notice(L"Calendario .ics cargado");
            }
        }),Primary);
    }
}
void App::calendarSettings() {
    RECT rect{}; GetClientRect(panel,&rect); int cw=int(dp(rect.right))-44;
    auto localIcs = store.setting("local_ics_path");
    auto account=store.setting("google_account"),expected=store.setting("google_expected_account");
    bool hasLocal = !localIcs.empty(), hasFeed = !store.setting("google_ics").empty();
    bool hasLegacyOAuth = !store.setting("google_refresh").empty() || !store.setting("google_client_secret").empty() || !store.setting("google_client_id").empty();
    bool configured = hasLocal || hasFeed, paused=store.setting("calendar_enabled","1")!="1";
    auto error=store.setting("calendar_error"); auto updated=integer(store.setting("calendar_updated"));
    style(label(L"Agenda (.ics local)",22,145,cw,26),Section);
    std::wstring state = calendarBusy ? L"Leyendo tu calendario…"
        : !error.empty() ? L"La fuente necesita atención"
        : hasLocal ? L"Activo · archivo local: " + fs::path(wide(localIcs)).filename().wstring() + (paused ? L" (pausado)" : L" (solo lectura)")
        : hasFeed ? L"Activo · enlace .ics: " + wide(account.empty() ? expected : account) + (paused ? L" (pausado)" : L" (solo lectura)")
        : hasLegacyOAuth ? L"Credenciales OAuth previas detectadas · OAuth deshabilitado en 1.0"
                         : L"Sin calendario · listo para cargar un archivo .ics local";
    label(state,22,178,cw,24);
    style(label(updated ? L"Última lectura: "+stamp(updated) : L"Próximos 30 días en tu equipo, sin modificar eventos.",22,208,cw,24),Muted);
    if (calendarAdvanced) {
        label(L"Cuenta asociada al enlace .ics",22,250,240,24);
        HWND email=input(wide(expected),272,244,cw-250,34); edit2=email;
        SendMessageW(email,EM_SETCUEBANNER,TRUE,(LPARAM)L"usuario@example.com");
        EnableWindow(email,!calendarBusy);
        label(L"Dirección secreta .ics (solo HTTPS)",22,296,cw,24);
        HWND url=input(L"",22,328,cw,36); edit=url;
        SendMessageW(url,EM_SETPASSWORDCHAR,L'●',0);
        SendMessageW(url,EM_SETCUEBANNER,TRUE,(LPARAM)L"https://calendar.google.com/calendar/ical/.../basic.ics");
        style(button(L"Conectar enlace .ics",22,380,cw,38,[this,email,url] {
            auto value=windowText(url); auto target=windowText(email);
            connectCalendarFeed(value,target); SecureZeroMemory(value.data(),value.size()*sizeof(wchar_t));
            calendarAdvanced=false; buildPanel();
        }),Primary);
        style(button(L"← Volver a .ics local",22,434,cw,34,[this] { calendarAdvanced=false; buildPanel(); }),Ghost);
    } else {
        auto chooseLocal = button(hasLocal ? L"Cambiar archivo .ics local…" : L"Elegir archivo .ics local…", 22, 248, cw, 40, [this] {
            auto file = pickFile(panel, false, L"Calendario iCalendar (*.ics)\0*.ics\0", L"ics");
            if (!file.empty()) {
                connectLocalCalendar(file);
                buildPanel();
                notice(L"Calendario .ics cargado");
            }
        });
        style(chooseLocal, Primary); EnableWindow(chooseLocal, !calendarBusy);
        auto useFeed = button(L"Usar enlace privado .ics (opcional)", 22, 300, cw, 32, [this] {
            calendarAdvanced = true; buildPanel();
        });
        style(useFeed, Ghost); EnableWindow(useFeed, !calendarBusy);
        style(label(L"Google OAuth: en preparación (deshabilitado en 1.0)", 22, 352, cw, 22), Section);
        style(label(L"La agenda .ics local está activa. OAuth requiere verificación de cuenta, calendario y revocación.", 22, 380, cw, 38), Muted);
        label(L"Actualización automática",22,434,220,24);
        auto frequency=dropdown({L"Cada 5 minutos",L"Cada 10 minutos",L"Cada 15 minutos"},252,428,cw-230,34);
        int interval=calendarInterval(store.setting("calendar_interval","300"));
        SendMessageW(frequency,CB_SETCURSEL,interval==600 ? 1 : interval==900 ? 2 : 0,0);
        callbacks[GetDlgCtrlID(frequency)]=[this,frequency] {
            int index=int(SendMessageW(frequency,CB_GETCURSEL,0,0));
            store.settingSet("calendar_interval",std::to_string(index==1 ? 600 : index==2 ? 900 : 300));
            calendarNext=now()+calendarInterval(store.setting("calendar_interval"));
        };
        auto pause=button(paused ? L"Reanudar" : L"Pausar",22,482,(cw-12)/2,36,[this,paused] {
            store.settingSet("calendar_enabled",paused ? "1" : "0");
            if (paused) { calendarNext=0; refreshCalendar(); } buildPanel();
        }); EnableWindow(pause,configured);
        auto refresh=button(L"Actualizar ahora",34+(cw-12)/2,482,(cw-12)/2,36,[this] { refreshCalendar(); buildPanel(); });
        EnableWindow(refresh,configured && !calendarBusy);
        auto disconnect=button(L"Desconectar y borrar credenciales",22,530,cw,38,[this] {
            disconnectCalendar();
            buildPanel();
            notice(L"Agenda desconectada y credenciales DPAPI borradas");
        });
        EnableWindow(disconnect,configured || hasLegacyOAuth);
    }
    auto foot=error.empty() ? L"Caché local de hasta 60 eventos · sin navegador en segundo plano." : wide(error);
    auto split=foot.rfind(L' ',std::min<size_t>(foot.size(),80));
    if (foot.size()>80 && split!=std::wstring::npos) {
        style(label(foot.substr(0,split),22,590,cw,24),Muted); style(label(foot.substr(split+1),22,616,cw,24),Muted);
    } else { style(label(foot,22,590,cw,24),Muted); style(label(L"La lectura de .ics solo consulta eventos; nunca los modifica.",22,616,cw,24),Muted); }
}
} // namespace hub
