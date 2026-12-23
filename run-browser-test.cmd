@echo off
rem THROWAWAY TEST of the browser side. Its own app id, program and data folder: it does not
rem touch the installed Promptly Projects, and both can be open.
rem Closing the window leaves the app running in the tray, so a new build would only bring the
rem old one forward: the one that runs is asked to quit first.
setlocal
set "SYS=%SystemRoot%\System32"
set "PP_DATA_DIR=%~dp0.browser-test\data"
set "EXE=promptly-browser-test.exe"
if not exist "%PP_DATA_DIR%" mkdir "%PP_DATA_DIR%"
call :running
if errorlevel 1 goto start
echo Replacing the copy that is running...
start "" "%~dp0app\target\debug\%EXE%" --replace
for /l %%i in (1,1,8) do (
  "%SYS%\ping.exe" -n 2 127.0.0.1 >nul
  call :running
  if errorlevel 1 goto start
)
"%SYS%\taskkill.exe" /f /t /im %EXE% >nul
"%SYS%\ping.exe" -n 3 127.0.0.1 >nul
:start
start "" "%~dp0app\target\debug\%EXE%"
exit /b 0
:running
"%SYS%\tasklist.exe" /fi "imagename eq %EXE%" /nh | "%SYS%\find.exe" /i "%EXE%" >nul
exit /b %errorlevel%
