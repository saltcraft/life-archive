@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0.." || exit /b 1
set "LA_LAUNCH_PYTHON=python"
if exist "studio\backend\.venv\Scripts\python.exe" set "LA_LAUNCH_PYTHON=studio\backend\.venv\Scripts\python.exe"
"%LA_LAUNCH_PYTHON%" -B -X utf8 -m studio.backend.desktop_app --install-start-menu --no-dialog
set "LA_LAUNCH_STATUS=%errorlevel%"
if "%LA_LAUNCH_STATUS%"=="0" (
  echo 已为当前用户创建 Life Archive 开始菜单快捷方式。
) else (
  echo 创建失败。请检查 Python 与依赖，或运行 scripts/start.cmd。
  echo "%LA_LAUNCH_PYTHON%" -m pip install -r studio/backend/requirements.txt
)
popd
exit /b %LA_LAUNCH_STATUS%
