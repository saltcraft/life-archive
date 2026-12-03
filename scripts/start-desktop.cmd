@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0.." || exit /b 1
set "LA_DESKTOP_PYTHONW="
if exist "studio\backend\.venv\Scripts\pythonw.exe" (
  set "LA_DESKTOP_PYTHONW=%CD%\studio\backend\.venv\Scripts\pythonw.exe"
) else (
  for /f "delims=" %%I in ('where pythonw 2^>nul') do if not defined LA_DESKTOP_PYTHONW set "LA_DESKTOP_PYTHONW=%%I"
)
if not defined LA_DESKTOP_PYTHONW (
  echo 缺少 Python 3.11+ 的窗口运行组件 / Python 3.11+ with pythonw is required.
  popd
  exit /b 1
)
for %%I in ("%LA_DESKTOP_PYTHONW%") do set "LA_DESKTOP_PYTHON=%%~dpIpython.exe"
"%LA_DESKTOP_PYTHON%" -B -X utf8 -c "import sys; assert sys.version_info >= (3, 11); import waitress, PIL" >nul 2>nul
if errorlevel 1 (
  echo 缺少后端依赖 / Backend dependencies missing.
  echo "%LA_DESKTOP_PYTHON%" -m pip install -r studio/backend/requirements.txt
  popd
  exit /b 1
)
if not exist "studio\frontend\dist\index.html" (
  echo 缺少前端构建 / Frontend build missing. Use the prebuilt release or run:
  echo npm --prefix studio/frontend ci
  echo npm --prefix studio/frontend run build
  popd
  exit /b 1
)
start "" "%LA_DESKTOP_PYTHONW%" -B -X utf8 -m studio.backend.desktop_app --scope personal %*
set "LA_LAUNCH_STATUS=%errorlevel%"
popd
exit /b %LA_LAUNCH_STATUS%
