$env:PATH = "C:\Program Files\nodejs;" + $env:PATH

# Use the directory this script lives in, regardless of who runs it or where it's installed
$base = $PSScriptRoot

Write-Host "Installing server dependencies..." -ForegroundColor Cyan
Set-Location "$base\server"
& npm install
if ($LASTEXITCODE -ne 0) { Write-Host "SERVER INSTALL FAILED" -ForegroundColor Red; exit 1 }

Write-Host "Installing dashboard dependencies..." -ForegroundColor Cyan
Set-Location "$base\dashboard"
& npm install
if ($LASTEXITCODE -ne 0) { Write-Host "DASHBOARD INSTALL FAILED" -ForegroundColor Red; exit 1 }

Write-Host "All dependencies installed!" -ForegroundColor Green
