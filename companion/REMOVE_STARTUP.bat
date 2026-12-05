@echo off
setlocal
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\JARVIS Companion.lnk"
if exist "%STARTUP%" del "%STARTUP%"
echo JARVIS Companion startup shortcut removed.
pause
