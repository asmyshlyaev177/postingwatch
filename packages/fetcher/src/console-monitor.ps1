# Prints, as one JSON line, the work area of the monitor showing the console a process runs in,
# and nothing when no window shows that console. terminal-monitor.ts runs it, on Windows only.
param([Parameter(Mandatory = $true)][int]$ProcessId)
Add-Type -TypeDefinition @"
using System;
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
  const uint GA_ROOTOWNER = 3;
  const uint MONITOR_DEFAULTTONULL = 0;

  public static string Find(uint pid) {
    // A process holds one console at a time, so this one lets go of its own to look at the target's.
    FreeConsole();
    if (!AttachConsole(pid)) return null;
    IntPtr console = GetConsoleWindow();
    FreeConsole();
    if (console == IntPtr.Zero) return null;
    // Under Windows Terminal the console window is a hidden pseudo window owned by the terminal's own.
    IntPtr owner = GetAncestor(console, GA_ROOTOWNER);
    IntPtr monitor = MonitorFromWindow(owner == IntPtr.Zero ? console : owner, MONITOR_DEFAULTTONULL);
    MONITORINFOEX info = new MONITORINFOEX();
    info.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
    if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info)) return null;
    RECT work = info.rcWork;
    return "{\"device\":\"" + info.szDevice.Replace("\\", "\\\\") + "\",\"x\":" + work.Left + ",\"y\":" + work.Top +
      ",\"width\":" + (work.Right - work.Left) + ",\"height\":" + (work.Bottom - work.Top) + "}";
  }
}
"@
$area = [ConsoleMonitor]::Find($ProcessId)
# Straight to stdout: PowerShell's own output wraps long lines when redirected.
if ($area) { [Console]::Out.WriteLine($area) }
