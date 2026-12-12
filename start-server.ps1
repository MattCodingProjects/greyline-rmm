$env:PATH = "C:\Program Files\nodejs;" + $env:PATH
Write-Host "Starting Greyline server on http://localhost:3001 ..." -ForegroundColor Cyan
& "C:\Program Files\nodejs\node.exe" "$PSScriptRoot\server\index.js"
