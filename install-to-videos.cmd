@echo off
setlocal
set "target=%USERPROFILE%\Videos\temp vibe code2"
if /i "%~dp0"=="%target%\" goto done
if exist "%target%\server.js" (
  echo A project already exists at "%target%". No files copied.
  pause
  exit /b 1
)
robocopy "%~dp0." "%target%" /E /XC /XN /XO /R:1 /W:1 /XD data /XF .env
if errorlevel 8 (
  echo Copy failed.
  pause
  exit /b 1
)
:done
echo Project folder: "%target%"
echo Run start.cmd there to start OZZI BARBER.
pause

