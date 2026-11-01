@echo off
rem Starts the NOLANE chart editor from source as a desktop app (installs Electron on first run).
chcp 65001 > nul
cd /d "%~dp0"
if not exist node_modules\electron call npm install
call npx electron . %*
if errorlevel 1 pause
