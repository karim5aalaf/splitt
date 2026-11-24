@echo off
rem ============================================================
rem  Reset Splitt demo data (test version on this computer)
rem  Puts the demo back to a clean start: the demo accounts and
rem  Ahmed's and Nour's trips dated for tomorrow. Everything you
rem  created while testing is removed, after a backup is saved in
rem  backend\data\backups. Then Splitt starts again.
rem ============================================================
title Reset Splitt demo data
echo This removes everything created while testing and loads fresh demo data.
echo A backup of the current data is saved first.
echo.
choice /C YN /M "Reset the Splitt demo data now"
if errorlevel 2 (
  echo Nothing was changed.
  timeout /t 3 >nul
  exit /b 0
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0backend\scripts\reset-demo.ps1"
if errorlevel 1 (
  echo.
  echo The reset did not finish. Your data was not wiped unless a backup was saved first.
  echo See the "Run it" section in README.md to reset the data by hand.
  pause
  exit /b 1
)
call "%~dp0Start Splitt.cmd"
