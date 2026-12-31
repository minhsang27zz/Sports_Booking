@echo off
setlocal
call "%~dp0mobile\run-mobile.cmd" %*
exit /b %ERRORLEVEL%
