@echo off
setlocal

set "ROOT=%~dp0"
set "PY_SERVER=%ROOT%python\review_server.py"
set "PY_EXE=C:\Users\Supervisor\Desktop\python_260415\env-260415-modules\Scripts\python.exe"

if not exist "%PY_SERVER%" (
  echo [ERROR] Review server file not found:
  echo %PY_SERVER%
  pause
  exit /b 1
)

if "%SPECTRUM_REVIEW_ROOT%"=="" (
  set "SPECTRUM_REVIEW_ROOT=%CD%"
)

if exist "%PY_EXE%" (
  start "spectrum-review" cmd /k ""%PY_EXE%" "%PY_SERVER%""
) else (
  start "spectrum-review" cmd /k "py "%PY_SERVER%""
)

timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:8775/review.html"

echo.
echo Spectrum review started.
echo - API/UI: http://127.0.0.1:8775/review.html
echo - Data root: %SPECTRUM_REVIEW_ROOT%
echo.
endlocal
