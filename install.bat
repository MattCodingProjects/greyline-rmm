@echo off
SET PATH=C:\Program Files\nodejs;%PATH%

:: Use the directory this script lives in, regardless of who runs it or where it's installed
SET BASE=%~dp0

echo Installing server dependencies...
cd /d "%BASE%server"
npm install
if %ERRORLEVEL% neq 0 (echo SERVER INSTALL FAILED & exit /b 1)

echo Installing dashboard dependencies...
cd /d "%BASE%dashboard"
npm install
if %ERRORLEVEL% neq 0 (echo DASHBOARD INSTALL FAILED & exit /b 1)

echo.
echo All dependencies installed successfully!
echo.
echo To start the app:
echo   1. Open terminal in server\   ^&^& run: npm start
echo   2. Open terminal in dashboard\ ^&^& run: npm run dev
echo   3. On each client: run the agent exe
echo.
pause
