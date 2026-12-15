@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if exist "node_modules\electron\dist\electron.exe" (
  start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
) else (
  echo Installing dependencies first...
  set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
  set ELECTRON_CUSTOM_DIR={{ version }}
  call npm install
  if not exist "node_modules\electron\dist\electron.exe" (
    node node_modules/electron/install.js
  )
  start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
)
