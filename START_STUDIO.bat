@echo off
title Meta Unified Studio
cd /d "%~dp0"
set TZ=Asia/Kolkata

where node >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo [ERROR] Node.js is not installed on this PC.
  echo Please install Node.js v20 or newer from https://nodejs.org and try again.
  echo.
  pause
  exit /b 1
)

echo Starting Meta Unified Studio on http://localhost:3000 ...
start "" http://localhost:3000
node server.js
pause
