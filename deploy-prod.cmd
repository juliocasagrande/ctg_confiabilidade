@echo off
setlocal
cd /d "%~dp0"
node scripts\deploy-production.js %*
exit /b %ERRORLEVEL%
