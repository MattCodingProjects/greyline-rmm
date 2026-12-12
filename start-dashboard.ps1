$env:PATH = "C:\Program Files\nodejs;" + $env:PATH
Write-Host "Starting Greyline dashboard at http://localhost:5173 ..." -ForegroundColor Cyan
Set-Location "$PSScriptRoot\dashboard"
& "C:\Program Files\nodejs\npm.cmd" run dev
