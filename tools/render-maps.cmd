@echo off
rem Draws the free Battle Atlas map clips (see docs\DECISIONS.md D-057).
start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0..\scripts\render-maps.ps1"
