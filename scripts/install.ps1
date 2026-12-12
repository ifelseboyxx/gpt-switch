param(
  [string]$Version = '',
  [switch]$FromMain,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'gpt-switch'),
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$Repo = 'ifelseboyxx/gpt-switch'
$CliPath = Join-Path $InstallDir 'cli.mjs'
$ShimPath = Join-Path $InstallDir 'gpt-switch.cmd'

$ShimContent = "@echo off`r`nnode `"%~dp0cli.mjs`" %*`r`n"

function Assert-InstallTargets {
  if (-not (Test-Path -LiteralPath $InstallDir)) { return }
  $DirItem = Get-Item -LiteralPath $InstallDir -Force
  if (-not $DirItem.PSIsContainer -or ($DirItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
    throw "Refusing to modify a non-directory or reparse point: $InstallDir"
  }
  foreach ($TargetFile in @($CliPath, $ShimPath)) {
    if (-not (Test-Path -LiteralPath $TargetFile)) { continue }
    $Item = Get-Item -LiteralPath $TargetFile -Force
    if ($Item.PSIsContainer -or ($Item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
      throw "Refusing to modify directory or reparse point: $TargetFile"
    }
    if ($TargetFile -eq $CliPath) {
      $FirstLine = Get-Content -LiteralPath $TargetFile -TotalCount 1
      if ($FirstLine -cne '#!/usr/bin/env node' -or -not (Select-String -LiteralPath $TargetFile -SimpleMatch -Quiet 'gpt-switch-vault')) {
        throw "Refusing to modify ${TargetFile}: file does not appear to be a gpt-switch binary"
      }
    } elseif ((Get-Content -LiteralPath $TargetFile -Raw) -cne $ShimContent) {
      throw "Refusing to modify ${TargetFile}: file does not appear to be a gpt-switch shim"
    }
  }
}

if ($Uninstall) {
  if (-not (Test-Path -LiteralPath $InstallDir)) {
    Write-Host "[INFO] $InstallDir is not installed"
    exit 0
  }
  Assert-InstallTargets
  $RemovedAny = $false
  foreach ($OwnedFile in @($CliPath, $ShimPath)) {
    if (Test-Path -LiteralPath $OwnedFile) {
      Remove-Item -LiteralPath $OwnedFile -Force
      $RemovedAny = $true
    }
  }
  $Remaining = @(Get-ChildItem -LiteralPath $InstallDir -Force)
  if ($RemovedAny -and $Remaining.Count -eq 0) {
    Remove-Item -LiteralPath $InstallDir
    Write-Host "[OK] Removed gpt-switch files and empty directory $InstallDir"
  } elseif ($RemovedAny) {
    Write-Host "[OK] Removed gpt-switch files from $InstallDir (kept non-empty directory)"
  } else {
    Write-Host "[INFO] No gpt-switch files found in $InstallDir"
  }
  exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js (^22.20.0 || >=24.0.0) is required. Install Node.js first.'
}
$NodeVer = node -p 'process.versions.node'
if ($LASTEXITCODE -ne 0) { throw 'Cannot determine Node.js version.' }
$Major, $Minor = $NodeVer.Split('.')[0, 1]
if ([int]$Major -lt 24 -and ([int]$Major -ne 22 -or [int]$Minor -lt 20)) {
  throw "Node.js $NodeVer does not satisfy ^22.20.0 || >=24.0.0"
}

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("gpt-switch-install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $TmpDir | Out-Null

try {
  $Staged = Join-Path $TmpDir 'gpt-switch.mjs'
  if ($FromMain) {
    $Url = "https://raw.githubusercontent.com/$Repo/main/dist/cli.mjs"
    Write-Warning 'Installing with -FromMain skips SHA256SUMS.txt checksum verification. Prefer a tagged release for verified installs.'
    Write-Host "[INFO] Downloading $Url"
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Staged
  } else {
    $BaseUrl = if ($Version) {
      "https://github.com/$Repo/releases/download/$Version"
    } else {
      "https://github.com/$Repo/releases/latest/download"
    }
    $SumsPath = Join-Path $TmpDir 'SHA256SUMS.txt'
    Write-Host "[INFO] Downloading gpt-switch release from $BaseUrl"
    Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/gpt-switch.mjs" -OutFile $Staged
    Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath

    $Expected = (Get-Content $SumsPath | Where-Object { $_ -match '\s\*?gpt-switch\.mjs$' } | Select-Object -First 1)
    if (-not $Expected) {
      throw 'SHA256SUMS.txt does not contain an entry for gpt-switch.mjs'
    }
    $ExpectedHash = ($Expected -split '\s+')[0].ToLowerInvariant()
    $ActualHash = (Get-FileHash -Algorithm SHA256 -Path $Staged).Hash.ToLowerInvariant()
    if ($ActualHash -ne $ExpectedHash) {
      throw "SHA-256 checksum mismatch (expected $ExpectedHash, got $ActualHash)"
    }
    Write-Host "[OK] Verified SHA-256 ($ActualHash)"
  }

  $InstalledVer = node $Staged --version
  if ($LASTEXITCODE -ne 0 -or -not ($InstalledVer -like 'gpt-switch *')) {
    throw "Staged artifact failed --version verification (exit $LASTEXITCODE): $InstalledVer"
  }

  Assert-InstallTargets
  if (-not (Test-Path -LiteralPath $InstallDir)) {
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  }

  Copy-Item -Force -LiteralPath $Staged -Destination $CliPath
  $ShimContent | Set-Content -Encoding ASCII -NoNewline -LiteralPath $ShimPath

  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if ($UserPath -notlike "*$InstallDir*") {
    $NextPath = if ($UserPath) { "$UserPath;$InstallDir" } else { $InstallDir }
    [Environment]::SetEnvironmentVariable('Path', $NextPath, 'User')
    Write-Host "[NOTE] Added $InstallDir to User PATH. Reopen your terminal to use gpt-switch."
  }

  Write-Host "[OK] Installed $InstalledVer to $InstallDir"
} finally {
  Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}
