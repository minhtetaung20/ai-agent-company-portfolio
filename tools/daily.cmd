@echo off
rem The daily run: plan, write and storyboard today's scripts. See docs\DECISIONS.md D-048.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\daily.ps1"
