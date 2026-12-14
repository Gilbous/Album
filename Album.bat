@echo off
rem Ouvre Album (application 100% locale, sans serveur) dans le navigateur par defaut.
rem Necessite Chrome, Edge ou Opera (API File System Access).
cd /d "%~dp0"
start "" "%~dp0index.html"
