@echo off
rem ============================================================
rem  Start Splitt (test version on this computer)
rem  Double-click this file (or the "Splitt" icon on the Desktop).
rem  It starts the Splitt server and app if they are not already
rem  running, waits until they are ready, then opens Splitt in
rem  your browser. Running it again while Splitt is open is safe.
rem  To stop Splitt: close the two windows "Splitt server" and
rem  "Splitt app" (they sit minimised on the taskbar).
rem ============================================================
title Starting Splitt...
cd /d "%~dp0"

netstat -ano | findstr /C:":4000 " | findstr LISTENING >nul
if errorlevel 1 (
  echo Starting the Splitt server...
  start "Splitt server" /min cmd /k "cd /d "%~dp0backend" && npm.cmd run demo"
) else (
  echo Splitt server is already running.
)

netstat -ano | findstr /C:":8081 " | findstr LISTENING >nul
if errorlevel 1 (
  echo Starting the Splitt app...
  start "Splitt app" /min cmd /k "cd /d "%~dp0mobile" && npx.cmd expo start --port 8081"
) else (
  echo Splitt app is already running.
)

echo Waiting for Splitt to be ready (the first start can take a minute)...
set /a tries=0
:wait
curl.exe -s -o nul -m 5 http://localhost:4000/health && curl.exe -s -o nul -m 60 http://localhost:8081 && goto ready
set /a tries+=1
if %tries% geq 90 goto failed
timeout /t 2 /nobreak >nul
goto wait

:ready
echo Splitt is ready. Opening it in your browser...
start "" http://localhost:8081
exit /b 0

:failed
echo.
echo Splitt did not start within 3 minutes.
echo Open the "Splitt server" and "Splitt app" windows on the taskbar to see why,
echo or check the "Run it" section in README.md.
pause
exit /b 1
