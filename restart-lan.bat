@echo off
rem ============================================================
rem  Restart IEXA: stop the old server, rebuild, start again.
rem
rem  All of that already lives in http-build-start.bat, so this file
rem  only forwards to it. Keeping one implementation means the two
rem  can never drift apart (the old forwarder pointed at start.bat,
rem  which does NOT rebuild - a restart could silently keep running
rem  the previous dist).
rem
rem  Why it no longer calls scripts\restart-lan.ps1: that script also
rem  ran a 12-step phone pairing E2E (mint PIN, pair, delete test
rem  devices). Any slow step there made the whole restart look broken,
rem  and it polluted the device list. Restart and verification are two
rem  separate jobs.
rem
rem  This file is pure ASCII on purpose: cmd.exe reads .bat bytes in
rem  the OEM codepage, so UTF-8 Chinese in a rem line breaks parsing.
rem ============================================================

title Restart IEXA
@echo off
setlocal
cd /d "%~dp0"

if not exist "%~dp0http-build-start.bat" (
    echo [ERROR] http-build-start.bat is missing next to this file.
    pause
    exit /b 1
)

echo [Restart] Delegating to http-build-start.bat ...
echo.
call "%~dp0http-build-start.bat" %*
set "EXIT_CODE=%ERRORLEVEL%"
exit /b %EXIT_CODE%
