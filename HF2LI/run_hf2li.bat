@echo off
setlocal

set "ROOT=%~dp0"
set "PY_BRIDGE=%ROOT%python\labone_bridge.py"
set "WEB_UI=%ROOT%webui\index.html"
set "PY_EXE=C:\Users\Supervisor\Desktop\python_260415\env-260415-modules\Scripts\python.exe"

if not exist "%PY_BRIDGE%" (
  echo [ERROR] LabOne bridge file not found:
  echo %PY_BRIDGE%
  pause
  exit /b 1
)

if not exist "%WEB_UI%" (
  echo [ERROR] Web UI file not found:
  echo %WEB_UI%
  pause
  exit /b 1
)

if exist "%PY_EXE%" (
  start "hf2li-bridge" cmd /k ""%PY_EXE%" "%PY_BRIDGE%""
) else (
  start "hf2li-bridge" cmd /k "py "%PY_BRIDGE%""
)

timeout /t 2 /nobreak >nul
start "" "%WEB_UI%"

echo.
echo HF2LI Companion started.
echo - Bridge window: hf2li-bridge
echo - UI: %WEB_UI%
echo.
endlocal
