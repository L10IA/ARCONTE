// ARCONTE DPI QA r2 - native readings for the passive metadata collector.
// Compiled at run time by Windows PowerShell 5.1 (Add-Type): C# 5, ASCII only.
//
// Everything here READS. No input is sent, no window is moved, resized,
// activated, captured or closed, and no other process is changed. The one
// thing changed is the DPI awareness context of the collector's OWN calling
// thread, inside Snapshot, so that GetWindowRect and GetMonitorInfo are not
// virtualized for the caller; it is put back and the restoration is checked.
//
// What Microsoft's reference pages say (read 2026-11-13; links in GUIA.md),
// in our words, and what follows from it here:
// - GetDpiForMonitor is documented as not DPI aware, as unfit for a thread
//   that is per-monitor aware, and as varying with the awareness of the
//   calling application. It is NOT called anywhere in this file.
// - GetScaleFactorForMonitor returns S_OK on success; on failure it still
//   leaves some valid scale factor in the out value so that a program can
//   carry on. So the value is reported as a scale only together with S_OK,
//   and it is asked BEFORE the thread context is changed.
// - GetDpiForWindow depends on the awareness of the WINDOW (96 if unaware,
//   system DPI if system aware, monitor DPI if per-monitor aware), and
//   GetWindowDpiAwarenessContext does not depend on the current thread.
//   Both are recorded as facts about the window, never as the scale.
// - GetWindowRect is virtualized for DPI and may include invisible resize
//   borders; the DWM extended frame bounds are not adjusted for DPI. The
//   two are kept as separate rectangles and are not expected to be equal.
// - IsWindow on a window of another thread can be stale, and handles are
//   recycled: the caller reads everything twice and compares.
//
// A value that could not be obtained is left out and listed in "unknown"
// with the original error; it is never replaced by a default.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace ArconteDpiQa2
{
    public static class Native
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct RECT { public int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT { public int X, Y; }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct MONITORINFOEX
        {
            public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice;
        }

        // Display form of DEVMODEW. Its layout is checked at run time by
        // DevModeLayout before any value read through it is trusted.
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct DEVMODE
        {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
            public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra; public int dmFields;
            public int dmPositionX; public int dmPositionY; public int dmDisplayOrientation; public int dmDisplayFixedOutput;
            public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
            public short dmLogPixels; public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight; public int dmDisplayFlags; public int dmDisplayFrequency;
            public int dmICMMethod; public int dmICMIntent; public int dmMediaType; public int dmDitherType; public int dmReserved1; public int dmReserved2; public int dmPanningWidth; public int dmPanningHeight;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct HIGHCONTRAST { public int cbSize; public int dwFlags; public IntPtr lpszDefaultScheme; }

        [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] private static extern IntPtr GetThreadDpiAwarenessContext();
        [DllImport("user32.dll")] private static extern IntPtr GetWindowDpiAwarenessContext(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] private static extern bool AreDpiAwarenessContextsEqual(IntPtr a, IntPtr b);
        [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern uint GetSystemDpiForProcess(IntPtr process);
        [DllImport("shcore.dll")] private static extern int GetProcessDpiAwareness(IntPtr process, out int awareness);
        [DllImport("shcore.dll")] private static extern int GetScaleFactorForMonitor(IntPtr monitor, out int scale);

        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool IsHungAppWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassNameW(IntPtr hwnd, StringBuilder text, int count);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int count);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool GetMonitorInfoW(IntPtr monitor, ref MONITORINFOEX info);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool EnumDisplaySettingsW(string device, int mode, ref DEVMODE devMode);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool SystemParametersInfoW(uint action, uint param, ref HIGHCONTRAST value, uint winIni);

        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder name, ref uint size);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetExitCodeProcess(IntPtr process, out uint code);

        private static readonly IntPtr[] KnownContexts = { new IntPtr(-1), new IntPtr(-2), new IntPtr(-3), new IntPtr(-4), new IntPtr(-5) };
        private static readonly string[] KnownContextNames = { "unaware", "system", "per-monitor", "per-monitor-v2", "unaware-gdi-scaled" };
        private static readonly string[] AwarenessNames = { "unaware", "system", "per-monitor" };

        private static string Hex(IntPtr value) { return "0x" + value.ToInt64().ToString("X"); }
        private static string HResult(int hr) { return "0x" + hr.ToString("X8"); }

        private static void Unknown(List<object> unknown, string field, string reason)
        {
            var entry = new Dictionary<string, object>();
            entry["field"] = field; entry["reason"] = reason;
            unknown.Add(entry);
        }

        private static Dictionary<string, object> RectDict(int left, int top, int right, int bottom)
        {
            var d = new Dictionary<string, object>();
            d["left"] = left; d["top"] = top; d["right"] = right; d["bottom"] = bottom;
            d["width"] = right - left; d["height"] = bottom - top;
            return d;
        }

        // A DPI_AWARENESS_CONTEXT is named by comparing it with the documented
        // values; one that equals none of them is reported as "unrecognized".
        private static Dictionary<string, object> DescribeContext(IntPtr context)
        {
            var d = new Dictionary<string, object>();
            string name = "unrecognized";
            for (int i = 0; i < KnownContexts.Length; i++)
            {
                if (AreDpiAwarenessContextsEqual(context, KnownContexts[i])) { name = KnownContextNames[i]; break; }
            }
            int awareness = GetAwarenessFromDpiAwarenessContext(context);
            d["context"] = name;
            d["awareness"] = awareness;
            d["awarenessName"] = (awareness >= 0 && awareness < AwarenessNames.Length) ? AwarenessNames[awareness] : "invalid";
            return d;
        }

        // Size and offsets of the DEVMODE declared above, as the runtime that
        // will use it lays it out, against the documented DEVMODEW.
        public static Dictionary<string, object> DevModeLayout()
        {
            var d = new Dictionary<string, object>();
            int size = Marshal.SizeOf(typeof(DEVMODE));
            int bits = Marshal.OffsetOf(typeof(DEVMODE), "dmBitsPerPel").ToInt32();
            int width = Marshal.OffsetOf(typeof(DEVMODE), "dmPelsWidth").ToInt32();
            int height = Marshal.OffsetOf(typeof(DEVMODE), "dmPelsHeight").ToInt32();
            int frequency = Marshal.OffsetOf(typeof(DEVMODE), "dmDisplayFrequency").ToInt32();
            d["size"] = size; d["dmBitsPerPel"] = bits; d["dmPelsWidth"] = width; d["dmPelsHeight"] = height; d["dmDisplayFrequency"] = frequency;
            d["verified"] = size == 220 && bits == 168 && width == 172 && height == 176 && frequency == 184;
            return d;
        }

        // Opens the target process for querying only, and keeps it open: while
        // the handle is held the process id cannot be given to another process.
        public static Dictionary<string, object> OpenTarget(int processId)
        {
            var d = new Dictionary<string, object>();
            IntPtr handle = OpenProcess(0x1000, false, (uint)processId);
            if (handle == IntPtr.Zero) { d["handle"] = 0L; d["error"] = "OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION) failed: Win32 error " + Marshal.GetLastWin32Error(); }
            else d["handle"] = handle.ToInt64();
            return d;
        }

        public static void CloseTarget(long handle) { if (handle != 0) CloseHandle(new IntPtr(handle)); }

        public static Dictionary<string, object> ProcessState(long handleValue)
        {
            var d = new Dictionary<string, object>();
            var unknown = new List<object>();
            d["unknown"] = unknown;
            IntPtr handle = new IntPtr(handleValue);
            uint code;
            if (GetExitCodeProcess(handle, out code)) d["running"] = code == 259;
            else Unknown(unknown, "running", "GetExitCodeProcess failed: Win32 error " + Marshal.GetLastWin32Error());
            long creation, exit, kernel, user;
            if (GetProcessTimes(handle, out creation, out exit, out kernel, out user))
            {
                d["creationFileTime"] = creation;
                d["creationUtc"] = DateTime.FromFileTimeUtc(creation).ToString("o");
            }
            else Unknown(unknown, "creationFileTime", "GetProcessTimes failed: Win32 error " + Marshal.GetLastWin32Error());
            var name = new StringBuilder(32768); uint size = (uint)name.Capacity;
            if (QueryFullProcessImageNameW(handle, 0, name, ref size)) d["imagePath"] = name.ToString();
            else Unknown(unknown, "imagePath", "QueryFullProcessImageNameW failed: Win32 error " + Marshal.GetLastWin32Error());
            try
            {
                int awareness; int hr = GetProcessDpiAwareness(handle, out awareness);
                if (hr == 0)
                {
                    d["dpiAwareness"] = awareness;
                    d["dpiAwarenessName"] = (awareness >= 0 && awareness < AwarenessNames.Length) ? AwarenessNames[awareness] : "invalid";
                }
                else d["dpiAwarenessNote"] = "GetProcessDpiAwareness failed: HRESULT " + HResult(hr);
            }
            catch (Exception e) { d["dpiAwarenessNote"] = "GetProcessDpiAwareness unavailable: " + e.GetType().Name + ": " + e.Message; }
            try
            {
                uint systemDpi = GetSystemDpiForProcess(handle);
                if (systemDpi != 0) d["systemDpi"] = (long)systemDpi; else d["systemDpiNote"] = "GetSystemDpiForProcess returned 0";
            }
            catch (EntryPointNotFoundException e) { d["systemDpiNote"] = "GetSystemDpiForProcess unavailable (Windows 10 1803 or later): " + e.Message; }
            return d;
        }

        // One reading of one window. Called twice by the collector.
        public static Dictionary<string, object> Snapshot(long hwndValue)
        {
            var r = new Dictionary<string, object>();
            var unknown = new List<object>();
            r["unknown"] = unknown;
            IntPtr hwnd = new IntPtr(hwndValue);
            r["handleHex"] = Hex(hwnd);
            bool isWindow = IsWindow(hwnd);
            r["isWindow"] = isWindow;
            if (!isWindow) return r;

            uint pid; uint tid = GetWindowThreadProcessId(hwnd, out pid);
            r["processId"] = (long)pid; r["threadId"] = (long)tid;
            var text = new StringBuilder(256); GetClassNameW(hwnd, text, text.Capacity); r["className"] = text.ToString();
            text = new StringBuilder(1024); GetWindowTextW(hwnd, text, text.Capacity); r["title"] = text.ToString();
            r["visible"] = IsWindowVisible(hwnd);
            r["minimized"] = IsIconic(hwnd);
            r["maximized"] = IsZoomed(hwnd);
            r["notResponding"] = IsHungAppWindow(hwnd);

            // Facts about the window itself.
            try
            {
                uint dpi = GetDpiForWindow(hwnd);
                if (dpi != 0) r["windowDpi"] = (long)dpi; else Unknown(unknown, "windowDpi", "GetDpiForWindow returned 0 (invalid window)");
            }
            catch (EntryPointNotFoundException e) { Unknown(unknown, "windowDpi", "GetDpiForWindow unavailable (Windows 10 1607 or later): " + e.Message); }
            try
            {
                IntPtr context = GetWindowDpiAwarenessContext(hwnd);
                if (context != IntPtr.Zero) r["windowDpiAwareness"] = DescribeContext(context);
                else Unknown(unknown, "windowDpiAwareness", "GetWindowDpiAwarenessContext returned NULL (invalid window)");
            }
            catch (EntryPointNotFoundException e) { Unknown(unknown, "windowDpiAwareness", "GetWindowDpiAwarenessContext unavailable (Windows 10 1607 or later): " + e.Message); }

            // The monitor, and its scale factor, in the thread's own context.
            IntPtr monitor = MonitorFromWindow(hwnd, 0);
            if (monitor == IntPtr.Zero) Unknown(unknown, "monitor", "MonitorFromWindow(MONITOR_DEFAULTTONULL) returned NULL: the window intersects no monitor");
            else
            {
                r["monitorHex"] = Hex(monitor);
                try
                {
                    int scale; int hr = GetScaleFactorForMonitor(monitor, out scale);
                    r["scaleFactorHResult"] = HResult(hr);
                    r["scaleFactorSucceeded"] = hr == 0;
                    r["scaleFactorRawValue"] = scale;
                    if (hr != 0) Unknown(unknown, "scaleFactorPercent", "GetScaleFactorForMonitor failed: HRESULT " + HResult(hr) + "; the value it left (" + scale + ") is not a measurement");
                    else r["scaleFactorPercent"] = scale;
                }
                catch (Exception e) { Unknown(unknown, "scaleFactorPercent", "GetScaleFactorForMonitor unavailable: " + e.GetType().Name + ": " + e.Message); }
            }

            // Not adjusted for DPI, whatever the caller is.
            try
            {
                RECT frame; int hr = DwmGetWindowAttribute(hwnd, 9, out frame, Marshal.SizeOf(typeof(RECT)));
                if (hr == 0) r["dwmFrameBoundsPx"] = RectDict(frame.Left, frame.Top, frame.Right, frame.Bottom);
                else Unknown(unknown, "dwmFrameBoundsPx", "DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS) failed: HRESULT " + HResult(hr));
            }
            catch (Exception e) { Unknown(unknown, "dwmFrameBoundsPx", "DwmGetWindowAttribute unavailable: " + e.GetType().Name + ": " + e.Message); }

            // Rectangles that ARE virtualized for the caller: read with this
            // thread per-monitor aware, then put the thread back.
            var thread = new Dictionary<string, object>();
            r["collectorThread"] = thread;
            thread["usedPerMonitor"] = false; thread["restored"] = false;
            try
            {
                IntPtr before = GetThreadDpiAwarenessContext();
                thread["contextBefore"] = DescribeContext(before);
                IntPtr previous = SetThreadDpiAwarenessContext(KnownContexts[3]);
                if (previous == IntPtr.Zero) previous = SetThreadDpiAwarenessContext(KnownContexts[2]);
                if (previous == IntPtr.Zero) Unknown(unknown, "physicalRectangles", "SetThreadDpiAwarenessContext refused per-monitor awareness for the collector thread");
                else
                {
                    try
                    {
                        IntPtr during = GetThreadDpiAwarenessContext();
                        thread["contextDuring"] = DescribeContext(during);
                        bool perMonitor = AreDpiAwarenessContextsEqual(during, KnownContexts[3]) || AreDpiAwarenessContextsEqual(during, KnownContexts[2]);
                        thread["usedPerMonitor"] = perMonitor;
                        if (!perMonitor) Unknown(unknown, "physicalRectangles", "the collector thread did not report a per-monitor context after it was set");
                        else
                        {
                            RECT rect;
                            if (GetWindowRect(hwnd, out rect)) r["windowRectPx"] = RectDict(rect.Left, rect.Top, rect.Right, rect.Bottom);
                            else Unknown(unknown, "windowRectPx", "GetWindowRect failed: Win32 error " + Marshal.GetLastWin32Error());
                            RECT client; POINT origin = new POINT();
                            if (GetClientRect(hwnd, out client) && ClientToScreen(hwnd, ref origin)) r["clientRectPx"] = RectDict(origin.X, origin.Y, origin.X + client.Right, origin.Y + client.Bottom);
                            else Unknown(unknown, "clientRectPx", "GetClientRect or ClientToScreen failed: Win32 error " + Marshal.GetLastWin32Error());
                            if (monitor != IntPtr.Zero)
                            {
                                var info = new MONITORINFOEX(); info.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
                                if (GetMonitorInfoW(monitor, ref info))
                                {
                                    r["monitorRectPx"] = RectDict(info.rcMonitor.Left, info.rcMonitor.Top, info.rcMonitor.Right, info.rcMonitor.Bottom);
                                    r["workAreaPx"] = RectDict(info.rcWork.Left, info.rcWork.Top, info.rcWork.Right, info.rcWork.Bottom);
                                    r["monitorPrimary"] = (info.dwFlags & 1) != 0;
                                    r["monitorDevice"] = info.szDevice;
                                    var mode = new DEVMODE(); mode.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
                                    if (EnumDisplaySettingsW(info.szDevice, -1, ref mode))
                                    {
                                        var dm = new Dictionary<string, object>();
                                        dm["widthPx"] = mode.dmPelsWidth; dm["heightPx"] = mode.dmPelsHeight; dm["frequencyHz"] = mode.dmDisplayFrequency;
                                        r["displayMode"] = dm;
                                    }
                                    else Unknown(unknown, "displayMode", "EnumDisplaySettingsW(ENUM_CURRENT_SETTINGS) returned false for " + info.szDevice);
                                }
                                else Unknown(unknown, "monitorRectPx", "GetMonitorInfoW failed: Win32 error " + Marshal.GetLastWin32Error());
                            }
                        }
                    }
                    finally { SetThreadDpiAwarenessContext(previous); }
                    IntPtr after = GetThreadDpiAwarenessContext();
                    thread["contextAfter"] = DescribeContext(after);
                    thread["restored"] = AreDpiAwarenessContextsEqual(before, after);
                }
            }
            catch (EntryPointNotFoundException e) { Unknown(unknown, "physicalRectangles", "thread DPI awareness API unavailable (Windows 10 1607 or later): " + e.Message); }
            return r;
        }

        // Read-only system state that bears on how a case is read.
        public static Dictionary<string, object> SystemState()
        {
            var d = new Dictionary<string, object>();
            var contrast = new HIGHCONTRAST(); contrast.cbSize = Marshal.SizeOf(typeof(HIGHCONTRAST));
            if (SystemParametersInfoW(0x0042, (uint)contrast.cbSize, ref contrast, 0)) d["highContrastOn"] = (contrast.dwFlags & 1) != 0;
            else d["highContrastNote"] = "SystemParametersInfo(SPI_GETHIGHCONTRAST) failed: Win32 error " + Marshal.GetLastWin32Error();
            return d;
        }
    }
}
