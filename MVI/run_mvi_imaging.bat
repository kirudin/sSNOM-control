@echo off
setlocal

set ROOT=%~dp0
set PY=%USERPROFILE%\Desktop\python_260415\env-260415-modules\Scripts\python.exe

if not exist "%PY%" (
  echo Python env not found: %PY%
  pause
  exit /b 1
)

echo Starting MVI imaging bridge...
start "MVI Imaging Bridge" cmd /k ""%PY%" "%ROOT%python\mvi_imaging_bridge.py" --host 127.0.0.1 --port 8770"

timeout /t 1 >nul
start "" "%ROOT%webui\index.html"

echo MVI imaging UI opened.
echo Keep this window open or close it.
pause
