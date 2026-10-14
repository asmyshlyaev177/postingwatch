# PostingWatch's Windows installer: `irm <url>/install.ps1 | iex` in PowerShell, or
# `powershell -ExecutionPolicy Bypass -File install.ps1` in a checkout. Everything installs for this
# user only, so nothing asks for administrator rights, and a rerun installs nothing that is there.
# Keep this file ASCII: Windows PowerShell 5.1 reads a script without a BOM as ANSI.

# A script block, so `iex` leaves none of these variables or settings behind in the user's session.
& {
  $ErrorActionPreference = 'Stop'
  # Invoke-WebRequest's progress bar slows a download in Windows PowerShell 5.1 many times over.
  $ProgressPreference = 'SilentlyContinue'

  $Repo = if ($env:POSTINGWATCH_REPO) { $env:POSTINGWATCH_REPO } else { 'https://github.com/asmyshlyaev177/jobbot.git' }
  $Ref = $env:POSTINGWATCH_REF
  $Dir = if ($env:POSTINGWATCH_DIR) { $env:POSTINGWATCH_DIR } else { Join-Path $HOME 'postingwatch' }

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

  function Install-WithWinget([string]$Id, [string]$Name) {
    if (-not (Has winget)) {
      throw "winget is missing, so $Name cannot install. Get App Installer from the Microsoft Store, or install $Name yourself, then run this again."
    }
    Say "Installing $Name with winget, for this user only"
    winget install --exact --id $Id --scope user --silent --accept-source-agreements --accept-package-agreements --disable-interactivity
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

  function Test-PostingWatchCheckout([string]$Path) {
    $package = Join-Path $Path 'package.json'
    (Test-Path $package) -and (Select-String -Path $package -SimpleMatch '"name": "postingwatch"' -Quiet)
  }

  function Get-Checkout {
    if ($PSScriptRoot -and (Test-PostingWatchCheckout $PSScriptRoot)) {
      Say "Installing the checkout at $PSScriptRoot"
      return $PSScriptRoot
    }
    if ((Test-PostingWatchCheckout $Dir) -and (Test-Path (Join-Path $Dir '.git'))) {
      Say "Updating $Dir"
      # To the screen: whatever a function prints becomes part of its return value, the path.
      git -C $Dir pull --ff-only | Out-Host
      if ($LASTEXITCODE -ne 0) { Warn "$Dir did not update (local changes?), so it installs as it is" }
      return $Dir
    }
    if ((Test-Path $Dir) -and (Get-ChildItem -Force $Dir | Select-Object -First 1)) {
      throw "$Dir is not a PostingWatch checkout; set POSTINGWATCH_DIR to another folder"
    }
    Say "Cloning PostingWatch into $Dir"
    if ($Ref) { git clone --branch $Ref $Repo $Dir | Out-Host } else { git clone $Repo $Dir | Out-Host }
    Assert-Exit 'git clone'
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
  if (-not (Has git)) { Install-Git }
  Install-Brave
  $checkout = Get-Checkout
  Set-Location $checkout
  Install-Pnpm
  Say "Installing PostingWatch's packages"
  pnpm install --frozen-lockfile
  Assert-Exit 'pnpm install'
  Say 'Building PostingWatch and its dashboard, and installing the browser sidecar'
  pnpm start --prepare
  Assert-Exit 'pnpm start --prepare'
  Say "PostingWatch is installed in $checkout"
  Write-Host "Start it from the PostingWatch shortcut on your desktop, or with: cd $checkout; pnpm start --open"
  if ($env:POSTINGWATCH_START -ne '0') {
    pnpm start --open
  }
}
