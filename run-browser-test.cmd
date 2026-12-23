@echo off
rem THROWAWAY TEST of the browser side. Its own app id, program and data folder: it does not
rem touch the installed Promptly Projects, and both can be open.
setlocal
set "PP_DATA_DIR=%~dp0.browser-test\data"
if not exist "%PP_DATA_DIR%" mkdir "%PP_DATA_DIR%"
start "" "%~dp0app\target\debug\promptly-browser-test.exe"
