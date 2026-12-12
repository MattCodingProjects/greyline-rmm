<#
.SYNOPSIS
  Greyline Agent - Windows installer.

.DESCRIPTION
  Mirrors install-mac.sh. Installs the agent to "C:\Program Files\Greyline\"
  and registers a Windows service (GreylineAgent) running as LocalSystem with
  auto-restart on failure. Configuration is written to "C:\ProgramData\Greyline\.env"
  - the path config.py expects for frozen Windows builds.

  NOTE (2026-06): The agent now self-installs via a first-run GUI (Company/Name/
  Number) when built with build_config.py present (SERVER_URL + BOOTSTRAP_KEY baked
  in). The admin just runs GreylineAgent.exe once. This script remains for
  unattended/scripted installs that pass AgentKey + ServerUrl explicitly.

.PARAMETER AgentKey
  Shared secret matching the server's AGENT_KEY (.env on the monitor server).

.PARAMETER ServerUrl
  URL of the Greyline monitor server, e.g. https://monitor.example.com
  or http://192.168.1.10:3001 for LAN testing.

.PARAMETER ClientId
  Optional. Defaults to c-<random 8 hex chars>.

.PARAMETER ClientName
  Optional. Defaults to the machine hostname.

.EXAMPLE
  PS> .\install-win.ps1 -AgentKey 'xxx' -ServerUrl 'https://monitor.example.com'

.EXAMPLE
  Double-click install-win.cmd (the wrapper) - it'll bypass the PowerShell
  execution-policy restriction and prompt for any missing values.
#>

[CmdletBinding()]
param(
    [string]$AgentKey,
    [string]$ServerUrl,
    [string]$ClientId,
    [string]$ClientName
)

$ErrorActionPreference = 'Stop'

# -- Constants ----------------------------------------------------------------
$InstallDir  = 'C:\Program Files\Greyline'
$ConfigDir   = 'C:\ProgramData\Greyline'
$ConfigFile  = Join-Path $ConfigDir '.env'
$ExeName     = 'GreylineAgent.exe'
$ServiceName = 'GreylineAgent'
$DisplayName = 'Greyline Agent'
$Description = 'Greyline IT-services endpoint agent. Connects to the Greyline monitor server and executes remote actions.'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExeSource = Join-Path $ScriptDir $ExeName

function Write-Step($msg)  { Write-Host "[step] $msg"  -ForegroundColor Cyan }
function Write-Ok($msg)    { Write-Host "  ok  $msg"   -ForegroundColor Green }
function Write-Warn2($msg) { Write-Host "  !!  $msg"   -ForegroundColor Yellow }
function Die($msg)         { Write-Host "ERROR: $msg"  -ForegroundColor Red; exit 1 }

# -- Pre-flight ---------------------------------------------------------------

# Elevation check
$current = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $current.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Die "must run as Administrator. Right-click PowerShell -> Run as Administrator, then re-run."
}

# Binary present?
if (-not (Test-Path $ExeSource)) {
    Die "$ExeName not found next to this script ($ScriptDir).`n       Expected layout:`n         install-win.ps1`n         install-win.cmd`n         $ExeName"
}

# -- Collect config -----------------------------------------------------------

if (-not $AgentKey)   { $AgentKey   = Read-Host "AGENT_KEY (shared secret from server .env)" }
if (-not $ServerUrl)  { $ServerUrl  = Read-Host "SERVER_URL (e.g. https://monitor.example.com)" }
if (-not $AgentKey -or -not $ServerUrl) { Die "AGENT_KEY and SERVER_URL are required." }

if (-not $ClientId)   { $ClientId   = 'c-' + ([guid]::NewGuid().ToString('N').Substring(0,8)) }
if (-not $ClientName) { $ClientName = $env:COMPUTERNAME }

$keyPreview = if ($AgentKey.Length -ge 6) { $AgentKey.Substring(0,6) } else { $AgentKey }
Write-Host ""
Write-Host "Install summary:"
Write-Host "  INSTALL_DIR : $InstallDir"
Write-Host "  CONFIG_DIR  : $ConfigDir"
Write-Host "  CLIENT_ID   : $ClientId"
Write-Host "  CLIENT_NAME : $ClientName"
Write-Host "  SERVER_URL  : $ServerUrl"
Write-Host "  AGENT_KEY   : $keyPreview...(redacted)"
Write-Host ""

# -- Stop + remove any existing service ---------------------------------------

$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existing) {
    Write-Step "stopping existing service"
    try { Stop-Service -Name $ServiceName -Force -ErrorAction Stop } catch { Write-Warn2 "stop returned $($_.Exception.Message)" }
    Start-Sleep -Seconds 2
    Write-Step "deleting existing service"
    & sc.exe delete $ServiceName | Out-Null
    Start-Sleep -Seconds 1
}

# -- Install files ------------------------------------------------------------

Write-Step "creating directories"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
New-Item -ItemType Directory -Force -Path $ConfigDir  | Out-Null

Write-Step "copying $ExeName to $InstallDir"
Copy-Item -Path $ExeSource -Destination (Join-Path $InstallDir $ExeName) -Force

Write-Step "writing config to $ConfigFile"
@"
CLIENT_ID=$ClientId
CLIENT_NAME=$ClientName
SERVER_URL=$ServerUrl
AGENT_KEY=$AgentKey
"@ | Set-Content -Path $ConfigFile -Encoding ASCII

# Lock down the .env so non-admins can't read the AGENT_KEY.
try {
    $acl = Get-Acl $ConfigFile
    $acl.SetAccessRuleProtection($true, $false)   # disable inheritance, no copy
    $acl.Access | ForEach-Object { $acl.RemoveAccessRule($_) | Out-Null }
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule('NT AUTHORITY\SYSTEM','FullControl','Allow')
    $acl.AddAccessRule($rule)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule('BUILTIN\Administrators','FullControl','Allow')
    $acl.AddAccessRule($rule)
    Set-Acl -Path $ConfigFile -AclObject $acl
    Write-Ok "config ACL locked to SYSTEM + Administrators"
} catch {
    Write-Warn2 "couldn't tighten ACL on $ConfigFile - $($_.Exception.Message)"
}

# -- Register service ---------------------------------------------------------

$binPath = Join-Path $InstallDir $ExeName

Write-Step "registering service '$ServiceName'"
# New-Service uses the .NET ServiceController API - handles quoting (spaces in
# Program Files) cleanly and runs as LocalSystem by default, which is what we
# need so the agent can do privileged ops like restart_audio / reset_printing_system.
New-Service `
    -Name $ServiceName `
    -BinaryPathName $binPath `
    -DisplayName $DisplayName `
    -Description $Description `
    -StartupType Automatic | Out-Null

Write-Step "configuring auto-restart on failure (3x, 15s throttle)"
# Mirrors the macOS plist's KeepAlive + ThrottleInterval=15. Not exposed via
# cmdlets, so we shell out to sc.exe failure.
& sc.exe failure $ServiceName reset= 86400 actions= restart/15000/restart/15000/restart/15000 | Out-Null

Write-Step "starting service"
Start-Service -Name $ServiceName
Start-Sleep -Seconds 3

# -- Verify -------------------------------------------------------------------

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
Write-Host ""
Write-Host "-- verify --"
if ($svc -and $svc.Status -eq 'Running') {
    Write-Ok "Greyline Agent installed and running."
} elseif ($svc) {
    Write-Warn2 "service registered but status is '$($svc.Status)' - check the log."
} else {
    Die "service did not register correctly."
}

Write-Host ""
Write-Host "-- quick refs --"
Write-Host "  status   : Get-Service $ServiceName"
Write-Host "  log      : Get-Content -Tail 50 -Wait '$InstallDir\greyline-agent.log'"
Write-Host "  stop     : Stop-Service $ServiceName"
Write-Host "  start    : Start-Service $ServiceName"
Write-Host "  remove   : .\uninstall-win.ps1   (next to this script)"
