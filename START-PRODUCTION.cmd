@echo off
setlocal
cd /d "%~dp0"
echo Starting NKC BI production server...
echo.
echo URL behind proxy: https://<jouw-domein>/
echo Local process:    http://127.0.0.1:3000/
echo.
node dist-server\server\production-server.js
pause
