@echo off
rem Double-click to build what changed and open the app (see scripts\run.ps1).
rem To pick up new changes: quit the app from the tray icon, then double-click again.
title Promptly Projects - building and starting
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\run.ps1" %*
if errorlevel 1 (
  echo.
  echo It did not start. The reason is above.
  pause
)
