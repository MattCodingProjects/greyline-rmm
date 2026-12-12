<#
.SYNOPSIS
  Greyline Agent - Windows uninstaller.

.DESCRIPTION
  Stops the GreylineAgent service, deletes it, and removes the install
  directory + config directory. Inverse of install-win.ps1.

  NOTE (2026-06): GUI-onboarded devices that have only GreylineAgent.exe (no
  install/ scripts) can run the same clean removal directly:
      GreylineAgent.exe --uninstall
  (self-elevates via UAC). This .ps1 remains for scripted/bulk uninstalls and
  also reliably removes the install dir even when run from outside it (the exe
  --uninstall path leaves the in-use exe behind since a running file is locked).

  Run from an Administrator PowerShell:
    .\uninstall-win.ps1
  or via the .cmd wrapper:
    install-win.cmd  (with no args - it doesn't dispatch to uninstall;
                      use powershell -ExecutionPolicy Bypass -File uninstall-win.ps1)
#>

[CmdletBinding()]
param(
    [switch]$KeepLogs    # Keep the log file in $InstallDir for postmortem
)

$ErrorActionPreference = 'Continue'  # Keep going even if a step is already partially undone

$InstallDir  = 'C:\Program Files\Greyline'
$ConfigDir   = 'C:\ProgramData\Greyline'
$ServiceName = 'GreylineAgent'

function Write-Step($msg) { Write-Host "[step] $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "  ok  $msg"  -ForegroundColor Green }

$current = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $current.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "ERROR: must run as Administrator." -ForegroundColor Red
    exit 1
}

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svc) {
    if ($svc.Status -ne 'Stopped') {
        Write-Step "stopping service"
        Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }
    Write-Step "deleting service"
    & sc.exe delete $ServiceName | Out-Null
    Start-Sleep -Seconds 1
    Write-Ok "service removed"
} else {
    Write-Ok "no GreylineAgent service registered (already gone)"
}

if ($KeepLogs -and (Test-Path "$InstallDir\greyline-agent.log")) {
    $backup = "$env:USERPROFILE\Desktop\greyline-agent-uninstall-$(Get-Date -Format 'yyyyMMdd-HHmmss').log"
    Copy-Item -Path "$InstallDir\greyline-agent.log" -Destination $backup -Force
    Write-Ok "log backed up to $backup"
}

if (Test-Path $InstallDir) {
    Write-Step "removing $InstallDir"
    Remove-Item -Path $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Ok "$InstallDir removed"
}

if (Test-Path $ConfigDir) {
    Write-Step "removing $ConfigDir"
    Remove-Item -Path $ConfigDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Ok "$ConfigDir removed"
}

Write-Host ""
Write-Host "Greyline Agent uninstalled cleanly." -ForegroundColor Green
