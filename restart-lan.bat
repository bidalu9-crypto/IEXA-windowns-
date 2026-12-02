@echo off
rem 一键重启 IEXA 到固定 443 端口。双击即可。
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\restart-lan.ps1"
if errorlevel 1 pause
