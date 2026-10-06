import path from 'node:path';

// By full path, as process-tree.ts runs taskkill: for a bare name, Windows looks in the current
// folder first. Windows PowerShell 5.1 ships with every Windows 10 and 11; PowerShell 7 does not.
const SYSTEM32 = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

export const POWERSHELL = path.win32.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

export const RUNDLL32 = path.win32.join(SYSTEM32, 'rundll32.exe');
