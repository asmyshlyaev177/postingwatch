# Prints, as one JSON line, the work area of every monitor and of the one showing the console a
# process runs in, null when no window shows that console. terminal-monitor.ts runs it, on Windows only.
param([Parameter(Mandatory = $true)][int]$ProcessId)
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ConsoleMonitor {
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct MONITORINFOEX {
    public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFOEX info);
  delegate bool MonitorEnumProc(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorEnumProc proc, IntPtr data);
  const uint GA_ROOTOWNER = 3;
  const uint MONITOR_DEFAULTTONULL = 0;

  static string DescribeWorkArea(IntPtr monitor) {
    MONITORINFOEX info = new MONITORINFOEX();
    info.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
    if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info)) return null;
    RECT work = info.rcWork;
    return "{\"device\":\"" + info.szDevice.Replace("\\", "\\\\") + "\",\"x\":" + work.Left + ",\"y\":" + work.Top +
      ",\"width\":" + (work.Right - work.Left) + ",\"height\":" + (work.Bottom - work.Top) + "}";
  }

  static string FindConsoleMonitor(uint pid) {
    // A process holds one console at a time, so this one lets go of its own to look at the target's.
    FreeConsole();
    if (!AttachConsole(pid)) return null;
    IntPtr console = GetConsoleWindow();
    FreeConsole();
    if (console == IntPtr.Zero) return null;
    // Under Windows Terminal the console window is a hidden pseudo window owned by the terminal's own.
    IntPtr owner = GetAncestor(console, GA_ROOTOWNER);
    return DescribeWorkArea(MonitorFromWindow(owner == IntPtr.Zero ? console : owner, MONITOR_DEFAULTTONULL));
  }

  public static string Find(uint pid) {
    List<string> screens = new List<string>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (monitor, dc, rect, data) => {
      string area = DescribeWorkArea(monitor);
      if (area != null) screens.Add(area);
      return true;
    }, IntPtr.Zero);
    return "{\"terminal\":" + (FindConsoleMonitor(pid) ?? "null") + ",\"screens\":[" + string.Join(",", screens) + "]}";
  }
}
"@
# Straight to stdout: PowerShell's own output wraps long lines when redirected.
[Console]::Out.WriteLine([ConsoleMonitor]::Find($ProcessId))
