@echo off
rem Lance le serveur Album (100% local) puis ouvre le navigateur sur http://127.0.0.1:<port>/
rem Usage : Album.bat [port]   (port 8000 par defaut)
setlocal
set PORT=%~1
if "%PORT%"=="" set PORT=8000
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
    start "Album" py -3 album.py %PORT%
) else (
    start "Album" python album.py %PORT%
)
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:%PORT%/
endlocal
