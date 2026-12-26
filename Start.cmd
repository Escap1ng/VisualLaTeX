@echo off
setlocal
cd /d "%~dp0" || exit /b 1
where node.exe >nul 2>&1
if errorlevel 1 (
  echo This program needs Node.js 22 or newer. See README.md.
  pause
  exit /b 1
)
if /i "%~1"=="--no-open" (
  node.exe scripts\launch.mjs
) else (
  node.exe scripts\launch.mjs --open
)
if errorlevel 1 (
  pause
  exit /b 1
)
