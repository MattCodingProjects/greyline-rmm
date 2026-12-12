Write-Host "Starting Greyline monitoring agent..." -ForegroundColor Cyan
Set-Location "$PSScriptRoot\client-agent"
python agent.py
