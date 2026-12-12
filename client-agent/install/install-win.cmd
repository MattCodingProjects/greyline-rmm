@echo off
REM Bootstrap wrapper for install-win.ps1.
REM Bypasses PowerShell's default Restricted execution policy for this single
REM invocation only - does not change machine-wide policy.
REM
REM Usage (right-click -> Run as administrator, or call from elevated cmd):
REM   install-win.cmd
REM   install-win.cmd -AgentKey xxx -ServerUrl https://monitor.example.com
REM
REM All arguments are forwarded verbatim to install-win.ps1.

setlocal
set "SCRIPT_DIR=%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%install-win.ps1" %*
exit /b %ERRORLEVEL%
