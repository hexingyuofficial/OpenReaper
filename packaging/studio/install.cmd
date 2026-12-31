@echo off
setlocal
cd /d "%~dp0"
set "PATH=%CD%\bin;%SystemRoot%\System32;%SystemRoot%;%SystemRoot%\System32\WindowsPowerShell\v1.0"
".\bin\node.exe" ".\studio\install.mjs"
set "result=%errorlevel%"
pause
exit /b %result%
