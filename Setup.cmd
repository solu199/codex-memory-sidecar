@echo off
setlocal
pushd "%~dp0" || exit /b 1
echo Memory Sidecar - Windows x64 setup
echo Preparing the installer from this source directory.
node.exe -e "process.exit(process.platform==='win32' && process.arch==='x64' && process.versions.node.startsWith('26.') ? 0 : 1)" 2>nul
if errorlevel 1 goto prerequisites
where.exe git.exe >nul 2>nul || goto prerequisites
where.exe npm.cmd >nul 2>nul || goto prerequisites
if exist "node_modules\" goto build
echo Installing locked dependencies...
call npm.cmd ci --ignore-scripts --no-audit --no-fund
if errorlevel 1 goto failed
:build
call npm.cmd run package:windows
if errorlevel 1 goto failed
start "" "output\windows\Memory-Sidecar-Setup.exe"
popd
exit /b 0
:prerequisites
echo This source build requires Node.js 26 x64, npm and Git.
echo The packaged Memory-Sidecar-Setup.exe only needs Git.
:failed
echo See docs\v1\windows.md for help.
popd
pause
exit /b 1
