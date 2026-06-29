@echo off
cd /d "%~dp0"
if not exist ".tmp" mkdir ".tmp"
echo NKC BI Tool wordt gestart...
echo.
echo Open straks deze URL:
echo http://127.0.0.1:5176
echo.
echo [%date% %time%] NKC BI Tool start > ".tmp\start.log"
"%ProgramFiles%\nodejs\node.exe" "node_modules\vite\bin\vite.js" --configLoader runner --host 127.0.0.1 --port 5176 >> ".tmp\start.log" 2>&1
echo.
echo De server is gestopt. Logbestand:
echo %cd%\.tmp\start.log
pause
