@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0menu.ps1"
if %ERRORLEVEL% NEQ 0 (
  echo.
  pause
)
