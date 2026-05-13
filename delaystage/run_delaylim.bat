@echo off
setlocal

set "ROOT=%~dp0"
set "PY_API=%ROOT%python\api_server.py"
set "WEB_UI=%ROOT%webui\index.html"
set "PY_EXE=C:\Users\Supervisor\Desktop\python_260415\env-260415-modules\Scripts\python.exe"

if not exist "%PY_API%" (
  echo [ERROR] API server file not found:
  echo %PY_API%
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
  start "delaylim-api" cmd /k ""%PY_EXE%" "%PY_API%""
) else (
  start "delaylim-api" cmd /k "py "%PY_API%""
)

timeout /t 2 /nobreak >nul
start "" "%WEB_UI%"

echo.
echo Delaylim started.
echo - API window: delaylim-api
echo - UI: %WEB_UI%
echo.
endlocal
