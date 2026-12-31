# PostingWatch's Windows installer: `irm <url>/install.ps1 | iex` in PowerShell, or
# `powershell -ExecutionPolicy Bypass -File install.ps1` in a checkout. Everything installs for this
# user only but WSL, the part of Windows Podman runs in, which asks for administrator rights and a
# restart where it is missing. A rerun installs nothing that is there.
# Keep this file ASCII: Windows PowerShell 5.1 reads a script without a BOM as ANSI.

# A script block, so `iex` leaves none of these variables or settings behind in the user's session.
& {
  $ErrorActionPreference = 'Stop'
  # Invoke-WebRequest's progress bar slows a download in Windows PowerShell 5.1 many times over.
  $ProgressPreference = 'SilentlyContinue'

  $Repo = if ($env:POSTINGWATCH_REPO) { $env:POSTINGWATCH_REPO } else { 'https://github.com/asmyshlyaev177/postingwatch.git' }
  $Ref = $env:POSTINGWATCH_REF
  $Archive = if ($env:POSTINGWATCH_ARCHIVE) { $env:POSTINGWATCH_ARCHIVE } else {
    "https://github.com/asmyshlyaev177/postingwatch/archive/$(if ($Ref) { $Ref } else { 'HEAD' }).zip"
  }
  # Cloning with git, installing it when missing, is the opt-in; otherwise PostingWatch comes as an archive.
  $UseGit = $env:POSTINGWATCH_GIT -eq '1'
  $Dir = if ($env:POSTINGWATCH_DIR) { $env:POSTINGWATCH_DIR } else { Join-Path $HOME 'postingwatch' }
  # In an install from a copy: the files that copy brought, so the next one can delete those it dropped.
  $FilesList = '.postingwatch-files'

  function Say([string]$Message) { Write-Host "==> $Message" -ForegroundColor Cyan }
  function Warn([string]$Message) { Write-Host "WARNING: $Message" -ForegroundColor Yellow }
  function Has([string]$Command) { [bool](Get-Command $Command -ErrorAction SilentlyContinue) }

  function Assert-Exit([string]$What) {
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)" }
  }

  # An installer writes PATH to the registry, and this session started before that. PNPM_HOME goes
  # first: `pnpm setup` writes its PATH entry as %PNPM_HOME%\bin.
  function Update-SessionPath {
    $pnpmHome = [Environment]::GetEnvironmentVariable('PNPM_HOME', 'User')
    if ($pnpmHome) { $env:PNPM_HOME = $pnpmHome }
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = [Environment]::ExpandEnvironmentVariables("$machine;$user")
  }

  # $Scope is empty for a package whose manifest names none, which winget then refuses to match.
  function Install-WithWinget([string]$Id, [string]$Name, [string[]]$Scope = @('--scope', 'user')) {
    if (-not (Has winget)) {
      throw "winget is missing, so $Name cannot install. Get App Installer from the Microsoft Store, or install $Name yourself, then run this again."
    }
    Say "Installing $Name with winget, for this user only"
    winget install --exact --id $Id @Scope --silent --accept-source-agreements --accept-package-agreements --disable-interactivity
    Assert-Exit "winget install $Id"
    Update-SessionPath
  }

  # Written expanded: every entry is then a plain folder, whatever kind the old value had.
  function Add-UserPath([string]$Folder) {
    $current = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($current -split ';') -notcontains $Folder) {
      [Environment]::SetEnvironmentVariable('Path', ((@($current, $Folder) | Where-Object { $_ }) -join ';'), 'User')
    }
    Update-SessionPath
  }

  # Git for Windows' installer asks for administrator rights even with /CURRENTUSER (2.56, checked
  # 2026-10-11), so this takes MinGit, its official portable build for programs that need git.
  function Install-Git {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { '64-bit' }
    Say 'Installing git (MinGit, for this user only)'
    $release = Invoke-RestMethod 'https://api.github.com/repos/git-for-windows/git/releases/latest' -UseBasicParsing
    $asset = $release.assets | Where-Object name -Match "^MinGit-[\d.]+-$arch\.zip$" | Select-Object -First 1
    if (-not $asset) { throw 'no MinGit download found; install Git from https://git-scm.com/download/win and run this again' }
    $zip = Join-Path $env:TEMP $asset.name
    Invoke-WebRequest $asset.browser_download_url -OutFile $zip -UseBasicParsing
    $target = Join-Path $env:LOCALAPPDATA 'Programs\MinGit'
    Expand-Archive $zip -DestinationPath $target -Force
    Remove-Item $zip
    Add-UserPath (Join-Path $target 'cmd')
  }

  # The same places PostingWatch's own lookup tries (packages/fetcher/src/browser-binary.ts).
  function Find-Brave {
    foreach ($root in $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) {
      if (-not $root) { continue }
      $exe = Join-Path $root 'BraveSoftware\Brave-Browser\Application\brave.exe'
      if (Test-Path $exe) { return $exe }
    }
    $onPath = Get-Command brave.exe -ErrorAction SilentlyContinue
    if ($onPath) { return $onPath.Source }
  }

  function Install-Brave {
    $brave = Find-Brave
    if (-not $brave) {
      Install-WithWinget 'Brave.Brave' 'Brave, the browser PostingWatch fetches with,'
      $brave = Find-Brave
      if (-not $brave) { throw 'Brave did not install; get it from https://brave.com/download/ and run this again' }
    }
    Say "Brave: $brave"
  }

  # What BROWSER_CONTAINER says, in the shell or in the settings of an install being updated; a new
  # install takes the container wherever the processor can run WSL's virtual machine.
  function Test-WantsContainer([string]$Checkout) {
    if ($env:BROWSER_CONTAINER) { return $env:BROWSER_CONTAINER -ne 'off' }
    $settings = Join-Path $Checkout 'settings.jsonc'
    if (Test-Path -LiteralPath $settings) {
      return [bool](Select-String -LiteralPath $settings -Pattern '^\s*"BROWSER_CONTAINER":\s*"software"' -Quiet)
    }
    # The firmware's answer reads false once a hypervisor runs on it.
    (Get-CimInstance Win32_ComputerSystem).HypervisorPresent -or
      (Get-CimInstance Win32_Processor | Select-Object -First 1).VirtualizationFirmwareEnabled
  }

  # Every Windows 11 has a wsl.exe, which only offers to install WSL until it is there, and the service
  # that runs virtual machines comes with the restart after it.
  function Test-Wsl {
    $ErrorActionPreference = 'Continue'
    wsl.exe --version *> $null
    $LASTEXITCODE -eq 0 -and [bool](Get-Service vmcompute -ErrorAction SilentlyContinue)
  }

  # Runs this installer again when the user next signs in, in a window that stays open.
  function Register-Resume([string]$Checkout) {
    # Windows takes no RunOnce command over 260 characters, so the folder is named once.
    $command = "cd '$($Checkout.Replace("'", "''"))'; `$env:POSTINGWATCH_DIR = `$pwd; `$env:POSTINGWATCH_RESUMED = 1; .\install.ps1"
    $runOnce = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
    if (-not (Test-Path $runOnce)) { New-Item $runOnce -Force | Out-Null }
    Set-ItemProperty $runOnce -Name PostingWatch -Value "powershell.exe -NoExit -ExecutionPolicy Bypass -Command `"$command`""
  }

  # 'ready', 'restart' once Windows must restart first, or 'failed', when the browsers run on the desktop.
  function Install-Wsl([string]$Checkout) {
    if (Test-Wsl) { return 'ready' }
    if ($env:POSTINGWATCH_RESUMED -eq '1') { return 'failed' }
    Say 'Installing WSL, the part of Windows that runs the browser container (Windows asks for your permission)'
    try {
      $setup = Start-Process wsl.exe -ArgumentList '--install', '--no-distribution' -Verb RunAs -Wait -PassThru
    } catch {
      Warn "WSL was not installed: $($_.Exception.Message)"
      return 'failed'
    }
    if (Test-Wsl) { return 'ready' }
    if ($setup.ExitCode -ne 0) {
      Warn "WSL did not install (exit $($setup.ExitCode))"
      return 'failed'
    }
    Register-Resume $Checkout
    'restart'
  }

  function Install-Podman {
    if (-not (Has podman)) {
      Install-WithWinget 'Podman.CLI' "Podman, which runs PostingWatch's browsers in a container," @()
    }
    Say "Podman: $(podman --version)"
  }

  # The app decides, by the checks it makes on a first start: they also start Podman's virtual machine.
  function Test-ContainerReady {
    $mode = pnpm --silent start --container-mode | ForEach-Object { Write-Host $_; $_ } | Select-Object -Last 1
    $LASTEXITCODE -eq 0 -and $mode -ne 'off'
  }

  function Test-PostingWatchCheckout([string]$Path) {
    $package = Join-Path $Path 'package.json'
    (Test-Path $package) -and (Select-String -Path $package -SimpleMatch '"name": "postingwatch"' -Quiet)
  }

  # A clone, a copy PostingWatch or pnpm has run in, or the install folder itself installs where it is;
  # any other copy, such as a newer archive unpacked by hand, installs into $Dir.
  function Test-InstalledWhereItIs([string]$Path) {
    foreach ($name in '.git', 'settings.jsonc', 'data', 'node_modules') {
      if (Test-Path -LiteralPath (Join-Path $Path $name)) { return $true }
    }
    [IO.Path]::GetFullPath($Path).TrimEnd('\') -eq [IO.Path]::GetFullPath($Dir).TrimEnd('\')
  }

  # Puts the PostingWatch copy in $Source into $Dir. The files the last copy brought go first, so none
  # dropped upstream lingers (a package left behind fails the frozen install); settings.jsonc and data\,
  # which no copy brings, stay. Prints nothing: Get-Checkout returns the path.
  function Install-Copy([string]$Source) {
    [void][IO.Directory]::CreateDirectory($Dir)
    $list = Join-Path $Dir $FilesList
    if (Test-Path -LiteralPath $list) {
      # Files only: an empty line would name $Dir itself.
      Get-Content -LiteralPath $list | Where-Object { $_ -and $_ -notmatch '(^|/)\.\.(/|$)' } |
        ForEach-Object { Join-Path $Dir $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
        ForEach-Object { Remove-Item -LiteralPath $_ -Force }
    }
    $root = [IO.Path]::GetFullPath($Source).TrimEnd('\')
    $files = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force |
      ForEach-Object { $_.FullName.Substring($root.Length + 1).Replace('\', '/') } |
      Where-Object { $_ -ne $FilesList })
    foreach ($file in $files) {
      $target = Join-Path $Dir $file
      [void][IO.Directory]::CreateDirectory((Split-Path $target))
      Copy-Item -LiteralPath (Join-Path $root $file) -Destination $target -Force
      # Now, not the copy's time, so `pnpm start` sees the file as newer than its last build.
      [IO.File]::SetLastWriteTime($target, [DateTime]::Now)
    }
    Set-Content -LiteralPath $list $files -Encoding UTF8
  }

  # Every entry sits under one top folder (postingwatch-<ref>/), dropped here. Symbolic links (agent docs
  # only) unpack as text files holding their target, as in a Git for Windows clone.
  function Expand-PostingWatch([string]$Zip, [string]$Into) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
      # A folder's own entry has no name.
      foreach ($entry in @($archive.Entries | Where-Object Name)) {
        $path = ($entry.FullName -split '/', 2)[1]
        if ($path -match '(^|/)\.\.(/|$)') { throw "the archive holds a path outside its folder: $($entry.FullName)" }
        $target = Join-Path $Into $path
        [void][IO.Directory]::CreateDirectory((Split-Path $target))
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
      }
    } finally {
      $archive.Dispose()
    }
  }

  function Install-Archive {
    $tmp = Join-Path $env:TEMP "postingwatch-$PID"
    $zip = "$tmp.zip"
    try {
      Invoke-WebRequest $Archive -OutFile $zip -UseBasicParsing
      Expand-PostingWatch $zip $tmp
      Install-Copy $tmp
    } finally {
      Remove-Item -LiteralPath $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  function Update-Clone {
    Say "Updating $Dir with git"
    if (-not (Has git)) {
      Warn "no git, so $Dir installs as it is"
      return
    }
    git -C $Dir pull --ff-only | Out-Host
    if ($LASTEXITCODE -ne 0) { Warn "$Dir did not update (local changes?), so it installs as it is" }
  }

  # To the screen, whatever runs here: a function's printed output becomes part of its return value.
  function Get-Checkout {
    $own = if ($PSScriptRoot -and (Test-PostingWatchCheckout $PSScriptRoot)) { $PSScriptRoot }
    if ($own -and (Test-InstalledWhereItIs $own)) {
      Say "Installing the checkout at $own"
      return $own
    }
    $isPostingWatch = Test-PostingWatchCheckout $Dir
    if ($isPostingWatch -and (Test-Path (Join-Path $Dir '.git'))) {
      if ($own) { throw "$Dir is a git clone: update it with git pull, or set POSTINGWATCH_DIR to another folder" }
      Update-Clone
      return $Dir
    }
    if (-not $isPostingWatch -and (Test-Path $Dir) -and (Get-ChildItem -Force $Dir | Select-Object -First 1)) {
      throw "$Dir is not a PostingWatch checkout; set POSTINGWATCH_DIR to another folder"
    }
    if ($own) {
      Say "Copying PostingWatch from $own into $Dir"
      Install-Copy $own
    } elseif ($isPostingWatch) {
      Say "Updating $Dir"
      Install-Archive
    } elseif ($UseGit) {
      if (-not (Has git)) { Install-Git }
      Say "Cloning PostingWatch into $Dir"
      if ($Ref) { git clone --branch $Ref $Repo $Dir | Out-Host } else { git clone $Repo $Dir | Out-Host }
      Assert-Exit 'git clone'
    } else {
      Say "Downloading PostingWatch into $Dir"
      Install-Archive
    }
    $Dir
  }

  # Under 'Stop', Windows PowerShell 5.1 turns a program's redirected stderr into a thrown error.
  function Test-Pnpm {
    $ErrorActionPreference = 'Continue'
    if (-not (Has pnpm)) { return $false }
    pnpm -v *> $null
    $LASTEXITCODE -eq 0
  }

  # pnpm.exe runs without Node, and devEngines in package.json has it download the Node PostingWatch runs
  # on, so a Node already on the machine, of any version, stays as it is. nvm-windows was the plan,
  # but its 2.0.1 setup always asks for administrator rights, and 1.2.2's `nvm use` needs them.
  function Install-Pnpm {
    if (Test-Pnpm) {
      Say "pnpm $(pnpm -v) found"
      return
    }
    $version = ((Get-Content package.json -Raw | ConvertFrom-Json).packageManager -split '[@+]')[1]
    Say "Installing pnpm $version for this user only; it brings the Node PostingWatch runs on"
    # pnpm's own installer checks the download against the npm registry's signature.
    $env:PNPM_VERSION = $version
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command 'irm https://get.pnpm.io/install.ps1 | iex'
    Assert-Exit "pnpm's installer"
    Remove-Item env:PNPM_VERSION
    Update-SessionPath
  }

  if ($env:OS -ne 'Windows_NT') { throw 'this installer is for Windows; see the README for Linux and macOS' }
  $checkout = Get-Checkout
  Set-Location $checkout
  # Before the long steps, so Windows asks while someone is still watching.
  $wsl = if (Test-WantsContainer $checkout) { Install-Wsl $checkout } else { 'failed' }
  if ($wsl -eq 'restart') {
    Say 'Restart Windows to finish: the install goes on by itself once you sign in again'
    return
  }
  if ($wsl -eq 'ready') {
    try { Install-Podman } catch {
      Warn "Podman was not installed, so the browsers open on this desktop: $($_.Exception.Message)"
      $wsl = 'failed'
    }
  }
  if ($wsl -ne 'ready') { Install-Brave }
  Install-Pnpm
  Say "Installing PostingWatch's packages"
  pnpm install --frozen-lockfile
  Assert-Exit 'pnpm install'
  if ($wsl -eq 'ready' -and -not (Test-ContainerReady)) {
    Warn 'the browser container cannot run here, so the browsers open on this desktop'
    Install-Brave
  }
  Say 'Building PostingWatch and its dashboard, and installing the browser sidecar'
  pnpm start --prepare
  Assert-Exit 'pnpm start --prepare'
  Say "PostingWatch is installed in $checkout"
  Write-Host "Start it from the PostingWatch shortcut on your desktop, or with: cd $checkout; pnpm start --open"
  if ($env:POSTINGWATCH_START -ne '0') {
    pnpm start --open
  }
}
