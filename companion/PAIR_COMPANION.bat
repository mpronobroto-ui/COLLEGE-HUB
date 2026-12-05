@echo off
cd /d "%~dp0"
py -c "import sys; sys.exit(0 if sys.version_info >= (3,11) else 1)"
if errorlevel 1 (
  echo JARVIS WebRTC requires Python 3.11 or newer. Install Python 3.11+ and retry.
  pause
  exit /b 1
)
py -m pip install -r requirements.txt
if errorlevel 1 (
  pause
  exit /b 1
)
py companion.py --pair
pause
