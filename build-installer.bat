@echo off
rem ===================================================================
rem  XRD Studio - BUILD WINDOWS INSTALLER (NSIS)
rem
rem  Produces:
rem    app\src-tauri\target\release\bundle\nsis\XRD Studio_*.exe
rem
rem  Tauri builds the frontend and PyInstaller sidecar before bundling.
rem
rem  Requires: Node.js, Rust/MSVC, engine\.venv with [packaging] extras.
rem  Pure ASCII (same rule as other root .bat scripts).
rem ===================================================================

setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "APPDIR=%ROOT%\app"
set "TAURI_DIR=%APPDIR%\src-tauri"
set "ENGINE_DIR=%ROOT%\engine"
set "PYTHON_EXE=%ENGINE_DIR%\.venv\Scripts\python.exe"
set "NPX_TAURI=%APPDIR%\node_modules\.bin\tauri.cmd"

if not exist "%TAURI_DIR%\tauri.conf.json" (
    echo [X] Run this from the repository root ^(next to app\ and engine\^).
    exit /b 1
)
if not exist "%PYTHON_EXE%" (
    echo [X] Engine venv missing:
    echo     %PYTHON_EXE%
    echo     Create: py -3 -m venv engine\.venv
    echo             engine\.venv\Scripts\python.exe -m pip install -e "engine[dev,packaging]"
    exit /b 1
)
if not exist "%NPX_TAURI%" (
    echo [X] Tauri CLI not found. Run: cd app ^&^& npm install
    exit /b 1
)

set "TEMP=%ENGINE_DIR%\build\release-temp"
set "TMP=%TEMP%"
set "PYINSTALLER_CONFIG_DIR=%ENGINE_DIR%\build\pyinstaller-cache"
set "npm_config_cache=%ENGINE_DIR%\build\npm-cache"
if not exist "%TEMP%\." mkdir "%TEMP%"
if not exist "%TEMP%\." exit /b 1
set "XRD_PACK_TOOLCHAIN=%ENGINE_DIR%\build\windows-toolchain\use.ps1"

rem tauri build accepts the key file path in TAURI_SIGNING_PRIVATE_KEY.
if not defined TAURI_SIGNING_PRIVATE_KEY if not defined TAURI_SIGNING_PRIVATE_KEY_PATH if exist "%USERPROFILE%\.tauri\xrd-studio.key" set "TAURI_SIGNING_PRIVATE_KEY_PATH=%USERPROFILE%\.tauri\xrd-studio.key"
if not defined TAURI_SIGNING_PRIVATE_KEY if defined TAURI_SIGNING_PRIVATE_KEY_PATH set "TAURI_SIGNING_PRIVATE_KEY=%TAURI_SIGNING_PRIVATE_KEY_PATH%"
if not defined TAURI_SIGNING_PRIVATE_KEY_PASSWORD set "TAURI_SIGNING_PRIVATE_KEY_PASSWORD="
if not defined TAURI_SIGNING_PRIVATE_KEY echo [!] No signing key. Building a local installer without updater artifacts.

echo Building frontend, Python sidecar, and NSIS installer ...
pushd "%APPDIR%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Test-Path -LiteralPath $env:XRD_PACK_TOOLCHAIN -PathType Leaf) { . $env:XRD_PACK_TOOLCHAIN }; $extra = @(); if (!$env:TAURI_SIGNING_PRIVATE_KEY) { $extra = @('--config', (Join-Path $env:ROOT 'scripts\unsigned.json')) }; & $env:NPX_TAURI build --ci --bundles nsis @extra; exit $LASTEXITCODE"
set "CODE=%ERRORLEVEL%"
popd
if not "%CODE%"=="0" (
    echo [X] tauri build failed with exit code %CODE%.
    exit /b %CODE%
)

rem Ensure target\release also has the matching sidecar so start.bat launches the latest build.
"%PYTHON_EXE%" -I -c "import os, shutil; from pathlib import Path; t = Path(os.environ['TAURI_DIR']); s = t / 'sidecar'; r = t / 'target/release'; r.mkdir(parents=True, exist_ok=True); shutil.copy2(s / 'xrd-engine.exe', r / 'xrd-engine.exe'); d = r / '_internal'; shutil.rmtree(d, ignore_errors=True); shutil.copytree(s / '_internal', d)"
if errorlevel 1 exit /b 1

rem Publish only the current version, never an older installer left in bundle\nsis.
"%PYTHON_EXE%" -I -c "import json, os, shutil, filecmp, sys; from pathlib import Path; t = Path(os.environ['TAURI_DIR']); config = json.loads((t / 'tauri.conf.json').read_text(encoding='utf-8-sig')); name = '{}_{}_x64-setup.exe'.format(config['productName'], config['version']); src = t / 'target/release/bundle/nsis' / name; dst = Path(os.environ['ROOT']) / name; shutil.copy2(src, dst); sys.exit(0 if filecmp.cmp(src, dst, shallow=False) else 'Installer verification failed')"
if errorlevel 1 exit /b 1

echo.
echo [OK] Installer copied to the project root and verified.
echo.
echo Install that .exe on a machine without the repo, then launch
echo "XRD Studio" from the Start Menu ^(or the install folder^).
exit /b 0
