@echo off
cd /d "%~dp0"
if not exist ".tmp" mkdir ".tmp"
set AUTH_SECURE_COOKIES=false
set NODE_ENV=development
echo [%date% %time%] Starting NKC BI local production server > ".tmp\local-production.out.log"
"%ProgramFiles%\nodejs\node.exe" "dist-server\server\production-server.js" >> ".tmp\local-production.out.log" 2>> ".tmp\local-production.err.log"
