@echo off
rem Starts the NOLANE chart editor server and opens it in the browser.
chcp 65001 > nul
node "%~dp0server.mjs" %*
if errorlevel 1 pause
