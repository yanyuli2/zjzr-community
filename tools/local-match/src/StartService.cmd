@echo off
setlocal
pushd "%~dp0service" || exit /b 1
node.exe ".\start-local.js"
popd
pause