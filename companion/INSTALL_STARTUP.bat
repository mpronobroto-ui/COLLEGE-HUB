@echo off
setlocal
cscript //nologo "%~dp0INSTALL_STARTUP.vbs"
if errorlevel 1 (
  echo Could not add the visible JARVIS Companion shortcut to your Startup folder.
  pause
  exit /b 1
)
echo JARVIS Companion will start visibly when this Windows user signs in.
echo It cannot run while the laptop is shut down and does not request administrator rights.
echo To remove it, run REMOVE_STARTUP.bat.
pause
