// The Windows 11 guest install.ps1 is tested on: how its base is installed unattended, and how a
// test runs a command in its desktop session the way a user's own terminal would.
import crypto from 'node:crypto';
import { TEST_PASSWORD } from './distros.js';
import { VM_USER, type Vm } from './vm.js';

export const WINDOWS_ISO = 'windows11-x64-en.iso';
const DOWNLOAD_PAGE = 'https://www.microsoft.com/en-us/software-download/windows11';
const CONNECTOR = 'https://www.microsoft.com/software-download-connector/api';
// The ids Microsoft's own download page sends; dockur/windows (src/mido.sh) keeps them current.
const PROFILE = '606624d44113';
const WINDOWS_11_X64 = '3321';
const OV_INSTANCE = '560dc9f3-1aa5-4a2f-b63c-9e18f8d0e175';
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

async function getText(url: string): Promise<string> {
  const response = await fetch(url, { headers: { 'User-Agent': BROWSER, Referer: DOWNLOAD_PAGE } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

/** Microsoft gives out a Windows 11 ISO link only through its download page's API, after the
 *  page's anti-abuse handshake; the link works for 24 hours. */
export async function getWindowsIsoUrl(): Promise<string> {
  const session = crypto.randomUUID();
  await getText(`https://vlscppe.microsoft.com/tags?org_id=y6jn8c31&session_id=${session}`);
  const ov = await getText(
    `https://ov-df.microsoft.com/mdt.js?instanceId=${OV_INSTANCE}&PageId=si&session_id=${session}`,
  );
  const token = /[?&]w=([A-Fa-f0-9]+)/.exec(ov)?.[1];
  const ticks = /rticks="\+?(\d+)/.exec(ov)?.[1];
  if (!token || !ticks) throw new Error(`no handshake data from Microsoft; ${getManualHint()}`);
  await getText(
    `https://ov-df.microsoft.com/?session_id=${session}&CustomerId=${OV_INSTANCE}&PageId=si&w=${token}&mdt=${Date.now()}&rticks=${ticks}`,
  );
  const query = `profile=${PROFILE}&friendlyFileName=undefined&Locale=en-US&sessionID=${session}`;
  const skus = JSON.parse(
    await getText(
      `${CONNECTOR}/getskuinformationbyproductedition?${query}&ProductEditionId=${WINDOWS_11_X64}&SKU=undefined`,
    ),
  ) as { Skus?: Array<{ Id: string; Language: string }> };
  const sku = skus.Skus?.find((s) => s.Language === 'English');
  if (!sku) throw new Error(`no English Windows 11 from Microsoft; ${getManualHint()}`);
  const links = await getText(
    `${CONNECTOR}/GetProductDownloadLinksBySku?${query}&ProductEditionId=undefined&SKU=${sku.Id}`,
  );
  const options = (
    JSON.parse(links) as { ProductDownloadOptions?: Array<{ Uri: string; DownloadType: number }> }
  ).ProductDownloadOptions;
  // DownloadType 1 is x64.
  const uri = options?.find((option) => option.DownloadType === 1)?.Uri;
  if (!uri) throw new Error(`Microsoft gave no link (${links.slice(0, 300)}); ${getManualHint()}`);
  return uri;
}

const getManualHint = (): string =>
  `download the English x64 ISO from ${DOWNLOAD_PAGE} and save it as iso/${WINDOWS_ISO} in the VM folder`;

const SEED_MARKER = 'setup-complete.ps1';

// Setup bypasses the checks a VM fails: no TPM, no Secure Boot under SeaBIOS. A BIOS boot keeps the
// base a single disk file, with no UEFI variable store beside it.
const BYPASSES = [
  'BypassTPMCheck',
  'BypassSecureBootCheck',
  'BypassRAMCheck',
  'BypassCPUCheck',
  'BypassStorageCheck',
];

const component = (name: string, body: string): string =>
  `<component name="${name}" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">${body}</component>`;

const LOCALE =
  '<InputLocale>0409:00000409</InputLocale><SystemLocale>en-US</SystemLocale><UILanguage>en-US</UILanguage><UserLocale>en-US</UserLocale>';
const password = `<Password><Value>${TEST_PASSWORD}</Value><PlainText>true</PlainText></Password>`;

/** Windows Setup reads this from the root of any drive. The generic Pro key picks the edition and
 *  activates nothing. The user is an administrator, as the first account on a PC is, with UAC on. */
const getAutounattend = (): string => {
  const bypasses = BYPASSES.map(
    (name, i) =>
      `<RunSynchronousCommand wcm:action="add"><Order>${i + 1}</Order><Path>reg.exe add HKLM\\SYSTEM\\Setup\\LabConfig /v ${name} /t REG_DWORD /d 1 /f</Path></RunSynchronousCommand>`,
  ).join('');
  // Setup runs SetupComplete.cmd as SYSTEM once Windows is installed, before anyone logs in.
  const copySeed = `cmd.exe /c "mkdir %WINDIR%\\Setup\\Scripts &amp; for %i in (D E F G H I J K) do @if exist %i:\\${SEED_MARKER} copy /y %i:\\setup* %WINDIR%\\Setup\\Scripts\\"`;
  return `<?xml version="1.0" encoding="utf-8"?>
<unattend xmlns="urn:schemas-microsoft-com:unattend" xmlns:wcm="http://schemas.microsoft.com/WMIConfig/2002/State">
<settings pass="windowsPE">
${component('Microsoft-Windows-International-Core-WinPE', `<SetupUILanguage><UILanguage>en-US</UILanguage></SetupUILanguage>${LOCALE}`)}
${component(
  'Microsoft-Windows-Setup',
  `<DiskConfiguration><Disk wcm:action="add"><DiskID>0</DiskID><WillWipeDisk>true</WillWipeDisk>
<CreatePartitions><CreatePartition wcm:action="add"><Order>1</Order><Type>Primary</Type><Extend>true</Extend></CreatePartition></CreatePartitions>
<ModifyPartitions><ModifyPartition wcm:action="add"><Order>1</Order><PartitionID>1</PartitionID><Active>true</Active><Format>NTFS</Format><Label>Windows</Label><Letter>C</Letter></ModifyPartition></ModifyPartitions>
</Disk></DiskConfiguration>
<ImageInstall><OSImage><InstallTo><DiskID>0</DiskID><PartitionID>1</PartitionID></InstallTo></OSImage></ImageInstall>
<DynamicUpdate><Enable>false</Enable><WillShowUI>Never</WillShowUI></DynamicUpdate>
<UserData><AcceptEula>true</AcceptEula><ProductKey><Key>VK7JG-NPHTM-C97JM-9MPGT-3V66T</Key><WillShowUI>Never</WillShowUI></ProductKey></UserData>
<RunSynchronous>${bypasses}</RunSynchronous>`,
)}
</settings>
<settings pass="specialize">
${component('Microsoft-Windows-Shell-Setup', '<ComputerName>JOBBOT-TEST</ComputerName><TimeZone>UTC</TimeZone>')}
${component(
  'Microsoft-Windows-Deployment',
  `<RunSynchronous><RunSynchronousCommand wcm:action="add"><Order>1</Order><Path>${copySeed}</Path></RunSynchronousCommand></RunSynchronous>`,
)}
</settings>
<settings pass="oobeSystem">
${component('Microsoft-Windows-International-Core', LOCALE)}
${component(
  'Microsoft-Windows-Shell-Setup',
  `<UserAccounts><LocalAccounts><LocalAccount wcm:action="add"><Name>${VM_USER}</Name><Group>Administrators</Group>${password}</LocalAccount></LocalAccounts></UserAccounts>
<AutoLogon><Username>${VM_USER}</Username><Enabled>true</Enabled><LogonCount>9999</LogonCount>${password}</AutoLogon>
<Display><ColorDepth>32</ColorDepth><HorizontalResolution>1920</HorizontalResolution><VerticalResolution>1080</VerticalResolution></Display>
<OOBE><HideEULAPage>true</HideEULAPage><HideLocalAccountScreen>true</HideLocalAccountScreen><HideOEMRegistrationScreen>true</HideOEMRegistrationScreen><HideOnlineAccountScreens>true</HideOnlineAccountScreens><HideWirelessSetupInOOBE>true</HideWirelessSetupInOOBE><NetworkLocation>Home</NetworkLocation><ProtectYourPC>3</ProtectYourPC><SkipMachineOOBE>true</SkipMachineOOBE><SkipUserOOBE>true</SkipUserOOBE></OOBE>
<FirstLogonCommands><SynchronousCommand wcm:action="add"><Order>1</Order><CommandLine>shutdown.exe /s /t 300</CommandLine><Description>The first logon ends the install: the builder waits for the power-off</Description></SynchronousCommand></FirstLogonCommands>`,
)}
</settings>
</unattend>
`;
};

/** As SYSTEM, before the first logon: the test key, sshd, and a machine that holds still. */
const getSetupComplete = (sshKey: string): string => `$ErrorActionPreference = 'Stop'
# OpenSSH Server is a Windows feature that comes from Windows Update, which may not answer yet.
foreach ($attempt in 1..10) {
  try { Add-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' | Out-Null; break }
  catch { if ($attempt -eq 10) { throw }; Start-Sleep -Seconds 30 }
}
Set-Service sshd -StartupType Automatic
# The first start writes the host keys and creates ProgramData\\ssh.
Start-Service sshd
# An administrator's keys live here, and sshd ignores the file unless only Administrators and SYSTEM can open it.
$keys = "$env:ProgramData\\ssh\\administrators_authorized_keys"
Set-Content -Path $keys -Value '${sshKey}' -Encoding Ascii
icacls.exe $keys /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' | Out-Null
# The feature's rule admits private networks only, and Windows calls QEMU's network public.
Set-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -Profile Any
# An update that installed and restarted Windows mid-test would change the base under the test.
$au = 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU'
New-Item -Path $au -Force | Out-Null
Set-ItemProperty -Path $au -Name NoAutoUpdate -Value 1 -Type DWord
powercfg.exe /change standby-timeout-ac 0
powercfg.exe /change monitor-timeout-ac 0
# A local password expires after 42 days, and an expired one stops the autologon: the base built
# 2026-10-11 reached the lock screen and no further on 2026-11-22.
net.exe accounts /maxpwage:unlimited | Out-Null
`;

/** Why a base's desktop would never come up, said before waitForDesktop spends its 10 minutes. */
export async function assertPasswordLasts(vm: Vm): Promise<void> {
  const { output } = await vm.run(`net.exe user ${VM_USER}`, { logName: 'wait' });
  const expires = /Password expires\s+(.+)/.exec(output)?.[1]?.trim();
  if (expires === 'Never') return;
  throw new Error(
    `${vm.options.name}: the ${VM_USER} password expires ${expires ?? '(unread)'}, and an expired one ` +
      'stops the autologon; rebuild the base with `pnpm vm:base windows`',
  );
}

/** The files of the seed ISO, which Setup and the specialize pass read. */
export const getWindowsSeedFiles = (sshKey: string): Record<string, string> => ({
  'autounattend.xml': getAutounattend(),
  [SEED_MARKER]: getSetupComplete(sshKey),
  'SetupComplete.cmd':
    '@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-complete.ps1" > "%~dp0setup-complete.log" 2>&1\r\n',
});

/**
 * A PowerShell script for `vm.run` that runs `script` in the logged-in desktop session, as a user's
 * own terminal would: a new console window with the user's unelevated token, and an environment
 * read fresh from the registry. SSH itself runs elevated and outside the desktop. The output streams
 * back as it comes; a UAC prompt left open for 10 s fails the run, since a test has nobody to answer it. A
 * failed last program gives its exit code, which `-File` would turn into 0, and a script that did
 * not parse or threw gives 1.
 */
export function inDesktop(script: string): string {
  const encoded = Buffer.from(script, 'utf8').toString('base64');
  return `$ErrorActionPreference = 'Stop'
$id = 'postingwatch-run-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$dir = Join-Path $env:LOCALAPPDATA 'postingwatch-test-runs'
New-Item -ItemType Directory -Force $dir | Out-Null
$log = Join-Path $dir "$id.log"; $done = Join-Path $dir "$id.exit"
[IO.File]::WriteAllText((Join-Path $dir "$id.ps1"), [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')), (New-Object Text.UTF8Encoding $true))
Set-Content -Path (Join-Path $dir "$id.cmd") -Encoding Ascii -Value @(
  '@echo off',
  ('powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -Command "& ''%~dp0' + $id + '.ps1''; $ok = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $ok) { exit 1 }" > "%~dp0' + $id + '.log" 2>&1'),
  ('>"%~dp0' + $id + '.exit" echo %errorlevel%'))
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$action = New-ScheduledTaskAction -Execute (Join-Path $dir "$id.cmd")
Register-ScheduledTask -TaskName $id -Action $action -Principal $principal | Out-Null
Start-ScheduledTask -TaskName $id
$out = [Console]::OpenStandardOutput()
$offset = 0
$consentPolls = 0
do {
  Start-Sleep -Seconds 2
  $finished = Test-Path $done
  if (Test-Path $log) {
    $stream = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
    $stream.Position = $offset
    $stream.CopyTo($out)
    $offset = $stream.Position
    $stream.Dispose()
    $out.Flush()
  }
  # With the question turned off, Windows still runs consent.exe for a moment to say yes by itself.
  $consentPolls = if (Get-Process consent -ErrorAction SilentlyContinue) { $consentPolls + 1 } else { 0 }
  if ($consentPolls -ge 5) {
    Write-Output 'UAC_PROMPT: a program asked for administrator rights'
    exit 97
  }
} until ($finished)
Unregister-ScheduledTask -TaskName $id -Confirm:$false
exit [int](Get-Content $done | Select-Object -First 1)
`;
}

/** The desktop is up once Explorer runs for the test user, and winget answers in it: App Installer
 *  registers itself in the background after the first logon. */
export async function waitForDesktop(vm: Vm, timeoutMs: number): Promise<void> {
  const explorer = `if (Get-Process explorer -IncludeUserName -ErrorAction SilentlyContinue | Where-Object UserName -like '*\\${VM_USER}') { exit 0 }; exit 1`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const isUp =
      (await vm.run(explorer, { logName: 'wait' })).code === 0 &&
      (await vm.run(inDesktop('winget --version'), { logName: 'wait' })).code === 0;
    if (isUp) return;
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  throw new Error(`${vm.options.name}: no desktop with winget after ${timeoutMs / 1000} s`);
}

const BOOTED_AT = '(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.Ticks';

/** Back once the desktop of a later boot is up. */
export async function restartWindows(vm: Vm, timeoutMs: number): Promise<void> {
  const readBoot = async () => (await vm.run(BOOTED_AT, { logName: 'wait' })).output.trim();
  const before = await readBoot();
  await vm.run('shutdown.exe /r /t 0', { logName: 'wait' });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const now = await readBoot();
    if (/^\d+$/.test(now) && now !== before) return waitForDesktop(vm, deadline - Date.now());
  }
  throw new Error(`${vm.options.name}: no new boot after ${timeoutMs / 1000} s`);
}
